import { describe, expect, it } from 'vitest';
import type { ImportFileInspection, ImportFileKind, ImportResult, IntradayCsvImportResult } from '@/platform';
import {
  canBeImported,
  dailyImportOutcome,
  defaultReadAs,
  detectedLabel,
  detectedReason,
  groupImportFiles,
  IMPORT_KINDS,
  importExchangeName,
  importFileName,
  importFilesKey,
  importGroupsSummary,
  importKindLabel,
  importOutcomeComplete,
  importPartHeading,
  importPartsToRun,
  importReportRows,
  importReportSummary,
  importRunBlocker,
  importRunButtonLabel,
  importStatusLabel,
  intradayFileOutcome,
  intradayKindOf,
  isImportPartDone,
  nextImportPart,
  notStartedOutcome,
  type ImportFileOutcome,
  type ImportGroups,
  type ImportPartRecords,
  readAsOf,
  readerLinesToShow,
} from '../importData';

// The one import screen, phase N2: what the screen works out from the
// inspection of the picked files.

const READER_TEXT: Record<ImportFileKind, [string, string]> = {
  dailyBars: ['A date with no time of day, with open, high, low and close.', 'The file has a time of day in the column "Time".'],
  minuteBars: ['A time of day, with open, high, low and close.', 'The file cannot be read as 1-minute bars. It needs a close column.'],
  ticks: ['A time of day, a price and a size.', 'The file cannot be read as ticks. It needs a price column.'],
};

function inspection(filePath: string, kind: ImportFileKind | null, fitting: ImportFileKind[] = kind ? [kind] : []): ImportFileInspection {
  return {
    filePath,
    fileSizeBytes: 100,
    kind,
    reason: kind === 'ticks' ? 'a time of day, a price and a size' : kind ? 'a reason' : 'no reader can read the file',
    columns: [],
    rowsRead: 3,
    readers: IMPORT_KINDS.map((reader) => {
      const fits = fitting.includes(reader);
      return { kind: reader, fits, message: READER_TEXT[reader][fits ? 0 : 1] };
    }),
    error: null,
  };
}

const UNREADABLE: ImportFileInspection = {
  filePath: 'C:\\data\\missing.csv', fileSizeBytes: null, kind: null, reason: 'the file cannot be read',
  columns: [], rowsRead: 0, readers: [], error: 'Cannot open the file: not found',
};

describe('one import screen: names', () => {
  it('names the three kinds and lists them daily first', () => {
    expect(IMPORT_KINDS).toEqual(['dailyBars', 'minuteBars', 'ticks']);
    expect(IMPORT_KINDS.map(importKindLabel)).toEqual(['Daily bars', '1-minute bars', 'Ticks']);
  });

  it('shows the last part of a path with either slash', () => {
    expect(importFileName('C:\\data\\btc\\ticks.csv')).toBe('ticks.csv');
    expect(importFileName('/home/data/bars.csv')).toBe('bars.csv');
    expect(importFileName('daily.csv')).toBe('daily.csv');
  });

  it('gives the intraday import its own name for a kind', () => {
    expect(intradayKindOf('minuteBars')).toBe('bars');
    expect(intradayKindOf('ticks')).toBe('ticks');
  });
});

describe('one import screen: what a file looks like', () => {
  it('says the kind and the reason as a sentence', () => {
    const ticks = inspection('ticks.csv', 'ticks');
    expect(detectedLabel(ticks)).toBe('Ticks');
    expect(detectedReason(ticks)).toBe('A time of day, a price and a size.');
  });

  it('says when the kind is not decided, and when the file cannot be read', () => {
    const unknown = inspection('other.txt', null);
    expect(detectedLabel(unknown)).toBe('Not decided');
    expect(detectedReason(unknown)).toBe('No reader can read the file.');
    expect(detectedLabel(UNREADABLE)).toBe('Cannot be read');
    expect(detectedReason(UNREADABLE)).toBe('Cannot open the file: not found.');
    expect(canBeImported(UNREADABLE)).toBe(false);
    expect(canBeImported(unknown)).toBe(true);
  });
});

