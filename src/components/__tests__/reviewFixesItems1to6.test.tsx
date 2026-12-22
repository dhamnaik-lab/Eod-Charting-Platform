import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { OverlayIndicator } from '@/engine/types';
import type { ChartTabState } from '@/store/chartStoreTypes';
import type { EodBar, ScannerResult } from '@/features/scanner/types';
import { COMPARE_OVERLAY_WINDOW_ID } from '@/components/CompareOverlayWindow';
import { LAYOUT_MANAGER_WINDOW_ID } from '@/components/LayoutManagerWindow';
import { customFormulaWindowId } from '@/components/CustomFormulaWindow';
import {
  raiseOpenWindow,
  registerWindowCloseHandler,
  requestWindowClose,
  useWindowStore,
} from '@/store/windowStore';
import { UI_STORE_WINDOW_IDS, useUiStore } from '@/store/uiStore';
import { useChartStore } from '@/store/chartStore';
import { scanVisibleChartPatterns, selectVisibleScanPatterns } from '@/features/chartPatterns/visibleScan';
import { PATTERN_SCAN_RULESET_VERSION } from '@/features/scanner/patternScanCache';
import tcsDailyBars from '@/features/autoDraw/fixtures/tcsDailyAD1.v1.json';

// Fixes for items 1-6 of the 17 December 2026 review of the EOD Chart changes #252-#267.

const source = (path: string) => readFileSync(resolve(process.cwd(), path), 'utf8');
const ID = 'review-fix-window';

function openTestWindow(id = ID) {
  const store = useWindowStore.getState();
  store.registerWindow({ id, title: 'Review Fix', bounds: { x: 10, y: 10, width: 400, height: 300 }, minWidth: 200, minHeight: 150 });
  store.openWindow(id);
}

beforeEach(() => {
  vi.stubGlobal('window', { innerWidth: 1920, innerHeight: 1080 });
});

afterEach(() => {
  for (const id of [ID, COMPARE_OVERLAY_WINDOW_ID, LAYOUT_MANAGER_WINDOW_ID, customFormulaWindowId()]) {
    useWindowStore.getState().unregisterWindow(id);
  }
  vi.unstubAllGlobals();
});

describe('Review item 1: minimizing keeps unsaved edits', () => {
  it('turns it on for every window converted in PW1-PW3', () => {
    for (const file of [
      'ToolbarChartPatternSettingsWindow', 'ChartSettingsWindow', 'IndicatorSettingsWindow', 'DrawingPropertiesWindow',
      'CompareOverlayWindow', 'CustomFormulaWindow', 'LayoutManagerWindow', 'PatternQuickViewWindow', 'SymbolSeriesSettingsWindow',
    ]) {
      expect(source(`src/components/${file}.tsx`), file).toContain('preserveChildrenWhenMinimized onClose=');
    }
  });
});

describe('Review item 2: closing from the tray', () => {
  it('closes through the window\'s own close, restoring it first so a discard question is visible', () => {
    openTestWindow();
    useWindowStore.getState().minimizeWindow(ID);
    const seen: Array<{ isOpen: boolean; isMinimized: boolean }> = [];
    const hostClose = vi.fn(() => {
      const win = useWindowStore.getState().windows[ID]!;
      seen.push({ isOpen: win.isOpen, isMinimized: win.isMinimized });
      useWindowStore.getState().closeWindow(ID);
    });
    const unregister = registerWindowCloseHandler(ID, hostClose);
    requestWindowClose(ID);
    expect(hostClose).toHaveBeenCalledTimes(1);
    expect(seen).toEqual([{ isOpen: true, isMinimized: false }]);
    expect(useWindowStore.getState().windows[ID]!.isOpen).toBe(false);
    unregister();
  });

  it('falls back to a plain close with no handler, and an old handler cannot remove a newer one', () => {
    openTestWindow();
    requestWindowClose(ID);
    expect(useWindowStore.getState().windows[ID]!.isOpen).toBe(false);

    const first = vi.fn();
    const second = vi.fn();
    const unregisterFirst = registerWindowCloseHandler(ID, first);
    const unregisterSecond = registerWindowCloseHandler(ID, second);
    unregisterFirst();
    openTestWindow();
    requestWindowClose(ID);
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);
    unregisterSecond();
  });

  it('is wired into the tray and every FloatingWindow', () => {
    const tray = source('src/components/WindowTray.tsx');
    expect(tray).toContain('requestWindowClose(w.id);');
    expect(tray).not.toContain('closeWindow(w.id)');
    expect(source('src/components/FloatingWindow.tsx')).toContain('registerWindowCloseHandler(id, () => onCloseRef.current?.())');
  });
});

