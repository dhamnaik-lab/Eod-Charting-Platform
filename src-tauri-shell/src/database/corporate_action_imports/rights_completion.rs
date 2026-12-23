//! Rights self-service, step 3: the owner completes a rights notice.
//!
//! Save, Undo, "No official proof available" and Reopen. Each answer is a new
//! row: terms in `corporate_action_import_evidence`, the rest in
//! `corporate_action_import_decisions`. Nothing here approves, writes a price
//! or touches a factor in the ledger, and an approved notice is never changed.
use super::rights_approval::{judge, read_records};
use super::*;
use eod_plugin_india_ca::rights_approval::{unsupported, IdentityBasis, RightsApproval, SetAside};
use eod_plugin_india_ca::rights_demerger::{
    notice_premium, premium_stored_as_price, same, CompanyConfirmation, OwnerDocument, OwnerTerms,
    RightsStatus,
};
use serde::{Deserialize, Serialize};

pub(super) const OWNER_TERMS_SOURCE: &str = "OWNER_CONFIRMED_TERMS";
const SAVED_DECISION: &str = "OWNER_TERMS_SAVED";
const UNDONE_DECISION: &str = "OWNER_TERMS_UNDONE";
pub(super) const NO_PROOF_DECISION: &str = "RIGHTS_NO_OFFICIAL_PROOF";
pub(super) const REOPENED_DECISION: &str = "RIGHTS_REOPENED";
const SAVED_MESSAGE: &str = "Rights terms saved by the owner";
const MAX_SHARES: f64 = 1_000_000.0;
const MAX_AMOUNT: f64 = 10_000_000.0;

/// Numbers as text, so that Undo restores exactly the stored value.
mod exact {
    use serde::{de::Error, Deserialize, Deserializer, Serialize, Serializer};

    pub(super) fn serialize<S: Serializer>(value: &Option<f64>, s: S) -> Result<S::Ok, S::Error> {
        value.map(|number| format!("{number:?}")).serialize(s)
    }

    pub(super) fn deserialize<'de, D: Deserializer<'de>>(d: D) -> Result<Option<f64>, D::Error> {
        Option::<String>::deserialize(d)?
            .map(|text| text.parse::<f64>().map_err(D::Error::custom))
            .transpose()
    }
}

/// The columns a save replaces, as they were before it.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct NoticeTerms {
    #[serde(with = "exact")]
    ratio_num: Option<f64>,
    #[serde(with = "exact")]
    ratio_den: Option<f64>,
    #[serde(with = "exact")]
    cash_amount: Option<f64>,
    #[serde(with = "exact")]
    factor: Option<f64>,
    #[serde(with = "exact")]
    price_factor: Option<f64>,
    parse_status: String,
    review_status: String,
    message: Option<String>,
}

impl NoticeTerms {
    fn of(row: &CorporateActionImportRow) -> Self {
        Self {
            ratio_num: row.ratio_num,
            ratio_den: row.ratio_den,
            cash_amount: row.cash_amount,
            factor: row.factor,
            price_factor: row.price_factor,
            parse_status: row.parse_status.clone(),
            review_status: row.review_status.clone(),
            message: row.message.clone(),
        }
    }

    fn put_back(&self, row: &mut CorporateActionImportRow) {
        row.ratio_num = self.ratio_num;
        row.ratio_den = self.ratio_den;
        row.cash_amount = self.cash_amount;
        row.factor = self.factor;
        row.price_factor = self.price_factor;
        row.parse_status = self.parse_status.clone();
    }
}

/// One `OWNER_CONFIRMED_TERMS` evidence row, stored as JSON.
#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Entry {
    version: u32,
    /// `SAVE` or `UNDO`.
    action: String,
    at: String,
    /// The evidence row that an `UNDO` takes back.
    #[serde(skip_serializing_if = "Option::is_none")]
    undoes: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    terms: Option<OwnerTerms>,
    #[serde(skip_serializing_if = "Option::is_none")]
    previous: Option<NoticeTerms>,
    exchange: String,
    symbol: Option<String>,
    isin: Option<String>,
    ex_date: Option<String>,
    purpose_raw: String,
}

