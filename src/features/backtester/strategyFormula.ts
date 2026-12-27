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
  'highest', 'lowest', 'change', 'abs', 'min', 'max', 'ref',
  'crossover', 'crossunder',
];

export const BACKTEST_FORMULA_FUNCTIONS_LIST = BACKTEST_FORMULA_FUNCTIONS.join(', ');

export const BACKTEST_FORMULA_HINT =
  `Functions: ${BACKTEST_FORMULA_FUNCTIONS_LIST}. Join conditions with and / or (&& / ||).`;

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
