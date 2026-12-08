import { normalizeExchangeIdentifier } from '@/platform/exchanges';

export type QuoteEditorExchangeScope = 'ALL' | (string & {});

export const QUOTE_EDITOR_EXCHANGE_OPTIONS: ReadonlyArray<{
  value: string;
  label: string;
}> = [
  { value: 'ALL', label: 'ALL' },
  { value: 'NSE', label: 'NSE' },
  { value: 'NSE_INDEX', label: 'NSE-INDEX' },
  { value: 'BSE', label: 'BSE' },
  { value: 'BSE_INDEX', label: 'BSE-INDEX' },
  { value: 'MCX', label: 'MCX' },
];

const DEFAULT_CONCRETE_EXCHANGES: readonly string[] = [
  'NSE',
  'NSE_INDEX',
  'BSE',
  'BSE_INDEX',
  'MCX',
];

/**
 * Adds active-database exchanges after the historical bounded scopes. Discovery is
 * best-effort: malformed ids and the `ALL` filter are ignored, and an empty result keeps the
 * accepted Quote Editor options unchanged.
 */
export function buildQuoteEditorExchangeOptions(
  discovered: readonly string[] | null | undefined,
): Array<{ value: string; label: string }> {
  const options = QUOTE_EDITOR_EXCHANGE_OPTIONS.map((option) => ({ ...option }));
  const known = new Set(options.map((option) => option.value));
  for (const value of discovered ?? []) {
    const exchange = normalizeExchangeIdentifier(value);
    if (!exchange || known.has(exchange)) {
      continue;
    }
    known.add(exchange);
    options.push({ value: exchange, label: exchange.replace(/_/g, '-') });
  }
  return options;
}

export function normalizeQuoteEditorExchangeScope(value: string): QuoteEditorExchangeScope | null {
  const normalized = value.trim().toUpperCase().replace(/-/g, '_');
  if (normalized === 'ALL') {
    return 'ALL';
  }
  return normalizeExchangeIdentifier(normalized);
}

export function resolveQuoteEditorWriteExchange(
  scope: string,
  selectedRowExchange: string | null,
): Exclude<QuoteEditorExchangeScope, 'ALL'> | null {
  const normalizedScope = normalizeQuoteEditorExchangeScope(scope);
  if (!normalizedScope) {
    return null;
  }
  if (normalizedScope !== 'ALL') {
    return normalizedScope;
  }

  const normalizedRowExchange = selectedRowExchange
    ? normalizeQuoteEditorExchangeScope(selectedRowExchange)
    : null;
  if (!normalizedRowExchange || normalizedRowExchange === 'ALL') {
    return null;
  }
  return normalizedRowExchange;
}

export function buildAllExchangeDeleteConfirmation(
  fromDate: string,
  toDate: string,
  exchanges: readonly string[] = DEFAULT_CONCRETE_EXCHANGES,
): string {
  const dateText = fromDate === toDate ? fromDate : `${fromDate} to ${toDate}`;
  return [
    `Delete Quote Editor data for ${dateText} from ALL exchanges?`,
    '',
    'The following exchange stores will be checked:',
    `${exchanges.map((exchange) => quoteEditorExchangeLabel(exchange)).join(', ')}.`,
    '',
    'This modifies canonical quotation history and cannot be undone from Quote Editor.',
  ].join('\n');
}
export function quoteEditorExchangeLabel(value: string): string {
  const normalized = normalizeQuoteEditorExchangeScope(value);
  if (!normalized) {
    return value.trim().toUpperCase();
  }
  if (normalized === 'ALL') {
    return 'ALL';
  }
  return QUOTE_EDITOR_EXCHANGE_OPTIONS.find((option) => option.value === normalized)?.label ?? normalized;
}

export type QuoteEditorExchangeCounts = Record<string, number>;

export const QUOTE_EDITOR_TABLE_CELL_STYLE = {
  minWidth: 0,
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
} as const;

export function summarizeQuoteEditorRowsByExchange(
  rows: ReadonlyArray<{ exchange: string }>,
  exchanges: readonly string[] = DEFAULT_CONCRETE_EXCHANGES,
): QuoteEditorExchangeCounts {
  const counts: QuoteEditorExchangeCounts = {};
  for (const exchange of exchanges) {
    counts[exchange] = 0;
  }

  for (const row of rows) {
    const exchange = normalizeQuoteEditorExchangeScope(row.exchange);
    if (exchange && exchange !== 'ALL' && Object.prototype.hasOwnProperty.call(counts, exchange)) {
      counts[exchange] += 1;
    }
  }

  return counts;
}

export function formatQuoteEditorAllLoadSummary(
  date: string,
  total: number,
  counts: QuoteEditorExchangeCounts,
  exchanges: readonly string[] = DEFAULT_CONCRETE_EXCHANGES,
): string {
  const parts = exchanges.map(
    (exchange) => `${quoteEditorExchangeLabel(exchange)}=${counts[exchange] ?? 0}`,
  );
  const exchangeSummary = parts.length
    ? parts.map((part, index) => (index === parts.length - 1 ? `${part}.` : `${part};`)).join(' ')
    : 'No exchange stores.';
  return `Loaded ${total} quotes for ${date}. ${exchangeSummary}`;
}
