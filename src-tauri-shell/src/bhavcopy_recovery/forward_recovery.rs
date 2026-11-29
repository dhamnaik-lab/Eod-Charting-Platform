//! Explicit Windows maintenance for an evidence-bound legacy recovery session.
use super::*;
use crate::bhavcopy::ingestion::{
    fill_missing_prev_close, lock_bhavcopy_checkpoint_lifecycle, preflight_forward_admission,
    BhavcopyBinaryRecord,
};
use crate::database::{
    binary_eod::{encode_record, EodRecord},
    database_use::{self, CanonicalAccess},
    storage_paths, try_acquire_price_store_operation, PriceStoreOperationKind,
};
use rusqlite::{Connection, OpenFlags};
use std::collections::{BTreeMap, BTreeSet};
use std::ffi::OsString;
use std::os::windows::{
    ffi::OsStrExt,
    fs::{MetadataExt, OpenOptionsExt},
};
use std::time::{SystemTime, UNIX_EPOCH};
use windows::core::PCWSTR;
use windows::Win32::Storage::FileSystem::{
    GetDiskFreeSpaceExW, FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT,
    FILE_READ_ATTRIBUTES, FILE_SHARE_READ, FILE_SHARE_WRITE,
};

const MAX_PLAN_BYTES: u64 = 32 * 1024 * 1024;
const MAIN: &str = "market-data.sqlite3";
const INDEX: &str = "eod_binary_state.sqlite";
const STAGE: &str = "forward-recovery-stage-v1";
const STAGED_BINARY: &str = "candidate.eod";
const STAGED_CHECKPOINT: &str = "manifest.checkpoint";
type Key = (String, String);
type Counts = BTreeMap<String, usize>;

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Plan {
    schema: u32,
    database: PathBuf,
    sqlite_key: String,
    session: String,
    manifest_sha256: String,
    journal_sha256: String,
    baselines_sha256: String,
    generation: i64,
    missing_index_rows: usize,
    main_files: BTreeMap<String, Option<String>>,
    inventory_sha256: String,
    index_sha256: String,
    unrelated_index_sha256: String,
    counts: Counts,
    source_evidence: BTreeMap<PathBuf, String>,
    files: Vec<FileProof>,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct FileProof {
    exchange: String,
    symbol: String,
    sha256: String,
    historical_sha256: String,
    missing: bool,
}

struct Target<'a> {
    path: PathBuf,
    baseline: &'a RecoveryBinaryBaseline,
    proof: &'a FileProof,
    tail: Vec<[u8; RECORD_SIZE]>,
    expected_sha256: String,
    first: Option<u32>,
    last: u32,
    missing: bool,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
struct Snapshot {
    sha256: String,
    size: u64,
    attributes: u32,
    access_sha256: String,
    modified: SystemTime,
    created: SystemTime,
    key: String,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Rollback {
    plan: String,
    files: BTreeMap<String, Option<Snapshot>>,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Completion {
    plan: String,
    rollback: String,
    counts: Counts,
    jobs: BTreeMap<String, [usize; 2]>,
    image_sha256: String,
    index_sha256: String,
    final_manifest_sha256: String,
}

fn io<T>(value: std::io::Result<T>) -> AppResult<T> {
    value.map_err(|error| error.to_string())
}

fn require(value: bool, message: impl Into<String>) -> AppResult<()> {
    if !value {
        return Err(message.into());
    }
    Ok(())
}

fn ordinary(path: &Path) -> AppResult<fs::Metadata> {
    let meta = io(fs::symlink_metadata(path))?;
    require(
        meta.file_attributes() & 0x400 == 0,
        format!("Reparse point: {}", path.display()),
    )?;
    Ok(meta)
}

fn readonly(path: &Path) -> AppResult<File> {
    require(
        ordinary(path)?.is_file(),
        format!("Expected file: {}", path.display()),
    )?;
    let f = io(OpenOptions::new()
        .read(true)
        .share_mode(FILE_SHARE_READ.0)
        .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT.0)
        .open(path))?;
    require(
        io(f.metadata())?.file_attributes() & 0x400 == 0,
        "Opened file is a reparse point",
    )?;
    require(
        CanonicalAccess::single_link(path)?,
        "Multiple file links are refused",
    )?;
    Ok(f)
}

fn access_digest(path: &Path) -> AppResult<String> {
    use windows::Win32::Security::{GetFileSecurityW, PSECURITY_DESCRIPTOR};
    let name = path
        .as_os_str()
        .encode_wide()
        .chain([0])
        .collect::<Vec<_>>();
    let name = PCWSTR(name.as_ptr());
    const OWNER_GROUP_DACL: u32 = 7;
    let mut count = 0;
    // This first call discovers the required size of the self-relative descriptor.
    let _ = unsafe { GetFileSecurityW(name, OWNER_GROUP_DACL, None, 0, &mut count) };
    require(
        count > 0 && count <= 1024 * 1024,
        "Cannot size the Windows security descriptor",
    )?;
    let mut data = vec![0u32; (count as usize).div_ceil(4)];
    let descriptor = PSECURITY_DESCRIPTOR(data.as_mut_ptr().cast());
    let capacity = (data.len() * 4) as u32;
    // The initialized, aligned buffer is large enough for the returned descriptor.
    unsafe {
        GetFileSecurityW(
            name,
            OWNER_GROUP_DACL,
            Some(descriptor),
            capacity,
            &mut count,
        )
    }
    .ok()
    .map_err(|error| error.to_string())?;
    require(
        count <= capacity,
        "Invalid Windows security descriptor size",
    )?;
    let bytes = unsafe { std::slice::from_raw_parts(data.as_ptr().cast::<u8>(), count as usize) };
    Ok(hex_digest(Sha256::digest(bytes)))
}

fn observed(path: &Path) -> AppResult<Snapshot> {
    let mut file = readonly(path)?;
    let meta = io(file.metadata())?;
    let mut hash = Sha256::new();
    let mut buffer = [0u8; 65536];
    loop {
        let count = io(file.read(&mut buffer))?;
        if count == 0 {
            break;
        }
        hash.update(&buffer[..count]);
    }
    Ok(Snapshot {
        sha256: hex_digest(hash.finalize()),
        size: meta.len(),
        attributes: meta.file_attributes(),
        access_sha256: access_digest(path)?,
        modified: io(meta.modified())?,
        created: io(meta.created())?,
        key: CanonicalAccess::sqlite_key_for_file(path)?,
    })
}

fn pin_directories<'a>(paths: impl IntoIterator<Item = &'a Path>) -> AppResult<Vec<File>> {
    let all = paths
        .into_iter()
        .flat_map(Path::ancestors)
        .collect::<BTreeSet<_>>();
    all.into_iter()
        .map(|p| {
            let directory = io(OpenOptions::new()
                .access_mode(FILE_READ_ATTRIBUTES.0)
                .share_mode((FILE_SHARE_READ | FILE_SHARE_WRITE).0)
                .custom_flags((FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT).0)
                .open(p))?;
            let meta = io(directory.metadata())?;
            require(
                meta.is_dir() && meta.file_attributes() & 0x400 == 0,
                format!("Cannot pin recovery directory: {}", p.display()),
            )?;
            Ok(directory)
        })
        .collect()
}

fn optional_observation(path: &Path) -> AppResult<Option<Snapshot>> {
    match fs::symlink_metadata(path) {
        Ok(_) => observed(path).map(Some),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error.to_string()),
    }
}

