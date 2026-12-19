import { describe, expect, it } from 'vitest';
import {
  applyIntradayErrorToTab,
  applyIntradayPageToTab,
  intradayChartKey,
  readIntradayChartPage,
  startIntradayLoadOnTab,
} from '@/features/charts/chartIntradayBarsService';
import { createBlankChartTab } from '@/features/charts/chartTabWorkspaceService';
import {
  SPIKE_FILTER_HINT,
  deleteConfirmMatches,
  deleteResultLines,
  hasStoredIntradayData,
  intradayChartNoteLines,
  joinIntradayChartNotes,
  notesOfIntradayPage,
  rebuildResultLines,
  spikeFilterFormFromSetting,
  spikeFilterLabel,
  spikeFilterSettingFromForm,
  storedDataLines,
  type IntradayChartNotes,
} from '@/features/intraday/intradayMaintenance';
import type {
  DeleteIntradayDataResult,
  IntradayBarRebuildResult,
  IntradayHistoryBar,
  IntradayHistoryResult,
  IntradayStoredData,
} from '@/platform';
import type { ChartTabState } from '@/store/chartStoreTypes';

// IEOD-01: the spike filter setting, the chart's notes and the delete of a
// symbol's intraday data, as the screens word them.

const REBUILD: IntradayBarRebuildResult = {
  version: 1, setting: '100bp', symbols: 1, barFilesChecked: 3, barFilesRebuilt: 2, barsBuilt: 2_880,
  tradesLeftOut: 13, dailyFilesBuilt: 0, dailyFilesRemoved: 0, pending: null,
};

const STORED: IntradayStoredData = {
  version: 1, exchange: 'CRYPTO', symbol: 'BTCUSD', tickDays: 26, firstTickDay: '20261001', lastTickDay: '20261026',
  barMonths: 1, firstBarMonth: '202610', lastBarMonth: '202610', hasBuiltDailyFile: true, hasPriceStep: true,
};

const DELETED: DeleteIntradayDataResult = {
  version: 1, exchange: 'CRYPTO', symbol: 'BTCUSD', tickFilesRemoved: 26, barFilesRemoved: 1,
  builtDailyFileRemoved: true, priceStepRemoved: true,
};

describe('IEOD-01 the spike filter setting', () => {
  it('reads a stored setting in percent', () => {
    expect(spikeFilterLabel('off')).toBe('Off');
    expect(spikeFilterLabel('100bp')).toBe('1%');
    expect(spikeFilterLabel('50bp')).toBe('0.5%');
    expect(spikeFilterLabel('125bp')).toBe('1.25%');
    expect(spikeFilterLabel('1bp')).toBe('0.01%');
    expect(spikeFilterLabel('10000bp')).toBe('100%');
    // What cannot be read is shown as it is, never guessed.
    expect(spikeFilterLabel('10001bp')).toBe('10001bp');
    expect(spikeFilterLabel('1%')).toBe('1%');
  });

  it('fills the form from a setting, and keeps 1 percent ready while the filter is off', () => {
    expect(spikeFilterFormFromSetting('100bp')).toEqual({ mode: 'on', percentText: '1' });
    expect(spikeFilterFormFromSetting('50bp')).toEqual({ mode: 'on', percentText: '0.5' });
    expect(spikeFilterFormFromSetting('205bp')).toEqual({ mode: 'on', percentText: '2.05' });
    expect(spikeFilterFormFromSetting('off')).toEqual({ mode: 'off', percentText: '1' });
  });

  it('turns the form into the stored setting without rounding', () => {
    expect(spikeFilterSettingFromForm({ mode: 'off', percentText: 'anything' })).toEqual({ ok: true, setting: 'off' });
    for (const [text, setting] of [
      ['1', '100bp'], [' 0.5 ', '50bp'], ['0.50', '50bp'], ['2', '200bp'], ['1.25', '125bp'],
      ['0.01', '1bp'], ['100', '10000bp'], ['100.00', '10000bp'], ['0.1', '10bp'],
    ]) {
      expect(spikeFilterSettingFromForm({ mode: 'on', percentText: text })).toEqual({ ok: true, setting });
    }
    for (const text of ['', '0', '0.00', '100.01', '101', '1.255', '-1', '1%', 'abc', '.5', '1e2', '1,5']) {
      expect(spikeFilterSettingFromForm({ mode: 'on', percentText: text })).toEqual({ ok: false, error: SPIKE_FILTER_HINT });
    }
    // Every setting the form makes reads back as the same form.
    for (const setting of ['1bp', '10bp', '50bp', '100bp', '125bp', '10000bp']) {
      expect(spikeFilterSettingFromForm(spikeFilterFormFromSetting(setting))).toEqual({ ok: true, setting });
    }
  });

  it('says what a rebuild did', () => {
    expect(rebuildResultLines(REBUILD)).toEqual([
      '2 bar files of 3 built again from ticks: 2,880 bars.',
      '13 trades were left out of the prices of those bars.',
    ]);
    expect(rebuildResultLines({ ...REBUILD, setting: 'off', barFilesRebuilt: 1, barsBuilt: 1, tradesLeftOut: 0 })).toEqual([
      '1 bar file of 3 built again from ticks: 1 bar.',
      'The spike filter is off: every trade counts in the prices.',
    ]);
    expect(rebuildResultLines({ ...REBUILD, barFilesRebuilt: 0, barsBuilt: 0, tradesLeftOut: 0 })).toEqual([
      'All 3 bar files were already in line.',
    ]);
    expect(rebuildResultLines({ ...REBUILD, barFilesChecked: 1, barFilesRebuilt: 0 })).toEqual([
      'All 1 bar file was already in line.',
    ]);
    expect(rebuildResultLines({ ...REBUILD, barFilesChecked: 0, barFilesRebuilt: 0 })).toEqual([
      'This database has no 1-minute bars to build.',
    ]);
    expect(rebuildResultLines({ ...REBUILD, tradesLeftOut: 1, dailyFilesBuilt: 2, dailyFilesRemoved: 1 })[2]).toBe(
      'Daily files built from intraday data: 2 built, 1 removed.',
    );
    // A stored setting whose rebuild could not run says why and what happens next.
    expect(rebuildResultLines({ ...REBUILD, barFilesChecked: 0, barFilesRebuilt: 0, pending: 'An import is running.' })).toEqual([
      'The bars could not be built again now: An import is running.',
      'They are built again by the next import, or with Rebuild bars.',
    ]);
  });
});

