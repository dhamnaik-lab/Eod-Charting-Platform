import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { adjustmentKinds } from '@/features/charts/adjustmentKinds';
import { Toolbar } from '../Toolbar';

describe('Toolbar Corporate Action Adjustment control', () => {
  it('keeps Adj while dividend options remain outside the toolbar', () => {
    const html = renderToStaticMarkup(<Toolbar />);

    expect(html).toContain('>Adj</button>');
    expect(html).not.toContain('>TRI</button>');
    expect(html).toContain('Capital adjustment');
    expect(html).not.toContain('Dividend TRI adjustment');
  });

  it('names what is adjusted, with rights and dividends only when they are on', () => {
    expect(renderToStaticMarkup(<Toolbar />)).toContain('splits, bonuses, demergers and rights');
    const kinds = (includeRightsAdjustments: boolean, includeDividendAdjustments: boolean) =>
      adjustmentKinds({ includeRightsAdjustments, includeDividendAdjustments });
    expect(kinds(false, false)).toBe('splits, bonuses and demergers');
    expect(kinds(true, true)).toBe('splits, bonuses, demergers, rights and dividends');
  });

  it('retains the adjusted-mode toggle without a dividend toggle', () => {
    const source = readFileSync(
      resolve(process.cwd(), 'src/components/Toolbar.tsx'),
      'utf8',
    );

    expect(source).toContain('state.adjustedMode');
    expect(source).toContain('state.setAdjustedMode');
    expect(source).toContain('setAdjustedMode(next)');
    expect(source).not.toContain('setIncludeDividendAdjustments');
  });
});