describe('Review item 3: indicator settings stay with their chart tab', () => {
  const rsi = (period: number): OverlayIndicator => ({ id: 'rsi-1', kind: 'RSI', period, placement: 'pane' } as unknown as OverlayIndicator);
  const tab = (id: string): ChartTabState => ({
    id,
    indicators: [rsi(14)],
    indicatorPaneHeight: 104,
    indicatorPaneHeights: {},
    collapsedIndicatorPanes: {},
    paneScaleOverrides: {},
    displayBars: [],
  } as unknown as ChartTabState);

  it('saves and removes on the given tab, not the active one (a duplicated tab shares indicator ids)', () => {
    const original = useChartStore.getState();
    useChartStore.setState({ chartTabs: [tab('tab-1'), tab('tab-2-duplicate')], activeChartTabId: 'tab-2-duplicate' });
    try {
      useChartStore.getState().updateIndicator(rsi(21), 'tab-1');
      const [first, second] = useChartStore.getState().chartTabs;
      expect((first!.indicators[0] as unknown as { period: number }).period).toBe(21);
      expect((second!.indicators[0] as unknown as { period: number }).period).toBe(14);
      // Without a tab it still edits the active tab, as before.
      useChartStore.getState().updateIndicator(rsi(9));
      expect((useChartStore.getState().chartTabs[1]!.indicators[0] as unknown as { period: number }).period).toBe(9);
      useChartStore.getState().removeIndicator('rsi-1', 'tab-1');
      expect(useChartStore.getState().chartTabs[0]!.indicators).toEqual([]);
      expect(useChartStore.getState().chartTabs[1]!.indicators).toHaveLength(1);
    } finally {
      useChartStore.setState(original);
    }
  });

  it('keeps the window\'s tab in the chart and routes Save and Remove to it', () => {
    const canvas = source('src/components/ChartCanvas.tsx');
    expect(canvas).toContain('setPaneSettingsTarget({ tabKey: tabId ?? null, indicatorId });');
    expect(canvas).toContain('updateIndicator(updated, paneSettingsTabId);');
    expect(canvas).toContain('removeIndicator(id, paneSettingsTabId);');
    expect(canvas).toContain('onOpenIndicatorSettings={openIndicatorSettings}');
    expect(canvas).toContain('paneSettingsSourceBars={paneSettingsOnShownTab ? bars : (paneSettingsOwnerTab?.displayBars ?? [])}');
    expect(canvas).not.toContain('setPaneSettingsIndicatorId');
    expect(source('src/components/ChartPriceLegendOverlay.tsx')).toContain('onOpenSettings={onOpenIndicatorSettings ?? setEditingIndicatorId}');
    const pane = source('src/components/ChartPaneControlsOverlay.tsx');
    expect(pane).toContain('allIndicators={paneSettingsAllIndicators}');
    expect(pane).toContain('onRemove={onRemoveSettingsIndicator ?? onRemoveIndicator}');
  });
});