describe('IEOD-01 what a chart says about its bars', () => {
  const notes = (changes: Partial<IntradayChartNotes> = {}): IntradayChartNotes => ({
    spikeFilterSetting: '100bp', barsAffected: 2, tradesLeftOut: 13, staleBars: false, ...changes,
  });

  it('has nothing to say about a clean read', () => {
    expect(notesOfIntradayPage({})).toBeUndefined();
    expect(notesOfIntradayPage({
      spikeFilter: { setting: '100bp', barsAffected: 0, tradesLeftOut: 0 }, barMonthsNotCurrent: 0,
    })).toBeUndefined();
    expect(notesOfIntradayPage({ spikeFilter: { setting: 'off', barsAffected: 0, tradesLeftOut: null } })).toBeUndefined();
    expect(intradayChartNoteLines(undefined, 'BTCUSD')).toEqual([]);
    expect(intradayChartNoteLines(null, 'BTCUSD')).toEqual([]);
  });

  it('takes the left-out trades and the stale months from a read', () => {
    expect(notesOfIntradayPage({
      spikeFilter: { setting: '100bp', barsAffected: 2, tradesLeftOut: 13 }, barMonthsNotCurrent: 0,
    })).toEqual(notes());
    // Minute and hour reads know the bars, not the count of trades.
    expect(notesOfIntradayPage({
      spikeFilter: { setting: '50bp', barsAffected: 3, tradesLeftOut: null }, barMonthsNotCurrent: 2,
    })).toEqual({ spikeFilterSetting: '50bp', barsAffected: 3, tradesLeftOut: null, staleBars: true });
    // A read that dropped a bar of left-out trades holds no affected bar and still counts the trades.
    expect(notesOfIntradayPage({ spikeFilter: { setting: '100bp', barsAffected: 0, tradesLeftOut: 1 } }))
      .toEqual(notes({ barsAffected: 0, tradesLeftOut: 1 }));
  });

  it('adds the notes of an older page to the notes held', () => {
    expect(joinIntradayChartNotes(undefined, undefined)).toBeUndefined();
    expect(joinIntradayChartNotes(notes(), undefined)).toEqual(notes());
    expect(joinIntradayChartNotes(undefined, notes())).toEqual(notes());
    expect(joinIntradayChartNotes(notes(), notes({ barsAffected: 1, tradesLeftOut: 4, staleBars: true })))
      .toEqual(notes({ barsAffected: 3, tradesLeftOut: 17, staleBars: true }));
    // One read without a count leaves the total unknown.
    expect(joinIntradayChartNotes(notes(), notes({ tradesLeftOut: null }))?.tradesLeftOut).toBeNull();
    expect(joinIntradayChartNotes(notes({ staleBars: true }), notes())?.staleBars).toBe(true);
  });

  it('words the lines, stale bars first', () => {
    expect(intradayChartNoteLines(notes(), 'BTCUSD')).toEqual([
      { kind: 'spikeFilter', text: 'Spike filter (1%): 13 trades are left out of the prices of the loaded bars.' },
    ]);
    expect(intradayChartNoteLines(notes({ tradesLeftOut: 1 }), 'BTCUSD')[0].text).toBe(
      'Spike filter (1%): 1 trade is left out of the prices of the loaded bars.',
    );
    expect(intradayChartNoteLines(notes({ spikeFilterSetting: '50bp', tradesLeftOut: null, barsAffected: 3 }), 'ABC')).toEqual([
      { kind: 'spikeFilter', text: 'Spike filter (0.5%): 3 loaded bars leave a trade out of their prices.' },
    ]);
    expect(intradayChartNoteLines(notes({ tradesLeftOut: null, barsAffected: 1 }), 'ABC')[0].text).toBe(
      'Spike filter (1%): 1 loaded bar leaves a trade out of its prices.',
    );
    expect(intradayChartNoteLines(notes({ staleBars: true, barsAffected: 0, tradesLeftOut: 0 }), 'ABC')).toEqual([
      { kind: 'staleBars', text: 'Some 1-minute bars of ABC are out of date with its ticks or the spike filter.' },
    ]);
    expect(intradayChartNoteLines(notes({ staleBars: true }), 'ABC').map((line) => line.kind)).toEqual([
      'staleBars', 'spikeFilter',
    ]);
    // Bars stored with a filter and read while it is off still say what they leave out.
    expect(intradayChartNoteLines(notes({ spikeFilterSetting: 'off', tradesLeftOut: null }), 'ABC')[0].text).toBe(
      'Spike filter: 2 loaded bars leave a trade out of their prices.',
    );
  });
});

