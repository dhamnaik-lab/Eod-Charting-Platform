// The chart's time frame chooser (IEOD-01, phase I6; the Ranges group and the
// price step of range bars since phase I8).
//
// Design: docs/plans/2026-12-18_IST_INTRADAY_TICK_TO_EOD_DESIGN.md, sections
// 6.2 and 6.3.
//
// Pure rules only: the one saved form of a time frame, its labels, the menu
// groups, favourites, custom intervals and whether a symbol's stored data can
// build a time frame. The limits come from the time frame model of phase I2.

import type { ChartTimeframe } from '@/engine/types';
import {
  createTimeFrame,
  formatTimeFrame,
  legacyTimeFrameLetter,
  maxTimeFrameCount,
  normalizeTimeFrame,
  parseTimeFrame,
  timeFrameSource,
  type TimeFrame,
  type TimeFrameUnit,
} from '@/features/intraday/timeFrame';

/** The units a chart can show: every unit of the model since range bars are built (phase I8). */
const CHART_UNITS: ReadonlySet<TimeFrameUnit> = new Set([
  'tick', 'second', 'minute', 'hour', 'day', 'week', 'month', 'quarter', 'year', 'range',
]);

function toChartTimeframe(timeFrame: TimeFrame): ChartTimeframe | null {
  const normalized = normalizeTimeFrame(timeFrame);
  if (!CHART_UNITS.has(normalized.unit)) return null;
  return (legacyTimeFrameLetter(normalized) ?? formatTimeFrame(normalized)) as ChartTimeframe;
}

/**
 * The one saved form of a chart time frame, or `null` for anything else.
 * `1D` is `D`, `3M` is `Q`, `12M` is `Y` and `60m` is `1h`.
 */
export function normalizeChartTimeframe(value: unknown): ChartTimeframe | null {
  if (typeof value !== 'string') return null;
  const parsed = parseTimeFrame(value);
  return parsed ? toChartTimeframe(parsed) : null;
}

function timeFrameOf(timeframe: ChartTimeframe): TimeFrame {
  return parseTimeFrame(timeframe) ?? { count: 1, unit: 'day' };
}

const UNIT_WORDS: Readonly<Record<TimeFrameUnit, [string, string]>> = {
  tick: ['tick', 'ticks'],
  second: ['second', 'seconds'],
  minute: ['minute', 'minutes'],
  hour: ['hour', 'hours'],
  day: ['day', 'days'],
  week: ['week', 'weeks'],
  month: ['month', 'months'],
  quarter: ['quarter', 'quarters'],
  year: ['year', 'years'],
  range: ['range', 'ranges'],
};

/** The short text of a toolbar button: `D`, `5m`, `100t`, `3D`. */
export function chartTimeframeButtonLabel(timeframe: ChartTimeframe): string {
  return timeframe;
}

/** The words of a menu entry: `5 minutes`, `1 day`, `3 months`. */
export function chartTimeframeName(timeframe: ChartTimeframe): string {
  if (timeframe === 'Q') return '3 months';
  if (timeframe === 'Y') return '12 months';
  const { count, unit } = timeFrameOf(timeframe);
  return `${count} ${UNIT_WORDS[unit][count === 1 ? 0 : 1]}`;
}

/** The words of a tooltip. The five old buttons keep the words they had. */
export function chartTimeframeTooltip(timeframe: ChartTimeframe): string {
  switch (timeframe) {
    case 'D': return 'Daily';
    case 'W': return 'Weekly';
    case 'M': return 'Monthly';
    case 'Q': return 'Quarterly';
    case 'Y': return 'Yearly';
    default: return chartTimeframeName(timeframe);
  }
}

/** The short text beside the symbol of a tab or tile: `D`, `5m`. Null for a chart without a symbol. */
export function chartTabTimeframeLabel(tab: {
  instrument?: object | null;
  timeframe?: string;
}): string | null {
  const timeframe = tab.instrument ? normalizeChartTimeframe(tab.timeframe) : null;
  return timeframe ? chartTimeframeButtonLabel(timeframe) : null;
}

