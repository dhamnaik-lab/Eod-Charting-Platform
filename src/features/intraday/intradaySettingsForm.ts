// What the Intraday settings dialog shows and sends (IEOD-01, phase I6).
//
// Design: docs/plans/2026-12-18_IST_INTRADAY_TICK_TO_EOD_DESIGN.md, section 5.
// The dialog itself only draws; the choices, their words and the checks live
// here so that they can be tested without a screen.

import type {
  IntradaySettingsResult,
  IntradaySettingsValues,
  SaveIntradaySettingsInput,
  SaveIntradaySettingsResult,
} from '@/platform';
import {
  formatUtcOffset,
  MAX_UTC_OFFSET_MINUTES,
  MIN_UTC_OFFSET_MINUTES,
  parseUtcOffset,
  UTC_OFFSET_STEP_MINUTES,
  type ChartClock,
  type Weekday,
} from '@/features/intraday/intradaySettings';
import { checkIntradaySettingsValues } from '@/features/intraday/intradaySettingsValues';

export interface Choice<T extends string> {
  value: T;
  label: string;
}

export const FILTERING_CHOICES: ReadonlyArray<Choice<IntradaySettingsValues['filtering']>> = [
  { value: 'show24Hours', label: 'Show 24 hours' },
  { value: 'daySessionOnly', label: 'Show day session only' },
  { value: 'nightSessionOnly', label: 'Show night session only' },
  { value: 'dayAndNightSessions', label: 'Show day and night session only' },
];

export const DAILY_BARS_USE_CHOICES: ReadonlyArray<Choice<IntradaySettingsValues['dailyBarsUse']>> = [
  { value: 'exchangeTime', label: "Exchange time: midnight to midnight on the market's clock" },
  { value: 'localTime', label: "Local time: midnight to midnight on this PC's clock" },
  { value: 'sessionTimes', label: 'Day and night session times' },
];

export const DAILY_CHARTS_READ_CHOICES: ReadonlyArray<Choice<IntradaySettingsValues['dailyChartsRead']>> = [
  { value: 'dailyFileWhenPresent', label: 'The daily file when the symbol has one' },
  { value: 'alwaysIntraday', label: 'Always bars built from intraday data' },
];

export const BAR_TIME_SHOWS_CHOICES: ReadonlyArray<Choice<IntradaySettingsValues['barTimeShows']>> = [
  { value: 'start', label: 'The start of the bar' },
  { value: 'end', label: 'The end of the bar' },
];

export const WEEKDAY_CHOICES: ReadonlyArray<Choice<Weekday>> = [
  { value: 'monday', label: 'Monday' },
  { value: 'tuesday', label: 'Tuesday' },
  { value: 'wednesday', label: 'Wednesday' },
  { value: 'thursday', label: 'Thursday' },
  { value: 'friday', label: 'Friday' },
  { value: 'saturday', label: 'Saturday' },
  { value: 'sunday', label: 'Sunday' },
];

/** `UTC`, `UTC+05:30`, `UTC-05:00`. */
export function utcOffsetLabel(minutes: number): string {
  return minutes === 0 ? 'UTC' : `UTC${formatUtcOffset(minutes)}`;
}

/** Every offset a market time zone can have: -12:00 to +14:00 in steps of 15 minutes. */
export function utcOffsetChoices(): Array<Choice<string>> {
  const choices: Array<Choice<string>> = [];
  for (let minutes = MIN_UTC_OFFSET_MINUTES; minutes <= MAX_UTC_OFFSET_MINUTES; minutes += UTC_OFFSET_STEP_MINUTES) {
    choices.push({ value: formatUtcOffset(minutes), label: utcOffsetLabel(minutes) });
  }
  return choices;
}

/** Whose settings the dialog shows: the database's, or one exchange name's own copy. */
export type IntradaySettingsScope =
  | { kind: 'database' }
  | { kind: 'exchange'; name: string };

/** The exchange name as it is stored: trimmed and in capitals. Empty when nothing was typed. */
export function normalizeExchangeName(name: string): string {
  return name.trim().toUpperCase();
}

/** The exchange a read or a save names; null for the database's settings. */
export function scopeExchange(scope: IntradaySettingsScope): string | null {
  return scope.kind === 'exchange' ? normalizeExchangeName(scope.name) : null;
}

/** One line under the scope choice: where the settings on screen come from. */
export function settingsSourceText(scope: IntradaySettingsScope, result: IntradaySettingsResult | null): string {
  if (scope.kind === 'database') {
    if (result?.source === 'default') {
      return 'Nothing is saved yet. These are the settings a new database starts with.';
    }
    return 'These settings apply to every symbol in this database, except those of an exchange name with its own settings.';
  }
  const name = normalizeExchangeName(scope.name);
  if (!name) return 'Type or choose the exchange name.';
  if (result?.source === 'exchange') {
    return `${name} has its own settings. They replace the database's settings for its symbols.`;
  }
  return `${name} uses the database's settings. Saving here gives ${name} its own copy.`;
}

