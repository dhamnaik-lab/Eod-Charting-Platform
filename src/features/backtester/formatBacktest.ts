// Backtester: the engine's numbers and dates as text. Nothing is calculated here.

import type { BacktestExitReason, BacktestRefusal } from '@/platform';

/** Stands where there is no value. */
export const NOTHING = '–';

const twoDecimals = new Intl.NumberFormat('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const oneDecimal = new Intl.NumberFormat('en-IN', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const whole = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 0 });

/** `20261225` as `2026-12-25`. */
export function dateText(date: number | null): string {
  return date === null ? NOTHING : String(date).replace(/^(\d{4})(\d{2})(\d{2})$/, '$1-$2-$3');
}

export function countText(value: number | null): string {
  return value === null ? NOTHING : whole.format(value);
}

export function priceText(value: number | null): string {
  return value === null ? NOTHING : twoDecimals.format(value);
}

export function averageText(value: number | null): string {
  return value === null ? NOTHING : oneDecimal.format(value);
}

/** Never `-0.00%`: what rounds to nothing has no sign. */
export function percentText(value: number | null): string {
  return value === null ? NOTHING : `${withoutMinusZero(twoDecimals.format(value))}%`;
}

export function moneyText(value: number | null): string {
  if (value === null) return NOTHING;
  const text = withoutMinusZero(twoDecimals.format(value));
  return text.startsWith('-') ? `-₹${text.slice(1)}` : `₹${text}`;
}

function withoutMinusZero(text: string): string {
  return text === '-0.00' ? '0.00' : text;
}

/** The engine names the place in the written-out formula, which the user does not see. */
export function inPlainWords(refusal: BacktestRefusal): BacktestRefusal {
  return refusal.code === 'max-depth' || refusal.code === 'max-nodes'
    ? { ...refusal, message: 'This formula is too long for the engine. Use fewer steps in one condition.' }
    : refusal;
}

export const EXIT_REASON_NAMES: Readonly<Record<BacktestExitReason, string>> = {
  signal: 'Exit signal',
  time: 'Maximum bars',
  stop: 'Stop',
  'stop-gap': 'Stop, at the open',
  target: 'Target',
  'target-gap': 'Target, at the open',
  'open-at-end': 'Still open',
  'stopped-trading': 'Stopped trading',
};
