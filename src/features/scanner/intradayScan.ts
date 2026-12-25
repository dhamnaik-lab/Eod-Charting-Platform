// The intraday scan as the Scanner window words it (scanner roadmap, part 7b).
//
// Pure rules: which settings there are, the request they stand for, and the
// texts of times, skipped symbols and rules. The backend decides every match
// (`intraday_scan*.rs`, `live_scan.rs`). No market is named, and bar times are
// written in the market time zone of the Intraday settings.

import { CANDLESTICK_PATTERN_DEFINITIONS, type PatternCategory } from '@/engine/candlestick/definitions';
import { buildChartTimeframeGroups } from '@/features/charts/chartTimeFrameMenu';
import { formatUtcOffset } from '@/features/intraday/intradaySettings';
import { createTimeFrame, formatTimeFrame, normalizeTimeFrame, parseTimeFrame } from '@/features/intraday/timeFrame';
import { intradayDisplayDate } from '@/features/intraday/intradayChartView';
import { isOwnIntradayRule, MAX_OWN_RULES, type OwnIntradayRule } from '@/features/scanner/ownSignalRules';
import type { GroupedScanWarnings, ScanWarningGroup } from '@/features/scanner/scanWarnings';
import { toCandlestickScannerId } from '@/plugins/scanner/candlestickScanners';
import { ACTIVE_CUSTOM_SIGNAL_SCANNER_ID, signalScannerDefinitions } from '@/plugins/scanner/signalScanners';
import type {
  InstrumentKey,
  IntradayScanExchange,
  IntradayScanInput,
  IntradayScanMatch,
  IntradayScanNote,
  IntradayScanSkip,
  IntradayScanTarget,
  IntradayScanTimeFrame,
  IntradaySkipReason,
} from '@/platform';

export interface IntradayRuleInfo {
  id: string;
  label: string;
  hint: string;
}

/** The rules of `intraday_scan_rules.rs`, in its order. */
export const INTRADAY_SCAN_RULES: readonly IntradayRuleInfo[] = [
  { id: 'intraday_opening_range_high', label: 'Opening range high', hint: 'A bar closes above the first minutes of the day, and the close before did not.' },
  { id: 'intraday_opening_range_low', label: 'Opening range low', hint: 'A bar closes below the first minutes of the day, and the close before did not.' },
  { id: 'intraday_vwap_cross_up', label: 'VWAP cross up', hint: "A bar closes above the day's VWAP, and the close before did not." },
  { id: 'intraday_vwap_cross_down', label: 'VWAP cross down', hint: "A bar closes below the day's VWAP, and the close before did not." },
  { id: 'intraday_previous_day_high', label: 'Previous day high', hint: "A bar closes above the last finished day's high, and the close before did not." },
  { id: 'intraday_previous_day_low', label: 'Previous day low', hint: "A bar closes below the last finished day's low, and the close before did not." },
  { id: 'intraday_day_high', label: 'Day high', hint: 'The high of a bar goes above every earlier bar of the day.' },
  { id: 'intraday_day_low', label: 'Day low', hint: 'The low of a bar goes below every earlier bar of the day.' },
  { id: 'intraday_volume_spike', label: 'Volume spike', hint: 'A bar trades more than a multiple of the average of the bars before it, on the same day.' },
];

export interface IntradayCandleInfo extends IntradayRuleInfo {
  category: PatternCategory;
  /** It matches a few times a day on every symbol. */
  frequent: boolean;
}

/** On stored 5-minute bars these four gave about 70 percent of all candle matches. */
const FREQUENT_CANDLES: ReadonlySet<string> = new Set([
  'spinning_top_white', 'spinning_top_black', 'long_lower_shadow_bullish', 'long_upper_shadow_bearish',
]);

/** The candle patterns of the chart and of the daily Scanner, in their order. All start switched off. */
export const INTRADAY_CANDLE_RULES: readonly IntradayCandleInfo[] = CANDLESTICK_PATTERN_DEFINITIONS.map((pattern) => ({
  id: toCandlestickScannerId(pattern.id),
  label: pattern.name,
  hint: pattern.tooltip,
  category: pattern.category,
  frequent: FREQUENT_CANDLES.has(pattern.id),
}));

