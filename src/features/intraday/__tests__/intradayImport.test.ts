import { describe, expect, it } from 'vitest';
import type { IntradayCsvImportProgress, IntradayCsvImportReport } from '@/platform';
import {
  buildImportInput,
  buildPreviewInput,
  canCancelAt,
  fileNameOf,
  fileUtcOffsetMinutes,
  formatFileSize,
  formatTimeUs,
  formatTimeUsOnPcClock,
  normalizeExchangeName,
  parseSizeDecimals,
  pcUtcOffsetMinutes,
  progressFraction,
  progressText,
  reportItems,
  timeZoneLabel,
  type IntradayImportForm,
} from '../intradayImport';

// IEOD-01 import dialog: the rules between what the user chose and what the
// backend is asked to do.

const OCT_1_2026_US = Date.UTC(2026, 9, 1) * 1_000;
const IST = 330;

function form(changes: Partial<IntradayImportForm> = {}): IntradayImportForm {
  return {
    kind: 'auto', exchange: 'XCH', symbol: '', fileTimeZone: 'utc', offsetText: '',
    sizeDecimalsText: '0', sameTime: '', ...changes,
  };
}

describe('the file time zone', () => {
  it('is never guessed: no choice is an error', () => {
    expect(fileUtcOffsetMinutes({ fileTimeZone: '', offsetText: '+05:30' }, IST)).toEqual({
      ok: false, error: "Choose the time zone the file's times are written in.",
    });
  });

  it('reads UTC, the PC clock and a typed offset', () => {
    expect(fileUtcOffsetMinutes({ fileTimeZone: 'utc', offsetText: '+05:30' }, IST)).toEqual({ ok: true, value: 0 });
    expect(fileUtcOffsetMinutes({ fileTimeZone: 'pcLocal', offsetText: '' }, IST)).toEqual({ ok: true, value: 330 });
    expect(fileUtcOffsetMinutes({ fileTimeZone: 'pcLocal', offsetText: '' }, -240)).toEqual({ ok: true, value: -240 });
    expect(fileUtcOffsetMinutes({ fileTimeZone: 'offset', offsetText: ' +05:45 ' }, 0)).toEqual({ ok: true, value: 345 });
    expect(fileUtcOffsetMinutes({ fileTimeZone: 'offset', offsetText: '-04:00' }, IST)).toEqual({ ok: true, value: -240 });
  });

  it.each(['', '5:30', '+5:30', '0530', '+05:20', '+15:00', '-00:00', 'IST'])('refuses the offset %j', (text) => {
    const result = fileUtcOffsetMinutes({ fileTimeZone: 'offset', offsetText: text }, IST);
    expect(result.ok).toBe(false);
  });

  it('refuses a PC offset the store cannot hold', () => {
    const result = fileUtcOffsetMinutes({ fileTimeZone: 'pcLocal', offsetText: '' }, 333);
    expect(result).toEqual({ ok: false, error: expect.stringContaining('quarter hours') });
  });

  it('reads the PC offset east of UTC, and never as minus zero', () => {
    expect(pcUtcOffsetMinutes({ getTimezoneOffset: () => -330 } as Date)).toBe(330);
    expect(pcUtcOffsetMinutes({ getTimezoneOffset: () => 240 } as Date)).toBe(-240);
    expect(Object.is(pcUtcOffsetMinutes({ getTimezoneOffset: () => 0 } as Date), 0)).toBe(true);
  });
});

describe('size decimals', () => {
  it.each([['0', 0], [' 3 ', 3], ['9', 9]])('reads %j', (text, value) => {
    expect(parseSizeDecimals(text)).toEqual({ ok: true, value });
  });

  it.each(['', '10', '-1', '1.5', 'two', '1e1'])('refuses %j', (text) => {
    expect(parseSizeDecimals(text).ok).toBe(false);
  });
});

describe('the preview request', () => {
  it('holds only the fields of the contract, without the exchange', () => {
    expect(buildPreviewInput(form({ exchange: '' }), 'C:\\data\\ticks.csv', IST)).toEqual({
      ok: true,
      value: {
        version: 1, kind: 'auto', filePath: 'C:\\data\\ticks.csv', fileUtcOffsetMinutes: 0, sizeDecimals: 0,
      },
    });
  });

  it('sends a typed symbol, trimmed, and the chosen time zone and decimals', () => {
    const input = buildPreviewInput(
      form({ kind: 'bars', symbol: '  abc ', fileTimeZone: 'pcLocal', sizeDecimalsText: '3' }), 'bars.csv', IST,
    );
    expect(input).toEqual({
      ok: true,
      value: {
        version: 1, kind: 'bars', filePath: 'bars.csv', symbol: 'abc', fileUtcOffsetMinutes: 330, sizeDecimals: 3,
      },
    });
  });

  it('is not built without a file, a time zone or valid decimals', () => {
    expect(buildPreviewInput(form(), '', IST).ok).toBe(false);
    expect(buildPreviewInput(form({ fileTimeZone: '' }), 'a.csv', IST).ok).toBe(false);
    expect(buildPreviewInput(form({ sizeDecimalsText: '12' }), 'a.csv', IST).ok).toBe(false);
  });
});