export type SaveInputCheck =
  | { ok: true; input: SaveIntradaySettingsInput }
  | { ok: false; message: string };

/** What a press of Save sends, or why it cannot be sent. */
export function buildSaveInput(scope: IntradaySettingsScope, values: IntradaySettingsValues): SaveInputCheck {
  const exchange = scopeExchange(scope);
  if (scope.kind === 'exchange' && !exchange) {
    return { ok: false, message: 'Type or choose the exchange name these settings are for.' };
  }
  const checked = checkIntradaySettingsValues(values);
  if (!checked.ok) return { ok: false, message: checked.message };
  return { ok: true, input: { version: 1, exchange, settings: { ...values } } };
}

const VALUE_FIELDS: ReadonlyArray<keyof IntradaySettingsValues> = [
  'filtering', 'filterWeekends', 'daySessionStart', 'daySessionEnd', 'nightSessionStart', 'nightSessionEnd',
  'dailyBarsUse', 'firstDayOfWeek', 'marketTimeZone', 'dailyChartsRead', 'barTimeShows',
];

/**
 * Whether a press of Save has anything to store. Unchanged settings are not
 * written again, because a save also looks over the daily files built from
 * intraday data, and because saving a new database's untouched settings would
 * fix its market time zone before the first import can set it. An exchange
 * name without its own copy is always saved: that is how it gets one.
 */
export function settingsNeedSaving(
  scope: IntradaySettingsScope,
  loaded: IntradaySettingsResult | null,
  values: IntradaySettingsValues,
): boolean {
  if (!loaded) return true;
  if (scope.kind === 'exchange' && loaded.source !== 'exchange') return true;
  return VALUE_FIELDS.some((field) => values[field] !== loaded.settings[field]);
}

/** What "Use the database's settings" sends for an exchange name. */
export function buildRemoveCopyInput(scope: IntradaySettingsScope): SaveInputCheck {
  const exchange = scopeExchange(scope);
  if (!exchange) return { ok: false, message: 'Choose the exchange name first.' };
  return { ok: true, input: { version: 1, exchange, settings: null } };
}

function countText(count: number, one: string, many: string): string {
  return `${count.toLocaleString('en-US')} ${count === 1 ? one : many}`;
}

/** What the dialog says after a save. */
export function saveResultLines(result: SaveIntradaySettingsResult): string[] {
  const lines = ['The settings are saved. Open intraday charts read their bars again.'];
  if (result.dailyFilesBuilt > 0) {
    lines.push(`${countText(result.dailyFilesBuilt, 'daily file was', 'daily files were')} built from intraday data.`);
  }
  if (result.dailyFilesRemoved > 0) {
    lines.push(`${countText(result.dailyFilesRemoved, 'built daily file was', 'built daily files were')} removed.`);
  }
  if (result.dailyFilesPending) {
    lines.push(`The daily files built from intraday data could not be refreshed now: ${result.dailyFilesPending}`);
  }
  return lines;
}

/** The chart clock as the dialog holds it: the choice, and the text of a typed offset. */
export interface ChartClockForm {
  kind: ChartClock['kind'];
  offsetText: string;
}

export function chartClockToForm(clock: ChartClock): ChartClockForm {
  return clock.kind === 'offset'
    ? { kind: 'offset', offsetText: formatUtcOffset(clock.minutes) }
    : { kind: clock.kind, offsetText: '' };
}

export type ChartClockCheck = { ok: true; clock: ChartClock } | { ok: false; message: string };

export function chartClockFromForm(form: ChartClockForm): ChartClockCheck {
  if (form.kind !== 'offset') return { ok: true, clock: { kind: form.kind } };
  const minutes = parseUtcOffset(form.offsetText.trim());
  if (minutes === null) {
    return {
      ok: false,
      message: 'The chart clock offset must be an offset from UTC in steps of 15 minutes, such as +05:30 or -05:00.',
    };
  }
  return { ok: true, clock: { kind: 'offset', minutes } };
}

/** The four chart clock choices, with the offset each one means right now. */
export function chartClockChoices(
  marketTimeZone: string,
  pcUtcOffsetMinutes: number,
): Array<Choice<ChartClock['kind']>> {
  const market = parseUtcOffset(marketTimeZone);
  return [
    { value: 'pcLocal', label: `This PC's local time (${utcOffsetLabel(pcUtcOffsetMinutes)} now)` },
    { value: 'market', label: market === null ? "The market's clock" : `The market's clock (${utcOffsetLabel(market)})` },
    { value: 'utc', label: 'UTC' },
    { value: 'offset', label: 'Another offset from UTC...' },
  ];
}
