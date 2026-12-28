import { describe, expect, it } from 'vitest';
import type { ChartTimeframe } from '@/engine/types';
import {
  CHART_TIMEFRAME_PREFERENCES_KEY,
  DEFAULT_FAVORITE_CHART_TIMEFRAMES,
  MAX_CUSTOM_CHART_TIMEFRAMES,
  addCustomChartTimeframe,
  buildChartTimeframeGroups,
  buildCustomChartTimeframe,
  chartTimeframeAvailability,
  chartTimeframeButtonLabel,
  chartTimeframeGroupId,
  chartTimeframeName,
  chartTimeframeTooltip,
  defaultChartTimeframePreferences,
  isBuiltInChartTimeframe,
  normalizeChartTimeframe,
  normalizeChartTimeframePreferences,
  readChartTimeframePreferences,
  removeCustomChartTimeframe,
  sortChartTimeframes,
  toggleCollapsedChartTimeframeGroup,
  toggleFavoriteChartTimeframe,
  writeChartTimeframePreferences,
} from '@/features/charts/chartTimeFrameMenu';
import { parsePersistedWorkspace } from '@/features/workspace/workspacePersistence';

function memoryStorage(initial: Record<string, string> = {}) {
  const values = new Map(Object.entries(initial));
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => {
      values.set(key, value);
    },
  };
}

describe('IEOD-01 I6 one saved form of a chart time frame', () => {
  it('keeps the five letters and the intraday text forms', () => {
    for (const timeframe of ['D', 'W', 'M', 'Q', 'Y', '1t', '100t', '30s', '5m', '45m', '4h', '3D', '2W', '6M']) {
      expect(normalizeChartTimeframe(timeframe)).toBe(timeframe);
    }
  });

  it('folds equal forms into one', () => {
    expect(normalizeChartTimeframe('1D')).toBe('D');
    expect(normalizeChartTimeframe('1W')).toBe('W');
    expect(normalizeChartTimeframe('1M')).toBe('M');
    expect(normalizeChartTimeframe('3M')).toBe('Q');
    expect(normalizeChartTimeframe('12M')).toBe('Y');
    expect(normalizeChartTimeframe('60m')).toBe('1h');
    expect(normalizeChartTimeframe('120m')).toBe('2h');
  });

  it('refuses what a chart cannot show', () => {
    // `100r` is a chart time frame since range bars are built (phase I8).
    for (const value of ['', '0m', '5x', '1440m', '24h', '3600s', '10001t', '13M', '10001r', '0r', 5, null, undefined, {}]) {
      expect(normalizeChartTimeframe(value)).toBeNull();
    }
  });
});

describe('IEOD-01 I6 time frame labels', () => {
  it('names a time frame for the button, the menu and the tooltip', () => {
    expect(chartTimeframeButtonLabel('5m')).toBe('5m');
    expect(chartTimeframeButtonLabel('D')).toBe('D');
    expect(chartTimeframeName('1t')).toBe('1 tick');
    expect(chartTimeframeName('1000t')).toBe('1000 ticks');
    expect(chartTimeframeName('30s')).toBe('30 seconds');
    expect(chartTimeframeName('1m')).toBe('1 minute');
    expect(chartTimeframeName('4h')).toBe('4 hours');
    expect(chartTimeframeName('D')).toBe('1 day');
    expect(chartTimeframeName('W')).toBe('1 week');
    expect(chartTimeframeName('M')).toBe('1 month');
    expect(chartTimeframeName('Q')).toBe('3 months');
    expect(chartTimeframeName('6M')).toBe('6 months');
    expect(chartTimeframeName('Y')).toBe('12 months');
    expect(chartTimeframeName('3D')).toBe('3 days');
  });

  it('keeps the words the five old buttons had', () => {
    expect((['D', 'W', 'M', 'Q', 'Y'] as ChartTimeframe[]).map(chartTimeframeTooltip)).toEqual([
      'Daily', 'Weekly', 'Monthly', 'Quarterly', 'Yearly',
    ]);
    expect(chartTimeframeTooltip('5m')).toBe('5 minutes');
  });
});