export type ChartTimeframeGroupId = 'ticks' | 'seconds' | 'minutes' | 'hours' | 'days' | 'ranges';

export interface ChartTimeframeGroup {
  id: ChartTimeframeGroupId;
  title: string;
  entries: ChartTimeframe[];
}

const BUILT_IN_GROUPS: readonly ChartTimeframeGroup[] = [
  { id: 'ticks', title: 'Ticks', entries: ['1t', '10t', '100t', '1000t'] },
  { id: 'seconds', title: 'Seconds', entries: ['1s', '5s', '10s', '15s', '30s', '45s'] },
  { id: 'minutes', title: 'Minutes', entries: ['1m', '2m', '3m', '5m', '10m', '15m', '30m', '45m'] },
  { id: 'hours', title: 'Hours', entries: ['1h', '2h', '3h', '4h'] },
  { id: 'days', title: 'Days', entries: ['D', 'W', 'M', 'Q', '6M', 'Y'] },
  { id: 'ranges', title: 'Ranges', entries: ['1r', '10r', '100r', '1000r'] },
];

const BUILT_IN_ENTRIES: ReadonlySet<string> = new Set(BUILT_IN_GROUPS.flatMap((group) => group.entries));

export function chartTimeframeGroupId(timeframe: ChartTimeframe): ChartTimeframeGroupId {
  switch (timeFrameOf(timeframe).unit) {
    case 'tick': return 'ticks';
    case 'second': return 'seconds';
    case 'minute': return 'minutes';
    case 'hour': return 'hours';
    case 'range': return 'ranges';
    default: return 'days';
  }
}

/** A sort key that puts time frames of one group in order of length. */
function lengthRank(timeframe: ChartTimeframe): number {
  const { count, unit } = timeFrameOf(timeframe);
  switch (unit) {
    case 'second': return count;
    case 'minute': return count * 60;
    case 'hour': return count * 3_600;
    case 'day': return count;
    case 'week': return count * 7;
    case 'month': return count * 31;
    case 'quarter': return 93;
    case 'year': return 372;
    default: return count;
  }
}

export function isBuiltInChartTimeframe(timeframe: ChartTimeframe): boolean {
  return BUILT_IN_ENTRIES.has(timeframe);
}

/** The menu's groups, with the user's own intervals placed in their groups by length. */
export function buildChartTimeframeGroups(customTimeframes: readonly ChartTimeframe[]): ChartTimeframeGroup[] {
  return BUILT_IN_GROUPS.map((group) => {
    const extra = customTimeframes.filter(
      (timeframe) => chartTimeframeGroupId(timeframe) === group.id && !group.entries.includes(timeframe),
    );
    if (extra.length === 0) return { ...group, entries: [...group.entries] };
    const entries = [...new Set([...group.entries, ...extra])].sort((left, right) => lengthRank(left) - lengthRank(right));
    return { ...group, entries };
  });
}

// ---------------------------------------------------------------------------
// Add custom interval
// ---------------------------------------------------------------------------

export type CustomIntervalUnit = 'tick' | 'second' | 'minute' | 'hour' | 'day' | 'week' | 'month' | 'range';

export const CUSTOM_INTERVAL_UNITS: ReadonlyArray<{ unit: CustomIntervalUnit; label: string }> = [
  { unit: 'tick', label: 'Ticks' },
  { unit: 'second', label: 'Seconds' },
  { unit: 'minute', label: 'Minutes' },
  { unit: 'hour', label: 'Hours' },
  { unit: 'day', label: 'Days' },
  { unit: 'week', label: 'Weeks' },
  { unit: 'month', label: 'Months' },
  { unit: 'range', label: 'Ranges' },
];

export type CustomIntervalResult =
  | { ok: true; timeframe: ChartTimeframe }
  | { ok: false; error: string };