fn bounded(path: &Path) -> AppResult<Vec<u8>> {
    let mut bytes = Vec::new();
    io(readonly(path)?
        .take(MAX_PLAN_BYTES + 1)
        .read_to_end(&mut bytes))?;
    require(
        bytes.len() as u64 <= MAX_PLAN_BYTES,
        "Recovery evidence exceeds the size limit",
    )?;
    Ok(bytes)
}

fn family(name: &str) -> impl Iterator<Item = String> + '_ {
    ["", "-wal", "-shm", "-journal"]
        .into_iter()
        .map(move |suffix| format!("{name}{suffix}"))
}

fn path_key(relative: &Path) -> AppResult<String> {
    relative
        .components()
        .map(|c| match c {
            std::path::Component::Normal(name) => {
                let name = name.to_str().ok_or("Non-Unicode inventory name")?;
                storage_paths::validate_component(name)?;
                Ok(name)
            }
            _ => Err("Unexpected relative inventory path".into()),
        })
        .collect::<AppResult<Vec<_>>>()
        .map(|parts| parts.join("/"))
}

fn load_exact_session(plan: &Plan, folder: &Path) -> AppResult<(PathBuf, LoadedRecoverySession)> {
    storage_paths::validate_component(&plan.session)?;
    let sessions = folder.join(RECOVERY_ROOT).join(RECOVERY_SESSIONS);
    require(
        ordinary(&folder.join(RECOVERY_ROOT))?.is_dir(),
        "Recovery root is invalid",
    )?;
    require(
        ordinary(&sessions)?.is_dir(),
        "Recovery sessions path is invalid",
    )?;
    let directory = sessions.join(&plan.session);
    let entries = io(fs::read_dir(&sessions))?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?;
    require(
        entries.len() == 1 && entries[0].path() == directory && ordinary(&directory)?.is_dir(),
        "Unexpected recovery session inventory",
    )?;
    let entries = io(fs::read_dir(&directory))?
        .map(|entry| entry.map(|e| e.file_name()))
        .collect::<Result<BTreeSet<_>, _>>()
        .map_err(|e| e.to_string())?;
    require(
        entries
            == [MANIFEST_FILE, JOURNAL_FILE]
                .into_iter()
                .map(OsString::from)
                .collect(),
        "Unexpected session entries, temporary files or backup files",
    )?;
    let bytes = bounded(&directory.join(MANIFEST_FILE))?;
    let manifest: RecoverySessionManifest =
        serde_json::from_slice(&bytes).map_err(|e| e.to_string())?;
    require(
        manifest.schema_version == RECOVERY_SCHEMA_VERSION
            && manifest.session_id == plan.session
            && manifest.database_folder == folder.to_string_lossy()
            && manifest.sqlite_key.as_deref() == Some(plan.sqlite_key.as_str())
            && manifest.journal_file == JOURNAL_FILE
            && manifest.price_storage_mode == "binary"
            && matches!(
                manifest.state,
                RecoverySessionState::RecoveryError | RecoverySessionState::Checkpointed
            )
            && manifest.journal_sha256 == plan.journal_sha256
            && manifest.binary_baselines_sha256 == plan.baselines_sha256
            && sha256_json(&manifest.binary_baselines)? == plan.baselines_sha256,
        "Recovery manifest is outside the approved plan",
    )?;
    if manifest.state == RecoverySessionState::RecoveryError {
        require(
            hex_digest(Sha256::digest(&bytes)) == plan.manifest_sha256,
            "Manifest hash mismatch",
        )?;
    }
    let journal = directory.join(JOURNAL_FILE);
    let journal_file = readonly(&journal)?;
    require(
        io(journal_file.metadata())?.len() == manifest.journal_byte_length
            && sha256_file(&journal)? == plan.journal_sha256,
        "Journal hash or size mismatch",
    )?;
    let rows = read_journal_rows(&journal)?;
    require(
        rows.len() == manifest.journal_row_count,
        "Journal row count mismatch",
    )?;
    Ok((
        directory.clone(),
        LoadedRecoverySession {
            directory,
            manifest,
            rows,
        },
    ))
}

fn encode_journal(row: &RecoveryJournalRow) -> EodRecord {
    EodRecord {
        date: row.binary_date,
        flags: row.binary_flags,
        open: row.binary_open,
        high: row.binary_high,
        low: row.binary_low,
        close: row.binary_close,
        prev_close: row.binary_prev_close,
        volume: row.binary_volume,
        oi: row.binary_oi,
    }
}

fn date_from_number(date: u32) -> Option<chrono::NaiveDate> {
    chrono::NaiveDate::from_ymd_opt((date / 10000) as i32, date / 100 % 100, date % 100)
}

