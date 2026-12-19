import { describe, expect, it } from 'vitest';
import {
  calendarTimeframeFor,
  chartTimeframeParts,
  isIntradayChartTimeframe,
  isTradeBuiltChartTimeframe,
} from '@/engine/chartTimeframeKind';
import { formatCrosshairLogicalDate } from '@/engine/ScaleManager';
import type { ChartTimeframe } from '@/engine/types';
import {
  PRICE_STEP_WHERE,
  chartSourceBars,
  createChartIntradayController,
  emptyIntradayMessage,
  intradayChartKey,
  intradayReadErrorText,
  needsIntradayLoad,
  readIntradayChartPage,
  toIntradayChartBar,
} from '@/features/charts/chartIntradayBarsService';
import {
  PRICE_STEP_HINT,
  addCustomChartTimeframe,
  buildChartTimeframeGroups,
  buildCustomChartTimeframe,
  chartRangeSizeText,
  chartTimeframeAvailability,
  chartTimeframeButtonLabel,
  chartTimeframeGroupId,
  chartTimeframeName,
  chartTimeframeTooltip,
  defaultChartTimeframePreferences,
  isBuiltInChartTimeframe,
  normalizeChartTimeframe,
  normalizeChartTimeframePreferences,
  readPriceStepText,
  sortChartTimeframes,
  toggleCollapsedChartTimeframeGroup,
  toggleFavoriteChartTimeframe,
} from '@/features/charts/chartTimeFrameMenu';
import { applyTimeframeToTab } from '@/features/charts/chartTabStateMutationService';
import { createBlankChartTab } from '@/features/charts/chartTabWorkspaceService';
import {
  alertRefusalOnTimeframe,
  INTRADAY_ALERT_REFUSAL,
  timeframeFileNamePart,
  timeframeToShowDailyResult,
} from '@/features/charts/intradayChartToolRules';
import { parsePersistedWorkspace } from '@/features/workspace/workspacePersistence';
import type { IntradayHistoryBar, IntradayHistoryInput, IntradayHistoryResult } from '@/platform';
import type { ChartStoreState, ChartTabState } from '@/store/chartStoreTypes';

// IEOD-01 I8: range bars on the screen side. The bars themselves are built in
// Rust (`intraday_range.rs`); these tests cover the time frame, the menu, the
// price step and the chart's read.

const BTC = { symbol: 'BTCUSD', exchange: 'CRYPTO' };

function tabOn(timeframe: ChartTabState['timeframe']): ChartTabState {
  return { ...createBlankChartTab(1), id: 'tab-1', instrument: BTC, timeframe };
}

/** A range bar as the backend sends it: it ends at the time of its last trade. */
function rangeBar(startMs: number, lastTradeMs: number, low: number, high: number): IntradayHistoryBar {
  return {
    startUs: startMs * 1_000, endUs: lastTradeMs * 1_000, open: low, high, low, close: high,
    volume: 7, openInterest: 0, tradeCount: 3, flags: 1,
  } as IntradayHistoryBar;
}

function historyResult(bars: IntradayHistoryBar[], nextBefore: string | null): IntradayHistoryResult {
  return {
    version: 1,
    bars,
    finestTimeFrame: '1t',
    historyPage: { version: 1, nextBefore, stoppedBy: nextBefore === null ? 'end' : 'bars' },
  } as unknown as IntradayHistoryResult;
}

