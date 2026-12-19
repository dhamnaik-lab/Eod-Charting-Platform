// The spike filter setting, the rebuild of bars and the delete of a symbol's
// intraday data, as the screens word them (IEOD-01, the gaps found by the
// design review of 19 December 2026).
//
// Design: docs/plans/2026-12-18_IST_INTRADAY_TICK_TO_EOD_DESIGN.md, decisions
// D3 and D4, sections 4.7, 7 and 9.
//
// Pure rules only. The backend holds what is stored and decides everything
// that is written (`intraday_maintenance.rs`); this file turns a form into a
// request and a result into lines. No market is named.

import type {
  DeleteIntradayDataResult,
  IntradayBarRebuildResult,
  IntradayStoredData,
} from '@/platform';

// ---------------------------------------------------------------------------
// The spike filter (design section 7)
// ---------------------------------------------------------------------------

/** The largest threshold the backend takes: 10,000 basis points, which is 100%. */
export const SPIKE_FILTER_MAX_BASIS_POINTS = 10_000;
export const SPIKE_FILTER_HINT = 'Type a threshold from 0.01 to 100 percent, with up to two decimals, such as 1 or 0.5.';

export interface SpikeFilterForm {
  mode: 'on' | 'off';
  /** The threshold in percent, as typed: `1`, `0.5`. Kept while the filter is off. */
  percentText: string;
}

const SETTING_TEXT = /^([1-9][0-9]{0,4})bp$/;
const PERCENT_TEXT = /^([0-9]{1,3})(?:\.([0-9]{1,2}))?$/;

/** The basis points of a stored setting such as `100bp`, or null for `off` and anything else. */
function settingBasisPoints(setting: string): number | null {
  const match = SETTING_TEXT.exec(setting);
  if (!match) return null;
  const basisPoints = Number(match[1]);
  return basisPoints <= SPIKE_FILTER_MAX_BASIS_POINTS ? basisPoints : null;
}

/** Basis points as percent in the shortest form: 100 is `1`, 50 is `0.5`, 125 is `1.25`. */
function percentOf(basisPoints: number): string {
  const whole = Math.floor(basisPoints / 100);
  const hundredths = basisPoints % 100;
  if (hundredths === 0) return String(whole);
  return `${whole}.${String(hundredths).padStart(2, '0').replace(/0$/, '')}`;
}

/** How a setting reads on screen: `Off`, `1%`, `0.5%`. */
export function spikeFilterLabel(setting: string): string {
  if (setting === 'off') return 'Off';
  const basisPoints = settingBasisPoints(setting);
  return basisPoints === null ? setting : `${percentOf(basisPoints)}%`;
}

/** The form of a stored setting. An `off` setting keeps 1 percent ready to switch back on. */
export function spikeFilterFormFromSetting(setting: string): SpikeFilterForm {
  const basisPoints = settingBasisPoints(setting);
  return basisPoints === null
    ? { mode: 'off', percentText: '1' }
    : { mode: 'on', percentText: percentOf(basisPoints) };
}

export type SpikeFilterSettingResult =
  | { ok: true; setting: string }
  | { ok: false; error: string };

/** The setting a form stands for, as the backend stores it. Nothing is rounded. */
export function spikeFilterSettingFromForm(form: SpikeFilterForm): SpikeFilterSettingResult {
  if (form.mode === 'off') return { ok: true, setting: 'off' };
  const match = PERCENT_TEXT.exec(form.percentText.trim());
  if (!match) return { ok: false, error: SPIKE_FILTER_HINT };
  const basisPoints = Number(match[1]) * 100 + Number((match[2] ?? '').padEnd(2, '0'));
  if (basisPoints < 1 || basisPoints > SPIKE_FILTER_MAX_BASIS_POINTS) {
    return { ok: false, error: SPIKE_FILTER_HINT };
  }
  return { ok: true, setting: `${basisPoints}bp` };
}

function count(value: number, one: string, many: string): string {
  return `${value.toLocaleString('en-US')} ${value === 1 ? one : many}`;
}

