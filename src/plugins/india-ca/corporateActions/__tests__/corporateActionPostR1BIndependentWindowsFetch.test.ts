import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { useWindowStore } from '@/store/windowStore';
import { CORPORATE_ACTION_WINDOW_ID } from '../workspace/CorporateActionManagedWindow';

describe('Corporate Actions window lifecycle and official fetch observability', () => {
  it('restores and focuses the same managed window when the user opens it again', () => {
    const id = CORPORATE_ACTION_WINDOW_ID;
    const store = useWindowStore.getState();
    store.registerWindow({
      id,
      title: 'Corporate Actions',
      bounds: { x: 10, y: 10, width: 700, height: 500 },
      minWidth: 320,
      minHeight: 240,
    });
    try {
      store.openWindow(id);
      store.minimizeWindow(id);
      expect(useWindowStore.getState().windows[id]?.isMinimized).toBe(true);
      store.openWindow(id);
      expect(useWindowStore.getState().windows[id]?.isMinimized).toBe(false);
      expect(useWindowStore.getState().activeWindowId).toBe(id);
      store.closeWindow(id);
      expect(useWindowStore.getState().windows[id]?.isOpen).toBe(false);
    } finally {
      store.unregisterWindow(id);
    }
  });

  it('forwards repeated open requests to the managed window from the single controller', () => {
    const dialogs = readFileSync(resolve(process.cwd(), 'src/plugins/india-ca/components/CorporateActionHostDialog.tsx'), 'utf8');
    const managed = readFileSync(
      resolve(process.cwd(), 'src/plugins/india-ca/corporateActions/workspace/CorporateActionManagedWindow.tsx'),
      'utf8',
    );
    expect(dialogs).toContain('openRequestCount={openRequestCount}');
    expect(dialogs).toContain('onClose={handleClose} openRequestCount={openRequestCount}');
    expect(managed).toContain('lastOpenRequestCountRef.current === openRequestCount');
    expect(managed).toContain('openWindow(id)');
  });

  it('renders exchange selection, durable log, and last-success persistence after the full fetch await in the active controller', () => {
    const dialogs = readFileSync(resolve(process.cwd(), 'src/plugins/india-ca/components/CorporateActionHostDialog.tsx'), 'utf8');
    const fetchStart = dialogs.indexOf('const fetchOfficialActions =');
    const fetchEnd = dialogs.indexOf('const cancelOfficialFetch =', fetchStart);
    const fetchSlice = dialogs.slice(fetchStart, fetchEnd);
    const fetchAwait = fetchSlice.indexOf('await fetchOfficialCorporateActionsAndReload');
    const historyWrite = fetchSlice.indexOf('writeCorporateActionNormalLastFetch(activeDatabasePath', fetchAwait);
    const fetchCatch = fetchSlice.lastIndexOf('} catch (error)');

    expect(dialogs).toContain('<option value="BOTH">NSE + BSE</option>');
    expect(dialogs).toContain('<option value="NSE">NSE</option>');
    expect(dialogs).toContain('<option value="BSE">BSE</option>');
    expect(dialogs).toContain('Last successful fetch:');
    expect(dialogs).toContain('setOfficialFetchLog');
    expect(fetchStart).toBeGreaterThanOrEqual(0);
    expect(fetchAwait).toBeGreaterThanOrEqual(0);
    expect(historyWrite).toBeGreaterThan(fetchAwait);
    expect(fetchCatch).toBeGreaterThan(historyWrite);
  });
});
