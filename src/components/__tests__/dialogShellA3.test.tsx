import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DialogFooter, DialogShell } from '@/components/common/DialogShell';

// Smooth UI Phase 2 — A3: one shared dialog shell (header / scroll body / sticky footer).

const source = (path: string) => readFileSync(resolve(process.cwd(), path), 'utf8');

describe('A3 DialogShell', () => {
  it('renders body and footer regions and no header or close button by default', () => {
    const html = renderToStaticMarkup(
      createElement(DialogShell, { footer: createElement('span', null, 'foot') }, createElement('p', null, 'body')),
    );
    expect(html).toContain('data-dialog-shell="root"');
    expect(html).toContain('data-dialog-shell="body"');
    expect(html).toContain('data-dialog-shell="footer"');
    expect(html).not.toContain('data-dialog-shell="header"');
    expect(html).not.toContain('<button');
    expect(html).toContain('overflow:auto');
  });

  it('draws a header with title, subtitle and a labelled close button only when onClose is given', () => {
    const html = renderToStaticMarkup(
      createElement(DialogShell, { title: 'Title', subtitle: 'Sub', onClose: () => undefined, closeLabel: 'Close X' }, 'b'),
    );
    expect(html).toContain('data-dialog-shell="header"');
    expect(html).toContain('Title');
    expect(html).toContain('Sub');
    expect(html).toContain('aria-label="Close X"');
    const noClose = renderToStaticMarkup(createElement(DialogShell, { title: 'Title' }, 'b'));
    expect(noClose).not.toContain('<button');
    expect(noClose).not.toContain('data-dialog-shell="footer"');
  });

  it('lets a dialog keep its own scrolling with scroll={false}', () => {
    const html = renderToStaticMarkup(createElement(DialogShell, { scroll: false }, 'b'));
    expect(html).toContain('overflow:hidden');
  });

  it('orders footer slots destructive, status, secondary, primary', () => {
    const html = renderToStaticMarkup(
      createElement(DialogFooter, {
        primary: createElement('button', null, 'PRIMARY'),
        secondary: createElement('button', null, 'SECONDARY'),
        status: createElement('span', null, 'STATUS'),
        destructive: createElement('button', null, 'DESTRUCTIVE'),
      }),
    );
    expect(html).toContain('data-dialog-footer="row"');
    const order = ['DESTRUCTIVE', 'STATUS', 'SECONDARY', 'PRIMARY'].map((label) => html.indexOf(label));
    expect(order.every((index) => index >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });

  it('defines the dialog spacing tokens from theme variables', () => {
    const css = source('src/styles/global.css');
    expect(css).toContain('--dialog-pad: 16px;');
    expect(css).toContain('--dialog-gap: 12px;');
    expect(css).toContain('--dialog-radius: var(--panel-radius);');
    const shell = source('src/components/common/DialogShell.tsx');
    expect(shell).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
  });

  it('is used by every dialog migrated in Phase A3, inside the existing window chrome', () => {
    const migrated = [
      'src/components/SettingsDialog.tsx',
      'src/plugins/india-bhavcopy/components/BhavcopyDownloadWindow.tsx',
      'src/plugins/india-ca/corporateActions/workspace/CorporateActionManagedWindow.tsx',
      'src/components/QuoteEditorDialog.tsx',
      'src/components/MergeSymbolsDialog.tsx',
      'src/components/ImportDataDialog.tsx',
      'src/components/ImportCsvDialog.tsx',
      'src/components/ImportIntradayCsvDialog.tsx',
      'src/plugins/india-bhavcopy/components/OfficialWatchlistImportDialog.tsx',
      'src/components/IndicatorSettingsDialog.tsx',
    ];
    for (const path of migrated) {
      const code = source(path);
      expect(code, path).toMatch(/import \{[^}]*\bDialogShell\b[^}]*\} from '(@\/components|\.)\/common\/DialogShell'/);
      expect(code, path).toContain('<DialogShell');
    }
  });

  it('leaves the Corporate Actions Fetch, Load & Validate and Approve flow in place', () => {
    const code = source('src/plugins/india-ca/corporateActions/workspace/CorporateActionManagedWindow.tsx');
    expect(code).toContain('<DialogShell scroll={false} className="corporate-action-dialog-shell">');
    expect(code).not.toContain('<DialogShell onClose');
  });
});