describe('one import screen: what a file is read as', () => {
  it('reads a file as the kind it looks like until the user chooses', () => {
    const daily = inspection('daily.csv', 'dailyBars');
    expect(defaultReadAs(daily)).toBe('dailyBars');
    expect(readAsOf(daily, {})).toBe('dailyBars');
    expect(readAsOf(daily, { 'daily.csv': 'leaveOut' })).toBe('leaveOut');
    expect(readAsOf(daily, { 'other.csv': 'ticks' })).toBe('dailyBars');
  });

  it('leaves a file out whose kind is not decided, until the user says what it is', () => {
    const unknown = inspection('other.txt', null, ['minuteBars', 'ticks']);
    expect(defaultReadAs(unknown)).toBe('leaveOut');
    expect(readAsOf(unknown, { 'other.txt': 'ticks' })).toBe('ticks');
  });

  it('never imports a file that cannot be read, whatever was chosen', () => {
    expect(defaultReadAs(UNREADABLE)).toBe('leaveOut');
    expect(readAsOf(UNREADABLE, { [UNREADABLE.filePath]: 'dailyBars' })).toBe('leaveOut');
  });

  it('groups the files by what they are read as, in the order of the pick', () => {
    const files = [
      inspection('t1.csv', 'ticks'),
      inspection('d1.csv', 'dailyBars'),
      inspection('b1.csv', 'minuteBars'),
      inspection('x.txt', null),
      inspection('t2.csv', 'ticks'),
      inspection('d2.csv', 'dailyBars'),
      UNREADABLE,
    ];
    expect(groupImportFiles(files, {})).toEqual({
      dailyBars: ['d1.csv', 'd2.csv'],
      minuteBars: ['b1.csv'],
      ticks: ['t1.csv', 't2.csv'],
      leftOut: ['x.txt', UNREADABLE.filePath],
    });
    expect(groupImportFiles(files, { 'x.txt': 'dailyBars', 't1.csv': 'leaveOut', 'd2.csv': 'minuteBars' })).toEqual({
      dailyBars: ['d1.csv', 'x.txt'],
      minuteBars: ['b1.csv', 'd2.csv'],
      ticks: ['t2.csv'],
      leftOut: ['t1.csv', UNREADABLE.filePath],
    });
    expect(groupImportFiles([], {})).toEqual({ dailyBars: [], minuteBars: [], ticks: [], leftOut: [] });
  });
});

describe('one import screen: the readers\' words under a file', () => {
  it('shows nothing under a file read as the kind it looks like', () => {
    expect(readerLinesToShow(inspection('ticks.csv', 'ticks'), 'ticks')).toEqual([]);
    expect(readerLinesToShow(inspection('ticks.csv', 'ticks'), 'leaveOut')).toEqual([]);
  });

  it('shows all three readers under a file whose kind is not decided', () => {
    const lines = readerLinesToShow(inspection('both.csv', null, ['minuteBars', 'ticks']), 'leaveOut');
    expect(lines).toEqual([
      { kind: 'dailyBars', label: 'As daily bars', fits: false, message: READER_TEXT.dailyBars[1] },
      { kind: 'minuteBars', label: 'As 1-minute bars', fits: true, message: READER_TEXT.minuteBars[0] },
      { kind: 'ticks', label: 'As ticks', fits: true, message: READER_TEXT.ticks[0] },
    ]);
  });

  it('shows the chosen reader alone when the user reads a file as another kind', () => {
    expect(readerLinesToShow(inspection('bars.csv', 'minuteBars'), 'dailyBars')).toEqual([
      { kind: 'dailyBars', label: 'As daily bars', fits: false, message: READER_TEXT.dailyBars[1] },
    ]);
  });

  it('shows nothing under a file that cannot be read', () => {
    expect(readerLinesToShow(UNREADABLE, 'leaveOut')).toEqual([]);
  });
});

describe('one import screen: counts', () => {
  it('sums the pick up in one line', () => {
    expect(importGroupsSummary({ dailyBars: ['a', 'b'], minuteBars: [], ticks: ['c'], leftOut: ['d'] }))
      .toBe('2 files as daily bars, 1 file as ticks, 1 file left out');
    expect(importGroupsSummary({ dailyBars: [], minuteBars: ['a'], ticks: [], leftOut: [] }))
      .toBe('1 file as 1-minute bars');
    expect(importGroupsSummary({ dailyBars: [], minuteBars: [], ticks: [], leftOut: [] })).toBe('');
  });

  it('heads a part with its kind and its files', () => {
    expect(importPartHeading('dailyBars', 1)).toBe('Daily bars: 1 file');
    expect(importPartHeading('minuteBars', 2)).toBe('1-minute bars: 2 files');
    expect(importPartHeading('ticks', 1200)).toBe('Ticks: 1,200 files');
  });
});

// Phase N3: one exchange field, one Import button for every part, one report.

