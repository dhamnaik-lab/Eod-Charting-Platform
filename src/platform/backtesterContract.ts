// Backtester: what crosses between the window and the engine, version 1. These are the types
// of `src-tauri-shell/src/backtester/contract.rs`, with the same names. Dates are whole
// numbers, `YYYYMMDD`.

import type { IntradayOwnRule } from '@/types/desktop';

export const BACKTEST_CONTRACT_VERSION = 1;

export const BACKTEST_EVENT_NAMES = {
  progress: 'backtest:progress',
  complete: 'backtest:complete',
  error: 'backtest:error',
} as const;

export const BACKTEST_ERROR_CODES = {
  refused: 'backtest-refused',
  databaseChanged: 'backtest-database-changed',
  savedRunNotFound: 'backtest-saved-run-not-found',
  savedRunsDamaged: 'backtest-saved-runs-damaged',
  savedRunsNewer: 'backtest-saved-runs-newer',
  /** Made here, when the desktop cannot be reached or answers something unknown. */
  bridge: 'backtest-bridge-error',
} as const;

// --- The request ---------------------------------------------------------------------------

export interface BacktestTarget {
  exchange: string;
  symbol: string;
}

export interface BacktestUniverse {
  exchange: string;
  /** Empty or omitted: every series. */
  seriesIn?: string[];
  /** Include inactive symbols (except `OLD_SYMBOL`), deduplicated by current symbol. */
  includeInactive?: boolean;
}

export interface BacktestRegimeFilter {
  benchmark: BacktestTarget;
  /** Boolean condition as `compileNativeScannerExpression` writes it. */
  expression: unknown;
}

export interface BacktestEntryFilters {
  /** Rupees. The average of close x volume over the 20 bars ending on the signal bar. */
  minAverageTurnover?: number;
  /** Market regime gate evaluated once on a benchmark symbol (F5: missing date blocks entry). */
  regime?: BacktestRegimeFilter;
  /** Optional minimum signal-bar close price in rupees (entry only). */
  minClosePrice?: number;
  /** Optional maximum signal-bar close price in rupees (entry only). */
  maxClosePrice?: number;
}

export type BacktestSignalSource =
  | { kind: 'signalRule'; rule: IntradayOwnRule }
  /** A condition as `compileNativeScannerExpression` writes it. */
  | { kind: 'expression'; expression: unknown }
  /** A native chart or candlestick pattern id (entry only). */
  | { kind: 'pattern'; id: string };

export type BacktestCostModel =
  | { kind: 'flat'; costPctPerSide: number }
  | {
    kind: 'itemized';
    brokeragePct: number;
    brokerageFlatPerOrder: number;
    brokerageCapPerOrder?: number;
    sttBuyPct: number;
    sttSellPct: number;
    exchangeTxnPct: number;
    sebiPct: number;
    stampBuyPct: number;
    gstPct: number;
    dpChargePerSell: number;
    slippagePctPerSide: number;
  };

export type BacktestTradeSide = 'long' | 'short' | 'both';
export type BacktestPositionSide = 'long' | 'short';

export interface BacktestTradeRules {
  stopLossPct?: number;
  targetPct?: number;
  maxHoldingBars?: number;
  /** 0.1 means 0.1%. */
  costPctPerSide: number;
  /** The same amount for each trade. */
  tradeAmount: number;
  /** Include dividend cash (before tax, not reinvested) in returns. Off by default. */
  includeDividends?: boolean;
  /** Optional trailing stop % below highest high seen through prior bar close (F2). */
  trailingStopPct?: number;
  /** Shared Wilder ATR period (1..=200, default 14 when any ATR mult is set). */
  atrPeriod?: number;
  /** Initial ATR stop multiplier (`entry - mult * atr[signal_bar]`). */
  atrStopMult?: number;
  /** Initial ATR target multiplier (`entry + mult * atr[signal_bar]`). */
  atrTargetMult?: number;
  /** ATR trailing stop multiplier (`highest_high - mult * atr[i]`, active next bar, F2). */
  atrTrailingMult?: number;
  /** Profit % above entry to arm breakeven stop at bar close (active next bar, F2). */
  breakevenTriggerPct?: number;
  /** Offset % from entry price when breakeven stop arms (default 0.0). */
  breakevenOffsetPct?: number;
  /** Optional itemized statutory cost model snapshot (Phase V4, F4). */
  costModel?: BacktestCostModel;
  /** Optional adverse slippage % per side usable with Flat costs too (Phase V4). */
  slippagePctPerSide?: number;
  /** Trade side mode: `'long'` (default), `'short'`, or `'both'` (Phase V6). */
  side?: BacktestTradeSide;
  /** Explicit acknowledgement required for daily NSE/BSE cash-equity shorting (decision F6). */
  allowDailyCashShort?: boolean;
}

