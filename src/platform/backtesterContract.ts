// Backtester: what crosses between the window and the engine, version 1. These are the types
// of `src-tauri-shell/src/backtester/contract.rs`, with the same names. Dates are whole
// numbers, `YYYYMMDD`.

import type { IntradayOwnRule } from '@/types/desktop';

export const BACKTEST_CONTRACT_VERSION = 1;

export const BACKTEST_EVENT_NAMES = {
  progress: 'backtest:progress',
  symbol: 'backtest:symbol',
  complete: 'backtest:complete',
  error: 'backtest:error',
} as const;

export const BACKTEST_ERROR_CODES = {
  refused: 'backtest-refused',
  databaseChanged: 'backtest-database-changed',
  /** Made here, when the desktop cannot be reached or answers something unknown. */
  bridge: 'backtest-bridge-error',
} as const;

// --- The request ---------------------------------------------------------------------------

export interface BacktestTarget {
  exchange: string;
  symbol: string;
}

export type BacktestSignalSource =
  | { kind: 'signalRule'; rule: IntradayOwnRule }
  /** A condition as `compileNativeScannerExpression` writes it. */
  | { kind: 'expression'; expression: unknown };

export interface BacktestTradeRules {
  stopLossPct?: number;
  targetPct?: number;
  maxHoldingBars?: number;
  /** 0.1 means 0.1%. */
  costPctPerSide: number;
  /** The same amount for each trade. */
  tradeAmount: number;
}

export interface BacktestRequest {
  version: typeof BACKTEST_CONTRACT_VERSION;
  runId: string;
  targets: BacktestTarget[];
  /** Entries come from this date on. The bars before it only warm the indicators up. */
  fromDate?: number;
  toDate?: number;
  entry: BacktestSignalSource;
  exit?: BacktestSignalSource;
  rules: BacktestTradeRules;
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
  maxBars: number;
  maxKeptTrades: number;
  maxPageSize: number;
  minTradesForRates: number;
  workerCount: number;
  signalSources: string[];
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
  firstDate: number | null;
  lastDate: number | null;
  testBars: number;
  tradeCount: number;
  tradesWithDividend: number;
  figures: BacktestFigures | null;
  buyAndHold: BacktestBuyAndHold | null;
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

export interface BacktestSymbolEvent extends BacktestEventBase {
  index: number;
  result: BacktestSymbolResult;
}

export interface BacktestCompleteEvent extends BacktestEventBase {
  /** The run was cancelled: its figures are those of what was finished, and no result. */
  cancelled: boolean;
  durationMs: number;
  workersUsed: number;
  priceLabel: string;
  notes: string[];
  symbols: { requested: number; tested: number; noBars: number; refused: number };
  figures: BacktestFigures;
  tradesWithDividend: number;
  calculatedSymbols: BacktestTarget[];
  builtSymbols: BacktestTarget[];
  symbolsWithoutBars: BacktestTarget[];
  cutSymbols: BacktestTarget[];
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
  | 'open-at-end';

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
  barsHeld: number;
  waitedBars: number;
  /** `null` while the trade is still open. */
  returnPct: number | null;
  profit: number | null;
  dividendDuringTrade: boolean;
}

export interface BacktestTradeRow extends BacktestTrade {
  exchange: string;
  symbol: string;
  builtBars: boolean;
}

export interface BacktestTradePageRequest {
  runId: string;
  /** The trades of one symbol. Without it, those of the whole run. */
  target?: BacktestTarget;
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
