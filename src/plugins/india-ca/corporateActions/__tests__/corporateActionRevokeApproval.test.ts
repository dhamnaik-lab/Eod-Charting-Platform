import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  canSubmitRevoke,
  REVOKE_CONFIRM_TEXT,
  REVOKE_REASON_MAX_CHARS,
  revokeFactorText,
} from '@/plugins/india-ca/corporateActions/workspace/CorporateActionRevokePanel';

// AUD-B-07: revoke an approved corporate action only after a read-only preview,
// the typed word and a reason; the bridge treats it as a price-changing command.
const read = (path: string) => readFileSync(path, 'utf8');

describe('revoke approval panel', () => {
  it('needs a preview, the typed word and a reason', () => {
    expect(REVOKE_CONFIRM_TEXT).toBe('REVOKE');
    expect(canSubmitRevoke('REVOKE', 'Wrong factor', true, false)).toBe(true);
    expect(canSubmitRevoke(' REVOKE ', ' Wrong factor ', true, false)).toBe(true);
    expect(canSubmitRevoke('revoke', 'Wrong factor', true, false)).toBe(false);
    expect(canSubmitRevoke('', 'Wrong factor', true, false)).toBe(false);
    expect(canSubmitRevoke('REVOKE', '   ', true, false)).toBe(false);
    expect(canSubmitRevoke('REVOKE', 'x'.repeat(REVOKE_REASON_MAX_CHARS + 1), true, false)).toBe(false);
    expect(canSubmitRevoke('REVOKE', 'Wrong factor', false, false)).toBe(false);
    expect(canSubmitRevoke('REVOKE', 'Wrong factor', true, true)).toBe(false);
  });

  it('sends the previewed row and links back so a changed row is refused', () => {
    const panel = read('src/plugins/india-ca/corporateActions/workspace/CorporateActionRevokePanel.tsx');
    expect(panel).toContain('api.previewCorporateActionRevocation({ corporateActionId, expectedDatabasePath: databasePath })');
    const submit = panel.slice(panel.indexOf('const submit = async'));
    expect(submit).toContain('expectedRowJson: preview.rowJson');
    expect(submit).toContain('expectedLinkedImportIds: preview.linkedImportIds');
    expect(submit).toContain('expectedDatabasePath: databasePath');
    expect(submit.indexOf('canSubmitRevoke(')).toBeLessThan(submit.indexOf('api.revokeCorporateActionApproval('));
  });
});

describe('revoke texts', () => {
  it('shows a rights factor as it was confirmed and other factors as stored', () => {
    expect(revokeFactorText({ actionType: 'RIGHTS', factor: 1.0634926 })).toBe('earlier prices × 0.940298');
    expect(revokeFactorText({ actionType: 'SPLIT', factor: 5 })).toBe('factor 5');
  });

  it('says before and after the revoke that the notice returns with Load & Validate', () => {
    const panel = read('src/plugins/india-ca/corporateActions/workspace/CorporateActionRevokePanel.tsx');
    expect(panel).toContain("'Choose Load & Validate to see it in the list again.'");
    expect(panel.match(/\$\{REVOKE_RETURN_TEXT\}/g)?.length).toBe(2);
  });
});

describe('revoke approval wiring', () => {
  it('calls the backend through the platform bridge and clears cached prices', () => {
    const bridge = read('src/platform/tauriDesktop.ts');
    expect(bridge).toContain("tauriInvoke('preview_corporate_action_revocation', { input })");
    expect(bridge).toContain("tauriInvoke('revoke_corporate_action_approval', { input })");
    const mutating = bridge.slice(bridge.indexOf('const MUTATING_EOD_COMMANDS'), bridge.indexOf('MUTATING_EOD_COMMANDS.add('));
    expect(mutating).toContain('"revoke_corporate_action_approval"');
    expect(mutating).not.toContain('"preview_corporate_action_revocation"');
  });

  it('registers both commands and runs them off the window thread', () => {
    const main = read('src-tauri-shell/src/india_plugins/legacy_ca_commands.rs');
    expect(main).toMatch(/preview_corporate_action_revocation,/);
    expect(main).toMatch(/revoke_corporate_action_approval,/);
    const rust = read('src-tauri-shell/src/database/corporate_action_imports/approval_revocation.rs');
    expect(rust).toContain('pub async fn preview_corporate_action_revocation(');
    expect(rust).toContain('pub async fn revoke_corporate_action_approval(');
    expect(rust.match(/tauri::async_runtime::spawn_blocking/g)?.length).toBe(2);
    const revoke = rust.slice(rust.indexOf('pub async fn revoke_corporate_action_approval('));
    expect(revoke.indexOf('try_acquire_corporate_action_manual_operation()')).toBeGreaterThan(-1);
    expect(revoke.indexOf('ledger.revoke_reviewed(&grant)')).toBeGreaterThan(revoke.indexOf('try_acquire_corporate_action_manual_operation()'));
    const ledger = read('src-tauri-shell/src/database/adjustment_ledger_host.rs');
    expect(ledger).toContain('run_connection_transaction(self.connection');
    expect(revoke).toContain('emit_database_changed(&app_handle, &snapshot)?');
  });

  it('shows Revoke only on approved rows of the open database', () => {
    const ui = read('src/plugins/india-ca/components/CorporateActionHostDialog.tsx');
    const section = ui.slice(ui.indexOf("{classicReport==='approved'?<>"), ui.indexOf("{classicReport === 'reconciliation'"));
    expect(section).toContain('row.approvedCorporateActionId !== null && activeDatabasePath');
    expect(section).toContain('revokeTarget.databasePath === activeDatabasePath');
    expect(section).toContain('<CorporateActionRevokePanel');
    expect(section).toContain('void openRecentApprovals();');
  });
});