export interface BacktestRequest {
  version: typeof BACKTEST_CONTRACT_VERSION;
  runId: string;
  targets?: BacktestTarget[];
  universe?: BacktestUniverse;
  /** Entries come from this date on. The bars before it only warm the indicators up. */
  fromDate?: number;
  toDate?: number;
  entry: BacktestSignalSource;
  exit?: BacktestSignalSource;
  shortEntry?: BacktestSignalSource;
  shortExit?: BacktestSignalSource;
  rules: BacktestTradeRules;
  filters?: BacktestEntryFilters;
  /** Missing means daily. Intraday accepts `1m` to `4h`. */
  timeFrame?: string;
  /** Minutes after midnight on the market's clock, required for intraday runs. */
  squareOffMinute?: number;
  /** Optional secondary peer symbol for multi-symbol indicators such as `ict_smt_div`. */
  secondarySymbol?: BacktestTarget;
}

/** One reason a request is refused for, and the field it is about. */
export interface BacktestRefusal {
  field: string;
  code: string;
  message: string;
}

// --- The answers ---------------------------------------------------------------------------

export interface BacktestError {
  code: string;
  message: string;
  refusals?: BacktestRefusal[];
}

export interface BacktestStarted {
  version: number;
  runId: string;
  databaseIdentity: string;
  totalSymbols: number;
  workerCount: number;
  notes: string[];
}

export interface BacktestCancelled {
  runId: string;
  cancelRequested: boolean;
  discarded: boolean;
}

export interface BacktestCapabilities {
  version: number;
  maxTargets: number;
  maxChartPatternTargets: number;
  maxBars: number;
  maxIntradayBars: number;
  maxKeptTrades: number;
  maxPageSize: number;
  maxSymbolPageSize: number;
  minTradesForRates: number;
  workerCount: number;
  signalSources: string[];
  supportsExchangeUniverse: boolean;
  supportsTurnoverFilter: boolean;
  running?: 'backtest' | 'scan';
}

export interface BacktestRates {
  winRatePct: number;
  winRateLowPct: number;
  winRateHighPct: number;
  averageWinPct: number | null;
  averageLossPct: number | null;
  expectancyPct: number;
  largestFall: number;
  profitFactor?: number | null;
  payoffRatio?: number | null;
  medianReturnPct?: number | null;
  maxWinStreak?: number;
  maxLossStreak?: number;
  sqn?: number | null;
  averageMaePct?: number | null;
  averageMfePct?: number | null;
}

export interface BacktestExitBreakdownEntry {
  reason: BacktestExitReason;
  count: number;
  winCount: number;
  totalProfit: number;
  averageReturnPct: number;
}

export interface BacktestFigures {
  closedTrades: number;
  openAtEnd: number;
  wins: number;
  losses: number;
  unchanged: number;
  entriesWithoutRange: number;
  signalsOnLastBar: number;
  signalsWhileInPosition: number;
  exitsThatWaited: number;
  waitedBars: number;
  totalProfit: number;
  averageBarsHeld: number | null;
  barsInPositionPct: number | null;
  exitBreakdown: BacktestExitBreakdownEntry[];
  /** From 30 closed trades on. */
  rates: BacktestRates | null;
  /** Says why there are no rates. */
  note?: string;
}

