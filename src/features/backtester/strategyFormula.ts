// Backtester: a typed formula to the condition the engine calculates.
//
// The text is the formula language of the app: one assignment to a line, such as
//   MA = sma(close, 50)
//   BUY = close > MA and rsi(close, 14) < 40
// One of the assignments that give a yes or a no is the condition of the strategy. The engine
// takes one expression, so the names used in it are written out. Nothing is calculated here.
// The chart's formula engine is not changed: conditions are found through the native parser
// with the Backtester's extension flag enabled.

import { compileNativeScannerExpression } from '@/features/scanner/nativeScanAst';
import type { NativeExprV1 } from '@/platform/nativeScanContract';

/** Names that use names can double the text each time, so it has an end. */
const MAX_WRITTEN_OUT = 20_000;

export const BACKTEST_FORMULA_FUNCTIONS: readonly string[] = [
  'sma', 'ema', 'rsi', 'atr',
  'macd', 'macdsignal', 'macdhist',
  'bbupper', 'bbmiddle', 'bblower',
  'adx', 'plusdi', 'minusdi',
  'supertrend', 'supertrenddir',
  'stochk', 'stochd',
  'vwap', 'donchianupper', 'donchianmid', 'donchianlower', 'roc', 'obv',
  'highest', 'lowest', 'change', 'abs', 'min', 'max', 'ref',
  'crossover', 'crossunder',
  'ict_ms_bias', 'ict_bos', 'ict_choch', 'ict_mss', 'ict_cisd', 'ict_disp',
  'ict_bsl', 'ict_ssl', 'ict_eqh_level', 'ict_eql_level', 'ict_sweep', 'ict_liq_run',
  'ict_eq', 'ict_pd_zone', 'ict_ipda_high', 'ict_ipda_low', 'ict_daily_bias', 'ict_dol',
  'ict_fvg_dir', 'ict_fvg_retest', 'ict_fvg_ce', 'ict_ifvg', 'ict_bpr', 'ict_bpr_retest',
  'ict_vol_imb', 'ict_liq_void',
  'ict_ob_retest', 'ict_breaker_retest', 'ict_mitigation_retest', 'ict_rejection_retest',
  'ict_2022_signal', 'ict_turtle_soup', 'ict_po3_signal', 'ict_ote_signal',
  'ict_unicorn_signal', 'ict_mmbm_signal', 'ict_mmsm_signal',
  'ict_smt_div',
];

export const BACKTEST_FORMULA_FUNCTIONS_LIST = BACKTEST_FORMULA_FUNCTIONS.join(', ');

export const BACKTEST_FORMULA_HINT =
  `Functions: ${BACKTEST_FORMULA_FUNCTIONS_LIST}. Join conditions with and / or (&& / ||).`;

export interface BacktestFormulaChip {
  label: string;
  snippet: string;
  description: string;
}

