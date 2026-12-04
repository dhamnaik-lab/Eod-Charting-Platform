import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { RAW_SCANNER_PRICE_BASIS } from '@/plugins/scanner/scannerChartPriceBasis';

// AUD-D-04: scanners run on raw prices, so the results area says so.
describe('scanner results price-basis label', () => {
  const source = readFileSync('src/components/ScannerWindow.tsx', 'utf8');

  it('keeps the scanner price basis raw', () => {
    expect(RAW_SCANNER_PRICE_BASIS.adjusted).toBe(false);
  });

  it('shows a visible "Raw prices" label next to the match count', () => {
    const summary = source.indexOf('matches\n') >= 0 ? source.indexOf('matches\n') : source.indexOf('matches\r\n');
    const label = source.indexOf('data-testid="scanner-raw-prices-label"');
    expect(summary).toBeGreaterThan(-1);
    expect(label).toBeGreaterThan(summary);
    expect(label - summary).toBeLessThan(400);
    expect(source).toMatch(/>\s*Raw prices\s*<\/span>/);
    expect(source).toContain('unadjusted prices');
  });
});
