import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { OverlayIndicator } from '@/engine/types';
import type { ScannerResult } from '@/features/scanner/types';
import { CompareOverlayDialog } from '@/components/CompareOverlayDialog';
import { CustomFormulaDialog, customFormulaDialogTitle } from '@/components/CustomFormulaDialog';
import { LayoutManagerDialog } from '@/components/LayoutManagerDialog';
import { PatternQuickViewPanel } from '@/components/PatternQuickView';
import { customFormulaWindowId } from '@/components/CustomFormulaWindow';
import { COMPARE_OVERLAY_WINDOW_ID } from '@/components/CompareOverlayWindow';
import { LAYOUT_MANAGER_WINDOW_ID } from '@/components/LayoutManagerWindow';
import { PATTERN_QUICK_VIEW_WINDOW_ID } from '@/components/PatternQuickViewWindow';
import { SYMBOL_SERIES_SETTINGS_WINDOW_ID } from '@/components/SymbolSeriesSettingsWindow';

// PW3: Compare, Custom Formula, Chart Layouts, Pattern Quick View and Series Settings open as
// full app windows. The stand-alone dialogs are unchanged.

const source = (path: string) => readFileSync(resolve(process.cwd(), path), 'utf8');
const customIndicator: Extract<OverlayIndicator, { kind: 'CUSTOM' }> = {
  id: 'pw3-custom',
  kind: 'CUSTOM',
  placement: 'overlay',
  name: 'PW3 Formula',
  color: '#3b82f6',
  formula: 'A = SMA(close, 5)',
};
const quickViewResult = {
  symbol: 'SBIN',
  exchange: 'NSE',
  scannerId: 'chart_ascending_triangle',
  scannerName: 'Ascending Triangle',
  categoryId: 'chart_patterns',
  categoryName: 'Chart Patterns',
  date: '2026-12-16',
  matched: true,
  direction: 'bullish',
  score: 81,
  reasons: [],
  values: {},
  generatedAt: '2026-12-16T00:00:00.000Z',
} as unknown as ScannerResult;

