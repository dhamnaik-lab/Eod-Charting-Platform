import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { isEscapeForAnotherWindow } from '@/components/AutoDrawPanel';
import { customFormulaWindowId } from '@/components/CustomFormulaWindow';
import { indicatorSettingsWindowId } from '@/components/IndicatorSettingsWindow';
import {
  REGISTERED_WINDOW_CASCADE_STEP,
  cascadeRegisteredWindowBounds,
  openRegisteredWindow,
} from '@/components/common/registeredWindow';
import { useWindowStore } from '@/store/windowStore';

// Fixes for items 8 and 10 of the 17 December 2026 review of the EOD Chart changes
// #252-#267. Item 7 is tested in features/autoDraw/__tests__/autoDrawStaleLinesReview7.test.ts
// and item 9 in engine/__tests__/lockedDrawingPanReview9.test.ts.

const source = (path: string) => readFileSync(resolve(process.cwd(), path), 'utf8').replace(/\r\n/g, '\n');

/** A minimal stand-in for a DOM element: a role and a parent are all the Escape rule reads. */
class FakeElement {
  constructor(public role: string | null = null, public parent: FakeElement | null = null) {}
  closest(): FakeElement | null {
    for (let node: FakeElement | null = this; node; node = node.parent) {
      if (node.role === 'dialog' || node.role === 'alertdialog') return node;
    }
    return null;
  }
  contains(other: FakeElement | null): boolean {
    for (let node = other; node; node = node.parent) {
      if (node === this) return true;
    }
    return false;
  }
}

const asTarget = (element: FakeElement | null) => element as unknown as EventTarget | null;
const asElement = (element: FakeElement | null) => element as unknown as Element | null;

