//! CA-05 read-only rights and demerger verification.
//!
//! Gathers the inputs the India rules need for one rights or demerger notice.
//! Query-only: nothing is written, approved or corrected, and a saved factor
//! is only ever shown beside a proposed one.
use super::*;
use eod_plugin_india_ca::event_date_identity::{
    sha256_hex, Determination, SecurityClass, Status as IdentityStatus,
};
use eod_plugin_india_ca::event_price_window::{Resolution, Status as PriceStatus};
use eod_plugin_india_ca::rights_demerger::{
    parse_supplied_terms, verify_demerger, verify_rights, DemergerEvidence, DemergerInput,
    DemergerVerification, FaceValueFact, FaceValueSource, InstrumentKind, ObservedPrices,
    OfferTerms, OwnerTerms, RightsInput, RightsVerification, SuppliedTerms,
};

/// Where a saved NSE rights notice keeps the face value NSE sent with it.
pub(super) const NSE_FACE_VALUE_KEY: &str = "nseFaceValue";
const MAX_LIST_BYTES: u64 = 64 * 1024 * 1024;

const MAX_TERMS_FILE_BYTES: u64 = 1024 * 1024;
pub(super) const SUPPLIED_TERMS_SOURCE: &str = "USER_SUPPLIED_OFFICIAL_TERMS_FILE";

fn positive(value: Option<f64>) -> Option<f64> {
    value.filter(|v| v.is_finite() && *v > 0.0)
}

fn security_class(identity: &Determination) -> Option<SecurityClass> {
    identity
        .resolved
        .as_ref()
        .and_then(|i| i.security_class)
        .or(identity.claimed.security_class)
}

fn instrument_kind(row: &CorporateActionImportRow, identity: &Determination) -> InstrumentKind {
    let symbol = row.symbol.as_deref().unwrap_or("").to_ascii_uppercase();
    if symbol.ends_with("-RE") || symbol.ends_with("-RE1") {
        return InstrumentKind::RightsEntitlement;
    }
    match security_class(identity) {
        Some(SecurityClass::OrdinaryEquity) => InstrumentKind::OrdinaryShare,
        Some(SecurityClass::PartlyPaid) => InstrumentKind::PartlyPaid,
        Some(SecurityClass::Other) | None => InstrumentKind::Unknown,
    }
}

fn verified_previous(price: Option<&Resolution>) -> Option<(f64, String)> {
    let price = price.filter(|p| p.status == PriceStatus::VerifiedPriceRoute)?;
    let bar = price.previous.as_ref()?;
    Some((bar.close, bar.date.clone()))
}

/// Face values by ISIN from one official securities list. `None` marks an ISIN
/// the list gives with more than one face value.
struct SecuritiesList {
    file: String,
    date: Option<String>,
    by_isin: HashMap<String, Option<f64>>,
}

/// The NSE and BSE securities lists the application already keeps in the
/// database folder. A missing or unreadable list is simply no evidence.
#[derive(Default)]
pub(super) struct FaceValueLists(Vec<SecuritiesList>);

impl FaceValueLists {
    pub(super) fn load(folder: Option<&Path>) -> Self {
        let Some(root) = folder.map(|folder| folder.join("reference-data")) else {
            return Self::default();
        };
        let nse = root.join("NSE/Identity/SecuritiesAvailable");
        let mut paths = vec![
            nse.join("nse_identity_securities_available_equity.csv"),
            nse.join("nse_identity_securities_available_sme.csv"),
        ];
        // The newest BSE list; its name starts with the date it was collected.
        let newest = fs::read_dir(root.join("bse"))
            .into_iter()
            .flatten()
            .filter_map(Result::ok)
            .map(|entry| entry.path())
            .filter(|path| {
                path.file_name()
                    .and_then(|name| name.to_str())
                    .is_some_and(|name| {
                        name.starts_with("bse-lifecycle-master-") && name.ends_with(".csv")
                    })
            })
            .max();
        paths.extend(newest);
        Self(
            paths
                .iter()
                .filter_map(|path| read_securities_list(path))
                .collect(),
        )
    }

