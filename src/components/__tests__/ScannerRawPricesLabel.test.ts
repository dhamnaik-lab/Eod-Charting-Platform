import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  CANONICAL_ADJUSTED_SCANNER_PRICE_BASIS,
  RAW_SCANNER_PRICE_BASIS,
} from '@/features/scanner/scannerChartPriceBasis';

// Phase 3: Scanner defaults to canonical Option A Adjusted prices and tracks the
// active result price basis dynamically. Custom Formula scans read the same adjusted prices.
describe('scanner results price-basis label and selector', () => {
  const source = readFileSync('src/components/ScannerWindow.tsx', 'utf8');

  it('defines canonical adjusted and raw scanner chart price bases', () => {
    expect(RAW_SCANNER_PRICE_BASIS).toEqual({
      adjusted: false,
      includeDividendAdjustments: false,
      includeRightsAdjustments: false,
    });
    expect(CANONICAL_ADJUSTED_SCANNER_PRICE_BASIS).toEqual({
      adjusted: true,
      includeDividendAdjustments: false,
      includeRightsAdjustments: true,
    });
  });

  it('defaults ScannerWindow Price Basis selector to Adjusted and runs Formula scans on adjusted prices', () => {
    expect(source).toContain("const [priceBasis, setPriceBasis] = useState<NativePriceBasis>('adjusted');");
    expect(source).toContain("const [resultPriceBasis, setResultPriceBasis] = useState<NativePriceBasis>('adjusted');");
    expect(source).toContain('data-testid="scanner-price-basis-select"');
    expect(source).toContain('Adjusted (Split+Bonus+Demerger+Rights)');
    expect(source).toContain('Raw (Unadjusted)');
    expect(source).toContain("setResultPriceBasis('adjusted');");
    expect(source).not.toContain("setResultPriceBasis('raw');");

    const runner = readFileSync('src/features/scanner/scannerRunner.ts', 'utf8');
    const formulaSection = runner.slice(runner.indexOf('runCustomFormulaScannerBatch'));
    expect(formulaSection).toContain('...CANONICAL_ADJUSTED_SCANNER_PRICE_BASIS');
    expect(formulaSection).not.toMatch(/adjusted:\s*false/);
  });

  it('shows a dynamic "Adjusted prices" vs "Raw prices" label next to the match count', () => {
    const summary = source.indexOf('matches\n') >= 0 ? source.indexOf('matches\n') : source.indexOf('matches\r\n');
    const label = source.indexOf('data-testid="scanner-price-basis-label"');
    expect(summary).toBeGreaterThan(-1);
    expect(label).toBeGreaterThan(summary);
    expect(label - summary).toBeLessThan(600);
    expect(source).toContain("{resultPriceBasis === 'adjusted' ? 'Adjusted prices' : 'Raw prices'}");
    expect(source).toContain('Split + Bonus + Demerger + Rights');
    expect(source).toContain('unadjusted prices');
  });
});