/** What a rebuild did, as lines for the screen. */
export function rebuildResultLines(result: IntradayBarRebuildResult): string[] {
  const lines: string[] = [];
  if (result.pending !== null) {
    lines.push(`The bars could not be built again now: ${result.pending}`);
    lines.push('They are built again by the next import, or with Rebuild bars.');
    return lines;
  }
  if (result.barFilesChecked === 0) {
    lines.push('This database has no 1-minute bars to build.');
    return lines;
  }
  lines.push(
    result.barFilesRebuilt === 0
      ? `All ${count(result.barFilesChecked, 'bar file was', 'bar files were')} already in line.`
      : `${count(result.barFilesRebuilt, 'bar file', 'bar files')} of ${result.barFilesChecked.toLocaleString('en-US')} built again from ticks: ${count(result.barsBuilt, 'bar', 'bars')}.`,
  );
  if (result.barFilesRebuilt > 0) {
    lines.push(
      result.setting === 'off'
        ? 'The spike filter is off: every trade counts in the prices.'
        : `${count(result.tradesLeftOut, 'trade was', 'trades were')} left out of the prices of those bars.`,
    );
  }
  if (result.dailyFilesBuilt > 0 || result.dailyFilesRemoved > 0) {
    lines.push(
      `Daily files built from intraday data: ${result.dailyFilesBuilt.toLocaleString('en-US')} built, ${result.dailyFilesRemoved.toLocaleString('en-US')} removed.`,
    );
  }
  return lines;
}

// ---------------------------------------------------------------------------
// What a chart says about its bars (design sections 4.7 and 9)
// ---------------------------------------------------------------------------

/** What the reads behind the loaded bars reported. */
export interface IntradayChartNotes {
  /** The spike filter the bars were built with: `off`, or the threshold like `100bp`. */
  spikeFilterSetting: string;
  /** Loaded bars whose prices leave a trade out. */
  barsAffected: number;
  /** Trades left out of the loaded bars. Null on minute and hour charts: the 1-minute bar file does not hold the count. */
  tradesLeftOut: number | null;
  /** True when a month of 1-minute bars the chart read is missing or out of date. */
  staleBars: boolean;
}

export interface IntradayPageNotes {
  spikeFilter?: { setting?: string; barsAffected?: number; tradesLeftOut?: number | null } | null;
  barMonthsNotCurrent?: number;
}

/** The notes of one read, or undefined when it has nothing to say. */
export function notesOfIntradayPage(page: IntradayPageNotes): IntradayChartNotes | undefined {
  const barsAffected = page.spikeFilter?.barsAffected ?? 0;
  const tradesLeftOut = page.spikeFilter?.tradesLeftOut ?? null;
  const staleBars = (page.barMonthsNotCurrent ?? 0) > 0;
  if (barsAffected === 0 && (tradesLeftOut ?? 0) === 0 && !staleBars) return undefined;
  return {
    spikeFilterSetting: page.spikeFilter?.setting ?? '',
    barsAffected,
    tradesLeftOut,
    staleBars,
  };
}

/** The notes of two reads of one chart, added up. Undefined when neither has any. */
export function joinIntradayChartNotes(
  held: IntradayChartNotes | undefined,
  added: IntradayChartNotes | undefined,
): IntradayChartNotes | undefined {
  if (!held) return added;
  if (!added) return held;
  return {
    spikeFilterSetting: added.spikeFilterSetting || held.spikeFilterSetting,
    barsAffected: held.barsAffected + added.barsAffected,
    // A count is known only when every read gave one.
    tradesLeftOut: held.tradesLeftOut === null || added.tradesLeftOut === null
      ? null
      : held.tradesLeftOut + added.tradesLeftOut,
    staleBars: held.staleBars || added.staleBars,
  };
}

export interface IntradayChartNoteLine {
  kind: 'spikeFilter' | 'staleBars';
  text: string;
}

