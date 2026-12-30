import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SheetTabs } from '@/components/SheetTabs';

// The owner's word of 30 December 2026: a chart opens on the sheet "1". The strip under a chart
// always shows a sheet, and the last sheet has no x.

const store = vi.hoisted(() => ({
  chartTabs: [{
    id: 'tab-1',
    activeSheetId: null as string | null,
    sheets: [] as Array<{ id: string; name: string }>,
  }],
  activateChartTab: vi.fn(),
  loadSheet: vi.fn(),
  deleteSheet: vi.fn(),
  renameSheet: vi.fn(),
  saveCurrentAsSheet: vi.fn(),
}));

vi.mock('@/store/chartStore', () => ({
  useChartStore: (selector: (value: typeof store) => unknown) => selector(store),
}));

const markup = () => renderToStaticMarkup(createElement(SheetTabs, { tabId: 'tab-1' }));
const count = (html: string, pattern: RegExp) => (html.match(pattern) ?? []).length;

function show(sheets: Array<{ id: string; name: string }>, activeSheetId: string | null): string {
  store.chartTabs[0].sheets = sheets;
  store.chartTabs[0].activeSheetId = activeSheetId;
  return markup();
}

afterEach(() => {
  store.chartTabs[0].sheets = [];
  store.chartTabs[0].activeSheetId = null;
});

describe('the sheet strip always shows a sheet', () => {
  it('shows the sheet "1", selected and without an x, for a chart without stored sheets', () => {
    const html = show([], null);

    expect(count(html, /class="sheet-tab-activation"/g)).toBe(1);
    expect(html).toMatch(/tabindex="0" aria-label="Load sheet 1" aria-pressed="true"/);
    expect(html).toContain('>1</span>');
    expect(count(html, /title="Delete sheet"/g)).toBe(0);
    expect(html).toContain('Double-click to rename');
    expect(html).toContain('title="Create new plain candle sheet"');
  });

  it('gives the only stored sheet no x: the last sheet cannot be deleted', () => {
    const html = show([{ id: 'sheet-1', name: 'Swing' }], 'sheet-1');

    expect(count(html, /class="sheet-tab-activation"/g)).toBe(1);
    expect(html).toMatch(/aria-label="Load sheet Swing" aria-pressed="true"/);
    expect(count(html, /title="Delete sheet"/g)).toBe(0);
  });

  it('gives the sheet shown an x while another sheet is left', () => {
    const html = show([{ id: 'sheet-1', name: '1' }, { id: 'sheet-2', name: '2' }], 'sheet-2');

    expect(count(html, /class="sheet-tab-activation"/g)).toBe(2);
    expect(html).toMatch(/aria-label="Load sheet 1" aria-pressed="false"/);
    expect(html).toMatch(/aria-label="Load sheet 2" aria-pressed="true"/);
    expect(count(html, /title="Delete sheet"/g)).toBe(1);
  });

  it('shows the sheets of an older save that has none active as they are, without an x', () => {
    const html = show([{ id: 'sheet-1', name: '1' }, { id: 'sheet-3', name: '3' }], null);

    expect(count(html, /class="sheet-tab-activation"/g)).toBe(2);
    expect(count(html, /aria-pressed="true"/g)).toBe(0);
    expect(count(html, /title="Delete sheet"/g)).toBe(0);
  });
});