describe('IEOD-01 the notes on a chart tab', () => {
  const BTC = { symbol: 'BTCUSD', exchange: 'CRYPTO' };
  const key = intradayChartKey(BTC, '1m');

  function tab(): ChartTabState {
    return startIntradayLoadOnTab({ ...createBlankChartTab(1), id: 'tab-1', instrument: BTC, timeframe: '1m' }, key);
  }

  function bar(minute: number): IntradayHistoryBar {
    const startUs = Date.UTC(2026, 9, 1, 0, minute) * 1_000;
    return {
      startUs, endUs: startUs + 60_000_000, open: 10, high: 11, low: 9, close: 10, volume: 1, openInterest: 0,
      tradeCount: 1, flags: 1,
    } as IntradayHistoryBar;
  }

  function result(bars: IntradayHistoryBar[], nextBefore: string | null, extra: object): IntradayHistoryResult {
    return {
      version: 1, bars, finestTimeFrame: '1t',
      historyPage: { version: 1, nextBefore, stoppedBy: nextBefore === null ? 'end' : 'bars' },
      ...extra,
    } as unknown as IntradayHistoryResult;
  }

  it('reads the notes with a page, over the empty reads before it', async () => {
    const answers = [
      result([], 'c1', { spikeFilter: { setting: '100bp', barsAffected: 0, tradesLeftOut: 1 }, barMonthsNotCurrent: 0 }),
      result([bar(5)], 'c2', { spikeFilter: { setting: '100bp', barsAffected: 1, tradesLeftOut: 2 }, barMonthsNotCurrent: 1 }),
    ];
    const page = await readIntradayChartPage({ getIntradayHistory: async () => answers.shift()! }, BTC, '1m', null);
    expect(page.bars).toHaveLength(1);
    expect(page.notes).toEqual({ spikeFilterSetting: '100bp', barsAffected: 1, tradesLeftOut: 3, staleBars: true });
    // A clean read carries no notes at all.
    const clean = await readIntradayChartPage(
      { getIntradayHistory: async () => result([bar(1)], null, {}) }, BTC, '1m', null,
    );
    expect('notes' in clean).toBe(false);
  });

  it('keeps the notes with the loaded bars: an older page adds, a first page starts over', async () => {
    const first = applyIntradayPageToTab(tab(), key, {
      bars: [], nextBefore: 'c1', finestTimeFrame: '1t',
      notes: { spikeFilterSetting: '100bp', barsAffected: 1, tradesLeftOut: 2, staleBars: false },
    }, 'first');
    expect(first.intraday?.notes).toEqual({ spikeFilterSetting: '100bp', barsAffected: 1, tradesLeftOut: 2, staleBars: false });
    const older = applyIntradayPageToTab(first, key, {
      bars: [], nextBefore: null, finestTimeFrame: '1t',
      notes: { spikeFilterSetting: '100bp', barsAffected: 2, tradesLeftOut: 5, staleBars: true },
    }, 'older');
    expect(older.intraday?.notes).toEqual({ spikeFilterSetting: '100bp', barsAffected: 3, tradesLeftOut: 7, staleBars: true });
    // An error while reading older bars keeps what is known of the bars held.
    expect(applyIntradayErrorToTab(older, key, 'The read failed.').intraday?.notes).toEqual(older.intraday?.notes);
    // A new first page, as after a rebuild, has only its own notes: here none.
    const again = applyIntradayPageToTab(older, key, { bars: [], nextBefore: null, finestTimeFrame: '1t' }, 'first');
    expect(again.intraday && 'notes' in again.intraday).toBe(false);
  });
});

