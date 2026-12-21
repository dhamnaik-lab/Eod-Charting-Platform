import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  activateSheetTabOnKeyDown,
  computeSheetPopoverPosition,
  sheetTabRovingTabIndex,
  SheetTabs,
} from '@/components/SheetTabs';

const store = vi.hoisted(() => ({
  chartTabs: [{
    id: 'tab-b15',
    activeSheetId: 'sheet-1' as string | null,
    sheets: [
      { id: 'sheet-1', name: 'Sheet 1' },
      { id: 'sheet-2', name: 'Analysis Sheet' },
    ],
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

function markup(): string {
  return renderToStaticMarkup(createElement(SheetTabs, { tabId: 'tab-b15' }));
}

function keyboard(key: string, nested = false) {
  const currentTarget = {} as EventTarget;
  const event = {
    key,
    currentTarget,
    target: nested ? ({} as EventTarget) : currentTarget,
    preventDefault: vi.fn(),
  };
  const activate = vi.fn();
  activateSheetTabOnKeyDown(event, activate);
  return { event, activate };
}

afterEach(() => {
  store.chartTabs[0].activeSheetId = 'sheet-1';
  vi.clearAllMocks();
});

describe('B15: sheet-tab keyboard accessibility', () => {
  it('renders each sheet as a focusable named button with correct selected state', () => {
    const html = markup();
    expect(html).toContain('class="sheet-tab-activation"');
    expect(html).toContain('role="button"');
    // Smooth UI Phase 2 A1 (intentional lock update): roving tabindex keeps only the active sheet in
    // the Tab order; ←/→/Home/End move between sheets. Previously every sheet was tabindex="0".
    expect((html.match(/tabindex="0"/g) ?? [])).toHaveLength(1);
    expect((html.match(/tabindex="-1"/g) ?? [])).toHaveLength(1);
    expect(html).toMatch(/tabindex="0" aria-label="Load sheet Sheet 1"/);
    expect(html).toMatch(/aria-label="Load sheet Sheet 1" aria-pressed="true"/);
    expect(html).toMatch(/aria-label="Load sheet Analysis Sheet" aria-pressed="false"/);
    store.chartTabs[0].activeSheetId = 'sheet-2';
    const switched = markup();
    expect(switched).toMatch(/aria-label="Load sheet Sheet 1" aria-pressed="false"/);
    expect(switched).toMatch(/aria-label="Load sheet Analysis Sheet" aria-pressed="true"/);
  });

  it('A1: roving tabindex falls back to the first sheet when no sheet is active', () => {
    const sheets = [{ id: 'a' }, { id: 'b' }];
    expect(sheetTabRovingTabIndex('a', 0, sheets, 'b')).toBe(-1);
    expect(sheetTabRovingTabIndex('b', 1, sheets, 'b')).toBe(0);
    expect(sheetTabRovingTabIndex('a', 0, sheets, null)).toBe(0);
    expect(sheetTabRovingTabIndex('b', 1, sheets, null)).toBe(-1);
    expect(sheetTabRovingTabIndex('a', 0, sheets, 'missing')).toBe(0);
    const source = readFileSync('src/components/SheetTabs.tsx', 'utf8');
    expect(source).toContain("moveRovingFocus(event, '.sheet-tab-activation', 'horizontal')");
    expect(source).toContain('restorePopoverTriggerFocus();');
  });

  it.each(['Enter', ' '])('activates once and prevents scrolling on %s', (key) => {
    const { event, activate } = keyboard(key);
    expect(event.preventDefault).toHaveBeenCalledOnce();
    expect(activate).toHaveBeenCalledOnce();
  });

  it.each(['Escape', 'Tab', 'ArrowLeft', 'x'])('ignores nonactivation key %s', (key) => {
    const { event, activate } = keyboard(key);
    expect(event.preventDefault).not.toHaveBeenCalled();
    expect(activate).not.toHaveBeenCalled();
  });

  it.each(['Enter', ' '])('ignores bubbled %s from nested Delete button', (key) => {
    const { event, activate } = keyboard(key, true);
    expect(event.preventDefault).not.toHaveBeenCalled();
    expect(activate).not.toHaveBeenCalled();
  });

  it('retains separate deletion (active sheet only), creation and double-click rename affordances', () => {
    const html = markup();
    expect((html.match(/title="Delete sheet"/g) ?? [])).toHaveLength(1);
    expect(html).toContain('title="Create new plain candle sheet"');
    expect(html).toContain('Double-click to rename');
    expect(html).toContain('Click or press Enter/Space to load');
    expect(html).toContain('Analysis Sheet');

    store.chartTabs[0].activeSheetId = 'sheet-2';
    expect((markup().match(/title="Delete sheet"/g) ?? [])).toHaveLength(1);

    store.chartTabs[0].activeSheetId = null;
    expect(markup()).not.toContain('title="Delete sheet"');
  });

  it('exposes a keyboard-visible focus ring without changing pointer layout', () => {
    const css = readFileSync('src/styles/global.css', 'utf8');
    expect(css).toMatch(/\.sheet-tab-activation:focus-visible\s*\{/);
    expect(css).toMatch(/\.sheet-tab-activation:focus-visible\s*\{[^}]*outline:\s*2px solid var\(--focus-ring, var\(--accent\)\)/s);
    expect(markup()).toContain('class="sheet-tab-activation"');
  });
});

describe('non-blocking bottom-left sheet popover', () => {
  it('anchors directly above the left side of the sheet bar and clamps inside viewport edges', () => {
    expect(computeSheetPopoverPosition({ left: 48, top: 730, bottom: 760 }, 1280, 800)).toEqual({
      left: 48,
      bottom: 76,
    });
    // Right edge clamp (1280 - 292 - 8 = 980)
    expect(computeSheetPopoverPosition({ left: 1150, top: 730, bottom: 760 }, 1280, 800)).toEqual({
      left: 980,
      bottom: 76,
    });
    // Top edge clamp (800 - 148 - 8 = 644)
    expect(computeSheetPopoverPosition({ left: 40, top: 20, bottom: 50 }, 1280, 800)).toEqual({
      left: 40,
      bottom: 644,
    });
    // Negative left / null rect fallback
    expect(computeSheetPopoverPosition({ left: -25, top: 798, bottom: 820 }, 1280, 800)).toEqual({
      left: 8,
      bottom: 8,
    });
    expect(computeSheetPopoverPosition(null, 1280, 800)).toEqual({
      left: 8,
      bottom: 38,
    });
    // Small viewport
    expect(computeSheetPopoverPosition({ left: 50, top: 50, bottom: 80 }, 240, 120)).toEqual({
      left: 8,
      bottom: 8,
    });
  });

  it('uses a non-blocking dialog popover without a full-screen overlay backdrop', () => {
    const text = readFileSync('src/components/SheetTabs.tsx', 'utf8');
    expect(text).not.toContain('var(--overlay-bg)');
    expect(text).not.toContain('inset: 0');
    expect(text).toContain('role="dialog"');
    expect(text).toContain('style={sheetPopoverStyle(sheetDialog.position)}');
    expect(text).toContain('aria-label="Close sheet dialog"');
    expect(text).toContain("window.addEventListener('mousedown', onMouseDown);");
    expect(text).toContain("window.addEventListener('keydown', onKeyDown);");
    expect(text).toContain('autoComplete="off"');
    expect(text).toContain('spellCheck={false}');
  });
});
