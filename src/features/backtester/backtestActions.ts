// Backtester: what the window's buttons do with the chart. It only finds, loads and moves charts.

import { toBacktestError, type BacktestTarget, type BacktestTradeRow } from '@/platform';
import { useChartStore } from '@/store/chartStore';
import type { ChartTabState } from '@/store/chartStoreTypes';
import { useUiStore } from '@/store/uiStore';
import { readTradesOf, useBacktestRun, type BacktestRun } from './backtestRun';
import type { BacktestScope } from './runScope';
import { buildBacktestRequest, type BacktestStrategy } from './strategyRequest';
import { isSameInstrument, tradeIdentityKey, tradeMarks, type MarkedChart } from './tradeMarks';

export function markedChart(tab: ChartTabState, databasePath: string | null): MarkedChart {
  const { instrument, timeframe, chartType, loadedAdjusted, loadedDividendAdjusted, loadedRightsAdjusted, displayBars, rawBars } = tab;
  return { instrument, databasePath, timeframe, chartType, loadedAdjusted, loadedDividendAdjusted, loadedRightsAdjusted, bars: displayBars, rawBars };
}

/** Whether the strategy, scope, dates and filters in the form are still those of this run. */
export function isResultOf(
  run: BacktestRun,
  strategy: BacktestStrategy,
  input: {
    scope: BacktestScope;
    fromDate: string;
    toDate: string;
    minAverageTurnover?: number | null;
    timeFrame?: string;
    squareOffMinute?: number | null;
  },
): boolean {
  const { request } = buildBacktestRequest(strategy, { runId: run.runId, ...input });
  return JSON.stringify(request) === JSON.stringify(run.request);
}

/** Puts the trades of the run on the chart of a symbol (daily or intraday). Answers with what went wrong, or an empty text. */
export async function showRunOnChart(shown: BacktestTarget): Promise<string> {
  const { run } = useBacktestRun.getState();
  if (!run) return '';
  try {
    const trades = await readTradesOf(
      run.savedRun ? run.savedRun.id : run.runId,
      shown,
      run.savedRun ? { expectedDatabasePath: run.databasePath ?? '' } : undefined,
    );
    if (useBacktestRun.getState().run?.runId !== run.runId) return '';
    const timeFrame = run.request.timeFrame;
    useUiStore.getState().setBacktestChartOverlay({
      runId: run.runId,
      instrument: shown,
      databasePath: run.databasePath,
      trades,
      ...(timeFrame ? { timeFrame } : {}),
    });
    await showChartOf(shown, timeFrame ?? 'D');
    if (useUiStore.getState().backtestChartOverlay?.runId === run.runId) bringMarksIntoView();
    return '';
  } catch (reason) {
    return toBacktestError(reason).message;
  }
}

const activeChart = () => {
  const { chartTabs, activeChartTabId } = useChartStore.getState();
  return chartTabs.find(({ id }) => id === activeChartTabId);
};

async function showChartOf(instrument: BacktestTarget, wantedTimeFrame: string): Promise<void> {
  if (activeChart()?.timeframe !== wantedTimeFrame) useChartStore.getState().setTimeframe(wantedTimeFrame as never);
  const chart = activeChart();
  if (wantedTimeFrame === 'D') {
    // A chart that came from an intraday time frame may not have its daily bars yet.
    if (chart && isSameInstrument(chart.instrument, instrument) && chart.loadedAdjusted !== null && chart.displayBars.length > 0) return;
  } else if (chart && isSameInstrument(chart.instrument, instrument) && chart.timeframe === wantedTimeFrame && chart.displayBars.length > 0) {
    return;
  }
  await useChartStore.getState().loadInstrument(instrument, null, { preserveViewport: false });
}

/** Goes to the last mark when none is in view. */
function bringMarksIntoView(): void {
  const chart = activeChart();
  const { backtestChartOverlay } = useUiStore.getState();
  if (!chart || !backtestChartOverlay) return;
  const { drawings } = tradeMarks(backtestChartOverlay, markedChart(chart, useChartStore.getState().snapshot?.activeDatabasePath ?? null));
  const places = drawings.flatMap((drawing) => ('barIndex' in drawing ? [drawing.barIndex] : []));
  const last = places.at(-1);
  if (last === undefined || places.some((place) => place >= chart.viewport.startIndex && place <= chart.viewport.endIndex)) return;
  const span = Math.max(chart.visibleBarCount || 120, 20);
  useChartStore.getState().scrollToViewportStart(Math.max(0, last - Math.floor(span / 2)));
}

