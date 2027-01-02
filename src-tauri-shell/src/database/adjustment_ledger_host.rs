//! Core authority for explicitly reviewed ledger writes.

use std::path::Path;

use eod_plugin_sdk::v1::{
    AdjustmentLedgerHostV1, CanonicalAdjustment, ExplicitApprovalGrant, IdentityEdge, PluginError,
    PluginResult,
};
use rusqlite::Connection;

use super::database_use::CanonicalAccess;
use super::instrument_mutations::apply_corporate_action_internal;
use super::price_store_operation_lock::PriceStoreOperationPermit;
use super::{run_connection_transaction, AppResult, CorporateActionInputPayload};

/// A revocation that the user has confirmed on its preview. The owner of the review
/// does the work, inside the transaction and under the lease of this host.
pub(super) trait ReviewedRevocation {
    fn corporate_action_id(&self) -> i64;
    fn reason(&self) -> &str;
    /// Returns the id of the saved `corporate_action_revocations` row.
    fn revoke(&self, connection: &Connection) -> AppResult<i64>;
}

pub(super) struct AdjustmentLedgerHost<'a> {
    folder: &'a Path,
    connection: &'a Connection,
    _permit: &'a PriceStoreOperationPermit,
    scope: &'a str,
    action: &'static str,
    revocation: Option<&'a dyn ReviewedRevocation>,
}

impl<'a> AdjustmentLedgerHost<'a> {
    pub(super) fn new(
        folder: &'a Path,
        connection: &'a Connection,
        permit: &'a PriceStoreOperationPermit,
        scope: &'a str,
        action: &'static str,
    ) -> Self {
        Self {
            folder,
            connection,
            _permit: permit,
            scope,
            action,
            revocation: None,
        }
    }

    pub(super) fn with_revocation(mut self, revocation: &'a dyn ReviewedRevocation) -> Self {
        self.revocation = Some(revocation);
        self
    }

    pub(super) fn execute<T>(
        &self,
        grant: &ExplicitApprovalGrant,
        run: impl FnOnce() -> AppResult<T>,
    ) -> AppResult<T> {
        let mut run = Some(run);
        let mut result = None;
        self.run_reviewed_write(grant, &mut || {
            let write = run
                .take()
                .ok_or_else(|| PluginError::internal("Reviewed write already ran."))?;
            result = Some(write().map_err(PluginError::internal)?);
            Ok(())
        })
        .map_err(|error| error.message)?;
        result.ok_or_else(|| "Reviewed write returned no result.".into())
    }

    /// Returns the id of the saved revocation.
    pub(super) fn revoke_reviewed(&self, grant: &ExplicitApprovalGrant) -> AppResult<i64> {
        let revocation = self
            .revocation
            .ok_or("The reviewed revocation preview is required.")?;
        self.execute(grant, || {
            run_connection_transaction(self.connection, |connection| revocation.revoke(connection))
        })
    }
}

