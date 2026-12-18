import { describe, expect, it } from 'vitest';
import type { IntradaySettingsResult, IntradaySettingsValues } from '@/platform';
import { neutralIntradaySettings } from '@/features/intraday/intradaySettings';
import {
  buildRemoveCopyInput,
  buildSaveInput,
  chartClockChoices,
  chartClockFromForm,
  chartClockToForm,
  saveResultLines,
  settingsNeedSaving,
  settingsSourceText,
  utcOffsetChoices,
} from '@/features/intraday/intradaySettingsForm';
import {
  checkIntradaySettingsValues,
  intradaySettingsFromValues,
  intradaySettingsToValues,
} from '@/features/intraday/intradaySettingsValues';

// IEOD-01 I6: the Intraday settings between the bridge, the rules and the dialog.

const NEUTRAL: IntradaySettingsValues = {
  filtering: 'show24Hours', filterWeekends: false,
  daySessionStart: '00:00', daySessionEnd: '00:00', nightSessionStart: '00:00', nightSessionEnd: '00:00',
  dailyBarsUse: 'exchangeTime', firstDayOfWeek: 'monday', marketTimeZone: '+00:00',
  dailyChartsRead: 'dailyFileWhenPresent', barTimeShows: 'start',
};

function result(source: IntradaySettingsResult['source'], settings = NEUTRAL): IntradaySettingsResult {
  return { version: 1, exchange: null, source, settings, exchangesWithOwnSettings: [], pcUtcOffsetMinutes: 0 };
}

describe('IEOD-01 I6 settings as text', () => {
  it('writes the neutral settings as the text the backend stores', () => {
    expect(intradaySettingsToValues(neutralIntradaySettings(0))).toEqual(NEUTRAL);
    expect(intradaySettingsToValues(neutralIntradaySettings(-300)).marketTimeZone).toBe('-05:00');
  });

  it('reads text back into settings, and checks it with the rules of phase I2', () => {
    const values: IntradaySettingsValues = {
      ...NEUTRAL, filtering: 'dayAndNightSessions', daySessionStart: '09:00', daySessionEnd: '17:00',
      nightSessionStart: '18:00', nightSessionEnd: '02:30', dailyBarsUse: 'sessionTimes', marketTimeZone: '+05:30',
    };
    const checked = checkIntradaySettingsValues(values);
    expect(checked.ok).toBe(true);
    if (!checked.ok) return;
    expect(checked.settings.daySession).toEqual({ startMinute: 540, endMinute: 1_020 });
    expect(checked.settings.nightSession).toEqual({ startMinute: 1_080, endMinute: 150 });
    expect(checked.settings.marketUtcOffsetMinutes).toBe(330);
    expect(intradaySettingsToValues(checked.settings)).toEqual(values);
  });

  it('says what is wrong with a time or an offset', () => {
    expect(checkIntradaySettingsValues({ ...NEUTRAL, daySessionStart: '' }))
      .toEqual({ ok: false, message: 'The day session start must be a time as HH:MM, such as 09:00.' });
    expect(checkIntradaySettingsValues({ ...NEUTRAL, nightSessionEnd: '24:00' }).ok).toBe(false);
    const offset = checkIntradaySettingsValues({ ...NEUTRAL, marketTimeZone: '+05:20' });
    expect(offset.ok).toBe(false);
    // A filter needs the session it shows.
    expect(checkIntradaySettingsValues({ ...NEUTRAL, filtering: 'daySessionOnly' }).ok).toBe(false);
  });

  it('falls back to the neutral settings when an answer cannot be used', () => {
    expect(intradaySettingsFromValues(null)).toEqual(neutralIntradaySettings(0));
    expect(intradaySettingsFromValues({ ...NEUTRAL, marketTimeZone: 'nonsense' })).toEqual(neutralIntradaySettings(0));
    expect(intradaySettingsFromValues({ ...NEUTRAL, marketTimeZone: '+09:00' }).marketUtcOffsetMinutes).toBe(540);
  });
});

