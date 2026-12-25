import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_INTRADAY_SCAN_SETTINGS,
  INTRADAY_CANDLE_RULES,
  INTRADAY_SCAN_LIMITS,
  INTRADAY_SCAN_RULES,
  INTRADAY_SCAN_TIME_FRAMES,
  INTRADAY_SIGNAL_RULES,
  intradayBarText,
  intradayExchangesText,
  intradayRuleLabel,
  intradayScanInput,
  intradayScanMinutes,
  intradayScanTimeFrameOf,
  intradayScanWarnings,
  intradayWarningsText,
  normalizeIntradayScanSettings,
  normalizeIntradayScanTimeFrame,
  sharedTimeZoneText,
  sortIntradayRows,
} from '@/features/scanner/intradayScan';
import { MAX_OWN_RULES, ownIntradayRules } from '@/features/scanner/ownSignalRules';
import { normalizeScannerWorkspaceProfile, type ScannerWorkspaceConfig } from '@/features/scanner/scannerWorkspace';
import type { IntradayScanMatch } from '@/platform';

// Scanner part 7b: the settings, the request and the texts of the Intraday section.

const RUST = readFileSync(resolve(process.cwd(), 'src-tauri-shell/src/database/intraday_scan_rules.rs'), 'utf8');
const MINUTE = 60_000_000;
/** 2026-10-01 04:45 UTC. */
const START = Date.UTC(2026, 9, 1, 4, 45) * 1_000;

function match(part: Partial<IntradayScanMatch> = {}): IntradayScanMatch {
  return {
    exchange: 'X', symbol: 'ABC', ruleId: 'intraday_vwap_cross_up', direction: 'bullish', timeFrame: '5m',
    barStartUs: START, barEndUs: START + 5 * MINUTE, close: 101.2, volume: 500, level: 100.9, volumeRatio: null,
    fromTicks: true, spikeFiltered: false, ...part,
  };
}