    fn facts(&self, isin: &str) -> impl Iterator<Item = FaceValueFact> + '_ {
        let isin = isin.trim().to_ascii_uppercase();
        self.0.iter().filter_map(move |list| {
            Some(FaceValueFact {
                value: (*list.by_isin.get(&isin)?)?,
                source: FaceValueSource::SecuritiesList,
                reference: list.file.clone(),
                evidence_date: list.date.clone(),
            })
        })
    }
}

fn read_securities_list(path: &Path) -> Option<SecuritiesList> {
    let metadata = fs::metadata(path).ok()?;
    if !metadata.is_file() || metadata.len() > MAX_LIST_BYTES {
        return None;
    }
    let bytes = fs::read(path).ok()?;
    let mut reader = csv::ReaderBuilder::new()
        .flexible(true)
        .from_reader(bytes.as_slice());
    let headers = reader.byte_headers().ok()?.clone();
    let column = |names: &[&str]| {
        headers.iter().position(|header| {
            let key: String = String::from_utf8_lossy(header)
                .chars()
                .filter(|c| c.is_ascii_alphanumeric())
                .flat_map(char::to_lowercase)
                .collect();
            names.contains(&key.as_str())
        })
    };
    let isin_column = column(&["isin", "isinno", "isinnumber"])?;
    let value_column = column(&["facevalue"])?;
    let mut by_isin: HashMap<String, Option<f64>> = HashMap::new();
    for record in reader.byte_records() {
        let record = record.ok()?;
        let text = |index: usize| {
            String::from_utf8_lossy(record.get(index).unwrap_or_default())
                .trim()
                .to_ascii_uppercase()
        };
        let isin = text(isin_column);
        let Some(value) = positive(text(value_column).parse::<f64>().ok()) else {
            continue;
        };
        if isin.is_empty() {
            continue;
        }
        by_isin
            .entry(isin)
            .and_modify(|known| {
                if known.is_some_and(|known| (known - value).abs() > 1e-9) {
                    *known = None;
                }
            })
            .or_insert(Some(value));
    }
    let date = metadata.modified().ok().map(|time| {
        chrono::DateTime::<chrono::Utc>::from(time)
            .format("%Y-%m-%d")
            .to_string()
    });
    Some(SecuritiesList {
        file: path.file_name()?.to_string_lossy().to_string(),
        date,
        by_isin,
    })
}

/// What the application found by itself for a rights notice.
#[derive(Clone, Default)]
pub(super) struct RightsFacts {
    pub(super) face_values: Vec<FaceValueFact>,
    pub(super) observed: Option<ObservedPrices>,
}

/// Face value NSE sent with this notice, when it was collected by the ex-date.
fn nse_notice_face_value(c: &Connection, row: &CorporateActionImportRow) -> Option<FaceValueFact> {
    let ex_date = row.ex_date.as_deref()?;
    let mut statement = c
        .prepare_cached(
            "SELECT source_locator, substr(captured_at, 1, 10), raw_reference, note
             FROM corporate_action_import_evidence
             WHERE import_id = ? AND source_code = 'NSE_API' AND event_date_seen = ?
             ORDER BY id DESC",
        )
        .ok()?;
    let rows = statement
        .query_map(params![row.id, ex_date], |r| {
            Ok((
                r.get::<_, Option<String>>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, Option<String>>(2)?,
                r.get::<_, Option<String>>(3)?,
            ))
        })
        .ok()?;
    let newest = rows
        .filter_map(Result::ok)
        .find_map(|(locator, captured, raw, note)| {
            super::super::official_source_urls::validate_nse_official_source_url(&locator?).ok()?;
            let payload: Value = serde_json::from_str(&raw?).ok()?;
            let text = |key: &str| payload.get(key).and_then(Value::as_str);
            if captured.as_str() > ex_date
                || NaiveDate::parse_from_str(&captured, "%Y-%m-%d").is_err()
                || note.is_some_and(|note| note.to_lowercase().contains("backfill"))
                || text("exDate") != Some(ex_date)
                || text("purposeRaw") != Some(row.purpose_raw.as_str())
            {
                return None;
            }
            Some(FaceValueFact {
                value: positive(text(NSE_FACE_VALUE_KEY)?.trim().parse::<f64>().ok())?,
                source: FaceValueSource::NseNotice,
                reference: "NSE corporate-action notice".to_string(),
                evidence_date: Some(captured),
            })
        });
    newest
}

