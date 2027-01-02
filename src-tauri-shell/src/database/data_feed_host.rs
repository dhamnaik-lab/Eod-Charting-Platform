use super::bar_batch_ingestion::{BarBatchFile, BarBatchRow};
use super::binary_eod::{
    date_to_u32, u32_to_date, BinaryAppendMergeResult, BinaryAppendNewestHint, BinaryEodFile,
    BinaryWriteDurability, EodRecord, DEFAULT_SCALE,
};
use super::connection_registry::{invalidate_cached_db_stats, load_database_file_info};
use super::database_use::CanonicalAccess;
use super::normalized_feed_writer::{recover_feed_sessions, write_feed_files};
use super::price_store_operation_lock::{
    try_acquire_price_store_operation, PriceStoreOperationKind,
};
use super::storage_paths::{eod_write_path, file, validate_component};
use crate::feed_host::AppFeedHost;
use crate::plugin_host::BackendPluginRegistry;
use chrono::{Datelike, NaiveDate};
use eod_plugin_sdk::v1::{
    BrowserFetchRequest, DataFeedHostV1, IngestReceipt, NormalizedBar, NormalizedBarBatch,
    PluginError, PluginResult,
};
use serde_json::Value;
use std::cell::RefCell;
use std::collections::{btree_map::Entry, BTreeMap};
use std::path::Path;
use tauri::AppHandle;

pub(crate) struct CoreDataFeedHost<'a> {
    app: Option<&'a AppHandle>,
    folder: &'a Path,
    plugin_id: &'a str,
    /// Holds the rules of the plugins that own an exchange.
    registry: &'a BackendPluginRegistry,
}

impl<'a> CoreDataFeedHost<'a> {
    pub(crate) fn new(app: Option<&'a AppHandle>, folder: &'a Path, plugin_id: &'a str) -> Self {
        // The rules must be in place before the first bar arrives.
        crate::india_plugins::register_builtin_plugins();
        Self::with_registry(
            app,
            folder,
            plugin_id,
            crate::plugin_host::global_registry(),
        )
    }

    pub(crate) fn with_registry(
        app: Option<&'a AppHandle>,
        folder: &'a Path,
        plugin_id: &'a str,
        registry: &'a BackendPluginRegistry,
    ) -> Self {
        Self {
            app,
            folder,
            plugin_id,
            registry,
        }
    }

    /// A plugin with daily-bar rules finishes every session itself and reports it
    /// in the app. Without such a plugin the Core finishes its own sessions.
    fn recover_pending(&self, database: &Path) -> Result<(), String> {
        let hooks = self.registry.daily_bar_hooks();
        if hooks.is_empty() {
            return recover_feed_sessions(database);
        }
        if let Some(app) = self.app {
            let app = AppFeedHost(app.clone());
            for hook in hooks {
                (hook.recover)(&app, database)?;
            }
        }
        Ok(())
    }
}

