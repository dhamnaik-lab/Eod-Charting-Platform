//! The import of the plugin on the price store of the app: an interruption, the recovery
//! and the checkpoint, and a batch that has nothing to download.
use super::test_support::*;
use super::types::*;
use crate::database::eod_write_journal::{
    handle_from_loaded, load_pending_sessions, update_session_state,
};
use crate::database::price_store::CorePriceStore;
use crate::database::set_price_storage_mode;
use eod_feed_kit::batch::BatchStop;
use eod_feed_kit::host::{BrowserRequest, FeedHost, PriceStore};
use eod_plugin_india_bhavcopy::batch_run::{finish_batch, run_batch};
use eod_plugin_india_bhavcopy::daily_import::import_staged_csv_downloads;
use eod_plugin_india_bhavcopy::import_recovery::{checkpoint_pending, recover_pending};
use eod_plugin_india_bhavcopy::run_host::RunHost;
use std::any::Any;
use std::path::PathBuf;
use std::sync::atomic::AtomicBool;

/// The app as a test sees it: it notes what the plugin says and asks for.
#[derive(Default)]
struct TestHost {
    told: Mutex<Vec<String>>,
    busy: bool,
}

impl TestHost {
    fn note(&self, text: impl Into<String>) {
        self.told.lock().unwrap().push(text.into());
    }

    /// Whether these were told in this order. Forgets everything.
    fn told(&self, parts: &[&str]) -> bool {
        let told = std::mem::take(&mut *self.told.lock().unwrap());
        let mut lines = told.iter();
        let all = parts
            .iter()
            .all(|part| lines.any(|line| line.contains(part)));
        if !all {
            println!("{}", told.join("\n"));
        }
        all
    }
}

impl FeedHost for TestHost {
    fn progress(&self, _percent: u32, message: String) {
        self.note(message);
    }
    fn log(&self, level: &str, event: &str, _detail: Option<&str>) {
        self.note(format!("{level} {event}"));
    }
    fn data_folder(&self) -> Result<PathBuf, String> {
        Err("not needed".into())
    }
    fn collect_in_browser(
        &self,
        _request: Arc<dyn BrowserRequest>,
        _cancelled: Arc<AtomicBool>,
    ) -> Result<Vec<u8>, String> {
        Err("not needed".into())
    }
}

impl RunHost for TestHost {
    fn store(&self) -> &dyn PriceStore {
        &CorePriceStore
    }
    fn show_result(&self, result: &DownloadResult) {
        self.note(format!("result {} {}", result.exchange, result.trade_date));
    }
    fn has_open(&self, _database: &Path) -> Result<bool, String> {
        Ok(true)
    }
    fn hold_prices(&self) -> Result<Box<dyn Any>, String> {
        if self.busy {
            return Err("PRICE_STORE_OPERATION_BUSY".into());
        }
        self.note("prices held");
        Ok(Box::new(()))
    }
    fn prices_changed(&self) -> Result<(), String> {
        self.note("prices changed");
        Ok(())
    }
    fn checkpoint_later(&self) {
        self.note("checkpoint later");
    }
}

struct Store {
    folder: tempfile::TempDir,
    database: PathBuf,
    host: TestHost,
}

impl Store {
    fn new() -> Self {
        let folder = tempfile::tempdir().unwrap();
        let database = folder.path().join("test.db");
        let connection = open_prepared_fixture_connection(&database).unwrap();
        set_price_storage_mode(&connection, PriceStorageMode::Binary).unwrap();
        Self {
            folder,
            database,
            host: TestHost::default(),
        }
    }

