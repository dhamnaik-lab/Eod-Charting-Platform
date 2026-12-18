// The intraday CSV import dialog's rules (IEOD-01, import dialog).
//
// Design: docs/plans/2026-12-18_IST_INTRADAY_TICK_TO_EOD_DESIGN.md, section 8.
//
// Everything here is pure: the dialog passes in what the user chose and the
// PC's offset from UTC, and gets back what to send to the backend or what to
// show. No market is built in. The file's time zone is always chosen, never
// guessed, and the exchange is the name typed in the dialog.

import {
  formatUtcOffset,
  isValidMarketUtcOffset,
  parseUtcOffset,
} from '@/features/intraday/intradaySettings';
import {
  civilFromDayNumber,
  MAX_ABS_TIME_US,
  MICROS_PER_DAY,
  MICROS_PER_SECOND,
} from '@/features/intraday/intradayTime';
import type {
  IntradayCsvImportInput,
  IntradayCsvImportProgress,
  IntradayCsvImportReport,
  IntradayCsvKind,
  IntradayCsvKindChoice,
  IntradayCsvPreviewInput,
} from '@/platform';

export const INTRADAY_IMPORT_VERSION = 1 as const;
/** The backend keeps at most this many decimal places of a trade size or volume. */
export const MAX_SIZE_DECIMALS = 9;

/**
 * How the file's times are written. Empty until the user chooses: the dialog
 * never guesses a file's time zone. `offset` reads the typed text, like +05:30.
 */
export type FileTimeZoneChoice = '' | 'utc' | 'pcLocal' | 'offset';

export interface IntradayImportForm {
  kind: IntradayCsvKindChoice;
  /** The venue name as typed. */
  exchange: string;
  /** Empty when the file has its own symbol column. */
  symbol: string;
  fileTimeZone: FileTimeZoneChoice;
  /** Read only when `fileTimeZone` is `offset`. */
  offsetText: string;
  /** As typed: a whole number from 0 to 9. */
  sizeDecimalsText: string;
  /** Bars only. Empty until the user chooses. */
  sameTime: '' | 'replace' | 'skip';
}

export type Checked<T> = { ok: true; value: T } | { ok: false; error: string };

/** A venue name in the one form the app stores: upper case, `-` as `_`. */
export function normalizeExchangeName(text: string): string {
  return text.trim().toUpperCase().replace(/-/g, '_');
}

/** The PC's offset from UTC, in minutes east, at the given moment. */
export function pcUtcOffsetMinutes(at: Date = new Date()): number {
  // getTimezoneOffset counts minutes west of UTC, and can return -0.
  return 0 - at.getTimezoneOffset();
}

/** The file's time zone as minutes east of UTC, or why the choice cannot be used. */
export function fileUtcOffsetMinutes(
  form: Pick<IntradayImportForm, 'fileTimeZone' | 'offsetText'>,
  pcOffsetMinutes: number,
): Checked<number> {
  if (form.fileTimeZone === '') {
    return { ok: false, error: "Choose the time zone the file's times are written in." };
  }
  if (form.fileTimeZone === 'utc') return { ok: true, value: 0 };
  if (form.fileTimeZone === 'pcLocal') {
    if (!isValidMarketUtcOffset(pcOffsetMinutes)) {
      return {
        ok: false,
        error: "This PC's time zone is not a whole number of quarter hours from UTC. Type the file's offset instead.",
      };
    }
    return { ok: true, value: pcOffsetMinutes };
  }
  const minutes = parseUtcOffset(form.offsetText.trim());
  if (minutes === null) {
    return {
      ok: false,
      error: 'Type the offset from UTC like +05:30 or -04:00, in quarter hours from -12:00 to +14:00.',
    };
  }
  return { ok: true, value: minutes };
}

export function parseSizeDecimals(text: string): Checked<number> {
  const trimmed = text.trim();
  if (!/^[0-9]$/.test(trimmed)) {
    return { ok: false, error: `Size decimals is a whole number from 0 to ${MAX_SIZE_DECIMALS}.` };
  }
  return { ok: true, value: Number(trimmed) };
}

function symbolOf(form: Pick<IntradayImportForm, 'symbol'>): { symbol?: string } {
  const symbol = form.symbol.trim();
  return symbol ? { symbol } : {};
}

