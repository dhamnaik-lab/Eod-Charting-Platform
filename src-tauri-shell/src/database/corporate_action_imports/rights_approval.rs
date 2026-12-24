//! Rights self-service, rule 5: may this rights notice be approved?
//!
//! Gathers the local records for the India rules in `rights_approval`. The
//! same evaluation answers the exact-ID read (Details and the Ready list), the
//! preview of new terms and every approval route. Query-only.
use super::rights_completion::OwnerState;
use super::rights_demerger::{FaceValueLists, RightsFacts};
use super::*;
use eod_plugin_india_ca::event_date_identity::Determination;
use eod_plugin_india_ca::event_price_window::Resolution;
use eod_plugin_india_ca::rights_approval::{
    assess, ApprovalInput, LocalIdentity, LocalInstrument, RightsApproval,
};
use eod_plugin_india_ca::rights_demerger::RightsVerification;

/// Everything read once for a notice, before any terms are judged.
pub(super) struct Records {
    pub(super) identity: Determination,
    price: Option<Resolution>,
    local: LocalIdentity,
    pub(super) facts: RightsFacts,
}

pub(super) struct Judged {
    pub(super) verification: RightsVerification,
    pub(super) approval: RightsApproval,
}

fn identifiers(c: &Connection, sql: &str, args: &[&dyn rusqlite::ToSql]) -> AppResult<Vec<String>> {
    let mut statement = c.prepare_cached(sql).map_err(|e| e.to_string())?;
    let rows = statement
        .query_map(args, |r| r.get::<_, Option<String>>(0))
        .map_err(|e| e.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?;
    let mut found: Vec<String> = rows
        .into_iter()
        .flatten()
        .map(|value| value.trim().to_ascii_uppercase())
        .filter(|value| !value.is_empty())
        .collect();
    found.sort();
    found.dedup();
    Ok(found)
}

fn local_identity(
    c: &Connection,
    row: &CorporateActionImportRow,
    chain: Option<&event_date_identity::ChainSource>,
) -> AppResult<LocalIdentity> {
    // What the exchange itself wrote. An older row that was copied into the
    // evidence table later is used only when there is nothing better.
    let stated = |column: &str| -> AppResult<Vec<String>> {
        let query = |copied: bool| {
            identifiers(
                c,
                &format!(
                    "SELECT {column} FROM corporate_action_import_evidence
                     WHERE import_id = ?1 AND source_code <> ?2 AND event_date_seen IS ?3
                       AND (lower(COALESCE(note, '')) LIKE '%backfill%') = ?4"
                ),
                &[
                    &row.id,
                    &rights_completion::OWNER_TERMS_SOURCE,
                    &row.ex_date,
                    &copied,
                ],
            )
        };
        let original = query(false)?;
        if original.is_empty() {
            query(true)
        } else {
            Ok(original)
        }
    };
    let symbol = row.symbol.clone().unwrap_or_default();
    let instrument = c
        .query_row(
            "SELECT isin, bse_security_code FROM instruments WHERE exchange = ? AND symbol = ?",
            params![row.exchange, symbol],
            |r| {
                Ok(LocalInstrument {
                    isin: r.get(0)?,
                    bse_code: r.get(1)?,
                })
            },
        )
        .optional()
        .map_err(|e| e.to_string())?;
    Ok(LocalIdentity {
        exchange: row.exchange.clone(),
        symbol: row.symbol.clone(),
        isin: row.isin.clone(),
        notice_symbols: stated("symbol_seen")?,
        notice_isins: stated("isin_seen")?,
        instrument,
        later_symbol_changes: event_date_identity::symbol_changes_from_ex_date(
            c,
            &event_date_identity::Subject::of(row),
            chain,
        )?,
        isins_on_record: identifiers(
            c,
            "SELECT isin FROM instruments WHERE exchange = ?1 AND symbol = ?2
             UNION SELECT isin FROM instrument_isin_history WHERE exchange = ?1 AND symbol = ?2
             UNION SELECT isin FROM instrument_identity_history
             WHERE exchange = ?1 AND ?2 IN (current_symbol, old_symbol, new_symbol)",
            &[&row.exchange, &symbol],
        )?,
    })
}

/// Read the records for one notice when its identity is already known.
pub(super) fn records(
    c: &Connection,
    folder: Option<&Path>,
    row: &CorporateActionImportRow,
    identity: &Determination,
    price: Option<&Resolution>,
    chain: Option<&event_date_identity::ChainSource>,
    lists: &FaceValueLists,
) -> AppResult<Records> {
    Ok(Records {
        identity: identity.clone(),
        price: price.cloned(),
        local: local_identity(c, row, chain)?,
        facts: rights_demerger::rights_facts(c, folder, row, lists),
    })
}

/// Read the records for one notice from the database alone. The securities
/// lists matter only while the owner has not settled the price.
pub(super) fn read_records(
    c: &Connection,
    folder: &Path,
    row: &CorporateActionImportRow,
    with_lists: bool,
) -> AppResult<Records> {
    let chain = event_date_identity::load_chain_source(c).unwrap_or(None);
    // Only BSE notices are compared with the retained BSE masters.
    let masters = if row.exchange == "BSE" {
        event_date_identity::load_master_captures(event_date_identity::remembered_captures_folder())
    } else {
        Vec::new()
    };
    let (identity, evidence) = event_date_identity::evaluate_with_evidence(
        c,
        &event_date_identity::Subject::of(row),
        chain.as_ref(),
        &masters,
    )?;
    let price = event_price_window::evaluate(c, folder, row, &identity, &evidence);
    let lists = FaceValueLists::load(with_lists.then_some(folder));
    records(
        c,
        Some(folder),
        row,
        &identity,
        Some(&price),
        chain.as_ref(),
        &lists,
    )
}

/// Judge the notice with the terms now stored on `row`.
pub(super) fn judge(
    row: &CorporateActionImportRow,
    records: &Records,
    owner: &OwnerState,
) -> AppResult<Judged> {
    let terms = owner.current().map(|saved| saved.terms.clone());
    let verification = rights_demerger::evaluate_rights(
        row,
        &records.identity,
        records.price.as_ref(),
        None,
        terms.clone(),
        records.facts.clone(),
    )
    .ok_or_else(|| "This is not a rights notice.".to_string())?;
    let approval = assess(
        &verification,
        &ApprovalInput {
            set_aside: owner.set_aside.clone(),
            matched: row.symbol.is_some() && row.review_status != "UNRESOLVED",
            stored: row
                .ratio_num
                .zip(row.ratio_den)
                .zip(row.cash_amount)
                .map(|((new, held), price)| (new, held, price)),
            parsed: row.parse_status == "PARSED",
            inactive: row.instrument_is_active == Some(false)
                && row.verified_adjustment_target.is_none(),
            ex_date: row.ex_date.clone(),
            prices: records.facts.observed.clone(),
            identity: records.identity.status,
            local: records.local.clone(),
            owner: terms,
        },
    );
    Ok(Judged {
        verification,
        approval,
    })
}

/// The gate inside every approval route. Anything unreadable is a refusal.
pub(super) fn ensure_ready(
    c: &Connection,
    folder: &Path,
    row: &CorporateActionImportRow,
) -> AppResult<RightsApproval> {
    let owner = rights_completion::owner_state(c, row.id)?;
    let records = read_records(c, folder, row, owner.current().is_none())?;
    let approval = judge(row, &records, &owner)?.approval;
    if approval.ready {
        Ok(approval)
    } else {
        Err(format!(
            "This rights notice stays on hold. {} {}",
            approval.explanation, approval.next_action
        ))
    }
}