describe('IEOD-01 I6 the menu groups', () => {
  it('lists the built-in entries of the design', () => {
    const groups = buildChartTimeframeGroups([]);
    expect(groups.map((group) => [group.title, group.entries])).toEqual([
      ['Ticks', ['1t', '10t', '100t', '1000t']],
      ['Seconds', ['1s', '5s', '10s', '15s', '30s', '45s']],
      ['Minutes', ['1m', '2m', '3m', '5m', '10m', '15m', '30m', '45m']],
      ['Hours', ['1h', '2h', '3h', '4h']],
      ['Days', ['D', 'W', 'M', 'Q', '6M', 'Y']],
      ['Ranges', ['1r', '10r', '100r', '1000r']],
    ]);
  });

  it('puts a custom interval in its group, in order of length', () => {
    const groups = buildChartTimeframeGroups(['7m', '2W', '250t', '3D']);
    expect(groups.find((group) => group.id === 'minutes')?.entries).toEqual([
      '1m', '2m', '3m', '5m', '7m', '10m', '15m', '30m', '45m',
    ]);
    expect(groups.find((group) => group.id === 'ticks')?.entries).toEqual(['1t', '10t', '100t', '250t', '1000t']);
    expect(groups.find((group) => group.id === 'days')?.entries).toEqual(['D', '3D', 'W', '2W', 'M', 'Q', '6M', 'Y']);
    expect(chartTimeframeGroupId('7m')).toBe('minutes');
    expect(chartTimeframeGroupId('2W')).toBe('days');
    expect(isBuiltInChartTimeframe('5m')).toBe(true);
    expect(isBuiltInChartTimeframe('7m')).toBe(false);
  });
});

describe('IEOD-01 I6 add custom interval', () => {
  it('builds a time frame from a number and a unit', () => {
    expect(buildCustomChartTimeframe('7', 'minute')).toEqual({ ok: true, timeframe: '7m' });
    expect(buildCustomChartTimeframe(' 250 ', 'tick')).toEqual({ ok: true, timeframe: '250t' });
    expect(buildCustomChartTimeframe('20', 'second')).toEqual({ ok: true, timeframe: '20s' });
    expect(buildCustomChartTimeframe('3', 'day')).toEqual({ ok: true, timeframe: '3D' });
    expect(buildCustomChartTimeframe('2', 'week')).toEqual({ ok: true, timeframe: '2W' });
  });

  it('folds equal forms into the one saved form', () => {
    expect(buildCustomChartTimeframe('120', 'minute')).toEqual({ ok: true, timeframe: '2h' });
    expect(buildCustomChartTimeframe('3', 'month')).toEqual({ ok: true, timeframe: 'Q' });
    expect(buildCustomChartTimeframe('12', 'month')).toEqual({ ok: true, timeframe: 'Y' });
    expect(buildCustomChartTimeframe('1', 'day')).toEqual({ ok: true, timeframe: 'D' });
  });

  it('refuses a number outside the limits and says the limits', () => {
    expect(buildCustomChartTimeframe('0', 'minute')).toEqual({
      ok: false, error: 'Type a whole number from 1 to 1,439 minutes.',
    });
    expect(buildCustomChartTimeframe('1440', 'minute').ok).toBe(false);
    expect(buildCustomChartTimeframe('24', 'hour')).toEqual({
      ok: false, error: 'Type a whole number from 1 to 23 hours.',
    });
    expect(buildCustomChartTimeframe('10001', 'tick')).toEqual({
      ok: false, error: 'Type a whole number from 1 to 10,000 ticks.',
    });
    for (const text of ['', 'abc', '1.5', '-3', '5m', '1e3']) {
      expect(buildCustomChartTimeframe(text, 'second').ok).toBe(false);
    }
  });
});