export interface BacktestBuyAndHold {
  entryDate: number;
  entryPrice: number;
  lastDate: number;
  lastClose: number;
  returnPct: number;
  profit: number;
}

export interface BacktestSymbolResult {
  exchange: string;
  symbol: string;
  status: 'tested' | 'noBars' | 'refused';
  message?: string;
  priceLabel: string;
  builtBars: boolean;
  /** There are older bars than the ones that were read. */
  cut: boolean;
  stoppedTrading: boolean;
  firstDate: number | null;
  lastDate: number | null;
  testBars: number;
  tradeCount: number;
  entriesUnderTurnover: number;
  entriesBlockedByRegime?: number;
  entriesOutsidePriceFilter?: number;
  entriesMissingAtr?: number;
  conflictingLongShortSignals?: number;
  entriesAfterSquareOff: number;
  unclosedDayTrades: number;
  unclosedDayValue: number;
  marketUtcOffsetMinutes?: number;
  tradesWithDividend: number;
  dividendsUnpriced: number;
  figures: BacktestFigures | null;
  buyAndHold: BacktestBuyAndHold | null;
}

export interface BacktestBuyAndHoldBaseline {
  averageReturnPct: number;
  symbolCount: number;
}

export interface BacktestSameDaysBaseline {
  tradeCount: number;
  symbolCount: number;
  averageReturnPct: number | null;
  note?: string;
}

export interface BacktestBaselines {
  buyAndHold: BacktestBuyAndHoldBaseline | null;
  sameDays: BacktestSameDaysBaseline | null;
}

interface BacktestEventBase {
  version: number;
  runId: string;
  sequence: number;
  databaseIdentity: string;
}

export interface BacktestProgressEvent extends BacktestEventBase {
  completed: number;
  total: number;
}

export interface BacktestCompleteEvent extends BacktestEventBase {
  /** The run was cancelled: its figures are those of what was finished, and no result. */
  cancelled: boolean;
  durationMs: number;
  workersUsed: number;
  priceLabel: string;
  timeFrame?: string;
  squareOffMinute?: number;
  notes: string[];
  symbols: { requested: number; tested: number; noBars: number; refused: number };
  figures: BacktestFigures;
  baselines: BacktestBaselines | null;
  entriesUnderTurnover: number;
  entriesBlockedByRegime?: number;
  entriesOutsidePriceFilter?: number;
  entriesMissingAtr?: number;
  conflictingLongShortSignals?: number;
  entriesAfterSquareOff: number;
  unclosedDayTrades: number;
  unclosedDayValue: number;
  tradesWithDividend: number;
  dividendsUnpriced: number;
  priceOnlyAverageReturnPct?: number;
  calculatedSymbols: number;
  builtSymbols: number;
  builtSymbolsExcluded: number;
  symbolsWithoutBars: number;
  cutSymbols: number;
  inactiveWithoutSeriesSkipped: number;
  stoppedTradingTrades: number;
  stoppedTradingProfit: number;
  totalProfitIfStoppedWorthless?: number;
  totalGrossProfit?: number;
  totalChargesPaid?: number;
  totalSlippageCost?: number;
  tradeCount: number;
  keptTrades: number;
  tradesCut: boolean;
}

export interface BacktestErrorEvent extends BacktestEventBase {
  code: string;
  message: string;
}

export type BacktestExitReason =
  | 'signal'
  | 'time'
  | 'stop'
  | 'stop-gap'
  | 'target'
  | 'target-gap'
  | 'trailing-stop'
  | 'trailing-stop-gap'
  | 'breakeven-stop'
  | 'breakeven-stop-gap'
  | 'atr-stop'
  | 'atr-stop-gap'
  | 'atr-target'
  | 'atr-target-gap'
  | 'open-at-end'
  | 'stopped-trading'
  | 'day-end';

