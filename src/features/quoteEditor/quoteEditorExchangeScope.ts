export type QuoteEditorExchangeScope = string;

export interface QuoteEditorExchangeOption {
  value: QuoteEditorExchangeScope;
  label: string;
}

const EXCHANGE_CODE_PATTERN = /^[A-Z0-9][A-Z0-9_]{0,31}$/;
const INDEX_SUFFIX = '_INDEX';

export function normalizeQuoteEditorExchangeScope(value: string): QuoteEditorExchangeScope | null {
  const normalized = value.trim().toUpperCase().replace(/-/g, '_');
  if (!normalized) {
    return null;
  }
  if (normalized === 'ALL') {
    return 'ALL';
  }
  if (EXCHANGE_CODE_PATTERN.test(normalized)) {
    return normalized;
  }
  return null;
}

export function quoteEditorExchangeLabel(value: string): string {
  const normalized = normalizeQuoteEditorExchangeScope(value);
  if (!normalized) {
    return value.trim().toUpperCase();
  }
  if (normalized === 'ALL') {
    return 'ALL';
  }
  if (normalized.endsWith(INDEX_SUFFIX) && normalized.length > INDEX_SUFFIX.length) {
    return `${normalized.slice(0, -INDEX_SUFFIX.length)}-INDEX`;
  }
  return normalized;
}

export function buildQuoteEditorExchangeOptions(
  exchanges: readonly string[],
  currentExchange?: string | null,
): QuoteEditorExchangeOption[] {
  const options: QuoteEditorExchangeOption[] = [{ value: 'ALL', label: 'ALL' }];
  const seen = new Set<string>(['ALL']);
  const append = (raw: string | null | undefined) => {
    if (!raw) {
      return;
    }
    const normalized = normalizeQuoteEditorExchangeScope(raw);
    if (!normalized || normalized === 'ALL' || seen.has(normalized)) {
      return;
    }
    seen.add(normalized);
    options.push({
      value: normalized,
      label: quoteEditorExchangeLabel(normalized),
    });
  };
  for (const exchange of exchanges) {
    append(exchange);
  }
  append(currentExchange);
  return options;
}

export function resolveQuoteEditorWriteExchange(
  scope: string,
  selectedRowExchange: string | null,
): string | null {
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

/**
 * The question before a delete in "All Symbols / Date Tools". `loadedQuotations` is the length of
 * the list for one date, and null for a range, which is never loaded.
 */
export function buildDateDeleteConfirmation({
  exchange,
  fromDate,
  toDate,
  loadedQuotations = null,
  exchanges = [],
}: {
  exchange: QuoteEditorExchangeScope;
  fromDate: string;
  toDate: string;
  loadedQuotations?: number | null;
  exchanges?: readonly string[];
}): string {
  const dateText = fromDate === toDate ? fromDate : `${fromDate} to ${toDate}`;
  const allExchanges = normalizeQuoteEditorExchangeScope(exchange) === 'ALL';
  const exchangeText = allExchanges ? 'ALL exchanges' : quoteEditorExchangeLabel(exchange);
  const scopeLines: string[] = [];

  if (loadedQuotations !== null) {
    scopeLines.push(`Quotations in the list for this date: ${loadedQuotations}.`);
  } else {
    scopeLines.push('This covers all symbols on every date in the range.');
  }

  if (allExchanges) {
    const concreteLabels = buildQuoteEditorExchangeOptions(exchanges)
      .filter((option) => option.value !== 'ALL')
      .map((option) => option.label);
    scopeLines.push(
      '',
      ...(concreteLabels.length > 0
        ? ['The following exchange stores will be checked:', `${concreteLabels.join(', ')}.`]
        : ['All exchange stores in the active database will be checked.']),
    );
  }

  return [
    `Delete Quote Editor data for ${dateText} from ${exchangeText}?`,
    '',
    ...scopeLines,
    '',
    'This modifies canonical quotation history and cannot be undone from Quote Editor.',
  ].join('\n');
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
  knownExchanges?: readonly string[],
): QuoteEditorExchangeCounts {
  const counts: QuoteEditorExchangeCounts = {};

  for (const raw of knownExchanges ?? []) {
    const exchange = normalizeQuoteEditorExchangeScope(raw);
    if (exchange && exchange !== 'ALL' && !(exchange in counts)) {
      counts[exchange] = 0;
    }
  }

  for (const row of rows) {
    const exchange = normalizeQuoteEditorExchangeScope(row.exchange);
    if (exchange && exchange !== 'ALL') {
      counts[exchange] = (counts[exchange] ?? 0) + 1;
    }
  }

  return counts;
}

export function formatQuoteEditorAllLoadSummary(
  date: string,
  total: number,
  counts: QuoteEditorExchangeCounts,
): string {
  const entries = Object.entries(counts)
    .map(([raw, count]) => {
      const normalized = normalizeQuoteEditorExchangeScope(raw);
      return normalized && normalized !== 'ALL' ? ([normalized, count] as const) : null;
    })
    .filter((entry): entry is readonly [string, number] => entry !== null)
    .sort(([left], [right]) => left.localeCompare(right));

  if (entries.length === 0) {
    return `Loaded ${total} quotes for ${date}.`;
  }

  const breakdown = entries
    .map(([exchange, count]) => `${quoteEditorExchangeLabel(exchange)}=${count}`)
    .join('; ');
  return `Loaded ${total} quotes for ${date}. ${breakdown}.`;
}