const SIGNAL_HINTS: Readonly<Record<string, string>> = {
  signal_golden_cross: 'EMA 20 goes above SMA 50. The level is the price of SMA 50.',
  signal_death_cross: 'EMA 20 goes below SMA 50. The level is the price of SMA 50.',
  signal_rsi_oversold_bounce: 'RSI 14 goes back above 30.',
  signal_rsi_overbought_drop: 'RSI 14 goes back below 70.',
};

/** The ready-made signals of the daily Scanner, in its order. All start switched off. */
export const INTRADAY_SIGNAL_RULES: readonly IntradayRuleInfo[] = signalScannerDefinitions
  .filter(({ id }) => id !== ACTIVE_CUSTOM_SIGNAL_SCANNER_ID)
  .map(({ id, name, logicText }) => ({ id, label: name, hint: SIGNAL_HINTS[id] ?? logicText }));

const ALL_RULES: readonly IntradayRuleInfo[] = [...INTRADAY_SCAN_RULES, ...INTRADAY_CANDLE_RULES, ...INTRADAY_SIGNAL_RULES];
const ALL_RULE_IDS: readonly string[] = ALL_RULES.map((rule) => rule.id);

const RULE_LABELS: ReadonlyMap<string, string> = new Map([
  ...ALL_RULES.map((rule) => [rule.id, rule.label] as const),
  // What the backend files a note about every candle pattern under.
  ['candle_patterns', 'Candles'],
]);

/** The name of a rule. A match, a note and an alert of an own rule bring it with them. */
export function intradayRuleLabel(ruleId: string, ownLabel?: string): string {
  return ownLabel ?? RULE_LABELS.get(ruleId) ?? (isOwnIntradayRule(ruleId) ? 'Own signal rule' : ruleId);
}

/**
 * The known rules among these, each once and in the order of the lists, so the same choice is always saved the same
 * way. Every own rule stays, after them: when settings are read at the start, the own rules are not there yet.
 */
export function knownIntradayRules(ruleIds: readonly unknown[]): string[] {
  return [
    ...ALL_RULE_IDS.filter((id) => ruleIds.includes(id)),
    ...[...new Set(ruleIds.filter(isOwnIntradayRule))].sort(compareText),
  ];
}

export interface NumberLimits {
  min: number;
  max: number;
}

/** The limits the backend checks (`RuleSettings::validate`, `MAX_WITHIN_BARS` and `MAX_INTRADAY_SCAN_MINUTES`). */
export const INTRADAY_SCAN_LIMITS = {
  minutes: { min: 1, max: 240 },
  openingRangeMinutes: { min: 1, max: 240 },
  volumeFactorPercent: { min: 110, max: 10_000 },
  volumeAverageBars: { min: 2, max: 100 },
  withinBars: { min: 1, max: 288 },
} as const satisfies Record<string, NumberLimits>;

/** The time frame of bars of this many minutes, in the one form the app saves. Null outside the limits. */
export function intradayScanTimeFrameOf(minutes: number): IntradayScanTimeFrame | null {
  const timeFrame = isWithinLimits(minutes, INTRADAY_SCAN_LIMITS.minutes) ? createTimeFrame(minutes, 'minute') : null;
  return timeFrame ? (formatTimeFrame(normalizeTimeFrame(timeFrame)) as IntradayScanTimeFrame) : null;
}

/** A saved or typed time frame in that form, or null when a scan does not read it. */
export function normalizeIntradayScanTimeFrame(value: unknown): IntradayScanTimeFrame | null {
  const timeFrame = typeof value === 'string' ? parseTimeFrame(value) : null;
  if (timeFrame?.unit === 'minute') return intradayScanTimeFrameOf(timeFrame.count);
  return timeFrame?.unit === 'hour' ? intradayScanTimeFrameOf(timeFrame.count * 60) : null;
}

export function intradayScanMinutes(timeFrame: IntradayScanTimeFrame): number {
  return Number.parseInt(timeFrame, 10) * (timeFrame.endsWith('h') ? 60 : 1);
}

/** The minutes and hours of the chart's menu. Any other number of minutes can be typed. */
export const INTRADAY_SCAN_TIME_FRAMES: readonly IntradayScanTimeFrame[] = buildChartTimeframeGroups([])
  .filter((group) => group.id === 'minutes' || group.id === 'hours')
  .flatMap((group) => group.entries)
  .flatMap((entry) => normalizeIntradayScanTimeFrame(entry) ?? []);

