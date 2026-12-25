import { describe, expect, it } from 'vitest';
import {
  addIntradayAlerts,
  DEFAULT_INTRADAY_ALERT_SETTINGS,
  intradayAlertMessage,
  MAX_INTRADAY_ALERT_AGE_MS,
  MAX_INTRADAY_ALERTS,
  newsOfPass,
  NEW_LIVE_SCAN_WATCH,
  normalizeIntradayAlertHistory,
  normalizeIntradayAlertSettings,
  wantedMatches,
  type IntradayAlert,
  type IntradayAlertSettings,
  type LiveScanWatch,
} from '@/features/alerts/intradayAlerts';
import type { IntradayScanMatch, LiveScanUpdate } from '@/platform';

// Scanner phase 8: which matches of a live scan give an alert, and what is remembered.

const MINUTE = 60_000_000;
const NOW = Date.UTC(2026, 9, 1, 5, 0);
const HIGH = 'intraday_opening_range_high';
const VWAP = 'intraday_vwap_cross_up';

function match(symbol: string, bar: number, part: Partial<IntradayScanMatch> = {}): IntradayScanMatch {
  return {
    exchange: 'X', symbol, ruleId: HIGH, direction: 'bullish', timeFrame: '5m',
    barStartUs: bar * 5 * MINUTE, barEndUs: (bar + 1) * 5 * MINUTE, close: 101.5, volume: 1, level: 1, volumeRatio: null,
    fromTicks: true, spikeFiltered: false, ...part,
  };
}

/** A pass that found bars up to and with `bar` closed. */
function update(pass: number, bar: number, part: Partial<LiveScanUpdate> = {}): LiveScanUpdate {
  return {
    version: 1, pass, first: pass === 1, last: false, saves: pass, timeFrame: '5m',
    exchanges: [{ exchange: 'X', tradingDay: '2026-10-01', lastBarEndUs: (bar + 1) * 5 * MINUTE }], added: [], withdrawn: [], standing: 0,
    targets: 2, scanned: 2, skipped: [], notEvaluated: [], failed: [], elapsedMs: 1, ...part,
  };
}

const failed = (symbol: string) => ({ exchange: 'X', symbol, ruleId: null, message: 'Busy.' });
const names = (matches: readonly IntradayScanMatch[]) => matches.map((item) => `${item.symbol}@${item.barStartUs / 5 / MINUTE}`);

/** The news of each pass, one after the other. */
function newsOf(...updates: LiveScanUpdate[]): string[][] {
  let watch: LiveScanWatch = NEW_LIVE_SCAN_WATCH;
  return updates.map((item) => {
    const pass = newsOfPass(watch, item);
    watch = pass.watch;
    return names(pass.news);
  });
}

describe('news of a live scan', () => {
  it('is what a later pass adds, and never what the first pass finds', () => {
    expect(newsOf(
      update(1, 3, { added: [match('A', 1), match('B', 2)] }),
      update(2, 4, { added: [match('A', 4)] }),
      // The live scan was stopped and started again.
      update(1, 6, { added: [match('A', 1), match('A', 4), match('B', 6)] }),
      update(2, 7, { added: [match('B', 7)] }),
    )).toEqual([[], ['A@4'], [], ['B@7']]);
  });

  it('is a match on an older bar too, when a late tick made it', () => {
    expect(newsOf(update(1, 3), update(2, 4, { added: [match('A', 2)] }))).toEqual([[], ['A@2']]);
  });

  it('is not the day of a symbol that could not be read before', () => {
    expect(newsOf(
      update(1, 3, { failed: [failed('A')], skipped: [{ exchange: 'X', symbol: 'B', reason: 'barsNotCurrent' }] }),
      update(2, 4, { failed: [failed('A')], added: [match('B', 1), match('B', 4)] }),
      update(3, 5, { added: [match('A', 1), match('A', 4), match('A', 5)] }),
      update(4, 6, { added: [match('A', 3), match('B', 3)] }),
    )).toEqual([[], ['B@4'], ['A@5'], ['A@3', 'B@3']]);
  });

  it('is nothing of an exchange that no pass could read, and all of a symbol that failed only once', () => {
    expect(newsOf(
      update(1, 3, { exchanges: [], failed: [failed('A')] }),
      update(2, 4, { added: [match('A', 1), match('A', 4)] }),
      update(3, 5, { failed: [failed('A')] }),
      update(4, 6, { added: [match('A', 5), match('A', 6)] }),
    )).toEqual([[], [], [], ['A@5', 'A@6']]);
  });

  it('is the first bar of a symbol without a trade so far, and of a new trading day', () => {
    expect(newsOf(
      update(1, 3, { skipped: [{ exchange: 'X', symbol: 'A', reason: 'olderDay' }, { exchange: 'X', symbol: 'B', reason: 'noClosedBar' }] }),
      update(2, 4, { added: [match('A', 3), match('B', 4)] }),
      update(3, 300, { exchanges: [{ exchange: 'X', tradingDay: '2026-10-02', lastBarEndUs: 301 * 5 * MINUTE }], added: [match('A', 300)] }),
    )).toEqual([[], ['A@3', 'B@4'], ['A@300']]);
  });

  it('is told when the app starts to listen in the middle of a scan', () => {
    expect(newsOf(update(7, 9, { added: [match('A', 9)] }))).toEqual([['A@9']]);
  });
});

