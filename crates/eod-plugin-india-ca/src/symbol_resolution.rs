use eod_plugin_sdk::v1::{
    IndexAliasFamilyV1, PluginError, PluginResult, PriceRow, ReadOnlyDb, ReadTimeDateMapV1,
    ResolvedInstrumentContext, SymbolResolutionProvider,
};
use std::sync::Arc;

use crate::bse_code::{is_security_code, validate_bse_code_bar_conflicts, BseCodeBarSnapshot};
use crate::index_aliases::nse_index_alias_family;
use crate::mixed_history::ReadTimeMap;
use crate::{IndiaCaPlugin, SUPPORTED_EXCHANGES};

impl SymbolResolutionProvider for IndiaCaPlugin {
    fn supported_exchanges(&self) -> &[&str] {
        SUPPORTED_EXCHANGES
    }

    fn expand_symbol_context(
        &self,
        db: &dyn ReadOnlyDb,
        ctx: &mut ResolvedInstrumentContext,
    ) -> PluginResult<()> {
        match ctx.exchange.as_str() {
            "NSE_INDEX" => {
                if let Some(family) = nse_index_alias_family(&ctx.current_symbol) {
                    ctx.current_symbol = family.canonical.to_string();
                    for &symbol in family.symbols {
                        add_related_symbol(ctx, symbol);
                    }
                }
            }
            "BSE"
                if !ctx.current_symbol.ends_with('#') && !is_security_code(&ctx.current_symbol) =>
            {
                expand_bse_code(db, ctx)?;
            }
            _ => {}
        }
        Ok(())
    }

    fn validate_merged_rows(
        &self,
        date: &str,
        rows: &[PriceRow],
        ctx: &ResolvedInstrumentContext,
    ) -> PluginResult<()> {
        match ctx.exchange.as_str() {
            "NSE_INDEX" if nse_index_alias_family(&ctx.current_symbol).is_some() => {
                validate_index_alias_rows(date, rows, &ctx.current_symbol)
            }
            "BSE"
                if !is_security_code(&ctx.current_symbol)
                    && rows.iter().any(|row| is_security_code(&row.symbol)) =>
            {
                let snapshots = rows
                    .iter()
                    .map(|row| BseCodeBarSnapshot {
                        symbol: &row.symbol,
                        open: row.open,
                        high: row.high,
                        low: row.low,
                        close: row.close,
                        volume: row.volume.into(),
                        open_interest: row.open_interest.into(),
                    })
                    .collect::<Vec<_>>();
                validate_bse_code_bar_conflicts(
                    &ctx.exchange,
                    &ctx.current_symbol,
                    date,
                    &snapshots,
                )
                .map_err(PluginError::invalid_input)
            }
            _ => Ok(()),
        }
    }

    fn allow_prev_close_fallback(&self, exchange: &str, _symbol: &str) -> bool {
        exchange != "NSE_INDEX"
    }

    fn allow_prev_close_between(&self, exchange: &str, symbol: &str, days: Option<i64>) -> bool {
        self.allow_prev_close_fallback(exchange, symbol)
            || days.is_some_and(|days| (1..=7).contains(&days))
    }

    fn same_history_partition(&self, exchange: &str, symbol: &str, candidate: &str) -> bool {
        exchange != "BSE" || symbol.ends_with('#') == candidate.ends_with('#')
    }

    fn requires_verified_bar_file_identity(&self, exchange: &str, symbol: &str) -> bool {
        exchange == "BSE" && is_security_code(symbol)
    }

    fn is_valid_symbol(&self, _exchange: &str, symbol: &str) -> bool {
        !symbol.trim().is_empty()
    }

    fn resolve_index_alias_family(
        &self,
        exchange: &str,
        symbol: &str,
    ) -> Option<IndexAliasFamilyV1> {
        if !exchange.eq_ignore_ascii_case("NSE_INDEX") {
            return None;
        }
        nse_index_alias_family(symbol).map(|family| IndexAliasFamilyV1 {
            canonical: family.canonical.to_string(),
            symbols: family
                .symbols
                .iter()
                .map(|alias| (*alias).to_string())
                .collect(),
        })
    }

    fn read_time_date_map(
        &self,
        exchange: &str,
        symbol: &str,
        saved: &str,
    ) -> Option<Arc<dyn ReadTimeDateMapV1>> {
        ReadTimeMap::from_saved(saved, exchange, symbol)
            .map(|map| Arc::new(map) as Arc<dyn ReadTimeDateMapV1>)
    }
}

fn add_related_symbol(ctx: &mut ResolvedInstrumentContext, symbol: &str) {
    if !ctx
        .related_symbols
        .iter()
        .any(|existing| existing == symbol)
    {
        ctx.related_symbols.push(symbol.to_string());
    }
}

fn expand_bse_code(db: &dyn ReadOnlyDb, ctx: &mut ResolvedInstrumentContext) -> PluginResult<()> {
    let Some(code) = db
        .lookup_external_id("BSE", &ctx.current_symbol, "BSE_SECURITY_CODE")?
        .filter(|code| is_security_code(code))
    else {
        return Ok(());
    };
    let owners = db.list_external_id_owners("BSE", "BSE_SECURITY_CODE", &code)?;
    if owners
        .iter()
        .filter(|symbol| **symbol != code && !symbol.ends_with('#'))
        .count()
        != 1
    {
        return Err(PluginError::invalid_input(format!(
            "Ambiguous BSE security-code mapping for {code}; review identity before charting."
        )));
    }
    let numeric_isin = db.lookup_external_id("BSE", &code, "ISIN")?;
    if let (Some(a), Some(b)) = (numeric_isin.as_deref(), ctx.external_ids.get("ISIN")) {
        if !a.is_empty() && !b.is_empty() && a != b {
            return Err(PluginError::invalid_input(format!(
                "Conflicting BSE security-code ISIN for {code}; review identity before charting."
            )));
        }
    }
    add_related_symbol(ctx, &code);
    Ok(())
}

fn validate_index_alias_rows(date: &str, rows: &[PriceRow], symbol: &str) -> PluginResult<()> {
    if let Some((first, rest)) = rows.split_first() {
        if rest.iter().any(|row| {
            row.open != first.open
                || row.high != first.high
                || row.low != first.low
                || row.close != first.close
                || row.volume != first.volume
                || row.open_interest != first.open_interest
        }) {
            let mut symbols = rows
                .iter()
                .map(|row| row.symbol.as_str())
                .collect::<Vec<_>>();
            symbols.sort_unstable();
            symbols.dedup();
            return Err(PluginError::invalid_input(format!(
                "Conflicting NSE index alias bars for {symbol} on {date} ({}). Review source history before charting.",
                symbols.join(", ")
            )));
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn p3a2b_market_policies_keep_index_gaps_and_bse_settlement_separate() {
        let plugin = IndiaCaPlugin::new();
        assert!(plugin.allow_prev_close_between("NSE_INDEX", "NIFTY", Some(7)));
        assert!(!plugin.allow_prev_close_between("NSE_INDEX", "NIFTY", Some(8)));
        assert!(!plugin.allow_prev_close_between("NSE_INDEX", "NIFTY", None));
        assert!(plugin.allow_prev_close_between("NSE", "ABC", Some(8)));
        assert!(!plugin.same_history_partition("BSE", "ABC#", "ABC"));
        assert!(plugin.same_history_partition("BSE", "ABC#", "DEF#"));
        assert!(plugin.requires_verified_bar_file_identity("BSE", "500325"));
        assert!(!plugin.requires_verified_bar_file_identity("NSE", "500325"));
    }
}