describe('the screen\'s one run of the parts (phase N3)', () => {
  const GROUPS: ImportGroups = {
    dailyBars: ['d1.csv', 'd2.csv'], minuteBars: ['m1.csv'], ticks: ['t1.csv', 't2.csv'], leftOut: ['x.csv'],
  };
  const NONE: ImportGroups = { dailyBars: [], minuteBars: [], ticks: [], leftOut: ['x.csv'] };
  const imported = (filePath: string): ImportFileOutcome => ({ filePath, status: 'imported', text: 'Stored.' });
  const failed = (filePath: string): ImportFileOutcome => ({ filePath, status: 'failed', text: 'Bad file.' });
  const record = (kind: ImportFileKind, outcome: ImportFileOutcome[], groups = GROUPS) =>
    ({ filesKey: importFilesKey(groups[kind]), outcome });
  const READY = {
    dailyBars: { ready: true, reason: null }, minuteBars: { ready: true, reason: null }, ticks: { ready: true, reason: null },
  };

  it('stores every part under one exchange name, written as both imports write it', () => {
    expect(importExchangeName('  crypto ')).toBe('CRYPTO');
    expect(importExchangeName('my-venue')).toBe('MY_VENUE');
    expect(importExchangeName('   ')).toBe('');
  });

  it('runs the parts that have files, daily bars first', () => {
    expect(importPartsToRun(GROUPS, {})).toEqual(['dailyBars', 'minuteBars', 'ticks']);
    expect(importPartsToRun({ ...GROUPS, dailyBars: [] }, {})).toEqual(['minuteBars', 'ticks']);
    expect(importPartsToRun(NONE, {})).toEqual([]);
    expect(importRunButtonLabel(GROUPS, {})).toBe('Import');
  });

  it('goes on to the next part only when every file of the part was imported', () => {
    const queue: ImportFileKind[] = ['dailyBars', 'minuteBars', 'ticks'];
    expect(nextImportPart(queue, 'dailyBars', true)).toBe('minuteBars');
    expect(nextImportPart(queue, 'minuteBars', true)).toBe('ticks');
    expect(nextImportPart(queue, 'ticks', true)).toBeNull();
    expect(nextImportPart(queue, 'dailyBars', false)).toBeNull();
    expect(nextImportPart(['ticks'], 'dailyBars', true)).toBeNull();
    expect(importOutcomeComplete(['a', 'b'], [imported('a'), imported('b')])).toBe(true);
    expect(importOutcomeComplete(['a', 'b'], [imported('a'), failed('b')])).toBe(false);
    expect(importOutcomeComplete(['a', 'b'], [imported('a')])).toBe(false);
    expect(importOutcomeComplete([], [])).toBe(false);
  });

  it('does not import a finished part again, and offers the rest', () => {
    const records: ImportPartRecords = {
      dailyBars: record('dailyBars', [imported('d1.csv'), imported('d2.csv')]),
      minuteBars: record('minuteBars', [failed('m1.csv')]),
    };
    expect(isImportPartDone('dailyBars', GROUPS, records)).toBe(true);
    expect(isImportPartDone('minuteBars', GROUPS, records)).toBe(false);
    expect(isImportPartDone('ticks', GROUPS, records)).toBe(false);
    expect(importPartsToRun(GROUPS, records)).toEqual(['minuteBars', 'ticks']);
    expect(importRunButtonLabel(GROUPS, records)).toBe('Import the Rest');
  });

  it('forgets the outcome of a part whose files changed', () => {
    const records: ImportPartRecords = { dailyBars: record('dailyBars', [imported('d1.csv'), imported('d2.csv')]) };
    const changed: ImportGroups = { ...GROUPS, dailyBars: ['d1.csv'] };
    expect(isImportPartDone('dailyBars', changed, records)).toBe(false);
    expect(importPartsToRun(changed, records)).toEqual(['dailyBars', 'minuteBars', 'ticks']);
    expect(importReportRows(changed, records)).toEqual([]);
  });

  it('says why Import cannot be pressed, the first reason only', () => {
    expect(importRunBlocker(NONE, {}, {}, 'CRYPTO')).toBe('No file is set to be imported.');
    expect(importRunBlocker(GROUPS, {}, READY, '  ')).toBe('Type the exchange name the symbols are stored under.');
    expect(importRunBlocker(GROUPS, {}, {}, 'CRYPTO')).toBe('Daily bars: getting ready.');
    expect(importRunBlocker(GROUPS, {}, { ...READY, ticks: { ready: false, reason: 'choose the time zone' } }, 'CRYPTO'))
      .toBe('Ticks: Choose the time zone.');
    expect(importRunBlocker(GROUPS, {}, READY, 'crypto')).toBeNull();
  });

  it('does not wait for a part that is already imported, and stops when all are', () => {
    const all: ImportPartRecords = {
      dailyBars: record('dailyBars', [imported('d1.csv'), imported('d2.csv')]),
      minuteBars: record('minuteBars', [imported('m1.csv')]),
      ticks: record('ticks', [imported('t1.csv'), imported('t2.csv')]),
    };
    const notReadyDaily = { ...READY, dailyBars: { ready: false, reason: 'an undo is running' } };
    expect(importRunBlocker(GROUPS, { dailyBars: all.dailyBars }, notReadyDaily, 'CRYPTO')).toBeNull();
    expect(importRunBlocker(GROUPS, all, READY, 'CRYPTO'))
      .toBe('Every file of this pick was imported. Choose other files to import more.');
    expect(importRunButtonLabel(GROUPS, all)).toBe('Imported');
  });

  it('lists every picked file in the one report, with what became of it', () => {
    expect(importReportRows(GROUPS, {})).toEqual([]);
    const records: ImportPartRecords = {
      dailyBars: record('dailyBars', [imported('d1.csv'), imported('d2.csv')]),
      minuteBars: record('minuteBars', [failed('m1.csv')]),
    };
    const rows = importReportRows(GROUPS, records);
    expect(rows.map((row) => [row.fileName, row.readAs, row.status, row.result])).toEqual([
      ['d1.csv', 'Daily bars', 'imported', 'Stored.'],
      ['d2.csv', 'Daily bars', 'imported', 'Stored.'],
      ['m1.csv', '1-minute bars', 'failed', 'Bad file.'],
      ['t1.csv', 'Ticks', 'notStarted', 'Not started.'],
      ['t2.csv', 'Ticks', 'notStarted', 'Not started.'],
      ['x.csv', 'Left out', 'leftOut', 'Left out.'],
    ]);
    expect(importReportSummary(rows)).toBe('2 of 5 files imported.');
    expect(importStatusLabel('failed')).toBe('Not imported');
    expect(importStatusLabel('needsAnswer')).toBe('Waits for your answer');
    expect(importStatusLabel('leftOut')).toBe('Left out');
  });
});