export type IntradayScanMode = 'stored' | 'live';
export type IntradayScanSymbols = 'all' | 'active-chart' | 'watchlists';

/** What the Intraday section remembers. Saved with the Scanner workspace. */
export interface IntradayScanSettings {
  mode: IntradayScanMode;
  timeFrame: IntradayScanTimeFrame;
  symbols: IntradayScanSymbols;
  watchlistIds: number[];
  rules: string[];
  /** Null is the whole trading day. */
  withinBars: number | null;
  openingRangeMinutes: number;
  volumeFactorPercent: number;
  volumeAverageBars: number;
}

/** Day high and day low match again and again on a day with a trend, so they start switched off. */
export const DEFAULT_INTRADAY_SCAN_SETTINGS: IntradayScanSettings = {
  mode: 'stored',
  timeFrame: '5m',
  symbols: 'all',
  watchlistIds: [],
  rules: INTRADAY_SCAN_RULES.map((rule) => rule.id).filter(
    (id) => id !== 'intraday_day_high' && id !== 'intraday_day_low',
  ),
  withinBars: null,
  openingRangeMinutes: 15,
  volumeFactorPercent: 200,
  volumeAverageBars: 10,
};

function oneOf<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
  return allowed.includes(value as T) ? (value as T) : fallback;
}

export function isWithinLimits(value: unknown, limits: NumberLimits): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= limits.min && value <= limits.max;
}

/** Saved settings made safe. A field that is missing or not valid gets its default; the others stay. */
export function normalizeIntradayScanSettings(value: unknown): IntradayScanSettings {
  const saved = (typeof value === 'object' && value !== null ? value : {}) as Record<string, unknown>;
  const defaults = DEFAULT_INTRADAY_SCAN_SETTINGS;
  const number = (key: 'openingRangeMinutes' | 'volumeFactorPercent' | 'volumeAverageBars') =>
    isWithinLimits(saved[key], INTRADAY_SCAN_LIMITS[key]) ? (saved[key] as number) : defaults[key];
  const savedRules = saved.rules;
  return {
    mode: oneOf(saved.mode, ['stored', 'live'], defaults.mode),
    timeFrame: normalizeIntradayScanTimeFrame(saved.timeFrame) ?? defaults.timeFrame,
    symbols: oneOf(saved.symbols, ['all', 'active-chart', 'watchlists'], defaults.symbols),
    watchlistIds: Array.isArray(saved.watchlistIds)
      ? [...new Set(saved.watchlistIds.filter((id): id is number => Number.isInteger(id) && id > 0))]
      : [],
    rules: Array.isArray(savedRules) ? knownIntradayRules(savedRules) : [...defaults.rules],
    withinBars: isWithinLimits(saved.withinBars, INTRADAY_SCAN_LIMITS.withinBars) ? saved.withinBars : null,
    openingRangeMinutes: number('openingRangeMinutes'),
    volumeFactorPercent: number('volumeFactorPercent'),
    volumeAverageBars: number('volumeAverageBars'),
  };
}

export interface IntradayScanSources {
  activeInstrument: InstrumentKey | null;
  watchlists: ReadonlyArray<{ id: number; items: readonly InstrumentKey[] }>;
  /** Every rule of the Signals window. A chosen one that is not among them was deleted, and is left out. */
  ownRules: readonly OwnIntradayRule[];
}

export type IntradayScanInputResult =
  /** `notScanned` names the chosen rules that cannot be scanned now, and says why. */
  | { ok: true; input: IntradayScanInput; notScanned?: string }
  | { ok: false; error: string };

