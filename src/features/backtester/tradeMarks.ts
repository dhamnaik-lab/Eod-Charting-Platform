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
export const SHORT_ENTRY_COLOR = '#a855f7';
export const EXIT_COLOR = '#f97316';
export const SELECTED_TRADE_COLOR = '#facc15';

export interface BacktestChartOverlay {
  runId: string;
  instrument: InstrumentKey;
  databasePath: string | null;
  trades: readonly BacktestTrade[];
  /** Omitted or `'D'` for daily; e.g. `'5m'` or `'1h'` for intraday. */
  timeFrame?: string;
  /** Optional trade highlighted on click from the Trades table (still non-persisted overlay). */
  selectedTrade?: BacktestTrade | null;
}

/** Deterministic identity key matching a trade across paging and overlay selection. */
export function tradeIdentityKey(
  trade: Pick<BacktestTrade, 'entryDate' | 'exitDate' | 'entryTimeUs' | 'exitTimeUs' | 'entryPrice' | 'exitPrice'> & { exchange?: string; symbol?: string },
): string {
  return `${trade.exchange ?? ''}:${trade.symbol ?? ''}:${trade.entryDate}:${trade.entryTimeUs ?? ''}:${trade.exitDate}:${trade.exitTimeUs ?? ''}:${trade.entryPrice}:${trade.exitPrice}`;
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
  /** Entries and exits on a day or bar this chart has no bar for. */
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

function normalizeTimeFrame(tf: string | undefined): string {
  const trimmed = (tf ?? '').trim();
  if (!trimmed || trimmed === 'D' || trimmed === '1D') return 'D';
  const match = /^(\d+)m$/.exec(trimmed);
  if (match) {
    const minutes = Number(match[1]);
    if (minutes > 0 && minutes % 60 === 0) return `${minutes / 60}h`;
  }
  return trimmed;
}

/** Why the trades of a run do not fit this chart. */
function whyNotDrawn(overlay: BacktestChartOverlay, chart: MarkedChart): string | null {
  const { exchange, symbol } = overlay.instrument;
  if (overlay.databasePath !== chart.databasePath) return 'These trades belong to another database.';
  if (!isSameInstrument(overlay.instrument, chart.instrument)) return `The marks are on the chart of ${exchange}:${symbol}.`;
  const overlayTf = normalizeTimeFrame(overlay.timeFrame);
  const chartTf = normalizeTimeFrame(chart.timeframe);

  if (overlayTf !== 'D') {
    if (chartTf !== overlayTf) {
      return `The trades were made on ${overlayTf} bars. Switch the chart to ${overlayTf} to see them.`;
    }
    if (chart.bars.length === 0) {
      return 'The chart has no bars loaded yet. If this stays, open the symbol again.';
    }
    if (chart.chartType === 'renko') return 'A Renko chart has no bar for each time step. Choose another chart type to see the trades.';
    if (intradayPricesChanged(overlay.trades, chart.rawBars.length > 0 ? chart.rawBars : chart.bars)) {
      return 'The prices of this chart are not those of the backtest. Open the symbol again. If this stays, run the backtest again.';
    }
    return null;
  }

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
const isOutside = (value: number, low: number, high: number) => value < low * 0.999 - 0.01 || value > high * 1.001 + 0.01;

/** An entry is always at the open of its bar, and an exit within its bar. After a correction of the prices they are not. */
function pricesChanged(trades: readonly BacktestTrade[], bars: readonly OHLCBar[]): boolean {
  const barOf = new Map(bars.map((bar) => [dayOf(bar), bar]));
  return trades.some((trade) => {
    const [entry, exit] = [barOf.get(trade.entryDate), barOf.get(trade.exitDate)];
    if (entry && isOutside(trade.entryPrice, entry.open, entry.open)) return true;
    return Boolean(exit && isOutside(trade.exitPrice, Math.min(exit.open, exit.low, exit.close), Math.max(exit.open, exit.high, exit.close)));
  });
}

function intradayPricesChanged(trades: readonly BacktestTrade[], bars: readonly OHLCBar[]): boolean {
  const barOf = new Map<number, OHLCBar>();
  for (const bar of bars) {
    if (bar.timestamp !== undefined) barOf.set(bar.timestamp, bar);
  }
  return trades.some((trade) => {
    const entry = trade.entryTimeUs !== undefined ? barOf.get(Math.floor(trade.entryTimeUs / 1_000)) : undefined;
    const exit = trade.exitTimeUs !== undefined ? barOf.get(Math.floor(trade.exitTimeUs / 1_000)) : undefined;
    if (entry && isOutside(trade.entryPrice, entry.open, entry.open)) return true;
    return Boolean(exit && isOutside(trade.exitPrice, Math.min(exit.open, exit.low, exit.close), Math.max(exit.open, exit.high, exit.close)));
  });
}

/** The one way to the arrows. It checks the chart first, so that check cannot be left out. */
export function tradeMarks(overlay: BacktestChartOverlay | null, chart: MarkedChart): TradeMarks {
  if (!overlay) return { drawings: [], missing: 0, refusal: null };
  const refusal = whyNotDrawn(overlay, chart);
  if (refusal) return { drawings: [], missing: 0, refusal };

  const isIntraday = normalizeTimeFrame(overlay.timeFrame) !== 'D';
  const drawings: ChartDrawing[] = [];
  let missing = 0;

  const selectedKey = overlay.selectedTrade ? tradeIdentityKey(overlay.selectedTrade) : null;
  const matchesSelected = (trade: BacktestTrade) => selectedKey !== null && tradeIdentityKey(trade) === selectedKey;

  if (isIntraday) {
    const barIndexByMs = new Map<number, number>();
    chart.bars.forEach((bar, index) => {
      if (bar.timestamp !== undefined) barIndexByMs.set(bar.timestamp, index);
    });
    const markIntraday = (kind: 'arrowUp' | 'arrowDown', timeUs: number | undefined, price: number, color: string, highlighted: boolean): number | undefined => {
      const barIndex = timeUs !== undefined ? barIndexByMs.get(Math.floor(timeUs / 1_000)) : undefined;
      if (barIndex === undefined) missing += 1;
      else drawings.push({ id: `${MARK_ID_PREFIX}${overlay.runId}:${drawings.length}`, kind, barIndex, price, color, ...(highlighted ? { lineWidth: 3 } : {}), locked: true });
      return barIndex;
    };
    for (const trade of overlay.trades) {
      const hi = matchesSelected(trade);
      const isShort = trade.side === 'short';
      const colorEntry = hi ? SELECTED_TRADE_COLOR : (isShort ? SHORT_ENTRY_COLOR : ENTRY_COLOR);
      const colorExit = hi ? SELECTED_TRADE_COLOR : EXIT_COLOR;
      const entryIdx = markIntraday(isShort ? 'arrowDown' : 'arrowUp', trade.entryTimeUs, trade.entryPrice, colorEntry, hi);
      const exitIdx = trade.reason !== 'open-at-end' ? markIntraday(isShort ? 'arrowUp' : 'arrowDown', trade.exitTimeUs, trade.exitPrice, colorExit, hi) : undefined;
      if (hi && entryIdx !== undefined && exitIdx !== undefined) {
        drawings.push({
          id: `${MARK_ID_PREFIX}${overlay.runId}:selected-link`,
          kind: 'trendline',
          startIndex: entryIdx,
          startPrice: trade.entryPrice,
          endIndex: exitIdx,
          endPrice: trade.exitPrice,
          color: SELECTED_TRADE_COLOR,
          lineWidth: 2,
          lineStyle: 'dashed',
          locked: true,
        });
      }
    }
    return { drawings, missing, refusal: null };
  }

  const barOf = new Map(chart.bars.map((bar, index) => [dayOf(bar), index]));
  const mark = (kind: 'arrowUp' | 'arrowDown', day: number, price: number, color: string, highlighted: boolean): number | undefined => {
    const barIndex = barOf.get(day);
    if (barIndex === undefined) missing += 1;
    else drawings.push({ id: `${MARK_ID_PREFIX}${overlay.runId}:${drawings.length}`, kind, barIndex, price, color, ...(highlighted ? { lineWidth: 3 } : {}), locked: true });
    return barIndex;
  };
  for (const trade of overlay.trades) {
    const hi = matchesSelected(trade);
    const isShort = trade.side === 'short';
    const colorEntry = hi ? SELECTED_TRADE_COLOR : (isShort ? SHORT_ENTRY_COLOR : ENTRY_COLOR);
    const colorExit = hi ? SELECTED_TRADE_COLOR : EXIT_COLOR;
    const entryIdx = mark(isShort ? 'arrowDown' : 'arrowUp', trade.entryDate, trade.entryPrice, colorEntry, hi);
    // A trade that is still open has a last close, and no exit.
    const exitIdx = trade.reason !== 'open-at-end' ? mark(isShort ? 'arrowUp' : 'arrowDown', trade.exitDate, trade.exitPrice, colorExit, hi) : undefined;
    if (hi && entryIdx !== undefined && exitIdx !== undefined) {
      drawings.push({
        id: `${MARK_ID_PREFIX}${overlay.runId}:selected-link`,
        kind: 'trendline',
        startIndex: entryIdx,
        startPrice: trade.entryPrice,
        endIndex: exitIdx,
        endPrice: trade.exitPrice,
        color: SELECTED_TRADE_COLOR,
        lineWidth: 2,
        lineStyle: 'dashed',
        locked: true,
      });
    }
  }
  return { drawings, missing, refusal: null };
}
