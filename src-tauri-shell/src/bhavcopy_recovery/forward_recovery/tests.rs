use super::*;
use std::os::windows::fs::FileTimesExt;
use tempfile::TempDir;
static SERIAL: Mutex<()> = Mutex::new(());

struct Fixture {
    _root: TempDir,
    folder: PathBuf,
    control: PathBuf,
    directory: PathBuf,
    plan: Plan,
}

impl Fixture {
    fn new() -> Self {
        let root = Path::new(env!("CARGO_MANIFEST_DIR"))
            .parent()
            .unwrap()
            .join("tmp")
            .join("fixtures")
            .join("bhav-recovery-01b");
        fs::create_dir_all(&root).unwrap();
        let root = tempfile::Builder::new()
            .prefix("forward-")
            .tempdir_in(root)
            .unwrap();
        let folder = root.path().join("synthetic-db");
        let control = root.path().join("control");
        fs::create_dir(&folder).unwrap();
        fs::create_dir(&control).unwrap();
        let folder = fs::canonicalize(folder).unwrap();
        let main = folder.join(MAIN);
        fs::write(folder.join("database.json"), br#"{"format":"eod-chart-db","version":1,"name":"synthetic","dbFile":"market-data.sqlite3"}"#).unwrap();
        {
            let db = Connection::open(&main).unwrap();
            db.execute_batch("CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT); INSERT INTO settings VALUES('price_storage_mode','binary');
                CREATE TABLE instruments(symbol TEXT,exchange TEXT,series TEXT);
                CREATE TABLE download_log(status TEXT); INSERT INTO download_log VALUES('partial');
                CREATE TABLE bhavcopy_download_attempts(outcome TEXT); INSERT INTO bhavcopy_download_attempts VALUES('partialCoverage');
                PRAGMA journal_mode=WAL; INSERT INTO download_log VALUES('error');").unwrap();
            let mut persist = 1i32;
            // Retain the committed WAL on close so the read-only and rollback paths exercise it.
            unsafe {
                assert_eq!(
                    rusqlite::ffi::sqlite3_file_control(
                        db.handle(),
                        c"main".as_ptr(),
                        rusqlite::ffi::SQLITE_FCNTL_PERSIST_WAL,
                        (&mut persist as *mut i32).cast()
                    ),
                    rusqlite::ffi::SQLITE_OK
                );
            }
        }
        assert!(folder.join("market-data.sqlite3-wal").is_file());
        fs::create_dir_all(folder.join("eod_data/BSE")).unwrap();
        let mut proofs = Vec::new();
        let mut rows = Vec::new();
        let mut baselines = Vec::new();
        let mut missing_bytes = 0usize;
        for (symbol, missing, new) in [
            ("AAA", true, false),
            ("BBB", true, false),
            ("CCC", false, false),
            ("DDD", false, true),
        ] {
            let mut prefix = Vec::new();
            if !new {
                prefix.push(EodRecord {
                    date: 20261109,
                    flags: 9,
                    open: 100000,
                    high: 100001,
                    low: 99999,
                    close: 100000,
                    prev_close: 98000,
                    volume: 99,
                    oi: 2,
                });
            }
            let prefix_count = prefix.len();
            let before = if new {
                0
            } else {
                (HEADER_SIZE + RECORD_SIZE) as u64
            };
            let path = folder.join("eod_data/BSE").join(format!("{symbol}.eod"));
            let history = hex_digest(Sha256::digest(
                prefix.iter().flat_map(encode_record).collect::<Vec<_>>(),
            ));
            let mut tail = Vec::new();
            for (i, (trade_date, date, close)) in [
                ("2026-11-11", 20261111, 607924000),
                ("2026-11-12", 20261112, 615185000),
                ("2026-11-13", 20261113, 610341000),
            ]
            .into_iter()
            .enumerate()
            {
                let row = RecoveryJournalRow {
                    exchange: "BSE".into(),
                    symbol: symbol.into(),
                    instrument_name: symbol.into(),
                    series: "A".into(),
                    isin: String::new(),
                    trade_date: trade_date.into(),
                    open: close as f64 / 10000.,
                    high: close as f64 / 10000.,
                    low: close as f64 / 10000.,
                    close: close as f64 / 10000.,
                    prev_close: None,
                    volume: 25,
                    oi: 0,
                    trades: None,
                    binary_date: date,
                    binary_flags: 2,
                    binary_open: close,
                    binary_high: close,
                    binary_low: close,
                    binary_close: close,
                    binary_prev_close: if symbol == "BBB" && i == 1 {
                        1040000
                    } else {
                        0
                    },
                    binary_volume: 25,
                    binary_oi: 0,
                };
                tail.push(BhavcopyBinaryRecord {
                    file_index: i,
                    record: encode_journal(&row),
                });
                rows.push(row);
            }
            if !missing {
                fill_missing_prev_close(&mut tail);
                prefix.extend(tail.into_iter().map(|r| r.record));
            }
            BinaryEodFile::write_all(&path, symbol, "BSE", DEFAULT_SCALE, &mut prefix).unwrap();
            if missing {
                missing_bytes += before as usize;
            }
            baselines.push(RecoveryBinaryBaseline {
                exchange: "BSE".into(),
                symbol: symbol.into(),
                existed_before: !new,
                kind: if new {
                    RecoveryBinaryBaselineKind::Conservative
                } else {
                    RecoveryBinaryBaselineKind::AppendNewest
                },
                record_count: prefix_count as u32,
                price_scale: DEFAULT_SCALE,
                file_length: before,
                target_dates: vec![20261111, 20261112, 20261113],
            });
            proofs.push(FileProof {
                exchange: "BSE".into(),
                symbol: symbol.into(),
                sha256: sha256_file(&path).unwrap(),
                historical_sha256: history,
                missing,
            });
        }
        fs::write(folder.join("unrelated.txt"), b"preserve independently").unwrap();
        let generation = {
            let mut index = BinaryStateIndex::open(&folder).unwrap();
            index.rebuild().unwrap();
            index.read_metadata().unwrap().index_generation
        };
        {
            let c = Connection::open(folder.join(INDEX)).unwrap();
            c.execute(
                "DELETE FROM eod_binary_state WHERE exchange='BSE' AND symbol='DDD'",
                [],
            )
            .unwrap();
        }
        let key = CanonicalAccess::sqlite_key_for_file(&main).unwrap();
        let mut session = create_prepared_session(
            &folder,
            RecoverySessionSpec {
                sqlite_key: Some(key.clone()),
                mode: "Range".into(),
                requested_start_date: "2026-11-11".into(),
                requested_end_date: "2026-11-13".into(),
                selected_exchanges: vec!["BSE".into()],
                excluded_series: Vec::new(),
                download_workers: 1,
                binary_workers: 1,
                price_storage_mode: "binary".into(),
                jobs: [11, 12, 13]
                    .into_iter()
                    .map(|day| RecoveryJobSummary {
                        exchange: "BSE".into(),
                        trade_date: format!("2026-11-{day}"),
                        row_count: 4,
                        max_volume: 25,
                    })
                    .collect(),
                binary_baselines: baselines,
                rows,
            },
        )
        .unwrap();
        update_session_state(
            &mut session,
            RecoverySessionState::RecoveryError,
            Some("synthetic".into()),
        )
        .unwrap();
        let evidence = control.join("synthetic-evidence.txt");
        fs::write(&evidence, b"authoritative fixture inventory").unwrap();
        let mut plan = Plan {
            schema: 1,
            database: folder.clone(),
            sqlite_key: key,
            session: session.manifest.session_id,
            manifest_sha256: sha256_file(&session.directory.join(MANIFEST_FILE)).unwrap(),
            journal_sha256: session.manifest.journal_sha256,
            baselines_sha256: session.manifest.binary_baselines_sha256,
            generation,
            missing_index_rows: 1,
            main_files: family(MAIN)
                .chain(["database.json".into()])
                .map(|name| {
                    let v = optional_observation(&folder.join(&name))
                        .unwrap()
                        .map(|s| s.sha256);
                    (name, v)
                })
                .collect(),
            inventory_sha256: String::new(),
            index_sha256: String::new(),
            unrelated_index_sha256: String::new(),
            counts: [
                ("normalized", 4),
                ("journal_rows", 12),
                ("files", 4),
                ("replace_files", 2),
                ("restore_rows", 6),
                ("retain_files", 2),
                ("retain_rows", 6),
                ("replace_bytes", missing_bytes),
            ]
            .into_iter()
            .map(|(k, v)| (k.into(), v))
            .collect(),
            source_evidence: BTreeMap::from([(evidence.clone(), sha256_file(&evidence).unwrap())]),
            files: proofs,
        };
        let (_, loaded) = load_exact_session(&plan, &folder).unwrap();
        let targets = preflight_targets(&plan, &folder, &loaded, false).unwrap();
        let state = index_view(&folder, &plan, &targets).unwrap();
        let unrelated = inventory(&folder, &session.directory, &targets).unwrap();
        plan.inventory_sha256 = unrelated;
        plan.index_sha256 = state.sha;
        plan.unrelated_index_sha256 = state.unrelated;
        Self {
            _root: root,
            folder,
            control,
            directory: session.directory,
            plan,
        }
    }

    fn args(&self, operation: &str) -> Vec<OsString> {
        let file = self.control.join("plan.json");
        let bytes = serde_json::to_vec(&self.plan).unwrap();
        fs::write(&file, &bytes).unwrap();
        let mut args = vec![
            operation.into(),
            file.into_os_string(),
            hex_digest(Sha256::digest(bytes)).into(),
            self.control.as_os_str().to_owned(),
        ];
        if matches!(operation, "apply" | "resume" | "verify") {
            args.push(
                sha256_file(&self.control.join("rollback.json"))
                    .unwrap()
                    .into(),
            );
        }
        args
    }

    fn binary(&self, symbol: &str) -> PathBuf {
        self.folder
            .join("eod_data/BSE")
            .join(format!("{symbol}.eod"))
    }

    fn assert_blocked(&self) {
        assert!(has_pending_sessions(&self.folder).unwrap());
        assert_eq!(
            sha256_file(&self.directory.join(MANIFEST_FILE)).unwrap(),
            self.plan.manifest_sha256
        );
    }
}

#[test]
fn forward_recovery_preview_apply_and_repeat() {
    let _serial = SERIAL.lock().unwrap_or_else(|error| error.into_inner());
    let mut f = Fixture::new();
    action(&f.args("draft")).unwrap();
    action(&f.args("preview")).unwrap();
    f.assert_blocked();
    assert!(!f.folder.join(STAGE).exists());
    let orig = f.plan.sqlite_key.clone();
    f.plan.sqlite_key = "bad key".into();
    assert!(action(&f.args("preview"))
        .unwrap_err()
        .contains("identity mismatch"));
    f.plan.sqlite_key = orig;
    let original_session = std::mem::replace(&mut f.plan.session, "wrong-session".into());
    assert!(action(&f.args("preview"))
        .unwrap_err()
        .contains("session inventory"));
    f.plan.session = original_session;
    let evidence = f.plan.source_evidence.keys().next().unwrap().clone();
    fs::write(&evidence, b"bad").unwrap();
    assert!(action(&f.args("preview"))
        .unwrap_err()
        .contains("source evidence digest mismatch"));
    fs::write(&evidence, b"authoritative fixture inventory").unwrap();
    let mut args = f.args("preview");
    args[2] = "incorrect digest".into();
    assert!(action(&args).unwrap_err().contains("digest mismatch"));
    action(&f.args("backup")).unwrap();
    action(&f.args("apply")).unwrap();
    assert!(!has_pending_sessions(&f.folder).unwrap());
    action(&f.args("verify")).unwrap();
    action(&f.args("resume")).unwrap();
    assert!(action(&f.args("apply")).is_err());
    let rec = BinaryEodFile::open(f.binary("BBB"))
        .unwrap()
        .read_all()
        .unwrap();
    assert_eq!(rec[1].prev_close, 0);
    assert_eq!(rec[2].prev_close, 1040000);
    assert_eq!(rec[3].prev_close, 615185000);
    let rec = BinaryEodFile::open(f.binary("CCC"))
        .unwrap()
        .read_all()
        .unwrap();
    assert_eq!(rec[2].prev_close, 607924000);
    assert_eq!(rec[3].prev_close, 615185000);
    assert_eq!(
        sha256_file(&f.binary("CCC")).unwrap(),
        f.plan.files[2].sha256
    );
    let sqlite =
        Connection::open_with_flags(f.folder.join(MAIN), OpenFlags::SQLITE_OPEN_READ_ONLY).unwrap();
    assert_eq!(
        sqlite
            .query_row("SELECT count(*) FROM download_log", [], |r| r
                .get::<_, i64>(0))
            .unwrap(),
        2
    );
    assert_eq!(
        sqlite
            .query_row(
                "SELECT count(*) FROM sqlite_master WHERE name='bhavcopy_coverage_v1'",
                [],
                |r| r.get::<_, i64>(0)
            )
            .unwrap(),
        0
    );
}

#[test]
fn forward_recovery_interruptions_leave_gate_closed_until_verified() {
    let _serial = SERIAL.lock().unwrap_or_else(|error| error.into_inner());
    for step in [
        "before-first-replacement",
        "before-stage-flush",
        "after-replacement",
        "before-index",
        "after-index",
        "after-checkpoint-create",
        "before-checkpoint",
        "after-checkpoint",
    ] {
        let f = Fixture::new();
        action(&f.args("backup")).unwrap();
        let err = action_with_hook(&f.args("apply"), |point| {
            if point == step {
                return Err(format!("injected {step}"));
            }
            Ok(())
        })
        .unwrap_err();
        assert_eq!(err, format!("injected {step}"));
        if step != "after-checkpoint" {
            f.assert_blocked();
        }
        action(&f.args("resume")).unwrap();
        action(&f.args("verify")).unwrap();
    }
}

#[test]
fn forward_recovery_preflight_rejects_late_partial_and_changed_history() {
    let _serial = SERIAL.lock().unwrap_or_else(|error| error.into_inner());
    let f = Fixture::new();
    action(&f.args("backup")).unwrap();
    let path = f.binary("BBB");
    let original = fs::read(&path).unwrap();
    let mut changed = original.clone();
    changed[HEADER_SIZE + 8] ^= 1;
    fs::write(&path, changed).unwrap();
    assert!(action(&f.args("apply")).is_err());
    fs::write(&path, &original).unwrap();
    let (_, session) = load_exact_session(&f.plan, &f.folder).unwrap();
    let mut records = BinaryEodFile::open(&path).unwrap().read_all().unwrap();
    records.push(encode_journal(
        session.rows.iter().find(|r| r.symbol == "BBB").unwrap(),
    ));
    BinaryEodFile::write_all(&path, "BBB", "BSE", DEFAULT_SCALE, &mut records).unwrap();
    assert!(action(&f.args("apply")).is_err());
    assert_eq!(
        sha256_file(&f.binary("AAA")).unwrap(),
        f.plan.files[0].sha256
    );
    f.assert_blocked();
    assert!(!f.control.join("intent.json").exists());
    assert!(free_space(&f.folder, u64::MAX)
        .unwrap_err()
        .contains("Insufficient"));
}

#[test]
fn forward_recovery_interprocess_probe() {
    let Some(control) = std::env::var_os("EOD_FORWARD_TEST_CONTROL") else {
        return;
    };
    let path = PathBuf::from(control);
    let args: Vec<OsString> =
        serde_json::from_slice::<Vec<String>>(&fs::read(path.join("child.json")).unwrap())
            .unwrap()
            .into_iter()
            .map(OsString::from)
            .collect();
    let hook = std::env::var("EOD_FORWARD_TEST_CRASH").unwrap_or_default();
    let result = action_with_hook(&args, |point| {
        if point == hook {
            std::process::exit(81);
        }
        Ok(())
    });
    if hook.is_empty() {
        assert!(result.is_err());
        return;
    }
    panic!("Child never reached interruption point: {result:?}");
}

fn spawn_child(f: &Fixture, args: Vec<OsString>, crash: &str) -> std::process::Output {
    fs::write(
        f.control.join("child.json"),
        serde_json::to_vec(&args.iter().map(|a| a.to_string_lossy()).collect::<Vec<_>>()).unwrap(),
    )
    .unwrap();
    std::process::Command::new(std::env::current_exe().unwrap())
        .args([
            "--exact",
            "bhavcopy_recovery::forward_recovery::tests::forward_recovery_interprocess_probe",
            "--nocapture",
        ])
        .env("EOD_FORWARD_TEST_CONTROL", &f.control)
        .env("EOD_FORWARD_TEST_CRASH", crash)
        .output()
        .unwrap()
}

#[test]
fn forward_recovery_native_process_contention_and_crash() {
    let _serial = SERIAL.lock().unwrap_or_else(|error| error.into_inner());
    let f = Fixture::new();
    let guard = CanonicalAccess::lock_forward_recovery(&f.folder.join(MAIN)).unwrap();
    let busy = spawn_child(&f, f.args("preview"), "");
    assert!(busy.status.success(), "{busy:?}");
    drop(guard);
    action(&f.args("backup")).unwrap();
    let interrupted = spawn_child(&f, f.args("apply"), "after-replacement");
    assert_eq!(interrupted.status.code(), Some(81), "{interrupted:?}");
    f.assert_blocked();
    assert_ne!(
        sha256_file(&f.binary("AAA")).unwrap(),
        f.plan.files[0].sha256
    );
    assert_eq!(
        sha256_file(&f.binary("BBB")).unwrap(),
        f.plan.files[1].sha256
    );
    action(&f.args("resume")).unwrap();
    action(&f.args("verify")).unwrap();
}

#[test]
fn forward_recovery_wal_aware_scoped_restore() {
    let _serial = SERIAL.lock().unwrap_or_else(|error| error.into_inner());
    let f = Fixture::new();
    action(&f.args("backup")).unwrap();
    action(&f.args("apply")).unwrap();
    let root = f.control.join("rollback");
    let receipt: Rollback =
        serde_json::from_slice(&bounded(&f.control.join("rollback.json")).unwrap()).unwrap();
    // Fixture-only rehearsal. Reinstate the blocking manifest before restoring the other files.
    let original_manifest = path_key(
        f.directory
            .join(MANIFEST_FILE)
            .strip_prefix(&f.folder)
            .unwrap(),
    )
    .unwrap();
    database_use::atomic_write(
        &f.directory.join(MANIFEST_FILE),
        &bounded(&root.join(&original_manifest)).unwrap(),
    )
    .unwrap();
    f.assert_blocked();
    for name in ["eod_data/BSE/AAA.eod", "eod_data/BSE/BBB.eod", INDEX] {
        let snapshot = receipt.files[name].as_ref().unwrap();
        let mut input = readonly(&root.join(name)).unwrap();
        let path = f.folder.join(name);
        let mut out = OpenOptions::new()
            .write(true)
            .truncate(true)
            .open(&path)
            .unwrap();
        std::io::copy(&mut input, &mut out).unwrap();
        out.set_times(
            std::fs::FileTimes::new()
                .set_modified(snapshot.modified)
                .set_created(snapshot.created),
        )
        .unwrap();
        out.sync_all().unwrap();
        drop(out);
        let after = observed(&path).unwrap();
        assert_eq!(
            (
                after.sha256,
                after.modified,
                after.created,
                after.access_sha256
            ),
            (
                snapshot.sha256.clone(),
                snapshot.modified,
                snapshot.created,
                snapshot.access_sha256.clone()
            )
        );
    }
    let _main = guard_main(&f.plan, &f.folder).unwrap();
    assert_eq!(
        CanonicalAccess::sqlite_key_for_file(&f.folder.join(MAIN)).unwrap(),
        f.plan.sqlite_key
    );
    let (_, session) = load_exact_session(&f.plan, &f.folder).unwrap();
    let targets = preflight_targets(&f.plan, &f.folder, &session, false).unwrap();
    let view = index_view(&f.folder, &f.plan, &targets).unwrap();
    assert_eq!(view.sha, f.plan.index_sha256);
    assert_eq!(view.unrelated, f.plan.unrelated_index_sha256);
    assert_eq!(
        inventory(&f.folder, &f.directory, &targets).unwrap(),
        f.plan.inventory_sha256
    );
    f.assert_blocked();
}

#[test]
fn forward_recovery_sqlite_busy_keeps_checkpoint_closed() {
    let _serial = SERIAL.lock().unwrap_or_else(|error| error.into_inner());
    let f = Fixture::new();
    action(&f.args("backup")).unwrap();
    let held = std::cell::RefCell::new(None);
    let failed = action_with_hook(&f.args("apply"), |point| {
        if point == "before-index" {
            let index_writer = Connection::open(f.folder.join(INDEX)).unwrap();
            index_writer.execute_batch("BEGIN IMMEDIATE").unwrap();
            held.replace(Some(index_writer));
        }
        Ok(())
    });
    let reason = failed.unwrap_err();
    assert!(
        reason.contains("locked") || reason.contains("busy"),
        "{reason}"
    );
    f.assert_blocked();
    held.replace(None);
    action(&f.args("resume")).unwrap();
    action(&f.args("verify")).unwrap();
}

#[test]
fn forward_recovery_security_rejection_does_not_create_admission_evidence() {
    let _serial = SERIAL.lock().unwrap_or_else(|error| error.into_inner());
    let f = Fixture::new();
    let (_, mut session) = load_exact_session(&f.plan, &f.folder).unwrap();
    for job in &mut session.manifest.jobs {
        job.exchange = "NSE".into();
    }
    for row in &mut session.rows {
        row.exchange = "NSE".into();
        row.series = "N1".into();
    }
    let error = preflight_forward_admission(&f.folder.join(MAIN), &session).unwrap_err();
    assert!(
        error.contains("Current security admission rejects"),
        "{error}"
    );
    assert!(!f.folder.join("bhavcopy_admission").exists());
    f.assert_blocked();
}

#[test]
fn forward_recovery_checkpoint_interruption_and_legacy_residue() {
    let _serial = SERIAL.lock().unwrap_or_else(|error| error.into_inner());
    for (hook, legacy, partial) in [
        ("after-checkpoint-create", false, true),
        ("before-checkpoint", false, false),
        ("before-checkpoint", true, true),
        ("before-checkpoint", true, false),
    ] {
        let f = Fixture::new();
        action(&f.args("backup")).unwrap();
        let interrupted = spawn_child(&f, f.args("apply"), hook);
        assert_eq!(interrupted.status.code(), Some(81), "{interrupted:?}");
        f.assert_blocked();
        let stage = f.folder.join(STAGE);
        let mut path = stage.join(STAGED_CHECKPOINT);
        let bytes = fs::read(&path).unwrap();
        assert_eq!(bytes.is_empty(), hook == "after-checkpoint-create");
        if legacy {
            let legacy_path = stage.join("manifest.4242.3.tmp");
            fs::rename(&path, &legacy_path).unwrap();
            path = legacy_path;
        }
        if partial && !bytes.is_empty() {
            fs::write(&path, &bytes[..bytes.len() / 2]).unwrap();
        }
        let installed = sha256_file(&f.binary("AAA")).unwrap();
        action(&f.args("resume")).unwrap();
        assert_eq!(sha256_file(&f.binary("AAA")).unwrap(), installed);
        assert!(fs::read_dir(&stage).unwrap().next().is_none());
        action(&f.args("verify")).unwrap();
        action(&f.args("resume")).unwrap();
    }
}

#[test]
fn forward_recovery_rejects_entire_unexpected_staging_inventory_without_cleanup() {
    let _serial = SERIAL.lock().unwrap_or_else(|error| error.into_inner());
    let f = Fixture::new();
    action(&f.args("backup")).unwrap();
    let interrupted = spawn_child(&f, f.args("apply"), "before-checkpoint");
    assert_eq!(interrupted.status.code(), Some(81), "{interrupted:?}");
    let stage = f.folder.join(STAGE);
    let staged = stage.join(STAGED_CHECKPOINT);
    let good = fs::read(&staged).unwrap();
    for name in [
        "unrelated.tmp",
        "manifest.04242.3.tmp",
        "manifest.4242.3.tmp",
    ] {
        let unexpected = stage.join(name);
        fs::write(&unexpected, &good[..10]).unwrap();
        let err = action(&f.args("resume")).unwrap_err();
        assert!(err.contains("Unexpected staging inventory"), "{err}");
        assert_eq!(fs::read(&staged).unwrap(), good);
        assert_eq!(fs::read(&unexpected).unwrap(), &good[..10]);
        fs::remove_file(unexpected).unwrap();
    }
    let alias = f.control.join("checkpoint-hard-link");
    fs::hard_link(&staged, &alias).unwrap();
    let err = action(&f.args("resume")).unwrap_err();
    assert!(err.contains("Multiple file links"), "{err}");
    assert_eq!(fs::read(&alias).unwrap(), good);
    assert_eq!(fs::read(&staged).unwrap(), good);
    fs::remove_file(alias).unwrap();

    let foreign = f.control.join("foreign-checkpoint");
    fs::write(&foreign, b"outside fixture stage").unwrap();
    fs::remove_file(&staged).unwrap();
    match std::os::windows::fs::symlink_file(&foreign, &staged) {
        Ok(()) => {
            let err = action(&f.args("resume")).unwrap_err();
            assert!(err.contains("eparse point"), "{err}");
            assert_eq!(fs::read(&foreign).unwrap(), b"outside fixture stage");
            assert!(fs::symlink_metadata(&staged)
                .unwrap()
                .file_type()
                .is_symlink());
            fs::remove_file(&staged).unwrap();
        }
        Err(error) if error.raw_os_error() == Some(1314) => {
            println!("Symlink case unavailable in this test process: {error}");
        }
        Err(error) => panic!("Cannot create test symlink: {error}"),
    }
    fs::write(&staged, b"wrong checkpoint bytes").unwrap();
    let err = action(&f.args("resume")).unwrap_err();
    assert!(err.contains("not an approved prefix"), "{err}");
    assert_eq!(fs::read(&staged).unwrap(), b"wrong checkpoint bytes");
    f.assert_blocked();
    fs::write(staged, good).unwrap();
    action(&f.args("resume")).unwrap();
    action(&f.args("verify")).unwrap();
}
