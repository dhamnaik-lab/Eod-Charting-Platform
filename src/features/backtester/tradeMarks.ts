// Backtester: the trades of one symbol as arrows on its chart, one for each entry and one for
// each exit. They are drawn from the ui store and never added to the chart's drawings, so no
// workspace saves them.

import type { ChartDrawing, ChartType, OHLCBar } from '@/engine/types';
import {
  CANONICAL_ADJUSTED_SCANNER_PRICE_BASIS,
  getLoadedScannerPriceBasis,
  sameScannerPriceBasis,
} from '@/features/scanner/scannerChartPriceBasis';
import type { BacktestTrade, InstrumentKey } from '@/platform';

const MARK_ID_PREFIX = 'backtest-mark:';
/** Not green and red: those are the marks of the user's own signal rules, which can be on the same chart. */
export const ENTRY_COLOR = '#3b82f6';
export const EXIT_COLOR = '#f97316';

export interface BacktestChartOverlay {
  runId: string;
  instrument: InstrumentKey;
  databasePath: string | null;
  trades: readonly BacktestTrade[];
}

/** What of a chart decides whether the marks belong on it. */
export interface MarkedChart {
  instrument: InstrumentKey | null;
  databasePath: string | null;
  timeframe: string;
  chartType: ChartType;
  loadedAdjusted: boolean | null;
  loadedDividendAdjusted: boolean | null;
  loadedRightsAdjusted: boolean | null;
  /** The bars as they are drawn. */
  bars: readonly OHLCBar[];
  /** The loaded daily bars, before a chart type such as Heikin Ashi changes them. */
  rawBars: readonly OHLCBar[];
}

export interface TradeMarks {
  drawings: ChartDrawing[];
  /** Entries and exits on a day this chart has no bar for. */
  missing: number;
  /** Why nothing is drawn. */
  refusal: string | null;
}

/** The marks are only there to look at: they cannot be selected, moved or deleted. */
export function isBacktestMarkId(drawingId: string | null | undefined): boolean {
  return Boolean(drawingId?.startsWith(MARK_ID_PREFIX));
}

export function isSameInstrument(a: InstrumentKey | null | undefined, b: InstrumentKey | null | undefined): boolean {
  return Boolean(a && b && a.exchange === b.exchange && a.symbol === b.symbol);
}

/** Why the trades of a run do not fit this chart. They are on the days and prices of adjusted daily bars. */
function whyNotDrawn(overlay: BacktestChartOverlay, chart: MarkedChart): string | null {
  const { exchange, symbol } = overlay.instrument;
  if (overlay.databasePath !== chart.databasePath) return 'These trades belong to another database.';
  if (!isSameInstrument(overlay.instrument, chart.instrument)) return `The marks are on the chart of ${exchange}:${symbol}.`;
  const basis = getLoadedScannerPriceBasis(chart);
  if (!basis) return 'The chart has no prices loaded yet. If this stays, open the symbol again.';
  if (chart.timeframe !== 'D') return 'The trades were made on daily bars. Switch the chart to D to see them.';
  if (!basis.adjusted) return 'This chart shows Raw prices, and the backtest used adjusted ones. Switch the chart to Adjusted to see the trades.';
  if (!sameScannerPriceBasis(basis, CANONICAL_ADJUSTED_SCANNER_PRICE_BASIS)) {
    return 'This chart shows other adjusted prices than the backtest used. Switch dividend adjustments off and rights adjustments on to see the trades.';
  }
  if (chart.chartType === 'renko') return 'A Renko chart has no bar for each day. Choose another chart type to see the trades.';
  if (pricesChanged(overlay.trades, chart.rawBars)) return 'The prices of this chart are not those of the backtest. Open the symbol again. If this stays, run the backtest again. The chart of an old name of a symbol can have other prices than the backtest.';
  return null;
}

const dayOf = (bar: OHLCBar): number => Number(bar.date.slice(0, 10).replaceAll('-', ''));

/** An entry is always at the open of its bar, and an exit within its bar. After a correction of the prices they are not. */
function pricesChanged(trades: readonly BacktestTrade[], bars: readonly OHLCBar[]): boolean {
  const barOf = new Map(bars.map((bar) => [dayOf(bar), bar]));
  // The chart can round a price that the engine does not.
  const isOutside = (price: number, low: number, high: number) => price < low * 0.999 - 0.01 || price > high * 1.001 + 0.01;
  return trades.some((trade) => {
    const [entry, exit] = [barOf.get(trade.entryDate), barOf.get(trade.exitDate)];
    if (entry && isOutside(trade.entryPrice, entry.open, entry.open)) return true;
    return Boolean(exit && isOutside(trade.exitPrice, Math.min(exit.open, exit.low, exit.close), Math.max(exit.open, exit.high, exit.close)));
  });
}

/** The one way to the arrows. It checks the chart first, so that check cannot be left out. */
export function tradeMarks(overlay: BacktestChartOverlay | null, chart: MarkedChart): TradeMarks {
  if (!overlay) return { drawings: [], missing: 0, refusal: null };
  const refusal = whyNotDrawn(overlay, chart);
  if (refusal) return { drawings: [], missing: 0, refusal };

  const barOf = new Map(chart.bars.map((bar, index) => [dayOf(bar), index]));
  const drawings: ChartDrawing[] = [];
  let missing = 0;
  const mark = (kind: 'arrowUp' | 'arrowDown', day: number, price: number, color: string) => {
    const barIndex = barOf.get(day);
    if (barIndex === undefined) missing += 1;
    else drawings.push({ id: `${MARK_ID_PREFIX}${overlay.runId}:${drawings.length}`, kind, barIndex, price, color, locked: true });
  };
  for (const trade of overlay.trades) {
    mark('arrowUp', trade.entryDate, trade.entryPrice, ENTRY_COLOR);
    // A trade that is still open has a last close, and no exit.
    if (trade.reason !== 'open-at-end') mark('arrowDown', trade.exitDate, trade.exitPrice, EXIT_COLOR);
  }
  return { drawings, missing, refusal: null };
}