/** What the preview needs. The exchange is not part of it: a preview stores nothing. */
export function buildPreviewInput(
  form: IntradayImportForm,
  filePath: string,
  pcOffsetMinutes: number,
): Checked<IntradayCsvPreviewInput> {
  if (!filePath) return { ok: false, error: 'Choose a CSV file first.' };
  const offset = fileUtcOffsetMinutes(form, pcOffsetMinutes);
  if (!offset.ok) return offset;
  const sizeDecimals = parseSizeDecimals(form.sizeDecimalsText);
  if (!sizeDecimals.ok) return sizeDecimals;
  return {
    ok: true,
    value: {
      version: INTRADAY_IMPORT_VERSION,
      kind: form.kind,
      filePath,
      ...symbolOf(form),
      fileUtcOffsetMinutes: offset.value,
      sizeDecimals: sizeDecimals.value,
    },
  };
}

/**
 * What the import needs. `kind` is the kind the preview settled on, so an
 * import never guesses it. `sparseMinutesConfirmed` is sent only after the
 * user has said that a file which looks like another bar size is 1-minute data
 * with gaps.
 */
export function buildImportInput(
  form: IntradayImportForm,
  filePath: string,
  kind: IntradayCsvKind,
  pcOffsetMinutes: number,
  sparseMinutesConfirmed = false,
): Checked<IntradayCsvImportInput> {
  if (!filePath) return { ok: false, error: 'Choose a CSV file first.' };
  const exchange = normalizeExchangeName(form.exchange);
  if (!exchange) return { ok: false, error: 'Type the exchange name the symbols are stored under.' };
  const offset = fileUtcOffsetMinutes(form, pcOffsetMinutes);
  if (!offset.ok) return offset;
  const sizeDecimals = parseSizeDecimals(form.sizeDecimalsText);
  if (!sizeDecimals.ok) return sizeDecimals;
  if (kind === 'bars' && form.sameTime === '') {
    return {
      ok: false,
      error: 'Choose whether a different bar for the same minute replaces the stored bar or is skipped.',
    };
  }
  return {
    ok: true,
    value: {
      version: INTRADAY_IMPORT_VERSION,
      kind,
      filePath,
      exchange,
      ...symbolOf(form),
      fileUtcOffsetMinutes: offset.value,
      sizeDecimals: sizeDecimals.value,
      ...(kind === 'bars' && form.sameTime !== '' ? { sameTime: form.sameTime } : {}),
      ...(kind === 'bars' && sparseMinutesConfirmed ? { sparseMinutesConfirmed: true } : {}),
    },
  };
}

function floorMod(value: number, divisor: number): number {
  return ((value % divisor) + divisor) % divisor;
}

function two(value: number): string {
  return String(value).padStart(2, '0');
}

/**
 * A stored time on a clock that is `offsetMinutes` east of UTC:
 * `2026-10-01 09:15:00`, with the fraction of a second only when it is not
 * zero. Exact: whole-number arithmetic on microseconds.
 */
export function formatTimeUs(timeUs: number, offsetMinutes: number): string {
  if (!Number.isSafeInteger(timeUs) || Math.abs(timeUs) > MAX_ABS_TIME_US) return '';
  const local = timeUs + offsetMinutes * 60 * MICROS_PER_SECOND;
  const microsOfDay = floorMod(local, MICROS_PER_DAY);
  const { year, month, day } = civilFromDayNumber((local - microsOfDay) / MICROS_PER_DAY);
  const micros = microsOfDay % MICROS_PER_SECOND;
  const secondsOfDay = (microsOfDay - micros) / MICROS_PER_SECOND;
  const hours = Math.floor(secondsOfDay / 3_600);
  const minutes = Math.floor((secondsOfDay % 3_600) / 60);
  const seconds = secondsOfDay % 60;
  const fraction = micros === 0 ? '' : `.${String(micros).padStart(6, '0').replace(/0+$/, '')}`;
  return `${year}-${two(month)}-${two(day)} ${two(hours)}:${two(minutes)}:${two(seconds)}${fraction}`;
}

/**
 * The same moment on the PC's clock. The PC's offset is read for that moment,
 * so a date on the other side of a clock change shows as the PC showed it.
 */