export const BACKTEST_FORMULA_CHIPS: readonly BacktestFormulaChip[] = [
  { label: 'sma', snippet: 'sma(close, 20)', description: 'Simple moving average: sma(series, period)' },
  { label: 'ema', snippet: 'ema(close, 20)', description: 'Exponential moving average: ema(series, period)' },
  { label: 'rsi', snippet: 'rsi(close, 14)', description: 'Relative Strength Index: rsi(series, period)' },
  { label: 'atr', snippet: 'atr(14)', description: 'Wilder Average True Range: atr(period)' },
  { label: 'macd', snippet: 'macd(close, 12, 26, 9)', description: 'MACD line: macd(series, fast, slow, signal)' },
  { label: 'macdsignal', snippet: 'macdsignal(close, 12, 26, 9)', description: 'MACD signal line: macdsignal(series, fast, slow, signal)' },
  { label: 'macdhist', snippet: 'macdhist(close, 12, 26, 9)', description: 'MACD histogram: macdhist(series, fast, slow, signal)' },
  { label: 'bbupper', snippet: 'bbupper(close, 20, 2)', description: 'Bollinger upper band: bbupper(series, period, dev)' },
  { label: 'bbmiddle', snippet: 'bbmiddle(close, 20, 2)', description: 'Bollinger middle band: bbmiddle(series, period, dev)' },
  { label: 'bblower', snippet: 'bblower(close, 20, 2)', description: 'Bollinger lower band: bblower(series, period, dev)' },
  { label: 'adx', snippet: 'adx(14)', description: 'Average Directional Index: adx(period)' },
  { label: 'plusdi', snippet: 'plusdi(14)', description: '+DI directional indicator: plusdi(period)' },
  { label: 'minusdi', snippet: 'minusdi(14)', description: '-DI directional indicator: minusdi(period)' },
  { label: 'supertrend', snippet: 'supertrend(10, 3)', description: 'Supertrend value: supertrend(period, multiplier)' },
  { label: 'supertrenddir', snippet: 'supertrenddir(10, 3)', description: 'Supertrend direction (1 up, -1 down): supertrenddir(period, multiplier)' },
  { label: 'stochk', snippet: 'stochk(14, 3, 3)', description: 'Stochastic %K: stochk(period, smooth, signal)' },
  { label: 'stochd', snippet: 'stochd(14, 3, 3)', description: 'Stochastic %D: stochd(period, smooth, signal)' },
  { label: 'vwap', snippet: 'vwap()', description: 'Volume Weighted Average Price (resets per session on intraday): vwap()' },
  { label: 'donchianupper', snippet: 'donchianupper(20)', description: 'Donchian upper channel: donchianupper(period)' },
  { label: 'donchianmid', snippet: 'donchianmid(20)', description: 'Donchian middle channel: donchianmid(period)' },
  { label: 'donchianlower', snippet: 'donchianlower(20)', description: 'Donchian lower channel: donchianlower(period)' },
  { label: 'roc', snippet: 'roc(close, 12)', description: 'Rate of Change %: roc(series, period)' },
  { label: 'obv', snippet: 'obv()', description: 'On-Balance Volume: obv()' },
  { label: 'highest', snippet: 'highest(high, 20)', description: 'Highest value over lookback: highest(series, period)' },
  { label: 'lowest', snippet: 'lowest(low, 20)', description: 'Lowest value over lookback: lowest(series, period)' },
  { label: 'change', snippet: 'change(close, 1)', description: 'Bar-over-bar change: change(series[, barsBack])' },
  { label: 'abs', snippet: 'abs(close - open)', description: 'Absolute value: abs(x)' },
  { label: 'min', snippet: 'min(open, close)', description: 'Minimum of values: min(a, b, ...)' },
  { label: 'max', snippet: 'max(open, close)', description: 'Maximum of values: max(a, b, ...)' },
  { label: 'ref', snippet: 'ref(close, 1)', description: 'Prior bar value: ref(series, barsBack)' },
  { label: 'crossover', snippet: 'crossover(close, sma(close, 20))', description: 'True when A crosses above B: crossover(a, b)' },
  { label: 'crossunder', snippet: 'crossunder(close, sma(close, 20))', description: 'True when A crosses below B: crossunder(a, b)' },
  { label: 'ict_ms_bias', snippet: 'ict_ms_bias(5, 2)', description: 'ICT Market Structure bias (+1 bull, -1 bear, 0 none): ict_ms_bias(leftLen, rightLen)' },
  { label: 'ict_bos', snippet: 'ict_bos(5, 2)', description: 'ICT Break of Structure (+1 bull, -1 bear, 0 none): ict_bos(leftLen, rightLen)' },
  { label: 'ict_choch', snippet: 'ict_choch(5, 2)', description: 'ICT Change of Character (+1 bull, -1 bear, 0 none): ict_choch(leftLen, rightLen)' },
  { label: 'ict_mss', snippet: 'ict_mss(5, 2, 1.2)', description: 'ICT Market Structure Shift with displacement (+1/-1/0): ict_mss(leftLen, rightLen, atrMult)' },
  { label: 'ict_cisd', snippet: 'ict_cisd(2)', description: 'ICT Change in State of Delivery (+1/-1/0): ict_cisd(minRun)' },
  { label: 'ict_disp', snippet: 'ict_disp(14, 1.2, 0.65)', description: 'ICT Displacement bar (+1/-1/0): ict_disp(atrPeriod, atrMult, minBodyRatio)' },
  { label: 'ict_bsl', snippet: 'ict_bsl(5, 2)', description: 'ICT active Buy Side Liquidity level: ict_bsl(leftLen, rightLen)' },
  { label: 'ict_ssl', snippet: 'ict_ssl(5, 2)', description: 'ICT active Sell Side Liquidity level: ict_ssl(leftLen, rightLen)' },
  { label: 'ict_eqh_level', snippet: 'ict_eqh_level(5, 2, 0.25)', description: 'ICT Equal Highs level within ATR tolerance: ict_eqh_level(leftLen, rightLen, atrTol)' },
  { label: 'ict_eql_level', snippet: 'ict_eql_level(5, 2, 0.25)', description: 'ICT Equal Lows level within ATR tolerance: ict_eql_level(leftLen, rightLen, atrTol)' },
  { label: 'ict_sweep', snippet: 'ict_sweep(5, 2)', description: 'ICT Liquidity Sweep (+1 SSL sweep, -1 BSL sweep, 0 none): ict_sweep(leftLen, rightLen)' },
  { label: 'ict_liq_run', snippet: 'ict_liq_run(5, 2, 1.2)', description: 'ICT Liquidity Run with displacement (+1/-1/0): ict_liq_run(leftLen, rightLen, atrMult)' },
  { label: 'ict_eq', snippet: 'ict_eq(5, 2)', description: 'ICT dealing-range 50% Equilibrium price: ict_eq(leftLen, rightLen)' },
  { label: 'ict_pd_zone', snippet: 'ict_pd_zone(5, 2)', description: 'ICT Premium/Discount zone (+1 Premium, -1 Discount, 0 eq): ict_pd_zone(leftLen, rightLen)' },
  { label: 'ict_ipda_high', snippet: 'ict_ipda_high(20)', description: 'ICT rolling IPDA high over lookback bars: ict_ipda_high(lookback)' },
  { label: 'ict_ipda_low', snippet: 'ict_ipda_low(20)', description: 'ICT rolling IPDA low over lookback bars: ict_ipda_low(lookback)' },
  { label: 'ict_daily_bias', snippet: 'ict_daily_bias()', description: 'ICT prior-completed-session directional bias (+1/-1/0): ict_daily_bias()' },
  { label: 'ict_dol', snippet: 'ict_dol(5, 2)', description: 'ICT Draw on Liquidity target level: ict_dol(leftLen, rightLen)' },
  { label: 'ict_fvg_dir', snippet: 'ict_fvg_dir(0.25)', description: 'ICT Fair Value Gap formed (+1 bull, -1 bear, 0 none): ict_fvg_dir(atrMult)' },
  { label: 'ict_fvg_retest', snippet: 'ict_fvg_retest(0.25)', description: 'ICT active FVG retest (+1 bull, -1 bear, 0 none): ict_fvg_retest(atrMult)' },
  { label: 'ict_fvg_ce', snippet: 'ict_fvg_ce(0.25)', description: 'ICT latest active FVG 50% Consequent Encroachment: ict_fvg_ce(atrMult)' },
  { label: 'ict_ifvg', snippet: 'ict_ifvg(0.25)', description: 'ICT Inversion FVG flip (+1 bull, -1 bear, 0 none): ict_ifvg(atrMult)' },
  { label: 'ict_bpr', snippet: 'ict_bpr(0.25)', description: 'ICT Balanced Price Range formed (+1 bull, -1 bear, 0 none): ict_bpr(atrMult)' },
  { label: 'ict_bpr_retest', snippet: 'ict_bpr_retest(0.25)', description: 'ICT active BPR retest (+1 bull, -1 bear, 0 none): ict_bpr_retest(atrMult)' },
  { label: 'ict_vol_imb', snippet: 'ict_vol_imb()', description: 'ICT Volume Imbalance body gap (+1 bull, -1 bear, 0 none): ict_vol_imb()' },
  { label: 'ict_liq_void', snippet: 'ict_liq_void(1.2, 3)', description: 'ICT Liquidity Void streak (+1 bull, -1 bear, 0 none): ict_liq_void(atrMult, minBars)' },
  { label: 'ict_ob_retest', snippet: 'ict_ob_retest(5, 2, 1.2)', description: 'ICT active Order Block retest (+1/-1/0): ict_ob_retest(leftLen, rightLen, atrMult)' },
  { label: 'ict_breaker_retest', snippet: 'ict_breaker_retest(5, 2, 1.2)', description: 'ICT active Breaker Block retest (+1/-1/0): ict_breaker_retest(leftLen, rightLen, atrMult)' },
  { label: 'ict_mitigation_retest', snippet: 'ict_mitigation_retest(5, 2, 1.2)', description: 'ICT active Mitigation Block retest (+1/-1/0): ict_mitigation_retest(leftLen, rightLen, atrMult)' },
  { label: 'ict_rejection_retest', snippet: 'ict_rejection_retest(5, 2, 1.5)', description: 'ICT active Rejection Block retest (+1/-1/0): ict_rejection_retest(leftLen, rightLen, wickRatio)' },
  { label: 'ict_2022_signal', snippet: 'ict_2022_signal(5, 2, 1.2)', description: 'ICT 2022 sweep -> MSS -> FVG Discount/Premium entry (+1/-1/0): ict_2022_signal(leftLen, rightLen, atrMult)' },
  { label: 'ict_turtle_soup', snippet: 'ict_turtle_soup(20, 3)', description: 'ICT Turtle Soup N-bar sweep & reclaim (+1/-1/0): ict_turtle_soup(lookback, maxBars)' },
  { label: 'ict_po3_signal', snippet: 'ict_po3_signal(6)', description: 'ICT Power of Three (AMD) distribution reclaim (+1/-1/0): ict_po3_signal(accumBars)' },
  { label: 'ict_ote_signal', snippet: 'ict_ote_signal(5, 2, 0.62, 0.79)', description: 'ICT OTE Fib pullback entry (+1/-1/0): ict_ote_signal(leftLen, rightLen, fibLow, fibHigh)' },
  { label: 'ict_unicorn_signal', snippet: 'ict_unicorn_signal(5, 2, 1.2)', description: 'ICT Unicorn Breaker+FVG overlap mitigation (+1/-1/0): ict_unicorn_signal(leftLen, rightLen, atrMult)' },
  { label: 'ict_mmbm_signal', snippet: 'ict_mmbm_signal(5, 2, 4)', description: 'ICT Market Maker Buy Model entry (1/0): ict_mmbm_signal(leftLen, rightLen, htfMult)' },
  { label: 'ict_mmsm_signal', snippet: 'ict_mmsm_signal(5, 2, 4)', description: 'ICT Market Maker Sell Model entry (-1/0): ict_mmsm_signal(leftLen, rightLen, htfMult)' },
  { label: 'ict_smt_div', snippet: 'ict_smt_div(5, 2)', description: 'ICT Smart Money Technique divergence vs secondary symbol (+1 bull, -1 bear, 0 none): ict_smt_div(leftLen, rightLen)' },
];

