import { describe, expect, it } from 'vitest';

import {
  QUOTE_EDITOR_TABLE_CELL_STYLE,
  buildAllExchangeDeleteConfirmation,
  buildQuoteEditorExchangeOptions,
  formatQuoteEditorAllLoadSummary,
  normalizeQuoteEditorExchangeScope,
  quoteEditorExchangeLabel,
  resolveQuoteEditorWriteExchange,
  summarizeQuoteEditorRowsByExchange,
} from '../quoteEditorExchangeScope';

describe('Quote Editor exchange scope', () => {
  it('builds dynamic exchange options with ALL first, deduplicated aliases, and current concrete exchange', () => {
    expect(buildQuoteEditorExchangeOptions([])).toEqual([
      { value: 'ALL', label: 'ALL' },
    ]);

    expect(
      buildQuoteEditorExchangeOptions(
        ['CRYPTO', 'nasdaq', 'NASDAQ-INDEX', 'nasdaq_index', 'all', 'NSE_INDEX', 'NYSE'],
        'bse-index',
      ),
    ).toEqual([
      { value: 'ALL', label: 'ALL' },
      { value: 'CRYPTO', label: 'CRYPTO' },
      { value: 'NASDAQ', label: 'NASDAQ' },
      { value: 'NASDAQ_INDEX', label: 'NASDAQ-INDEX' },
      { value: 'NSE_INDEX', label: 'NSE-INDEX' },
      { value: 'NYSE', label: 'NYSE' },
      { value: 'BSE_INDEX', label: 'BSE-INDEX' },
    ]);

    expect(buildQuoteEditorExchangeOptions(['CRYPTO'], 'ALL')).toEqual([
      { value: 'ALL', label: 'ALL' },
      { value: 'CRYPTO', label: 'CRYPTO' },
    ]);
  });

  it('normalizes arbitrary exchanges and rejects empty or invalid identifiers', () => {
    expect(normalizeQuoteEditorExchangeScope('all')).toBe('ALL');
    expect(normalizeQuoteEditorExchangeScope('NSE-INDEX')).toBe('NSE_INDEX');
    expect(normalizeQuoteEditorExchangeScope('bse_index')).toBe('BSE_INDEX');
    expect(normalizeQuoteEditorExchangeScope('crypto')).toBe('CRYPTO');
    expect(normalizeQuoteEditorExchangeScope('NASDAQ')).toBe('NASDAQ');
    expect(normalizeQuoteEditorExchangeScope('nyse')).toBe('NYSE');
    expect(normalizeQuoteEditorExchangeScope('')).toBeNull();
    expect(normalizeQuoteEditorExchangeScope('   ')).toBeNull();
    expect(normalizeQuoteEditorExchangeScope('BAD EXCHANGE!')).toBeNull();
    expect(normalizeQuoteEditorExchangeScope('_LEADING')).toBeNull();
    expect(normalizeQuoteEditorExchangeScope('A'.repeat(33))).toBeNull();
  });

  it('formats index labels generically without hardcoded exchange lists', () => {
    expect(quoteEditorExchangeLabel('ALL')).toBe('ALL');
    expect(quoteEditorExchangeLabel('CRYPTO')).toBe('CRYPTO');
    expect(quoteEditorExchangeLabel('nasdaq_index')).toBe('NASDAQ-INDEX');
    expect(quoteEditorExchangeLabel('NSE-INDEX')).toBe('NSE-INDEX');
  });

  it('requires a concrete row exchange before writing while the filter is ALL', () => {
    expect(resolveQuoteEditorWriteExchange('ALL', null)).toBeNull();
    expect(resolveQuoteEditorWriteExchange('ALL', 'ALL')).toBeNull();
    expect(resolveQuoteEditorWriteExchange('ALL', 'BSE_INDEX')).toBe('BSE_INDEX');
    expect(resolveQuoteEditorWriteExchange('ALL', 'crypto')).toBe('CRYPTO');
    expect(resolveQuoteEditorWriteExchange('NASDAQ', null)).toBe('NASDAQ');
    expect(resolveQuoteEditorWriteExchange('NSE', null)).toBe('NSE');
    expect(resolveQuoteEditorWriteExchange('BAD!', 'CRYPTO')).toBeNull();
  });

  it('builds dynamic ALL-exchange delete confirmations without hardcoded India defaults', () => {
    const dynamicMessage = buildAllExchangeDeleteConfirmation('2026-08-20', '2026-08-22', [
      'CRYPTO',
      'NASDAQ_INDEX',
    ]);
    expect(dynamicMessage).toContain('2026-08-20 to 2026-08-22');
    expect(dynamicMessage).toContain('CRYPTO, NASDAQ-INDEX.');
    expect(dynamicMessage).not.toContain('NSE');
    expect(dynamicMessage).not.toContain('BSE');
    expect(dynamicMessage).not.toContain('MCX');

    const genericMessage = buildAllExchangeDeleteConfirmation('2026-08-20', '2026-08-20');
    expect(genericMessage).toContain('ALL exchanges');
    expect(genericMessage).toContain('All exchange stores in the active database will be checked.');
    expect(genericMessage).not.toContain('NSE');
    expect(genericMessage).not.toContain('BSE');
    expect(genericMessage).not.toContain('MCX');
  });

  it('keeps every Quote Editor table cell inside its grid column', () => {
    expect(QUOTE_EDITOR_TABLE_CELL_STYLE).toMatchObject({
      minWidth: 0,
      overflow: 'hidden',
      textOverflow: 'ellipsis',
      whiteSpace: 'nowrap',
    });
  });

  it('summarizes ALL loads dynamically across arbitrary exchanges with deterministic formatting', () => {
    const counts = summarizeQuoteEditorRowsByExchange(
      [
        { exchange: 'BSE' },
        { exchange: 'crypto' },
        { exchange: 'NSE' },
        { exchange: 'BSE_INDEX' },
        { exchange: 'NSE-INDEX' },
        { exchange: 'CRYPTO' },
        { exchange: 'NASDAQ' },
        { exchange: 'INVALID!' },
        { exchange: 'ALL' },
      ],
      ['NYSE', 'CRYPTO'],
    );

    expect(counts).toEqual({
      NYSE: 0,
      CRYPTO: 2,
      BSE: 1,
      NSE: 1,
      BSE_INDEX: 1,
      NSE_INDEX: 1,
      NASDAQ: 1,
    });

    expect(formatQuoteEditorAllLoadSummary('2026-08-20', 7, counts)).toBe(
      'Loaded 7 quotes for 2026-08-20. BSE=1; BSE-INDEX=1; CRYPTO=2; NASDAQ=1; NSE=1; NSE-INDEX=1; NYSE=0.',
    );

    expect(formatQuoteEditorAllLoadSummary('2026-08-20', 0, {})).toBe(
      'Loaded 0 quotes for 2026-08-20.',
    );
  });
});