/**
 * Click-trade-to-chart jump (Phase V2): ensures overlay is active for the trade's symbol and
 * timeframe, highlights the selected trade (non-persisted overlay), and centers viewport around
 * `[entryBarIndex - pad, exitBarIndex + pad]` (minimum ~60 visible bars).
 */
export async function focusTradeOnChart(trade: BacktestTradeRow): Promise<string> {
  const { run, selectTrade } = useBacktestRun.getState();
  if (!run) return '';
  const target: BacktestTarget = { exchange: trade.exchange, symbol: trade.symbol };
  const timeFrame = run.request.timeFrame;
  try {
    const existing = useUiStore.getState().backtestChartOverlay;
    const reuse = existing
      && existing.runId === run.runId
      && existing.databasePath === run.databasePath
      && isSameInstrument(existing.instrument, target)
      && (existing.timeFrame ?? 'D') === (timeFrame ?? 'D');
    const trades = reuse
      ? existing.trades
      : await readTradesOf(
        run.savedRun ? run.savedRun.id : run.runId,
        target,
        run.savedRun ? { expectedDatabasePath: run.databasePath ?? '' } : undefined,
      );
    if (useBacktestRun.getState().run?.runId !== run.runId) return '';
    selectTrade(tradeIdentityKey(trade));
    useUiStore.getState().setBacktestChartOverlay({
      runId: run.runId,
      instrument: target,
      databasePath: run.databasePath,
      trades,
      selectedTrade: trade,
      ...(timeFrame ? { timeFrame } : {}),
    });
    await showChartOf(target, timeFrame ?? 'D');
    if (useUiStore.getState().backtestChartOverlay?.runId !== run.runId) return '';
    centerTradeViewport(trade, Boolean(timeFrame && timeFrame !== 'D'));
    return '';
  } catch (reason) {
    return toBacktestError(reason).message;
  }
}

function centerTradeViewport(trade: BacktestTradeRow, isIntraday: boolean): void {
  const chart = activeChart();
  if (!chart || chart.displayBars.length === 0) return;
  let entryIdx: number | undefined;
  let exitIdx: number | undefined;
  if (isIntraday) {
    const entryMs = trade.entryTimeUs !== undefined ? Math.floor(trade.entryTimeUs / 1_000) : undefined;
    const exitMs = trade.exitTimeUs !== undefined ? Math.floor(trade.exitTimeUs / 1_000) : undefined;
    for (let i = 0; i < chart.displayBars.length; i += 1) {
      const ts = chart.displayBars[i]!.timestamp;
      if (entryMs !== undefined && ts === entryMs) entryIdx = i;
      if (exitMs !== undefined && ts === exitMs) exitIdx = i;
    }
  } else {
    for (let i = 0; i < chart.displayBars.length; i += 1) {
      const day = Number(chart.displayBars[i]!.date.slice(0, 10).replaceAll('-', ''));
      if (day === trade.entryDate) entryIdx = i;
      if (day === trade.exitDate) exitIdx = i;
    }
  }
  const anchorStart = entryIdx ?? exitIdx;
  const anchorEnd = exitIdx ?? entryIdx;
  if (anchorStart === undefined || anchorEnd === undefined) return;
  const lo = Math.min(anchorStart, anchorEnd);
  const hi = Math.max(anchorStart, anchorEnd);
  const tradeSpan = hi - lo + 1;
  const pad = Math.max(15, Math.ceil(tradeSpan * 0.4));
  const needed = tradeSpan + 2 * pad;
  const currentSpan = chart.visibleBarCount || 120;
  const desiredSpan = Math.min(chart.displayBars.length, Math.max(60, needed > currentSpan ? needed : Math.min(currentSpan, Math.max(60, needed))));
  const store = useChartStore.getState();
  store.setVisibleBarCount(desiredSpan);
  const center = Math.floor((lo + hi) / 2);
  const start = Math.max(0, Math.min(Math.max(0, chart.displayBars.length - desiredSpan), center - Math.floor(desiredSpan / 2)));
  store.scrollToViewportStart(start);
}
