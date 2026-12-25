// Alerts from the live scan (scanner roadmap, phase 8).
//
// Pure rules: which matches of a pass are news, which of them the user wants
// to hear about, and what the history keeps. The history is also the memory: a
// match that is in it is never given again. Daily alerts (`eodAlerts.ts`) have
// their own rules, history and repeat rule. Nothing is shared with them.

import {
  intradayBarText,
  intradayMatchKey,
  intradayPriceText,
  intradayRuleLabel,
  knownIntradayRules,
  normalizeIntradayScanTimeFrame,
} from '@/features/scanner/intradayScan';
import type { IntradayScanMatch, IntradayScanTarget, LiveScanUpdate } from '@/platform';

export const MAX_INTRADAY_ALERTS = 2_000;
const DAY_MS = 86_400_000;
export const MAX_INTRADAY_ALERT_AGE_MS = 30 * DAY_MS;

export interface IntradayAlertSettings {
  enabled: boolean;
  sound: boolean;
  /** A rule gives alerts only when the live scan judges it too. */
  rules: string[];
  symbols: 'feed' | 'watchlists';
  watchlistIds: number[];
  /** The database the watchlists belong to. Another database has other lists under the same numbers. */
  watchlistDatabase: string | null;
}

/** Off until the user turns it on. The rules that match often start switched off. */
export const DEFAULT_INTRADAY_ALERT_SETTINGS: IntradayAlertSettings = {
  enabled: false,
  sound: false,
  rules: [
    'intraday_opening_range_high',
    'intraday_opening_range_low',
    'intraday_previous_day_high',
    'intraday_previous_day_low',
  ],
  symbols: 'feed',
  watchlistIds: [],
  watchlistDatabase: null,
};

/** An alert that was given. */
export interface IntradayAlert
  extends Pick<
    IntradayScanMatch,
    'exchange' | 'symbol' | 'ruleId' | 'ruleLabel' | 'timeFrame' | 'barStartUs' | 'barEndUs' | 'close'
  > {
  /** When it was given, in milliseconds. */
  givenAt: number;
  /** A late tick took the match away. */
  withdrawn?: true;
}