export function formatTimeUsOnPcClock(
  timeUs: number,
  offsetAt: (at: Date) => number = pcUtcOffsetMinutes,
): string {
  if (!Number.isSafeInteger(timeUs) || Math.abs(timeUs) > MAX_ABS_TIME_US) return '';
  return formatTimeUs(timeUs, offsetAt(new Date(Math.floor(timeUs / 1_000))));
}

export function formatCount(value: number): string {
  return value.toLocaleString('en-US');
}

export function formatFileSize(bytes: number): string {
  if (bytes < 1_024) return `${formatCount(bytes)} bytes`;
  if (bytes < 1_048_576) return `${(bytes / 1_024).toFixed(1)} KB`;
  if (bytes < 1_073_741_824) return `${(bytes / 1_048_576).toFixed(1)} MB`;
  return `${(bytes / 1_073_741_824).toFixed(2)} GB`;
}

export function fileNameOf(filePath: string): string {
  return filePath.split(/[\\/]/).pop() || filePath;
}

/** How far the running step is, from 0 to 1, or null when the step has no measure. */
export function progressFraction(progress: IntradayCsvImportProgress): number | null {
  if (progress.phase === 'reading' && progress.bytesTotal > 0) {
    return Math.min(1, progress.bytesRead / progress.bytesTotal);
  }
  if (progress.phase === 'publishing' && progress.partitionsTotal > 0) {
    return Math.min(1, progress.partitionsDone / progress.partitionsTotal);
  }
  return null;
}

export function progressText(progress: IntradayCsvImportProgress): string {
  const rows = `${formatCount(progress.rowsRead)} rows read`;
  switch (progress.phase) {
    case 'reading': {
      const fraction = progressFraction(progress);
      return fraction === null
        ? `Reading the file: ${rows}`
        : `Reading the file: ${rows}, ${Math.floor(fraction * 100)}%`;
    }
    case 'preparing':
      return `Sorting and checking: ${rows}`;
    case 'publishing':
      return `Saving: ${formatCount(progress.partitionsDone)} of ${formatCount(progress.partitionsTotal)} files`;
    case 'buildingBars':
      return 'Building 1-minute and daily bars';
  }
}

/** The import can be stopped while it reads and checks. Once it saves, it finishes. */
export function canCancelAt(progress: IntradayCsvImportProgress | null): boolean {
  return progress === null || progress.phase === 'reading' || progress.phase === 'preparing';
}

export function kindLabel(kind: IntradayCsvKind): string {
  return kind === 'ticks' ? 'Ticks' : '1-minute bars';
}

const VALUE_LABELS: Record<string, string> = {
  price: 'Price',
  size: 'Size',
  side: 'Side',
  open: 'Open',
  high: 'High',
  low: 'Low',
  close: 'Close',
  volume: 'Volume',
  openInterest: 'Open interest',
};

export function valueFieldLabel(field: string): string {
  return VALUE_LABELS[field] ?? field;
}

export function timeZoneLabel(offsetMinutes: number): string {
  return offsetMinutes === 0 ? 'UTC' : `UTC${formatUtcOffset(offsetMinutes)}`;
}

/** The lines of the report, in the order the design lists them. */
export function reportItems(report: IntradayCsvImportReport): Array<{ label: string; value: string }> {
  const items = [
    { label: 'Rows read', value: formatCount(report.rowsRead) },
    { label: 'Stored', value: formatCount(report.rowsStored) },
    { label: 'Skipped as duplicates', value: formatCount(report.rowsDuplicate) },
    { label: 'Rejected', value: formatCount(report.rowsRejected) },
    { label: 'Out of time order, sorted', value: formatCount(report.rowsOutOfOrder) },
  ];
  if (report.kind === 'bars') {
    items.push(
      { label: 'Replaced stored bars', value: formatCount(report.rowsReplaced ?? 0) },
      { label: 'Skipped, stored bar kept', value: formatCount(report.rowsSkipped ?? 0) },
      { label: 'Skipped, ticks cover the minute', value: formatCount(report.rowsCoveredByTicks ?? 0) },
      { label: 'Repeated in the file', value: formatCount(report.rowsRepeatedInFile ?? 0) },
    );
  }
  items.push(
    { label: 'Symbols', value: formatCount(report.symbols.length) },
    { label: '1-minute bars built', value: formatCount(report.bars.barsBuilt) },
    { label: 'Trades the spike filter left out of bars', value: formatCount(report.bars.tradesLeftOut) },
  );
  return items;
}
