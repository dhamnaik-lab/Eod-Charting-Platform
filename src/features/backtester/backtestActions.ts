// Backtester: what the window's buttons do with the chart. It only finds, loads and moves charts.

import { toBacktestError, type BacktestTarget } from '@/platform';
import { useChartStore } from '@/store/chartStore';
import type { ChartTabState } from '@/store/chartStoreTypes';
import { useUiStore } from '@/store/uiStore';
import { readTradesOf, useBacktestRun, type BacktestRun } from './backtestRun';
import type { BacktestScope } from './runScope';
import { buildBacktestRequest, type BacktestStrategy } from './strategyRequest';
import { isSameInstrument, tradeMarks, type MarkedChart } from './tradeMarks';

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
