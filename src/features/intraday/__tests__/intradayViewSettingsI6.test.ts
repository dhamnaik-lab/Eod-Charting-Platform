import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { IntradaySettingsInput, IntradaySettingsResult, IntradaySettingsValues } from '@/platform';
import {
  chartClockInUse,
  DEFAULT_CHART_CLOCK,
  INTRADAY_CHART_CLOCK_KEY,
  intradaySettingsForExchange,
  loadIntradayViewSettings,
  normalizeChartClock,
  onIntradayViewSettingsChanged,
  pcUtcOffsetMinutesNow,
  readChartClock,
  resetIntradayViewSettings,
  setChartsShowDatabaseZone,
  weekStartsFingerprint,
  weekStartsOnForExchange,
  whenIntradayViewSettingsRead,
  writeChartClock,
} from '@/features/intraday/intradayViewSettings';

// IEOD-01 I6: the settings the charts go by, held once per open database.

const NEUTRAL: IntradaySettingsValues = {
  filtering: 'show24Hours', filterWeekends: false,
  daySessionStart: '00:00', daySessionEnd: '00:00', nightSessionStart: '00:00', nightSessionEnd: '00:00',
  dailyBarsUse: 'exchangeTime', firstDayOfWeek: 'monday', marketTimeZone: '+00:00',
  dailyChartsRead: 'dailyFileWhenPresent', barTimeShows: 'start',
};

function apiWith(database: Partial<IntradaySettingsValues>, exchanges: Record<string, Partial<IntradaySettingsValues>> = {}) {
  const calls: IntradaySettingsInput[] = [];
  return {
    calls,
    getIntradaySettings: async (input: IntradaySettingsInput): Promise<IntradaySettingsResult> => {
      calls.push(input);
      const own = input.exchange ? exchanges[input.exchange] : undefined;
      return {
        version: 1,
        exchange: input.exchange ?? null,
        source: own ? 'exchange' : 'database',
        settings: { ...NEUTRAL, ...database, ...own },
        exchangesWithOwnSettings: Object.keys(exchanges),
        pcUtcOffsetMinutes: 330,
      };
    },
  };
}

function memoryStorage() {
  const held = new Map<string, string>();
  return {
    held,
    getItem: (key: string) => held.get(key) ?? null,
    setItem: (key: string, value: string) => { held.set(key, value); },
  };
}

describe('IEOD-01 I6 the settings the charts go by', () => {
  beforeEach(() => resetIntradayViewSettings());

  it('starts on the neutral settings: Monday weeks, UTC market, nothing filtered', () => {
    expect(weekStartsOnForExchange('XCH')).toBe('monday');
    expect(intradaySettingsForExchange(null).marketUtcOffsetMinutes).toBe(0);
    expect(intradaySettingsForExchange('XCH').filtering).toBe('show24Hours');
  });

  it("reads the database's settings and each exchange name's own copy", async () => {
    const api = apiWith({ marketTimeZone: '+05:30' }, { XCH: { firstDayOfWeek: 'sunday', barTimeShows: 'end' } });
    const heard = vi.fn();
    const stop = onIntradayViewSettingsChanged(heard);
    await loadIntradayViewSettings(api);
    stop();
    expect(api.calls).toEqual([{ version: 1, exchange: null }, { version: 1, exchange: 'XCH' }]);
    expect(heard).toHaveBeenCalledTimes(1);
    expect(intradaySettingsForExchange('OTHER').marketUtcOffsetMinutes).toBe(330);
    expect(weekStartsOnForExchange('OTHER')).toBe('monday');
    // The name is matched as it is stored: trimmed, in capitals.
    expect(weekStartsOnForExchange(' xch ')).toBe('sunday');
    expect(intradaySettingsForExchange('XCH').barTimeShows).toBe('end');
    expect(pcUtcOffsetMinutesNow()).toBe(330);
    expect(weekStartsFingerprint()).toBe('["monday",[["XCH","sunday"]]]');
  });

  it('tells its listeners only when something changed', async () => {
    const api = apiWith({ marketTimeZone: '+05:30' });
    await loadIntradayViewSettings(api);
    const heard = vi.fn();
    const stop = onIntradayViewSettingsChanged(heard);
    await loadIntradayViewSettings(api);
    expect(heard).not.toHaveBeenCalled();
    await loadIntradayViewSettings(apiWith({ marketTimeZone: '-05:00' }));
    expect(heard).toHaveBeenCalledTimes(1);
    resetIntradayViewSettings();
    expect(heard).toHaveBeenCalledTimes(2);
    resetIntradayViewSettings();
    expect(heard).toHaveBeenCalledTimes(2);
    stop();
  });

  it('keeps what it held when a read fails, and drops an answer for a database that was closed', async () => {
    await loadIntradayViewSettings(apiWith({ firstDayOfWeek: 'saturday' }));
    await loadIntradayViewSettings({ getIntradaySettings: async () => { throw new Error('busy'); } });
    expect(weekStartsOnForExchange('XCH')).toBe('saturday');

    let release: (value: IntradaySettingsResult) => void = () => {};
    const slow = loadIntradayViewSettings({
      getIntradaySettings: () => new Promise<IntradaySettingsResult>((resolve) => { release = resolve; }),
    });
    resetIntradayViewSettings();
    release({
      version: 1, exchange: null, source: 'database', settings: { ...NEUTRAL, firstDayOfWeek: 'friday' },
      exchangesWithOwnSettings: [], pcUtcOffsetMinutes: 0,
    });
    await slow;
    expect(weekStartsOnForExchange('XCH')).toBe('monday');
  });

  it('lets a chart wait for the read that is under way', async () => {
    let release: (value: IntradaySettingsResult) => void = () => {};
    const load = loadIntradayViewSettings({
      getIntradaySettings: () => new Promise<IntradaySettingsResult>((resolve) => { release = resolve; }),
    });
    let waited = false;
    const waiting = whenIntradayViewSettingsRead().then(() => { waited = true; });
    await Promise.resolve();
    expect(waited).toBe(false);
    release({
      version: 1, exchange: null, source: 'database', settings: { ...NEUTRAL, barTimeShows: 'end' },
      exchangesWithOwnSettings: [], pcUtcOffsetMinutes: 0,
    });
    await waiting;
    await load;
    expect(intradaySettingsForExchange('XCH').barTimeShows).toBe('end');
    await expect(whenIntradayViewSettingsRead()).resolves.toBeUndefined();
    await expect(loadIntradayViewSettings(null)).resolves.toBeUndefined();
  });
});