describe('the rules', () => {
  it('are the ones of the backend, in its order', () => {
    const ids = [...RUST.matchAll(/Self::\w+ => "(intraday_\w+)"/g)].map((found) => found[1]);
    expect(INTRADAY_SCAN_RULES.map((rule) => rule.id)).toEqual(ids);
    expect(ids).toHaveLength(9);
  });

  it('of candles are the patterns of the backend, in its order, and start switched off', () => {
    const rust = readFileSync(resolve(process.cwd(), 'src-tauri-shell/src/native_scanner/candlestick_patterns.rs'), 'utf8');
    const list = rust.slice(rust.indexOf('SUPPORTED_CANDLESTICK_PATTERN_IDS'), rust.indexOf('];'));
    const ids = [...list.matchAll(/"(candle_\w+)"/g)].map((found) => found[1]);
    expect(INTRADAY_CANDLE_RULES.map((rule) => rule.id)).toEqual(ids);
    expect(ids).toHaveLength(44);
    expect(INTRADAY_CANDLE_RULES.filter((rule) => rule.frequent).map((rule) => rule.label)).toEqual([
      'Spinning Top White', 'Spinning Top Black', 'Long Lower Shadow - Bullish', 'Long Upper Shadow - Bearish',
    ]);
    expect(DEFAULT_INTRADAY_SCAN_SETTINGS.rules.filter((id) => id.startsWith('candle_'))).toEqual([]);
  });

  it('of signals are the ready-made ones of the backend, in its order, and start switched off', () => {
    const rust = readFileSync(resolve(process.cwd(), 'src-tauri-shell/src/database/intraday_scan_signals.rs'), 'utf8');
    const ids = [...rust.matchAll(/Self::\w+ => "(signal_\w+)"/g)].map((found) => found[1]);
    expect(INTRADAY_SIGNAL_RULES.map((rule) => rule.id)).toEqual(ids);
    expect(INTRADAY_SIGNAL_RULES.map((rule) => rule.label)).toEqual([
      'Golden Cross (MA Cross Above)', 'Death Cross (MA Cross Below)', 'RSI Oversold Bounce (> 30)', 'RSI Overbought Drop (< 70)',
    ]);
    expect(INTRADAY_SIGNAL_RULES[0]!.hint).toContain('EMA 20 goes above SMA 50');
    expect(DEFAULT_INTRADAY_SCAN_SETTINGS.rules.filter((id) => id.startsWith('signal_'))).toEqual([]);
    expect(normalizeIntradayScanSettings({ rules: ['signal_death_cross', 'signal_active_custom_rules', 'candle_doji'] }).rules)
      .toEqual(['candle_doji', 'signal_death_cross']);
  });

  it('are named, and so is the note about all candles', () => {
    expect(intradayRuleLabel('candle_engulfing_bullish')).toBe('Engulfing - Bullish');
    expect(intradayRuleLabel('intraday_day_high')).toBe('Day high');
    const candles = readFileSync(resolve(process.cwd(), 'src-tauri-shell/src/database/intraday_scan_candles.rs'), 'utf8');
    expect(candles).toContain('CANDLES_NOTE_ID: &str = "candle_patterns";');
    expect(intradayRuleLabel('candle_patterns')).toBe('Candles');
  });

  it('of the user keep the name they had, and one without a name is still told from the others', () => {
    expect(intradayRuleLabel('own:rule_1', 'My cross')).toBe('My cross');
    expect(intradayRuleLabel('own:rule_1')).toBe('Own signal rule');
    // No other rule's id starts like one of them.
    const others = [...INTRADAY_SCAN_RULES, ...INTRADAY_CANDLE_RULES, ...INTRADAY_SIGNAL_RULES].map((rule) => rule.id);
    expect(others.filter((id) => id.startsWith('own:'))).toEqual([]);
  });

  it('have the limits and the defaults of the backend', () => {
    const { openingRangeMinutes, volumeFactorPercent, volumeAverageBars, withinBars } = INTRADAY_SCAN_LIMITS;
    const range = (limits: { min: number; max: number }) => `(${limits.min}..=${limits.max.toLocaleString('en-US').replace(',', '_')}).contains(&self.`;
    expect(RUST).toContain(`${range(openingRangeMinutes)}opening_range_minutes)`);
    expect(RUST).toContain(`${range(volumeFactorPercent)}volume_factor_percent)`);
    expect(RUST).toContain(`${range(volumeAverageBars)}volume_average_bars)`);
    const scan = readFileSync(resolve(process.cwd(), 'src-tauri-shell/src/database/intraday_scan.rs'), 'utf8');
    expect(scan).toContain(`MAX_WITHIN_BARS: u32 = ${withinBars.max};`);
    expect(DEFAULT_INTRADAY_SCAN_SETTINGS).toMatchObject({ openingRangeMinutes: 15, volumeFactorPercent: 200, volumeAverageBars: 10, withinBars: null });
  });
});

