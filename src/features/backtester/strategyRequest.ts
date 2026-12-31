// Backtester: the user's strategy, and the request that is made of it.
//
// A request carries everything the run needs. So a strategy keeps its own copy of a signal
// rule, with the periods in it, and does not depend on the charts that are open or on what is
// changed in the Signals window later. What cannot be sent is refused here with its reason.
// The engine checks everything again and does not trust this side.

import { MAX_WATCHLIST_TARGETS, type BacktestScope } from './runScope';
import { compileRegimeFormula, formulaExpression } from './strategyFormula';
import {
  BACKTEST_CONTRACT_VERSION,
  type BacktestCostModel,
  type BacktestEntryFilters,
  type BacktestRefusal,
  type BacktestRegimeFilter,
  type BacktestRequest,
  type BacktestSignalSource,
  type BacktestTarget,
  type BacktestTradeSide,
  type IntradayOwnRule,
} from '@/platform';

export type BacktestCostPreset = 'flat' | 'nseDelivery' | 'nseIntraday' | 'custom';
export type BacktestItemizedCostModel = Extract<BacktestCostModel, { kind: 'itemized' }>;

/**
 * Editable India statutory rate snapshots (decision F4).
 * Copied into `request.rules.costModel` on run/save so saved runs stay reproducible.
 */
export const INDIA_COST_PRESETS: Readonly<Record<'nseDelivery' | 'nseIntraday', BacktestItemizedCostModel>> = {
  nseDelivery: {
    kind: 'itemized',
    brokeragePct: 0,
    brokerageFlatPerOrder: 0,
    sttBuyPct: 0.1,
    sttSellPct: 0.1,
    exchangeTxnPct: 0.00297,
    sebiPct: 0.0001,
    stampBuyPct: 0.015,
    gstPct: 18,
    dpChargePerSell: 15.93,
    slippagePctPerSide: 0,
  },
  nseIntraday: {
    kind: 'itemized',
    brokeragePct: 0.03,
    brokerageFlatPerOrder: 0,
    brokerageCapPerOrder: 20,
    sttBuyPct: 0,
    sttSellPct: 0.025,
    exchangeTxnPct: 0.00297,
    sebiPct: 0.0001,
    stampBuyPct: 0.003,
    gstPct: 18,
    dpChargePerSell: 0,
    slippagePctPerSide: 0,
  },
};

export type StrategySource =
  /** `rule` is the strategy's own copy. It is `null` until a rule is chosen that can be used. */
  | { kind: 'signalRule'; ruleId: string; rule: IntradayOwnRule | null }
  | { kind: 'formula'; formula: string; condition: string }
  | { kind: 'pattern'; id: string };

/** Numbers are as typed: `null` is an empty field, `NaN` is a text that is no number. */
export interface BacktestStrategy {
  id: string;
  name: string;
  entry: StrategySource;
  /** Without one, a trade ends at the stop, the target or the maximum number of bars. */
  exit: StrategySource | null;
  stopLossPct: number | null;
  targetPct: number | null;
  maxHoldingBars: number | null;
  costPctPerSide: number | null;
  tradeAmount: number | null;
  /** Include dividend cash (before tax) in returns. Off by default (E7). */
  includeDividends?: boolean;
  /** Optional Phase V3 dynamic stop / target rules (F2: ratchet at close, active next bar). */
  trailingStopPct?: number | null;
  atrPeriod?: number | null;
  atrStopMult?: number | null;
  atrTargetMult?: number | null;
  atrTrailingMult?: number | null;
  breakevenTriggerPct?: number | null;
  breakevenOffsetPct?: number | null;
  /** Optional Phase V4 cost preset / itemized statutory snapshot & slippage (F4). */
  costPreset?: BacktestCostPreset;
  costModel?: BacktestCostModel | null;
  slippagePctPerSide?: number | null;
  /** Optional Phase V6 short-selling controls (F6). */
  side?: BacktestTradeSide;
  shortEntry?: StrategySource | null;
  shortExit?: StrategySource | null;
  allowDailyCashShort?: boolean;
}

/** Decisions D4 and D5 of the plan. */
export const DEFAULT_COST_PCT_PER_SIDE = 0.1;
export const DEFAULT_TRADE_AMOUNT = 100_000;

export function newStrategy(id: string): BacktestStrategy {
  return {
    id,
    name: '',
    entry: { kind: 'signalRule', ruleId: '', rule: null },
    exit: null,
    stopLossPct: null,
    targetPct: null,
    maxHoldingBars: null,
    costPctPerSide: DEFAULT_COST_PCT_PER_SIDE,
    tradeAmount: DEFAULT_TRADE_AMOUNT,
    includeDividends: false,
    trailingStopPct: null,
    atrPeriod: null,
    atrStopMult: null,
    atrTargetMult: null,
    atrTrailingMult: null,
    breakevenTriggerPct: null,
    breakevenOffsetPct: null,
    costPreset: 'flat',
    costModel: null,
    slippagePctPerSide: null,
    side: 'long',
    shortEntry: null,
    shortExit: null,
    allowDailyCashShort: false,
  };
}

/**
 * Reconstructs an unsaved strategy from a saved run's request where possible (Phase B6).
 * Compiled expression ASTs cannot always be turned back into original formula text, so a clear
 * note is returned when an entry or exit came from a formula.
 */