impl DataFeedHostV1 for CoreDataFeedHost<'_> {
    fn ingest_bars(&self, batch: NormalizedBarBatch) -> PluginResult<IngestReceipt> {
        if batch.source_plugin_id != self.plugin_id {
            return Err(PluginError::invalid_input(
                "sourcePluginId must match the plugin handling this command.",
            ));
        }
        let rows_received = batch.bars.len();
        let replace_existing = batch.replace_existing;
        let files = normalize_batch(batch)?;
        let mut receipt = IngestReceipt {
            session_id: None,
            rows_received,
            rows_inserted: 0,
            rows_replaced: 0,
            rows_skipped: rows_received,
            checkpoint_pending: false,
        };
        if files.is_empty() {
            return Ok(receipt);
        }

        // The price-store permit keeps the window-close guard active from
        // recovery through binary publication. The command also retains the
        // original database-use lease for this folder across dispatch.
        let _permit =
            try_acquire_price_store_operation(PriceStoreOperationKind::BatchIngestionWrite)
                .map_err(|reason| {
                    PluginError::new(reason, "The price store is busy.").retryable(true)
                })?;
        let (_, database) = load_database_file_info(self.folder).map_err(PluginError::internal)?;
        let database_name = database
            .file_name()
            .and_then(|name| name.to_str())
            .filter(|_| database.parent() == Some(self.folder))
            .ok_or_else(|| {
                PluginError::internal("The active database file must be in its folder.")
            })?;
        let database = file(self.folder, database_name).map_err(PluginError::internal)?;
        self.recover_pending(&database)
            .map_err(PluginError::internal)?;
        let outcome = {
            let _canonical =
                CanonicalAccess::lock_journal_apply(&database).map_err(PluginError::internal)?;
            write_feed_files(
                &database,
                files,
                replace_existing,
                &self.registry.daily_bar_hooks(),
            )
        };
        if let Some(app) = self.app {
            if let Err(error) = invalidate_cached_db_stats(app, self.folder) {
                crate::runtime::log_data_path_event("WARN", &error);
            }
        }
        if let Some(write) = outcome.map_err(PluginError::internal)? {
            receipt.session_id = Some(write.session_id);
            receipt.rows_inserted = write.inserted;
            receipt.rows_replaced = write.replaced;
            receipt.rows_skipped = rows_received - write.inserted - write.replaced;
        }
        Ok(receipt)
    }

    fn fetch_via_browser(&self, _req: BrowserFetchRequest) -> PluginResult<Vec<u8>> {
        Err(PluginError::new(
            "PLUGIN_BROWSER_UNAVAILABLE",
            "Browser collection is unavailable through this host.",
        ))
    }

    fn emit_plugin_event(&self, plugin_id: &str, event_name: &str, payload: Value) {
        if let Some(app) = self.app.filter(|_| plugin_id == self.plugin_id) {
            if let Err(error) =
                crate::plugin_host::emit_plugin_event(app, plugin_id, event_name, payload)
            {
                crate::runtime::log_data_path_event("WARN", &error);
            }
        }
    }
}

/// Write a symbol from a Core-admitted import under the caller's canonical
/// writer lease and recovery journal. The worker keeps the exact encoded
/// integers and flags alongside the normalized SDK batch so prior imports
/// retain their rounding, metadata, and duplicate-date behavior.
pub(crate) fn ingest_prepared_binary_bars(
    folder: &Path,
    source: &str,
    exchange: &str,
    symbol: &str,
    records: Vec<EodRecord>,
    durability: BinaryWriteDurability,
    hint: Option<BinaryAppendNewestHint>,
) -> Result<BinaryAppendMergeResult, String> {
    let batch = NormalizedBarBatch {
        source_plugin_id: source.to_owned(),
        batch_label: format!("{exchange}:{symbol}"),
        replace_existing: true,
        bars: records
            .iter()
            .map(|record| {
                let [open, high, low, close, prev_close] = prepared_prices(record);
                let [volume, open_interest] = prepared_quantities(record);
                NormalizedBar {
                    exchange: exchange.to_owned(),
                    symbol: symbol.to_owned(),
                    date: u32_to_date(record.date),
                    open,
                    high,
                    low,
                    close,
                    prev_close: Some(prev_close),
                    volume,
                    open_interest,
                    series: None,
                    isin: None,
                    instrument_name: None,
                }
            })
            .collect(),
    };
    let host = PreparedBinaryFeedHost {
        folder,
        source,
        exchange,
        symbol,
        durability,
        hint,
        prepared: RefCell::new(Some(records)),
        result: RefCell::new(None),
    };
    host.ingest_bars(batch).map_err(|error| error.message)?;
    host.result
        .into_inner()
        .ok_or_else(|| "Prepared feed write did not return binary diagnostics.".to_string())
}

struct PreparedBinaryFeedHost<'a> {
    folder: &'a Path,
    source: &'a str,
    exchange: &'a str,
    symbol: &'a str,
    durability: BinaryWriteDurability,
    hint: Option<BinaryAppendNewestHint>,
    prepared: RefCell<Option<Vec<EodRecord>>>,
    result: RefCell<Option<BinaryAppendMergeResult>>,
}

fn prepared_prices(record: &EodRecord) -> [f64; 5] {
    [
        record.open,
        record.high,
        record.low,
        record.close,
        record.prev_close,
    ]
    .map(|value| value as f64 / f64::from(DEFAULT_SCALE))
}

