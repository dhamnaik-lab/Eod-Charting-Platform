import { describe, expect, it } from 'vitest';
import {
  buildCloseChartTabState,
  buildCloseChartTabsToRightState,
  buildCloseOtherChartTabsState,
  buildResetChartTabState,
  createBlankChartTab,
  duplicateChartTabWorkspaceState,
  findTabWithDailyBars,
} from '@/features/charts/chartTabWorkspaceService';

describe('duplicateChartTabWorkspaceState', () => {
  it('inserts an independent loaded copy immediately to the right of the source tab', () => {
    const source = {
      ...createBlankChartTab(1),
      title: 'NSE:AXISBANK',
      rawBars: [{ date: '2026-07-13', timestamp: 1, open: 100, high: 110, low: 90, close: 105, prevClose: 99, volume: 1000 }],
      displayBars: [{ date: '2026-07-13', timestamp: 1, open: 100, high: 110, low: 90, close: 105, prevClose: 99, volume: 1000 }],
      viewport: { startIndex: 3, endIndex: 42 },
      paneScaleOverrides: { price: { min: 80, max: 120 } },
    };
    const trailingTab = createBlankChartTab(2);

    const nextState = duplicateChartTabWorkspaceState([source, trailingTab], source.id);

    expect(nextState).not.toBeNull();
    const duplicate = nextState!.chartTabs[1];
    expect(nextState!.activeChartTabId).toBe(duplicate.id);
    expect(nextState!.chartTabs[2]).toBe(trailingTab);
    expect(duplicate).toMatchObject({
      title: 'NSE:AXISBANK',
      rawBars: source.rawBars,
      displayBars: source.displayBars,
      viewport: source.viewport,
      paneScaleOverrides: source.paneScaleOverrides,
    });
    expect(duplicate.id).not.toBe(source.id);
    expect(duplicate.rawBars).not.toBe(source.rawBars);
    expect(duplicate.paneScaleOverrides).not.toBe(source.paneScaleOverrides);
  });
});

describe('buildCloseChartTabState', () => {
  it('keeps the sole remaining tab unchanged instead of replacing it with a blank tab', () => {
    const onlyTab = {
      ...createBlankChartTab(1),
      title: 'NSE:INFY',
      instrument: { symbol: 'INFY', exchange: 'NSE' },
      rawBars: [{ date: '2026-12-18', timestamp: 1, open: 100, high: 110, low: 95, close: 105, prevClose: 99, volume: 1000 }],
    };
    const state = {
      chartTabs: [onlyTab],
      activeChartTabId: onlyTab.id,
    };

    const nextState = buildCloseChartTabState(state, onlyTab.id);

    expect(nextState).toBe(state);
    expect(nextState.chartTabs).toHaveLength(1);
    expect(nextState.chartTabs[0]).toBe(onlyTab);
    expect(nextState.activeChartTabId).toBe(onlyTab.id);
  });

  it('removes the requested tab and activates the adjacent tab when multiple tabs exist', () => {
    const first = createBlankChartTab(1);
    const second = createBlankChartTab(2);
    const state = {
      chartTabs: [first, second],
      activeChartTabId: second.id,
    };

    const nextState = buildCloseChartTabState(state, second.id);

    expect(nextState.chartTabs).toEqual([first]);
    expect(nextState.activeChartTabId).toBe(first.id);
  });
});

describe('buildCloseOtherChartTabsState', () => {
  it('closes all other tabs and activates the target tab', () => {
    const first = createBlankChartTab(1);
    const second = createBlankChartTab(2);
    const third = createBlankChartTab(3);
    const state = {
      chartTabs: [first, second, third],
      activeChartTabId: first.id,
    };

    const nextState = buildCloseOtherChartTabsState(state, second.id);

    expect(nextState.chartTabs).toEqual([second]);
    expect(nextState.activeChartTabId).toBe(second.id);
  });

  it('returns the same state when only one tab exists or target is missing', () => {
    const only = createBlankChartTab(1);
    const singleState = { chartTabs: [only], activeChartTabId: only.id };
    expect(buildCloseOtherChartTabsState(singleState, only.id)).toBe(singleState);

    const twoState = { chartTabs: [only, createBlankChartTab(2)], activeChartTabId: only.id };
    expect(buildCloseOtherChartTabsState(twoState, 'missing')).toBe(twoState);
  });
});

