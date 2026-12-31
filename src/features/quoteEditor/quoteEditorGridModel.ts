import type { BatchQuoteUpsertRow, EodQuoteRow } from '@/platform';

export type EditableEodField =
  | 'date'
  | 'open'
  | 'high'
  | 'low'
  | 'close'
  | 'volume'
  | 'openInterest';

export type EodGridColumnKey =
  | 'date'
  | 'open'
  | 'high'
  | 'low'
  | 'close'
  | 'prevClose'
  | 'pctChange'
  | 'volume'
  | 'openInterest';

export type DateRangePreset = '1M' | '3M' | '1Y' | '5Y' | 'ALL';

export interface EodRowValidation {
  valid: boolean;
  errors: string[];
  invalidFields: EditableEodField[];
}

export interface ParsedTsvEodResult {
  rows: BatchQuoteUpsertRow[];
  errors: string[];
}

export const EDITABLE_EOD_NUMERIC_FIELDS: readonly Exclude<EditableEodField, 'date'>[] = [
  'open',
  'high',
  'low',
  'close',
  'volume',
  'openInterest',
];

export function decimalsFromScale(priceScale: number): number {
  if (!Number.isFinite(priceScale) || priceScale <= 1) {
    return 0;
  }
  const raw = Math.ceil(Math.log10(priceScale) - 1e-12);
  return Math.min(8, Math.max(0, raw));
}

export function formatPriceByScale(
  value: number | null | undefined,
  priceScale: number,
): string {
  if (value == null || !Number.isFinite(value)) {
    return '—';
  }
  const maxDecimals = decimalsFromScale(priceScale);
  const minDecimals = Math.min(2, maxDecimals);
  const fixed = value.toFixed(maxDecimals);
  if (maxDecimals <= minDecimals) {
    return fixed;
  }
  const [intPart, fracPart = ''] = fixed.split('.');
  let end = fracPart.length;
  while (end > minDecimals && fracPart[end - 1] === '0') {
    end -= 1;
  }
  return end > 0 ? `${intPart}.${fracPart.slice(0, end)}` : intPart;
}

export function formatEditableNumber(
  value: number | null | undefined,
  priceScale: number,
  isInteger = false,
): string {
  if (value == null || !Number.isFinite(value)) {
    return '';
  }
  if (isInteger) {
    return String(Math.round(value));
  }
  return formatPriceByScale(value, priceScale);
}

export function computePctChange(
  close: number,
  prevClose: number | null | undefined,
): number | null {
  if (
    prevClose == null ||
    !Number.isFinite(close) ||
    !Number.isFinite(prevClose) ||
    prevClose <= 0
  ) {
    return null;
  }
  return ((close - prevClose) / prevClose) * 100;
}

export function formatPctChange(pct: number | null): string {
  if (pct == null || !Number.isFinite(pct)) {
    return '—';
  }
  const sign = pct > 0 ? '+' : '';
  return `${sign}${pct.toFixed(2)}%`;
}

export function formatIntegerMetric(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) {
    return '—';
  }
  return Math.round(value).toLocaleString();
}

export function isValidIsoDate(date: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date.trim());
  if (!match) {
    return false;
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) {
    return false;
  }
  const parsed = new Date(Date.UTC(year, month - 1, day));
  return (
    parsed.getUTCFullYear() === year &&
    parsed.getUTCMonth() === month - 1 &&
    parsed.getUTCDate() === day
  );
}

export function validateEodRow(
  row: Pick<
    EodQuoteRow,
    'date' | 'open' | 'high' | 'low' | 'close' | 'volume' | 'openInterest'
  >,
): EodRowValidation {
  const errors: string[] = [];
  const invalidSet = new Set<EditableEodField>();

  if (!isValidIsoDate(row.date)) {
    errors.push('Date must be a valid YYYY-MM-DD calendar date.');
    invalidSet.add('date');
  }

  const priceEntries: Array<[Exclude<EditableEodField, 'date'>, string, number]> = [
    ['open', 'Open', row.open],
    ['high', 'High', row.high],
    ['low', 'Low', row.low],
    ['close', 'Close', row.close],
  ];
  let allPricesValid = true;
  for (const [key, label, value] of priceEntries) {
    if (!Number.isFinite(value) || value <= 0) {
      errors.push(`${label} must be greater than zero.`);
      invalidSet.add(key);
      allPricesValid = false;
    }
  }

  if (allPricesValid) {
    const highBound = Math.max(row.open, row.close, row.low);
    const lowBound = Math.min(row.open, row.close, row.high);
    if (row.high < highBound) {
      errors.push('High must be >= Open, Close, and Low.');
      invalidSet.add('high');
    }
    if (row.low > lowBound) {
      errors.push('Low must be <= Open, Close, and High.');
      invalidSet.add('low');
    }
  }

  if (!Number.isFinite(row.volume) || row.volume < 0) {
    errors.push('Volume must be zero or greater.');
    invalidSet.add('volume');
  }
  if (!Number.isFinite(row.openInterest) || row.openInterest < 0) {
    errors.push('Open Interest must be zero or greater.');
    invalidSet.add('openInterest');
  }

  return {
    valid: errors.length === 0,
    errors,
    invalidFields: Array.from(invalidSet),
  };
}