describe('IEOD-01 I8 a range time frame', () => {
  it('is a chart time frame in one saved form, within the limits of the model', () => {
    expect(normalizeChartTimeframe('10r')).toBe('10r');
    expect(normalizeChartTimeframe('1r')).toBe('1r');
    expect(normalizeChartTimeframe('10000r')).toBe('10000r');
    for (const value of ['r', '0r', '10001r', '1.5r', '10R', '10 r']) {
      expect(normalizeChartTimeframe(value)).toBeNull();
    }
  });

  it('is an intraday time frame built straight from trades', () => {
    expect(chartTimeframeParts('10r')).toEqual({ count: 10, unit: 'r' });
    expect(chartTimeframeParts('r')).toBeNull();
    expect(isIntradayChartTimeframe('10r')).toBe(true);
    for (const timeframe of ['10r', '100t', '30s']) expect(isTradeBuiltChartTimeframe(timeframe)).toBe(true);
    for (const timeframe of ['5m', '2h', 'D', '3D', 'W', 'bogus']) {
      expect(isTradeBuiltChartTimeframe(timeframe)).toBe(false);
    }
    // Date labels and the per-time-frame switch of a drawing read it as daily, like every intraday frame.
    expect(calendarTimeframeFor('10r')).toBe('D');
  });

  it('has its words for the button, the menu and the tooltip', () => {
    expect(chartTimeframeButtonLabel('10r')).toBe('10r');
    expect(chartTimeframeName('1r')).toBe('1 range');
    expect(chartTimeframeName('10r')).toBe('10 ranges');
    expect(chartTimeframeTooltip('1000r')).toBe('1000 ranges');
    expect(timeframeFileNamePart('10r')).toBe('10r');
  });

  it('loads from a saved workspace', () => {
    const workspace = JSON.stringify({
      version: 1,
      activeChartTabId: 'tab-1',
      chartTabs: [{
        id: 'tab-1', title: 'BTCUSD', instrument: null, timeframe: '100r', chartType: 'candles', renkoBrickSize: 10,
        viewport: { startIndex: 0, endIndex: 120 }, indicators: [], drawings: [], indicatorPaneHeight: 160,
        sheets: [], activeSheetId: null, layoutMode: 'single',
      }],
    });
    expect(parsePersistedWorkspace(workspace)?.chartTabs[0].timeframe).toBe('100r');
  });

  it('follows the phase I7 rules of every intraday chart', () => {
    // The scanner's Show on chart opens the daily chart, and alerts are checked on daily data.
    expect(timeframeToShowDailyResult('10r')).toBe('D');
    expect(alertRefusalOnTimeframe('10r', { kind: 'indicator' })).toBe(INTRADAY_ALERT_REFUSAL);
    expect(alertRefusalOnTimeframe('10r', { kind: 'drawing', drawing: { kind: 'trendline' } })).toBe(INTRADAY_ALERT_REFUSAL);
    expect(alertRefusalOnTimeframe('10r', { kind: 'drawing', drawing: { kind: 'hline' } })).toBeNull();
  });
});

describe('IEOD-01 I8 the Ranges group of the menu', () => {
  it('is the last group, with the entries of the design', () => {
    const groups = buildChartTimeframeGroups([]);
    expect(groups.map((group) => group.id)).toEqual(['ticks', 'seconds', 'minutes', 'hours', 'days', 'ranges']);
    expect(groups[5]).toEqual({ id: 'ranges', title: 'Ranges', entries: ['1r', '10r', '100r', '1000r'] });
    expect(chartTimeframeGroupId('25r')).toBe('ranges');
    expect(isBuiltInChartTimeframe('100r')).toBe(true);
    expect(isBuiltInChartTimeframe('25r')).toBe(false);
  });

  it('takes a custom range in order of size, and its star', () => {
    expect(buildCustomChartTimeframe('25', 'range')).toEqual({ ok: true, timeframe: '25r' });
    expect(buildCustomChartTimeframe('10000', 'range')).toEqual({ ok: true, timeframe: '10000r' });
    expect(buildCustomChartTimeframe('10001', 'range')).toEqual({
      ok: false,
      error: 'Type a whole number from 1 to 10,000 ranges.',
    });
    let preferences = addCustomChartTimeframe(defaultChartTimeframePreferences(), '25r');
    preferences = toggleFavoriteChartTimeframe(preferences, '25r');
    preferences = toggleFavoriteChartTimeframe(preferences, '1r');
    expect(buildChartTimeframeGroups(preferences.custom)[5].entries).toEqual(['1r', '10r', '25r', '100r', '1000r']);
    // On the toolbar, ranges stand after the day frames, in order of size.
    expect(preferences.favorites).toEqual(['D', 'W', 'M', 'Q', 'Y', '1r', '25r']);
    expect(sortChartTimeframes(['100r', 'D', '5m', '10r', '100t'])).toEqual(['100t', '5m', 'D', '10r', '100r']);
    // What was saved comes back as it was, and the group can be folded.
    const folded = toggleCollapsedChartTimeframeGroup(preferences, 'ranges');
    expect(normalizeChartTimeframePreferences(JSON.parse(JSON.stringify(folded)))).toEqual(folded);
  });

  it('needs ticks, like tick and second time frames', () => {
    expect(chartTimeframeAvailability('10r', undefined, 'BTCUSD')).toEqual({ available: true, reason: null });
    expect(chartTimeframeAvailability('10r', '1m', 'BANKNIFTY')).toEqual({
      available: false,
      reason: 'BANKNIFTY has 1-minute bars; 10 ranges needs ticks',
    });
    expect(chartTimeframeAvailability('1r', null, null).reason).toBe(
      'This symbol has no intraday data; 1 range needs ticks',
    );
    expect(chartTimeframeAvailability('10r', '1t', 'BTCUSD')).toEqual({ available: true, reason: null });
  });

  it('needs the price step of the symbol once it is known that none is stored', () => {
    // Not known yet: nothing is held back, and the chart says so itself.
    expect(chartTimeframeAvailability('10r', '1t', 'BTCUSD', undefined).available).toBe(true);
    expect(chartTimeframeAvailability('10r', '1t', 'BTCUSD', '0.5').available).toBe(true);
    expect(chartTimeframeAvailability('10r', '1t', 'BTCUSD', null)).toEqual({
      available: false,
      reason: 'Set the price step of BTCUSD first',
    });
    // Missing ticks are named first: a step alone builds nothing.
    expect(chartTimeframeAvailability('10r', '1m', 'BTCUSD', null).reason).toBe(
      'BTCUSD has 1-minute bars; 10 ranges needs ticks',
    );
    // No other time frame asks for a step.
    for (const timeframe of ['100t', '30s', '5m', '2h', 'D', '3D'] as ChartTimeframe[]) {
      expect(chartTimeframeAvailability(timeframe, '1t', 'BTCUSD', null).available).toBe(true);
    }
  });
});

