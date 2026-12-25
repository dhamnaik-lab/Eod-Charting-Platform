import { formatDailyScanDate } from './dailyScan';
import type { ScannerResult } from './types';

/** What a finished scan was, for the summary line and the top of an export. */
export interface ScanRunInfo {
  kind: 'Daily Scan' | 'Scan' | 'Formula scan';
  /** ISO time of the scan. */
  scannedAt: string;
  cancelled: boolean;
  /** Symbols the scan covered, read or not. */
  symbolCount: number;
  /** Symbols without an answer: too few bars, or not readable. The Warnings section names them. */
  skippedCount: number;
  /** The latest trading day in the database, per exchange. Empty when it is not known. */
  dataDates: ReadonlyArray<{ exchange: string; date: string }>;
  /** Set when the scan was asked to stop at a date. */
  toDate: string | null;
  priceBasis: 'adjusted' | 'raw';
  symbolsLabel: string;
  lookbackLabel: string;
  ruleNames: readonly string[];
  /** More lines for the top of an export, as name and value. */
  notes?: ReadonlyArray<readonly [string, string]>;
}

const count = (value: number): string => value.toLocaleString('en-IN');
const plural = (value: number, word: string, many = `${word}s`): string => `${count(value)} ${value === 1 ? word : many}`;

/**
 * The data dates of a scan: the latest trading day of each exchange that has a symbol in the
 * scan. The sessions that were read can hold more exchanges than were scanned, for example the
 * index exchange beside a stock exchange; those say nothing about this scan.
 */
export function scanDataDates(
  sessions: ReadonlyMap<string, { latest: string }>,
  targets: ReadonlyArray<{ exchange: string }>,
): Array<{ exchange: string; date: string }> {
  const scanned = new Set(targets.map((target) => target.exchange));
  return [...sessions]
    .filter(([exchange]) => scanned.has(exchange))
    .map(([exchange, session]) => ({ exchange, date: session.latest }));
}

function describeDataDate(info: Pick<ScanRunInfo, 'dataDates' | 'toDate'>): string {
  if (info.toDate) return `data up to ${formatDailyScanDate(info.toDate)}`;
  if (info.dataDates.length === 0) return '';
  // One date needs no exchange names, also when several exchanges share it.
  if (new Set(info.dataDates.map(({ date }) => date)).size === 1) {
    return `data of ${formatDailyScanDate(info.dataDates[0]!.date)}`;
  }
  return `data of ${info.dataDates.map(({ exchange, date }) => `${exchange} ${formatDailyScanDate(date)}`).join(' and ')}`;
}

/**
 * One line about the last scan, for example
 * "2,525 scanned, 41 matches on 37 symbols, 2 skipped, data of 23 Dec 2026."
 */
export function formatScanRunSummary(
  info: ScanRunInfo,
  results: readonly ScannerResult[],
  shownCount: number,
): string {
  const symbols = new Set(results.map((result) => `${result.exchange}:${result.symbol}`)).size;
  const parts = [
    `${count(info.symbolCount)} scanned`,
    results.length === 0 ? '0 matches' : `${plural(results.length, 'match', 'matches')} on ${plural(symbols, 'symbol')}`,
  ];
  if (info.skippedCount > 0) parts.push(`${count(info.skippedCount)} skipped`);
  const dataDate = describeDataDate(info);
  if (dataDate) parts.push(dataDate);
  const hidden = results.length - shownCount;
  return `${info.cancelled ? 'Cancelled scan: ' : ''}${parts.join(', ')}.${hidden > 0 ? ` ${count(hidden)} hidden by filters.` : ''}`;
}

export const RESULTS_CSV_COLUMNS = [
  'Exchange', 'Symbol', 'Scanner', 'Group', 'Direction', 'Score', 'Date', 'Stage', 'Quality',
  'Breakout level', 'Target', 'Stop', 'Matches in history', 'Last matched', 'Built bars', 'Reasons', 'Values',
] as const;

export interface ResultsCsvInput {
  info: ScanRunInfo;
  summary: string;
  /** The rows as they are shown: filtered and in the shown order. */
  rows: readonly ScannerResult[];
  /** The filters that are on, as text. */
  filters: readonly string[];
  /** The order of the rows, as text. */
  sort: string;
  groupLabel?: (result: ScannerResult) => string;
  /** "EXCHANGE:SYMBOL" of the symbols whose daily bars are built from intraday data. */
  builtDailyKeys?: ReadonlySet<string>;
}

