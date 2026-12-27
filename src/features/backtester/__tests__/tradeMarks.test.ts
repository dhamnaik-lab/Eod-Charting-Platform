import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import type { ChartDrawing, OHLCBar } from '@/engine/types';
import { ENTRY_COLOR, EXIT_COLOR, isBacktestMarkId, SELECTED_TRADE_COLOR, tradeMarks, type BacktestChartOverlay, type MarkedChart } from '@/features/backtester/tradeMarks';
import { buildChartDisplayBars, DEFAULT_RENKO_SETTINGS } from '@/features/charts/chartTypeTransformService';
import { createBlankChartTab } from '@/features/charts/chartTabWorkspaceService';
import { stringifyWorkspaceState } from '@/features/workspace/workspacePersistence';
import type { BacktestTrade } from '@/platform';
import { useChartStore } from '@/store/chartStore';
import { useUiStore } from '@/store/uiStore';

const instrument = { exchange: 'NSE', symbol: 'TCS' };
const bars: OHLCBar[] = Array.from({ length: 10 }, (_, index) => ({
  date: `2026-01-${String(index + 1).padStart(2, '0')}`, timestamp: index, open: 100 + index, high: 102 + index, low: 99 + index, close: 101 + index, volume: 1,
}));
const trade = (entryDate: number, exitDate: number, patch: Partial<BacktestTrade> = {}) =>
  // The open of the bar of 2026-01-02 is 101, that of the next one 102.
  ({ entryDate, entryPrice: 99 + (entryDate % 100), exitDate, exitPrice: 100.25 + (exitDate % 100), reason: 'signal', ...patch }) as BacktestTrade;
const overlay = (trades: BacktestTrade[]): BacktestChartOverlay => ({ runId: 'run', instrument, databasePath: 'E:\\DB', trades });
const chart = (patch: Partial<MarkedChart> = {}): MarkedChart => ({
  instrument, databasePath: 'E:\\DB', timeframe: 'D', chartType: 'candles', loadedAdjusted: true, loadedDividendAdjusted: false, loadedRightsAdjusted: true, bars, rawBars: bars, ...patch,
});
const places = (drawings: ChartDrawing[]) => drawings.map((drawing) => ('barIndex' in drawing && 'price' in drawing ? [drawing.kind, drawing.barIndex, drawing.price, drawing.color] : drawing));