/** The lines a chart shows about its loaded bars. Empty when there is nothing to say. */
export function intradayChartNoteLines(
  notes: IntradayChartNotes | undefined | null,
  symbol: string,
): IntradayChartNoteLine[] {
  if (!notes) return [];
  const lines: IntradayChartNoteLine[] = [];
  if (notes.staleBars) {
    lines.push({
      kind: 'staleBars',
      text: `Some 1-minute bars of ${symbol} are out of date with its ticks or the spike filter.`,
    });
  }
  const filter = notes.spikeFilterSetting && notes.spikeFilterSetting !== 'off'
    ? `Spike filter (${spikeFilterLabel(notes.spikeFilterSetting)})`
    : 'Spike filter';
  if (notes.tradesLeftOut !== null && notes.tradesLeftOut > 0) {
    lines.push({
      kind: 'spikeFilter',
      text: `${filter}: ${count(notes.tradesLeftOut, 'trade is', 'trades are')} left out of the prices of the loaded bars.`,
    });
  } else if (notes.barsAffected > 0) {
    lines.push({
      kind: 'spikeFilter',
      text: `${filter}: ${count(notes.barsAffected, 'loaded bar leaves', 'loaded bars leave')} a trade out of ${notes.barsAffected === 1 ? 'its' : 'their'} prices.`,
    });
  }
  return lines;
}

// ---------------------------------------------------------------------------
// Stored intraday data of one symbol, and deleting it (decision D4)
// ---------------------------------------------------------------------------

function dayText(day: string | null): string {
  return day && /^[0-9]{8}$/.test(day) ? `${day.slice(0, 4)}-${day.slice(4, 6)}-${day.slice(6, 8)}` : '';
}

function monthText(month: string | null): string {
  return month && /^[0-9]{6}$/.test(month) ? `${month.slice(0, 4)}-${month.slice(4, 6)}` : '';
}

function span(first: string, last: string): string {
  if (!first || !last) return '';
  return first === last ? ` (${first}, UTC)` : ` (${first} to ${last}, UTC)`;
}

/** True when the symbol has anything a delete would remove. */
export function hasStoredIntradayData(data: IntradayStoredData): boolean {
  return data.tickDays > 0 || data.barMonths > 0 || data.hasBuiltDailyFile || data.hasPriceStep;
}

/** What is stored for a symbol, as lines for the screen. */
export function storedDataLines(data: IntradayStoredData): string[] {
  if (!hasStoredIntradayData(data)) {
    return [`${data.symbol} on ${data.exchange} has no intraday data stored.`];
  }
  const lines = [
    `Ticks: ${count(data.tickDays, 'day', 'days')}${span(dayText(data.firstTickDay), dayText(data.lastTickDay))}`,
    `1-minute bars: ${count(data.barMonths, 'month', 'months')}${span(monthText(data.firstBarMonth), monthText(data.lastBarMonth))}`,
  ];
  if (data.hasBuiltDailyFile) lines.push('A daily file built from this intraday data.');
  if (data.hasPriceStep) lines.push('A price step for range bars.');
  return lines;
}

/** True when what was typed is the symbol, in any case. The backend checks it again. */
export function deleteConfirmMatches(typed: string, symbol: string): boolean {
  const wanted = symbol.trim().toUpperCase();
  return wanted !== '' && typed.trim().toUpperCase() === wanted;
}

/** What a delete removed, as lines for the screen. */
export function deleteResultLines(result: DeleteIntradayDataResult): string[] {
  const nothing = result.tickFilesRemoved === 0 && result.barFilesRemoved === 0
    && !result.builtDailyFileRemoved && !result.priceStepRemoved;
  if (nothing) return [`${result.symbol} on ${result.exchange} had no intraday data to delete.`];
  const lines = [
    `Deleted the intraday data of ${result.symbol} on ${result.exchange}: ${count(result.tickFilesRemoved, 'tick file', 'tick files')} and ${count(result.barFilesRemoved, '1-minute bar file', '1-minute bar files')}.`,
  ];
  if (result.builtDailyFileRemoved) lines.push('The daily file built from it was removed too.');
  if (result.priceStepRemoved) lines.push('Its price step was removed too.');
  lines.push('Daily data imported on its own was not touched.');
  return lines;
}