/// Face values from saved splits around the ex-date, and whether any change
/// after it is known. A known change makes today's securities list useless.
/// A split is an act of the company, so a row saved for either exchange counts.
fn split_face_values(
    c: &Connection,
    row: &CorporateActionImportRow,
) -> Option<(Vec<FaceValueFact>, bool)> {
    let (symbol, ex_date) = (row.symbol.as_deref()?, row.ex_date.as_deref()?);
    let mut statement = c
        .prepare_cached(
            "SELECT effective_date, old_face_value, new_face_value, source, exchange
             FROM corporate_actions
             WHERE symbol = ? AND action_type = 'SPLIT'
             ORDER BY effective_date, id",
        )
        .ok()?;
    type Split = (String, Option<f64>, Option<f64>, Option<String>, String);
    let splits: Vec<Split> = statement
        .query_map(params![symbol], |r| {
            Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?))
        })
        .ok()?
        .collect::<Result<_, _>>()
        .ok()?;
    if splits.iter().any(|(date, ..)| date == ex_date) {
        // The face value changes on the ex-date itself: nothing is certain.
        return None;
    }
    let pending_change: bool = c
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM corporate_action_imports
             WHERE symbol = ? AND action_type = 'SPLIT'
               AND approved_corporate_action_id IS NULL AND ex_date >= ?)",
            params![symbol, ex_date],
            |r| r.get(0),
        )
        .ok()?;
    let official = |source: &Option<String>| {
        source
            .as_deref()
            .is_some_and(|source| !matches!(source, "LEGACY_MUTATED" | "MANUAL"))
    };
    // Every row of the nearest date on each side, so that two exchanges that
    // disagree show as a conflict.
    let facts_on = |date: Option<&String>, source: FaceValueSource| -> Vec<FaceValueFact> {
        let Some(date) = date else {
            return Vec::new();
        };
        splits
            .iter()
            .filter(|split| &split.0 == date && official(&split.3))
            .filter_map(|(_, old, new, _, exchange)| {
                let value = if source == FaceValueSource::LaterSplit {
                    *old
                } else {
                    *new
                };
                Some(FaceValueFact {
                    value: positive(value)?,
                    source,
                    reference: format!("saved {exchange} split of {date}"),
                    evidence_date: Some(date.clone()),
                })
            })
            .collect()
    };
    let mut dates = splits.iter().map(|split| &split.0);
    let later = dates.clone().find(|date| date.as_str() > ex_date);
    let earlier = dates.rfind(|date| date.as_str() < ex_date);
    let mut facts = facts_on(later, FaceValueSource::LaterSplit);
    facts.extend(facts_on(earlier, FaceValueSource::EarlierSplit));
    Some((facts, later.is_some() || pending_change))
}

/// Local bars around the ex-date, for the cross-check of a proposal only.
fn observed_prices(
    c: &Connection,
    folder: &Path,
    row: &CorporateActionImportRow,
) -> Option<ObservedPrices> {
    let (symbol, ex_date) = (row.symbol.as_deref()?, row.ex_date.as_deref()?);
    let window = load_import_trade_window(c, folder, row, symbol, &row.exchange, ex_date).ok()?;
    let today = chrono::Utc::now()
        .with_timezone(&chrono::FixedOffset::east_opt(19800)?)
        .date_naive();
    ensure_import_trade_window_ready(window.as_ref(), ex_date, today).ok()?;
    let (previous, ex) = window?;
    Some(ObservedPrices {
        previous_close: positive(Some(previous.close))?,
        previous_date: previous.date,
        ex_open: positive(Some(ex.open))?,
        ex_date: ex.date,
    })
}