describe('the marks of a backtest', () => {
  it('are one arrow for each entry and each exit, on their own days and at their prices', () => {
    const { drawings, missing, refusal } = tradeMarks(overlay([trade(20260102, 20260104), trade(20260106, 20260106, { reason: 'stop', exitPrice: 104 })]), chart());
    expect(places(drawings)).toEqual([
      ['arrowUp', 1, 101, ENTRY_COLOR], ['arrowDown', 3, 104.25, EXIT_COLOR],
      ['arrowUp', 5, 105, ENTRY_COLOR], ['arrowDown', 5, 104, EXIT_COLOR],
    ]);
    expect([missing, refusal]).toEqual([0, null]);
    expect(new Set(drawings.map(({ id }) => id)).size).toBe(4);
    expect(drawings.every(({ id, locked }) => isBacktestMarkId(id) && locked)).toBe(true);
  });

  it('have no exit for a trade that is still open', () => {
    const { drawings } = tradeMarks(overlay([trade(20260108, 20260110, { reason: 'open-at-end' })]), chart());
    expect(places(drawings)).toEqual([['arrowUp', 7, 107, ENTRY_COLOR]]);
  });

  it('are never moved to another day: one without a bar is counted', () => {
    const { drawings, missing } = tradeMarks(overlay([trade(20251231, 20260103)]), chart());
    expect(places(drawings)).toEqual([['arrowDown', 2, 103.25, EXIT_COLOR]]);
    expect(missing).toBe(1);
  });

  it.each([
    ['Raw prices', { loadedAdjusted: false, loadedRightsAdjusted: false }, 'This chart shows Raw prices'],
    ['dividends in its prices', { loadedDividendAdjusted: true }, 'Switch dividend adjustments off'],
    ['prices without rights', { loadedRightsAdjusted: false }, 'rights adjustments on'],
    ['no prices yet', { loadedAdjusted: null }, 'no prices loaded yet'],
    ['weeks', { timeframe: 'W' }, 'Switch the chart to D'],
    ['intraday bars', { timeframe: '5m' }, 'Switch the chart to D'],
    ['another symbol', { instrument: { exchange: 'BSE', symbol: 'TCS' } }, 'The marks are on the chart of NSE:TCS.'],
    ['another database', { databasePath: 'E:\\OTHER' }, 'another database'],
    ['bricks', { chartType: 'renko' as const }, 'Renko'],
  ])('are not drawn on a chart with %s, and it says why', (_name, patch, reason) => {
    const { drawings, refusal } = tradeMarks(overlay([trade(20260102, 20260104)]), chart(patch));
    expect(drawings).toEqual([]);
    expect(refusal).toContain(reason);
  });

  it('are on the same bars of a Heikin Ashi chart', () => {
    const display = buildChartDisplayBars(bars, 'D', 'heikinAshi', 10, DEFAULT_RENKO_SETTINGS);
    expect(places(tradeMarks(overlay([trade(20260102, 20260104)]), chart({ chartType: 'heikinAshi', bars: display })).drawings))
      .toEqual([['arrowUp', 1, 101, ENTRY_COLOR], ['arrowDown', 3, 104.25, EXIT_COLOR]]);
  });

  const at = (factor: number) => bars.map((bar) => ({ ...bar, open: bar.open * factor, high: bar.high * factor, low: bar.low * factor, close: bar.close * factor }));
  it('are not drawn over prices that were corrected since the backtest', () => {
    const { drawings, refusal } = tradeMarks(overlay([trade(20260102, 20260104)]), chart({ bars: at(0.5), rawBars: at(0.5) }));
    expect([drawings, refusal]).toEqual([[], 'The prices of this chart are not those of the backtest. Open the symbol again. If this stays, run the backtest again. The chart of an old name of a symbol can have other prices than the backtest.']);
    const exitDayOnly = bars.map((bar, index) => (index === 3 ? at(0.5)[3]! : bar));
    expect(tradeMarks(overlay([trade(20260102, 20260104)]), chart({ rawBars: exitDayOnly })).drawings).toEqual([]);
    expect(tradeMarks(overlay([trade(20260102, 20260104)]), chart({ bars: at(1.0001), rawBars: at(1.0001) })).drawings).toHaveLength(2);
  });

  it('stands on the right 5-minute bars by start timestamp, and refuses any other time frame (phase B5)', () => {
    const baseMs = Date.UTC(2026, 0, 5, 3, 45, 0); // 09:15 IST
    const intradayBars: OHLCBar[] = Array.from({ length: 10 }, (_, index) => ({
      date: '2026-01-05',
      timestamp: baseMs + index * 5 * 60_000,
      open: 100 + index,
      high: 102 + index,
      low: 99 + index,
      close: 101 + index,
      volume: 10,
    }));
    const intradayTrade = {
      ...trade(20260105, 20260105, {
        entryPrice: 102,
        exitPrice: 106,
        reason: 'day-end',
        entryTimeUs: (baseMs + 2 * 5 * 60_000) * 1_000,
        exitTimeUs: (baseMs + 6 * 5 * 60_000) * 1_000,
      }),
    };
    const intradayOverlay: BacktestChartOverlay = {
      runId: 'intra',
      instrument,
      databasePath: 'E:\\DB',
      timeFrame: '5m',
      trades: [intradayTrade],
    };
    const chart5m = chart({
      timeframe: '5m',
      loadedAdjusted: false,
      loadedRightsAdjusted: false,
      bars: intradayBars,
      rawBars: intradayBars,
    });
    const ok = tradeMarks(intradayOverlay, chart5m);
    expect(ok.refusal).toBeNull();
    expect(ok.missing).toBe(0);
    expect(places(ok.drawings)).toEqual([
      ['arrowUp', 2, 102, ENTRY_COLOR],
      ['arrowDown', 6, 106, EXIT_COLOR],
    ]);

    // Another time frame (e.g., 15m or D) draws nothing and explains why.
    const wrong15m = tradeMarks(intradayOverlay, { ...chart5m, timeframe: '15m' });
    expect(wrong15m.drawings).toEqual([]);
    expect(wrong15m.refusal).toContain('Switch the chart to 5m');

    const wrongDaily = tradeMarks(intradayOverlay, chart());
    expect(wrongDaily.drawings).toEqual([]);
    expect(wrongDaily.refusal).toContain('Switch the chart to 5m');
  });

  it('highlights the selected trade with a non-persisted dashed link line', () => {
    const first = trade(20260102, 20260104);
    const second = trade(20260106, 20260108);
    const { drawings } = tradeMarks({ ...overlay([first, second]), selectedTrade: first }, chart());
    expect(drawings).toHaveLength(5);
    expect(drawings.every(({ id, locked }) => isBacktestMarkId(id) && locked)).toBe(true);
    expect(drawings[0]).toMatchObject({ kind: 'arrowUp', barIndex: 1, color: SELECTED_TRADE_COLOR, lineWidth: 3 });
    expect(drawings[1]).toMatchObject({ kind: 'arrowDown', barIndex: 3, color: SELECTED_TRADE_COLOR, lineWidth: 3 });
    expect(drawings[2]).toMatchObject({ kind: 'trendline', startIndex: 1, endIndex: 3, color: SELECTED_TRADE_COLOR, lineStyle: 'dashed' });
    expect(drawings[3]).toMatchObject({ kind: 'arrowUp', barIndex: 5, color: ENTRY_COLOR });
    expect(drawings[4]).toMatchObject({ kind: 'arrowDown', barIndex: 7, color: EXIT_COLOR });
  });
});