/** Compiles a regime gate formula (bare boolean expression or `REGIME = ...` assignments). */
export function compileRegimeFormula(text: string): FormulaExpression {
  const trimmed = text.trim();
  if (!trimmed) {
    return { expression: null, refusal: 'Enter a market regime formula, such as close > sma(close, 200).' };
  }
  if (/^[A-Za-z_]\w*\s*=(?!=)/.test(trimmed)) {
    const found = formulaConditions(trimmed);
    if (found.refusal !== null) return { expression: null, refusal: found.refusal };
    return formulaExpression(trimmed, found.conditions[found.conditions.length - 1] ?? '');
  }
  const compiled = compileNativeScannerExpression(trimmed, { allowBacktesterExt: true });
  if (!compiled.expression) {
    return { expression: null, refusal: inPlainWords(compiled.errors[0] ?? '', 1) };
  }
  if (!isBooleanExpression(compiled.expression)) {
    return { expression: null, refusal: 'The regime formula must evaluate to true or false, such as close > sma(close, 200).' };
  }
  return { expression: compiled.expression, refusal: null };
}

const LOOKAHEAD_INDICATORS: ReadonlySet<string> = new Set([
  'ichimoku',
  'zigzag',
  'fractals',
  'auto_key_levels',
  'autokeylevels',
  'auto_trend',
  'autotrend',
]);

