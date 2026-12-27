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

/** Formats an intraday timestamp (UTC microseconds) on the market's clock as `YYYY-MM-DD HH:MM`. */
export function dateTimeText(date: number | null, timeUs: number | undefined, utcOffsetMinutes: number): string {
  if (timeUs === undefined) return dateText(date);
  const shifted = new Date(Math.floor(timeUs / 1_000) + utcOffsetMinutes * 60_000);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${shifted.getUTCFullYear()}-${pad(shifted.getUTCMonth() + 1)}-${pad(shifted.getUTCDate())} ${pad(shifted.getUTCHours())}:${pad(shifted.getUTCMinutes())}`;
}

/** Minutes after midnight (`915`) as `15:15`. */
export function minuteText(minute: number | null): string {
  if (minute === null || !Number.isInteger(minute) || minute < 0 || minute >= 1_440) return '';
  return `${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`;
}

/** Parses `HH:MM` (24-hour market clock) to minutes after midnight; empty is `null`, invalid is `NaN`. */
export function parseMinuteInput(text: string): number | null {
  const trimmed = text.trim();
  if (!trimmed) return null;
  const match = /^(\d{1,2}):(\d{2})$/.exec(trimmed);
  if (!match) return Number.NaN;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (hours < 0 || hours > 23 || minutes < 0 || minutes > 59) return Number.NaN;
  return hours * 60 + minutes;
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
  'trailing-stop': 'Trailing stop',
  'trailing-stop-gap': 'Trailing stop, at the open',
  'breakeven-stop': 'Breakeven stop',
  'breakeven-stop-gap': 'Breakeven stop, at the open',
  'atr-stop': 'ATR stop',
  'atr-stop-gap': 'ATR stop, at the open',
  'atr-target': 'ATR target',
  'atr-target-gap': 'ATR target, at the open',
  'open-at-end': 'Still open',
  'stopped-trading': 'Stopped trading',
  'day-end': 'Day end (square off)',
};
