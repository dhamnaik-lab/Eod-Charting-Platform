// Backtester: a typed formula to the condition the engine calculates.
//
// The text is the formula language of the app: one assignment to a line, such as
//   MA = sma(close, 50)
//   BUY = crossover(close, MA)
// One of the assignments that give a yes or a no is the condition of the strategy. The engine
// takes one expression, so the names used in it are written out. Nothing is calculated here.

import { prepareScannerFormula } from '@/modules/formulaEngine/customFormulaEngine';
import { compileNativeScannerExpression } from '@/features/scanner/nativeScanAst';

/** Names that use names can double the text each time, so it has an end. */
const MAX_WRITTEN_OUT = 20_000;

export interface FormulaConditions {
  conditions: readonly string[];
  refusal: string | null;
}
export type FormulaExpression = { expression: unknown; refusal: null } | { expression: null; refusal: string };

interface Assignment {
  name: string;
  text: string;
}

const linesOf = (formula: string): string[] =>
  formula.replaceAll('\r', '').split('\n').map((line) => line.replace(/(?:#|\/\/).*$/, ''));

/** The lines of the formula as its own parser cuts them: at each new line and semicolon. */
function assignmentsOf(formula: string): Assignment[] {
  return linesOf(formula)
    .flatMap((line) => line.split(';'))
    .flatMap((line) => {
      const match = /^\s*([A-Za-z_]\w*)\s*=(?!=)\s*(.*\S)\s*$/.exec(line);
      return match ? [{ name: match[1]!, text: match[2]! }] : [];
    });
}

/** The assignments that can be the condition of a strategy, or why the formula cannot be used. */
export function formulaConditions(formula: string): FormulaConditions {
  if (!formula.trim()) return { conditions: [], refusal: 'Type a formula, such as BUY = crossover(close, sma(close, 50)).' };
  if (linesOf(formula).some((line) => /&&|\|\|/.test(line)) || assignmentsOf(formula).some(({ text }) => /\b(?:and|or)\b/i.test(text))) {
    return { conditions: [], refusal: 'A formula cannot join conditions with "and" or "or" yet. Use one condition.' };
  }
  try {
    return { conditions: prepareScannerFormula(formula).predicates, refusal: null };
  } catch (error) {
    return { conditions: [], refusal: error instanceof Error ? error.message : 'The formula cannot be read.' };
  }
}

/** The chosen condition as the engine reads it, or why the engine cannot calculate it. */
export function formulaExpression(formula: string, condition: string): FormulaExpression {
  const { conditions, refusal } = formulaConditions(formula);
  if (refusal !== null) return { expression: null, refusal };
  const wanted = condition.toLowerCase();
  if (!conditions.some((name) => name.toLowerCase() === wanted)) {
    return { expression: null, refusal: condition ? `The formula has no condition named ${condition}.` : 'Choose which condition of the formula to use.' };
  }

  // A name stands for the line above that gave it, also when it is the name of a price.
  const writtenOut = new Map<string, string>();
  for (const { name, text } of assignmentsOf(formula)) {
    const full = text.replace(/\b[A-Za-z_]\w*\b(?!\s*\()/g, (word) => writtenOut.get(word.toLowerCase()) ?? word);
    if (full.length > MAX_WRITTEN_OUT) return { expression: null, refusal: 'The formula is too long for a backtest.' };
    writtenOut.set(name.toLowerCase(), `(${full})`);
  }
  const { expression, errors } = compileNativeScannerExpression(writtenOut.get(wanted) ?? '');
  return expression ? { expression, refusal: null } : { expression: null, refusal: inPlainWords(errors[0] ?? '') };
}

/** The places in these texts count in the written-out formula, which the user does not see. */
function inPlainWords(error: string): string {
  const text = error.replace(/\s*\(line \d+, col \d+\)/g, '');
  const unknown = /^Unknown function "(\w+)"/.exec(text);
  if (unknown) return `It uses ${unknown[1]}. A backtest cannot calculate that yet: only sma, ema, rsi, ref, crossover and crossunder.`;
  if (text.startsWith('ref() with a computed series')) return 'ref() can only look back at a price, such as ref(close, 1), and not at an indicator yet.';
  return text.replace('by the native scanner', 'in a backtest') || 'The formula cannot be calculated in a backtest.';
}
