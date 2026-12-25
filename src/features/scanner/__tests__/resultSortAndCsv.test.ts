import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { sortResultsForCards } from '@/features/scanner/dailyScan';
import {
  RESULT_SORT_COLUMNS,
  describeResultSort,
  sortScannerResults,
  toggleResultSort,
} from '@/features/scanner/resultSort';
import {
  RESULTS_CSV_COLUMNS,
  buildResultsCsv,
  formatScanRunSummary,
  resultsCsvFileName,
  scanDataDates,
  type ScanRunInfo,
} from '@/features/scanner/resultsCsv';
import type { ScannerResult } from '@/features/scanner/types';

// Scanner step 6a, part one: one order for the table, the cards and the export.

function result(symbol: string, part: Partial<ScannerResult> = {}, quality?: number, stage?: string): ScannerResult {
  return {
    symbol, exchange: 'NSE', scannerId: 'chart_flat_base', scannerName: 'Flat Base', categoryId: 'chart',
    categoryName: 'Chart Patterns', date: '2026-12-23', matched: true, generatedAt: '2026-12-25T10:00:00.000Z',
    ...(quality === undefined && !stage
      ? {}
      : { chartPattern: { qualityScore: quality, ...(stage ? { lifecycle: { stage } } : {}) } as ScannerResult['chartPattern'] }),
    ...part,
  };
}

const symbols = (results: readonly ScannerResult[]) => results.map((item) => item.symbol);

const results = [
  result('INFY', { score: 70, date: '2026-12-22', direction: 'bullish' }, 60, 'breakout'),
  result('ACC', { score: 90, date: '2026-12-23', direction: 'bearish', scannerName: 'Cup and Handle' }, 80, 'developing'),
  result('TCS', { date: '2026-12-21' }),
  result('M&M', { score: 70, date: '2026-12-23', direction: 'bullish' }, 80, 'near-breakout'),
];

describe('the order of the Results list', () => {
  it('keeps the given order without a sort, and does not change the list it is given', () => {
    const before = [...results];
    expect(sortScannerResults(results, null)).toEqual(results);
    sortScannerResults(results, { column: 'symbol', descending: true });
    expect(results).toEqual(before);
  });

  it('sorts by every column in both directions', () => {
    const order = (column: Parameters<typeof toggleResultSort>[1], descending: boolean) =>
      symbols(sortScannerResults(results, { column, descending }));
    expect(order('symbol', false)).toEqual(['ACC', 'INFY', 'M&M', 'TCS']);
    expect(order('symbol', true)).toEqual(['TCS', 'M&M', 'INFY', 'ACC']);
    expect(order('scanner', false)).toEqual(['ACC', 'INFY', 'TCS', 'M&M']);
    expect(order('date', true)).toEqual(['ACC', 'M&M', 'INFY', 'TCS']);
    expect(order('date', false)).toEqual(['TCS', 'INFY', 'ACC', 'M&M']);
    expect(order('stage', false)).toEqual(['ACC', 'M&M', 'INFY', 'TCS']);
  });

  it('puts a result without a value last in both directions, and keeps equal values in the given order', () => {
    expect(symbols(sortScannerResults(results, { column: 'score', descending: true }))).toEqual(['ACC', 'INFY', 'M&M', 'TCS']);
    expect(symbols(sortScannerResults(results, { column: 'score', descending: false }))).toEqual(['INFY', 'M&M', 'ACC', 'TCS']);
    expect(symbols(sortScannerResults(results, { column: 'quality', descending: true }))).toEqual(['ACC', 'M&M', 'INFY', 'TCS']);
    expect(symbols(sortScannerResults(results, { column: 'direction', descending: true }))).toEqual(['INFY', 'M&M', 'ACC', 'TCS']);
  });

  it('starts numbers and dates at the top end, text at A, and turns around on the next click', () => {
    expect(toggleResultSort(null, 'date')).toEqual({ column: 'date', descending: true });
    expect(toggleResultSort(null, 'symbol')).toEqual({ column: 'symbol', descending: false });
    expect(toggleResultSort({ column: 'symbol', descending: false }, 'symbol')).toEqual({ column: 'symbol', descending: true });
    expect(toggleResultSort({ column: 'symbol', descending: true }, 'score')).toEqual({ column: 'score', descending: true });
    expect(describeResultSort(null)).toBe('Default order');
    expect(describeResultSort({ column: 'date', descending: true })).toBe('Date, newest first');
    expect(RESULT_SORT_COLUMNS.map((column) => column.label)).toEqual([
      'Symbol', 'Scanner', 'Direction', 'Score', 'Quality', 'Date', 'Stage',
    ]);
  });
});

