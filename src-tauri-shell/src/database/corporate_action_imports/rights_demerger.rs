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
    DemergerVerification, InstrumentKind, OfferTerms, RightsInput, RightsVerification,
    SuppliedTerms,
};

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

pub(super) fn evaluate_rights(
    row: &CorporateActionImportRow,
    identity: &Determination,
    price: Option<&Resolution>,
    offer_terms: Option<OfferTerms>,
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
        rights_verification: evaluate_rights(row, identity, price, terms.rights.clone()),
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
    let captures = tauri::Manager::path(&app)
        .app_data_dir()
        .ok()
        .map(|dir| dir.join("official-source-captures/bse"));
    tauri::async_runtime::spawn_blocking(move || {
        let (text, sha) = read_terms_file(&input.terms_file)?;
        let connection = open_read_only_connection_for_folder(&folder)?;
        let rows = read_import_rows_by_ids(&connection, &[input.import_id])?;
        let row = rows
            .into_iter()
            .next()
            .ok_or_else(|| "The notice was not found in this database.".to_string())?;
        let chain = event_date_identity::load_chain_source(&connection).unwrap_or(None);
        let masters = event_date_identity::load_master_captures(captures.as_deref());
        let (identity, evidence) = event_date_identity::evaluate_with_evidence(
            &connection,
            &event_date_identity::Subject::of(&row),
            chain.as_ref(),
            &masters,
        )?;
        let price = event_price_window::evaluate(&connection, &folder, &row, &identity, &evidence);
        preview_with_terms(&connection, &row, &identity, Some(&price), &text, sha)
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
        let v = evaluate_rights(&rights, &id, None, None).unwrap();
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
        let preview = preview_with_terms(&c, &rights, &id, None, file, "abc".into()).unwrap();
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
        assert!(
            preview_with_terms(&c, &rights, &id, None, other, "abc".into())
                .unwrap_err()
                .contains("not this notice")
        );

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