/** Reads the number and unit of "Add custom interval" within the limits of the model. */
export function buildCustomChartTimeframe(countText: string, unit: CustomIntervalUnit): CustomIntervalResult {
  const max = maxTimeFrameCount(unit);
  const words = UNIT_WORDS[unit][1];
  const limits = `Type a whole number from 1 to ${max.toLocaleString('en-US')} ${words}.`;
  const text = countText.trim();
  if (!/^[0-9]{1,6}$/.test(text)) return { ok: false, error: limits };
  const timeFrame = createTimeFrame(Number(text), unit);
  if (!timeFrame) return { ok: false, error: limits };
  const timeframe = toChartTimeframe(timeFrame);
  return timeframe ? { ok: true, timeframe } : { ok: false, error: limits };
}

// ---------------------------------------------------------------------------
// What a symbol's stored data can build
// ---------------------------------------------------------------------------

/** `1t`, `1s`, `1m` or `null`, as the coverage read reports it. `undefined` while it is not known yet. */
export type FinestStoredTimeFrame = '1t' | '1s' | '1m' | null | undefined;

/** What a read reported, as one of these. */
export function finestStoredTimeFrameOf(text: string | null | undefined): '1t' | '1s' | '1m' | null {
  return text === '1t' || text === '1s' || text === '1m' ? text : null;
}

export interface ChartTimeframeAvailability {
  available: boolean;
  /** Why the entry cannot be chosen, in words for the menu. */
  reason: string | null;
}

const AVAILABLE: ChartTimeframeAvailability = { available: true, reason: null };

/**
 * Whether the symbol's stored data can build the time frame. Day and longer
 * frames are always offered. While the coverage is not known, nothing is held
 * back: the chart says so itself when it finds no data. A range time frame
 * also needs the symbol's price step; `priceStep` is `undefined` while it is
 * not known and `null` when none is stored.
 */
export function chartTimeframeAvailability(
  timeframe: ChartTimeframe,
  finest: FinestStoredTimeFrame,
  symbol: string | null,
  priceStep?: string | null,
): ChartTimeframeAvailability {
  const timeFrame = timeFrameOf(timeframe);
  const source = timeFrameSource(timeFrame);
  if (source === 'dailyFile' || finest === undefined) return AVAILABLE;
  const name = symbol ?? 'This symbol';
  const wanted = chartTimeframeName(timeframe);
  if (finest === null) {
    return {
      available: false,
      reason: `${name} has no intraday data; ${wanted} needs ${source === 'ticks' ? 'ticks' : '1-minute bars or ticks'}`,
    };
  }
  if (source === 'ticks' && finest !== '1t' && !(finest === '1s' && timeFrame.unit === 'second')) {
    const bars = finest === '1s' ? '1-second' : '1-minute';
    return { available: false, reason: `${name} has ${bars} bars; ${wanted} needs ticks` };
  }
  if (timeFrame.unit === 'range' && priceStep === null) {
    return { available: false, reason: `Set the price step of ${name} first` };
  }
  return AVAILABLE;
}

// ---------------------------------------------------------------------------
// The price step of range bars (phase I8)
// ---------------------------------------------------------------------------

/** A price step keeps as many decimals as a stored price. */
const PRICE_STEP_DECIMALS = 8;
const PRICE_STEP_TEXT = /^([0-9]{1,12})(?:\.([0-9]{1,8}))?$/;
export const PRICE_STEP_HINT = 'Type a price step above zero with up to 8 decimals, such as 0.5.';

/** A price step as a whole number of 0.00000001 units, or `null` when the text is not one. */
function priceStepUnits(text: string): bigint | null {
  const match = PRICE_STEP_TEXT.exec(text.trim());
  if (!match) return null;
  const units = BigInt(match[1]) * 10n ** BigInt(PRICE_STEP_DECIMALS)
    + BigInt((match[2] ?? '').padEnd(PRICE_STEP_DECIMALS, '0'));
  return units > 0n ? units : null;
}

function unitsToText(units: bigint): string {
  const scale = 10n ** BigInt(PRICE_STEP_DECIMALS);
  const fraction = (units % scale).toString().padStart(PRICE_STEP_DECIMALS, '0').replace(/0+$/, '');
  return fraction === '' ? (units / scale).toString() : `${units / scale}.${fraction}`;
}