describe('the time frame', () => {
  it('is any number of minutes up to four hours, in one form', () => {
    expect([1, 7, 45, 60, 90, 120, 240].map(intradayScanTimeFrameOf)).toEqual(['1m', '7m', '45m', '1h', '90m', '2h', '4h']);
    expect([0, 241, 2.5, NaN].map(intradayScanTimeFrameOf)).toEqual([null, null, null, null]);
    expect(['5m', '60m', '4h', '240m'].map(normalizeIntradayScanTimeFrame)).toEqual(['5m', '1h', '4h', '4h']);
    expect(['30s', '100t', '10r', 'D', '5h', '241m', '', 5, null].map(normalizeIntradayScanTimeFrame)).toEqual(Array(9).fill(null));
    expect((['1m', '90m', '1h', '4h'] as const).map(intradayScanMinutes)).toEqual([1, 90, 60, 240]);
    const scan = readFileSync(resolve(process.cwd(), 'src-tauri-shell/src/database/intraday_scan.rs'), 'utf8');
    expect(scan).toContain(`MAX_INTRADAY_SCAN_MINUTES: u32 = ${INTRADAY_SCAN_LIMITS.minutes.max};`);
  });

  it("offers the minutes and hours of the chart's menu", () => {
    expect(INTRADAY_SCAN_TIME_FRAMES).toEqual(['1m', '2m', '3m', '5m', '10m', '15m', '30m', '45m', '1h', '2h', '3h', '4h']);
  });

  it('is saved, and an unknown one becomes the default', () => {
    expect(normalizeIntradayScanSettings({ timeFrame: '7m' }).timeFrame).toBe('7m');
    expect(normalizeIntradayScanSettings({ timeFrame: '60m' }).timeFrame).toBe('1h');
    expect(normalizeIntradayScanSettings({ timeFrame: '30s' }).timeFrame).toBe('5m');
  });
});

describe('saved settings', () => {
  const daily: ScannerWorkspaceConfig = {
    exchange: 'NSE', universeSource: 'watchlists', selectedWatchlistIds: [4], selectedScannerIds: ['week_52_high'],
    lookbackBars: 800, searchMode: 'latest', maxSymbols: 500, executionMode: 'responsive', familyFilter: 'all',
    directionFilter: 'bullish', minScore: 60, recentOnly: true, activeSection: 'results', resultView: 'values',
    priorityFilter: 'high', prioritySort: 'high-to-low', dailyPatternSet: 'all', dailyQuality: 'good',
  };

  it('from before the Intraday section load unchanged, with its defaults added', () => {
    const saved = {
      version: 1, current: daily, activeWorkspaceId: 'a',
      workspaces: [{ id: 'a', name: 'Mine', config: daily, createdAt: 't1', updatedAt: 't2' }],
    };
    const profile = normalizeScannerWorkspaceProfile(JSON.parse(JSON.stringify(saved)), { ...daily, exchange: 'OTHER', minScore: 0 });
    const { intraday, ...rest } = profile.current;
    expect(rest).toEqual(daily);
    expect(intraday).toEqual(DEFAULT_INTRADAY_SCAN_SETTINGS);
    // The same text as the window makes, so an old named workspace does not count as changed.
    expect(JSON.stringify(profile.workspaces[0]!.config)).toBe(JSON.stringify({ ...daily, intraday: DEFAULT_INTRADAY_SCAN_SETTINGS }));
    expect(profile.activeWorkspaceId).toBe('a');
  });

  it('come back as they were saved, and the Intraday section too', () => {
    const intraday = {
      mode: 'live', timeFrame: '15m', symbols: 'watchlists', watchlistIds: [2, 7], rules: ['intraday_day_high'],
      withinBars: 6, openingRangeMinutes: 30, volumeFactorPercent: 250, volumeAverageBars: 20,
    } as const;
    const profile = normalizeScannerWorkspaceProfile(
      { version: 1, current: { ...daily, activeSection: 'intraday', intraday }, activeWorkspaceId: null, workspaces: [] }, daily);
    expect(profile.current.activeSection).toBe('intraday');
    expect(profile.current.intraday).toEqual(intraday);
  });

  it('keep every chosen own rule, also one the app does not know yet', () => {
    // At the start the settings are read before the rules of the Signals window are there.
    const intraday = { rules: ['own:rule_2', 'signal_death_cross', 'own:rule_1', 'own:rule_2', 'own:', 'other:rule_3', 'intraday_day_low'] };
    const profile = normalizeScannerWorkspaceProfile({
      version: 1, current: { ...daily, intraday }, activeWorkspaceId: 'a',
      workspaces: [{ id: 'a', name: 'Mine', config: { ...daily, intraday }, createdAt: 't1', updatedAt: 't2' }],
    }, daily);
    const kept = ['intraday_day_low', 'signal_death_cross', 'own:rule_1', 'own:rule_2'];
    expect(profile.current.intraday?.rules).toEqual(kept);
    expect(profile.workspaces[0]!.config.intraday?.rules).toEqual(kept);
    expect(normalizeIntradayScanSettings({ rules: kept }).rules).toEqual(kept);
    expect(DEFAULT_INTRADAY_SCAN_SETTINGS.rules.filter((id) => id.startsWith('own:'))).toEqual([]);
  });

  it('replace only what is not valid', () => {
    expect(normalizeIntradayScanSettings({
      mode: 'other', timeFrame: '30s', symbols: 5, watchlistIds: [3, 3, -1, 'x'], rules: ['intraday_volume_spike', 'gone', 'intraday_day_low'],
      withinBars: 289, openingRangeMinutes: 0, volumeFactorPercent: 150, volumeAverageBars: 2.5,
    })).toEqual({
      ...DEFAULT_INTRADAY_SCAN_SETTINGS, watchlistIds: [3], rules: ['intraday_day_low', 'intraday_volume_spike'], volumeFactorPercent: 150,
    });
    expect(normalizeIntradayScanSettings(null)).toEqual(DEFAULT_INTRADAY_SCAN_SETTINGS);
    expect(normalizeIntradayScanSettings({ rules: [] }).rules).toEqual([]);
    // Candles are kept too, after the other rules and each once.
    expect(normalizeIntradayScanSettings({
      rules: ['candle_hammer_bullish', 'candle_doji', 'candle_doji', 'candle_gone', 'intraday_day_low'],
    }).rules).toEqual(['intraday_day_low', 'candle_doji', 'candle_hammer_bullish']);
  });
});