export interface BacktestTrade {
  signalDate: number;
  entryDate: number;
  entryPrice: number;
  entryRawPrice: number | null;
  exitSignalDate: number | null;
  /** For a trade that is still open, the last date and the last close. */
  exitDate: number;
  exitPrice: number;
  exitRawPrice: number | null;
  /** A price inside the bar has no raw price of its own, so the raw close stands there. */
  exitRawPriceOf: 'open' | 'close';
  reason: BacktestExitReason;
  side?: BacktestPositionSide;
  barsHeld: number;
  waitedBars: number;
  /** `null` while the trade is still open. */
  returnPct: number | null;
  profit: number | null;
  dividendCash: number | null;
  dividendDuringTrade: boolean;
  signalTimeUs?: number;
  entryTimeUs?: number;
  exitTimeUs?: number;
  /** Worst adverse price excursion from entry fill while held, in percent (before costs, `<= 0`). */
  maePct?: number;
  /** Best favorable price excursion from entry fill while held, in percent (before costs, `>= 0`). */
  mfePct?: number;
}

export interface BacktestTradeRow extends BacktestTrade {
  exchange: string;
  symbol: string;
  builtBars: boolean;
}

export type BacktestTradeFilter =
  | { kind: 'all' }
  | { kind: 'wins' }
  | { kind: 'losses' }
  | { kind: 'reason'; reason: BacktestExitReason }
  | { kind: 'symbol'; exchange: string; symbol: string }
  | { kind: 'year'; year: number };

export type BacktestTradeSortBy = 'chronological' | 'returnPct' | 'profit' | 'barsHeld' | 'maePct' | 'mfePct' | 'symbol';

export interface BacktestTradePageRequest {
  runId: string;
  /** The trades of one symbol. Without it, those of the whole run. */
  target?: BacktestTarget;
  filter?: BacktestTradeFilter;
  sortBy?: BacktestTradeSortBy;
  direction?: BacktestSortDirection;
  offset: number;
  limit: number;
}

export interface BacktestTradePage {
  runId: string;
  priceLabel: string;
  total: number;
  offset: number;
  trades: BacktestTradeRow[];
  tradesCut: boolean;
  cancelled: boolean;
}

export type BacktestSymbolFilter = 'all' | 'tested' | 'notTested' | 'builtBars' | 'cut' | 'calculated';
export type BacktestSymbolSortBy = 'listOrder' | 'totalProfit' | 'closedTrades' | 'name';
export type BacktestSortDirection = 'asc' | 'desc';

export interface BacktestSymbolPageRequest {
  runId: string;
  filter?: BacktestSymbolFilter;
  sortBy?: BacktestSymbolSortBy;
  direction?: BacktestSortDirection;
  offset: number;
  limit: number;
}

export interface BacktestSymbolPage {
  runId: string;
  total: number;
  offset: number;
  symbols: BacktestSymbolResult[];
  cancelled: boolean;
}

// --- Saved runs (Phase B6) -----------------------------------------------------------------

export interface SaveBacktestRunInput {
  expectedDatabasePath: string;
  runId: string;
  name: string;
  note?: string;
  scopeText: string;
}

export interface SavedRunsDatabaseInput {
  expectedDatabasePath: string;
}

export interface OpenSavedBacktestRunInput {
  expectedDatabasePath: string;
  savedRunId: string;
}

export interface RenameSavedBacktestRunInput {
  expectedDatabasePath: string;
  savedRunId: string;
  name: string;
}

export interface DeleteSavedBacktestRunInput {
  expectedDatabasePath: string;
  savedRunId: string;
}

export interface SavedSymbolPageRequest {
  expectedDatabasePath: string;
  savedRunId: string;
  filter?: BacktestSymbolFilter;
  sortBy?: BacktestSymbolSortBy;
  direction?: BacktestSortDirection;
  offset: number;
  limit: number;
}

export interface SavedTradePageRequest {
  expectedDatabasePath: string;
  savedRunId: string;
  target?: BacktestTarget;
  filter?: BacktestTradeFilter;
  sortBy?: BacktestTradeSortBy;
  direction?: BacktestSortDirection;
  offset: number;
  limit: number;
}