/** The request the settings stand for. The backend checks it again. */
export function intradayScanInput(settings: IntradayScanSettings, sources: IntradayScanSources): IntradayScanInputResult {
  const chosen = sources.ownRules.filter((rule) => settings.rules.includes(rule.id));
  const ownRules = chosen.flatMap((rule) => rule.definition ?? []);
  const notScanned = chosen
    .flatMap((rule) => (rule.refusal === null ? [] : `"${rule.label}" is not scanned. ${rule.refusal}`))
    .join(' ');
  const rules = [...settings.rules.filter((id) => !isOwnIntradayRule(id)), ...ownRules.map((rule) => rule.id)];
  if (rules.length === 0) return { ok: false, error: notScanned || 'Choose at least one rule.' };
  if (ownRules.length > MAX_OWN_RULES) {
    return { ok: false, error: `Choose at most ${MAX_OWN_RULES} own signal rules. ${ownRules.length} are chosen.` };
  }
  const input: IntradayScanInput = {
    version: 1,
    timeFrame: settings.timeFrame,
    rules,
    ...(ownRules.length > 0 ? { ownRules } : {}),
    openingRangeMinutes: settings.openingRangeMinutes,
    volumeFactorPercent: settings.volumeFactorPercent,
    volumeAverageBars: settings.volumeAverageBars,
  };
  const request = { ok: true as const, input, ...(notScanned ? { notScanned } : {}) };
  // A live scan covers the feed's symbols and the whole trading day.
  if (settings.mode === 'live') return request;
  if (settings.withinBars !== null) input.withinBars = settings.withinBars;
  if (settings.symbols === 'active-chart') {
    if (!sources.activeInstrument) return { ok: false, error: 'Open a symbol on the chart first.' };
    const { exchange, symbol } = sources.activeInstrument;
    input.targets = [{ exchange, symbol }];
  }
  if (settings.symbols === 'watchlists') {
    const targets = new Map<string, IntradayScanTarget>();
    for (const watchlist of sources.watchlists) {
      if (!settings.watchlistIds.includes(watchlist.id)) continue;
      for (const { exchange, symbol } of watchlist.items) targets.set(`${exchange}:${symbol}`, { exchange, symbol });
    }
    if (targets.size === 0) return { ok: false, error: 'Choose a watchlist that holds symbols.' };
    input.targets = [...targets.values()];
  }
  return request;
}

/** What makes two matches the same, as in `live_scan.rs`: exchange, symbol, rule and bar. */
export function intradayMatchKey(match: Pick<IntradayScanMatch, 'exchange' | 'symbol' | 'ruleId' | 'barStartUs'>): string {
  return `${match.exchange}|${match.symbol}|${match.ruleId}|${match.barStartUs}`;
}

/** A bar's day, start and end in the market time zone: `2026-12-23 10:15–10:20`. */
export function intradayBarText(bar: { barStartUs: number; barEndUs: number }, marketUtcOffsetMinutes: number): string {
  const start = intradayDisplayDate(bar.barStartUs, marketUtcOffsetMinutes);
  const end = intradayDisplayDate(bar.barEndUs, marketUtcOffsetMinutes);
  return `${start.slice(0, 10)} ${start.slice(11, 16)}–${end.slice(11, 16)}`;
}

export function intradayPriceText(price: number): string {
  // VWAP is an average. Its further decimals tell something only at a low price.
  return price.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: Math.abs(price) < 100 ? 4 : 2 });
}

/** Up to where each exchange's data goes: `ABC 2026-12-23 up to 15:30`. */
export function intradayExchangesText(
  exchanges: readonly IntradayScanExchange[],
  offsetOf: (exchange: string) => number,
): string {
  return exchanges
    .map(({ exchange, tradingDay, lastBarEndUs }) =>
      `${exchange} ${tradingDay} up to ${intradayDisplayDate(lastBarEndUs, offsetOf(exchange)).slice(11, 16)}`)
    .join(', ');
}

/** The one time zone all these exchanges share, as `UTC+05:30`, or null when they differ. */
export function sharedTimeZoneText(exchanges: Iterable<string>, offsetOf: (exchange: string) => number): string | null {
  const offsets = new Set([...exchanges].map(offsetOf));
  return offsets.size === 1 ? `UTC${formatUtcOffset([...offsets][0]!)}` : null;
}

export type IntradaySortColumn = 'bar' | 'symbol' | 'rule' | 'volume';

export interface IntradaySort {
  column: IntradaySortColumn;
  descending: boolean;
}

export const DEFAULT_INTRADAY_SORT: IntradaySort = { column: 'bar', descending: true };

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