fn inspect(target: &mut Target<'_>, can_resume: bool) -> AppResult<()> {
    let mut reader = BufReader::new(readonly(&target.path)?);
    let mut header = [0; HEADER_SIZE];
    io(reader.read_exact(&mut header))?;
    let count = u32::from_le_bytes(header[8..12].try_into().unwrap());
    let base = target.baseline.record_count;
    let total = base
        .checked_add(u32::try_from(target.tail.len()).map_err(|e| e.to_string())?)
        .ok_or("Record count overflow")?;
    let missing = target.proof.missing && count == base;
    require(
        (count == total || missing) && (!target.proof.missing || missing || can_resume),
        "Unexpected partial tail or completed image before execution",
    )?;
    require(
        io(reader.get_ref().metadata())?.len()
            == HEADER_SIZE as u64 + u64::from(count) * RECORD_SIZE as u64,
        "Invalid EOD record length",
    )?;
    let symbol = target.baseline.symbol.as_bytes();
    let exchange = target.baseline.exchange.as_bytes();
    let mut expected_header = [0; HEADER_SIZE];
    expected_header[..4].copy_from_slice(b"EOD1");
    expected_header[4..6].copy_from_slice(&1u16.to_le_bytes());
    expected_header[6..8].copy_from_slice(&(RECORD_SIZE as u16).to_le_bytes());
    expected_header[8..12].copy_from_slice(&count.to_le_bytes());
    expected_header[12..16].copy_from_slice(&DEFAULT_SCALE.to_le_bytes());
    let size = symbol.len().min(32);
    expected_header[16..16 + size].copy_from_slice(&symbol[..size]);
    expected_header[48..48 + exchange.len()].copy_from_slice(exchange);
    require(
        header == expected_header,
        "Noncanonical header or EOD identity mismatch",
    )?;

    let mut before = Sha256::new();
    header[8..12].copy_from_slice(&(if target.proof.missing { base } else { total }).to_le_bytes());
    before.update(header);
    let mut after = Sha256::new();
    header[8..12].copy_from_slice(&total.to_le_bytes());
    after.update(header);
    let mut historical = Sha256::new();
    let mut previous = 0;
    let mut record = [0; RECORD_SIZE];
    target.first = None;
    for _ in 0..base {
        io(reader.read_exact(&mut record))?;
        let date = u32::from_le_bytes(record[..4].try_into().unwrap());
        require(
            date > previous && date_from_number(date).is_some(),
            "Invalid historical date ordering",
        )?;
        target.first.get_or_insert(date);
        previous = date;
        historical.update(record);
        before.update(record);
        after.update(record);
    }
    if base == 0 {
        target.first = target.baseline.target_dates.first().copied();
    }
    let first_tail = u32::from_le_bytes(target.tail[0][..4].try_into().unwrap());
    require(
        previous < first_tail,
        "Recovery overlaps historical records",
    )?;
    for expected in &target.tail {
        if !missing {
            io(reader.read_exact(&mut record))?;
            require(
                record == *expected,
                "Normalized journal record does not match the stored tail",
            )?;
        }
        after.update(expected);
        if !target.proof.missing {
            before.update(expected);
        }
    }
    require(
        hex_digest(historical.finalize()) == target.proof.historical_sha256
            && hex_digest(before.finalize()) == target.proof.sha256,
        "Approved historical/preimage digest mismatch",
    )?;
    target.expected_sha256 = hex_digest(after.finalize());
    target.missing = missing;
    Ok(())
}

fn preflight_targets<'a>(
    plan: &'a Plan,
    folder: &Path,
    session: &'a LoadedRecoverySession,
    can_resume: bool,
) -> AppResult<Vec<Target<'a>>> {
    let groups = journal_rows_by_symbol(&session.rows);
    let proof = plan
        .files
        .iter()
        .map(|f| ((f.exchange.clone(), f.symbol.clone()), f))
        .collect::<BTreeMap<Key, _>>();
    require(
        proof.len() == plan.files.len()
            && groups.len() == proof.len()
            && proof.len() == session.manifest.binary_baselines.len()
            && !proof.is_empty(),
        "Evidence inventory mismatch",
    )?;
    let mut seen = BTreeSet::new();
    let mut counts = Counts::new();
    let mut targets = Vec::with_capacity(proof.len());
    for baseline in &session.manifest.binary_baselines {
        let key = (baseline.exchange.clone(), baseline.symbol.clone());
        require(
            matches!(key.0.as_str(), "NSE" | "BSE" | "NSE_INDEX" | "BSE_INDEX")
                && seen.insert((key.0.clone(), key.1.to_uppercase())),
            "Invalid or duplicate physical key",
        )?;
        let file = proof.get(&key).ok_or("Missing approved binary proof")?;
        let rows = groups.get(&key).ok_or("Missing journal group")?;
        require(
            !rows.is_empty()
                && rows.windows(2).all(|w| w[0].binary_date < w[1].binary_date)
                && baseline
                    .target_dates
                    .iter()
                    .copied()
                    .collect::<BTreeSet<_>>()
                    == rows.iter().map(|r| r.binary_date).collect()
                && baseline.target_dates.len() == rows.len(),
            "Unexpected journal dates",
        )?;
        for row in rows {
            let date = date_from_number(row.binary_date).ok_or("Bad journal date")?;
            require(
                date.to_string() == row.trade_date,
                "Journal trade date does not match encoded date",
            )?;
        }
        require(
            baseline.price_scale == DEFAULT_SCALE,
            "Unexpected baseline scale",
        )?;
        match baseline.kind {
            RecoveryBinaryBaselineKind::AppendNewest => require(
                baseline.existed_before
                    && baseline.record_count > 0
                    && baseline.file_length
                        == HEADER_SIZE as u64
                            + u64::from(baseline.record_count) * RECORD_SIZE as u64,
                "Unexpected append baseline",
            )?,
            RecoveryBinaryBaselineKind::Conservative => require(
                !baseline.existed_before
                    && baseline.record_count == 0
                    && baseline.file_length == 0
                    && !file.missing,
                "Unexpected conservative baseline",
            )?,
        }
        let mut ordered = rows
            .iter()
            .enumerate()
            .map(|(file_index, row)| BhavcopyBinaryRecord {
                file_index,
                record: encode_journal(row),
            })
            .collect::<Vec<_>>();
        let differences = fill_missing_prev_close(&mut ordered);
        *counts.entry("normalized".into()).or_default() +=
            if file.missing { 0 } else { differences };
        *counts.entry("journal_rows".into()).or_default() += rows.len();
        *counts.entry("files".into()).or_default() += 1;
        let (file_label, row_label) = if file.missing {
            ("replace_files", "restore_rows")
        } else {
            ("retain_files", "retain_rows")
        };
        *counts.entry(file_label.into()).or_default() += 1;
        *counts.entry(row_label.into()).or_default() += rows.len();
        if file.missing {
            *counts.entry("replace_bytes".into()).or_default() +=
                usize::try_from(baseline.file_length).map_err(|e| e.to_string())?;
        }
        let mut target = Target {
            path: storage_paths::eod_path(folder, &key.0, &key.1)?,
            baseline,
            proof: file,
            tail: ordered.iter().map(|r| encode_record(&r.record)).collect(),
            expected_sha256: String::new(),
            first: None,
            last: rows.last().ok_or("Empty target")?.binary_date,
            missing: false,
        };
        inspect(&mut target, can_resume).map_err(|e| format!("{}:{} {e}", key.0, key.1))?;
        targets.push(target);
    }
    require(
        counts == plan.counts,
        "Recovery counts differ from the approved plan",
    )?;
    targets.sort_by(|a, b| a.path.cmp(&b.path));
    Ok(targets)
}