fn prepared_quantities(record: &EodRecord) -> [i64; 2] {
    [record.volume, record.oi].map(|value| i64::try_from(value).unwrap_or(i64::MAX))
}

impl DataFeedHostV1 for PreparedBinaryFeedHost<'_> {
    fn ingest_bars(&self, batch: NormalizedBarBatch) -> PluginResult<IngestReceipt> {
        let records = self.prepared.borrow_mut().take().ok_or_else(|| {
            PluginError::invalid_input("This prepared feed batch has already been consumed.")
        })?;
        if batch.source_plugin_id != self.source
            || !batch.replace_existing
            || batch.bars.len() != records.len()
            || batch.bars.iter().zip(&records).any(|(bar, record)| {
                let [open, high, low, close, previous] = prepared_prices(record);
                bar.exchange != self.exchange
                    || bar.symbol != self.symbol
                    || date_to_u32(&bar.date) != record.date
                    || [bar.open, bar.high, bar.low, bar.close] != [open, high, low, close]
                    || bar.prev_close != Some(previous)
                    || [bar.volume, bar.open_interest] != prepared_quantities(record)
            })
        {
            return Err(PluginError::invalid_input(
                "The feed batch differs from the Core-admitted write plan.",
            ));
        }
        let path = eod_write_path(self.folder, self.exchange, self.symbol)
            .map_err(PluginError::internal)?;
        let result = BinaryEodFile::append_or_merge_records_with_stats_durability_hint(
            path,
            self.symbol,
            self.exchange,
            DEFAULT_SCALE,
            records,
            self.durability,
            self.hint,
        )
        .map_err(PluginError::internal)?;
        let rows_received = batch.bars.len();
        let rows_inserted = result.stats.inserted_dates.len();
        let rows_replaced = result.stats.changed_existing_dates.len();
        let receipt = IngestReceipt {
            session_id: None,
            rows_received,
            rows_inserted,
            rows_replaced,
            rows_skipped: rows_received - rows_inserted - rows_replaced,
            checkpoint_pending: result.diagnostics.deferred_sync_calls > 0,
        };
        self.result.replace(Some(result));
        Ok(receipt)
    }

    fn fetch_via_browser(&self, _req: BrowserFetchRequest) -> PluginResult<Vec<u8>> {
        Err(PluginError::new(
            "PLUGIN_BROWSER_UNAVAILABLE",
            "The prepared feed host serves a local write plan.",
        ))
    }

    fn emit_plugin_event(&self, _plugin_id: &str, _event_name: &str, _payload: Value) {
        // The owning workflow publishes its events after journaling the result.
    }
}