describe('PW3: the last blocking popups as full windows', () => {
  it('gives each window its id, with one Custom Formula window per indicator', () => {
    expect(COMPARE_OVERLAY_WINDOW_ID).toBe('compare-overlay');
    expect(LAYOUT_MANAGER_WINDOW_ID).toBe('layout-manager');
    expect(PATTERN_QUICK_VIEW_WINDOW_ID).toBe('pattern-quick-view');
    expect(SYMBOL_SERIES_SETTINGS_WINDOW_ID).toBe('symbol-series-settings');
    expect(customFormulaWindowId()).toBe('custom-formula:new');
    expect(customFormulaWindowId('custom-1')).toBe('custom-formula:custom-1');
    expect(customFormulaWindowId('custom-2')).not.toBe(customFormulaWindowId('custom-1'));
    expect(customFormulaDialogTitle()).toBe('Add Custom Formula');
    expect(customFormulaDialogTitle(customIndicator)).toBe('Custom Formula Settings');
  });

  it('embeds Compare without modal markup and hands the window its close', () => {
    const closeRequestRef: { current: (() => void) | null } = { current: null };
    const onClose = vi.fn();
    const html = renderToStaticMarkup(createElement(CompareOverlayDialog, {
      compareOverlays: [], onAdd: () => undefined, onRemove: () => undefined, onClose, embedded: true, closeRequestRef,
    }));
    expect(html).not.toContain('role="dialog"');
    expect(html).not.toContain('aria-modal');
    expect(html).not.toContain('>Compare</strong>');
    expect(html).toContain('Add up to three local EOD compare overlays');
    for (const action of ['Cancel</button>', 'Add Compare</button>']) expect(html).toContain(action);
    expect(closeRequestRef.current).toBeTypeOf('function');
    closeRequestRef.current!();
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('embeds Custom Formula without modal markup or its own close button', () => {
    const html = renderToStaticMarkup(createElement(CustomFormulaDialog, {
      indicator: customIndicator, onSubmit: () => undefined, onClose: () => undefined, onRemove: () => undefined, embedded: true,
    }));
    expect(html).not.toContain('role="dialog"');
    expect(html).not.toContain('aria-modal');
    expect(html).not.toContain('aria-label="Close"');
    expect(html).not.toContain('custom-formula-dialog-title');
    for (const action of ['Remove</button>', 'Cancel</button>', 'Save</button>']) expect(html).toContain(action);
  });

  it('embeds Chart Layouts and hands the window a close that cancels a delete confirmation first', () => {
    const closeRequestRef: { current: (() => void) | null } = { current: null };
    const onClose = vi.fn();
    const html = renderToStaticMarkup(createElement(LayoutManagerDialog, { onClose, embedded: true, closeRequestRef }));
    expect(html).not.toContain('Chart Layouts</h2>');
    expect(html).toContain('Save Current Layout');
    expect(html).toContain('Saved Layouts');
    // With no confirmation open the guarded close closes at once.
    closeRequestRef.current!();
    expect(onClose).toHaveBeenCalledTimes(1);
    const layout = source('src/components/LayoutManagerDialog.tsx');
    expect(layout).toContain('if (layoutPendingDelete) setLayoutPendingDelete(null);');
    expect(layout).toContain('<div style={overlayStyle} onMouseDown={onClose}>');
  });

  it('embeds the pattern quick view without modal markup or its own close button', () => {
    const props = {
      results: [quickViewResult],
      resultKey: 'NSE:SBIN',
      getResultKey: (result: ScannerResult) => `${result.exchange}:${result.symbol}`,
      pageSize: 12,
      barsMap: new Map(),
      lightTheme: false,
      onNavigate: () => undefined,
      onClose: () => undefined,
      onOpenChart: () => undefined,
    };
    const embedded = renderToStaticMarkup(createElement(PatternQuickViewPanel, { ...props, embedded: true }));
    expect(embedded).not.toContain('role="dialog"');
    expect(embedded).not.toContain('aria-modal');
    expect(embedded).not.toContain('data-testid="pattern-quick-view-close"');
    for (const id of ['pattern-quick-view-prev', 'pattern-quick-view-next', 'pattern-quick-view-open-chart']) {
      expect(embedded).toContain(`data-testid="${id}"`);
    }
    const standalone = renderToStaticMarkup(createElement(PatternQuickViewPanel, props));
    expect(standalone).toContain('aria-modal="true"');
    expect(standalone).toContain('data-testid="pattern-quick-view-close"');
  });

  it('wires the windows into their hosts', () => {
    const toolbar = source('src/components/Toolbar.tsx');
    expect(toolbar).toContain('<CustomFormulaWindow');
    expect(toolbar).toContain('<CompareOverlayWindow');
    expect(toolbar).not.toContain('<CustomFormulaDialog');
    expect(toolbar).not.toContain('<CompareOverlayDialog');
    for (const overlay of ['src/components/ChartPriceLegendOverlay.tsx', 'src/components/ChartPaneControlsOverlay.tsx']) {
      expect(source(overlay)).toContain('<CustomFormulaWindow');
      expect(source(overlay)).not.toContain('<CustomFormulaDialog');
    }
    expect(source('src/RootApp.tsx')).toContain("(await import('@/components/LayoutManagerWindow')).LayoutManagerWindow");
    expect(source('src/components/ScannerWindow.tsx')).toContain('<PatternQuickViewWindow');
    const sidebar = source('src/components/Sidebar.tsx');
    expect(sidebar).toContain('<SymbolSeriesSettingsWindow onClose={() => setSeriesSettingsOpen(false)}>');
    expect(sidebar).not.toContain('aria-label="Symbol series settings">');
    // Series Settings is outside the collapsed-sidebar content, so auto-hide does not close it.
    expect(sidebar.indexOf('<SymbolSeriesSettingsWindow')).toBeGreaterThan(sidebar.indexOf('{watchlistCreateDialogOpen ? ('));
  });

  it('routes the window close through the guarded closes and keeps the quick view out of the Scanner window', () => {
    for (const path of ['src/components/CompareOverlayWindow.tsx', 'src/components/LayoutManagerWindow.tsx']) {
      expect(source(path)).toContain('onClose={() => (closeRequestRef.current ?? props.onClose)()}');
    }
    expect(source('src/components/CompareOverlayDialog.tsx')).toContain('useDialogFocus(dialogRef, handleClose, true, !embedded)');
    expect(source('src/components/CustomFormulaDialog.tsx')).toContain("if (event.key !== 'Tab' || !dialogRef.current || embedded) {");
    const quickView = source('src/components/PatternQuickViewWindow.tsx');
    expect(quickView).toContain('createPortal(');
    expect(quickView).toContain('panelRef.current?.focus()');
    expect(source('src/components/SymbolSeriesSettingsWindow.tsx')).toContain('initialBounds: { x: 44, y: 86 }');
  });
});