describe('Review item 4: opening a window that is already open', () => {
  it('restores a minimized window and brings it to the front', () => {
    openTestWindow();
    openTestWindow('review-fix-other');
    useWindowStore.getState().minimizeWindow(ID);
    expect(raiseOpenWindow(ID)).toBe(true);
    const win = useWindowStore.getState().windows[ID]!;
    expect(win.isMinimized).toBe(false);
    expect(useWindowStore.getState().activeWindowId).toBe(ID);
    expect(win.zIndex).toBeGreaterThan(useWindowStore.getState().windows['review-fix-other']!.zIndex);
    useWindowStore.getState().unregisterWindow('review-fix-other');
    useWindowStore.getState().closeWindow(ID);
    expect(raiseOpenWindow(ID)).toBe(false);
    expect(raiseOpenWindow('never-registered')).toBe(false);
  });

  it('brings Compare, Chart Layouts and Custom Formula back from the menus', () => {
    expect(UI_STORE_WINDOW_IDS).toEqual({
      compare: COMPARE_OVERLAY_WINDOW_ID,
      customFormulaNew: customFormulaWindowId(),
      layoutManager: LAYOUT_MANAGER_WINDOW_ID,
    });
    const original = useUiStore.getState();
    try {
      for (const [id, open] of [
        [COMPARE_OVERLAY_WINDOW_ID, () => useUiStore.getState().openCompareDialog()],
        [LAYOUT_MANAGER_WINDOW_ID, () => useUiStore.getState().openLayoutManagerDialog()],
        [customFormulaWindowId(), () => useUiStore.getState().openCustomFormulaDialog()],
      ] as const) {
        openTestWindow(id);
        useWindowStore.getState().minimizeWindow(id);
        open();
        expect(useWindowStore.getState().windows[id]!.isMinimized, id).toBe(false);
        expect(useWindowStore.getState().activeWindowId, id).toBe(id);
      }
    } finally {
      useUiStore.setState(original);
    }
  });

  it('is wired into the other openers', () => {
    expect(source('src/components/ChartCanvas.tsx')).toContain("raiseOpenWindow(chartSettingsWindowId(tabId ?? 'main'));");
    expect(source('src/components/ChartCanvas.tsx')).toContain("raiseOpenWindow(drawingPropertiesWindowId(tabId ?? 'main'));");
    expect(source('src/components/ScannerWindow.tsx')).toContain('raiseOpenWindow(PATTERN_QUICK_VIEW_WINDOW_ID);');
    expect(source('src/components/Sidebar.tsx')).toContain('if (seriesSettingsOpen && raiseOpenWindow(SYMBOL_SERIES_SETTINGS_WINDOW_ID)) {');
    expect(source('src/components/Toolbar.tsx')).toContain('raiseOpenWindow(CHART_PATTERN_SETTINGS_WINDOW_ID);');
  });
});

describe('Review item 5: "Show nested patterns" draws each pattern once', () => {
  const entry = (id: string, bodyStart: number, bodyEnd: number, quality: number, pivotKey?: string) => ({
    result: { scannerId: id }, bodyStart, bodyEnd, quality, ...(pivotKey ? { pivotKey } : {}),
  });

  it('drops the same pattern found at two swing sizes, but keeps a real nested one', () => {
    const chosen = selectVisibleScanPatterns([
      entry('chart_double_top', 10, 60, 80, 'chart_double_top@20,40'),
      entry('chart_double_top', 12, 60, 78, 'chart_double_top@20,40'),
      entry('chart_double_top', 10, 60, 70),
      entry('chart_head_shoulders', 10, 60, 65),
      entry('chart_double_top', 25, 35, 60, 'chart_double_top@26,33'),
    ], { allowNested: true });
    expect(chosen.map((e) => [e.result.scannerId, e.bodyStart, e.bodyEnd])).toEqual([
      ['chart_double_top', 10, 60],
      ['chart_head_shoulders', 10, 60],
      ['chart_double_top', 25, 35],
    ]);
  });

  it('never reports the same pattern twice on the TCS daily chart with nesting on', () => {
    const tcs = tcsDailyBars as EodBar[];
    const key = (result: ScannerResult) =>
      `${result.scannerId}@${result.chartPattern?.pivots?.map((pivot) => pivot.date).join(',')}`;
    let checked = 0;
    for (let start = 0; start + 60 <= tcs.length; start += 10) {
      for (const width of [60, 120]) {
        const endIndex = Math.min(tcs.length - 1, start + width - 1);
        const output = scanVisibleChartPatterns({ exchange: 'NSE', symbol: 'TCS' }, tcs, { startIndex: start, endIndex }, { allowNested: true });
        if (!output) continue;
        const keys = output.results.map(key);
        expect(new Set(keys).size, `${tcs[start]!.date} to ${tcs[endIndex]!.date}`).toBe(keys.length);
        checked += keys.length;
      }
    }
    expect(checked).toBeGreaterThan(0);
  });
});

describe('Review item 6: saved scan results are refreshed', () => {
  it('bumps the scan ruleset version for the medium Double/Triple and wedge passes', () => {
    expect(PATTERN_SCAN_RULESET_VERSION).toBe(4);
  });
});
