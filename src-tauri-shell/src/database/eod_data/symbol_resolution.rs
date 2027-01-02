use chrono::NaiveDate;
use eod_plugin_sdk::v1::{
    EodBackendPlugin, PluginError, PluginResult, ReadOnlyDb,
    ResolvedInstrumentContext as PluginSymbolContext, SymbolResolutionProvider,
};
use std::sync::Arc;

use super::*;

pub(crate) fn provider_plugin(exchange: &str) -> Option<Arc<dyn EodBackendPlugin>> {
    crate::india_plugins::register_builtin_plugins();
    crate::plugin_host::global_registry().symbol_resolution_plugin(exchange)
}

#[cfg(test)]
#[test]
fn p3a2b_exchange_policy_is_loaded_only_from_a_compiled_provider() {
    assert!(provider_plugin("NASDAQ").is_none());
    for exchange in ["BSE", "NSE_INDEX"] {
        assert_eq!(
            provider_plugin(exchange).is_some(),
            cfg!(feature = "plugin-india-ca")
        );
    }
}

struct SqliteSymbolMetadata<'a>(&'a Connection);

impl ReadOnlyDb for SqliteSymbolMetadata<'_> {
    fn lookup_external_id(
        &self,
        exchange: &str,
        symbol: &str,
        id_kind: &str,
    ) -> PluginResult<Option<String>> {
        // Keep the saved legacy fields authoritative for existing chart databases.
        let column = match id_kind {
            "ISIN" => "isin",
            "BSE_SECURITY_CODE" => "bse_security_code",
            _ => {
                return eod_core::database::bootstrap::lookup_instrument_external_id(
                    self.0, exchange, symbol, id_kind,
                )
                .map_err(PluginError::internal)
            }
        };
        let exists: bool = self
            .0
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM pragma_table_info('instruments') WHERE name = ?)",
                [column],
                |row| row.get(0),
            )
            .map_err(|error| PluginError::internal(error.to_string()))?;
        if !exists {
            return Ok(None);
        }
        self.0
            .query_row(
                &format!("SELECT {column} FROM instruments WHERE exchange = ? AND symbol = ?"),
                params![exchange, symbol],
                |row| row.get(0),
            )
            .optional()
            .map(Option::flatten)
            .map_err(|error| PluginError::internal(error.to_string()))
    }

    fn list_related_symbols(&self, exchange: &str, symbol: &str) -> PluginResult<Vec<String>> {
        match self.lookup_external_id(exchange, symbol, "ISIN")? {
            Some(isin) => self.list_external_id_owners(exchange, "ISIN", &isin),
            None => Ok(Vec::new()),
        }
    }

    fn list_external_id_owners(
        &self,
        exchange: &str,
        id_kind: &str,
        value: &str,
    ) -> PluginResult<Vec<String>> {
        let sql = match id_kind {
            "ISIN" => "SELECT symbol FROM instruments WHERE exchange = ?1 AND isin = ?2",
            "BSE_SECURITY_CODE" => "SELECT symbol FROM instruments WHERE exchange = ?1 AND bse_security_code = ?2",
            _ => "SELECT symbol FROM instrument_external_ids WHERE exchange = ?1 AND id_value = ?2 AND id_kind = ?3",
        };
        let read = || -> rusqlite::Result<Vec<String>> {
            let mut statement = self.0.prepare(sql)?;
            let rows = match statement.parameter_count() {
                2 => statement.query_map(params![exchange, value], read_symbol)?,
                _ => statement.query_map(params![exchange, value, id_kind], read_symbol)?,
            };
            rows.collect()
        };
        read().map_err(|error| PluginError::internal(error.to_string()))
    }
}

fn read_symbol(row: &rusqlite::Row<'_>) -> rusqlite::Result<String> {
    row.get(0)
}

pub(crate) fn plugin_context(context: &ResolvedInstrumentContext) -> PluginSymbolContext {
    PluginSymbolContext {
        requested_symbol: context.requested_symbol.clone(),
        exchange: context.exchange.clone(),
        current_symbol: context.current_symbol.clone(),
        related_symbols: context.related_symbols.clone(),
        external_ids: context
            .isin
            .iter()
            .map(|isin| ("ISIN".into(), isin.clone()))
            .collect(),
    }
}