const info: ScanRunInfo = {
  kind: 'Daily Scan', scannedAt: '2026-12-25T10:00:00.000Z', cancelled: false, symbolCount: 2525, skippedCount: 2,
  dataDates: [{ exchange: 'NSE', date: '2026-12-23' }], toDate: null, priceBasis: 'adjusted',
  symbolsLabel: 'NSE, whole exchange', lookbackLabel: '800 bars, latest bar', ruleNames: ['Flat Base', 'Cup and Handle'],
};

describe('the summary line of a scan', () => {
  it('counts symbols, matches and skipped symbols, and names the data date', () => {
    expect(formatScanRunSummary(info, results, 4)).toBe(
      '2,525 scanned, 4 matches on 4 symbols, 2 skipped, data of 23 Dec 2026.',
    );
    const twice = [...results, result('ACC', { scannerName: 'VCP' })];
    expect(formatScanRunSummary(info, twice, 3)).toBe(
      '2,525 scanned, 5 matches on 4 symbols, 2 skipped, data of 23 Dec 2026. 2 hidden by filters.',
    );
  });

  it('says less when there is less to say', () => {
    const plain = { ...info, symbolCount: 1, skippedCount: 0, dataDates: [] };
    expect(formatScanRunSummary(plain, [], 0)).toBe('1 scanned, 0 matches.');
    expect(formatScanRunSummary({ ...plain, cancelled: true }, results.slice(0, 1), 1)).toBe(
      'Cancelled scan: 1 scanned, 1 match on 1 symbol.',
    );
    expect(formatScanRunSummary({ ...plain, toDate: '2026-11-30' }, [], 0)).toBe('1 scanned, 0 matches, data up to 30 Nov 2026.');
    const two = { ...plain, dataDates: [{ exchange: 'NSE', date: '2026-12-23' }, { exchange: 'BSE', date: '2026-12-22' }] };
    expect(formatScanRunSummary(two, [], 0)).toBe('1 scanned, 0 matches, data of NSE 23 Dec 2026 and BSE 22 Dec 2026.');
  });

  it('gives one date without exchange names when every exchange has the same date', () => {
    const same = { ...info, skippedCount: 0, dataDates: [{ exchange: 'NSE', date: '2026-12-24' }, { exchange: 'BSE', date: '2026-12-24' }] };
    expect(formatScanRunSummary(same, results, 4)).toBe('2,525 scanned, 4 matches on 4 symbols, data of 24 Dec 2026.');
    const top = buildResultsCsv({ info: same, summary: formatScanRunSummary(same, results, 4), rows: [], filters: [], sort: 'Default order' });
    expect(top).toContain('Summary,"2,525 scanned, 4 matches on 4 symbols, data of 24 Dec 2026."\r\n');
    expect(top).toContain('Data date,24 Dec 2026\r\n');
  });

  it('names only the exchanges that have a symbol in the scan', () => {
    // The sessions of a stock exchange are read together with those of its index exchange.
    const sessions = new Map([
      ['NSE', { latest: '2026-12-24' }],
      ['NSE_INDEX', { latest: '2026-12-23' }],
      ['BSE', { latest: '2026-12-22' }],
    ]);
    const nseOnly = scanDataDates(sessions, [{ exchange: 'NSE' }, { exchange: 'NSE' }]);
    expect(nseOnly).toEqual([{ exchange: 'NSE', date: '2026-12-24' }]);
    expect(formatScanRunSummary({ ...info, symbolCount: 500, skippedCount: 0, dataDates: nseOnly }, [], 0)).toBe(
      '500 scanned, 0 matches, data of 24 Dec 2026.',
    );
    expect(scanDataDates(sessions, [{ exchange: 'BSE' }, { exchange: 'NSE' }])).toEqual([
      { exchange: 'NSE', date: '2026-12-24' },
      { exchange: 'BSE', date: '2026-12-22' },
    ]);
    expect(scanDataDates(sessions, [])).toEqual([]);
    expect(scanDataDates(new Map(), [{ exchange: 'NSE' }])).toEqual([]);
  });
});

/** A reader for the file as a spreadsheet reads it: quotes, doubled quotes, line breaks in a cell. */
function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index]!;
    if (quoted) {
      if (char === '"' && text[index + 1] === '"') { cell += '"'; index += 1; }
      else if (char === '"') quoted = false;
      else cell += char;
    } else if (char === '"') quoted = true;
    else if (char === ',') { row.push(cell); cell = ''; }
    else if (char === '\r' && text[index + 1] === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; index += 1; }
    else cell += char;
  }
  return rows;
}