export function strategyFromRequest(
  request: BacktestRequest,
  id: string,
  name = '',
): { strategy: BacktestStrategy; warnings: string[] } {
  const warnings: string[] = [];
  const convert = (source: BacktestSignalSource, label: 'entry' | 'exit'): StrategySource => {
    if (source.kind === 'signalRule') {
      return { kind: 'signalRule', ruleId: source.rule.id, rule: source.rule };
    }
    if (source.kind === 'pattern') {
      return { kind: 'pattern', id: source.id };
    }
    warnings.push(`The ${label} formula text cannot be restored from a saved run; re-enter the formula to edit or re-run it.`);
    return { kind: 'formula', formula: '', condition: '' };
  };
  const isShortOnlyWithShortEntry = request.rules.side === 'short' && Boolean(request.shortEntry);
  return {
    warnings,
    strategy: {
      id,
      name,
      entry: isShortOnlyWithShortEntry
        ? { kind: 'signalRule', ruleId: '', rule: null }
        : convert(request.entry, 'entry'),
      exit: request.exit ? convert(request.exit, 'exit') : null,
      shortEntry: request.shortEntry ? convert(request.shortEntry, 'entry') : null,
      shortExit: request.shortExit ? convert(request.shortExit, 'exit') : null,
      side: request.rules.side ?? 'long',
      allowDailyCashShort: request.rules.allowDailyCashShort === true,
      stopLossPct: request.rules.stopLossPct ?? null,
      targetPct: request.rules.targetPct ?? null,
      maxHoldingBars: request.rules.maxHoldingBars ?? null,
      costPctPerSide: request.rules.costPctPerSide,
      tradeAmount: request.rules.tradeAmount,
      includeDividends: request.rules.includeDividends === true,
      trailingStopPct: request.rules.trailingStopPct ?? null,
      atrPeriod: request.rules.atrPeriod ?? null,
      atrStopMult: request.rules.atrStopMult ?? null,
      atrTargetMult: request.rules.atrTargetMult ?? null,
      atrTrailingMult: request.rules.atrTrailingMult ?? null,
      breakevenTriggerPct: request.rules.breakevenTriggerPct ?? null,
      breakevenOffsetPct: request.rules.breakevenOffsetPct ?? null,
      costPreset: request.rules.costModel?.kind === 'itemized' ? 'custom' : 'flat',
      costModel: request.rules.costModel ?? null,
      slippagePctPerSide: request.rules.costModel?.kind === 'itemized'
        ? request.rules.costModel.slippagePctPerSide
        : request.rules.slippagePctPerSide ?? null,
    },
  };
}

/** A typed text that is no number counts as a change of an empty field. */
export function isSameStrategy(a: BacktestStrategy, b: BacktestStrategy): boolean {
  const textOf = (strategy: BacktestStrategy) => JSON.stringify(strategy, (_key, value: unknown) => (Number.isNaN(value) ? 'not a number' : value));
  return textOf(a) === textOf(b);
}

export interface BacktestStarterTemplate {
  id: string;
  name: string;
  description: string;
  create: (id: string) => BacktestStrategy;
}

