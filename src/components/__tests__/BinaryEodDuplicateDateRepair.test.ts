import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// Bound B: the legacy duplicate-date repair is Preview first, then a typed
// confirmation, and Apply sends the preview's counts so a changed store is refused.
describe('Binary EOD duplicate-date repair controls', () => {
  const dialog = readFileSync('src/components/BinaryEodParityDialog.tsx', 'utf8');
  const bridge = readFileSync('src/platform/tauriDesktop.ts', 'utf8');

  it('previews before any apply and needs the typed word', () => {
    expect(dialog).toContain("export const DUPLICATE_REPAIR_CONFIRM_TEXT = 'REPAIR';");
    expect(dialog).toContain('api.previewLegacyDuplicateDateRepair()');
    const apply = dialog.slice(dialog.indexOf('const applyDuplicateRepair'));
    expect(apply.indexOf('repairConfirm.trim() !== DUPLICATE_REPAIR_CONFIRM_TEXT')).toBeGreaterThan(-1);
    expect(apply.indexOf('repairConfirm.trim() !== DUPLICATE_REPAIR_CONFIRM_TEXT')).toBeLessThan(
      apply.indexOf('api.applyLegacyDuplicateDateRepair('),
    );
  });

  it('sends the preview counts with Apply', () => {
    expect(dialog).toContain('expectedFiles: repairReport.files.length');
    expect(dialog).toContain('expectedRemovedRows: repairReport.totalRemovedRows');
  });

  it('calls the backend commands through the platform bridge', () => {
    expect(bridge).toContain("tauriInvoke('preview_legacy_duplicate_date_repair')");
    expect(bridge).toContain("tauriInvoke('apply_legacy_duplicate_date_repair', { input })");
  });
});