    /// One NSE file with two shares.
    fn import(&self, day: u32) -> AppResult<Vec<DownloadResult>> {
        let date = NaiveDate::from_ymd_opt(2023, 12, day).unwrap();
        let stamp = date.format("%d-%b-%Y").to_string().to_uppercase();
        let close = 100 + day;
        let csv = format!(
            "SYMBOL,SERIES,OPEN,HIGH,LOW,CLOSE,TOTTRDQTY,TIMESTAMP,ISIN\n\
             AAA,EQ,{close},{close},{close},{close},10,{stamp},INE000A01001\n\
             BBB,EQ,{close},{close},{close},{close},20,{stamp},INE000B01001"
        );
        let staged = StagedDownload {
            task: DownloadTask {
                exchange: "NSE".into(),
                trade_date: date.to_string(),
                candidates: generate_nse_candidates(date, None),
            },
            content: StagedDownloadContent::Csv(csv),
        };
        import_staged_csv_downloads(
            &self.host,
            &CorePriceStore,
            &self.database,
            vec![staged],
            &nse_range("2023-12-01", "2023-12-31"),
            &Mutex::new(()),
            &BatchStop::default(),
        )
        .map(|(results, _)| results)
    }

    fn recover(&self) -> AppResult<()> {
        recover_pending(&self.host, &CorePriceStore, &self.database)
    }

    fn price_file(&self, symbol: &str) -> PathBuf {
        self.folder
            .path()
            .join(format!("eod_data/NSE/{symbol}.eod"))
    }

    fn dates(&self, symbol: &str) -> Vec<u32> {
        let file = BinaryEodFile::open(self.price_file(symbol)).unwrap();
        file.read_all().unwrap().iter().map(|r| r.date).collect()
    }

    fn proven(&self, date: &str) -> bool {
        let connection = open_database_connection(&self.database).unwrap();
        storage_mode_load_imported_trade_dates(&connection, "NSE", date, date)
            .unwrap()
            .dates
            .contains(date)
    }

    fn interrupt(&self, state: RecoverySessionState) {
        let sessions = load_pending_sessions(self.folder.path()).unwrap();
        assert_eq!(sessions.len(), 1);
        update_session_state(&mut handle_from_loaded(&sessions[0]), state, None).unwrap();
    }

    fn waiting(&self) -> usize {
        load_pending_sessions(self.folder.path()).unwrap().len()
    }
}

fn nse_range(start: &str, end: &str) -> BatchDownloadConfig {
    serde_json::from_value(serde_json::json!({
        "mode": "range", "startDate": start, "endDate": end, "workers": 2,
        "excludedSeries": [],
        "exchanges": {"nse": true, "bse": false, "nseIndex": false, "bseIndex": false},
    }))
    .unwrap()
}

#[test]
fn an_import_waits_for_its_checkpoint_and_the_next_one_waits_for_it() {
    let store = Store::new();
    // New files are synced at once, so nothing waits.
    let results = store.import(4).unwrap();
    assert_eq!(results[0].outcome, DownloadOutcome::Imported);
    assert_eq!(store.waiting(), 0);
    assert!(store.proven("2023-12-04"));
    assert!(store.host.told(&[
        "recovery journal prepared",
        "staged CSV timings: parse 1 jobs / 2 rows",
        "binary write stats: workers 2; inserted dates 2",
        "INFO bhavcopy-recovery-checkpointed",
        "immediate checkpoint complete",
    ]));

    // New bars at the end of known files are synced by the checkpoint.
    store.import(5).unwrap();
    assert_eq!(store.waiting(), 1);
    assert_eq!(store.dates("AAA"), [20231204, 20231205]);
    assert!(!store.proven("2023-12-05"));
    let refused = store.import(6).unwrap_err();
    assert!(
        refused.starts_with("CANONICAL_PRICE_STORE_INTERRUPTED"),
        "{refused}"
    );
    store.host.told(&[]);
    assert_eq!(
        checkpoint_pending(&store.host, &CorePriceStore, &store.database).unwrap(),
        1
    );
    assert!(store.host.told(&[
        "Background checkpoint started",
        "Background checkpoint complete"
    ]));
    assert_eq!(store.waiting(), 0);
    assert!(store.proven("2023-12-05"));
}