describe('IEOD-01 I8 the price step', () => {
  it('is read as exact decimal text in its shortest form', () => {
    expect(readPriceStepText('0.5')).toEqual({ ok: true, priceStep: '0.5' });
    expect(readPriceStepText(' 0.50 ')).toEqual({ ok: true, priceStep: '0.5' });
    expect(readPriceStepText('1')).toEqual({ ok: true, priceStep: '1' });
    expect(readPriceStepText('25.000')).toEqual({ ok: true, priceStep: '25' });
    expect(readPriceStepText('0.05')).toEqual({ ok: true, priceStep: '0.05' });
    expect(readPriceStepText('0.00000001')).toEqual({ ok: true, priceStep: '0.00000001' });
    expect(readPriceStepText('007.250')).toEqual({ ok: true, priceStep: '7.25' });
  });

  it('refuses what the backend refuses, with one hint', () => {
    for (const text of ['', '0', '0.0', '-0.5', 'abc', '1e-2', '0.000000001', '1,5', '.5', '5.', '+1']) {
      expect(readPriceStepText(text)).toEqual({ ok: false, error: PRICE_STEP_HINT });
    }
  });

  it('gives the price move that completes a bar, worked out exactly', () => {
    expect(chartRangeSizeText('10r', '0.5')).toBe('5');
    expect(chartRangeSizeText('1r', '0.5')).toBe('0.5');
    expect(chartRangeSizeText('100r', '0.05')).toBe('5');
    // Floating point would give 0.30000000000000004 and 1.4000000000000001.
    expect(chartRangeSizeText('3r', '0.1')).toBe('0.3');
    expect(chartRangeSizeText('7r', '0.2')).toBe('1.4');
    expect(chartRangeSizeText('10000r', '0.00000001')).toBe('0.0001');
    expect(chartRangeSizeText('10r', null)).toBeNull();
    expect(chartRangeSizeText('10r', undefined)).toBeNull();
    expect(chartRangeSizeText('10r', 'abc')).toBeNull();
    expect(chartRangeSizeText('10t', '0.5')).toBeNull();
    expect(chartRangeSizeText('D', '0.5')).toBeNull();
  });
});