describe('the CSV export', () => {
  const awkward = result('BAJAJ-AUTO', {
    score: 81.5, direction: 'bullish', reasons: ['Closed above 1,250, "the rim"', '=SUM(A1) is not a formula'],
    values: { close: 1250.5, note: 'line one\nline two', flag: true, empty: null },
    history: { firstMatchedDate: '2026-12-01', lastMatchedDate: '2026-12-23', matchCount: 3 },
  }, 77, 'breakout');
  const rows = sortScannerResults([...results, awkward], { column: 'symbol', descending: true });
  const csv = buildResultsCsv({
    info: { ...info, notes: [['Daily Scan quality', 'Best setups (quality 75+); 12 lower-quality setups left out']] },
    summary: formatScanRunSummary(info, rows, rows.length),
    rows,
    filters: ['Direction: bullish', 'Min score: 60'],
    sort: 'Symbol, Z to A',
    builtDailyKeys: new Set(['NSE:TCS']),
  });
  const parsed = parseCsv(csv);
  const blank = parsed.findIndex((row) => row.length === 1 && row[0] === '');

  it('says at the top what the scan was', () => {
    const top = Object.fromEntries(parsed.slice(0, blank).map(([name, value]) => [name, value]));
    expect(top).toEqual({
      'Scanner results': 'Daily Scan',
      'Scan time': expect.stringMatching(/^2026-12-25 \d\d:\d\d$/),
      Summary: '2,525 scanned, 5 matches on 5 symbols, 2 skipped, data of 23 Dec 2026.',
      'Data date': '23 Dec 2026',
      'Price basis': 'Adjusted prices (split, bonus, demerger, rights)',
      Symbols: 'NSE, whole exchange',
      'Look-back': '800 bars, latest bar',
      Rules: 'Flat Base; Cup and Handle',
      'Daily Scan quality': 'Best setups (quality 75+); 12 lower-quality setups left out',
      Filters: 'Direction: bullish; Min score: 60',
      Sort: 'Symbol, Z to A',
      Rows: '5',
    });
  });

  it('reads back with the same rows in the same order', () => {
    expect(parsed[blank + 1]).toEqual([...RESULTS_CSV_COLUMNS]);
    const table = parsed.slice(blank + 2);
    expect(table).toHaveLength(rows.length);
    const column = (name: (typeof RESULTS_CSV_COLUMNS)[number]) => RESULTS_CSV_COLUMNS.indexOf(name);
    expect(table.map((row) => row[column('Symbol')])).toEqual(symbols(rows));
    expect(table.map((row) => row[column('Symbol')])).toEqual(['TCS', 'M&M', 'INFY', 'BAJAJ-AUTO', 'ACC']);
    for (const [index, row] of table.entries()) {
      expect(row).toHaveLength(RESULTS_CSV_COLUMNS.length);
      expect(row[column('Exchange')]).toBe('NSE');
      expect(row[column('Scanner')]).toBe(rows[index]!.scannerName);
      expect(row[column('Date')]).toBe(rows[index]!.date);
      expect(row[column('Score')]).toBe(rows[index]!.score === undefined ? '' : String(rows[index]!.score));
    }
    const bajaj = table[3]!;
    expect(bajaj[column('Quality')]).toBe('77');
    expect(bajaj[column('Stage')]).toBe('breakout');
    expect(bajaj[column('Matches in history')]).toBe('3');
    expect(bajaj[column('Last matched')]).toBe('2026-12-23');
    expect(bajaj[column('Reasons')]).toBe('Closed above 1,250, "the rim"; =SUM(A1) is not a formula');
    expect(bajaj[column('Values')]).toBe('close: 1250.5; note: line one\nline two; flag: true; empty: -');
    expect(table[0]![column('Built bars')]).toBe('yes');
    expect(table[1]![column('Built bars')]).toBe('');
  });

  it('gives the target and the stop that a result holds, as the chart cards read them', () => {
    const column = (name: (typeof RESULTS_CSV_COLUMNS)[number]) => RESULTS_CSV_COLUMNS.indexOf(name);
    const withPattern = (symbol: string, pattern: Record<string, unknown>) =>
      result(symbol, { chartPattern: pattern as unknown as ScannerResult['chartPattern'] });
    const projection = { breakoutPrice: 100, targetPrice: 377.56, stopLossPrice: 92.5, patternHeight: 20, potentialGainPct: 20, riskRewardRatio: 2 };
    const exported = parseCsv(buildResultsCsv({
      info,
      summary: '',
      filters: [],
      sort: 'Default order',
      rows: [
        // Only in the geometry: what the native scan returns for a pattern with a target of its own.
        withPattern('GEOMETRY', { geometry: { family: 'generic', targetProjection: projection } }),
        // The pattern's own values come first, as on the cards.
        withPattern('OWN', { targetPrice: 120, stopLossPrice: 95, geometry: { family: 'generic', targetProjection: projection } }),
        // A forming setup without a target of its own. The measured target a card can draw for
        // it comes from the price bars, not from the result, so the cells stay empty.
        withPattern('FORMING', {
          breakoutLevel: 818.4, lifecycle: { stage: 'developing' },
          geometry: { family: 'wedge', trendLines: [] },
        }),
        result('PLAIN'),
      ],
    })).slice(-4);
    expect(exported.map((row) => [row[column('Symbol')], row[column('Target')], row[column('Stop')]])).toEqual([
      ['GEOMETRY', '377.56', '92.5'],
      ['OWN', '120', '95'],
      ['FORMING', '', ''],
      ['PLAIN', '', ''],
    ]);
  });

  it('never hands a spreadsheet a formula', () => {
    const sly = result('=CMD', { scannerName: '+1', reasons: ['@x'], direction: 'bullish' });
    const cells = parseCsv(buildResultsCsv({ info, summary: '', rows: [sly], filters: [], sort: 'Default order' })).at(-1)!;
    expect(cells.slice(0, 5)).toEqual(['NSE', "'=CMD", "'+1", 'Chart Patterns', 'bullish']);
    expect(cells[RESULTS_CSV_COLUMNS.indexOf('Reasons')]).toBe("'@x");
  });

  it('names the file by the local time', () => {
    expect(resultsCsvFileName(new Date(2026, 11, 5, 9, 7))).toBe('scanner-results-20261205-0907.csv');
  });
});