export interface SavedBacktestRunSummary {
  id: string;
  name: string;
  note: string;
  savedAtUtc: string;
  scopeText: string;
  engineVersion: number;
  lastPriceDate: number | null;
  priceLabel: string;
  timeFrame?: string;
  tradeCount: number;
  savedTradesCount: number;
  savedTradesCut: boolean;
  closedTrades: number;
  totalProfit: number;
}

export interface OpenedSavedBacktestRun {
  summary: SavedBacktestRunSummary;
  request: BacktestRequest;
  complete: BacktestCompleteEvent;
  databaseHasNewerPrices: boolean;
  databaseLatestPriceDate?: number;
}

export interface SavedRunDeleted {
  savedRunId: string;
  deleted: boolean;
}

// --- Analytics (Backtester V2, Phase V1) ---------------------------------------------------

export interface BacktestCurvePoint {
  date: number;
  timeUs?: number;
  value: number;
}

export interface BacktestMonthlyProfit {
  year: number;
  month: number;
  tradeCount: number;
  totalProfit: number;
  avgReturnPct: number;
}

export interface BacktestHistogramBin {
  lowPct: number;
  highPct: number;
  count: number;
}

export interface BacktestMaeMfePoint {
  exchange: string;
  symbol: string;
  entryDate: number;
  exitDate: number;
  maePct: number;
  mfePct: number;
  returnPct: number;
  isWin: boolean;
}

export interface BacktestAnalytics {
  runId: string;
  closedTrades: number;
  isIntraday: boolean;
  equityCurve: BacktestCurvePoint[];
  drawdownCurve: BacktestCurvePoint[];
  maxDrawdown: number;
  monthlyReturns: BacktestMonthlyProfit[];
  returnHistogram: BacktestHistogramBin[];
  medianReturnPct?: number;
  maeMfePoints: BacktestMaeMfePoint[];
  maeMfeTotalCount: number;
  maeMfeSampled: boolean;
  tradesCut: boolean;
  cancelled: boolean;
}

export interface BacktestAnalyticsRequest {
  runId: string;
}

export interface SavedBacktestAnalyticsInput {
  expectedDatabasePath: string;
  savedRunId: string;
}

// --- Export & A/B Comparison (Backtester V2, Phase V2) -------------------------------------

export interface ExportBacktestInput {
  expectedDatabasePath: string;
  runId?: string;
  savedRunId?: string;
  strategyName: string;
  scopeText: string;
  suggestedFileName: string;
  outputPath?: string;
}

export interface ExportBacktestResult {
  cancelled: boolean;
  filePath?: string;
  exportedRows: number;
  tradesCut: boolean;
}

export type CompareRunRef =
  | { kind: 'saved'; savedRunId: string }
  | { kind: 'current'; runId: string };

export interface CompareBacktestRunsInput {
  expectedDatabasePath: string;
  runA: CompareRunRef;
  runB: CompareRunRef;
}

export interface CompareRunSide {
  label: string;
  runId: string;
  isSaved: boolean;
  scopeText: string;
  priceLabel: string;
  timeFrame?: string;
  squareOffMinute?: number;
  fromDate?: number;
  toDate?: number;
  includeDividends: boolean;
  tradeCount: number;
  keptTrades: number;
  tradesCut: boolean;
  figures: BacktestFigures;
  analytics: BacktestAnalytics;
}

export interface CompareDeltas {
  closedTradesDelta: number;
  totalProfitDelta: number;
  winRatePctDelta?: number;
  expectancyPctDelta?: number;
  largestFallDelta?: number;
  profitFactorDelta?: number;
  payoffRatioDelta?: number;
  medianReturnPctDelta?: number;
  sqnDelta?: number;
}

export interface BacktestComparison {
  runA: CompareRunSide;
  runB: CompareRunSide;
  deltas: CompareDeltas;
  compatibilityWarnings: string[];
}