/// Terms in force: saved by the owner and not undone.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct SavedTerms {
    evidence_id: i64,
    saved_at: String,
    pub(super) terms: OwnerTerms,
    #[serde(skip)]
    previous: NoticeTerms,
}

/// What the owner has decided about one notice so far.
#[derive(Clone, Debug, Default)]
pub(super) struct OwnerState {
    saves: Vec<SavedTerms>,
    pub(super) set_aside: Option<SetAside>,
}

impl OwnerState {
    pub(super) fn current(&self) -> Option<&SavedTerms> {
        self.saves.last()
    }

    /// The notice as it was before the owner saved anything.
    fn original(&self, row: &CorporateActionImportRow) -> CorporateActionImportRow {
        let mut original = row.clone();
        if let Some(first) = self.saves.first() {
            first.previous.put_back(&mut original);
        }
        original
    }
}

/// Rows are only ever added, so the present state is read from their order.
pub(super) fn owner_state(c: &Connection, import_id: i64) -> AppResult<OwnerState> {
    let mut statement = c
        .prepare_cached(
            "SELECT id, raw_reference FROM corporate_action_import_evidence
             WHERE import_id = ? AND source_code = ? ORDER BY id",
        )
        .map_err(|e| e.to_string())?;
    let rows = statement
        .query_map(params![import_id, OWNER_TERMS_SOURCE], |r| {
            Ok((r.get::<_, i64>(0)?, r.get::<_, Option<String>>(1)?))
        })
        .map_err(|e| e.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?;
    let mut saves: Vec<SavedTerms> = Vec::new();
    for (id, raw) in rows {
        let unreadable = || format!("The saved rights terms #{id} cannot be read.");
        let entry: Entry =
            serde_json::from_str(raw.as_deref().unwrap_or_default()).map_err(|_| unreadable())?;
        match (entry.action.as_str(), entry.terms, entry.previous) {
            ("SAVE", Some(terms), Some(previous)) => saves.push(SavedTerms {
                evidence_id: id,
                saved_at: entry.at,
                terms,
                previous,
            }),
            ("UNDO", _, _) if entry.undoes == saves.last().map(|saved| saved.evidence_id) => {
                saves.pop();
            }
            _ => return Err(unreadable()),
        }
    }
    Ok(OwnerState {
        saves,
        set_aside: set_aside_notices(c, &[import_id])?.remove(&import_id),
    })
}

/// Notices whose latest owner decision is "No official proof available".
pub(super) fn set_aside_notices(c: &Connection, ids: &[i64]) -> AppResult<HashMap<i64, SetAside>> {
    let mut found = HashMap::new();
    for page in ids.chunks(500) {
        let sql = format!(
            "SELECT d.import_id, d.reason, d.decided_at FROM corporate_action_import_decisions d
             WHERE d.import_id IN ({}) AND d.decision_type = '{NO_PROOF_DECISION}'
               AND NOT EXISTS (SELECT 1 FROM corporate_action_import_decisions later
                 WHERE later.import_id = d.import_id AND later.id > d.id
                   AND later.decision_type IN ('{NO_PROOF_DECISION}', '{REOPENED_DECISION}'))",
            super::super::question_marks(page.len())
        );
        let mut statement = c.prepare_cached(&sql).map_err(|e| e.to_string())?;
        let rows = statement
            .query_map(params_from_iter(page), |r| {
                Ok((
                    r.get::<_, i64>(0)?,
                    SetAside {
                        reason: r.get(1)?,
                        at: r.get(2)?,
                    },
                ))
            })
            .map_err(|e| e.to_string())?;
        for row in rows {
            let (id, aside) = row.map_err(|e| e.to_string())?;
            found.insert(id, aside);
        }
    }
    Ok(found)
}

/// Notices with owner-saved terms that arrived with exactly the candidate's
/// terms. Without this, the next Fetch would store such a notice twice.
pub(super) fn notices_with_original_terms(
    c: &Connection,
    candidate: &NewImportCandidate,
) -> AppResult<Vec<(i64, Option<String>, Option<String>)>> {
    if candidate.action_type != "RIGHTS" {
        return Ok(Vec::new());
    }
    let mut statement = c
        .prepare_cached(
            "SELECT id, symbol, isin FROM corporate_action_imports i
             WHERE exchange = ? AND action_type = 'RIGHTS'
               AND COALESCE(ex_date, '') = COALESCE(?, '')
               AND COALESCE(record_date, '') = COALESCE(?, '')
               AND EXISTS (SELECT 1 FROM corporate_action_import_evidence
                 WHERE import_id = i.id AND source_code = ?)
             ORDER BY id DESC",
        )
        .map_err(|e| e.to_string())?;
    let rows = statement
        .query_map(
            params![
                candidate.exchange,
                candidate.ex_date,
                candidate.record_date,
                OWNER_TERMS_SOURCE
            ],
            |r| Ok((r.get::<_, i64>(0)?, r.get(1)?, r.get(2)?)),
        )
        .map_err(|e| e.to_string())?
        .collect::<Result<Vec<(i64, Option<String>, Option<String>)>, _>>()
        .map_err(|e| e.to_string())?;
    let mut matching = Vec::new();
    for row in rows {
        let state = owner_state(c, row.0)?;
        let Some(first) = state.saves.first() else {
            // Every save was undone: the stored terms are the original ones.
            continue;
        };
        let arrived = &first.previous;
        if [
            (arrived.ratio_num, candidate.ratio_num),
            (arrived.ratio_den, candidate.ratio_den),
            (arrived.cash_amount, candidate.cash_amount),
        ]
        .iter()
        .all(|(stored, new)| match (stored, new) {
            (Some(stored), Some(new)) => same(*stored, *new),
            (None, None) => true,
            _ => false,
        }) {
            matching.push(row);
        }
    }
    Ok(matching)
}

// ------------------------------------------------------------- the form --

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RightsTermsInput {
    expected_database_path: String,
    import_id: i64,
    new_shares: Option<f64>,
    held_shares: Option<f64>,
    premium: Option<f64>,
    face_value: Option<f64>,
    issue_price: Option<f64>,
    document_name: Option<String>,
    document_date: Option<String>,
    /// Given when the owner confirms which number is the new shares.
    ratio_reason: Option<String>,
    /// Given when the owner confirms that the notice belongs to this company.
    company_reason: Option<String>,
    /// `decision.reviewFingerprint` of the row on screen. Required to save.
    review_fingerprint: Option<String>,
}

/// Terms the application knows without the owner.
#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KnownTerms {
    new_shares: Option<f64>,
    held_shares: Option<f64>,
    premium: Option<f64>,
    face_value: Option<f64>,
    face_value_source: Option<String>,
    issue_price: Option<f64>,
    /// The price is stated officially, or the ex-date price supports it.
    price_supported: bool,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RightsTermsPreview {
    import_id: i64,
    known: KnownTerms,
    /// The full issue price these entries give.
    issue_price: Option<f64>,
    typed: Vec<String>,
    needs_document: bool,
    needs_ratio_confirmation: bool,
    needs_company_confirmation: bool,
    /// Everything that stops saving, in plain words. Empty: Save is allowed.
    problems: Vec<String>,
    /// How the notice would stand after saving these terms.
    approval: Option<RightsApproval>,
}

fn text(value: &Option<String>) -> Option<String> {
    normalize_optional_text(value.as_deref())
}

fn today() -> String {
    chrono::Utc::now()
        .with_timezone(&chrono::FixedOffset::east_opt(19800).expect("IST"))
        .format("%Y-%m-%d")
        .to_string()
}

fn known_terms(
    original: &CorporateActionImportRow,
    records: &rights_approval::Records,
) -> AppResult<KnownTerms> {
    let verification = judge(original, records, &OwnerState::default())?.verification;
    let source = &verification.source_terms;
    let facts = &records.facts.face_values;
    let (face_value, face_value_source) = match (source.stated_face_value, facts.first()) {
        (Some(value), _) => (Some(value), Some("the notice".to_string())),
        (None, Some(first)) if facts.iter().all(|fact| same(fact.value, first.value)) => (
            Some(first.value),
            Some(match &first.evidence_date {
                Some(date) => format!("{} ({date})", first.reference),
                None => first.reference.clone(),
            }),
        ),
        _ => (None, None),
    };
    let proposal = verification.proposal.as_ref();
    Ok(KnownTerms {
        new_shares: source.new_shares,
        held_shares: source.held_shares,
        premium: notice_premium(&original.purpose_raw),
        face_value,
        face_value_source,
        issue_price: source
            .established_issue_price
            .or_else(|| proposal.and_then(|p| p.issue_price)),
        price_supported: source.established_issue_price.is_some()
            || proposal.is_some_and(|p| p.agrees_with_ex_date_price == Some(true)),
    })
}

/// The entries checked and judged. `terms` is present once they can be saved.
fn prepare(
    c: &Connection,
    folder: &Path,
    row: &CorporateActionImportRow,
    state: &OwnerState,
    input: &RightsTermsInput,
) -> AppResult<(RightsTermsPreview, Option<OwnerTerms>)> {
    ensure_open_rights_notice(row)?;
    check_entries(row, state, input, &read_records(c, folder, row, true)?)
}

fn check_entries(
    row: &CorporateActionImportRow,
    state: &OwnerState,
    input: &RightsTermsInput,
    records: &rights_approval::Records,
) -> AppResult<(RightsTermsPreview, Option<OwnerTerms>)> {
    let known = known_terms(&state.original(row), records)?;
    let mut preview = RightsTermsPreview {
        import_id: row.id,
        known: known.clone(),
        issue_price: None,
        typed: Vec::new(),
        needs_document: false,
        needs_ratio_confirmation: false,
        needs_company_confirmation: false,
        problems: Vec::new(),
        approval: None,
    };
    let problems = &mut preview.problems;
    if state.set_aside.is_some() {
        problems.push("This notice is set aside. Reopen it first.".to_string());
    }
    if row.symbol.is_none() || row.review_status == "UNRESOLVED" {
        problems.push(
            "This notice is not matched to a local company yet. Match it in Identity & History first."
                .to_string(),
        );
    }

    let amount =
        |value: Option<f64>, most: f64| value.filter(|v| v.is_finite() && *v > 0.0 && *v <= most);
    let ratio = amount(input.new_shares, MAX_SHARES).zip(amount(input.held_shares, MAX_SHARES));
    if ratio.is_none() {
        problems.push("Enter the new shares and the shares held.".to_string());
    }
    let premium = input
        .premium
        .filter(|v| v.is_finite() && (0.0..=MAX_AMOUNT).contains(v));
    if input.premium.is_some() && premium.is_none() {
        problems.push("The premium must be zero or more.".to_string());
    }
    let face_value = amount(input.face_value, MAX_AMOUNT);
    if input.face_value.is_some() && face_value.is_none() {
        problems.push("The face value must be more than zero.".to_string());
    }
    let sum = face_value
        .zip(premium)
        .map(|(face, premium)| ((face + premium) * 10_000.0).round() / 10_000.0);
    let stated_price = amount(input.issue_price, MAX_AMOUNT);
    if input.issue_price.is_some() && stated_price.is_none() {
        problems.push("The issue price must be more than zero.".to_string());
    }
    if let (Some(price), Some(sum)) = (stated_price, sum) {
        if !same(price, sum) {
            problems.push(format!(
                "The issue price {price} is not the face value plus the premium ({sum})."
            ));
        }
    }
    let price = stated_price.or(sum);
    preview.issue_price = price;
    match price {
        None if input.issue_price.is_none() => problems
            .push("Enter the issue price, or the face value and the premium.".to_string()),
        Some(price) if premium_stored_as_price(&row.purpose_raw, price) => problems.push(
            "This is the premium in the notice. Enter the full issue price: face value plus premium."
                .to_string(),
        ),
        _ => {}
    }
    let (Some((new_shares, held_shares)), Some(issue_price)) = (ratio, price) else {
        return Ok((preview, None));
    };

    let differs = |value: Option<f64>, known: Option<f64>| {
        value.is_some_and(|value| !known.is_some_and(|known| same(known, value)))
    };
    let mut typed = Vec::new();
    if differs(Some(new_shares), known.new_shares) || differs(Some(held_shares), known.held_shares)
    {
        typed.push("RATIO".to_string());
    }
    if differs(premium, known.premium) {
        typed.push("PREMIUM".to_string());
    }
    if differs(face_value, known.face_value) {
        typed.push("FACE_VALUE".to_string());
    }
    if differs(Some(issue_price), known.issue_price) && sum.is_none() {
        typed.push("ISSUE_PRICE".to_string());
    }
    // A proposal that the ex-date price does not support needs the owner's proof.
    preview.needs_document = !typed.is_empty() || !known.price_supported;
    preview.typed = typed.clone();
    let document = match (text(&input.document_name), text(&input.document_date)) {
        (Some(name), Some(date)) => {
            let valid = NaiveDate::parse_from_str(&date, "%Y-%m-%d").is_ok() && date.len() == 10;
            if name.chars().count() < 3 || name.chars().count() > 500 {
                problems.push("The document name must have 3 to 500 characters.".to_string());
            }
            if !valid || date > today() {
                problems.push("The document date must be a date up to today.".to_string());
            }
            Some(OwnerDocument { name, date })
        }
        (None, None) => {
            if preview.needs_document {
                problems.push(
                    "Enter where you found it: the document name or link, and its date."
                        .to_string(),
                );
            }
            None
        }
        _ => {
            problems.push("Enter both the document name or link and its date.".to_string());
            None
        }
    };

    let mut terms = OwnerTerms {
        new_shares,
        held_shares,
        premium,
        face_value,
        face_value_source: (face_value.is_some()
            && !typed.iter().any(|field| field == "FACE_VALUE"))
        .then(|| known.face_value_source.clone())
        .flatten(),
        issue_price,
        typed,
        document,
        ratio_reason: None,
        company: None,
    };
    let judge_terms = |terms: &OwnerTerms| {
        let mut candidate = row.clone();
        candidate.ratio_num = Some(new_shares);
        candidate.ratio_den = Some(held_shares);
        candidate.cash_amount = Some(issue_price);
        candidate.parse_status = "PARSED".to_string();
        let saved = OwnerState {
            saves: vec![SavedTerms {
                evidence_id: 0,
                saved_at: String::new(),
                terms: terms.clone(),
                previous: NoticeTerms::of(row),
            }],
            set_aside: None,
        };
        judge(&candidate, records, &saved)
    };
    let mut reason = |value: &Option<String>, label: &str| match text(value) {
        None => None,
        Some(value) => match normalize_resolution_decision_reason(Some(&value), label) {
            Ok(value) => Some(value),
            Err(error) => {
                problems.push(error);
                None
            }
        },
    };
    let ratio_reason = reason(&input.ratio_reason, "Confirming the ratio");
    let company_reason = reason(&input.company_reason, "Confirming the company");

    let first = judge_terms(&terms)?;
    if let Some(status) = unsupported(&first.verification) {
        problems.push(match status {
            RightsStatus::MixedTerms => "The notice mixes the rights issue with another component or another kind of security. It cannot be completed here.",
            RightsStatus::PaymentScheduleIncomplete => "The shares are payable in instalments. This cannot be completed here.",
            _ => "This is a rights entitlement or a partly paid share. It cannot be completed here.",
        }.to_string());
    }
    preview.needs_ratio_confirmation = first
        .verification
        .blockers
        .contains(&RightsStatus::RatioDirectionUnconfirmed);
    if preview.needs_ratio_confirmation {
        if ratio_reason.is_none() && text(&input.ratio_reason).is_none() {
            problems.push(format!(
                "Confirm that the document gives {new_shares} new shares for every {held_shares} held."
            ));
        }
        terms.ratio_reason = ratio_reason;
    }
    preview.needs_company_confirmation =
        first.approval.identity_basis == IdentityBasis::Unconfirmed;
    if preview.needs_company_confirmation {
        terms.company = company_reason.map(|reason| CompanyConfirmation {
            reason,
            exchange: row.exchange.clone(),
            symbol: row.symbol.clone(),
            isin: row.isin.clone(),
            open_checks: first.approval.open_checks(),
        });
    }
    preview.approval = Some(judge_terms(&terms)?.approval);
    let savable = preview.problems.is_empty();
    Ok((preview, savable.then_some(terms)))
}

// ------------------------------------------------------------- writing --

fn ensure_open_rights_notice(row: &CorporateActionImportRow) -> AppResult<()> {
    if row.action_type != "RIGHTS" {
        return Err("Only a rights notice can be completed here.".to_string());
    }
    if row.approved_corporate_action_id.is_some() || row.review_status == "APPROVED" {
        return Err(
            "This notice is already approved. Revoke the approval before changing its terms."
                .to_string(),
        );
    }
    Ok(())
}

/// The caller owns the transaction, as in every function below.
fn update_notice(c: &Connection, id: i64, terms: &NoticeTerms) -> AppResult<()> {
    let changed = c
        .execute(
            "UPDATE corporate_action_imports
             SET ratio_num = ?, ratio_den = ?, cash_amount = ?, factor = ?, price_factor = ?,
                 parse_status = ?, review_status = ?, message = ?
             WHERE id = ? AND approved_corporate_action_id IS NULL AND review_status <> 'APPROVED'",
            params![
                terms.ratio_num,
                terms.ratio_den,
                terms.cash_amount,
                terms.factor,
                terms.price_factor,
                terms.parse_status,
                terms.review_status,
                terms.message,
                id
            ],
        )
        .map_err(|e| e.to_string())?;
    if changed != 1 {
        return Err("The notice changed. Load & Validate, then try again.".to_string());
    }
    Ok(())
}

/// Always a new row: `ensure_import_evidence` would reuse an identical one.
/// The identity columns stay empty because they mean "seen in the official
/// notice"; the values are in the JSON.
fn add_evidence(
    c: &Connection,
    row: &CorporateActionImportRow,
    locator: Option<&str>,
    note: &str,
    entry: &Entry,
) -> AppResult<i64> {
    c.execute(
        "INSERT INTO corporate_action_import_evidence
           (import_id, source_code, source_locator, captured_at, raw_reference, note)
         VALUES (?, ?, ?, ?, ?, ?)",
        params![
            row.id,
            OWNER_TERMS_SOURCE,
            locator,
            entry.at,
            serde_json::to_string(entry).map_err(|e| e.to_string())?,
            note
        ],
    )
    .map_err(|e| e.to_string())?;
    Ok(c.last_insert_rowid())
}

fn entry(row: &CorporateActionImportRow, action: &str) -> Entry {
    Entry {
        version: 1,
        action: action.to_string(),
        at: now_iso(),
        undoes: None,
        terms: None,
        previous: None,
        exchange: row.exchange.clone(),
        symbol: row.symbol.clone(),
        isin: row.isin.clone(),
        ex_date: row.ex_date.clone(),
        purpose_raw: row.purpose_raw.clone(),
    }
}

pub(super) fn save_terms(c: &Connection, folder: &Path, input: &RightsTermsInput) -> AppResult<()> {
    let row = get_import_row(c, input.import_id)?;
    ensure_open_rights_notice(&row)?;
    let on_screen = input
        .review_fingerprint
        .as_deref()
        .ok_or("The reviewed notice is missing. Load & Validate, then try again.")?;
    if import_decision::review_fingerprint(c, &row)?.as_deref() != Some(on_screen) {
        return Err("The notice changed after you opened it. Open it again.".to_string());
    }
    let state = owner_state(c, row.id)?;
    let (preview, terms) = prepare(c, folder, &row, &state, input)?;
    let terms = terms.ok_or_else(|| preview.problems.join(" "))?;
    if state.current().is_some_and(|saved| saved.terms == terms) {
        return Err("These terms are already saved.".to_string());
    }
    let previous = NoticeTerms::of(&row);
    let from = terms
        .document
        .as_ref()
        .map(|document| format!("{} ({})", document.name, document.date));
    update_notice(
        c,
        row.id,
        &NoticeTerms {
            ratio_num: Some(terms.new_shares),
            ratio_den: Some(terms.held_shares),
            cash_amount: Some(terms.issue_price),
            // A factor taken from a price drop is never used for approval.
            factor: None,
            price_factor: None,
            parse_status: "PARSED".to_string(),
            // An identity hold is not a question about the terms: it stays.
            review_status: if matches!(row.review_status.as_str(), "NEEDS_REVIEW" | "UNSUPPORTED") {
                "PENDING".to_string()
            } else {
                row.review_status.clone()
            },
            message: Some(format!(
                "{SAVED_MESSAGE}: {} new for every {} held at Rs {}. Not approved.",
                terms.new_shares, terms.held_shares, terms.issue_price
            )),
        },
    )?;
    let mut saved = entry(&row, "SAVE");
    saved.previous = Some(previous);
    saved.terms = Some(terms.clone());
    let evidence_id = add_evidence(
        c,
        &row,
        terms.document.as_ref().map(|d| d.name.as_str()),
        "Terms saved by the owner. Not an exchange record.",
        &saved,
    )?;
    let mut reason = format!(
        "Evidence #{evidence_id}: {} new for every {} held at Rs {}. Source: {}.",
        terms.new_shares,
        terms.held_shares,
        terms.issue_price,
        from.as_deref().unwrap_or("known to the application")
    );
    if let Some(ratio) = &terms.ratio_reason {
        reason.push_str(&format!(" Ratio confirmed: {ratio}"));
    }
    if let Some(company) = &terms.company {
        reason.push_str(&format!(" Company confirmed: {}", company.reason));
    }
    // This row also keeps Load & Validate from reclassifying the notice.
    let updated = get_import_row(c, row.id)?;
    record_corporate_action_import_decision(c, &row, &updated, SAVED_DECISION, &reason)
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RightsTermsUndoInput {
    expected_database_path: String,
    import_id: i64,
    /// The save on screen, `rightsSavedTerms.evidenceId`.
    evidence_id: i64,
}

pub(super) fn undo_terms(c: &Connection, import_id: i64, evidence_id: i64) -> AppResult<()> {
    let row = get_import_row(c, import_id)?;
    ensure_open_rights_notice(&row)?;
    let state = owner_state(c, import_id)?;
    if state.set_aside.is_some() {
        return Err("This notice is set aside. Reopen it first.".to_string());
    }
    let saved = state
        .current()
        .ok_or("There are no saved terms to undo on this notice.")?;
    if saved.evidence_id != evidence_id {
        return Err("Other terms were saved since. Open the notice again.".to_string());
    }
    let as_saved = matches!((row.ratio_num, row.ratio_den, row.cash_amount),
        (Some(new), Some(held), Some(price)) if same(new, saved.terms.new_shares)
            && same(held, saved.terms.held_shares) && same(price, saved.terms.issue_price));
    if !as_saved {
        return Err("The terms on the notice are not the saved ones, so Undo cannot run.".into());
    }
    let mut restored = saved.previous.clone();
    // Keep an identity answer or a revoke note that came after the save.
    if !matches!(row.review_status.as_str(), "PENDING" | "NEEDS_REVIEW") {
        restored.review_status = row.review_status.clone();
    }
    if !row
        .message
        .as_deref()
        .is_some_and(|message| message.starts_with(SAVED_MESSAGE))
    {
        restored.message = row.message.clone();
    }
    update_notice(c, row.id, &restored)?;
    let mut undone = entry(&row, "UNDO");
    undone.undoes = Some(evidence_id);
    undone.previous = Some(NoticeTerms::of(&row));
    add_evidence(
        c,
        &row,
        None,
        "The owner took back the last saved terms.",
        &undone,
    )?;
    let updated = get_import_row(c, row.id)?;
    record_corporate_action_import_decision(
        c,
        &row,
        &updated,
        UNDONE_DECISION,
        &format!("The terms from before evidence #{evidence_id} were restored."),
    )
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RightsSetAsideInput {
    expected_database_path: String,
    import_id: i64,
    /// `true`: no official proof available. `false`: reopen.
    set_aside: bool,
    reason: Option<String>,
}

pub(super) fn set_notice_aside(
    c: &Connection,
    import_id: i64,
    set_aside: bool,
    reason: Option<&str>,
) -> AppResult<()> {
    let row = get_import_row(c, import_id)?;
    ensure_open_rights_notice(&row)?;
    let already = set_aside_notices(c, &[import_id])?.contains_key(&import_id);
    let (decision, reason) = match (set_aside, already) {
        (true, true) => return Err("This notice is already set aside.".to_string()),
        (false, false) => return Err("This notice is not set aside.".to_string()),
        (true, false) => (
            NO_PROOF_DECISION,
            normalize_resolution_decision_reason(reason, "Setting the notice aside")?,
        ),
        (false, true) => (
            REOPENED_DECISION,
            normalize_optional_text(reason).unwrap_or_else(|| "Reopened by the owner.".to_string()),
        ),
    };
    record_corporate_action_import_decision(c, &row, &row, decision, &reason)
}

// ------------------------------------------------------------ commands --

/// One owner action: the price-store permit, the reviewed database, one
/// transaction, then the notice as it now stands.
fn write_and_read_back(
    app: &AppHandle,
    expected_database_path: &str,
    import_id: i64,
    write: impl FnOnce(&Connection, &Path) -> AppResult<()>,
) -> AppResult<ReviewedImport> {
    let _price_store_operation_permit = try_acquire_corporate_action_manual_operation()?;
    let folder = resolve_reviewed_corporate_action_database(app, expected_database_path)?;
    let connection = open_connection_for_folder(&folder, false)?;
    run_connection_transaction(&connection, |c| write(c, &folder))?;
    import_decision::snapshot_with_identity(
        &connection,
        Some(&folder),
        event_date_identity::captures_folder(app),
        |c| read_import_rows_by_ids(c, &[import_id]),
    )?
    .pop()
    .ok_or_else(|| "The notice could not be read back.".to_string())
}

/// Read-only: check the entries and show the result before saving.
#[tauri::command]
pub async fn preview_corporate_action_rights_terms(
    app: AppHandle,
    input: RightsTermsInput,
) -> AppResult<RightsTermsPreview> {
    tauri::async_runtime::spawn_blocking(move || {
        let folder =
            resolve_reviewed_corporate_action_database(&app, &input.expected_database_path)?;
        let connection = open_read_only_connection_for_folder(&folder)?;
        let row = get_import_row(&connection, input.import_id)?;
        let state = owner_state(&connection, row.id)?;
        Ok(prepare(&connection, &folder, &row, &state, &input)?.0)
    })
    .await
    .map_err(|error| error.to_string())?
}

/// Save the owner's terms on the notice. Never approves.
#[tauri::command]
pub async fn save_corporate_action_rights_terms(
    app: AppHandle,
    input: RightsTermsInput,
) -> AppResult<ReviewedImport> {
    tauri::async_runtime::spawn_blocking(move || {
        write_and_read_back(
            &app,
            &input.expected_database_path,
            input.import_id,
            |c, folder| save_terms(c, folder, &input),
        )
    })
    .await
    .map_err(|error| error.to_string())?
}

/// Put back the terms from before the last save.
#[tauri::command]
pub async fn undo_corporate_action_rights_terms(
    app: AppHandle,
    input: RightsTermsUndoInput,
) -> AppResult<ReviewedImport> {
    tauri::async_runtime::spawn_blocking(move || {
        write_and_read_back(
            &app,
            &input.expected_database_path,
            input.import_id,
            |c, _| undo_terms(c, input.import_id, input.evidence_id),
        )
    })
    .await
    .map_err(|error| error.to_string())?
}

/// "No official proof available", or reopen such a notice.
#[tauri::command]
pub async fn set_corporate_action_rights_aside(
    app: AppHandle,
    input: RightsSetAsideInput,
) -> AppResult<ReviewedImport> {
    tauri::async_runtime::spawn_blocking(move || {
        write_and_read_back(
            &app,
            &input.expected_database_path,
            input.import_id,
            |c, _| set_notice_aside(c, input.import_id, input.set_aside, input.reason.as_deref()),
        )
    })
    .await
    .map_err(|error| error.to_string())?
}

#[cfg(test)]
mod tests;