type IndexRow = (
    String,
    String,
    String,
    i64,
    i64,
    i64,
    Option<i64>,
    Option<i64>,
    i64,
    String,
    i64,
    Option<String>,
    String,
);

struct IndexView {
    rows: Vec<IndexRow>,
    sha: String,
    unrelated: String,
}

fn sql<T>(value: rusqlite::Result<T>) -> AppResult<T> {
    value.map_err(|error| error.to_string())
}

fn index_view(folder: &Path, plan: &Plan, targets: &[Target<'_>]) -> AppResult<IndexView> {
    let p = folder.join(INDEX);
    require(ordinary(&p)?.is_file(), "Binary state sidecar missing")?;
    let db = sql(Connection::open_with_flags(
        p,
        OpenFlags::SQLITE_OPEN_READ_ONLY,
    ))?;
    let meta: (i64, i64, String, Option<String>) = sql(db.query_row(
        "SELECT schema_version,index_generation,bootstrap_status,bootstrap_completed_at FROM eod_binary_state_meta WHERE id=1",
        [], |r| Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?))))?;
    require(
        meta.0 == 1 && meta.1 == plan.generation && meta.2 == "COMPLETE",
        "Binary state generation differs",
    )?;
    let mut statement = sql(db.prepare(
        "SELECT exchange,symbol,relative_path,record_count,price_scale,file_length,first_date,last_date,file_mtime_ns,state_status,state_generation,verified_at,updated_at FROM eod_binary_state ORDER BY exchange,symbol",
    ))?;
    let rows: Vec<IndexRow> = sql(sql(statement.query_map([], |r| {
        Ok((
            r.get(0)?,
            r.get(1)?,
            r.get(2)?,
            r.get(3)?,
            r.get(4)?,
            r.get(5)?,
            r.get(6)?,
            r.get(7)?,
            r.get(8)?,
            r.get(9)?,
            r.get(10)?,
            r.get(11)?,
            r.get(12)?,
        ))
    }))?
    .collect::<rusqlite::Result<_>>())?;
    let keys = targets
        .iter()
        .map(|t| (t.baseline.exchange.as_str(), t.baseline.symbol.as_str()))
        .collect::<BTreeSet<_>>();
    let unrelated = rows
        .iter()
        .filter(|r| !keys.contains(&(r.0.as_str(), r.1.as_str())))
        .collect::<Vec<_>>();

    let schema = {
        let mut schema =
            sql(db.prepare("SELECT type,name,tbl_name,sql FROM sqlite_schema ORDER BY type,name"))?;
        let entries = sql(schema.query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, Option<String>>(3)?,
            ))
        }))?;
        sql(entries.collect::<rusqlite::Result<Vec<_>>>())?
    };
    let unchanged = sha256_json(&(&meta, &schema, &unrelated))?;
    let sha = sha256_json(&(&meta, &schema, &rows))?;
    Ok(IndexView {
        rows,
        sha,
        unrelated: unchanged,
    })
}