describe('the one time zone of a database with a broker', () => {
  it('is what its charts show, whatever the chart clock or an exchange says', async () => {
    const storage = memoryStorage();
    writeChartClock({ kind: 'utc' }, storage);
    await loadIntradayViewSettings(apiWith({ marketTimeZone: '+05:30' }, { BINANCE: { marketTimeZone: '+00:00' } }));
    expect(chartClockInUse(storage)).toEqual({ kind: 'utc' });
    const heard = vi.fn();
    const stop = onIntradayViewSettingsChanged(heard);
    setChartsShowDatabaseZone(true);
    setChartsShowDatabaseZone(true);
    expect(heard).toHaveBeenCalledTimes(1);
    expect(chartClockInUse(storage)).toEqual({ kind: 'offset', minutes: 330 });
    // A local database again: its clock is as it was.
    setChartsShowDatabaseZone(false);
    expect(chartClockInUse(storage)).toEqual({ kind: 'utc' });
    expect(heard).toHaveBeenCalledTimes(2);
    stop();
  });
});

describe('IEOD-01 I6 the chart clock of this app', () => {
  it("is the PC's local time on a new install and for anything unreadable", () => {
    expect(readChartClock(null)).toEqual(DEFAULT_CHART_CLOCK);
    expect(readChartClock(memoryStorage())).toEqual({ kind: 'pcLocal' });
    const storage = memoryStorage();
    storage.held.set(INTRADAY_CHART_CLOCK_KEY, '{not json');
    expect(readChartClock(storage)).toEqual({ kind: 'pcLocal' });
    expect(normalizeChartClock({ kind: 'offset', minutes: 7 })).toEqual({ kind: 'pcLocal' });
    expect(normalizeChartClock({ kind: 'offset', minutes: 345 })).toEqual({ kind: 'offset', minutes: 345 });
    expect(normalizeChartClock({ kind: 'exchange' })).toEqual({ kind: 'pcLocal' });
  });

  it('is kept in the app storage and tells the charts when it changed', () => {
    const storage = memoryStorage();
    const heard = vi.fn();
    const stop = onIntradayViewSettingsChanged(heard);
    expect(writeChartClock({ kind: 'market' }, storage)).toEqual({ kind: 'market' });
    expect(readChartClock(storage)).toEqual({ kind: 'market' });
    expect(heard).toHaveBeenCalledTimes(1);
    writeChartClock({ kind: 'market' }, storage);
    expect(heard).toHaveBeenCalledTimes(1);
    writeChartClock({ kind: 'offset', minutes: -300 }, storage);
    expect(JSON.parse(storage.held.get(INTRADAY_CHART_CLOCK_KEY) ?? '')).toEqual({ kind: 'offset', minutes: -300 });
    expect(heard).toHaveBeenCalledTimes(2);
    stop();
  });

  it('stays as it was when the storage refuses the write', () => {
    const storage = { getItem: () => null, setItem: () => { throw new Error('full'); } };
    expect(writeChartClock({ kind: 'utc' }, storage)).toEqual({ kind: 'pcLocal' });
  });
});