fn normalize_batch(batch: NormalizedBarBatch) -> PluginResult<Vec<BarBatchFile>> {
    let mut unique = BTreeMap::new();
    for mut bar in batch.bars {
        bar.exchange = bar.exchange.trim().to_ascii_uppercase();
        bar.symbol = bar.symbol.trim().to_ascii_uppercase();
        for field in [&mut bar.series, &mut bar.isin] {
            *field = field
                .take()
                .map(|value| value.trim().to_ascii_uppercase())
                .filter(|value| !value.is_empty());
        }
        validate_component(&bar.exchange).map_err(PluginError::invalid_input)?;
        validate_component(&bar.symbol).map_err(PluginError::invalid_input)?;
        let date = NaiveDate::parse_from_str(&bar.date, "%Y-%m-%d").ok();
        if !date.is_some_and(|date| {
            (1..=9999).contains(&date.year()) && date.format("%Y-%m-%d").to_string() == bar.date
        }) || bar.exchange.len() > 16
            || bar.symbol.len() > 32
        {
            return Err(PluginError::invalid_input(format!(
                "Invalid date or binary identity for {}:{} on {}.",
                bar.exchange, bar.symbol, bar.date
            )));
        }
        let prices = [bar.open, bar.high, bar.low, bar.close];
        if prices.into_iter().chain(bar.prev_close).any(|price| {
            !price.is_finite() || price < 0.0 || price * f64::from(DEFAULT_SCALE) >= i64::MAX as f64
        }) || bar.high < bar.open.max(bar.close).max(bar.low)
            || bar.low > bar.open.min(bar.close)
            || bar.volume < 0
            || bar.open_interest < 0
        {
            return Err(PluginError::invalid_input(format!(
                "Invalid OHLC, previous close, volume or open interest for {}:{} on {}.",
                bar.exchange, bar.symbol, bar.date
            )));
        }
        let key = (bar.exchange.clone(), bar.date.clone(), bar.symbol.clone());
        match unique.entry(key) {
            Entry::Occupied(entry) if entry.get() == &bar => {}
            Entry::Occupied(_) => {
                return Err(PluginError::invalid_input(format!(
                    "Conflicting bars for {}:{} on {}.",
                    bar.exchange, bar.symbol, bar.date
                )));
            }
            Entry::Vacant(entry) => {
                entry.insert(bar);
            }
        }
    }

    let mut groups = BTreeMap::<_, Vec<_>>::new();
    for ((exchange, date, _), bar) in unique {
        let scale = |price: f64| (price * f64::from(DEFAULT_SCALE)).round() as i64;
        groups
            .entry((exchange, date))
            .or_default()
            .push(BarBatchRow {
                symbol: bar.symbol,
                instrument_name: bar.instrument_name.unwrap_or_default(),
                series: bar.series.unwrap_or_default(),
                isin: bar.isin.unwrap_or_default(),
                trade_date: bar.date.clone(),
                open: bar.open,
                high: bar.high,
                low: bar.low,
                close: bar.close,
                prev_close: bar.prev_close,
                volume: bar.volume,
                oi: bar.open_interest,
                trades: None,
                binary_record: EodRecord {
                    date: date_to_u32(&bar.date),
                    flags: 0,
                    open: scale(bar.open),
                    high: scale(bar.high),
                    low: scale(bar.low),
                    close: scale(bar.close),
                    prev_close: scale(bar.prev_close.unwrap_or_default()),
                    volume: bar.volume as u64,
                    oi: bar.open_interest as u64,
                },
            });
    }
    Ok(groups
        .into_iter()
        .map(|((exchange, trade_date), rows)| BarBatchFile {
            exchange,
            trade_date,
            max_volume: rows
                .iter()
                .map(|row| row.volume as u64)
                .max()
                .unwrap_or_default(),
            rows,
            debug: None,
        })
        .collect())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::database::binary_eod::BinaryEodFile;
    use crate::database::price_store_operation_lock::test_price_store_scope;
    use crate::database::{prepare_database_connection, PriceStorageMode};
    use eod_plugin_sdk::v1::NormalizedBar;
    use rusqlite::Connection;
    use std::fs;

    const PLUGIN: &str = "india-bhavcopy";

    fn fixture() -> tempfile::TempDir {
        let fixtures = Path::new(env!("CARGO_MANIFEST_DIR"))
            .parent()
            .unwrap()
            .join("tmp/fixtures/p2b-feed");
        fs::create_dir_all(&fixtures).unwrap();
        tempfile::tempdir_in(fixtures).unwrap()
    }

    fn batch(bars: Vec<NormalizedBar>, replace_existing: bool) -> NormalizedBarBatch {
        NormalizedBarBatch {
            source_plugin_id: PLUGIN.into(),
            batch_label: "normalized test".into(),
            bars,
            replace_existing,
        }
    }

    fn bar(date: &str, price: f64) -> NormalizedBar {
        NormalizedBar {
            exchange: "NSE".into(),
            symbol: "FEEDTEST".into(),
            date: date.into(),
            open: price,
            high: price + 2.0,
            low: price - 1.0,
            close: price + 1.0,
            prev_close: Some(price - 1.0),
            volume: 100,
            open_interest: 0,
            series: Some("EQ".into()),
            isin: None,
            instrument_name: Some("Feed Test".into()),
        }
    }

    #[test]
    fn p2b_prepared_feed_preserves_exact_binary_fields_and_duplicate_order() {
        let temp = fixture();
        let first = EodRecord {
            date: 20260105,
            flags: 4,
            open: i64::MAX - 12,
            high: i64::MAX - 10,
            low: i64::MAX - 18,
            close: i64::MAX - 11,
            prev_close: i64::MAX - 15,
            volume: u64::MAX - 11,
            oi: u64::MAX - 12,
        };
        let last = EodRecord {
            flags: 8,
            close: i64::MAX - 10,
            ..first
        };
        let result = ingest_prepared_binary_bars(
            temp.path(),
            "core-manual-import",
            "BSE",
            "600314",
            vec![first, last],
            BinaryWriteDurability::Immediate,
            None,
        )
        .unwrap();
        assert_eq!(result.stats.inserted_dates, vec![20260105]);
        assert_eq!(result.diagnostics.deferred_sync_calls, 0);
        let binary = BinaryEodFile::open(temp.path().join("eod_data/BSE/600314.eod")).unwrap();
        assert_eq!(binary.read_all().unwrap(), vec![last]);
    }

    #[cfg(feature = "plugin-india-bhavcopy")]
    #[test]
    fn p2b_normalized_command_cannot_bypass_nifty_historical_review() {
        use crate::plugin_host::{dispatch_plugin_command_with_context, PluginCommandInput};
        use eod_plugin_sdk::v1::HostContext;

        let temp = fixture();
        let registry = crate::plugin_host::BackendPluginRegistry::new();
        crate::india_plugins::register_builtin_plugins_into(&registry).unwrap();
        let host = CoreDataFeedHost::new(None, temp.path(), PLUGIN);
        let ctx = HostContext::new()
            .with_database_folder(temp.path())
            .with_data_feed(&host);
        let input = batch(
            vec![NormalizedBar {
                exchange: "NSE_INDEX".into(),
                symbol: "Nifty 50".into(),
                ..bar("2026-01-05", 12.0)
            }],
            false,
        );
        let error = dispatch_plugin_command_with_context(
            &registry,
            &ctx,
            PluginCommandInput {
                plugin_id: PLUGIN.into(),
                action: "ingest_normalized_bars".into(),
                payload: serde_json::to_value(input).unwrap(),
            },
        )
        .unwrap_err();
        assert!(error.contains("PLUGIN_REVIEW_REQUIRED"), "{error}");
        assert!(!temp.path().join("eod_data").exists());
    }

    #[test]
    fn p2b_host_takes_price_store_permit_before_canonical_access() {
        let _scope = test_price_store_scope();
        let _permit =
            try_acquire_price_store_operation(PriceStoreOperationKind::ManualImport).unwrap();
        let host = CoreDataFeedHost::new(None, Path::new("missing-p2b-database"), PLUGIN);
        let result = host.ingest_bars(batch(vec![bar("2026-01-02", 10.0)], false));
        let err = result.unwrap_err();
        assert_eq!(err.code, "PRICE_STORE_OPERATION_BUSY");
        assert!(err.retryable);
    }

    #[test]
    fn p2b_host_refuses_database_manifest_outside_active_folder() {
        let _scope = test_price_store_scope();
        let temp = fixture();
        let folder = temp.path().join("active");
        fs::create_dir(&folder).unwrap();
        fs::write(
            folder.join(super::super::DATABASE_MANIFEST_FILE),
            r#"{"format":"eod-chart-db","version":1,"name":"Fixture","dbFile":"../market.sqlite3","createdAt":""}"#,
        ).unwrap();
        let host = CoreDataFeedHost::new(None, &folder, PLUGIN);
        let error = host
            .ingest_bars(batch(vec![bar("2026-01-02", 10.0)], false))
            .unwrap_err();
        assert_eq!(
            error.message,
            "The active database file must be in its folder."
        );
    }

    #[test]
    fn p2b_host_checkpoints_canonical_bars_and_counts_insert_replace_skip() {
        let _scope = test_price_store_scope();
        let temp = fixture();
        let (_, db) = load_database_file_info(temp.path()).unwrap();
        let connection = Connection::open(&db).unwrap();
        prepare_database_connection(&connection).unwrap();
        assert_eq!(
            crate::database::get_price_storage_mode(&connection).unwrap(),
            PriceStorageMode::Hybrid
        );
        drop(connection);
        let host = CoreDataFeedHost::new(None, temp.path(), PLUGIN);

        #[cfg(not(feature = "plugin-india-bhavcopy"))]
        let ingest = |input| host.ingest_bars(input).unwrap();
        #[cfg(feature = "plugin-india-bhavcopy")]
        let registry = crate::plugin_host::BackendPluginRegistry::new();
        #[cfg(feature = "plugin-india-bhavcopy")]
        crate::india_plugins::register_builtin_plugins_into(&registry).unwrap();
        #[cfg(feature = "plugin-india-bhavcopy")]
        let ingest = |input| {
            use crate::plugin_host::{dispatch_plugin_command_with_context, PluginCommandInput};
            use eod_plugin_sdk::v1::HostContext;
            let ctx = HostContext::new()
                .with_database_folder(temp.path())
                .with_data_feed(&host);
            let value = dispatch_plugin_command_with_context(
                &registry,
                &ctx,
                PluginCommandInput {
                    plugin_id: PLUGIN.into(),
                    action: "ingest_normalized_bars".into(),
                    payload: serde_json::to_value(input).unwrap(),
                },
            )
            .unwrap();
            serde_json::from_value::<IngestReceipt>(value).unwrap()
        };

        let first = bar("2026-01-05", 12.0);
        let initial = ingest(batch(vec![first.clone(), first], false));
        assert!(initial.session_id.is_some());
        assert!(!initial.checkpoint_pending);
        assert_eq!(
            (
                initial.rows_received,
                initial.rows_inserted,
                initial.rows_replaced,
                initial.rows_skipped
            ),
            (2, 1, 0, 1)
        );
        let path = temp.path().join("eod_data/NSE/FEEDTEST.eod");
        let first_bytes = fs::read(&path).unwrap();
        let skipped = ingest(batch(vec![bar("2026-01-05", 100.0)], false));
        assert_eq!(
            (
                skipped.rows_inserted,
                skipped.rows_replaced,
                skipped.rows_skipped
            ),
            (0, 0, 1)
        );
        assert_eq!(fs::read(&path).unwrap(), first_bytes);
        #[cfg(windows)]
        let file_id = || super::super::database_deletion::identity(&path).unwrap();
        #[cfg(windows)]
        let original_id = file_id();

        let append = ingest(batch(vec![bar("2026-01-06", 14.0)], false));
        assert_eq!(
            (
                append.rows_inserted,
                append.rows_replaced,
                append.rows_skipped
            ),
            (1, 0, 0)
        );
        assert!(!append.checkpoint_pending);
        #[cfg(windows)]
        assert_eq!(file_id(), original_id);
        let connection = Connection::open(&db).unwrap();
        connection
            .execute(
                "UPDATE eod_prices SET trades=25 WHERE date='2026-01-06'",
                [],
            )
            .unwrap();
        drop(connection);
        let repair = ingest(batch(
            vec![bar("2026-01-02", 10.0), bar("2026-01-06", 15.0)],
            true,
        ));
        assert_eq!(
            (
                repair.rows_inserted,
                repair.rows_replaced,
                repair.rows_skipped
            ),
            (1, 1, 0)
        );
        #[cfg(windows)]
        assert_ne!(file_id(), original_id);
        let same = ingest(batch(vec![bar("2026-01-06", 15.0)], true));
        assert_eq!(
            (same.rows_inserted, same.rows_replaced, same.rows_skipped),
            (0, 0, 1)
        );

        let validated = crate::database::binary_eod::open_validated(&path).unwrap();
        assert_eq!(validated.record_count, 3);
        let records = BinaryEodFile::open(&path)
            .unwrap()
            .read_range(20260102, 20260106)
            .unwrap();
        assert_eq!(
            records
                .iter()
                .map(|r| (r.date, r.close))
                .collect::<Vec<_>>(),
            vec![(20260102, 110000), (20260105, 130000), (20260106, 160000)]
        );
        assert!(
            crate::database::eod_write_journal::load_pending_sessions(temp.path())
                .unwrap()
                .is_empty()
        );
        let connection = Connection::open(db).unwrap();
        let count: i64 = connection
            .query_row("SELECT count(*) FROM eod_prices", [], |row| row.get(0))
            .unwrap();
        assert_eq!(count, 3);
        let trades: i64 = connection
            .query_row(
                "SELECT trades FROM eod_prices WHERE date='2026-01-06'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(trades, 25);
    }
}