fn verify_index(
    view: &IndexView,
    folder: &Path,
    generation: i64,
    targets: &[Target<'_>],
) -> AppResult<()> {
    let map = view
        .rows
        .iter()
        .map(|r| ((r.0.as_str(), r.1.as_str()), r))
        .collect::<BTreeMap<_, _>>();
    for t in targets {
        let key = (&*t.baseline.exchange, &*t.baseline.symbol);
        let row = map
            .get(&key)
            .ok_or("Missing published binary state entry")?;
        let count = i64::from(t.baseline.record_count) + t.tail.len() as i64;
        let mtime = io(ordinary(&t.path)?.modified())?
            .duration_since(UNIX_EPOCH)
            .map_err(|e| e.to_string())?
            .as_nanos();
        let mtime = i64::try_from(mtime).map_err(|e| e.to_string())?;
        let relative = path_key(t.path.strip_prefix(folder).map_err(|e| e.to_string())?)?;
        require(
            row.2 == relative
                && row.3 == count
                && row.4 == i64::from(DEFAULT_SCALE)
                && row.5 == HEADER_SIZE as i64 + count * RECORD_SIZE as i64
                && row.6 == t.first.map(i64::from)
                && row.7 == Some(i64::from(t.last))
                && row.8 == mtime
                && row.9 == "VERIFIED"
                && row.10 == generation
                && row.11.is_some(),
            format!("Published binary state differs for {}:{}", key.0, key.1),
        )?;
    }
    Ok(())
}

fn exclude_names() -> BTreeSet<String> {
    family(MAIN)
        .chain(family(INDEX))
        .chain(["database.json".into(), STAGE.into()])
        .collect()
}

fn inventory(folder: &Path, session_dir: &Path, targets: &[Target<'_>]) -> AppResult<String> {
    let scope = targets
        .iter()
        .map(|target| target.path.as_path())
        .collect::<BTreeSet<_>>();
    let excluded = exclude_names();
    let mut todo = vec![folder.to_owned()];
    let mut records = BTreeMap::new();
    while let Some(directory) = todo.pop() {
        for item in io(fs::read_dir(&directory))? {
            let p = io(item)?.path();
            if p == session_dir || scope.contains(p.as_path()) {
                continue;
            }
            if directory == folder
                && p.file_name()
                    .and_then(|n| n.to_str())
                    .is_some_and(|n| excluded.contains(n))
            {
                continue;
            }
            let rel = path_key(p.strip_prefix(folder).map_err(|e| e.to_string())?)?;
            if ordinary(&p)?.is_dir() {
                todo.push(p);
                records.insert(rel, None);
            } else {
                records.insert(rel, Some(observed(&p)?));
            }
        }
    }
    sha256_json(&records)
}

fn guard_main(plan: &Plan, folder: &Path) -> AppResult<Vec<File>> {
    let mut actual = BTreeMap::new();
    let mut guards = Vec::new();
    for name in family(MAIN).chain(["database.json".into()]) {
        let p = folder.join(&name);
        let snapshot = optional_observation(&p)?;
        if let Some(proof) = &snapshot {
            guards.push(readonly(&p)?);
            require(
                observed(&p)?.sha256 == proof.sha256,
                "Main file changed during guard admission",
            )?;
        }
        actual.insert(name, snapshot.map(|x| x.sha256));
    }
    require(
        actual == plan.main_files
            && actual.get(MAIN).is_some_and(Option::is_some)
            && actual.get("database.json").is_some_and(Option::is_some),
        "Main SQLite/WAL or database manifest differs from the plan",
    )?;
    require(
        actual
            .get(&format!("{MAIN}-journal"))
            .is_some_and(Option::is_none),
        "Main SQLite has an unresolved rollback journal",
    )?;
    let manifest = bounded(&folder.join("database.json"))?;
    let manifest: serde_json::Value =
        serde_json::from_slice(&manifest).map_err(|e| e.to_string())?;
    require(
        manifest["dbFile"].as_str() == Some(MAIN)
            && manifest["format"].as_str() == Some("eod-chart-db"),
        "Unexpected database manifest binding",
    )?;
    let db = sql(Connection::open_with_flags(
        folder.join(MAIN),
        OpenFlags::SQLITE_OPEN_READ_ONLY,
    ))?;
    require(
        crate::database::get_price_storage_mode(&db) == crate::database::PriceStorageMode::Binary
            && sql(db.query_row("PRAGMA quick_check", [], |r| r.get::<_, String>(0)))? == "ok",
        "Main SQLite must be readable in binary mode",
    )?;
    let receipts: bool = sql(db.query_row("SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='bhavcopy_coverage_v1')",[],|r|r.get(0)))?;
    require(
        !receipts,
        "Unexpected receipt table in the pinned legacy database",
    )?;
    Ok(guards)
}

fn rollback_names(
    folder: &Path,
    session_dir: &Path,
    targets: &[Target<'_>],
) -> AppResult<BTreeSet<String>> {
    let mut names = family(MAIN)
        .chain(family(INDEX))
        .chain([
            "database.json".into(),
            format!("{STAGE}/{STAGED_BINARY}"),
            format!("{STAGE}/{STAGED_CHECKPOINT}"),
        ])
        .collect::<BTreeSet<_>>();
    for name in [
        MANIFEST_FILE,
        JOURNAL_FILE,
        MANIFEST_BACKUP_FILE,
        MANIFEST_TEMP_FILE,
        JOURNAL_TEMP_FILE,
    ] {
        names.insert(path_key(
            &session_dir
                .join(name)
                .strip_prefix(folder)
                .map_err(|e| e.to_string())?
                .to_owned(),
        )?);
    }
    for t in targets.iter().filter(|t| t.proof.missing) {
        names.insert(path_key(
            t.path.strip_prefix(folder).map_err(|e| e.to_string())?,
        )?);
    }
    Ok(names)
}

fn require_local_ntfs(file: &File, folder: &Path) -> AppResult<()> {
    use std::os::windows::io::AsRawHandle;
    use std::path::{Component, Prefix};
    use windows::Win32::Foundation::HANDLE;
    use windows::Win32::Storage::FileSystem::GetVolumeInformationByHandleW;
    require(
        matches!(folder.components().next(),
        Some(Component::Prefix(prefix)) if matches!(prefix.kind(), Prefix::Disk(_) | Prefix::VerbatimDisk(_))),
        "Recovery requires a local drive path",
    )?;
    let mut name = [0u16; 32];
    let handle = HANDLE(file.as_raw_handle());
    // The guarded input handle and writable name buffer remain valid for this call.
    unsafe { GetVolumeInformationByHandleW(handle, None, None, None, None, Some(&mut name)) }
        .map_err(|error| error.to_string())?;
    require(
        name.starts_with(&[78, 84, 70, 83, 0]),
        "Recovery requires NTFS",
    )
}

fn free_space(path: &Path, required: u64) -> AppResult<()> {
    let wide = path
        .as_os_str()
        .encode_wide()
        .chain([0])
        .collect::<Vec<_>>();
    let mut free = 0;
    unsafe { GetDiskFreeSpaceExW(PCWSTR(wide.as_ptr()), Some(&mut free), None, None) }
        .map_err(|e| e.to_string())?;
    require(
        free >= required,
        format!("Insufficient free space: need {required} bytes, have {free}"),
    )
}

fn create_backup(
    folder: &Path,
    control: &Path,
    names: &BTreeSet<String>,
    plan_hash: &str,
) -> AppResult<String> {
    let mut files = BTreeMap::new();
    let mut total = 0u64;
    for name in names {
        let snapshot = optional_observation(&folder.join(name))?;
        total = total
            .checked_add(snapshot.as_ref().map_or(0, |s| s.size))
            .ok_or("Backup size overflow")?;
        files.insert(name.clone(), snapshot);
    }
    free_space(control, total + MAX_PLAN_BYTES)?;
    let root = control.join("rollback");
    io(fs::create_dir(&root))?;
    for (name, snapshot) in &files {
        if let Some(snapshot) = snapshot {
            let from = folder.join(name);
            let to = root.join(name);
            io(fs::create_dir_all(
                to.parent().ok_or("Invalid rollback path")?,
            ))?;
            let mut output = io(OpenOptions::new().create_new(true).write(true).open(&to))?;
            io(std::io::copy(&mut readonly(&from)?, &mut output))?;
            io(output.sync_all())?;
            drop(output);
            require(
                observed(&from)? == *snapshot && observed(&to)?.sha256 == snapshot.sha256,
                "Rollback copy failed source/destination verification",
            )?;
        }
    }
    let receipt = serde_json::to_vec(&Rollback {
        plan: plan_hash.into(),
        files,
    })
    .map_err(|e| e.to_string())?;
    database_use::atomic_write(&control.join("rollback.json"), &receipt)?;
    Ok(hex_digest(Sha256::digest(receipt)))
}

fn verify_backup(
    control: &Path,
    names: &BTreeSet<String>,
    plan_hash: &str,
    expected: &str,
) -> AppResult<Rollback> {
    let bytes = bounded(&control.join("rollback.json"))?;
    require(
        hex_digest(Sha256::digest(&bytes)) == expected,
        "Rollback receipt hash mismatch",
    )?;
    let receipt: Rollback = serde_json::from_slice(&bytes).map_err(|e| e.to_string())?;
    require(
        receipt.plan == plan_hash && receipt.files.keys().eq(names.iter()),
        "Rollback receipt inventory mismatch",
    )?;
    for (name, snapshot) in &receipt.files {
        let p = control.join("rollback").join(name);
        let found = optional_observation(&p)?;
        require(
            found.as_ref().map(|x| (&x.sha256, x.size))
                == snapshot.as_ref().map(|x| (&x.sha256, x.size)),
            "Rollback file does not match its receipt",
        )?;
    }
    Ok(receipt)
}

fn stage_and_replace(
    target: &mut Target<'_>,
    stage: &Path,
    pinned: &mut Option<File>,
    hook: &impl Fn(&str) -> AppResult<()>,
) -> AppResult<()> {
    let path = stage.join(STAGED_BINARY);
    require(
        !io(path.try_exists())?,
        "Existing staging candidate requires review",
    )?;
    {
        let mut source = BufReader::new(readonly(&target.path)?);
        let mut header = [0; HEADER_SIZE];
        io(source.read_exact(&mut header))?;
        let count =
            u32::try_from(u64::from(target.baseline.record_count) + target.tail.len() as u64)
                .map_err(|e| e.to_string())?;
        header[8..12].copy_from_slice(&count.to_le_bytes());
        let mut output = BufWriter::new(io(OpenOptions::new()
            .create_new(true)
            .write(true)
            .open(&path))?);
        io(output.write_all(&header))?;
        io(std::io::copy(&mut source, &mut output))?;
        for record in &target.tail {
            io(output.write_all(record))?;
        }
        hook("before-stage-flush")?;
        io(output.flush())?;
        io(output.get_ref().sync_all())?;
    }
    require(
        observed(&path)?.sha256 == target.expected_sha256,
        "Staged image verification failed",
    )?;
    let id = observed(&target.path)?;
    let candidate = observed(&path)?;
    require(
        candidate.access_sha256 == id.access_sha256 && candidate.attributes == id.attributes,
        "Staged replacement does not preserve Windows permissions and file attributes",
    )?;
    require(
        id.sha256 == target.proof.sha256,
        "Destination no longer matches the approved preimage",
    )?;
    drop(pinned.take());
    database_use::replace(&path, &target.path)?;
    *pinned = Some(readonly(&target.path)?);
    require(
        observed(&target.path)?.sha256 == target.expected_sha256,
        "Installed image verification failed",
    )?;
    target.missing = false;
    Ok(())
}

fn same_before(folder: &Path, receipt: &Rollback) -> AppResult<()> {
    for (name, snapshot) in &receipt.files {
        require(
            optional_observation(&folder.join(name))? == *snapshot,
            format!("Rollback baseline changed: {name}"),
        )?;
    }
    Ok(())
}

fn stage_exists(path: &Path) -> AppResult<bool> {
    match fs::symlink_metadata(path) {
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(false),
        result => {
            let meta = io(result)?;
            require(
                meta.is_dir() && meta.file_attributes() & 0x400 == 0,
                "Invalid recovery staging directory",
            )?;
            Ok(true)
        }
    }
}

fn legacy_checkpoint_name(name: &str) -> bool {
    let Some((pid, ordinal)) = name
        .strip_prefix("manifest.")
        .and_then(|name| name.strip_suffix(".tmp"))
        .and_then(|name| name.split_once('.'))
    else {
        return false;
    };
    pid.parse::<u32>()
        .is_ok_and(|id| id != 0 && id.to_string() == pid)
        && ordinal
            .parse::<u64>()
            .is_ok_and(|id| id.to_string() == ordinal)
}

// Do not remove anything until the whole directory has been inspected.
fn staging_inventory(
    stage: &Path,
    incomplete_binary: bool,
    checkpoint_bytes: Option<&[u8]>,
) -> AppResult<Vec<PathBuf>> {
    let mut residues = Vec::new();
    if !stage_exists(stage)? {
        return Ok(residues);
    }
    let mut checkpoint_seen = false;
    for entry in io(fs::read_dir(stage))? {
        let entry = io(entry)?;
        let name = entry.file_name();
        let name = name.to_str().ok_or("Unexpected staging inventory")?;
        let path = entry.path();
        if name == STAGED_BINARY && incomplete_binary {
            drop(readonly(&path)?);
            residues.push(path);
            continue;
        }
        let expected = checkpoint_bytes
            .filter(|_| {
                !checkpoint_seen && (name == STAGED_CHECKPOINT || legacy_checkpoint_name(name))
            })
            .ok_or("Unexpected staging inventory")?;
        let partial = bounded(&path)?;
        require(
            expected.starts_with(&partial),
            "Staged checkpoint is not an approved prefix",
        )?;
        checkpoint_seen = true;
        residues.push(path);
    }
    Ok(residues)
}

fn action(args: &[OsString]) -> AppResult<()> {
    action_with_hook(args, |_| Ok(()))
}

fn action_with_hook(args: &[OsString], hook: impl Fn(&str) -> AppResult<()>) -> AppResult<()> {
    let [operation, plan_path, digest, control_path, rest @ ..] = args else {
        return Err("Expected operation, plan path, plan SHA-256, and control directory".into());
    };
    let operation = operation.to_str().ok_or("Invalid recovery operation")?;
    require(
        matches!(
            operation,
            "draft" | "preview" | "backup" | "apply" | "resume" | "verify"
        ),
        "Unknown recovery operation",
    )?;
    let plan_hash = digest
        .to_str()
        .ok_or("Invalid plan digest")?
        .to_ascii_lowercase();
    let approved = match rest {
        [] if matches!(operation, "draft" | "preview" | "backup") => None,
        [hash] if matches!(operation, "apply" | "resume" | "verify") => Some(
            hash.to_str()
                .ok_or("Invalid rollback digest")?
                .to_ascii_lowercase(),
        ),
        _ => {
            return Err(
                "Apply, resume, and verify require the exact rollback receipt SHA-256".into(),
            )
        }
    };
    let bytes = bounded(Path::new(plan_path))?;
    require(
        hex_digest(Sha256::digest(&bytes)) == plan_hash,
        "Approved plan digest mismatch",
    )?;
    let mut plan: Plan = serde_json::from_slice(&bytes).map_err(|e| e.to_string())?;
    let folder = io(fs::canonicalize(&plan.database))?;
    let control = io(fs::canonicalize(control_path))?;
    require(
        plan.schema == 1
            && folder == plan.database
            && ordinary(&folder)?.is_dir()
            && ordinary(&control)?.is_dir()
            && !control.starts_with(&folder)
            && !folder.starts_with(&control),
        "Recovery needs distinct canonical database and control paths",
    )?;
    require(
        !io(fs::canonicalize(plan_path))?.starts_with(&folder),
        "Plan must be outside the database",
    )?;
    require(
        !plan.source_evidence.is_empty(),
        "Missing pinned source evidence",
    )?;
    for (path, sha) in &plan.source_evidence {
        let canonical = io(fs::canonicalize(path))?;
        require(
            !canonical.starts_with(&folder) && observed(&canonical)?.sha256 == *sha,
            "Approved source evidence digest mismatch",
        )?;
    }
    let main = folder.join(MAIN);
    let _database = database_use::acquire_forward_recovery_use()?;
    let _operation = try_acquire_price_store_operation(PriceStoreOperationKind::BhavcopyWrite)?;
    let _checkpoint = lock_bhavcopy_checkpoint_lifecycle()?;
    let _lease = CanonicalAccess::lock_forward_recovery(&main)?;
    let _main_directories = pin_directories([folder.as_path(), control.as_path()])?;
    crate::database::require_database_not_marked(&folder)?;
    require(
        CanonicalAccess::sqlite_key_for_file(&main)? == plan.sqlite_key,
        "Physical main SQLite identity mismatch",
    )?;
    let _main_guards = guard_main(&plan, &folder)?;
    require_local_ntfs(&readonly(&main)?, &folder)?;
    require(
        !folder
            .join("manual_import_recovery")
            .try_exists()
            .map_err(|e| e.to_string())?,
        "Existing Manual Import recovery inventory requires review",
    )?;
    let (session_dir, session) = load_exact_session(&plan, &folder)?;
    let _journal_guard = readonly(&session_dir.join(JOURNAL_FILE))?;
    preflight_forward_admission(&main, &session)?;
    let intent = control.join("intent.json");
    let completion = control.join("completion.json");
    let allow_completed = matches!(operation, "resume" | "verify") && io(intent.try_exists())?;
    if operation == "draft" {
        require(
            session.manifest.state == RecoverySessionState::RecoveryError
                && !io(intent.try_exists())?
                && !stage_exists(&folder.join(STAGE))?,
            "Draft requires the original blocked session",
        )?;
        let targets = preflight_targets(&plan, &folder, &session, false)?;
        let index = index_view(&folder, &plan, &targets)?;
        let inventory = inventory(&folder, &session_dir, &targets)?;
        let keys = index
            .rows
            .iter()
            .map(|r| (r.0.as_str(), r.1.as_str()))
            .collect::<BTreeSet<_>>();
        require(
            targets
                .iter()
                .filter(|t| !keys.contains(&(&*t.baseline.exchange, &*t.baseline.symbol)))
                .count()
                == plan.missing_index_rows,
            "Original missing index count differs",
        )?;
        plan.index_sha256 = index.sha;
        plan.unrelated_index_sha256 = index.unrelated;
        plan.inventory_sha256 = inventory;
        println!(
            "{}",
            serde_json::to_string_pretty(&plan).map_err(|e| e.to_string())?
        );
        return Ok(());
    }
    let mut targets = preflight_targets(&plan, &folder, &session, allow_completed)?;
    let index = index_view(&folder, &plan, &targets)?;
    require(
        index.unrelated == plan.unrelated_index_sha256,
        "Unrelated binary state metadata changed",
    )?;
    require(
        inventory(&folder, &session_dir, &targets)? == plan.inventory_sha256,
        "Unrelated database inventory changed",
    )?;
    let names = rollback_names(&folder, &session_dir, &targets)?;
    let stage = folder.join(STAGE);

    if matches!(operation, "preview" | "backup" | "apply") {
        require(
            session.manifest.state == RecoverySessionState::RecoveryError
                && !io(intent.try_exists())?
                && !stage_exists(&stage)?
                && index.sha == plan.index_sha256,
            "Original recovery state differs from the plan",
        )?;
        let keys = index
            .rows
            .iter()
            .map(|r| (r.0.as_str(), r.1.as_str()))
            .collect::<BTreeSet<_>>();
        require(
            targets
                .iter()
                .filter(|t| !keys.contains(&(&*t.baseline.exchange, &*t.baseline.symbol)))
                .count()
                == plan.missing_index_rows,
            "Original missing index count differs",
        )?;
    }
    if operation == "preview" {
        println!(
            "PASS PREVIEW {}",
            serde_json::to_string(&plan.counts).map_err(|e| e.to_string())?
        );
        return Ok(());
    }
    if operation == "backup" {
        require(
            !io(control.join("rollback.json").try_exists())?,
            "Rollback receipt already exists",
        )?;
        println!(
            "PASS ROLLBACK {}",
            create_backup(&folder, &control, &names, &plan_hash)?
        );
        return Ok(());
    }
    let rollback_hash = approved.as_deref().ok_or("Missing rollback approval")?;
    let receipt = verify_backup(&control, &names, &plan_hash, rollback_hash)?;
    let authority = serde_json::to_vec(&(&plan_hash, rollback_hash)).map_err(|e| e.to_string())?;
    let images = targets
        .iter()
        .map(|t| (&t.baseline.exchange, &t.baseline.symbol, &t.expected_sha256))
        .collect::<Vec<_>>();
    let image_sha256 = sha256_json(&images)?;
    let mut jobs = BTreeMap::<String, [usize; 2]>::new();
    for target in &targets {
        for tail in &target.tail {
            let date = u32::from_le_bytes(tail[..4].try_into().unwrap());
            jobs.entry(format!("{}:{date}", target.baseline.exchange))
                .or_default()[usize::from(!target.proof.missing)] += 1;
        }
    }
    if operation == "apply" {
        same_before(&folder, &receipt)?;
    } else {
        require(
            bounded(&intent)? == authority,
            "Durable recovery intent does not match approval",
        )?;
    }
    for target in targets.iter().filter(|target| target.missing) {
        let name = path_key(
            target
                .path
                .strip_prefix(&folder)
                .map_err(|e| e.to_string())?,
        )?;
        require(
            receipt.files.get(&name) == Some(&Some(observed(&target.path)?)),
            format!("Original file identity or permissions changed: {name}"),
        )?;
    }
    let mut final_manifest = session.manifest.clone();
    final_manifest.state = RecoverySessionState::Checkpointed;
    final_manifest.error_summary = None;
    let final_bytes = serde_json::to_vec_pretty(&final_manifest).map_err(|e| e.to_string())?;
    let final_hash = hex_digest(Sha256::digest(&final_bytes));
    let has_completion = io(completion.try_exists())?;
    if has_completion {
        let result: Completion =
            serde_json::from_slice(&bounded(&completion)?).map_err(|e| e.to_string())?;
        require(
            result.plan == plan_hash
                && result.rollback == rollback_hash
                && result.counts == plan.counts
                && result.jobs == jobs
                && result.image_sha256 == image_sha256
                && result.index_sha256 == index.sha
                && result.final_manifest_sha256 == final_hash
                && targets.iter().all(|t| !t.missing),
            "Completion receipt does not match recovered state",
        )?;
        verify_index(&index, &folder, plan.generation, &targets)?;
        if session.manifest.state == RecoverySessionState::Checkpointed {
            require(
                sha256_file(&session_dir.join(MANIFEST_FILE))? == result.final_manifest_sha256,
                "Published checkpoint manifest differs from completion receipt",
            )?;
            staging_inventory(&stage, false, None)?;
            println!("PASS VERIFIED {} files", targets.len());
            return Ok(());
        }
    }
    require(
        operation != "verify" && session.manifest.state == RecoverySessionState::RecoveryError,
        "Recovery has not reached a verifiable final checkpoint",
    )?;
    if operation == "resume" && index.sha != plan.index_sha256 {
        require(
            targets.iter().all(|t| !t.missing),
            "Index changed before binaries were completed",
        )?;
        verify_index(&index, &folder, plan.generation, &targets)?;
    }
    let largest = targets
        .iter()
        .map(|t| t.baseline.file_length + t.tail.len() as u64 * RECORD_SIZE as u64)
        .max()
        .unwrap_or(0);
    let additional = targets
        .iter()
        .filter(|t| t.missing)
        .map(|t| t.tail.len() as u64 * RECORD_SIZE as u64)
        .sum::<u64>();
    free_space(
        &folder,
        largest + additional + ordinary(&folder.join(INDEX))?.len() * 2 + MAX_PLAN_BYTES,
    )?;
    free_space(&control, MAX_PLAN_BYTES)?;
    let _target_directories = pin_directories(
        targets
            .iter()
            .map(|t| t.path.parent().expect("target parent"))
            .chain([session_dir.as_path()]),
    )?;
    let mut pins = targets
        .iter()
        .map(|t| readonly(&t.path).map(Some))
        .collect::<AppResult<Vec<_>>>()?;
    for target in &mut targets {
        inspect(target, allow_completed)?;
    }
    let _stage_directory = if stage_exists(&stage)? {
        pin_directories([stage.as_path()])?
    } else {
        Vec::new()
    };
    let residues = staging_inventory(
        &stage,
        operation == "resume" && !has_completion && targets.iter().any(|target| target.missing),
        has_completion.then_some(final_bytes.as_slice()),
    )?;
    if operation == "apply" {
        require(
            !has_completion && !io(control.join("final-manifest.json").try_exists())?,
            "Recovery control directory is already in use",
        )?;
        database_use::atomic_write(&intent, &authority)?;
    }
    if !stage_exists(&stage)? {
        io(fs::create_dir(&stage))?;
    }
    for residue in residues {
        io(fs::remove_file(residue))?;
    }
    hook("before-first-replacement")?;
    for (target, pin) in targets.iter_mut().zip(&mut pins) {
        if target.missing {
            stage_and_replace(target, &stage, pin, &hook)?;
            hook("after-replacement")?;
        }
    }
    for t in &mut targets {
        inspect(t, true)?;
        require(!t.missing, "Incomplete file before index publication")?;
    }
    hook("before-index")?;
    if index.sha == plan.index_sha256 && !has_completion {
        require(
            publish_recovery_binary_state(&folder, &session.manifest.binary_baselines)?
                == targets.len(),
            "Binary state publication did not reconcile exactly the approved keys",
        )?;
    }
    hook("after-index")?;
    let state = index_view(&folder, &plan, &targets)?;
    verify_index(&state, &folder, plan.generation, &targets)?;
    require(
        state.unrelated == index.unrelated
            && inventory(&folder, &session_dir, &targets)? == plan.inventory_sha256,
        "Unrelated state changed during recovery",
    )?;
    let _final_main = guard_main(&plan, &folder)?;
    let complete = Completion {
        plan: plan_hash,
        rollback: rollback_hash.into(),
        counts: plan.counts.clone(),
        jobs,
        image_sha256,
        index_sha256: state.sha,
        final_manifest_sha256: final_hash,
    };
    let complete_bytes = serde_json::to_vec(&complete).map_err(|e| e.to_string())?;
    if has_completion {
        require(
            bounded(&completion)? == complete_bytes,
            "Final verification no longer matches completion",
        )?;
    } else {
        database_use::atomic_write(&completion, &complete_bytes)?;
    }
    let staged_manifest = stage.join(STAGED_CHECKPOINT);
    {
        let mut file = io(OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&staged_manifest))?;
        hook("after-checkpoint-create")?;
        io(file.write_all(&final_bytes))?;
        io(file.sync_all())?;
    }
    require(
        bounded(&staged_manifest)? == final_bytes,
        "Staged checkpoint manifest differs",
    )?;
    require(
        sha256_file(&session_dir.join(MANIFEST_FILE))? == plan.manifest_sha256,
        "Original blocked manifest changed before final transition",
    )?;
    for target in &targets {
        require(
            observed(&target.path)?.sha256 == target.expected_sha256,
            "A file differs from its durable expected image before final publication",
        )?;
    }
    hook("before-checkpoint")?;
    database_use::replace(&staged_manifest, &session_dir.join(MANIFEST_FILE))?;
    hook("after-checkpoint")?;
    println!("PASS RECOVERED {} files", targets.len());
    Ok(())
}

pub(crate) fn launch(args: &[OsString]) -> i32 {
    match action(args) {
        Ok(()) => 0,
        Err(error) => {
            eprintln!("BHAV-RECOVERY-01B: {error}");
            1
        }
    }
}

#[cfg(test)]
mod tests;