/** Built-in daily starter templates (loaded as unsaved drafts; never overwrite saved strategies). */
export const BACKTEST_STARTER_TEMPLATES: readonly BacktestStarterTemplate[] = [
  {
    id: 'sma-50-200-golden-cross',
    name: 'SMA 50/200 Golden Cross',
    description: 'Buy when SMA(50) crosses above SMA(200); sell on death cross.',
    create: (id) => ({
      ...newStrategy(id),
      name: 'SMA 50/200 Golden Cross',
      entry: {
        kind: 'formula',
        formula: 'FAST = sma(close, 50)\nSLOW = sma(close, 200)\nBUY = crossover(FAST, SLOW)',
        condition: 'BUY',
      },
      exit: {
        kind: 'formula',
        formula: 'FAST = sma(close, 50)\nSLOW = sma(close, 200)\nSELL = crossunder(FAST, SLOW)',
        condition: 'SELL',
      },
    }),
  },
  {
    id: 'rsi-14-mean-reversion',
    name: 'RSI(14) Mean Reversion',
    description: 'Buy when RSI(14) crosses below 30; sell when RSI(14) crosses above 70.',
    create: (id) => ({
      ...newStrategy(id),
      name: 'RSI(14) Mean Reversion',
      entry: {
        kind: 'formula',
        formula: 'R = rsi(close, 14)\nBUY = crossunder(R, 30)',
        condition: 'BUY',
      },
      exit: {
        kind: 'formula',
        formula: 'R = rsi(close, 14)\nSELL = crossover(R, 70)',
        condition: 'SELL',
      },
    }),
  },
  {
    id: 'macd-crossover-trend',
    name: 'MACD Crossover + Trend',
    description: 'Buy when MACD crosses above signal above SMA(200); sell on crossunder.',
    create: (id) => ({
      ...newStrategy(id),
      name: 'MACD Crossover + Trend',
      entry: {
        kind: 'formula',
        formula: 'M = macd(close, 12, 26, 9)\nS = macdsignal(close, 12, 26, 9)\nBUY = crossover(M, S) and close > sma(close, 200)',
        condition: 'BUY',
      },
      exit: {
        kind: 'formula',
        formula: 'M = macd(close, 12, 26, 9)\nS = macdsignal(close, 12, 26, 9)\nSELL = crossunder(M, S)',
        condition: 'SELL',
      },
    }),
  },
  {
    id: 'supertrend-10-3-pullback',
    name: 'Supertrend(10, 3) Pullback',
    description: 'Buy in uptrend (direction == 1) above SMA(50); sell on downtrend flip.',
    create: (id) => ({
      ...newStrategy(id),
      name: 'Supertrend(10, 3) Pullback',
      entry: {
        kind: 'formula',
        formula: 'DIR = supertrenddir(10, 3)\nBUY = DIR == 1 and close > sma(close, 50)',
        condition: 'BUY',
      },
      exit: {
        kind: 'formula',
        formula: 'DIR = supertrenddir(10, 3)\nSELL = DIR == -1',
        condition: 'SELL',
      },
    }),
  },
  {
    id: 'bollinger-lower-bounce',
    name: 'Bollinger Lower Bounce',
    description: 'Buy when close crosses back above bblower(20, 2); sell above bbmiddle(20, 2).',
    create: (id) => ({
      ...newStrategy(id),
      name: 'Bollinger Lower Bounce',
      entry: {
        kind: 'formula',
        formula: 'LOWB = bblower(close, 20, 2)\nBUY = crossover(close, LOWB)',
        condition: 'BUY',
      },
      exit: {
        kind: 'formula',
        formula: 'MID = bbmiddle(close, 20, 2)\nSELL = crossover(close, MID)',
        condition: 'SELL',
      },
    }),
  },
  {
    id: 'intraday-vwap-reclaim',
    name: 'Intraday VWAP Reclaim',
    description: 'Buy when close crosses back above session VWAP; exit on crossunder.',
    create: (id) => ({
      ...newStrategy(id),
      name: 'Intraday VWAP Reclaim',
      entry: {
        kind: 'formula',
        formula: 'BUY = crossover(close, vwap())',
        condition: 'BUY',
      },
      exit: {
        kind: 'formula',
        formula: 'SELL = crossunder(close, vwap())',
        condition: 'SELL',
      },
    }),
  },
  {
    id: 'ict-turtle-soup-20',
    name: 'ICT Turtle Soup (20-Bar Sweep & Reclaim)',
    description: 'Buy when low sweeps below the prior 20-bar low and closes back above it bullishly; sell on prior 20-bar high sweep and reclaim.',
    create: (id) => ({
      ...newStrategy(id),
      name: 'ICT Turtle Soup (20-Bar Sweep & Reclaim)',
      entry: {
        kind: 'formula',
        formula: 'PREV_LOW = ref(lowest(low, 20), 1)\nBUY = low < PREV_LOW and close > PREV_LOW and close > open',
        condition: 'BUY',
      },
      exit: {
        kind: 'formula',
        formula: 'PREV_HIGH = ref(highest(high, 20), 1)\nSELL = high > PREV_HIGH and close < PREV_HIGH',
        condition: 'SELL',
      },
    }),
  },
  {
    id: 'ict-displacement-momentum',
    name: 'ICT Displacement Momentum',
    description: 'Buy on a bullish displacement candle (body >= 1.5x ATR and >= 65% of range) above SMA(50); sell when close crosses under EMA(20).',
    create: (id) => ({
      ...newStrategy(id),
      name: 'ICT Displacement Momentum',
      entry: {
        kind: 'formula',
        formula: 'BODY = abs(close - open)\nRNG = high - low\nBUY = close > open and BODY >= atr(14) * 1.5 and BODY >= RNG * 0.65 and close > sma(close, 50)',
        condition: 'BUY',
      },
      exit: {
        kind: 'formula',
        formula: 'SELL = crossunder(close, ema(close, 20))',
        condition: 'SELL',
      },
    }),
  },
  {
    id: 'ict-3bar-fvg-impulse',
    name: 'ICT 3-Bar FVG Impulse',
    description: 'Buy when a bullish 3-bar Fair Value Gap exceeds 0.25x ATR(14) above EMA(50); sell when close breaks below the low 2 bars back.',
    create: (id) => ({
      ...newStrategy(id),
      name: 'ICT 3-Bar FVG Impulse',
      entry: {
        kind: 'formula',
        formula: 'GAP = low - ref(high, 2)\nBUY = GAP > atr(14) * 0.25 and close > open and close > ema(close, 50)',
        condition: 'BUY',
      },
      exit: {
        kind: 'formula',
        formula: 'SELL = close < ref(low, 2)',
        condition: 'SELL',
      },
    }),
  },
  {
    id: 'ict-ipda-20-60-discount-reclaim',
    name: 'ICT IPDA 20/60 Discount Reclaim',
    description: 'Buy in the discount half of the 20-bar range on close crossover EMA(9); sell at the 20-bar range high.',
    create: (id) => ({
      ...newStrategy(id),
      name: 'ICT IPDA 20/60 Discount Reclaim',
      entry: {
        kind: 'formula',
        formula: 'HI20 = highest(high, 20)\nLO20 = lowest(low, 20)\nEQ20 = (HI20 + LO20) / 2\nBUY = close < EQ20 and crossover(close, ema(close, 9))',
        condition: 'BUY',
      },
      exit: {
        kind: 'formula',
        formula: 'HI20 = highest(high, 20)\nSELL = close >= HI20',
        condition: 'SELL',
      },
    }),
  },
  {
    id: 'ict-model-2022',
    name: 'ICT 2022 Model',
    description: 'Liquidity sweep, displacement MSS, and Discount/Premium FVG retest (ATR 1.5x stop / 3.0x target).',
    create: (id) => ({
      ...newStrategy(id),
      name: 'ICT 2022 Model',
      side: 'long',
      entry: {
        kind: 'formula',
        formula: 'BUY = ict_2022_signal(5, 2, 1.2) == 1',
        condition: 'BUY',
      },
      exit: {
        kind: 'formula',
        formula: 'SELL = ict_mss(5, 2, 1.2) == -1 or ict_sweep(5, 2) == -1',
        condition: 'SELL',
      },
      shortEntry: {
        kind: 'formula',
        formula: 'SHORT = ict_2022_signal(5, 2, 1.2) == -1',
        condition: 'SHORT',
      },
      shortExit: {
        kind: 'formula',
        formula: 'COVER = ict_mss(5, 2, 1.2) == 1 or ict_sweep(5, 2) == 1',
        condition: 'COVER',
      },
      atrPeriod: 14,
      atrStopMult: 1.5,
      atrTargetMult: 3.0,
    }),
  },
  {
    id: 'ict-turtle-soup-model',
    name: 'ICT Turtle Soup (Model)',
    description: '20-bar liquidity sweep and reclaim within 3 bars (ATR 1.5x stop / 2.5x target).',
    create: (id) => ({
      ...newStrategy(id),
      name: 'ICT Turtle Soup (Model)',
      side: 'long',
      entry: {
        kind: 'formula',
        formula: 'BUY = ict_turtle_soup(20, 3) == 1',
        condition: 'BUY',
      },
      exit: {
        kind: 'formula',
        formula: 'SELL = ict_turtle_soup(20, 3) == -1 or close >= ict_eq(5, 2)',
        condition: 'SELL',
      },
      shortEntry: {
        kind: 'formula',
        formula: 'SHORT = ict_turtle_soup(20, 3) == -1',
        condition: 'SHORT',
      },
      shortExit: {
        kind: 'formula',
        formula: 'COVER = ict_turtle_soup(20, 3) == 1 or close <= ict_eq(5, 2)',
        condition: 'COVER',
      },
      atrPeriod: 14,
      atrStopMult: 1.5,
      atrTargetMult: 2.5,
    }),
  },
  {
    id: 'ict-power-of-three',
    name: 'ICT Power of Three (PO3 / AMD)',
    description: 'Accumulation range sweep and distribution reclaim (ATR 1.5x stop / 3.0x target).',
    create: (id) => ({
      ...newStrategy(id),
      name: 'ICT Power of Three (PO3 / AMD)',
      side: 'long',
      entry: {
        kind: 'formula',
        formula: 'BUY = ict_po3_signal(6) == 1',
        condition: 'BUY',
      },
      exit: {
        kind: 'formula',
        formula: 'SELL = ict_po3_signal(6) == -1 or ict_sweep(5, 2) == -1',
        condition: 'SELL',
      },
      shortEntry: {
        kind: 'formula',
        formula: 'SHORT = ict_po3_signal(6) == -1',
        condition: 'SHORT',
      },
      shortExit: {
        kind: 'formula',
        formula: 'COVER = ict_po3_signal(6) == 1 or ict_sweep(5, 2) == 1',
        condition: 'COVER',
      },
      atrPeriod: 14,
      atrStopMult: 1.5,
      atrTargetMult: 3.0,
    }),
  },
  {
    id: 'ict-ote-pullback',
    name: 'ICT Optimal Trade Entry (OTE)',
    description: 'Displacement BOS/CHoCH pullback into 62%–79% Fib zone (ATR 1.5x stop / 3.0x target).',
    create: (id) => ({
      ...newStrategy(id),
      name: 'ICT Optimal Trade Entry (OTE)',
      side: 'long',
      entry: {
        kind: 'formula',
        formula: 'BUY = ict_ote_signal(5, 2, 0.62, 0.79) == 1',
        condition: 'BUY',
      },
      exit: {
        kind: 'formula',
        formula: 'SELL = ict_ote_signal(5, 2, 0.62, 0.79) == -1 or ict_choch(5, 2) == -1',
        condition: 'SELL',
      },
      shortEntry: {
        kind: 'formula',
        formula: 'SHORT = ict_ote_signal(5, 2, 0.62, 0.79) == -1',
        condition: 'SHORT',
      },
      shortExit: {
        kind: 'formula',
        formula: 'COVER = ict_ote_signal(5, 2, 0.62, 0.79) == 1 or ict_choch(5, 2) == 1',
        condition: 'COVER',
      },
      atrPeriod: 14,
      atrStopMult: 1.5,
      atrTargetMult: 3.0,
    }),
  },
  {
    id: 'ict-unicorn-model',
    name: 'ICT Unicorn (Breaker + FVG)',
    description: 'First mitigation into an active Breaker Block overlapping an active FVG (ATR 1.5x / 3.0x).',
    create: (id) => ({
      ...newStrategy(id),
      name: 'ICT Unicorn (Breaker + FVG)',
      side: 'long',
      entry: {
        kind: 'formula',
        formula: 'BUY = ict_unicorn_signal(5, 2, 1.2) == 1',
        condition: 'BUY',
      },
      exit: {
        kind: 'formula',
        formula: 'SELL = ict_unicorn_signal(5, 2, 1.2) == -1 or ict_mss(5, 2, 1.2) == -1',
        condition: 'SELL',
      },
      shortEntry: {
        kind: 'formula',
        formula: 'SHORT = ict_unicorn_signal(5, 2, 1.2) == -1',
        condition: 'SHORT',
      },
      shortExit: {
        kind: 'formula',
        formula: 'COVER = ict_unicorn_signal(5, 2, 1.2) == 1 or ict_mss(5, 2, 1.2) == 1',
        condition: 'COVER',
      },
      atrPeriod: 14,
      atrStopMult: 1.5,
      atrTargetMult: 3.0,
    }),
  },
  {
    id: 'ict-mmbm',
    name: 'ICT Market Maker Buy Model (MMBM)',
    description: 'Closed HTF Discount arrival, Smart Money Reversal, and buy-curve FVG/OB retest.',
    create: (id) => ({
      ...newStrategy(id),
      name: 'ICT Market Maker Buy Model (MMBM)',
      side: 'long',
      entry: {
        kind: 'formula',
        formula: 'BUY = ict_mmbm_signal(5, 2, 4) == 1',
        condition: 'BUY',
      },
      exit: {
        kind: 'formula',
        formula: 'SELL = ict_mmsm_signal(5, 2, 4) == -1 or ict_cisd(2) == -1',
        condition: 'SELL',
      },
      atrPeriod: 14,
      atrStopMult: 1.5,
      atrTargetMult: 3.0,
      breakevenTriggerPct: 1.5,
    }),
  },
  {
    id: 'ict-mmsm',
    name: 'ICT Market Maker Sell Model (MMSM)',
    description: 'Closed HTF Premium arrival, Smart Money Reversal, and sell-curve FVG/OB retest (intraday / short-enabled).',
    create: (id) => ({
      ...newStrategy(id),
      name: 'ICT Market Maker Sell Model (MMSM)',
      side: 'short',
      allowDailyCashShort: false,
      shortEntry: {
        kind: 'formula',
        formula: 'SHORT = ict_mmsm_signal(5, 2, 4) == -1',
        condition: 'SHORT',
      },
      shortExit: {
        kind: 'formula',
        formula: 'COVER = ict_mmbm_signal(5, 2, 4) == 1 or ict_cisd(2) == 1',
        condition: 'COVER',
      },
      atrPeriod: 14,
      atrStopMult: 1.5,
      atrTargetMult: 3.0,
      breakevenTriggerPct: 1.5,
    }),
  },
];