#[test]
fn an_interrupted_import_is_finished_from_its_journal() {
    let whole = Store::new();
    let broken = Store::new();
    for store in [&whole, &broken] {
        store.import(4).unwrap();
        store.import(5).unwrap();
    }
    whole.recover().unwrap();
    assert!(whole
        .host
        .told(&["Recovering 1 pending", "Checkpointed prior buffered"]));

    // The write stopped in the middle: one file has the new bar, the other does not.
    broken.interrupt(RecoverySessionState::Applying);
    let path = broken.price_file("BBB");
    let bytes = fs::read(&path).unwrap();
    let mut old = bytes[..bytes.len() - RECORD_SIZE].to_vec();
    old[8..12].copy_from_slice(&1_u32.to_le_bytes());
    fs::write(&path, old).unwrap();
    assert_eq!(broken.dates("BBB"), [20231204]);

    broken.host.told(&[]);
    broken.recover().unwrap();
    assert!(broken.host.told(&[
        "Recovering 1 pending",
        "INFO bhavcopy-recovery-complete",
        "(2 rows)"
    ]));
    assert_eq!(broken.waiting(), 0);
    for symbol in ["AAA", "BBB"] {
        assert_eq!(
            fs::read(broken.price_file(symbol)).unwrap(),
            fs::read(whole.price_file(symbol)).unwrap(),
            "{symbol}"
        );
    }
    broken.import(6).unwrap();
}

#[test]
fn an_import_whose_prices_are_safe_only_publishes_the_index_of_its_files() {
    let store = Store::new();
    store.import(4).unwrap();
    store.host.told(&[]);
    // A repair of bars that exist is synced during the write. It stopped just before the
    // index of the files was published.
    let csv = "SYMBOL,SERIES,OPEN,HIGH,LOW,CLOSE,TOTTRDQTY,TIMESTAMP,ISIN\n\
               AAA,EQ,104,104,104,104,10,04-DEC-2023,INE000A01001";
    let file = parse_bhavcopy_csv(csv, "NSE", "2023-12-04", &[]).unwrap();
    let config = nse_range("2023-12-04", "2023-12-04");
    let (mut session, _, _) =
        prepare_bhavcopy_recovery_session(&store.database, &config, &[file]).unwrap();
    update_session_state(&mut session, RecoverySessionState::Checkpointing, None).unwrap();

    let before = fs::read(store.price_file("AAA")).unwrap();
    store.recover().unwrap();
    assert!(store.host.told(&[
        "Recovering 1 pending",
        "INFO bhavcopy-state-publication-resume-complete",
    ]));
    assert_eq!(store.waiting(), 0);
    assert_eq!(fs::read(store.price_file("AAA")).unwrap(), before);
}

#[test]
fn a_batch_holds_the_prices_recovers_and_then_finds_a_weekend() {
    let store = Store::new();
    store.import(4).unwrap();
    store.import(5).unwrap();
    store.host.told(&[]);

    let weekend = || nse_range("2023-12-09", "2023-12-10");
    let host: Arc<dyn RunHost> = Arc::new(TestHost {
        busy: true,
        ..TestHost::default()
    });
    let busy = run_batch(&host, &store.database, weekend(), &BatchStop::default());
    assert_eq!(busy.err().unwrap(), "PRICE_STORE_OPERATION_BUSY");
    assert_eq!(store.waiting(), 1, "nothing may run without the permit");

    let told = Arc::new(TestHost::default());
    let host: Arc<dyn RunHost> = told.clone();
    let run = run_batch(&host, &store.database, weekend(), &BatchStop::default());
    let report = finish_batch(&*host, &store.database, run, false).unwrap();
    assert!(told.told(&[
        "prices held",
        "Checkpointed prior buffered",
        "INFO bhavcopy-write-start",
        "Download jobs: 0",
        "result NSE 2023-12-09",
        "result NSE 2023-12-10",
        "INFO bhavcopy-write-complete",
        "non-trading calendar days: 2; imported rows: 0",
    ]));
    assert_eq!(store.waiting(), 0);
    assert!(report.no_new_quotation_writes);
    assert!(!report.cancelled);
    assert_eq!(report.results.len(), 2);
}
