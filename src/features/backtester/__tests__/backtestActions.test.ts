import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { OHLCBar } from '@/engine/types';
import { isResultOf, showRunOnChart } from '@/features/backtester/backtestActions';
import { useBacktestRun, type BacktestRun } from '@/features/backtester/backtestRun';
import { buildBacktestRequest, newStrategy } from '@/features/backtester/strategyRequest';
import { createBlankChartTab } from '@/features/charts/chartTabWorkspaceService';
import type { BacktestTradePage } from '@/platform';
import { useChartStore } from '@/store/chartStore';
import { useUiStore } from '@/store/uiStore';

const engine = vi.hoisted(() => ({ page: vi.fn() }));
vi.mock('@/platform', async (importOriginal) => ({ ...await importOriginal<object>(), pageBacktestTrades: engine.page }));

const target = { exchange: 'NSE', symbol: 'TCS' };
const scope = { kind: 'chart' as const, target };
const bars: OHLCBar[] = Array.from({ length: 300 }, (_, index) => ({
  date: new Date(Date.UTC(2025, 0, 1 + index)).toISOString().slice(0, 10), timestamp: index, open: 100, high: 102, low: 99, close: 101, volume: 1,
}));
const page = { trades: [{ entryDate: 20250111, entryPrice: 100, exitDate: 20250121, exitPrice: 101, reason: 'signal' }], total: 1 } as unknown as BacktestTradePage;
const strategy = { ...newStrategy('s'), entry: { kind: 'formula' as const, formula: 'BUY = close > open', condition: 'BUY' } };
const dates = { fromDate: '2015-01-01', toDate: '' };
const request = buildBacktestRequest(strategy, { runId: 'run', scope, ...dates }).request!;
const run = { runId: 'run', databasePath: 'E:\\DB', scope, request } as BacktestRun;

const initial = useChartStore.getState();
const chart = {
  setTimeframe: vi.fn((timeframe: string) => useChartStore.setState(({ chartTabs }) => ({ chartTabs: chartTabs.map((tab) => ({ ...tab, timeframe: timeframe as never })) }))),
  loadInstrument: vi.fn(async () => undefined),
  scrollToViewportStart: vi.fn(),
};
const open = (patch: object = {}) => {
  const tab = {
    ...createBlankChartTab(1), instrument: target, timeframe: 'D' as const, rawBars: bars, displayBars: bars, visibleBarCount: 100, viewport: { startIndex: 200, endIndex: 299 },
    loadedAdjusted: true, loadedDividendAdjusted: false, loadedRightsAdjusted: true, ...patch,
  };
  useChartStore.setState({ chartTabs: [tab], activeChartTabId: tab.id, snapshot: { activeDatabasePath: 'E:\\DB' } as never, ...chart } as never);
};

beforeEach(() => {
  vi.clearAllMocks();
  engine.page.mockResolvedValue(page);
  useBacktestRun.setState({ run, error: null });
  open();
});
afterEach(() => {
  useBacktestRun.setState({ run: null });
  useUiStore.setState({ backtestChartOverlay: null });
  useChartStore.setState(initial, true);
});

describe('show on chart', () => {
  it('puts the trades of the run on its chart and goes to the last one when none is in view', async () => {
    expect(await showRunOnChart(target)).toBe('');
    expect(useUiStore.getState().backtestChartOverlay).toEqual({ runId: 'run', instrument: target, databasePath: 'E:\\DB', trades: page.trades });
    expect(chart.loadInstrument).not.toHaveBeenCalled();
    expect(chart.scrollToViewportStart).toHaveBeenCalledWith(0);
  });

  it('leaves the view as it is when a mark is in it', async () => {
    open({ viewport: { startIndex: 0, endIndex: 99 } });
    await showRunOnChart(target);
    expect(chart.scrollToViewportStart).not.toHaveBeenCalled();
  });

  it('goes to daily bars, and loads the symbol when another one is on the chart', async () => {
    open({ timeframe: 'W', instrument: { exchange: 'NSE', symbol: 'INFY' } });
    await showRunOnChart(target);
    expect(chart.setTimeframe).toHaveBeenCalledWith('D');
    expect(chart.loadInstrument).toHaveBeenCalledWith(target, null, { preserveViewport: false });
  });

  it('says why the trades cannot be read, and draws nothing of a run that was let go meanwhile', async () => {
    engine.page.mockRejectedValueOnce({ code: 'x', message: 'These trades are gone.' });
    expect(await showRunOnChart(target)).toBe('These trades are gone.');
    engine.page.mockImplementationOnce(async () => { useBacktestRun.setState({ run: null }); return page; });
    expect(await showRunOnChart(target)).toBe('');
    expect(useUiStore.getState().backtestChartOverlay).toBeNull();
  });
});

describe('a result', () => {
  it('is that of the form until the strategy, scope or a date changes, whatever its name', () => {
    expect(isResultOf(run, { ...strategy, id: 'other', name: 'Renamed' }, { scope, ...dates })).toBe(true);
    expect(isResultOf(run, { ...strategy, stopLossPct: 5 }, { scope, ...dates })).toBe(false);
    expect(isResultOf(run, { ...strategy, stopLossPct: Number.NaN }, { scope, ...dates })).toBe(false);
    expect(isResultOf(run, strategy, { scope, ...dates, toDate: '2020-01-01' })).toBe(false);
    expect(isResultOf(run, strategy, { scope: { kind: 'exchange', exchange: 'NSE', seriesIn: ['EQ'] }, ...dates })).toBe(false);
  });
});