describe('the import request', () => {
  it('stores ticks under the typed exchange, in the stored form of the name', () => {
    expect(normalizeExchangeName(' cme-globex ')).toBe('CME_GLOBEX');
    const input = buildImportInput(
      form({ exchange: ' cme-globex ', sameTime: 'replace' }), 'ticks.csv', 'ticks', IST, true,
    );
    // Ticks never carry the two bar options: the backend refuses them.
    expect(input).toEqual({
      ok: true,
      value: {
        version: 1, kind: 'ticks', filePath: 'ticks.csv', exchange: 'CME_GLOBEX',
        fileUtcOffsetMinutes: 0, sizeDecimals: 0,
      },
    });
  });

  it('asks for an exchange: the file never supplies one', () => {
    expect(buildImportInput(form({ exchange: '  ' }), 'ticks.csv', 'ticks', IST)).toEqual({
      ok: false, error: 'Type the exchange name the symbols are stored under.',
    });
  });

  it('asks what a different bar for a stored minute does, before bars are imported', () => {
    const input = buildImportInput(form(), 'bars.csv', 'bars', IST);
    expect(input).toEqual({ ok: false, error: expect.stringContaining('replaces the stored bar or is skipped') });
  });

  it('sends the same-minute choice for bars, and the gap confirmation only when given', () => {
    const first = buildImportInput(form({ sameTime: 'skip', symbol: 'ABC' }), 'bars.csv', 'bars', IST);
    expect(first).toEqual({
      ok: true,
      value: {
        version: 1, kind: 'bars', filePath: 'bars.csv', exchange: 'XCH', symbol: 'ABC',
        fileUtcOffsetMinutes: 0, sizeDecimals: 0, sameTime: 'skip',
      },
    });
    const confirmed = buildImportInput(form({ sameTime: 'replace' }), 'bars.csv', 'bars', IST, true);
    expect(confirmed.ok && confirmed.value).toMatchObject({ sameTime: 'replace', sparseMinutesConfirmed: true });
  });
});

describe('a stored time on a clock', () => {
  it('is exact to the microsecond, in the file zone and on another clock', () => {
    const tick = OCT_1_2026_US + 225_703;
    expect(formatTimeUs(tick, 0)).toBe('2026-10-01 00:00:00.225703');
    expect(formatTimeUs(tick, IST)).toBe('2026-10-01 05:30:00.225703');
    expect(formatTimeUs(tick, -240)).toBe('2026-09-30 20:00:00.225703');
  });

  it('shows the fraction only when there is one, without trailing zeros', () => {
    expect(formatTimeUs(OCT_1_2026_US, 0)).toBe('2026-10-01 00:00:00');
    expect(formatTimeUs(OCT_1_2026_US + 500_000, 0)).toBe('2026-10-01 00:00:00.5');
    expect(formatTimeUs(OCT_1_2026_US + 59 * 60_000_000 + 1, 0)).toBe('2026-10-01 00:59:00.000001');
  });

  it('agrees with the calendar for a bar of the sample file and for a time before 1970', () => {
    const bar = 1_727_690_100_000_000;
    expect(formatTimeUs(bar, 0)).toBe(new Date(bar / 1_000).toISOString().slice(0, 19).replace('T', ' '));
    expect(formatTimeUs(bar, IST)).toBe('2024-09-30 15:25:00');
    expect(formatTimeUs(-1, 0)).toBe('1969-12-31 23:59:59.999999');
    expect(formatTimeUs(-1, 60)).toBe('1970-01-01 00:59:59.999999');
  });

  it('shows nothing for a time it cannot hold exactly', () => {
    expect(formatTimeUs(1.5, 0)).toBe('');
    expect(formatTimeUs(Number.MAX_SAFE_INTEGER, 0)).toBe('');
    expect(formatTimeUsOnPcClock(Number.NaN)).toBe('');
  });

  it('reads the PC offset at the time shown, so a clock change is respected', () => {
    const summer = Date.UTC(2026, 6, 1, 12) * 1_000;
    const winter = Date.UTC(2026, 11, 1, 12) * 1_000;
    const offsetAt = (at: Date) => (at.getUTCMonth() === 6 ? -240 : -300);
    expect(formatTimeUsOnPcClock(summer, offsetAt)).toBe('2026-07-01 08:00:00');
    expect(formatTimeUsOnPcClock(winter, offsetAt)).toBe('2026-12-01 07:00:00');
  });

  it('names a zone by its offset', () => {
    expect(timeZoneLabel(0)).toBe('UTC');
    expect(timeZoneLabel(330)).toBe('UTC+05:30');
    expect(timeZoneLabel(-240)).toBe('UTC-04:00');
  });
});