impl AdjustmentLedgerHostV1 for AdjustmentLedgerHost<'_> {
    fn run_reviewed_write(
        &self,
        grant: &ExplicitApprovalGrant,
        write: &mut dyn FnMut() -> PluginResult<()>,
    ) -> PluginResult<()> {
        if !crate::plugin_host::global_registry().issued_approval_grant(grant)
            || grant.scope_id() != self.scope
            || grant.action_summary() != self.action
        {
            return Err(PluginError::approval_required(
                "The write requires a Core grant for this reviewed scope.",
            ));
        }
        let _writer = CanonicalAccess::lock_writer_for_database(self.folder)
            .map_err(PluginError::internal)?;
        write()
    }

    fn commit_approved_adjustments(
        &self,
        grant: &ExplicitApprovalGrant,
        records: Vec<CanonicalAdjustment>,
    ) -> PluginResult<Vec<i64>> {
        if self.action != "approve corporate actions" {
            return Err(PluginError::approval_required(
                "The grant must authorize adjustment approval.",
            ));
        }
        let (ids, targets) = self
            .execute(grant, || {
                run_connection_transaction(self.connection, |connection| {
                    let mut ids = Vec::with_capacity(records.len());
                    let mut targets = Vec::with_capacity(records.len());
                    for record in records {
                        if record.action_type == "DIVIDEND" {
                            return Err("DIVIDEND_REQUIRES_WRITE_STAGE".into());
                        }
                        if !matches!(record.action_type.as_str(), "SPLIT" | "BONUS" | "RIGHTS") {
                            return Err("The approved adjustment type is unsupported.".into());
                        }
                        let mut input = canonical_input(
                            record.exchange,
                            record.effective_date,
                            record.action_type,
                            record.source,
                        );
                        input.symbol = Some(record.symbol);
                        input.adjust_volume = Some(record.adjust_volume);
                        input.ratio_num = record.ratio_num;
                        input.ratio_den = record.ratio_den;
                        input.old_face_value = record.old_face_value;
                        input.new_face_value = record.new_face_value;
                        input.cash_amount = record.cash_amount;
                        input.note = record.note;
                        input.source_ref = record.source_ref;
                        let saved =
                            apply_corporate_action_internal(connection, &input, Some(self.folder))?;
                        if saved.factor != Some(record.factor) {
                            return Err(
                                "The approved factor differs from the current Core calculation."
                                    .into(),
                            );
                        }
                        ids.push(saved.stored_record_id);
                        targets.push((saved.exchange, saved.current_symbol));
                    }
                    Ok((ids, targets))
                })
            })
            .map_err(PluginError::internal)?;
        super::adjusted_eod::try_refresh_adjusted_eod_for_symbols(
            self.folder,
            self.connection,
            &targets,
        );
        Ok(ids)
    }

    fn revoke_adjustment(
        &self,
        grant: &ExplicitApprovalGrant,
        id: i64,
        reason: &str,
    ) -> PluginResult<()> {
        self.revocation
            .filter(|revocation| {
                revocation.corporate_action_id() == id && revocation.reason() == reason
            })
            .ok_or_else(|| {
                PluginError::approval_required("Revocation does not match the confirmed preview.")
            })?;
        let revocation_id = self.revoke_reviewed(grant).map_err(PluginError::internal)?;
        if let Ok(target) = self.connection.query_row(
            "SELECT exchange, symbol FROM corporate_action_revocations WHERE id = ?",
            [revocation_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        ) {
            super::adjusted_eod::try_refresh_adjusted_eod_for_symbols(
                self.folder,
                self.connection,
                &[target],
            );
        }
        Ok(())
    }

    fn upsert_identity_edges(
        &self,
        grant: &ExplicitApprovalGrant,
        edges: Vec<IdentityEdge>,
    ) -> PluginResult<()> {
        if self.action != "apply reviewed identity" {
            return Err(PluginError::approval_required(
                "The grant must authorize reviewed identity apply.",
            ));
        }
        let targets = self
            .execute(grant, || {
                run_connection_transaction(self.connection, |connection| {
                    let mut targets = Vec::new();
                    for edge in edges {
                        if !matches!(
                            edge.change_type.as_str(),
                            "SYMBOL_CHANGE" | "NAME_CHANGE" | "BOTH"
                        ) {
                            return Err("The reviewed identity edge type is unsupported.".into());
                        }
                        let mut input = canonical_input(
                            edge.exchange,
                            edge.effective_date,
                            edge.change_type,
                            edge.source,
                        );
                        input.old_symbol = edge.old_symbol;
                        input.new_symbol = edge.new_symbol;
                        input.old_name = edge.old_name;
                        input.new_name = edge.new_name;
                        input.note = edge.note;
                        let saved =
                            apply_corporate_action_internal(connection, &input, Some(self.folder))?;
                        targets.push((saved.exchange, saved.current_symbol));
                    }
                    Ok(targets)
                })
            })
            .map_err(PluginError::internal)?;
        super::adjusted_eod::try_refresh_adjusted_eod_for_symbols(
            self.folder,
            self.connection,
            &targets,
        );
        Ok(())
    }
}

fn canonical_input(
    exchange: String,
    effective_date: String,
    action_type: String,
    source: String,
) -> CorporateActionInputPayload {
    CorporateActionInputPayload {
        action_type,
        exchange,
        effective_date,
        source: Some(source),
        symbol: None,
        isin: None,
        record_date: None,
        ratio_num: None,
        ratio_den: None,
        old_face_value: None,
        new_face_value: None,
        cash_amount: None,
        adjust_volume: None,
        old_symbol: None,
        old_name: None,
        new_symbol: None,
        new_name: None,
        current_symbol: None,
        current_name: None,
        note: None,
        source_ref: None,
    }
}