function record(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

/** Saved settings made safe. A field that is missing or not valid gets its default. */
export function normalizeIntradayAlertSettings(value: unknown): IntradayAlertSettings {
  const saved = record(value);
  const { rules, watchlistIds, watchlistDatabase } = saved;
  return {
    enabled: saved.enabled === true,
    sound: saved.sound === true,
    rules: Array.isArray(rules) ? knownIntradayRules(rules) : [...DEFAULT_INTRADAY_ALERT_SETTINGS.rules],
    symbols: saved.symbols === 'watchlists' ? 'watchlists' : 'feed',
    watchlistIds: Array.isArray(watchlistIds)
      ? [...new Set(watchlistIds.filter((id): id is number => Number.isInteger(id) && id > 0))]
      : [],
    watchlistDatabase: typeof watchlistDatabase === 'string' && watchlistDatabase ? watchlistDatabase : null,
  };
}

/** The name an own rule had. It stays with the alert when the rule is renamed or deleted. */
function withLabel(ruleLabel: unknown): { ruleLabel?: string } {
  return typeof ruleLabel === 'string' && ruleLabel ? { ruleLabel } : {};
}

function normalizeAlert(value: unknown): IntradayAlert | null {
  const { exchange, symbol, ruleId, ruleLabel, timeFrame, barStartUs, barEndUs, close, givenAt, withdrawn } = record(value);
  if (typeof exchange !== 'string' || !exchange || typeof symbol !== 'string' || !symbol) return null;
  if (typeof ruleId !== 'string' || !ruleId) return null;
  const known = normalizeIntradayScanTimeFrame(timeFrame);
  if (!known) return null;
  const isNumber = (item: unknown): item is number => typeof item === 'number' && Number.isFinite(item);
  if (!isNumber(barStartUs) || !isNumber(barEndUs) || !isNumber(close) || !isNumber(givenAt)) return null;
  return {
    exchange, symbol, ruleId, ...withLabel(ruleLabel), timeFrame: known, barStartUs, barEndUs, close, givenAt,
    ...(withdrawn === true ? { withdrawn: true as const } : {}),
  };
}

/** What the history keeps: the newest alerts, and none older than 30 days. */
function kept(history: readonly IntradayAlert[], now: number): IntradayAlert[] {
  return history.filter((alert) => now - alert.givenAt <= MAX_INTRADAY_ALERT_AGE_MS).slice(0, MAX_INTRADAY_ALERTS);
}

/** The saved history made safe, newest first. */
export function normalizeIntradayAlertHistory(value: unknown, now: number): IntradayAlert[] {
  if (!Array.isArray(value)) return [];
  const alerts = new Map<string, IntradayAlert>();
  for (const item of value) {
    const alert = normalizeAlert(item);
    if (alert && !alerts.has(intradayAlertKey(alert))) alerts.set(intradayAlertKey(alert), alert);
  }
  return kept([...alerts.values()].sort((left, right) => right.givenAt - left.givenAt), now);
}

/** What makes two alerts the same: exchange, symbol, rule, time frame and bar. */
export function intradayAlertKey(
  match: Pick<IntradayScanMatch, 'exchange' | 'symbol' | 'ruleId' | 'timeFrame' | 'barStartUs'>,
): string {
  return `${match.timeFrame}|${intradayMatchKey(match)}`;
}

export function symbolKey({ exchange, symbol }: IntradayScanTarget): string {
  return `${exchange.trim().toUpperCase()}:${symbol.trim().toUpperCase()}`;
}

/** What has to be known of the passes before, to tell news from what was there. */
export interface LiveScanWatch {
  /** Symbols that no pass of this live scan could read so far. */
  unread: ReadonlySet<string>;
  /** The end of the newest closed bar of each exchange. */
  ends: ReadonlyMap<string, number>;
}

export const NEW_LIVE_SCAN_WATCH: LiveScanWatch = { unread: new Set(), ends: new Map() };

/**
 * The matches of a pass that are news. What the first pass finds was there
 * before. The same goes for a symbol that could not be read until now: its
 * bars that were closed at the pass before are not news.
 */
export function newsOfPass(
  watch: LiveScanWatch,
  update: LiveScanUpdate,
): { news: IntradayScanMatch[]; watch: LiveScanWatch } {
  const before = update.first ? NEW_LIVE_SCAN_WATCH : watch;
  const news = update.first
    ? []
    : update.added.filter(
        (match) => !before.unread.has(symbolKey(match)) || match.barEndUs > (before.ends.get(match.exchange) ?? Infinity),
      );
  const notRead = new Set([
    ...update.failed.map(symbolKey),
    ...update.skipped.filter((skip) => skip.reason === 'barsNotCurrent').map(symbolKey),
  ]);
  const ends = new Map(before.ends);
  for (const { exchange, lastBarEndUs } of update.exchanges) ends.set(exchange, lastBarEndUs);
  return {
    news,
    watch: { unread: update.first ? notRead : new Set([...before.unread].filter((key) => notRead.has(key))), ends },
  };
}

/** The matches the user wants to hear about. `symbols` null is every symbol of the feed. */
export function wantedMatches(
  settings: IntradayAlertSettings,
  symbols: ReadonlySet<string> | null,
  matches: readonly IntradayScanMatch[],
): IntradayScanMatch[] {
  if (!settings.enabled) return [];
  return matches.filter(
    (match) => settings.rules.includes(match.ruleId) && (symbols === null || symbols.has(symbolKey(match))),
  );
}

/**
 * The history after a pass, and the alerts to give. A match that is in the
 * history is not given again. A withdrawn match is marked there, and the mark
 * goes when the match comes back. The same history comes back when nothing changed.
 */
export function addIntradayAlerts(
  history: readonly IntradayAlert[],
  wanted: readonly IntradayScanMatch[],
  update: Pick<LiveScanUpdate, 'added' | 'withdrawn'>,
  now: number,
): { history: readonly IntradayAlert[]; given: IntradayAlert[] } {
  const known = new Set(history.map(intradayAlertKey));
  const given = wanted
    .filter((match) => !known.has(intradayAlertKey(match)))
    .map(({ exchange, symbol, ruleId, ruleLabel, timeFrame, barStartUs, barEndUs, close }): IntradayAlert => (
      { exchange, symbol, ruleId, ...withLabel(ruleLabel), timeFrame, barStartUs, barEndUs, close, givenAt: now }
    ));
  const gone = new Set(update.withdrawn.map(intradayAlertKey));
  const back = new Set(update.added.map(intradayAlertKey));
  let marked = false;
  const before = history.map((alert) => {
    const key = intradayAlertKey(alert);
    const withdrawn = back.has(key) ? false : gone.has(key) || alert.withdrawn === true;
    if (withdrawn === (alert.withdrawn === true)) return alert;
    marked = true;
    const { withdrawn: _mark, ...rest } = alert;
    return withdrawn ? { ...rest, withdrawn: true as const } : rest;
  });
  if (given.length === 0 && !marked) return { history, given };
  return { history: kept([...given, ...before], now), given };
}

/** One message for a whole pass, however many symbols match. */
export function intradayAlertMessage(
  alerts: readonly IntradayAlert[],
  marketOffsetOf: (exchange: string) => number,
): { title: string; message: string } {
  const [first] = alerts;
  if (alerts.length === 1 && first) {
    const bar = intradayBarText(first, marketOffsetOf(first.exchange));
    return {
      title: 'Intraday alert',
      message: `${first.exchange}:${first.symbol} ${intradayRuleLabel(first.ruleId, first.ruleLabel)}. ${first.timeFrame} bar ${bar}, close ${intradayPriceText(first.close)}.`,
    };
  }
  const names = [...new Set(alerts.map((alert) => `${alert.exchange}:${alert.symbol}`))];
  const more = names.length - 3;
  return {
    title: 'Intraday alerts',
    message: `${alerts.length.toLocaleString('en-US')} alerts: ${names.slice(0, 3).join(', ')}${
      more > 0 ? ` and ${more.toLocaleString('en-US')} more ${more === 1 ? 'symbol' : 'symbols'}` : ''
    }.`,
  };
}