/// Query-only. Anything that cannot be read is left out.
pub(super) fn rights_facts(
    c: &Connection,
    folder: Option<&Path>,
    row: &CorporateActionImportRow,
    lists: &FaceValueLists,
) -> RightsFacts {
    if row.action_type != "RIGHTS" {
        return RightsFacts::default();
    }
    let mut face_values: Vec<_> = nse_notice_face_value(c, row).into_iter().collect();
    if let Some((splits, changed_later)) = split_face_values(c, row) {
        face_values.extend(splits);
        if !changed_later {
            if let Some(isin) = row.isin.as_deref() {
                face_values.extend(lists.facts(isin));
            }
        }
    }
    RightsFacts {
        face_values,
        observed: folder.and_then(|folder| observed_prices(c, folder, row)),
    }
}

pub(super) fn evaluate_rights(
    row: &CorporateActionImportRow,
    identity: &Determination,
    price: Option<&Resolution>,
    offer_terms: Option<OfferTerms>,
    owner_terms: Option<OwnerTerms>,
    facts: RightsFacts,
) -> Option<RightsVerification> {
    if row.action_type != "RIGHTS" {
        return None;
    }
    let previous = verified_previous(price);
    Some(verify_rights(&RightsInput {
        purpose_raw: row.purpose_raw.clone(),
        stored_ratio_num: row.ratio_num,
        stored_ratio_den: row.ratio_den,
        stored_issue_price: row.cash_amount,
        instrument: instrument_kind(row, identity),
        identity_verified: identity.status == IdentityStatus::Verified,
        cum_price: previous.as_ref().map(|p| p.0),
        cum_price_date: previous.map(|p| p.1),
        offer_terms,
        owner_terms,
        face_values: facts.face_values,
        observed: facts.observed,
    }))
}

/// Factor of the saved adjustment linked to this import, if any.
fn saved_factor(c: &Connection, row: &CorporateActionImportRow) -> Option<f64> {
    let id = row.approved_corporate_action_id?;
    c.query_row(
        "SELECT factor FROM corporate_actions WHERE id=?",
        [id],
        |r| r.get::<_, f64>(0),
    )
    .optional()
    .ok()
    .flatten()
}

pub(super) fn evaluate_demerger(
    c: &Connection,
    row: &CorporateActionImportRow,
    identity: &Determination,
    price: Option<&Resolution>,
    evidence: Option<DemergerEvidence>,
) -> Option<DemergerVerification> {
    if row.action_type != "DEMERGER" {
        return None;
    }
    Some(verify_demerger(&DemergerInput {
        purpose_raw: row.purpose_raw.clone(),
        ex_date: row.ex_date.clone(),
        entitlement_ratio: positive(row.ratio_num).zip(positive(row.ratio_den)),
        stored_factor: positive(row.factor),
        saved_factor: saved_factor(c, row),
        ordinary_equity: security_class(identity).map(|c| c == SecurityClass::OrdinaryEquity),
        identity_verified: identity.status == IdentityStatus::Verified,
        observed_price_divisor: price.and_then(|p| p.observed_price_divisor),
        evidence,
    }))
}

#[derive(Clone, Debug, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OfficialTermsPreviewInput {
    expected_database_path: String,
    import_id: i64,
    /// An official terms file chosen by the user. Read only.
    terms_file: String,
}

/// What the verification would be with the supplied terms. Nothing is stored.
#[derive(Clone, Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OfficialTermsPreview {
    import_id: i64,
    source: String,
    file_sha256: String,
    terms: SuppliedTerms,
    #[serde(skip_serializing_if = "Option::is_none")]
    rights_verification: Option<RightsVerification>,
    #[serde(skip_serializing_if = "Option::is_none")]
    demerger_verification: Option<DemergerVerification>,
    stored: bool,
    note: String,
}