/** A spreadsheet takes a text that starts with one of these for a formula. */
const FORMULA_START = /^[=+\-@\t\r]/;

function textCell(value: string | undefined | null): string {
  const text = value ?? '';
  return quote(FORMULA_START.test(text) ? `'${text}` : text);
}

function numberCell(value: number | undefined | null): string {
  return typeof value === 'number' && Number.isFinite(value) ? String(value) : '';
}

function quote(text: string): string {
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function formatScanTime(isoTime: string): string {
  const time = new Date(isoTime);
  if (Number.isNaN(time.getTime())) return isoTime;
  const two = (value: number) => String(value).padStart(2, '0');
  return `${time.getFullYear()}-${two(time.getMonth() + 1)}-${two(time.getDate())} ${two(time.getHours())}:${two(time.getMinutes())}`;
}

/**
 * The export: what the scan was, one name and value per line, then an empty line, then the
 * table. Dates are YYYY-MM-DD and numbers have no thousands separators, so the file reads back.
 */
export function buildResultsCsv(input: ResultsCsvInput): string {
  const { info, rows } = input;
  const dataDate = describeDataDate(info);
  const top: Array<readonly [string, string]> = [
    ['Scanner results', info.kind],
    ['Scan time', formatScanTime(info.scannedAt)],
    ['Summary', input.summary],
    ['Data date', dataDate ? dataDate.replace(/^data (of|up to) /, (_, word: string) => (word === 'of' ? '' : 'up to ')) : 'not known'],
    ['Price basis', info.priceBasis === 'adjusted'
      ? 'Adjusted prices (split, bonus, demerger, rights)'
      : 'Raw prices, not adjusted'],
    ['Symbols', info.symbolsLabel],
    ['Look-back', info.lookbackLabel],
    ['Rules', info.ruleNames.join('; ')],
    ...(info.notes ?? []),
    ['Filters', input.filters.length > 0 ? input.filters.join('; ') : 'none'],
    ['Sort', input.sort],
    ['Rows', String(rows.length)],
  ];
  const lines = top.map(([name, value]) => `${textCell(name)},${textCell(value)}`);
  lines.push('', RESULTS_CSV_COLUMNS.join(','));
  for (const result of rows) {
    const pattern = result.chartPattern;
    // The target and stop a result holds, as the chart cards read them. A card of a forming
    // setup can also draw a measured target; that one is worked out from the price bars and is
    // not part of the result, so it is not in the file.
    const projection = pattern?.geometry?.targetProjection;
    const values = Object.entries(result.values ?? {})
      .map(([key, value]) => `${key}: ${value ?? '-'}`)
      .join('; ');
    lines.push([
      textCell(result.exchange),
      textCell(result.symbol),
      textCell(result.scannerName),
      textCell(input.groupLabel?.(result) ?? result.categoryName),
      textCell(result.direction),
      numberCell(result.score),
      textCell(result.date),
      textCell(pattern?.lifecycle?.stage),
      numberCell(pattern?.qualityScore),
      numberCell(pattern?.breakoutLevel),
      numberCell(pattern?.targetPrice ?? projection?.targetPrice),
      numberCell(pattern?.stopLossPrice ?? projection?.stopLossPrice),
      numberCell(result.history?.matchCount),
      textCell(result.history?.lastMatchedDate),
      input.builtDailyKeys?.has(`${result.exchange}:${result.symbol}`) ? 'yes' : '',
      textCell(result.reasons?.join('; ')),
      textCell(values),
    ].join(','));
  }
  return `${lines.join('\r\n')}\r\n`;
}

/** "scanner-results-20261225-2015.csv", in local time. */
export function resultsCsvFileName(now: Date): string {
  const two = (value: number) => String(value).padStart(2, '0');
  return `scanner-results-${now.getFullYear()}${two(now.getMonth() + 1)}${two(now.getDate())}-${two(now.getHours())}${two(now.getMinutes())}.csv`;
}

/**
 * Hands a text file to the web view, which saves it like any download: to the Downloads folder,
 * as the chart screenshot is. The mark at the start lets a spreadsheet read it as UTF-8.
 */
export function downloadCsvFile(fileName: string, csv: string): void {
  const url = URL.createObjectURL(new Blob(['\uFEFF', csv], { type: 'text/csv;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