describe('the marks on a chart', () => {
  const initial = useChartStore.getState();
  afterEach(() => {
    useUiStore.setState({ backtestChartOverlay: null });
    useChartStore.setState({ chartTabs: initial.chartTabs, activeChartTabId: initial.activeChartTabId });
  });

  it('never reach the drawings of the chart or the saved workspace', () => {
    const tab = { ...createBlankChartTab(1), instrument, rawBars: bars, displayBars: bars };
    useChartStore.setState({ chartTabs: [tab], activeChartTabId: tab.id });
    const before = stringifyWorkspaceState(useChartStore.getState());
    useUiStore.getState().setBacktestChartOverlay(overlay([trade(20260102, 20260104)]));
    expect(useChartStore.getState().chartTabs[0]!.drawings).toEqual([]);
    expect(stringifyWorkspaceState(useChartStore.getState())).toBe(before);
    expect(before).not.toContain('backtest-mark');
  });

  it('are only drawn: ChartCanvas gives them to the engine, does not select them and stores them nowhere', () => {
    const source = readFileSync('src/components/ChartCanvas.tsx', 'utf8');
    expect(source.match(/backtestMarkDrawings/g)).toHaveLength(3);
    expect(source).toMatch(/const renderDrawings = useMemo\(\s*\(\) => \[[^\]]*\.\.\.backtestMarkDrawings,/);
    expect(source).toMatch(/if \(isBacktestMarkId\(event\.drawingId\)\) \{\s*engine\.setSelectedDrawingId\(null\);\s*selectDrawing\(null, tabId \?\? undefined\);\s*return;/);
    // The check looks at what the chart really shows.
    expect(source).toMatch(/tradeMarks\(backtestChartOverlay, \{\s*instrument,\s*databasePath: scannerDatabasePath,\s*timeframe: chartTab\.timeframe,\s*chartType,\s*loadedAdjusted: chartTab\.loadedAdjusted,\s*loadedDividendAdjusted: chartTab\.loadedDividendAdjusted,\s*loadedRightsAdjusted: chartTab\.loadedRightsAdjusted,\s*bars,\s*rawBars: chartTab\.rawBars,\s*\}\)\.drawings/);
    expect(readFileSync('src/RootApp.tsx', 'utf8').match(/backtestChartOverlay=\{backtestChartOverlay\}/g)).toHaveLength(2);
    expect(source).toContain('const drawing = isBacktestMarkId(picked?.id) ? null : picked;');
  });
});
