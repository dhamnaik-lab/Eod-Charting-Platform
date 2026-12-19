import { describe, expect, it } from 'vitest';
import type { ImportFileInspection, ImportFileKind } from '@/platform';
import {
  canBeImported,
  defaultReadAs,
  detectedLabel,
  detectedReason,
  groupImportFiles,
  IMPORT_KINDS,
  importFileName,
  importGroupsSummary,
  importKindLabel,
  importPartHeading,
  intradayKindOf,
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