/** The rows in the chosen order. Rows that are equal there: newest bar first, then exchange, symbol and rule. */
export function sortIntradayRows<T extends { match: IntradayScanMatch }>(rows: readonly T[], sort: IntradaySort): T[] {
  const symbolOf = ({ match }: T) => `${match.exchange}:${match.symbol}`;
  const ruleOrder = new Map(ALL_RULE_IDS.map((id, index) => [id, index]));
  const ruleOf = ({ match }: T) => ruleOrder.get(match.ruleId) ?? ruleOrder.size;
  // Own rules come after the others, by name.
  const compareRules = (left: T, right: T) =>
    ruleOf(left) - ruleOf(right)
    || compareText(left.match.ruleLabel ?? '', right.match.ruleLabel ?? '')
    || compareText(left.match.ruleId, right.match.ruleId);
  const way = sort.descending ? -1 : 1;
  const chosen = (left: T, right: T): number => {
    switch (sort.column) {
      case 'bar':
        return way * (left.match.barEndUs - right.match.barEndUs);
      case 'symbol':
        return way * compareText(symbolOf(left), symbolOf(right));
      case 'rule':
        return way * compareRules(left, right);
      case 'volume': {
        // A rule that compares no volume has no number, and comes last either way.
        const a = left.match.volumeRatio;
        const b = right.match.volumeRatio;
        if (a === null || b === null) return a === b ? 0 : a === null ? 1 : -1;
        return way * (a - b);
      }
    }
  };
  return [...rows].sort((left, right) =>
    chosen(left, right)
    || right.match.barEndUs - left.match.barEndUs
    || compareText(symbolOf(left), symbolOf(right))
    || compareRules(left, right));
}

const SKIP_TITLES: Record<Exclude<IntradaySkipReason, 'barsNotCurrent'>, (symbols: string) => string> = {
  noBars: (symbols) => `${symbols} no intraday data`,
  olderDay: (symbols) => `${symbols} no bar on the latest trading day`,
  noClosedBar: (symbols) => `${symbols} no closed bar yet on the latest day`,
};

function symbolsHave(count: number): string {
  return `${count.toLocaleString('en-US')} ${count === 1 ? 'symbol has' : 'symbols have'}`;
}

function namesOf(items: readonly IntradayScanTarget[]): string {
  return items.map(({ exchange, symbol }) => `${exchange}:${symbol}`).join(', ');
}

/**
 * Skipped, not evaluated and failed symbols, in the form the Warnings section
 * shows. What the user can put right, and what failed, needs attention.
 */
export function intradayScanWarnings(scan: {
  skipped: readonly IntradayScanSkip[];
  notEvaluated: readonly IntradayScanNote[];
  failed: readonly IntradayScanNote[];
}): GroupedScanWarnings {
  const attention = scan.failed.map(({ exchange, symbol, message }) => `${exchange}:${symbol}: ${message}`);
  const outOfDate = scan.skipped.filter((skip) => skip.reason === 'barsNotCurrent');
  if (outOfDate.length > 0) {
    attention.push(
      `${symbolsHave(outOfDate.length)} 1-minute bars that are out of date: ${namesOf(outOfDate)}. Use Rebuild bars in File > Intraday Settings.`,
    );
  }
  const information: ScanWarningGroup[] = [];
  for (const reason of ['noBars', 'olderDay', 'noClosedBar'] as const) {
    const skipped = scan.skipped.filter((skip) => skip.reason === reason);
    if (skipped.length > 0) information.push({ title: SKIP_TITLES[reason](symbolsHave(skipped.length)), warnings: [namesOf(skipped)] });
  }
  const byRule = new Map<string, Map<string, IntradayScanNote[]>>();
  for (const note of scan.notEvaluated) {
    const rule = note.ruleId ?? '';
    const messages = byRule.get(rule) ?? new Map<string, IntradayScanNote[]>();
    const notes = messages.get(note.message);
    if (notes) notes.push(note);
    else messages.set(note.message, [note]);
    byRule.set(rule, messages);
  }
  for (const [rule, messages] of byRule) {
    const count = [...messages.values()].reduce((sum, notes) => sum + notes.length, 0);
    const ownLabel = [...messages.values()][0]?.[0]?.ruleLabel;
    information.push({
      title: `${intradayRuleLabel(rule, ownLabel)}: not evaluated for ${count.toLocaleString('en-US')} ${count === 1 ? 'symbol' : 'symbols'}`,
      warnings: [...messages].map(([message, notes]) => `${message} ${namesOf(notes)}`),
    });
  }
  return { attention, information };
}

/** Every line of the notes, for the clipboard. */
export function intradayWarningsText({ attention, information }: GroupedScanWarnings): string {
  return [...attention, ...information.flatMap(({ title, warnings }) => [title, ...warnings])].join('\n');
}
