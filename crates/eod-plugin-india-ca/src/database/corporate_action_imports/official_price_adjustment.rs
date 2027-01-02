//! Writes the price adjustment of an approved official import.
//!
//! The Core records the adjustment. This plugin first proves which price history and
//! which previous close the official event belongs to, and hands that proof over.

use std::path::Path;

use rusqlite::Connection;

use super::super::instrument_mutations::{
    apply_corporate_action_internal, record_price_adjustment_action_with_basis,
};
use super::super::CorporateActionResult;
use super::{
    event_price_route, split_bonus_symbol_chain, AppResult, CorporateActionImportRow,
    CorporateActionInputPayload,
};

// Called only from the ordinary guarded official-import writer, never from IPC
// or manual numeric overrides. Independently rebuild the route inside its txn.
pub(crate) fn apply_official_import_price_adjustment(
    connection: &Connection,
    input: &CorporateActionInputPayload,
    folder: &Path,
    import: &CorporateActionImportRow,
) -> AppResult<CorporateActionResult> {
    let target = split_bonus_symbol_chain::verified(connection, folder, import)?;
    let expected_symbol = target
        .as_ref()
        .map(|proof| proof.target.as_str())
        .or(import.symbol.as_deref());
    if input.symbol.as_deref() != expected_symbol
        || input.exchange != import.exchange
        || Some(&input.effective_date) != import.ex_date.as_ref()
        || input.action_type != import.action_type
        || input.cash_amount != import.cash_amount
    {
        return Err("Official adjustment context changed.".into());
    }
    if let Some(proof) = target {
        if input.isin != import.isin
            || input.record_date != import.record_date
            || (
                input.ratio_num,
                input.ratio_den,
                input.old_face_value,
                input.new_face_value,
            ) != (
                import.ratio_num,
                import.ratio_den,
                import.old_face_value,
                import.new_face_value,
            )
        {
            return Err("Verified rename adjustment terms changed.".into());
        }
        let mut bound = input.clone();
        bound.note = Some(format!(
            "{}\n[splitBonusSymbolChainR1={}]",
            input.note.as_deref().unwrap_or_default(),
            proof.fingerprint()?
        ));
        return record_price_adjustment_action_with_basis(
            connection,
            &bound,
            &bound.action_type,
            Some(folder),
            Some(proof.previous()),
        );
    }
    if !matches!(
        input.action_type.as_str(),
        "DIVIDEND" | "SPLIT" | "BONUS" | "RIGHTS" | "DEMERGER"
    ) {
        return apply_corporate_action_internal(connection, input, Some(folder));
    }
    let route = event_price_route::resolve(connection, folder, import)?;
    let previous = route.as_ref().map(|route| route.previous());
    let mut bound = input.clone();
    if let Some(route) = &route {
        bound.note = Some(format!(
            "{}\n[eventPriceRouteR1={}]",
            input.note.as_deref().unwrap_or_default(),
            route.fingerprint()
        ));
    }
    record_price_adjustment_action_with_basis(
        connection,
        &bound,
        &bound.action_type,
        Some(folder),
        previous,
    )
}
