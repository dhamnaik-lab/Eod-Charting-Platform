import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

describe('Adjusted EOD store platform bridge and dialog controls', () => {
  const desktopTypes = readFileSync('src/types/desktop.ts', 'utf8');
  const platformTypes = readFileSync('src/platform/types.ts', 'utf8');
  const bridge = readFileSync('src/platform/tauriDesktop.ts', 'utf8');
  const dialog = readFileSync('src/components/BinaryEodParityDialog.tsx', 'utf8');

  it('wires status, incremental sync, and full rebuild through DesktopApi and tauriDesktop', () => {
    for (const method of ['getAdjustedEodStatus', 'syncAdjustedEodStore', 'rebuildAdjustedEodStore']) {
      expect(desktopTypes).toContain(`${method}():`);
      expect(platformTypes).toContain(`'${method}'`);
    }
    expect(bridge).toContain("tauriInvoke('get_adjusted_eod_status')");
    expect(bridge).toContain("tauriInvoke('sync_adjusted_eod_store')");
    expect(bridge).toContain("tauriInvoke('rebuild_adjusted_eod_store')");
  });

  it('exposes status, incremental sync, and full rebuild controls in BinaryEodParityDialog', () => {
    expect(dialog).toContain('Adjusted EOD Store (eod_adjusted/)');
    expect(dialog).toContain('Split + Bonus + Demerger + Rights');
    expect(dialog).toContain('api.getAdjustedEodStatus()');
    expect(dialog).toContain('api.syncAdjustedEodStore()');
    expect(dialog).toContain('api.rebuildAdjustedEodStore()');
    expect(dialog).toContain('Sync Stale / Missing');
    expect(dialog).toContain('Full Rebuild');
  });

  it('shows the background refresh and blocks a second sync while it runs', () => {
    expect(bridge).toContain("'adjusted-eod:refresh'");
    expect(platformTypes).toContain("'onAdjustedEodRefresh'");
    expect(dialog).toContain('api?.onAdjustedEodRefresh?.(');
    expect(dialog.split('disabled={busy || adjustedRefreshRunning || !hasDatabase}')).toHaveLength(3);
  });
});
