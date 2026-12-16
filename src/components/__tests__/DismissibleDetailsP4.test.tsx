import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { DismissibleDetails, detailsDismissDecision } from '@/components/DismissibleDetails';

const read = (path: string) => readFileSync(resolve(process.cwd(), path), 'utf8');

describe('P4 dismissible <details> dropdowns', () => {
  const escape = { kind: 'keydown', key: 'Escape', defaultPrevented: false, isComposing: false } as const;

  it('closes on an outside press and keeps a press inside (multi-select ticking) open', () => {
    expect(detailsDismissDecision(true, { kind: 'pointerdown', inside: false })).toBe('close');
    expect(detailsDismissDecision(true, { kind: 'pointerdown', inside: true })).toBe('keep');
  });

  it('closes on Escape and returns focus to the summary, unless already handled or composing', () => {
    expect(detailsDismissDecision(true, escape)).toBe('close-and-focus-summary');
    expect(detailsDismissDecision(true, { ...escape, defaultPrevented: true })).toBe('keep');
    expect(detailsDismissDecision(true, { ...escape, isComposing: true })).toBe('keep');
    expect(detailsDismissDecision(true, { ...escape, key: 'Enter' })).toBe('keep');
  });

  it('closes when focus moves to another element outside, not when it leaves the window', () => {
    expect(detailsDismissDecision(true, { kind: 'focusout', nextInside: false })).toBe('close');
    expect(detailsDismissDecision(true, { kind: 'focusout', nextInside: true })).toBe('keep');
    expect(detailsDismissDecision(true, { kind: 'focusout', nextInside: null })).toBe('keep');
  });

  it('does nothing while closed', () => {
    expect(detailsDismissDecision(false, { kind: 'pointerdown', inside: false })).toBe('keep');
    expect(detailsDismissDecision(false, escape)).toBe('keep');
    expect(detailsDismissDecision(false, { kind: 'focusout', nextInside: false })).toBe('keep');
  });

  it('renders a plain <details> and passes props and children through', () => {
    const markup = renderToStaticMarkup(
      <DismissibleDetails className="menu" style={{ position: 'relative' }} data-testid="dd">
        <summary>Label</summary>
        <div>Panel</div>
      </DismissibleDetails>,
    );
    expect(markup).toBe(
      '<details class="menu" style="position:relative" data-testid="dd"><summary>Label</summary><div>Panel</div></details>',
    );
  });

  it('uses the dismissible dropdown for every scanner <details> dropdown', () => {
    const source = read('src/components/ScannerWindow.tsx');
    expect(source).not.toMatch(/<details[\s>]/);
    expect(source.match(/<DismissibleDetails style=\{multiSelectStyle\}>/g)).toHaveLength(5);
    expect(source).toContain('<DismissibleDetails style={resultFiltersDetailsStyle} data-testid="scanner-results-filters">');
  });

  it('uses the dismissible dropdown for the corporate-action "Fetch dates only" popup', () => {
    const source = read('src/plugins/india-ca/corporateActions/workspace/CorporateActionClassicWorkspace.tsx');
    expect(source).toContain('<DismissibleDetails className="ca-classic-menu ca-classic-fetch-options"><summary>Fetch dates only</summary>');
  });
});
