import { describe, expect, it, vi } from 'vitest';
import type { ChartDrawing, OHLCBar } from '@/engine/types';
import { FIRST_SHEET_ID } from '@/features/charts/chartSheetWorkspaceService';
import { createChartTabSessionController } from '@/features/charts/chartTabSessionController';
import { createBlankChartTab } from '@/features/charts/chartTabWorkspaceService';
import { repairChartGroups } from '@/features/workspace/chartGroups';
import type { ChartStoreState, ChartTabState } from '@/store/chartStoreTypes';

// The owner's word of 30 December 2026: a chart opens on the sheet "1". These are the actions of
// the store on sheets: "+", a name for the first sheet, a click on it, and Delete.

const bar = (day: number): OHLCBar => ({
  date: `2026-12-0${day}`, timestamp: Date.UTC(2026, 11, day), open: 10, high: 11, low: 9, close: 10, volume: 1,
});
const level = (id: string) => ({ id, kind: 'hline', price: 10, color: '#fff', locked: false }) as unknown as ChartDrawing;

/** A loaded chart with a symbol, on its first sheet. */
function chart(): ChartTabState {
  return {
    ...createBlankChartTab(1), id: 'c1', title: 'NSE:NIFTY',
    instrument: { symbol: 'NIFTY', exchange: 'NSE' }, requestedInstrument: { symbol: 'NIFTY', exchange: 'NSE' },
    rawBars: [bar(1), bar(2), bar(3)], displayBars: [bar(1), bar(2), bar(3)],
    viewport: { startIndex: 0, endIndex: 3 },
    loadedAdjusted: false, loadedDividendAdjusted: false, loadedRightsAdjusted: false,
    drawings: [level('on-1')],
  };
}

function harness() {
  let state = {
    chartTabs: [chart()], chartGroups: [], activeChartTabId: 'c1', workspaceLayoutMode: 'single', maximizedChartTabId: null,
    adjustedMode: false, includeDividendAdjustments: false, includeRightsAdjustments: false,
  } as unknown as ChartStoreState;
  state = { ...state, ...repairChartGroups(state) } as ChartStoreState;
  const hydrateChartTabData = vi.fn(async (_tabId: string) => undefined);
  const resetChartInteractionUi = vi.fn();
  const session = createChartTabSessionController({
    getState: () => state,
    setState: (update) => {
      state = { ...state, ...(typeof update === 'function' ? update(state) : update) };
    },
    resetChartInteractionUi,
    hydrateChartTabData,
  });
  const shown = () => state.chartTabs[0]!;
  const change = (over: Partial<ChartTabState>) => {
    state = { ...state, chartTabs: [{ ...shown(), ...over }] };
  };
  return { session, getState: () => state, shown, change, hydrateChartTabData, resetChartInteractionUi };
}

const settle = async () => {
  for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
};
const names = (tab: ChartTabState) => tab.sheets.map((sheet) => sheet.name);
const drawn = (tab: ChartTabState) => tab.drawings.map((drawing) => drawing.id);

describe('a chart opens on the sheet "1": the actions of the store', () => {
  it('makes the sheet "2" with the first "+", and keeps the chart as the sheet "1"', () => {
    const h = harness();

    h.session.saveCurrentAsSheet('c1', '2');

    expect(names(h.shown())).toEqual(['1', '2']);
    expect(h.shown().activeSheetId).toBe(h.shown().sheets[1]!.id);
    expect(drawn(h.shown())).toEqual([]);

    h.session.loadSheet('c1', h.shown().sheets[0]!.id);
    expect(drawn(h.shown())).toEqual(['on-1']);
  });

  it('does nothing on a click on the first sheet while nothing is stored for it', async () => {
    const h = harness();
    const before = h.getState();

    h.session.loadSheet('c1', FIRST_SHEET_ID);
    await settle();

    expect(h.getState()).toBe(before);
    expect(h.hydrateChartTabData).not.toHaveBeenCalled();
  });

  it('stores the first sheet when it gets a name, and leaves the chart as it is', () => {
    const h = harness();

    h.session.renameSheet('c1', FIRST_SHEET_ID, 'Swing');

    expect(names(h.shown())).toEqual(['Swing']);
    expect(h.shown().activeSheetId).toBe(h.shown().sheets[0]!.id);
    expect(drawn(h.shown())).toEqual(['on-1']);
  });
});

describe('Delete of a sheet in the store', () => {
  it('shows the sheet next to the deleted one, and what the deleted sheet held is gone', async () => {
    const h = harness();
    h.session.saveCurrentAsSheet('c1', '2');
    h.change({ drawings: [level('on-2')] });
    h.resetChartInteractionUi.mockClear();

    h.session.deleteSheet('c1', h.shown().sheets[1]!.id);
    await settle();

    expect(names(h.shown())).toEqual(['1']);
    expect(h.shown().activeSheetId).toBe(h.shown().sheets[0]!.id);
    expect(drawn(h.shown())).toEqual(['on-1']);
    expect(JSON.stringify(h.shown().sheets)).not.toContain('on-2');
    expect(h.resetChartInteractionUi).toHaveBeenCalledOnce();
    // The same time frame and chart type: the bars on the chart are the right ones.
    expect(h.hydrateChartTabData).not.toHaveBeenCalled();
  });

  it('reads the bars again when the sheet shown next has another time frame', async () => {
    const h = harness();
    h.session.saveCurrentAsSheet('c1', '2');
    h.change({ timeframe: 'W' });

    h.session.deleteSheet('c1', h.shown().sheets[1]!.id);
    await settle();

    expect(h.shown().timeframe).toBe('D');
    expect(h.hydrateChartTabData.mock.calls.map(([tabId]) => tabId)).toEqual(['c1']);
  });

  it('does nothing for the last sheet', async () => {
    const h = harness();
    h.session.renameSheet('c1', FIRST_SHEET_ID, 'Swing');
    const before = h.getState();

    h.session.deleteSheet('c1', h.shown().sheets[0]!.id);
    h.session.deleteSheet('c1', FIRST_SHEET_ID);
    await settle();

    expect(h.getState()).toBe(before);
    expect(h.resetChartInteractionUi).not.toHaveBeenCalled();
    expect(h.hydrateChartTabData).not.toHaveBeenCalled();
  });
});