/** What a run needs beside the strategy. Dates are those of a date field, `YYYY-MM-DD` or empty. */
export interface BacktestRunInput {
  runId: string;
  scope: BacktestScope;
  fromDate: string;
  toDate: string;
  minAverageTurnover?: number | null;
  minClosePrice?: number | null;
  maxClosePrice?: number | null;
  regimeEnabled?: boolean;
  regimeExchange?: string;
  regimeSymbol?: string;
  regimeFormula?: string;
  /** `'D'` or omitted means daily; intraday accepts `1m` to `4h`. */
  timeFrame?: string;
  /** Minutes after midnight on the market's clock, required for intraday runs (E8). */
  squareOffMinute?: number | null;
  /** Optional secondary peer symbol exchange for multi-symbol indicators (e.g. `ict_smt_div`). */
  secondaryExchange?: string;
  /** Optional secondary peer symbol ticker for multi-symbol indicators (e.g. `ict_smt_div`). */
  secondarySymbol?: string;
}

export type BuiltRequest = { request: BacktestRequest; refusals: [] } | { request: null; refusals: BacktestRefusal[] };

/** The request of a strategy, or every reason why it cannot be run. */
export function buildBacktestRequest(strategy: BacktestStrategy, run: BacktestRunInput): BuiltRequest {
  const refusals: BacktestRefusal[] = [];
  const refuse = (field: string, message: string) => refusals.push({ field, code: 'not-ready', message });

  const source = (from: StrategySource, field: 'entry' | 'exit' | 'shortEntry' | 'shortExit'): BacktestSignalSource | undefined => {
    if (from.kind === 'signalRule') {
      if (from.rule) return { kind: 'signalRule', rule: from.rule };
      refuse(`${field}.rule`, from.ruleId ? 'This signal rule cannot be used in a backtest.' : 'Choose a signal rule.');
      return undefined;
    }
    if (from.kind === 'pattern') {
      if (field === 'exit' || field === 'shortExit') {
        refuse(`${field}.id`, 'A pattern can be used only as an entry, not as an exit.');
        return undefined;
      }
      if (!from.id.trim()) {
        refuse(`${field}.id`, 'Choose a pattern.');
        return undefined;
      }
      return { kind: 'pattern', id: from.id.trim() };
    }
    const { expression, refusal } = formulaExpression(from.formula, from.condition);
    if (refusal === null) return { kind: 'expression', expression };
    refuse(`${field}.expression`, refusal);
    return undefined;
  };
  const number = (value: number | null, field: string, fits: (value: number) => boolean, reason: string): number | undefined => {
    if (value === null) return undefined;
    if (Number.isFinite(value) && fits(value)) return value;
    refuse(field, Number.isFinite(value) ? reason : 'This is not a number.');
    return undefined;
  };
  const needed = (value: number | null, field: string, fits: (value: number) => boolean, reason: string): number => {
    if (value === null) refuse(field, 'Enter a number.');
    return number(value, field, fits, reason) ?? 0;
  };
  const date = (text: string, field: 'fromDate' | 'toDate'): number | undefined => {
    if (!text) return undefined;
    if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return Number(text.replaceAll('-', ''));
    refuse(field, 'This is not a date.');
    return undefined;
  };

  const side: BacktestTradeSide = strategy.side ?? 'long';
  let entry: BacktestSignalSource | undefined;
  let exit: BacktestSignalSource | undefined;
  let shortEntry: BacktestSignalSource | undefined;
  if (side === 'short') {
    if (strategy.shortEntry) {
      shortEntry = source(strategy.shortEntry, 'shortEntry');
      entry = shortEntry;
    } else if (strategy.entry.kind === 'signalRule' && !strategy.entry.ruleId && strategy.entry.rule === null) {
      refuse('shortEntry', 'Enter a short entry rule when running Short only.');
    } else {
      entry = source(strategy.entry, 'entry');
    }
  } else {
    entry = source(strategy.entry, 'entry');
    exit = strategy.exit ? source(strategy.exit, 'exit') : undefined;
    shortEntry = side === 'long'
      ? undefined
      : strategy.shortEntry
        ? source(strategy.shortEntry, 'shortEntry')
        : (refuse('shortEntry', 'Enter a short entry rule when running Long & Short.'), undefined);
  }
  const shortExit = side !== 'long' && strategy.shortExit ? source(strategy.shortExit, 'shortExit') : undefined;
  const stopLossPct = number(strategy.stopLossPct, 'rules.stopLossPct', (value) => value > 0 && value < 100, 'The stop must be above 0% and below 100%.');
  const targetPct = number(strategy.targetPct, 'rules.targetPct', (value) => value > 0, 'The target must be above 0%.');
  const maxHoldingBars = number(strategy.maxHoldingBars, 'rules.maxHoldingBars', (value) => Number.isInteger(value) && value >= 1 && value <= 0xffff_ffff, 'The maximum number of bars must be a whole number, 1 or more.');
  const costPctPerSide = needed(strategy.costPctPerSide, 'rules.costPctPerSide', (value) => value >= 0 && value < 100, 'The cost must be 0% or more, and below 100%.');
  const tradeAmount = needed(strategy.tradeAmount, 'rules.tradeAmount', (value) => value > 0, 'The amount for each trade must be above 0.');
  const trailingStopPct = number(strategy.trailingStopPct ?? null, 'rules.trailingStopPct', (value) => value > 0 && value < 100, 'The trailing stop must be above 0% and below 100%.');
  const atrPeriod = number(strategy.atrPeriod ?? null, 'rules.atrPeriod', (value) => Number.isInteger(value) && value >= 1 && value <= 200, 'The ATR period must be between 1 and 200.');
  const atrStopMult = number(strategy.atrStopMult ?? null, 'rules.atrStopMult', (value) => value > 0, 'The ATR stop multiplier must be above 0.');
  const atrTargetMult = number(strategy.atrTargetMult ?? null, 'rules.atrTargetMult', (value) => value > 0, 'The ATR target multiplier must be above 0.');
  const atrTrailingMult = number(strategy.atrTrailingMult ?? null, 'rules.atrTrailingMult', (value) => value > 0, 'The ATR trailing multiplier must be above 0.');
  const breakevenTriggerPct = number(strategy.breakevenTriggerPct ?? null, 'rules.breakevenTriggerPct', (value) => value > 0, 'The breakeven trigger must be above 0%.');
  const breakevenOffsetPct = number(strategy.breakevenOffsetPct ?? null, 'rules.breakevenOffsetPct', (value) => value > -100 && value < 100, 'The breakeven offset must be between -100% and 100%.');
  if (breakevenOffsetPct !== undefined && breakevenTriggerPct !== undefined && breakevenOffsetPct >= breakevenTriggerPct) {
    refuse('rules.breakevenOffsetPct', 'The breakeven offset must be below the breakeven trigger.');
  }
  const slippagePctPerSide = number(
    strategy.slippagePctPerSide ?? null,
    'rules.slippagePctPerSide',
    (value) => value >= 0 && value < 50,
    'Slippage must be 0% or more, and below 50%.',
  );
  let costModel: BacktestCostModel | undefined;
  if (strategy.costModel?.kind === 'itemized') {
    const m = strategy.costModel;
    const validPct = (value: number, field: string, label: string) =>
      number(value, field, (v) => v >= 0 && v < 100, `${label} must be 0% or more, and below 100%.`) ?? 0;
    const validNonNeg = (value: number, field: string, label: string) =>
      number(value, field, (v) => v >= 0, `${label} must be 0 or more.`) ?? 0;
    const cap = m.brokerageCapPerOrder === undefined
      ? undefined
      : number(m.brokerageCapPerOrder, 'rules.costModel.brokerageCapPerOrder', (v) => v >= 0, 'Brokerage cap per order must be 0 or more.');
    const slip = number(
      strategy.slippagePctPerSide ?? m.slippagePctPerSide,
      'rules.costModel.slippagePctPerSide',
      (v) => v >= 0 && v < 50,
      'Slippage must be 0% or more, and below 50%.',
    ) ?? 0;
    costModel = {
      kind: 'itemized',
      brokeragePct: validPct(m.brokeragePct, 'rules.costModel.brokeragePct', 'Brokerage %'),
      brokerageFlatPerOrder: validNonNeg(m.brokerageFlatPerOrder, 'rules.costModel.brokerageFlatPerOrder', 'Flat brokerage per order'),
      ...(cap === undefined ? {} : { brokerageCapPerOrder: cap }),
      sttBuyPct: validPct(m.sttBuyPct, 'rules.costModel.sttBuyPct', 'Buy STT %'),
      sttSellPct: validPct(m.sttSellPct, 'rules.costModel.sttSellPct', 'Sell STT %'),
      exchangeTxnPct: validPct(m.exchangeTxnPct, 'rules.costModel.exchangeTxnPct', 'Exchange txn %'),
      sebiPct: validPct(m.sebiPct, 'rules.costModel.sebiPct', 'SEBI %'),
      stampBuyPct: validPct(m.stampBuyPct, 'rules.costModel.stampBuyPct', 'Stamp duty %'),
      gstPct: validPct(m.gstPct, 'rules.costModel.gstPct', 'GST %'),
      dpChargePerSell: validNonNeg(m.dpChargePerSell, 'rules.costModel.dpChargePerSell', 'DP charge per sell'),
      slippagePctPerSide: slip,
    };
  }
  const minAverageTurnover = number(
    run.minAverageTurnover ?? null,
    'filters.minAverageTurnover',
    (value) => value > 0,
    'The minimum average turnover must be above 0.',
  );
  const minClosePrice = number(
    run.minClosePrice ?? null,
    'filters.minClosePrice',
    (value) => value > 0,
    'The minimum close price must be above 0.',
  );
  const maxClosePrice = number(
    run.maxClosePrice ?? null,
    'filters.maxClosePrice',
    (value) => value > 0,
    'The maximum close price must be above 0.',
  );
  if (minClosePrice !== undefined && maxClosePrice !== undefined && maxClosePrice < minClosePrice) {
    refuse('filters.maxClosePrice', 'The maximum close price must be at least the minimum close price.');
  }
  let regime: BacktestRegimeFilter | undefined;
  if (run.regimeEnabled) {
    const benchExchange = (run.regimeExchange ?? '').trim().toUpperCase();
    const benchSymbol = (run.regimeSymbol ?? '').trim().toUpperCase();
    if (!benchExchange || !benchSymbol) {
      refuse('filters.regime.benchmark', 'Enter the benchmark exchange and symbol for the market regime filter.');
    }
    const compiledRegime = compileRegimeFormula(run.regimeFormula ?? '');
    if (compiledRegime.refusal !== null) {
      refuse('filters.regime.expression', compiledRegime.refusal);
    } else if (benchExchange && benchSymbol) {
      regime = {
        benchmark: { exchange: benchExchange, symbol: benchSymbol },
        expression: compiledRegime.expression,
      };
    }
  }
  const filters: BacktestEntryFilters | undefined = (
    minAverageTurnover !== undefined
    || minClosePrice !== undefined
    || maxClosePrice !== undefined
    || regime !== undefined
  )
    ? {
      ...(minAverageTurnover === undefined ? {} : { minAverageTurnover }),
      ...(minClosePrice === undefined ? {} : { minClosePrice }),
      ...(maxClosePrice === undefined ? {} : { maxClosePrice }),
      ...(regime === undefined ? {} : { regime }),
    }
    : undefined;

  let targets: BacktestTarget[] | undefined;
  let universe: BacktestRequest['universe'];
  if (run.scope.kind === 'chart') {
    if (!run.scope.target) refuse('targets', 'Open the chart of a symbol first.');
    else targets = [{ exchange: run.scope.target.exchange, symbol: run.scope.target.symbol }];
  } else if (run.scope.kind === 'watchlists') {
    if (run.scope.watchlistIds.length === 0) {
      refuse('targets', 'Choose at least one watchlist.');
    } else if (run.scope.targets.length === 0) {
      refuse('targets', 'The chosen watchlists hold no symbols.');
    } else if (run.scope.targets.length > MAX_WATCHLIST_TARGETS) {
      refuse(
        'targets',
        `The chosen watchlists hold ${run.scope.targets.length.toLocaleString('en-IN')} symbols. At most ${MAX_WATCHLIST_TARGETS.toLocaleString('en-IN')} symbols can be run from watchlists.`,
      );
    } else {
      targets = run.scope.targets.map(({ exchange, symbol }) => ({ exchange, symbol }));
    }
  } else {
    const exchange = run.scope.exchange.trim();
    if (!exchange) {
      refuse('universe.exchange', 'Choose an exchange.');
    } else {
      const seriesIn = run.scope.seriesIn && run.scope.seriesIn.length > 0 ? [...run.scope.seriesIn] : undefined;
      universe = {
        exchange,
        ...(seriesIn ? { seriesIn } : {}),
        ...(run.scope.includeInactive ? { includeInactive: true } : {}),
      };
    }
  }

  const fromDate = date(run.fromDate, 'fromDate');
  const toDate = date(run.toDate, 'toDate');
  if (fromDate !== undefined && toDate !== undefined && fromDate > toDate) refuse('fromDate', 'The start date is after the end date.');

  const rawTimeFrame = run.timeFrame?.trim() ?? '';
  const isIntraday = rawTimeFrame.length > 0 && rawTimeFrame !== 'D' && rawTimeFrame !== '1D';
  let timeFrame: string | undefined;
  let squareOffMinute: number | undefined;
  if (isIntraday) {
    timeFrame = rawTimeFrame;
    const sq = run.squareOffMinute;
    if (sq === null || sq === undefined) {
      refuse('squareOffMinute', 'Enter a square off time (HH:MM on the market clock) for an intraday backtest.');
    } else if (!Number.isInteger(sq) || sq < 0 || sq >= 1_440) {
      refuse('squareOffMinute', 'Square off time must be HH:MM between 00:00 and 23:59.');
    } else {
      squareOffMinute = sq;
    }
    if (run.scope.kind === 'exchange') {
      refuse('universe.exchange', 'An intraday backtest runs only on chosen symbols, not on a whole exchange.');
    }
    if (side !== 'short' && strategy.entry.kind === 'pattern') {
      refuse('entry.id', 'Patterns cannot be used in an intraday backtest.');
    }
    if (side !== 'long' && strategy.shortEntry?.kind === 'pattern') {
      refuse('shortEntry.id', 'Patterns cannot be used in an intraday backtest.');
    }
    if (side === 'short' && !strategy.shortEntry && strategy.entry.kind === 'pattern') {
      refuse('entry.id', 'Patterns cannot be used in an intraday backtest.');
    }
    if (strategy.includeDividends) {
      refuse('rules.includeDividends', 'Dividends cannot be included in an intraday backtest.');
    }
    if (minAverageTurnover !== undefined) {
      refuse('filters.minAverageTurnover', 'The 20-bar turnover filter is only for daily backtests.');
    }
  }

  if (side !== 'long' && !isIntraday) {
    const isIndiaCash = (run.scope.kind === 'exchange' && ['NSE', 'BSE'].includes(run.scope.exchange.trim().toUpperCase()))
      || (run.scope.kind === 'chart' && run.scope.target !== null && ['NSE', 'BSE'].includes(run.scope.target.exchange.toUpperCase()))
      || (run.scope.kind === 'watchlists' && run.scope.targets.some((t) => ['NSE', 'BSE'].includes(t.exchange.toUpperCase())));
    if (isIndiaCash && !strategy.allowDailyCashShort) {
      refuse(
        'rules.allowDailyCashShort',
        'Daily shorting of NSE/BSE cash equities is blocked by default. Use an intraday timeframe or acknowledge theoretical/F&O proxy shorting.',
      );
    }
  }

  const rawSecondaryExchange = (run.secondaryExchange ?? '').trim().toUpperCase();
  const rawSecondarySymbol = (run.secondarySymbol ?? '').trim().toUpperCase();
  let secondarySymbol: BacktestTarget | undefined;
  if (rawSecondaryExchange || rawSecondarySymbol) {
    if (!rawSecondaryExchange || !rawSecondarySymbol) {
      refuse('secondarySymbol', 'Enter both exchange and symbol for the secondary peer symbol.');
    } else {
      secondarySymbol = { exchange: rawSecondaryExchange, symbol: rawSecondarySymbol };
    }
  }

  if (refusals.length > 0 || !entry || (!targets && !universe)) return { request: null, refusals };
  return {
    refusals: [],
    request: {
      version: BACKTEST_CONTRACT_VERSION,
      runId: run.runId,
      ...(targets ? { targets } : {}),
      ...(universe ? { universe } : {}),
      ...(fromDate === undefined ? {} : { fromDate }),
      ...(toDate === undefined ? {} : { toDate }),
      entry,
      ...(exit ? { exit } : {}),
      ...(shortEntry ? { shortEntry } : {}),
      ...(shortExit ? { shortExit } : {}),
      rules: {
        ...(stopLossPct === undefined ? {} : { stopLossPct }),
        ...(targetPct === undefined ? {} : { targetPct }),
        ...(maxHoldingBars === undefined ? {} : { maxHoldingBars }),
        costPctPerSide,
        tradeAmount,
        ...(strategy.includeDividends ? { includeDividends: true } : {}),
        ...(trailingStopPct === undefined ? {} : { trailingStopPct }),
        ...(atrPeriod === undefined ? {} : { atrPeriod }),
        ...(atrStopMult === undefined ? {} : { atrStopMult }),
        ...(atrTargetMult === undefined ? {} : { atrTargetMult }),
        ...(atrTrailingMult === undefined ? {} : { atrTrailingMult }),
        ...(breakevenTriggerPct === undefined ? {} : { breakevenTriggerPct }),
        ...(breakevenOffsetPct === undefined ? {} : { breakevenOffsetPct }),
        ...(costModel === undefined ? {} : { costModel }),
        ...(costModel === undefined && slippagePctPerSide !== undefined && slippagePctPerSide > 0
          ? { slippagePctPerSide }
          : {}),
        ...(side === 'long' ? {} : { side }),
        ...(side !== 'long' && strategy.allowDailyCashShort ? { allowDailyCashShort: true } : {}),
      },
      ...(filters === undefined ? {} : { filters }),
      ...(timeFrame === undefined ? {} : { timeFrame }),
      ...(squareOffMinute === undefined ? {} : { squareOffMinute }),
      ...(secondarySymbol === undefined ? {} : { secondarySymbol }),
    },
  };
}

/** A typed number. Commas may group its digits, as in 1,00,000. */
export function parseTypedNumber(text: string): number | null {
  const typed = text.trim();
  if (!typed) return null;
  const grouped = /^[1-9]\d{0,2}(?:,\d{2,3})*,\d{3}(?:\.\d+)?$/.test(typed);
  const plain = grouped ? typed.replaceAll(',', '') : typed;
  return /^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(plain) ? Number(plain) : Number.NaN;
}