describe('what the user wants to hear', () => {
  const on: IntradayAlertSettings = { ...DEFAULT_INTRADAY_ALERT_SETTINGS, enabled: true };
  const matches = [match('A', 1), match('B', 1), match('A', 1, { ruleId: VWAP })];

  it('is nothing until it is switched on', () => {
    expect(DEFAULT_INTRADAY_ALERT_SETTINGS.enabled).toBe(false);
    expect(wantedMatches(DEFAULT_INTRADAY_ALERT_SETTINGS, null, matches)).toEqual([]);
  });

  it('goes by the chosen rules and symbols', () => {
    expect(names(wantedMatches(on, null, matches))).toEqual(['A@1', 'B@1']);
    expect(names(wantedMatches({ ...on, rules: [VWAP] }, null, matches))).toEqual(['A@1']);
    expect(names(wantedMatches(on, new Set(['X:B']), matches))).toEqual(['B@1']);
    expect(wantedMatches(on, new Set(), matches)).toEqual([]);
  });
});

describe('the history', () => {
  const add = (history: readonly IntradayAlert[], part: { added?: IntradayScanMatch[]; withdrawn?: IntradayScanMatch[] }, now = NOW) =>
    addIntradayAlerts(history, part.added ?? [], { added: part.added ?? [], withdrawn: part.withdrawn ?? [] }, now);
  const list = (history: readonly IntradayAlert[]) =>
    history.map((alert) => `${alert.symbol}@${alert.barStartUs / 5 / MINUTE}${alert.withdrawn ? ' withdrawn' : ''}`);

  it('gives a match once, and the same rule on a later bar again', () => {
    const one = add([], { added: [match('A', 1)] });
    expect(one.given).toHaveLength(1);
    const again = add(one.history, { added: [match('A', 1)] });
    expect(again).toEqual({ history: one.history, given: [] });
    expect(again.history).toBe(one.history);
    const later = add(one.history, { added: [match('A', 2), match('A', 1, { timeFrame: '15m' }), match('A', 1, { exchange: 'Y' })] });
    expect(later.given).toHaveLength(3);
    expect(list(later.history)).toEqual(['A@2', 'A@1', 'A@1', 'A@1']);
  });

  it('marks a withdrawn match, and gives no second alert when it comes back', () => {
    const { history } = add([], { added: [match('A', 1), match('B', 1)] });
    const gone = add(history, { withdrawn: [match('A', 1), match('C', 1)] });
    expect(list(gone.history)).toEqual(['A@1 withdrawn', 'B@1']);
    expect(gone.given).toEqual([]);
    // Nothing else changes while it is gone.
    expect(add(gone.history, {}).history).toBe(gone.history);
    const back = add(gone.history, { added: [match('A', 1)] });
    expect(list(back.history)).toEqual(['A@1', 'B@1']);
    expect(back.given).toEqual([]);
    expect(back.history[0]).not.toHaveProperty('withdrawn');
  });

  it('keeps the newest alerts of the last 30 days', () => {
    const old = add([], { added: [match('OLD', 1)] }, NOW - MAX_INTRADAY_ALERT_AGE_MS - 1).history;
    const many = Array.from({ length: MAX_INTRADAY_ALERTS + 5 }, (_, index) => match(`S${index}`, 1));
    expect(list(add(old, { added: [match('A', 2)] }).history)).toEqual(['A@2']);
    const full = add([], { added: many });
    expect(full.given).toHaveLength(MAX_INTRADAY_ALERTS + 5);
    expect(full.history).toHaveLength(MAX_INTRADAY_ALERTS);
    expect(add(full.history, { added: [match('NEW', 3)] }, NOW + 1).history[0]).toMatchObject({ symbol: 'NEW', givenAt: NOW + 1 });
  });

  it('keeps the name an own rule had, and entries from before there were own rules stay as they are', () => {
    const own = match('A', 1, { ruleId: 'own:a', ruleLabel: 'My cross' });
    const { history, given } = add([], { added: [own, match('B', 1)] });
    expect(given[0]).toMatchObject({ ruleId: 'own:a', ruleLabel: 'My cross' });
    expect(given[1]).not.toHaveProperty('ruleLabel');
    const saved = JSON.parse(JSON.stringify(history)) as Record<string, unknown>[];
    expect(normalizeIntradayAlertHistory(saved, NOW)).toEqual(history);
    // Another name for the same rule makes no second alert, and does not change what was given.
    const renamed = add(history, { added: [{ ...own, ruleLabel: 'New name' }] });
    expect(renamed.given).toEqual([]);
    expect(renamed.history[0]).toMatchObject({ ruleLabel: 'My cross' });
    // A damaged name costs the name, not the alert.
    expect(normalizeIntradayAlertHistory([{ ...saved[0], ruleLabel: 5 }], NOW)[0]).not.toHaveProperty('ruleLabel');
    expect(intradayAlertMessage([history[0]!], () => 0).message).toContain('X:A My cross. 5m bar');
  });

  it('comes back from the settings file as it was, without what is damaged or too old', () => {
    const { history } = add([], { added: [match('A', 1), match('B', 1)] });
    const saved = JSON.parse(JSON.stringify(history)) as unknown[];
    expect(normalizeIntradayAlertHistory(saved, NOW)).toEqual(history);
    expect(normalizeIntradayAlertHistory([...saved, saved[0], null, 4, {}, { ...history[0], symbol: 'C', timeFrame: '30s' }, { ...history[0], symbol: 'C', close: null }], NOW)).toEqual(history);
    expect(normalizeIntradayAlertHistory(saved, NOW + MAX_INTRADAY_ALERT_AGE_MS + 1)).toEqual([]);
    expect(normalizeIntradayAlertHistory('x', NOW)).toEqual([]);
  });
});