fn read_terms_file(path: &str) -> AppResult<(String, String)> {
    let path = Path::new(path);
    let metadata = std::fs::metadata(path)
        .map_err(|error| format!("The terms file cannot be read: {error}"))?;
    if !metadata.is_file() || metadata.len() > MAX_TERMS_FILE_BYTES {
        return Err("The terms file must be a regular file of at most 1 MB.".to_string());
    }
    let bytes =
        std::fs::read(path).map_err(|error| format!("The terms file cannot be read: {error}"))?;
    let text = String::from_utf8(bytes.clone())
        .map_err(|_| "The terms file is not UTF-8 text.".to_string())?;
    Ok((text, sha256_hex(&bytes)))
}

pub(super) fn preview_with_terms(
    c: &Connection,
    row: &CorporateActionImportRow,
    identity: &Determination,
    price: Option<&Resolution>,
    terms_text: &str,
    file_sha256: String,
    facts: RightsFacts,
) -> AppResult<OfficialTermsPreview> {
    let mut terms = parse_supplied_terms(terms_text)?;
    let matches = terms.exchange == row.exchange
        && Some(terms.symbol.as_str()) == row.symbol.as_deref()
        && Some(terms.ex_date.as_str()) == row.ex_date.as_deref()
        && terms.kind == row.action_type;
    if !matches {
        return Err(format!(
            "The terms file is for {} {} {} on {}, which is not this notice.",
            terms.kind, terms.exchange, terms.symbol, terms.ex_date
        ));
    }
    let reference = format!("{SUPPLIED_TERMS_SOURCE} sha256:{file_sha256}");
    if let Some(rights) = terms.rights.as_mut() {
        rights.reference = reference.clone();
    }
    if let Some(demerger) = terms.demerger.as_mut() {
        demerger.reference = reference;
    }
    Ok(OfficialTermsPreview {
        import_id: row.id,
        source: SUPPLIED_TERMS_SOURCE.to_string(),
        rights_verification: evaluate_rights(
            row,
            identity,
            price,
            terms.rights.clone(),
            None,
            facts,
        ),
        demerger_verification: evaluate_demerger(c, row, identity, price, terms.demerger.clone()),
        file_sha256,
        terms,
        stored: false,
        note: "Preview only. The supplied terms were not saved, and the application cannot confirm where the file came from.".to_string(),
    })
}

