import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ScannerWarningsSection } from '@/components/ScannerWarningsSection';
import { groupScanWarnings } from '@/features/scanner/scanWarnings';

const render = (warnings: string[]) =>
  renderToStaticMarkup(<ScannerWarningsSection warnings={groupScanWarnings(warnings)} onCopyAll={() => undefined} />);

describe('Scanner Warnings section', () => {
  it('shows what needs attention first and keeps the rest closed', () => {
    const html = render(['NSE:ADD has fewer than 2 completed bars.', 'Alert "A" was not checked.']);
    expect(html).toContain('Needs attention (1)');
    expect(html.indexOf('was not checked.')).toBeLessThan(html.indexOf('For information'));
    expect(html).toMatch(/<details(?![^>]*\bopen\b)[^>]*><summary[^>]*>1 symbol has too few bars for this scan<\/summary>/);
    expect(html).toContain('NSE:ADD has fewer than 2 completed bars.');
    expect(html).toContain('data-testid="scanner-copy-warnings"');
  });

  it('says when nothing needs attention, and when there are no warnings', () => {
    expect(render(['NSE:ADD has fewer than 2 completed bars.'])).toContain('Nothing needs attention.');
    const empty = render([]);
    expect(empty).toContain('The last scan has no data warnings.');
    expect(empty).not.toContain('scanner-copy-warnings');
  });
});