export interface FormulaConditions {
  conditions: readonly string[];
  refusal: string | null;
}
export type FormulaExpression = { expression: unknown; refusal: null } | { expression: null; refusal: string };

interface Assignment {
  name: string;
  text: string;
  line: number;
}

const stripComment = (line: string): string => line.replace(/(?:#|\/\/).*$/, '');

function parseAssignments(formula: string): { assignments: Assignment[]; refusal: string | null } {
  const rawLines = formula.replaceAll('\r', '').split('\n');
  const assignments: Assignment[] = [];
  for (let lineIndex = 0; lineIndex < rawLines.length; lineIndex += 1) {
    const lineNo = lineIndex + 1;
    const cleaned = stripComment(rawLines[lineIndex] ?? '');
    for (const part of cleaned.split(';')) {
      const trimmed = part.trim();
      if (!trimmed) continue;
      const match = /^([A-Za-z_]\w*)\s*=(?!=)\s*(.*)$/.exec(trimmed);
      if (!match) {
        return { assignments: [], refusal: `Expected an assignment like NAME = expression on line ${lineNo}.` };
      }
      const exprText = match[2]!.trim();
      if (!exprText) {
        return { assignments: [], refusal: `Missing expression after "=" on line ${lineNo}.` };
      }
      assignments.push({ name: match[1]!, text: exprText, line: lineNo });
    }
  }
  return { assignments, refusal: null };
}

function isBooleanExpression(expression: NativeExprV1): boolean {
  if (expression.kind === 'crossover' || expression.kind === 'crossunder') return true;
  if (expression.kind === 'binary') {
    return (
      expression.op === 'gt'
      || expression.op === 'gte'
      || expression.op === 'lt'
      || expression.op === 'lte'
      || expression.op === 'eq'
      || expression.op === 'neq'
      || expression.op === 'and'
      || expression.op === 'or'
    );
  }
  return false;
}

interface CompiledAssignment {
  name: string;
  line: number;
  expression: NativeExprV1 | null;
  error: string | null;
}

function compileAll(formula: string): { items: CompiledAssignment[]; refusal: string | null } {
  if (!formula.trim()) {
    return { items: [], refusal: 'Type a formula, such as BUY = crossover(close, sma(close, 50)).' };
  }
  const { assignments, refusal } = parseAssignments(formula);
  if (refusal !== null) return { items: [], refusal };
  if (assignments.length === 0) {
    return { items: [], refusal: 'Type a formula, such as BUY = crossover(close, sma(close, 50)).' };
  }

  const writtenOut = new Map<string, string>();
  const items: CompiledAssignment[] = [];
  for (const { name, text, line } of assignments) {
    const full = text.replace(/\b[A-Za-z_]\w*\b(?!\s*\()/g, (word) => writtenOut.get(word.toLowerCase()) ?? word);
    if (full.length > MAX_WRITTEN_OUT) {
      return { items: [], refusal: 'The formula is too long for a backtest.' };
    }
    writtenOut.set(name.toLowerCase(), `(${full})`);
    const compiled = compileNativeScannerExpression(full, { allowBacktesterExt: true });
    items.push({
      name,
      line,
      expression: compiled.expression ?? null,
      error: compiled.expression ? null : inPlainWords(compiled.errors[0] ?? '', line),
    });
  }
  return { items, refusal: null };
}

/** The assignments that can be the condition of a strategy, or why the formula cannot be used. */
export function formulaConditions(formula: string): FormulaConditions {
  const { items, refusal } = compileAll(formula);
  if (refusal !== null) return { conditions: [], refusal };

  const conditions: string[] = [];
  const seen = new Set<string>();
  let firstError: string | null = null;

  for (const item of items) {
    if (item.expression) {
      if (isBooleanExpression(item.expression)) {
        const key = item.name.toLowerCase();
        if (!seen.has(key)) {
          seen.add(key);
          conditions.push(item.name);
        }
      }
    } else if (firstError === null) {
      firstError = item.error;
    }
  }

  if (conditions.length > 0) return { conditions, refusal: null };
  if (firstError !== null) return { conditions: [], refusal: firstError };
  return {
    conditions: [],
    refusal: 'The formula needs a boolean assignment, such as BUY = close > sma(close, 50).',
  };
}

/** The chosen condition as the engine reads it, or why the engine cannot calculate it. */
export function formulaExpression(formula: string, condition: string): FormulaExpression {
  const { items, refusal } = compileAll(formula);
  if (refusal !== null) return { expression: null, refusal };

  const wanted = condition.toLowerCase();
  const matching = wanted ? [...items].reverse().find((item) => item.name.toLowerCase() === wanted) : undefined;
  if (matching) {
    if (matching.error !== null || !matching.expression) {
      return { expression: null, refusal: matching.error ?? 'The formula cannot be calculated in a backtest.' };
    }
    if (!isBooleanExpression(matching.expression)) {
      return { expression: null, refusal: `${matching.name} gives a number. Choose a boolean assignment.` };
    }
    return { expression: matching.expression, refusal: null };
  }

  const { conditions, refusal: condRefusal } = formulaConditions(formula);
  if (condRefusal !== null) return { expression: null, refusal: condRefusal };
  return {
    expression: null,
    refusal: condition
      ? `The formula has no condition named ${condition}.`
      : conditions.length > 0
        ? 'Choose which condition of the formula to use.'
        : 'The formula needs a boolean assignment.',
  };
}

function inPlainWords(error: string, sourceLine: number): string {
  const text = error.replace(/\s*\(line \d+, col \d+\)/g, '');
  const unknown = /^Unknown function "(\w+)"/.exec(text);
  if (unknown) {
    const fnName = unknown[1]!;
    if (LOOKAHEAD_INDICATORS.has(fnName.toLowerCase())) {
      return `${fnName} changes past values and cannot be used in a backtest. Supported functions: ${BACKTEST_FORMULA_FUNCTIONS_LIST}.`;
    }
    return `It uses ${fnName}, which a backtest cannot calculate. Supported functions: ${BACKTEST_FORMULA_FUNCTIONS_LIST}.`;
  }
  const cleaned = text.replace('by the native scanner', 'in a backtest');
  if (!cleaned) return `The formula cannot be calculated on line ${sourceLine}.`;
  return /\bline \d+\b/i.test(cleaned) ? cleaned : `${cleaned} (line ${sourceLine}).`;
}