describe('the request', () => {
  const sources = {
    activeInstrument: { exchange: 'X', symbol: 'ABC' },
    watchlists: [
      { id: 1, items: [{ exchange: 'X', symbol: 'ABC' }, { exchange: 'X', symbol: 'DEF' }] },
      { id: 2, items: [{ exchange: 'X', symbol: 'DEF' }, { exchange: 'Y', symbol: 'DEF' }] },
    ],
    ownRules: [],
  };
  const settings = DEFAULT_INTRADAY_SCAN_SETTINGS;
  const base = {
    version: 1, timeFrame: '5m', rules: settings.rules, openingRangeMinutes: 15, volumeFactorPercent: 200, volumeAverageBars: 10,
  };

  it('leaves out the symbols and the bars when everything is scanned', () => {
    expect(intradayScanInput(settings, sources)).toEqual({ ok: true, input: base });
  });

  it('names the chart symbol, or each symbol of the watchlists once', () => {
    expect(intradayScanInput({ ...settings, symbols: 'active-chart', withinBars: 3 }, sources)).toEqual({
      ok: true, input: { ...base, withinBars: 3, targets: [{ exchange: 'X', symbol: 'ABC' }] },
    });
    expect(intradayScanInput({ ...settings, symbols: 'watchlists', watchlistIds: [1, 2] }, sources)).toEqual({
      ok: true,
      input: { ...base, targets: [{ exchange: 'X', symbol: 'ABC' }, { exchange: 'X', symbol: 'DEF' }, { exchange: 'Y', symbol: 'DEF' }] },
    });
  });

  it('of a live scan holds neither symbols nor bars', () => {
    const live = { ...settings, mode: 'live' as const, symbols: 'watchlists' as const, withinBars: 3 };
    expect(intradayScanInput(live, sources)).toEqual({ ok: true, input: base });
  });

  describe('with own rules', () => {
    const signal = (id: string, level: number) => (
      { id, label: `Over ${level}`, enabled: false, conditionType: 'crosses_above' as const, seriesA: {}, seriesB: { staticValue: level } }
    );
    const broken = { ...signal('c', 3), label: 'Broken', seriesA: { indicatorId: 'gone' } };
    const withOwn = { ...sources, ownRules: ownIntradayRules([signal('b', 2), signal('a', 1), broken], []) };
    const input = (...rules: string[]) => intradayScanInput({ ...settings, rules }, withOwn);

    it('describes the chosen ones, in the order of the Signals window, and leaves a deleted one out', () => {
      const result = input('intraday_day_high', 'own:a', 'own:b', 'own:deleted');
      expect(result).toEqual({
        ok: true,
        input: {
          ...base,
          rules: ['intraday_day_high', 'own:b', 'own:a'],
          ownRules: [2, 1].map((value) => ({
            id: `own:${value === 2 ? 'b' : 'a'}`, label: `Over ${value}`, conditionType: 'crosses_above',
            seriesA: { kind: 'ohlc', source: 'close' }, seriesB: { kind: 'constant', value },
          })),
        },
      });
      // Not even the name of the field is there without one.
      const without = input('intraday_day_high', 'own:deleted');
      expect(without.ok && Object.keys(without.input)).not.toContain('ownRules');
    });

    it('names a chosen one that cannot be scanned, and scans the others', () => {
      const result = input('own:a', 'own:c');
      expect(result.ok && result.input.rules).toEqual(['own:a']);
      expect(result.ok && result.notScanned).toContain('"Broken" is not scanned. Its indicator is on no open chart.');
      expect(input('own:c')).toEqual({ ok: false, error: expect.stringContaining('"Broken" is not scanned.') });
      expect(input('own:deleted')).toEqual({ ok: false, error: 'Choose at least one rule.' });
    });

    it('takes no more than the backend does', () => {
      const many = Array.from({ length: MAX_OWN_RULES + 1 }, (_, index) => signal(`r${index}`, index));
      const scan = (count: number) => intradayScanInput(
        { ...settings, rules: many.slice(0, count).map(({ id }) => `own:${id}`) }, { ...sources, ownRules: ownIntradayRules(many, []) });
      expect(scan(MAX_OWN_RULES).ok).toBe(true);
      expect(scan(MAX_OWN_RULES + 1)).toEqual({ ok: false, error: 'Choose at most 32 own signal rules. 33 are chosen.' });
    });
  });

  it('says what is missing', () => {
    expect(intradayScanInput({ ...settings, rules: [] }, sources)).toEqual({ ok: false, error: 'Choose at least one rule.' });
    expect(intradayScanInput({ ...settings, symbols: 'active-chart' }, { ...sources, activeInstrument: null }).ok).toBe(false);
    expect(intradayScanInput({ ...settings, symbols: 'watchlists' }, sources).ok).toBe(false);
  });
});