describe('buildCloseChartTabsToRightState', () => {
  it('closes tabs to the right and keeps active tab when still present', () => {
    const first = createBlankChartTab(1);
    const second = createBlankChartTab(2);
    const third = createBlankChartTab(3);
    const state = {
      chartTabs: [first, second, third],
      activeChartTabId: first.id,
    };

    const nextState = buildCloseChartTabsToRightState(state, second.id);

    expect(nextState.chartTabs).toEqual([first, second]);
    expect(nextState.activeChartTabId).toBe(first.id);
  });

  it('moves focus to the target tab when the active tab was closed', () => {
    const first = createBlankChartTab(1);
    const second = createBlankChartTab(2);
    const third = createBlankChartTab(3);
    const state = {
      chartTabs: [first, second, third],
      activeChartTabId: third.id,
    };

    const nextState = buildCloseChartTabsToRightState(state, second.id);

    expect(nextState.chartTabs).toEqual([first, second]);
    expect(nextState.activeChartTabId).toBe(second.id);
  });

  it('returns the same state for the rightmost tab or a missing target', () => {
    const first = createBlankChartTab(1);
    const second = createBlankChartTab(2);
    const state = { chartTabs: [first, second], activeChartTabId: first.id };

    expect(buildCloseChartTabsToRightState(state, second.id)).toBe(state);
    expect(buildCloseChartTabsToRightState(state, 'missing')).toBe(state);
  });
});

describe('buildResetChartTabState', () => {
  it('replaces the target tab with a blank tab while preserving layoutMode and updating active id', () => {
    const first = {
      ...createBlankChartTab(1),
      title: 'NSE:INFY',
      instrument: { symbol: 'INFY', exchange: 'NSE' },
      layoutMode: 'tile' as const,
      rawBars: [{ date: '2026-12-18', timestamp: 1, open: 100, high: 110, low: 95, close: 105, prevClose: 99, volume: 1000 }],
    };
    const second = createBlankChartTab(2);
    const state = { chartTabs: [first, second], activeChartTabId: first.id };

    const nextState = buildResetChartTabState(state, first.id);

    expect(nextState.chartTabs).toHaveLength(2);
    expect(nextState.chartTabs[0].id).not.toBe(first.id);
    expect(nextState.chartTabs[0].title).toBe('Chart 1');
    expect(nextState.chartTabs[0].instrument).toBeNull();
    expect(nextState.chartTabs[0].rawBars).toEqual([]);
    expect(nextState.chartTabs[0].layoutMode).toBe('tile');
    expect(nextState.chartTabs[1]).toBe(second);
    expect(nextState.activeChartTabId).toBe(nextState.chartTabs[0].id);
  });

  it('keeps activeChartTabId when resetting an inactive tab', () => {
    const first = createBlankChartTab(1);
    const second = { ...createBlankChartTab(2), title: 'NSE:SBIN', instrument: { symbol: 'SBIN', exchange: 'NSE' } };
    const state = { chartTabs: [first, second], activeChartTabId: first.id };

    const nextState = buildResetChartTabState(state, second.id);

    expect(nextState.chartTabs[0]).toBe(first);
    expect(nextState.chartTabs[1].title).toBe('Chart 2');
    expect(nextState.chartTabs[1].instrument).toBeNull();
    expect(nextState.activeChartTabId).toBe(first.id);
  });
});

describe('findTabWithDailyBars', () => {
  const raw = { adjusted: false, includeDividendAdjustments: false, includeRightsAdjustments: false };
  const adjusted = { ...raw, adjusted: true };
  const bar = { date: '2026-07-13', timestamp: 1, open: 100, high: 110, low: 90, close: 105, prevClose: 99, volume: 1000 };
  const loadedTab = (loadedAdjusted: boolean | null) => ({
    ...createBlankChartTab(1),
    instrument: { symbol: 'TCS', exchange: 'NSE' },
    rawBars: [bar],
    loadedAdjusted,
    loadedDividendAdjusted: loadedAdjusted === null ? null : false,
    loadedRightsAdjusted: loadedAdjusted === null ? null : false,
  });

  it('skips a tab still holding the other price mode', () => {
    const rawTab = loadedTab(false);
    const adjustedTab = loadedTab(true);
    expect(findTabWithDailyBars([rawTab], 'nse', 'tcs', raw)).toBe(rawTab);
    expect(findTabWithDailyBars([rawTab], 'NSE', 'TCS', adjusted)).toBeNull();
    expect(findTabWithDailyBars([rawTab, adjustedTab], 'NSE', 'TCS', adjusted)).toBe(adjustedTab);
    expect(findTabWithDailyBars([adjustedTab], 'NSE', 'TCS', { ...adjusted, includeRightsAdjustments: true })).toBeNull();
  });

  it('accepts a tab with no recorded mode and ignores empty tabs and other symbols', () => {
    const unmarked = loadedTab(null);
    expect(findTabWithDailyBars([unmarked], 'NSE', 'TCS', adjusted)).toBe(unmarked);
    expect(findTabWithDailyBars([{ ...unmarked, rawBars: [] }], 'NSE', 'TCS', adjusted)).toBeNull();
    expect(findTabWithDailyBars([unmarked], 'BSE', 'TCS', adjusted)).toBeNull();
  });
});