describe('IEOD-01 I6 what the stored data can build', () => {
  it('holds nothing back while the coverage is not known, and never a daily frame', () => {
    expect(chartTimeframeAvailability('30s', undefined, 'BANKNIFTY')).toEqual({ available: true, reason: null });
    for (const finest of ['1t', '1m', null] as const) {
      for (const timeframe of ['D', 'W', 'M', 'Q', 'Y', '3D', '6M'] as ChartTimeframe[]) {
        expect(chartTimeframeAvailability(timeframe, finest, 'BANKNIFTY').available).toBe(true);
      }
    }
  });

  it('offers every frame when ticks are stored', () => {
    for (const timeframe of ['1t', '100t', '30s', '5m', '4h'] as ChartTimeframe[]) {
      expect(chartTimeframeAvailability(timeframe, '1t', 'BTCUSD')).toEqual({ available: true, reason: null });
    }
  });

  it('gives the reason when only 1-minute bars are stored', () => {
    expect(chartTimeframeAvailability('30s', '1m', 'BANKNIFTY')).toEqual({
      available: false,
      reason: 'BANKNIFTY has 1-minute bars; 30 seconds needs ticks',
    });
    expect(chartTimeframeAvailability('100t', '1m', 'BANKNIFTY').reason).toBe(
      'BANKNIFTY has 1-minute bars; 100 ticks needs ticks',
    );
    expect(chartTimeframeAvailability('5m', '1m', 'BANKNIFTY').available).toBe(true);
    expect(chartTimeframeAvailability('2h', '1m', 'BANKNIFTY').available).toBe(true);
  });

  it('offers seconds, and no ticks, when 1-second bars are stored', () => {
    for (const timeframe of ['1s', '30s', '5m', '2h'] as ChartTimeframe[]) {
      expect(chartTimeframeAvailability(timeframe, '1s', 'TCS')).toEqual({ available: true, reason: null });
    }
    expect(chartTimeframeAvailability('100t', '1s', 'TCS').reason).toBe('TCS has 1-second bars; 100 ticks needs ticks');
    expect(chartTimeframeAvailability('10r', '1s', 'TCS', '0.05').available).toBe(false);
  });

  it('gives the reason when no intraday data is stored', () => {
    expect(chartTimeframeAvailability('5m', null, 'RELIANCE')).toEqual({
      available: false,
      reason: 'RELIANCE has no intraday data; 5 minutes needs 1-minute bars or ticks',
    });
    expect(chartTimeframeAvailability('10t', null, null).reason).toBe(
      'This symbol has no intraday data; 10 ticks needs ticks',
    );
  });
});