export type PriceStepTextResult =
  | { ok: true; priceStep: string }
  | { ok: false; error: string };

/** Reads what was typed as a price step, in its shortest exact form: `0.50` is `0.5`. Nothing is rounded. */
export function readPriceStepText(text: string): PriceStepTextResult {
  const units = priceStepUnits(text);
  return units === null ? { ok: false, error: PRICE_STEP_HINT } : { ok: true, priceStep: unitsToText(units) };
}

/**
 * The price move that completes a bar of a range time frame: its count times
 * the price step, worked out exactly. `null` for other time frames and while
 * no step is known.
 */
export function chartRangeSizeText(timeframe: ChartTimeframe, priceStep: string | null | undefined): string | null {
  const timeFrame = timeFrameOf(timeframe);
  if (timeFrame.unit !== 'range' || typeof priceStep !== 'string') return null;
  const units = priceStepUnits(priceStep);
  return units === null ? null : unitsToText(units * BigInt(timeFrame.count));
}

// ---------------------------------------------------------------------------
// Favourites and custom intervals, kept on this PC
// ---------------------------------------------------------------------------

export const CHART_TIMEFRAME_PREFERENCES_KEY = 'eod-chart.chart-timeframes.v1';
export const CHART_TIMEFRAME_PREFERENCES_CHANGED_EVENT = 'eod-chart.chart-timeframes-changed';
/** The five buttons the header has always had (D11). A profile that never changed them keeps them. */
export const DEFAULT_FAVORITE_CHART_TIMEFRAMES: readonly ChartTimeframe[] = ['D', 'W', 'M', 'Q', 'Y'];
/** UX-10: the buttons of a new install, for intraday and daily charts alike. */
export const FIRST_RUN_FAVORITE_CHART_TIMEFRAMES: readonly ChartTimeframe[] = ['5m', '15m', '1h', 'D', 'W'];
export const MAX_CUSTOM_CHART_TIMEFRAMES = 40;

export interface ChartTimeframePreferences {
  favorites: ChartTimeframe[];
  custom: ChartTimeframe[];
  collapsedGroups: ChartTimeframeGroupId[];
}

type PreferenceStorage = Pick<Storage, 'getItem' | 'setItem'>;

function browserStorage(): PreferenceStorage | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage;
  } catch {
    return null;
  }
}

function normalizeTimeframeList(value: unknown): ChartTimeframe[] {
  if (!Array.isArray(value)) return [];
  const result: ChartTimeframe[] = [];
  for (const item of value) {
    const timeframe = normalizeChartTimeframe(item);
    if (timeframe && !result.includes(timeframe)) result.push(timeframe);
  }
  return result;
}

const GROUP_IDS: readonly ChartTimeframeGroupId[] = ['ticks', 'seconds', 'minutes', 'hours', 'days', 'ranges'];

/** Favourites in the order of the menu, so the toolbar reads from short to long. */
export function sortChartTimeframes(timeframes: readonly ChartTimeframe[]): ChartTimeframe[] {
  return [...timeframes].sort((left, right) => {
    const groupOrder = GROUP_IDS.indexOf(chartTimeframeGroupId(left)) - GROUP_IDS.indexOf(chartTimeframeGroupId(right));
    return groupOrder !== 0 ? groupOrder : lengthRank(left) - lengthRank(right);
  });
}

export function defaultChartTimeframePreferences(): ChartTimeframePreferences {
  return { favorites: [...DEFAULT_FAVORITE_CHART_TIMEFRAMES], custom: [], collapsedGroups: [] };
}

