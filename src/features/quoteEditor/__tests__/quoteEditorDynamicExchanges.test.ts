import { describe, expect, it } from 'vitest';

import {
  buildQuoteEditorExchangeOptions,
  formatQuoteEditorAllLoadSummary,
  normalizeQuoteEditorExchangeScope,
  resolveQuoteEditorWriteExchange,
  summarizeQuoteEditorRowsByExchange,
} from '../quoteEditorExchangeScope';

describe('Quote Editor dynamic exchange scopes', () => {
  it('accepts discovered exchanges without disturbing the bounded defaults', () => {
    expect(normalizeQuoteEditorExchangeScope('NASDAQ')).toBe('NASDAQ');
    expect(normalizeQuoteEditorExchangeScope('crypto-spot')).toBe('CRYPTO_SPOT');
    expect(normalizeQuoteEditorExchangeScope('ALL')).toBe('ALL');

    const options = buildQuoteEditorExchangeOptions([
      'NASDAQ',
      'CRYPTO',
      'NSE_INDEX',
      'bad exchange',
    ]);
    const values = options.map((option) => option.value);
    expect(values.slice(0, 6)).toEqual([
      'ALL',
      'NSE',
      'NSE_INDEX',
      'BSE',
      'BSE_INDEX',
      'MCX',
    ]);
    expect(values).toContain('NASDAQ');
    expect(values).toContain('CRYPTO');
    expect(values.filter((value) => value === 'NSE_INDEX')).toHaveLength(1);
    expect(values).not.toContain('bad exchange');
  });

  it('resolves writes and counts for a discovered exchange', () => {
    expect(resolveQuoteEditorWriteExchange('NASDAQ', null)).toBe('NASDAQ');
    expect(resolveQuoteEditorWriteExchange('ALL', 'CRYPTO')).toBe('CRYPTO');

    const exchanges = ['NSE', 'NASDAQ', 'CRYPTO'];
    const counts = summarizeQuoteEditorRowsByExchange(
      [
        { exchange: 'NSE' },
        { exchange: 'NASDAQ' },
        { exchange: 'CRYPTO' },
        { exchange: 'UNKNOWN' },
      ],
      exchanges,
    );
    expect(counts).toEqual({ NSE: 1, NASDAQ: 1, CRYPTO: 1 });
    expect(formatQuoteEditorAllLoadSummary('2026-12-08', 3, counts, exchanges)).toBe(
      'Loaded 3 quotes for 2026-12-08. NSE=1; NASDAQ=1; CRYPTO=1.',
    );
  });
});