/// Read-only preview of a notice against a supplied official terms file (CA-05C).
#[tauri::command]
pub async fn preview_corporate_action_official_terms(
    app: AppHandle,
    input: OfficialTermsPreviewInput,
) -> AppResult<OfficialTermsPreview> {
    let folder = resolve_active_database_folder(&app)?
        .ok_or_else(|| "Open a database before previewing official terms.".to_string())?;
    verify_import_lookup_database(&folder, &input.expected_database_path)?;
    let captures = event_date_identity::captures_folder(&app);
    tauri::async_runtime::spawn_blocking(move || {
        let (text, sha) = read_terms_file(&input.terms_file)?;
        let connection = open_read_only_connection_for_folder(&folder)?;
        let rows = read_import_rows_by_ids(&connection, &[input.import_id])?;
        let row = rows
            .into_iter()
            .next()
            .ok_or_else(|| "The notice was not found in this database.".to_string())?;
        let chain = event_date_identity::load_chain_source(&connection).unwrap_or(None);
        let masters = event_date_identity::load_master_captures(captures);
        let (identity, evidence) = event_date_identity::evaluate_with_evidence(
            &connection,
            &event_date_identity::Subject::of(&row),
            chain.as_ref(),
            &masters,
        )?;
        let price = event_price_window::evaluate(&connection, &folder, &row, &identity, &evidence);
        let lists = FaceValueLists::load(Some(&folder));
        let facts = rights_facts(&connection, Some(&folder), &row, &lists);
        preview_with_terms(
            &connection,
            &row,
            &identity,
            Some(&price),
            &text,
            sha,
            facts,
        )
    })
    .await
    .map_err(|error| error.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    use eod_plugin_india_ca::event_date_identity::{determine, Claim, Input as IdentityInput};
    use eod_plugin_india_ca::rights_demerger::{DemergerStatus, RightsStatus};

    fn row(action_type: &str, purpose: &str) -> CorporateActionImportRow {
        CorporateActionImportRow {
            verified_adjustment_target: None,
            instrument_is_active: Some(true),
            id: 32772,
            exchange: "NSE".into(),
            source: "NSE_API".into(),
            source_file: None,
            symbol: Some("FIXCO".into()),
            isin: Some("INE000A01011".into()),
            bse_scrip_code: None,
            company_name: Some("FIXTURE COMPANY LIMITED".into()),
            purpose_raw: purpose.into(),
            ex_date: Some("2026-03-23".into()),
            record_date: None,
            action_type: action_type.into(),
            ratio_num: Some(1.0),
            ratio_den: Some(1.0),
            old_face_value: None,
            new_face_value: None,
            cash_amount: None,
            factor: None,
            price_factor: None,
            parse_status: "PARSED".into(),
            review_status: "PENDING".into(),
            message: None,
            approved_corporate_action_id: None,
            imported_at: "2026-03-01 00:00:00".into(),
            approved_at: None,
            evidence_count: 1,
            evidence_sources: vec!["NSE_API".into()],
            latest_evidence_captured_at: None,
            latest_evidence_source_locator: None,
            latest_evidence_note: None,
        }
    }

    fn identity(row: &CorporateActionImportRow) -> Determination {
        determine(&IdentityInput {
            claim: Claim {
                exchange: row.exchange.clone(),
                official_code: None,
                symbol: row.symbol.clone(),
                isin: row.isin.clone(),
                security_class: None,
                settlement_series: None,
                effective_date: row.ex_date.clone(),
            },
            observations: Vec::new(),
            transitions: Vec::new(),
        })
    }

    /// FIXTURE tables with the columns the face-value reader uses.
    fn face_value_fixture() -> (Connection, CorporateActionImportRow) {
        let c = Connection::open_in_memory().unwrap();
        c.execute_batch(
            "CREATE TABLE corporate_actions(id INTEGER PRIMARY KEY, exchange TEXT, symbol TEXT,
               effective_date TEXT, action_type TEXT, factor REAL, old_face_value REAL,
               new_face_value REAL, source TEXT);
             CREATE TABLE corporate_action_imports(id INTEGER PRIMARY KEY, exchange TEXT,
               symbol TEXT, action_type TEXT, approved_corporate_action_id INTEGER, ex_date TEXT);
             CREATE TABLE corporate_action_import_evidence(id INTEGER PRIMARY KEY, import_id INTEGER,
               source_code TEXT, source_locator TEXT, captured_at TEXT, event_date_seen TEXT,
               raw_reference TEXT, note TEXT);",
        )
        .unwrap();
        (c, row("RIGHTS", "Rights 1:4 @ Premium Rs 70/-"))
    }

    fn sources(facts: &RightsFacts) -> Vec<(FaceValueSource, f64)> {
        facts
            .face_values
            .iter()
            .map(|fact| (fact.source, fact.value))
            .collect()
    }

    #[test]
    fn face_values_come_from_dated_sources_and_a_known_change_drops_todays_lists() {
        let (c, rights) = face_value_fixture();
        let dir = tempfile::tempdir().unwrap();
        let nse = dir
            .path()
            .join("reference-data/NSE/Identity/SecuritiesAvailable");
        let bse = dir.path().join("reference-data/bse");
        fs::create_dir_all(&nse).unwrap();
        fs::create_dir_all(&bse).unwrap();
        fs::write(
            nse.join("nse_identity_securities_available_equity.csv"),
            "SYMBOL,NAME OF COMPANY, SERIES, ISIN NUMBER, FACE VALUE\n\
             FIXCO,Fixture,EQ,INE000A01011,2\nTWICE,Twice,EQ,INE000B01019,2\nTWICE,Twice,BE,INE000B01019,5\n",
        )
        .unwrap();
        // Only the newest BSE list is read. Its rows carry extra empty cells.
        for (name, value) in [("20260101_1", "10.00"), ("20260201_1", "2.00")] {
            fs::write(
                bse.join(format!("bse-lifecycle-master-{name}.csv")),
                format!("Security Code,Face Value,ISIN No\n500001,{value},INE000A01011,,,\n"),
            )
            .unwrap();
        }
        let lists = FaceValueLists::load(Some(dir.path()));
        assert_eq!(lists.0.len(), 2);
        assert_eq!(
            lists.facts("INE000B01019").count(),
            0,
            "two values, no fact"
        );
        let read = |row: &CorporateActionImportRow| sources(&rights_facts(&c, None, row, &lists));
        let list = FaceValueSource::SecuritiesList;
        assert_eq!(read(&rights), vec![(list, 2.0), (list, 2.0)]);

        // A later saved split: its old value counts, today's lists do not.
        c.execute_batch(
            "INSERT INTO corporate_actions VALUES
               (1,'NSE','FIXCO','2027-01-10','SPLIT',5,10,2,'NSE_API'),
               (2,'NSE','FIXCO','2028-01-10','SPLIT',2,2,1,'NSE_API');",
        )
        .unwrap();
        assert_eq!(read(&rights), vec![(FaceValueSource::LaterSplit, 10.0)]);
        // The other exchange's row for the same split agrees, or shows up.
        c.execute(
            "INSERT INTO corporate_actions VALUES (4,'BSE','FIXCO','2027-01-10','SPLIT',5,5,1,'BSE_API')",
            [],
        )
        .unwrap();
        assert_eq!(
            read(&rights),
            vec![
                (FaceValueSource::LaterSplit, 10.0),
                (FaceValueSource::LaterSplit, 5.0)
            ]
        );
        // A manual split still shows that the value changed, but is no source.
        c.execute("UPDATE corporate_actions SET source='MANUAL'", [])
            .unwrap();
        assert!(read(&rights).is_empty());
        // So does a split notice that nobody approved yet.
        c.execute("DELETE FROM corporate_actions", []).unwrap();
        c.execute(
            "INSERT INTO corporate_action_imports VALUES (9,'NSE','FIXCO','SPLIT',NULL,'2026-08-01')",
            [],
        )
        .unwrap();
        assert!(read(&rights).is_empty());
        // A split on the ex-date itself leaves nothing certain.
        c.execute("DELETE FROM corporate_action_imports", [])
            .unwrap();
        c.execute(
            "INSERT INTO corporate_actions VALUES (3,'NSE','FIXCO','2026-03-23','SPLIT',5,10,2,'NSE_API')",
            [],
        )
        .unwrap();
        assert!(read(&rights).is_empty());

        // Another action type is not looked up at all.
        assert!(rights_facts(&c, None, &row("DEMERGER", "x"), &lists)
            .face_values
            .is_empty());
    }

    #[test]
    fn the_nse_face_value_counts_only_when_collected_by_the_ex_date() {
        let (c, rights) = face_value_fixture();
        let payload = format!(
            r#"{{"exDate":"2026-03-23","purposeRaw":"{}","{NSE_FACE_VALUE_KEY}":"10"}}"#,
            rights.purpose_raw
        );
        c.execute(
            "INSERT INTO corporate_action_import_evidence VALUES (1,?,'NSE_API',
               'https://www.nseindia.com/api/corporates-corporateActions?index=equities',
               '2026-03-20 05:00:00','2026-03-23',?,'Captured')",
            params![rights.id, payload],
        )
        .unwrap();
        let read = || sources(&rights_facts(&c, None, &rights, &FaceValueLists::default()));
        assert_eq!(read(), vec![(FaceValueSource::NseNotice, 10.0)]);
        for change in [
            "captured_at='2026-03-24 05:00:00'",
            "note='Backfilled later'",
            "source_locator='https://example.test/api'",
            "raw_reference=replace(raw_reference,'2026-03-23','2026-03-30')",
        ] {
            c.execute_batch("SAVEPOINT probe").unwrap();
            c.execute(
                &format!("UPDATE corporate_action_import_evidence SET {change}"),
                [],
            )
            .unwrap();
            assert!(read().is_empty(), "{change}");
            c.execute_batch("ROLLBACK TO probe; RELEASE probe").unwrap();
        }
    }

    /// FIXTURE rows. The premium-only wording mirrors the audit note for
    /// CENTRLROAD import 32772; every value is otherwise invented.
    #[test]
    fn premium_only_rights_notice_is_held_and_a_preview_never_stores() {
        let c = Connection::open_in_memory().unwrap();
        c.execute_batch(
            "CREATE TABLE corporate_actions(id INTEGER PRIMARY KEY, factor REAL);
             INSERT INTO corporate_actions VALUES (7, 1.25);",
        )
        .unwrap();
        let mut rights = row("RIGHTS", "Rights 1:1 @ premium Rs 30/-");
        rights.cash_amount = Some(30.0);
        let id = identity(&rights);
        let v = evaluate_rights(&rights, &id, None, None, None, RightsFacts::default()).unwrap();
        assert!(v.blockers.contains(&RightsStatus::PremiumOnly));
        assert!(!v.terms_support_approval);
        assert!(v.terp.is_none());
        assert!(evaluate_demerger(&c, &rights, &id, None, None).is_none());

        // A supplied official terms file completes the price in a preview only.
        let file = "kind,exchange,symbol,ex_date,source_reference,face_value,premium\n\
            RIGHTS,NSE,FIXCO,2026-03-23,FIXTURE letter of offer,10,30\n";
        let before: i64 = c
            .query_row("SELECT total_changes()", [], |r| r.get(0))
            .unwrap();
        let preview = preview_with_terms(
            &c,
            &rights,
            &id,
            None,
            file,
            "abc".into(),
            RightsFacts::default(),
        )
        .unwrap();
        assert!(!preview.stored);
        assert_eq!(preview.source, SUPPLIED_TERMS_SOURCE);
        let v = preview.rights_verification.unwrap();
        assert_eq!(v.source_terms.established_issue_price, Some(40.0));
        assert!(v.blockers.contains(&RightsStatus::StoredPriceMismatch));
        assert!(!v.blockers.contains(&RightsStatus::PremiumOnly));
        assert_eq!(
            before,
            c.query_row("SELECT total_changes()", [], |r| r.get::<_, i64>(0))
                .unwrap()
        );

        // A file for another notice is refused.
        let other = "kind,exchange,symbol,ex_date,source_reference,issue_price\n\
            RIGHTS,NSE,OTHER,2026-03-23,x,40\n";
        assert!(preview_with_terms(
            &c,
            &rights,
            &id,
            None,
            other,
            "abc".into(),
            RightsFacts::default()
        )
        .unwrap_err()
        .contains("not this notice"));

        // Demerger: the saved factor is shown and no factor is proposed.
        let mut demerger = row("DEMERGER", "Scheme of Arrangement - Demerger");
        demerger.approved_corporate_action_id = Some(7);
        let v = evaluate_demerger(&c, &demerger, &id, None, None).unwrap();
        assert_eq!(v.status, DemergerStatus::EntitlementRatioOnly);
        assert_eq!(v.saved_price_factor, Some(0.8));
        assert_eq!(v.proposed_price_factor, None);
        assert!(v.historical_factor_preserved);
        let saved: f64 = c
            .query_row("SELECT factor FROM corporate_actions WHERE id=7", [], |r| {
                r.get(0)
            })
            .unwrap();
        assert_eq!(saved, 1.25, "the saved factor is not rewritten");
    }
}