describe('IEOD-01 I8 a range chart reads its bars like every intraday chart', () => {
  it('builds the chart from the intraday bars and asks for a load', () => {
    const tab = tabOn('10r');
    expect(needsIntradayLoad(tab)).toBe(true);
    expect(chartSourceBars(tab, '10r')).toEqual([]);
    expect(intradayChartKey(BTC, '10r')).toBe('CRYPTO|BTCUSD|10r');
    // Switching to a range time frame keeps the daily history, as for 5m.
    const daily = { ...tabOn('D'), rawBars: [{ date: '2026-10-01', timestamp: 1, open: 1, high: 2, low: 1, close: 2, volume: 1 }] };
    const switched = applyTimeframeToTab(daily, '10r');
    expect(switched.timeframe).toBe('10r');
    expect(switched.rawBars).toBe(daily.rawBars);
  });

  it('asks the backend for the range time frame and pages back with its cursor', async () => {
    const asked: IntradayHistoryInput[] = [];
    const start = Date.UTC(2026, 9, 1, 0, 0, 1);
    const api = {
      getIntradayHistory: async (input: IntradayHistoryInput) => {
        asked.push(input);
        return historyResult([rangeBar(start, start + 3_000, 100, 105)], input.before ? null : '1:10r:abc:0:4');
      },
    };
    const first = await readIntradayChartPage(api, BTC, '10r', null);
    expect(asked[0]).toMatchObject({ version: 1, symbol: 'BTCUSD', exchange: 'CRYPTO', timeFrame: '10r' });
    expect(asked[0].before).toBeUndefined();
    expect(first.nextBefore).toBe('1:10r:abc:0:4');
    await readIntradayChartPage(api, BTC, '10r', first.nextBefore);
    expect(asked[1].before).toBe('1:10r:abc:0:4');
  });

  it('keeps a range bar on the time of its first trade, to the second', () => {
    const start = new Date(2026, 9, 1, 9, 15, 7).getTime();
    const bar = toIntradayChartBar(rangeBar(start, start + 42_000, 100, 105));
    expect(bar).toMatchObject({
      date: '2026-10-01T09:15:07', timestamp: start, open: 100, high: 105, low: 100, close: 105, volume: 7,
    });
    // The crosshair shows seconds on a range chart, as on a tick chart, and not on a minute chart.
    expect(formatCrosshairLogicalDate([bar], 0, '10r')).toContain('09:15:07');
    expect(formatCrosshairLogicalDate([bar], 0, '5m')).not.toContain('09:15:07');
  });

  it('says that range bars need ticks when only 1-minute bars are stored', () => {
    expect(emptyIntradayMessage('BANKNIFTY', '10r', '1m')).toBe('BANKNIFTY has 1-minute bars; a 10r chart needs ticks.');
    expect(emptyIntradayMessage('BTCUSD', '10r', '1t')).toBe('BTCUSD has no bars to show on a 10r chart.');
  });

  it('says where to set a missing price step, and passes any other error on as it is', () => {
    const refusal = 'BTCUSD on CRYPTO has no price step yet. Range bars need one.';
    expect(intradayReadErrorText(refusal)).toBe(`${refusal} ${PRICE_STEP_WHERE}`);
    expect(intradayReadErrorText(new Error(refusal))).toBe(`${refusal} ${PRICE_STEP_WHERE}`);
    expect(intradayReadErrorText('The intraday store could not be opened.')).toBe('The intraday store could not be opened.');
    expect(intradayReadErrorText(42)).toBe('The intraday bars could not be read.');
  });

  it('shows that line on the chart, and reads again once the step is stored', async () => {
    let stepStored = false;
    let reads = 0;
    const start = Date.UTC(2026, 9, 1, 0, 0, 1);
    const api = {
      getIntradayHistory: async () => {
        reads += 1;
        if (!stepStored) throw 'BTCUSD on CRYPTO has no price step yet. Range bars need one.';
        return historyResult([rangeBar(start, start + 3_000, 100, 105)], null);
      },
    };
    let state = { chartTabs: [tabOn('10r')] } as unknown as ChartStoreState;
    const controller = createChartIntradayController({
      getApi: () => api,
      getState: () => state,
      setState: (updater) => {
        state = { ...state, ...updater(state) };
      },
    });
    await controller.ensureIntradayBars('tab-1');
    expect(state.chartTabs[0].intraday).toMatchObject({
      status: 'error',
      message: `BTCUSD on CRYPTO has no price step yet. Range bars need one. ${PRICE_STEP_WHERE}`,
    });
    // Saving a price step reloads the open intraday charts.
    stepStored = true;
    controller.reloadIntradayCharts();
    expect(state.chartTabs[0].intraday).toBeNull();
    await controller.ensureIntradayBars('tab-1');
    expect(reads).toBe(2);
    expect(state.chartTabs[0].intraday).toMatchObject({ status: 'ready', key: 'CRYPTO|BTCUSD|10r' });
    expect(state.chartTabs[0].intraday?.bars).toHaveLength(1);
  });
});