beforeEach(() => {
  vi.stubGlobal('window', { innerWidth: 1920, innerHeight: 1080 });
  vi.stubGlobal('Element', FakeElement);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('Review item 8: Escape and the Auto Draw preview', () => {
  it('closes the preview from the chart Escape handler, which takes the key before the panel sees it', () => {
    const chart = source('src/components/ChartCanvas.tsx');
    const start = chart.indexOf('const handleChartKeyDown = useCallback(');
    const end = chart.indexOf('    ],\n  );', start);
    const handler = chart.slice(start, end);
    expect(start).toBeGreaterThan(0);
    const escape = handler.slice(handler.indexOf("if (event.key === 'Escape') {"));
    const branch = escape.slice(0, escape.indexOf('return;'));
    expect(branch).toContain('event.preventDefault();');
    // With the plain cursor or crosshair, Escape closes the preview. With a drawing tool
    // picked, the first Escape only puts the tool down, as it did before.
    expect(branch).toContain("if (autoDrawPreviewForTab && (activeDrawingTool === 'cursor' || activeDrawingTool === 'crosshair')) {");
    expect(branch).toContain('clearAutoDrawPreview();');
    expect(branch.indexOf('clearAutoDrawPreview();')).toBeLessThan(branch.indexOf("setDrawingTool('cursor');"));
    expect(branch).toContain('clearTransientDrawingUi();');
    // Both values are in the handler's dependency list, so it never acts on a stale preview.
    const dependencies = handler.slice(handler.lastIndexOf('['));
    expect(dependencies).toContain('autoDrawPreviewForTab,');
    expect(dependencies).toContain('clearAutoDrawPreview,');
  });

  it('leaves Escape to a settings window when the key was pressed inside that window', () => {
    const panel = new FakeElement('region');
    const chart = new FakeElement();
    const settingsWindow = new FakeElement('dialog');
    const fieldInWindow = new FakeElement(null, new FakeElement(null, settingsWindow));
    const confirmPrompt = new FakeElement('alertdialog');

    // Pressed in a settings window: the window closes, the preview stays.
    expect(isEscapeForAnotherWindow(asTarget(fieldInWindow), asElement(panel))).toBe(true);
    expect(isEscapeForAnotherWindow(asTarget(settingsWindow), asElement(panel))).toBe(true);
    expect(isEscapeForAnotherWindow(asTarget(new FakeElement(null, confirmPrompt)), asElement(panel))).toBe(true);
    // Pressed on the chart, the page or the panel itself: the preview closes.
    expect(isEscapeForAnotherWindow(asTarget(chart), asElement(panel))).toBe(false);
    expect(isEscapeForAnotherWindow(asTarget(new FakeElement(null, panel)), asElement(panel))).toBe(false);
    expect(isEscapeForAnotherWindow(null, asElement(panel))).toBe(false);
    expect(isEscapeForAnotherWindow({} as EventTarget, asElement(panel))).toBe(false);
    // A panel that itself sits inside the window is not "another window".
    const panelInWindow = new FakeElement('region', settingsWindow);
    expect(isEscapeForAnotherWindow(asTarget(fieldInWindow), asElement(panelInWindow))).toBe(false);
  });

  it('checks for another window before the panel takes the key', () => {
    const panel = source('src/components/AutoDrawPanel.tsx');
    const listener = panel.slice(panel.indexOf('const handleKey = (event: KeyboardEvent) => {'), panel.indexOf("document.addEventListener('keydown', handleKey)"));
    expect(listener).toContain("if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing || topModal()) return;");
    expect(listener).toContain('if (isEscapeForAnotherWindow(event.target, panelRef.current)) return;');
    expect(listener.indexOf('isEscapeForAnotherWindow(event.target, panelRef.current)')).toBeLessThan(listener.indexOf('event.preventDefault();'));
    expect(panel).toContain('ref={panelRef}');
  });
});

describe('Review item 10: settings windows on duplicated tabs', () => {
  const WINDOW = { title: 'RSI Settings', width: 520, height: 600, minWidth: 360, minHeight: 320 };
  const VIEWPORT = { width: 1920, height: 1080 };
  const TAB_A = indicatorSettingsWindowId('rsi-1', 'tab-a');
  const TAB_B = indicatorSettingsWindowId('rsi-1', 'tab-b');
  const OTHER = 'review-10-other';

  afterEach(() => {
    for (const id of [TAB_A, TAB_B, OTHER]) useWindowStore.getState().unregisterWindow(id);
  });

  it('gives the same indicator on two tabs two window ids, and keeps the ids used without a tab', () => {
    expect(TAB_A).toBe('indicator-settings:tab-a:rsi-1');
    expect(TAB_B).not.toBe(TAB_A);
    expect(indicatorSettingsWindowId('rsi-1')).toBe('indicator-settings:rsi-1');
    expect(indicatorSettingsWindowId('rsi-1', null)).toBe('indicator-settings:rsi-1');

    expect(customFormulaWindowId('formula-1', 'tab-a')).toBe('custom-formula:tab-a:formula-1');
    expect(customFormulaWindowId('formula-1', 'tab-b')).not.toBe(customFormulaWindowId('formula-1', 'tab-a'));
    expect(customFormulaWindowId('formula-1')).toBe('custom-formula:formula-1');
    // A new formula has no indicator yet, so it keeps the one shared "new" window.
    expect(customFormulaWindowId()).toBe('custom-formula:new');
    expect(customFormulaWindowId(undefined, 'tab-a')).toBe('custom-formula:new');
  });

  it('opens the two windows side by side in the stack and closes each one alone', () => {
    const saved = { x: 300, y: 200, width: 520, height: 600 };
    const closeA = openRegisteredWindow({ id: TAB_A, ...WINDOW, initialBounds: saved }, useWindowStore, VIEWPORT);
    const closeB = openRegisteredWindow({ id: TAB_B, ...WINDOW, initialBounds: saved }, useWindowStore, VIEWPORT);

    const { windows } = useWindowStore.getState();
    expect(windows[TAB_A]).toMatchObject({ isOpen: true, bounds: saved });
    // The second window starts one step down and right, so the first stays visible behind it.
    expect(windows[TAB_B]).toMatchObject({
      isOpen: true,
      bounds: { ...saved, x: saved.x + REGISTERED_WINDOW_CASCADE_STEP, y: saved.y + REGISTERED_WINDOW_CASCADE_STEP },
    });

    closeA();
    expect(useWindowStore.getState().windows[TAB_A]!.isOpen).toBe(false);
    expect(useWindowStore.getState().windows[TAB_B]!.isOpen).toBe(true);
    closeB();
    expect(useWindowStore.getState().windows[TAB_B]!.isOpen).toBe(false);
  });

  it('only steps away from windows that are open and showing', () => {
    const saved = { x: 300, y: 200, width: 520, height: 600 };
    const closeOther = openRegisteredWindow({ id: OTHER, ...WINDOW, initialBounds: saved }, useWindowStore, VIEWPORT);
    useWindowStore.getState().minimizeWindow(OTHER);
    const closeA = openRegisteredWindow({ id: TAB_A, ...WINDOW, initialBounds: saved }, useWindowStore, VIEWPORT);
    expect(useWindowStore.getState().windows[TAB_A]!.bounds).toEqual(saved);
    closeA();
    closeOther();
    // A closed window does not push the next one aside either.
    const closeB = openRegisteredWindow({ id: TAB_B, ...WINDOW, initialBounds: saved }, useWindowStore, VIEWPORT);
    expect(useWindowStore.getState().windows[TAB_B]!.bounds).toEqual(saved);
    closeB();
  });

  it('steps a new window until its corner is free, and stops at the screen edge', () => {
    const bounds = { x: 100, y: 100, width: 400, height: 300 };
    const step = REGISTERED_WINDOW_CASCADE_STEP;
    expect(cascadeRegisteredWindowBounds(bounds, [], VIEWPORT)).toBe(bounds);
    expect(cascadeRegisteredWindowBounds(bounds, [{ x: 500, y: 100 }], VIEWPORT)).toBe(bounds);
    expect(cascadeRegisteredWindowBounds(bounds, [{ x: 100, y: 100 }], VIEWPORT)).toEqual({ ...bounds, x: 100 + step, y: 100 + step });
    expect(cascadeRegisteredWindowBounds(bounds, [{ x: 100, y: 100 }, { x: 100 + step, y: 100 + step }], VIEWPORT))
      .toEqual({ ...bounds, x: 100 + 2 * step, y: 100 + 2 * step });
    // No room to step: the window keeps its place instead of leaving the screen.
    expect(cascadeRegisteredWindowBounds(bounds, [{ x: 100, y: 100 }], { width: 510, height: 410 })).toBe(bounds);
  });

  it('passes the chart tab from the chart to both settings windows and to the raise', () => {
    const chart = source('src/components/ChartCanvas.tsx');
    expect(chart).toContain('paneSettingsWindowScope={paneSettingsTarget?.tabKey ?? null}');
    expect(chart).toContain('? customFormulaWindowId(indicatorId, paneSettingsTarget.tabKey)');
    expect(chart).toContain(': indicatorSettingsWindowId(indicatorId, paneSettingsTarget.tabKey),');
    const overlay = source('src/components/ChartPaneControlsOverlay.tsx');
    expect(overlay.split('windowScope={paneSettingsWindowScope}').length - 1).toBe(2);
    expect(source('src/components/IndicatorSettingsWindow.tsx')).toContain('const windowId = indicatorSettingsWindowId(props.indicator.id, windowScope);');
    expect(source('src/components/CustomFormulaWindow.tsx')).toContain('const windowId = customFormulaWindowId(props.indicator?.id, windowScope);');
  });
});