export function normalizeChartTimeframePreferences(value: unknown): ChartTimeframePreferences {
  if (typeof value !== 'object' || value === null) return defaultChartTimeframePreferences();
  const record = value as Record<string, unknown>;
  const custom = normalizeTimeframeList(record.custom)
    .filter((timeframe) => !isBuiltInChartTimeframe(timeframe))
    .slice(0, MAX_CUSTOM_CHART_TIMEFRAMES);
  // An intentional empty list of favourites is kept: the menu button stays.
  const favorites = Array.isArray(record.favorites)
    ? sortChartTimeframes(
        normalizeTimeframeList(record.favorites).filter(
          (timeframe) => isBuiltInChartTimeframe(timeframe) || custom.includes(timeframe),
        ),
      )
    : [...DEFAULT_FAVORITE_CHART_TIMEFRAMES];
  const collapsedGroups = Array.isArray(record.collapsedGroups)
    ? GROUP_IDS.filter((id) => (record.collapsedGroups as unknown[]).includes(id))
    : [];
  return { favorites, custom, collapsedGroups };
}

export function readChartTimeframePreferences(storage?: PreferenceStorage | null): ChartTimeframePreferences {
  const store = storage === undefined ? browserStorage() : storage;
  if (!store) return defaultChartTimeframePreferences();
  try {
    const raw = store.getItem(CHART_TIMEFRAME_PREFERENCES_KEY);
    return raw === null ? defaultChartTimeframePreferences() : normalizeChartTimeframePreferences(JSON.parse(raw));
  } catch {
    return defaultChartTimeframePreferences();
  }
}

export function writeChartTimeframePreferences(
  preferences: ChartTimeframePreferences,
  storage?: PreferenceStorage | null,
): ChartTimeframePreferences {
  const normalized = normalizeChartTimeframePreferences(preferences);
  const store = storage === undefined ? browserStorage() : storage;
  try {
    store?.setItem(CHART_TIMEFRAME_PREFERENCES_KEY, JSON.stringify(normalized));
    if (store && typeof window !== 'undefined') {
      window.dispatchEvent(new Event(CHART_TIMEFRAME_PREFERENCES_CHANGED_EVENT));
    }
  } catch {
    // The chooser stays usable when storage is switched off.
  }
  return normalized;
}

/** Called only for a profile that never had a database. Buttons that were chosen already are kept. */
export function seedFirstRunChartTimeframes(storage?: PreferenceStorage | null): void {
  const store = storage === undefined ? browserStorage() : storage;
  try {
    if (!store || store.getItem(CHART_TIMEFRAME_PREFERENCES_KEY) !== null) return;
  } catch {
    return;
  }
  writeChartTimeframePreferences(
    { ...defaultChartTimeframePreferences(), favorites: [...FIRST_RUN_FAVORITE_CHART_TIMEFRAMES] },
    store,
  );
}

export function toggleFavoriteChartTimeframe(
  preferences: ChartTimeframePreferences,
  timeframe: ChartTimeframe,
): ChartTimeframePreferences {
  const favorites = preferences.favorites.includes(timeframe)
    ? preferences.favorites.filter((item) => item !== timeframe)
    : sortChartTimeframes([...preferences.favorites, timeframe]);
  return { ...preferences, favorites };
}

export function addCustomChartTimeframe(
  preferences: ChartTimeframePreferences,
  timeframe: ChartTimeframe,
): ChartTimeframePreferences {
  if (isBuiltInChartTimeframe(timeframe) || preferences.custom.includes(timeframe)) return preferences;
  if (preferences.custom.length >= MAX_CUSTOM_CHART_TIMEFRAMES) return preferences;
  return { ...preferences, custom: [...preferences.custom, timeframe] };
}

/** Removing a custom interval also takes its toolbar button away. */
export function removeCustomChartTimeframe(
  preferences: ChartTimeframePreferences,
  timeframe: ChartTimeframe,
): ChartTimeframePreferences {
  return {
    ...preferences,
    custom: preferences.custom.filter((item) => item !== timeframe),
    favorites: preferences.favorites.filter((item) => item !== timeframe),
  };
}

export function toggleCollapsedChartTimeframeGroup(
  preferences: ChartTimeframePreferences,
  group: ChartTimeframeGroupId,
): ChartTimeframePreferences {
  const collapsedGroups = preferences.collapsedGroups.includes(group)
    ? preferences.collapsedGroups.filter((item) => item !== group)
    : [...preferences.collapsedGroups, group];
  return { ...preferences, collapsedGroups };
}