describe('IEOD-01 stored intraday data of a symbol and its delete', () => {
  it('says what is stored', () => {
    expect(hasStoredIntradayData(STORED)).toBe(true);
    expect(storedDataLines(STORED)).toEqual([
      'Ticks: 26 days (2026-10-01 to 2026-10-26, UTC)',
      '1-minute bars: 1 month (2026-10, UTC)',
      'A daily file built from this intraday data.',
      'A price step for range bars.',
    ]);
    expect(storedDataLines({
      ...STORED, tickDays: 0, firstTickDay: null, lastTickDay: null, barMonths: 14, firstBarMonth: '202509',
      hasBuiltDailyFile: false, hasPriceStep: false,
    })).toEqual(['Ticks: 0 days', '1-minute bars: 14 months (2025-09 to 2026-10, UTC)']);
    expect(storedDataLines({ ...STORED, tickDays: 1, lastTickDay: '20261001' })[0]).toBe('Ticks: 1 day (2026-10-01, UTC)');
    const nothing: IntradayStoredData = {
      ...STORED, tickDays: 0, firstTickDay: null, lastTickDay: null, barMonths: 0, firstBarMonth: null,
      lastBarMonth: null, hasBuiltDailyFile: false, hasPriceStep: false,
    };
    expect(hasStoredIntradayData(nothing)).toBe(false);
    expect(storedDataLines(nothing)).toEqual(['BTCUSD on CRYPTO has no intraday data stored.']);
    // A price step alone is still something a delete removes.
    expect(hasStoredIntradayData({ ...nothing, hasPriceStep: true })).toBe(true);
  });

  it('lets a delete start only when the symbol is typed again', () => {
    expect(deleteConfirmMatches('BTCUSD', 'BTCUSD')).toBe(true);
    expect(deleteConfirmMatches(' btcusd ', 'BTCUSD')).toBe(true);
    for (const typed of ['', 'BTC', 'BTCUSDT', 'yes', 'delete']) {
      expect(deleteConfirmMatches(typed, 'BTCUSD')).toBe(false);
    }
    expect(deleteConfirmMatches('', '')).toBe(false);
  });

  it('says what a delete removed, and what it left', () => {
    expect(deleteResultLines(DELETED)).toEqual([
      'Deleted the intraday data of BTCUSD on CRYPTO: 26 tick files and 1 1-minute bar file.',
      'The daily file built from it was removed too.',
      'Its price step was removed too.',
      'Daily data imported on its own was not touched.',
    ]);
    expect(deleteResultLines({
      ...DELETED, tickFilesRemoved: 1, barFilesRemoved: 2, builtDailyFileRemoved: false, priceStepRemoved: false,
    })).toEqual([
      'Deleted the intraday data of BTCUSD on CRYPTO: 1 tick file and 2 1-minute bar files.',
      'Daily data imported on its own was not touched.',
    ]);
    expect(deleteResultLines({
      ...DELETED, tickFilesRemoved: 0, barFilesRemoved: 0, builtDailyFileRemoved: false, priceStepRemoved: false,
    })).toEqual(['BTCUSD on CRYPTO had no intraday data to delete.']);
  });
});
