// Backtester: the user's strategy, and the request that is made of it.
//
// A request carries everything the run needs. So a strategy keeps its own copy of a signal
// rule, with the periods in it, and does not depend on the charts that are open or on what is
// changed in the Signals window later. What cannot be sent is refused here with its reason.
// The engine checks everything again and does not trust this side.

import { MAX_WATCHLIST_TARGETS, type BacktestScope } from './runScope';
import { formulaExpression } from './strategyFormula';
import {
  BACKTEST_CONTRACT_VERSION,
  type BacktestRefusal,
  type BacktestRequest,
  type BacktestSignalSource,
  type BacktestTarget,
  type IntradayOwnRule,
} from '@/platform';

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
  return {
    warnings,
    strategy: {
      id,
      name,
      entry: convert(request.entry, 'entry'),
      exit: request.exit ? convert(request.exit, 'exit') : null,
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
    },
  };
}

/** A typed text that is no number counts as a change of an empty field. */
export function isSameStrategy(a: BacktestStrategy, b: BacktestStrategy): boolean {
  const textOf = (strategy: BacktestStrategy) => JSON.stringify(strategy, (_key, value: unknown) => (Number.isNaN(value) ? 'not a number' : value));
  return textOf(a) === textOf(b);
}

/** What a run needs beside the strategy. Dates are those of a date field, `YYYY-MM-DD` or empty. */
export interface BacktestRunInput {
  runId: string;
  scope: BacktestScope;
  fromDate: string;
  toDate: string;
  minAverageTurnover?: number | null;
  /** `'D'` or omitted means daily; intraday accepts `1m` to `4h`. */
  timeFrame?: string;
  /** Minutes after midnight on the market's clock, required for intraday runs (E8). */
  squareOffMinute?: number | null;
}

export type BuiltRequest = { request: BacktestRequest; refusals: [] } | { request: null; refusals: BacktestRefusal[] };

/** The request of a strategy, or every reason why it cannot be run. */
export function buildBacktestRequest(strategy: BacktestStrategy, run: BacktestRunInput): BuiltRequest {
  const refusals: BacktestRefusal[] = [];
  const refuse = (field: string, message: string) => refusals.push({ field, code: 'not-ready', message });

  const source = (from: StrategySource, field: 'entry' | 'exit'): BacktestSignalSource | undefined => {
    if (from.kind === 'signalRule') {
      if (from.rule) return { kind: 'signalRule', rule: from.rule };
      refuse(`${field}.rule`, from.ruleId ? 'This signal rule cannot be used in a backtest.' : 'Choose a signal rule.');
      return undefined;
    }
    if (from.kind === 'pattern') {
      if (field === 'exit') {
        refuse('exit.id', 'A pattern can be used only as an entry, not as an exit.');
        return undefined;
      }
      if (!from.id.trim()) {
        refuse('entry.id', 'Choose a pattern.');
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

  const entry = source(strategy.entry, 'entry');
  const exit = strategy.exit ? source(strategy.exit, 'exit') : undefined;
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
  const minAverageTurnover = number(
    run.minAverageTurnover ?? null,
    'filters.minAverageTurnover',
    (value) => value > 0,
    'The minimum average turnover must be above 0.',
  );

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
    if (strategy.entry.kind === 'pattern') {
      refuse('entry.id', 'Patterns cannot be used in an intraday backtest.');
    }
    if (strategy.includeDividends) {
      refuse('rules.includeDividends', 'Dividends cannot be included in an intraday backtest.');
    }
    if (minAverageTurnover !== undefined) {
      refuse('filters.minAverageTurnover', 'The 20-bar turnover filter is only for daily backtests.');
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
      },
      ...(minAverageTurnover === undefined ? {} : { filters: { minAverageTurnover } }),
      ...(timeFrame === undefined ? {} : { timeFrame }),
      ...(squareOffMinute === undefined ? {} : { squareOffMinute }),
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