describe('what a part tells the report (phase N3)', () => {
  const report = { rowsStored: 6600639, rowsDuplicate: 328373, rowsRejected: 0 };
  const intraday = (status: IntradayCsvImportResult['status'], withReport = true) =>
    ({ version: 1, status, message: null, report: withReport ? report : null }) as unknown as IntradayCsvImportResult;
  const daily = (rowsInserted: number, rowsSkipped: number, rowsError: number) =>
    ({ success: rowsError === 0, rowsInserted, rowsSkipped, rowsError }) as unknown as ImportResult;

  it('reports an intraday file from the answer of its import', () => {
    expect(intradayFileOutcome('t.csv', intraday('imported'), null)).toEqual({
      filePath: 't.csv', status: 'imported',
      text: '6,600,639 rows stored, 328,373 skipped as duplicates, 0 rejected.',
    });
    expect(intradayFileOutcome('t.csv', intraday('cancelled', false), null).status).toBe('cancelled');
    const sparse = intradayFileOutcome('m.csv', intraday('needsSparseMinutesConfirmation', false), null);
    expect(sparse.status).toBe('needsAnswer');
    expect(sparse.text).toContain('Nothing was stored.');
    expect(intradayFileOutcome('t.csv', null, 'the file is locked')).toEqual({
      filePath: 't.csv', status: 'failed', text: 'The file is locked.',
    });
    expect(intradayFileOutcome('t.csv', null, null).status).toBe('failed');
  });

  it('reports the daily files together, as the daily import counts them together', () => {
    expect(dailyImportOutcome(['a.csv'], daily(1200, 3, 0), null)).toEqual([
      { filePath: 'a.csv', status: 'imported', text: '1,200 rows inserted, 3 skipped, 0 with errors.' },
    ]);
    const two = dailyImportOutcome(['a.csv', 'b.csv'], daily(10, 0, 2), null);
    expect(two.map((entry) => entry.status)).toEqual(['imported', 'imported']);
    expect(two[0]!.text).toBe('10 rows inserted, 0 skipped, 2 with errors, counted over the 2 daily files.');
  });

  it('does not call a daily import done when it failed or stored no row', () => {
    expect(dailyImportOutcome(['a.csv', 'b.csv'], null, 'database is locked')).toEqual([
      { filePath: 'a.csv', status: 'failed', text: 'Database is locked.' },
      { filePath: 'b.csv', status: 'failed', text: 'Database is locked.' },
    ]);
    const none = dailyImportOutcome(['a.csv'], daily(0, 0, 40), null);
    expect(none[0]!.status).toBe('failed');
    expect(none[0]!.text).toContain('No row was stored. 40 rows had errors.');
    expect(dailyImportOutcome(['a.csv'], null, null)[0]!.status).toBe('failed');
  });

  it('marks every file of a part as not started with the reason', () => {
    expect(notStartedOutcome(['a.csv', 'b.csv'], 'the exchange name is missing')).toEqual([
      { filePath: 'a.csv', status: 'notStarted', text: 'The exchange name is missing.' },
      { filePath: 'b.csv', status: 'notStarted', text: 'The exchange name is missing.' },
    ]);
  });
});