describe('the texts', () => {
  it('write bar times in the market time zone they are given', () => {
    expect(intradayBarText(match(), 330)).toBe('2026-10-01 10:15–10:20');
    expect(intradayBarText(match(), 0)).toBe('2026-10-01 04:45–04:50');
    expect(intradayBarText(match(), -300)).toBe('2026-09-30 23:45–23:50');
    const exchanges = [{ exchange: 'X', tradingDay: '2026-10-01', lastBarEndUs: START + 5 * MINUTE }];
    expect(intradayExchangesText(exchanges, () => 330)).toBe('X 2026-10-01 up to 10:20');
  });

  it('name one time zone only when all exchanges share it', () => {
    expect(sharedTimeZoneText(['X', 'Y'], () => 330)).toBe('UTC+05:30');
    expect(sharedTimeZoneText(['X', 'Y'], (name) => (name === 'X' ? 330 : 0))).toBeNull();
  });

  it('sort by each column, with the newest bar first among equals', () => {
    const rows = [
      { match: match({ symbol: 'B', volumeRatio: 3, ruleId: 'intraday_volume_spike' }) },
      { match: match({ symbol: 'A', barStartUs: START + 5 * MINUTE, barEndUs: START + 10 * MINUTE }) },
      { match: match({ symbol: 'A' }) },
      { match: match({ symbol: 'C', volumeRatio: 5, ruleId: 'intraday_volume_spike' }) },
    ];
    const names = (column: 'bar' | 'symbol' | 'rule' | 'volume', descending: boolean) =>
      sortIntradayRows(rows, { column, descending }).map(({ match: { symbol, barStartUs } }) => `${symbol}${(barStartUs - START) / MINUTE}`);
    expect(names('bar', true)).toEqual(['A5', 'A0', 'B0', 'C0']);
    expect(names('bar', false)).toEqual(['A0', 'B0', 'C0', 'A5']);
    expect(names('symbol', false)).toEqual(['A5', 'A0', 'B0', 'C0']);
    expect(names('rule', true)).toEqual(['B0', 'C0', 'A5', 'A0']);
    expect(names('volume', true)).toEqual(['C0', 'B0', 'A5', 'A0']);
    expect(names('volume', false)).toEqual(['B0', 'C0', 'A5', 'A0']);
  });

  it('sort own rules after the others, by name', () => {
    const rows = [
      match({ symbol: '1', ruleId: 'own:a', ruleLabel: 'Second' }), match({ symbol: '2', ruleId: 'own:b', ruleLabel: 'First' }),
      match({ symbol: '3', ruleId: 'signal_death_cross' }), match({ symbol: '4', ruleId: 'own:c', ruleLabel: 'First' }),
    ].map((item) => ({ match: item }));
    expect(sortIntradayRows(rows, { column: 'rule', descending: false }).map((row) => row.match.symbol)).toEqual(['3', '2', '4', '1']);
  });

  it('name an own rule in the notes', () => {
    const note = { exchange: 'X', symbol: 'A', ruleId: 'own:a', ruleLabel: 'My cross', message: 'No bar.' };
    expect(intradayScanWarnings({ skipped: [], notEvaluated: [note], failed: [] }).information)
      .toEqual([{ title: 'My cross: not evaluated for 1 symbol', warnings: ['No bar. X:A'] }]);
  });

  it('put what the user can act on first, and count the rest', () => {
    const x = (symbol: string) => ({ exchange: 'X', symbol });
    const grouped = intradayScanWarnings({
      skipped: [
        { ...x('A'), reason: 'noBars' }, { ...x('B'), reason: 'noBars' }, { ...x('C'), reason: 'barsNotCurrent' },
        { ...x('D'), reason: 'olderDay' }, { ...x('E'), reason: 'noClosedBar' },
      ],
      notEvaluated: [
        { ...x('F'), ruleId: 'intraday_opening_range_high', message: 'The opening range holds 9 of 15 minutes.' },
        { ...x('G'), ruleId: 'intraday_opening_range_high', message: 'The opening range holds 9 of 15 minutes.' },
        { ...x('H'), ruleId: 'intraday_volume_spike', message: 'The bars hold no volume.' },
      ],
      failed: [{ ...x('I'), ruleId: null, message: 'The file is damaged.' }],
    });
    expect(grouped).toEqual({
      attention: [
        'X:I: The file is damaged.',
        '1 symbol has 1-minute bars that are out of date: X:C. Use Rebuild bars in File > Intraday Settings.',
      ],
      information: [
        { title: '2 symbols have no intraday data', warnings: ['X:A, X:B'] },
        { title: '1 symbol has no bar on the latest trading day', warnings: ['X:D'] },
        { title: '1 symbol has no closed bar yet on the latest day', warnings: ['X:E'] },
        { title: 'Opening range high: not evaluated for 2 symbols', warnings: ['The opening range holds 9 of 15 minutes. X:F, X:G'] },
        { title: 'Volume spike: not evaluated for 1 symbol', warnings: ['The bars hold no volume. X:H'] },
      ],
    });
    expect(intradayWarningsText(grouped).split('\n')).toHaveLength(12);
  });
});