describe('the settings', () => {
  it('get a default for what is missing or not valid', () => {
    expect(normalizeIntradayAlertSettings(undefined)).toEqual(DEFAULT_INTRADAY_ALERT_SETTINGS);
    expect(normalizeIntradayAlertSettings({ enabled: 'yes', rules: 'x', symbols: 'some', watchlistIds: [1, 1, -2, 'a'], watchlistDatabase: 4 }))
      .toEqual({ ...DEFAULT_INTRADAY_ALERT_SETTINGS, watchlistIds: [1] });
    const chosen: IntradayAlertSettings = {
      enabled: true, sound: true, rules: [HIGH, VWAP], symbols: 'watchlists', watchlistIds: [3], watchlistDatabase: 'E:\\db',
    };
    expect(normalizeIntradayAlertSettings(chosen)).toEqual(chosen);
    // Candles give alerts only when they are chosen, and an unknown one is dropped.
    expect(DEFAULT_INTRADAY_ALERT_SETTINGS.rules.some((id) => id.startsWith('candle_'))).toBe(false);
    const candles = normalizeIntradayAlertSettings({ ...chosen, rules: ['candle_doji', 'candle_gone', HIGH] });
    expect(candles.rules).toEqual([HIGH, 'candle_doji']);
    const found = [match('ABC', 1, { ruleId: 'candle_doji' }), match('ABC', 1, { ruleId: 'candle_hammer_bullish' })];
    expect(wantedMatches(candles, null, found)).toEqual([found[0]]);
    // An own rule stays chosen, also before the rules of the Signals window are there.
    expect(normalizeIntradayAlertSettings({ ...chosen, rules: ['own:a', HIGH] }).rules).toEqual([HIGH, 'own:a']);
    const own = [match('ABC', 1, { ruleId: 'own:a', ruleLabel: 'Mine' }), match('ABC', 1, { ruleId: 'own:b', ruleLabel: 'Other' })];
    expect(wantedMatches({ ...chosen, rules: ['own:a'] }, null, own)).toEqual([own[0]]);
    // No rule at all is a choice.
    expect(normalizeIntradayAlertSettings({ rules: ['gone'] }).rules).toEqual([]);
  });
});

describe('the message of a pass', () => {
  const alerts = (...symbols: string[]) => symbols.map((symbol, index) => ({ ...match(symbol, index), givenAt: NOW }));

  it('tells one alert in full, and many in one line', () => {
    const start = Date.UTC(2026, 9, 1, 4, 45) * 1_000;
    const one = [{ ...match('ABC', 1, { barStartUs: start, barEndUs: start + 5 * MINUTE }), givenAt: NOW }];
    expect(intradayAlertMessage(one, () => 330)).toEqual({
      title: 'Intraday alert', message: 'X:ABC Opening range high. 5m bar 2026-10-01 10:15–10:20, close 101.50.',
    });
    expect(intradayAlertMessage(alerts('A', 'A', 'B'), () => 0)).toEqual({ title: 'Intraday alerts', message: '3 alerts: X:A, X:B.' });
    expect(intradayAlertMessage(alerts('A', 'B', 'C', 'D'), () => 0).message).toBe('4 alerts: X:A, X:B, X:C and 1 more symbol.');
    expect(intradayAlertMessage(alerts('A', 'B', 'C', 'D', 'E', 'E'), () => 0).message).toBe('6 alerts: X:A, X:B, X:C and 2 more symbols.');
  });
});