pub(super) fn augment_context(
    connection: &Connection,
    mut context: ResolvedInstrumentContext,
) -> AppResult<ResolvedInstrumentContext> {
    let Some(plugin) = provider_plugin(&context.exchange) else {
        return Ok(context);
    };
    let resolver = plugin
        .symbol_resolver()
        .expect("registered symbol resolver");
    let mut expanded = plugin_context(&context);
    resolver
        .expand_symbol_context(&SqliteSymbolMetadata(connection), &mut expanded)
        .map_err(|error| error.message)?;
    if context.current_symbol != expanded.current_symbol {
        context.current_symbol = expanded.current_symbol;
        context.resolved_from_alias |= context.requested_symbol != context.current_symbol;
        if let Some(instrument) =
            find_instrument_record(connection, &context.current_symbol, &context.exchange)?
        {
            context.current_name = instrument.name.clone();
            context.current_instrument = Some(instrument);
        }
    }
    if context.related_symbols != expanded.related_symbols {
        context.related_symbols = expanded.related_symbols;
        context.corporate_actions = load_corporate_actions(
            connection,
            &context.exchange,
            &context.related_symbols,
            context.isin.as_deref(),
        )?;
    }
    Ok(context)
}

pub(super) fn resolve_provider_alias(
    connection: &Connection,
    requested_symbol: &str,
    exchange: &str,
) -> AppResult<Option<ResolvedInstrumentContext>> {
    let Some(plugin) = provider_plugin(exchange) else {
        return Ok(None);
    };
    let resolver = plugin
        .symbol_resolver()
        .expect("registered symbol resolver");
    let mut expanded = PluginSymbolContext {
        requested_symbol: requested_symbol.into(),
        exchange: exchange.into(),
        current_symbol: requested_symbol.into(),
        ..Default::default()
    };
    resolver
        .expand_symbol_context(&SqliteSymbolMetadata(connection), &mut expanded)
        .map_err(|error| error.message)?;
    for symbol in &expanded.related_symbols {
        if let Some(instrument) = find_instrument_record(connection, symbol, exchange)? {
            let corporate_actions =
                load_corporate_actions(connection, exchange, &expanded.related_symbols, None)?;
            return Ok(Some(ResolvedInstrumentContext {
                requested_symbol: requested_symbol.into(),
                exchange: exchange.into(),
                current_name: instrument.name.clone(),
                isin: instrument.isin.clone(),
                current_instrument: Some(instrument),
                resolved_from_alias: requested_symbol != expanded.current_symbol,
                current_symbol: expanded.current_symbol,
                related_symbols: expanded.related_symbols,
                identity_history: Vec::new(),
                symbol_transitions: Vec::new(),
                corporate_actions,
            }));
        }
    }
    Ok(None)
}

pub(crate) fn validate_merged_rows(
    resolver: Option<&dyn SymbolResolutionProvider>,
    date: &str,
    rows: &[PriceRow],
    context: &PluginSymbolContext,
) -> AppResult<()> {
    if let Some(resolver) = resolver {
        resolver
            .validate_merged_rows(date, rows, context)
            .map_err(|error| error.message)?;
    }
    Ok(())
}

pub(crate) fn guard_previous_close(
    exchange: &str,
    symbol: &str,
    mut rows: Vec<PriceRow>,
) -> Vec<PriceRow> {
    let Some(plugin) = provider_plugin(exchange) else {
        return rows;
    };
    let resolver = plugin
        .symbol_resolver()
        .expect("registered symbol resolver");
    if resolver.allow_prev_close_fallback(exchange, symbol) {
        return rows;
    }
    let mut previous = None::<NaiveDate>;
    for row in &mut rows {
        let date = NaiveDate::parse_from_str(&row.date, "%Y-%m-%d").ok();
        let days = previous
            .zip(date)
            .map(|(prior, current)| (current - prior).num_days());
        if !resolver.allow_prev_close_between(exchange, symbol, days) {
            row.prev_close = None;
        }
        previous = date;
    }
    rows
}
