// Backtester: the user's strategy, and the request that is made of it.
//
// A request carries everything the run needs. So a strategy keeps its own copy of a signal
// rule, with the periods in it, and does not depend on the charts that are open or on what is
// changed in the Signals window later. What cannot be sent is refused here with its reason.
// The engine checks everything again and does not trust this side.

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
  | { kind: 'formula'; formula: string; condition: string };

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
  target: BacktestTarget | null;
  fromDate: string;
  toDate: string;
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
  if (!run.target) refuse('targets', 'Open the chart of a symbol first.');
  const fromDate = date(run.fromDate, 'fromDate');
  const toDate = date(run.toDate, 'toDate');
  if (fromDate !== undefined && toDate !== undefined && fromDate > toDate) refuse('fromDate', 'The start date is after the end date.');

  if (refusals.length > 0 || !entry || !run.target) return { request: null, refusals };
  return {
    refusals: [],
    request: {
      version: BACKTEST_CONTRACT_VERSION,
      runId: run.runId,
      targets: [{ exchange: run.target.exchange, symbol: run.target.symbol }],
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
      },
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