describe('IEOD-01 I6 the settings dialog rules', () => {
  it('offers every market time zone from -12:00 to +14:00 in steps of 15 minutes, and names no market', () => {
    const choices = utcOffsetChoices();
    expect(choices).toHaveLength(105);
    expect(choices[0]).toEqual({ value: '-12:00', label: 'UTC-12:00' });
    expect(choices.find((choice) => choice.value === '+00:00')?.label).toBe('UTC');
    expect(choices.find((choice) => choice.value === '+05:45')?.label).toBe('UTC+05:45');
    expect(choices[choices.length - 1]).toEqual({ value: '+14:00', label: 'UTC+14:00' });
  });

  it("saves the database's settings with a null exchange and an exchange name's in capitals", () => {
    expect(buildSaveInput({ kind: 'database' }, NEUTRAL))
      .toEqual({ ok: true, input: { version: 1, exchange: null, settings: NEUTRAL } });
    expect(buildSaveInput({ kind: 'exchange', name: ' xch ' }, NEUTRAL))
      .toEqual({ ok: true, input: { version: 1, exchange: 'XCH', settings: NEUTRAL } });
    expect(buildSaveInput({ kind: 'exchange', name: '  ' }, NEUTRAL).ok).toBe(false);
    expect(buildSaveInput({ kind: 'database' }, { ...NEUTRAL, marketTimeZone: '+05:20' }).ok).toBe(false);
  });

  it("removes an exchange name's copy by sending no settings", () => {
    expect(buildRemoveCopyInput({ kind: 'exchange', name: 'xch' }))
      .toEqual({ ok: true, input: { version: 1, exchange: 'XCH', settings: null } });
    expect(buildRemoveCopyInput({ kind: 'database' }).ok).toBe(false);
  });

  it('does not store settings nobody changed, so a new database keeps waiting for its first import', () => {
    expect(settingsNeedSaving({ kind: 'database' }, result('default'), NEUTRAL)).toBe(false);
    expect(settingsNeedSaving({ kind: 'database' }, result('database'), NEUTRAL)).toBe(false);
    expect(settingsNeedSaving({ kind: 'database' }, result('database'), { ...NEUTRAL, barTimeShows: 'end' })).toBe(true);
    // An exchange name without its own copy gets one by saving, changed or not.
    expect(settingsNeedSaving({ kind: 'exchange', name: 'XCH' }, result('database'), NEUTRAL)).toBe(true);
    expect(settingsNeedSaving({ kind: 'exchange', name: 'XCH' }, result('exchange'), NEUTRAL)).toBe(false);
    expect(settingsNeedSaving({ kind: 'database' }, null, NEUTRAL)).toBe(true);
  });

  it('says whose settings are on screen', () => {
    expect(settingsSourceText({ kind: 'database' }, result('default'))).toContain('Nothing is saved yet');
    expect(settingsSourceText({ kind: 'exchange', name: '' }, null)).toBe('Type or choose the exchange name.');
    expect(settingsSourceText({ kind: 'exchange', name: 'xch' }, result('database')))
      .toBe("XCH uses the database's settings. Saving here gives XCH its own copy.");
    expect(settingsSourceText({ kind: 'exchange', name: 'xch' }, result('exchange')))
      .toContain('XCH has its own settings.');
  });

  it('reports what a save did, and what it could not do yet', () => {
    expect(saveResultLines({ version: 1, saved: result('database'), dailyFilesBuilt: 0, dailyFilesRemoved: 0, dailyFilesPending: null }))
      .toEqual(['The settings are saved. Open intraday charts read their bars again.']);
    const lines = saveResultLines({
      version: 1, saved: result('exchange'), dailyFilesBuilt: 1, dailyFilesRemoved: 2, dailyFilesPending: 'The price store is busy.',
    });
    expect(lines).toContain('1 daily file was built from intraday data.');
    expect(lines).toContain('2 built daily files were removed.');
    expect(lines[lines.length - 1]).toContain('The price store is busy.');
  });

  it('reads and writes the four chart clocks', () => {
    expect(chartClockToForm({ kind: 'pcLocal' })).toEqual({ kind: 'pcLocal', offsetText: '' });
    expect(chartClockToForm({ kind: 'offset', minutes: -210 })).toEqual({ kind: 'offset', offsetText: '-03:30' });
    expect(chartClockFromForm({ kind: 'market', offsetText: 'ignored' })).toEqual({ ok: true, clock: { kind: 'market' } });
    expect(chartClockFromForm({ kind: 'offset', offsetText: ' +05:30 ' }))
      .toEqual({ ok: true, clock: { kind: 'offset', minutes: 330 } });
    expect(chartClockFromForm({ kind: 'offset', offsetText: '5.5' }).ok).toBe(false);
    expect(chartClockChoices('-05:00', 330).map((choice) => choice.label)).toEqual([
      "This PC's local time (UTC+05:30 now)", "The market's clock (UTC-05:00)", 'UTC', 'Another offset from UTC...',
    ]);
  });
});