export function clampOhlcBounds<
  T extends { open: number; high: number; low: number; close: number },
>(row: T): T {
  const maxOc = Math.max(row.open, row.close);
  const minOc = Math.min(row.open, row.close);
  const high = Math.max(row.high, maxOc, row.low);
  const low = Math.min(row.low, minOc, high);
  return { ...row, high, low };
}

export function serializeEodRowsToTsv(
  rows: readonly EodQuoteRow[],
  includeHeader = true,
): string {
  const lines: string[] = [];
  if (includeHeader) {
    lines.push('Date\tOpen\tHigh\tLow\tClose\tVolume\tOpenInterest');
  }
  for (const row of rows) {
    lines.push(
      [
        row.date,
        row.open,
        row.high,
        row.low,
        row.close,
        row.volume,
        row.openInterest,
      ].join('\t'),
    );
  }
  return lines.join('\n');
}

function parseNumericCell(raw: string | undefined, stripCommas: boolean, fallback?: number): number {
  const trimmed = (raw ?? '').trim();
  if (!trimmed) {
    return fallback ?? Number.NaN;
  }
  const normalized = stripCommas ? trimmed.replace(/,/g, '') : trimmed;
  return Number(normalized);
}

export function parseEodRowsFromTsv(text: string): ParsedTsvEodResult {
  const rows: BatchQuoteUpsertRow[] = [];
  const errors: string[] = [];
  const lines = text.split(/\r?\n/);

  let sawDataOrHeader = false;
  for (let index = 0; index < lines.length; index += 1) {
    const rawLine = lines[index].trim();
    if (!rawLine) {
      continue;
    }

    const lineNumber = index + 1;
    const isTab = rawLine.includes('\t');
    const cells = (isTab ? rawLine.split('\t') : rawLine.split(',')).map((cell) => cell.trim());

    if (!sawDataOrHeader) {
      sawDataOrHeader = true;
      if (/^date$/i.test(cells[0] ?? '') && !isValidIsoDate(cells[0] ?? '')) {
        continue;
      }
    }

    if (cells.length < 5 || cells.length > 7) {
      errors.push(`Line ${lineNumber}: expected 5 to 7 columns (Date, O, H, L, C[, V[, OI]]).`);
      continue;
    }

    const date = cells[0] ?? '';
    const open = parseNumericCell(cells[1], isTab);
    const high = parseNumericCell(cells[2], isTab);
    const low = parseNumericCell(cells[3], isTab);
    const close = parseNumericCell(cells[4], isTab);
    const volume = parseNumericCell(cells[5], isTab, 0);
    const openInterest = parseNumericCell(cells[6], isTab, 0);

    const validation = validateEodRow({
      date,
      open,
      high,
      low,
      close,
      volume,
      openInterest,
    });
    if (!validation.valid) {
      errors.push(`Line ${lineNumber} (${date || 'blank date'}): ${validation.errors.join(' ')}`);
      continue;
    }

    rows.push({
      date,
      open,
      high,
      low,
      close,
      volume,
      openInterest,
    });
  }

  return { rows, errors };
}

function formatUtcIsoDate(year: number, monthIndex: number, day: number): string {
  const date = new Date(Date.UTC(year, monthIndex, day));
  const y = String(date.getUTCFullYear()).padStart(4, '0');
  const m = String(date.getUTCMonth() + 1).padStart(2, '0');
  const d = String(date.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function subtractMonthsClamped(anchor: string, months: number): string {
  const [yStr, mStr, dStr] = anchor.split('-');
  const anchorYear = Number(yStr);
  const anchorMonth = Number(mStr) - 1;
  const anchorDay = Number(dStr);
  const targetTotalMonths = anchorYear * 12 + anchorMonth - months;
  const targetYear = Math.floor(targetTotalMonths / 12);
  const targetMonth = ((targetTotalMonths % 12) + 12) % 12;
  const lastDayOfTargetMonth = new Date(Date.UTC(targetYear, targetMonth + 1, 0)).getUTCDate();
  const clampedDay = Math.min(anchorDay, lastDayOfTargetMonth);
  return formatUtcIsoDate(targetYear, targetMonth, clampedDay);
}

export function computeDateRangeForPreset(
  preset: DateRangePreset,
  anchorDate: string,
): { fromDate: string; toDate: string } {
  if (preset === 'ALL') {
    return { fromDate: '', toDate: '' };
  }
  const toDate = isValidIsoDate(anchorDate)
    ? anchorDate.trim()
    : new Date().toISOString().slice(0, 10);

  switch (preset) {
    case '1M':
      return { fromDate: subtractMonthsClamped(toDate, 1), toDate };
    case '3M':
      return { fromDate: subtractMonthsClamped(toDate, 3), toDate };
    case '1Y':
      return { fromDate: subtractMonthsClamped(toDate, 12), toDate };
    case '5Y':
      return { fromDate: subtractMonthsClamped(toDate, 60), toDate };
  }
}