describe('the Scanner window', () => {
  const source = readFileSync(resolve(process.cwd(), 'src/components/ScannerWindow.tsx'), 'utf8');

  it('gives the table, the cards and the export one order', () => {
    expect(source).toContain('const tableResults = useMemo(() => sortScannerResults(displayedResults, resultSort), [displayedResults, resultSort]);');
    expect(source).toContain('() => (resultSort ? tableResults : sortResultsForCards(displayedResults)),');
    expect(source).toContain("const exportRows = !formulaResults && resultsLayout === 'cards' ? cardResults : tableResults;");
    expect(source).toContain('tableResults.map((result) => (');
    expect(source).not.toContain('displayedResults.map((result) => (');
    // Without a sort the cards keep their own order.
    expect(symbols(sortResultsForCards(results))).toEqual(['ACC', 'M&M', 'INFY', 'TCS']);
  });

  it('has the sort, the export and the summary in Results, also for a formula scan', () => {
    // They are on the line of the summary, above the toolbar. On the toolbar they pushed its
    // last controls to a second row, and the cards lost height.
    const summaryRow = source.slice(
      source.indexOf('data-testid="scanner-results-summary-row"'),
      source.indexOf('data-testid="scanner-results-toolbar"'),
    );
    const toolbar = source.slice(source.indexOf('data-testid="scanner-results-toolbar"'), source.indexOf('<div style={resultsToolsRowStyle}>'));
    for (const id of ['scanner-run-summary', 'scanner-results-sort', 'scanner-results-sort-direction', 'scanner-results-export']) {
      expect(summaryRow, id).toContain(`data-testid="${id}"`);
      expect(toolbar, id).not.toContain(`data-testid="${id}"`);
      expect(source.split(`data-testid="${id}"`), id).toHaveLength(2);
    }
    expect(source.indexOf('data-testid="scanner-results-scroll"')).toBeLessThan(source.indexOf('data-testid="scanner-results-summary-row"'));
    // Only the exchanges of the scanned symbols are named in the summary.
    expect(source).toContain('dataDates: scanDataDates(sessions, targets),');
    expect(source).toContain("{renderSortHeader('symbol', 'Symbol')}");
    expect(source).toContain("kind: 'Formula scan',");
    // A new scan takes the old summary away at once.
    expect(source.match(/setRunInfo\(null\);/g)).toHaveLength(2);
  });

  it('has no priority badge, filter or sort any more', () => {
    for (const text of ['Priority sort', 'High (H)', 'getScannerPriorityBadgeStyle', 'filterAndSortScannerDefinitions', ' priority`']) {
      expect(source, text).not.toContain(text);
    }
    // A saved workspace keeps its two values.
    expect(source).toContain('setPriorityFilter(config.priorityFilter);');
    expect(source.match(/^\s+priorityFilter,$/gm)).toHaveLength(2);
  });
});
