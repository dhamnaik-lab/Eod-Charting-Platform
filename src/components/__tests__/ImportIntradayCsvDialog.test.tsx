import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { ImportIntradayCsvDialog, IMPORT_INTRADAY_CSV_WINDOW_ID } from '../ImportIntradayCsvDialog';

// IEOD-01 import dialog: what the dialog shows before a file is chosen, and
// how it is reached.

vi.mock('@/platform', () => ({ getDesktopApi: () => null }));
vi.mock('@/store/uiStore', () => ({ useUiStore: (select: (state: unknown) => unknown) => select({
  intradayImportDialog: { open: true, openRequestCount: 1 },
  closeIntradayImportDialog: vi.fn(),
}) }));
vi.mock('@/store/windowStore', () => ({ useWindowStore: (select: (state: unknown) => unknown) => select({
  registerWindow: vi.fn(), openWindow: vi.fn(), focusWindow: vi.fn(), closeWindow: vi.fn(),
}) }));
// Smooth UI Phase 2 B1: the dialog now reports run summaries as notification toasts.
vi.mock('@/store/chartStore', () => ({ useChartStore: { getState: () => ({ addToast: vi.fn() }) } }));
vi.mock('@/components/FloatingWindow', () => ({ FloatingWindow: ({ children }: { children: ReactNode }) => children }));

const source = (path: string) => readFileSync(resolve(process.cwd(), path), 'utf8').replace(/\r\n/g, '\n');

describe('the intraday import dialog', () => {
  const html = renderToStaticMarkup(createElement(ImportIntradayCsvDialog));

  it('offers ticks and 1-minute bars, and can work the kind out from the header', () => {
    expect(html).toContain('<option value="auto" selected="">Work it out from the header row</option>');
    expect(html).toContain('<option value="ticks">Ticks</option>');
    expect(html).toContain('<option value="bars">1-minute bars</option>');
  });

  it('guesses no time zone and no exchange', () => {
    expect(html).toContain('<option value="" disabled="" selected="">Choose the time zone...</option>');
    expect(html).toContain('<option value="utc">UTC</option>');
    expect(html).toMatch(/<option value="pcLocal">This PC&#x27;s time \(UTC(?:[+-]\d\d:\d\d)?\)<\/option>/);
    expect(html).toContain('<option value="offset">Another offset from UTC...</option>');
    expect(html).toMatch(/<input type="text"[^>]*placeholder="The name the symbols are stored under"[^>]*value=""/);
    // No market is built in: the dialog names no exchange of its own.
    expect(html).not.toMatch(/\b(NSE|BSE|NASDAQ|NYSE|CME)\b/);
  });

  it('cannot import before a file has been previewed', () => {
    expect(html).toContain('No file chosen.');
    expect(html).toMatch(/<button type="button"[^>]*disabled=""[^>]*>Import<\/button>/);
    expect(html).toContain('The first rows are shown as they will be stored before anything is written.');
  });

  it('asks about a stored minute only for bars', () => {
    expect(html).toContain('Size decimals to keep');
    expect(html).not.toContain('A different bar for a stored minute');
  });

  it('says where imported intraday data is shown', () => {
    expect(html).toContain('open the symbol and choose an intraday time frame on its chart.');
    expect(html).not.toContain('not built yet');
  });

  it('is reached through File > Import Data alone since phase N4, and keeps its commands', () => {
    expect(IMPORT_INTRADAY_CSV_WINDOW_ID).toBe('import-intraday-csv');
    expect(source('src/features/app/menuCommandRouter.ts'))
      .toContain("command === 'menu:importIntradayCsv') ui.openIntradayImportDialog();");
    expect(source('src/components/CommandPalette.tsx')).not.toContain('openIntradayImportDialog()');
    const shell = source('src-tauri-shell/src/main.rs');
    expect(shell).not.toContain('.text(MENU_IMPORT_INTRADAY_CSV');
    expect(shell).toContain('MENU_IMPORT_INTRADAY_CSV => emit_menu_command(app, "menu:importIntradayCsv", None)');
    for (const command of ['preview_intraday_csv', 'import_intraday_csv', 'cancel_intraday_csv_import']) {
      expect(shell).toMatch(new RegExp(`\\n\\s+${command},\\n`));
    }
  });

  it('reaches the desktop only through the platform layer', () => {
    const dialog = source('src/components/ImportIntradayCsvDialog.tsx');
    expect(dialog).not.toContain('@tauri-apps');
    expect(dialog).toContain("from '@/platform'");
  });
});