describe('progress', () => {
  const at = (changes: Partial<IntradayCsvImportProgress>): IntradayCsvImportProgress => ({
    kind: 'ticks', phase: 'reading', rowsRead: 0, bytesRead: 0, bytesTotal: 0,
    partitionsDone: 0, partitionsTotal: 0, ...changes,
  });

  it('measures reading by bytes and saving by files', () => {
    expect(progressFraction(at({ bytesRead: 250, bytesTotal: 1_000 }))).toBe(0.25);
    expect(progressFraction(at({ bytesRead: 5, bytesTotal: 0 }))).toBeNull();
    expect(progressFraction(at({ phase: 'preparing', bytesRead: 1_000, bytesTotal: 1_000 }))).toBeNull();
    expect(progressFraction(at({ phase: 'publishing', partitionsDone: 3, partitionsTotal: 4 }))).toBe(0.75);
    expect(progressFraction(at({ phase: 'buildingBars' }))).toBeNull();
  });

  it('says what the import is doing in plain words', () => {
    expect(progressText(at({ rowsRead: 131_072, bytesRead: 499, bytesTotal: 1_000 })))
      .toBe('Reading the file: 131,072 rows read, 49%');
    expect(progressText(at({ phase: 'preparing', rowsRead: 6_900_000 }))).toBe('Sorting and checking: 6,900,000 rows read');
    expect(progressText(at({ phase: 'publishing', partitionsDone: 3, partitionsTotal: 31 }))).toBe('Saving: 3 of 31 files');
    expect(progressText(at({ phase: 'buildingBars' }))).toBe('Building 1-minute and daily bars');
  });

  it('can be cancelled until it starts saving', () => {
    expect(canCancelAt(null)).toBe(true);
    expect(canCancelAt(at({ phase: 'reading' }))).toBe(true);
    expect(canCancelAt(at({ phase: 'preparing' }))).toBe(true);
    expect(canCancelAt(at({ phase: 'publishing' }))).toBe(false);
    expect(canCancelAt(at({ phase: 'buildingBars' }))).toBe(false);
  });
});

describe('the report', () => {
  const report = (changes: Partial<IntradayCsvImportReport>): IntradayCsvImportReport => ({
    kind: 'ticks', exchange: 'XCH', rowsRead: 6_900_000, rowsStored: 6_899_990, rowsDuplicate: 7,
    rowsRejected: 3, rowsOutOfOrder: 12, rowsReplaced: null, rowsSkipped: null,
    rowsCoveredByTicks: null, rowsRepeatedInFile: null, rejected: [], rejectedListLimit: 200,
    firstTimeUs: OCT_1_2026_US, lastTimeUs: OCT_1_2026_US + 1, symbols: [], partitionsWritten: 31,
    partitionsUnchanged: 0, marketTimeZoneSet: null,
    bars: {
      cancelled: false, symbols: 1, barFilesChecked: 1, barFilesRebuilt: 1, barFilesWritten: 1,
      barFilesRemoved: 0, barsBuilt: 44_000, tradesLeftOut: 5, minutesWithoutBar: 0,
      importedBarsReplacedByTicks: 0, dailyFilesBuilt: 1, dailyFilesRemoved: 0,
    },
    ...changes,
  });

  it('lists rows read, stored, duplicate and rejected, and the trades the spike filter left out', () => {
    expect(reportItems(report({}))).toEqual([
      { label: 'Rows read', value: '6,900,000' },
      { label: 'Stored', value: '6,899,990' },
      { label: 'Skipped as duplicates', value: '7' },
      { label: 'Rejected', value: '3' },
      { label: 'Out of time order, sorted', value: '12' },
      { label: 'Symbols', value: '0' },
      { label: '1-minute bars built', value: '44,000' },
      { label: 'Trades the spike filter left out of bars', value: '5' },
    ]);
  });

  it('adds what happened to bars for a stored minute', () => {
    const labels = reportItems(report({
      kind: 'bars', rowsReplaced: 4, rowsSkipped: 0, rowsCoveredByTicks: 9, rowsRepeatedInFile: 1,
    }));
    expect(labels).toContainEqual({ label: 'Replaced stored bars', value: '4' });
    expect(labels).toContainEqual({ label: 'Skipped, stored bar kept', value: '0' });
    expect(labels).toContainEqual({ label: 'Skipped, ticks cover the minute', value: '9' });
    expect(labels).toContainEqual({ label: 'Repeated in the file', value: '1' });
    expect(labels).toContainEqual({ label: 'Out of time order, sorted', value: '12' });
  });
});

describe('file names and sizes', () => {
  it('shows the name without the folder, for both kinds of path', () => {
    expect(fileNameOf('E:\\ticks\\BTCUSD_2026-10.csv')).toBe('BTCUSD_2026-10.csv');
    expect(fileNameOf('/data/bars.csv')).toBe('bars.csv');
    expect(fileNameOf('bars.csv')).toBe('bars.csv');
  });

  it('shows a size in the nearest unit', () => {
    expect(formatFileSize(512)).toBe('512 bytes');
    expect(formatFileSize(1_536)).toBe('1.5 KB');
    expect(formatFileSize(5 * 1_048_576)).toBe('5.0 MB');
    expect(formatFileSize(3 * 1_073_741_824)).toBe('3.00 GB');
  });
});