describe('IEOD-01 I6 favourites and custom intervals kept on this PC', () => {
  it('starts with the five buttons the header has always had', () => {
    expect(DEFAULT_FAVORITE_CHART_TIMEFRAMES).toEqual(['D', 'W', 'M', 'Q', 'Y']);
    expect(readChartTimeframePreferences(memoryStorage())).toEqual({
      favorites: ['D', 'W', 'M', 'Q', 'Y'], custom: [], collapsedGroups: [],
    });
    expect(readChartTimeframePreferences(null)).toEqual(defaultChartTimeframePreferences());
  });

  it('adds a star in menu order and takes it away again', () => {
    let preferences = defaultChartTimeframePreferences();
    preferences = toggleFavoriteChartTimeframe(preferences, '5m');
    preferences = toggleFavoriteChartTimeframe(preferences, '1t');
    preferences = toggleFavoriteChartTimeframe(preferences, '1h');
    expect(preferences.favorites).toEqual(['1t', '5m', '1h', 'D', 'W', 'M', 'Q', 'Y']);
    preferences = toggleFavoriteChartTimeframe(preferences, 'Q');
    expect(preferences.favorites).toEqual(['1t', '5m', '1h', 'D', 'W', 'M', 'Y']);
    expect(sortChartTimeframes(['Y', '4h', '30s', 'D', '1m', '6M', 'W'])).toEqual(['30s', '1m', '4h', 'D', 'W', '6M', 'Y']);
  });

  it('adds a custom interval once and removes it with its toolbar button', () => {
    let preferences = addCustomChartTimeframe(defaultChartTimeframePreferences(), '7m');
    expect(addCustomChartTimeframe(preferences, '7m')).toBe(preferences);
    expect(addCustomChartTimeframe(preferences, '5m')).toBe(preferences);
    preferences = toggleFavoriteChartTimeframe(preferences, '7m');
    expect(preferences).toMatchObject({ custom: ['7m'], favorites: ['7m', 'D', 'W', 'M', 'Q', 'Y'] });
    preferences = removeCustomChartTimeframe(preferences, '7m');
    expect(preferences).toMatchObject({ custom: [], favorites: ['D', 'W', 'M', 'Q', 'Y'] });
  });

  it('stops at the most custom intervals it keeps', () => {
    let preferences = defaultChartTimeframePreferences();
    for (let count = 0; count < MAX_CUSTOM_CHART_TIMEFRAMES + 5; count += 1) {
      preferences = addCustomChartTimeframe(preferences, `${101 + count}t` as ChartTimeframe);
    }
    expect(preferences.custom).toHaveLength(MAX_CUSTOM_CHART_TIMEFRAMES);
  });

  it('folds and unfolds a group', () => {
    let preferences = toggleCollapsedChartTimeframeGroup(defaultChartTimeframePreferences(), 'ticks');
    expect(preferences.collapsedGroups).toEqual(['ticks']);
    preferences = toggleCollapsedChartTimeframeGroup(preferences, 'ticks');
    expect(preferences.collapsedGroups).toEqual([]);
  });

  it('writes and reads back, dropping what is not a time frame', () => {
    const storage = memoryStorage();
    const written = writeChartTimeframePreferences(
      { favorites: ['Y', '5m', '7m', 'D'], custom: ['7m'], collapsedGroups: ['seconds'] },
      storage,
    );
    expect(written).toEqual({ favorites: ['5m', '7m', 'D', 'Y'], custom: ['7m'], collapsedGroups: ['seconds'] });
    expect(readChartTimeframePreferences(storage)).toEqual(written);

    const damaged = memoryStorage({
      [CHART_TIMEFRAME_PREFERENCES_KEY]: JSON.stringify({
        favorites: ['5m', 'nonsense', '9m', '60m', 5],
        custom: ['5m', '1D', 'bad', '11m'],
        collapsedGroups: ['ticks', 'nope'],
      }),
    });
    // 9m is no built-in entry and no custom interval, so it is no favourite.
    expect(readChartTimeframePreferences(damaged)).toEqual({
      favorites: ['5m', '1h'], custom: ['11m'], collapsedGroups: ['ticks'],
    });
    expect(readChartTimeframePreferences(memoryStorage({ [CHART_TIMEFRAME_PREFERENCES_KEY]: '{not json' }))).toEqual(
      defaultChartTimeframePreferences(),
    );
  });

  it('keeps an empty list of favourites when that was chosen', () => {
    expect(normalizeChartTimeframePreferences({ favorites: [], custom: [] }).favorites).toEqual([]);
    expect(normalizeChartTimeframePreferences({ custom: [] }).favorites).toEqual(['D', 'W', 'M', 'Q', 'Y']);
    expect(normalizeChartTimeframePreferences('x')).toEqual(defaultChartTimeframePreferences());
  });
});

describe('IEOD-01 I6 saved workspaces', () => {
  function workspaceWith(timeframe: unknown): string {
    return JSON.stringify({
      version: 1,
      activeChartTabId: 'tab-1',
      chartTabs: [{
        id: 'tab-1', title: 'BTCUSD', instrument: null, timeframe, chartType: 'candles', renkoBrickSize: 10,
        viewport: { startIndex: 0, endIndex: 120 }, indicators: [], drawings: [], indicatorPaneHeight: 160,
        sheets: [], activeSheetId: null, layoutMode: 'single',
      }],
    });
  }

  it('loads the five letters as before', () => {
    for (const timeframe of ['D', 'W', 'M', 'Q', 'Y']) {
      expect(parsePersistedWorkspace(workspaceWith(timeframe))?.chartTabs[0].timeframe).toBe(timeframe);
    }
  });

  it('loads an intraday or several-day time frame, in its one saved form', () => {
    expect(parsePersistedWorkspace(workspaceWith('5m'))?.chartTabs[0].timeframe).toBe('5m');
    expect(parsePersistedWorkspace(workspaceWith('100t'))?.chartTabs[0].timeframe).toBe('100t');
    expect(parsePersistedWorkspace(workspaceWith('3D'))?.chartTabs[0].timeframe).toBe('3D');
    expect(parsePersistedWorkspace(workspaceWith('60m'))?.chartTabs[0].timeframe).toBe('1h');
  });

  it('opens a daily chart for anything else', () => {
    for (const timeframe of ['bogus', '', null, 7, '0m']) {
      expect(parsePersistedWorkspace(workspaceWith(timeframe))?.chartTabs[0].timeframe).toBe('D');
    }
  });
});
