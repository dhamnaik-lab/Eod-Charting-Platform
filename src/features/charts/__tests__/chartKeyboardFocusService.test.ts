import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { chartTakesKeysBack, closeMenuOnEscape, shouldHandleChartViewportShortcut } from '../chartKeyboardFocusService';

function keyEvent(target: EventTarget | null, currentTarget: EventTarget | null, defaultPrevented = false) {
  return { target, currentTarget, defaultPrevented };
}

describe('focused chart viewport shortcut routing', () => {
  it('accepts an unhandled keyboard event originating on the chart viewport', () => {
    const viewport = new EventTarget();
    expect(shouldHandleChartViewportShortcut(keyEvent(viewport, viewport))).toBe(true);
  });

  it('ignores a focused button, dialog, or input outside the chart', () => {
    const viewport = new EventTarget();
    const button = new EventTarget();
    const dialog = new EventTarget();
    const input = new EventTarget();

    for (const control of [button, dialog, input]) {
      expect(shouldHandleChartViewportShortcut(keyEvent(control, viewport))).toBe(false);
    }
  });

  it('ignores key events bubbling from a chart child control', () => {
    const viewport = new EventTarget();
    const childControl = new EventTarget();
    expect(shouldHandleChartViewportShortcut(keyEvent(childControl, viewport))).toBe(false);
  });

  it('ignores another chart viewport and previously handled events', () => {
    const viewport = new EventTarget();
    const otherChartViewport = new EventTarget();
    expect(shouldHandleChartViewportShortcut(keyEvent(otherChartViewport, viewport))).toBe(false);
    expect(shouldHandleChartViewportShortcut(keyEvent(viewport, viewport, true))).toBe(false);
    expect(shouldHandleChartViewportShortcut(keyEvent(viewport, null))).toBe(false);
    expect(shouldHandleChartViewportShortcut(keyEvent(null, viewport))).toBe(false);
  });

  it('keeps shortcuts local to the focusable chart viewport and excludes the inactive tab', () => {
    const source = readFileSync(resolve(process.cwd(), 'src/components/ChartCanvas.tsx'), 'utf8');
    expect(source).toContain('tabIndex={0}');
    expect(source).toContain('onKeyDown={handleChartKeyDown}');
    expect(source).toContain('chartViewportRef.current?.focus()');
    expect(source).toContain('shouldHandleChartViewportShortcut(event)');
    expect(source).toContain('tabId !== null && tabId !== activeChartTabId');
    expect(source).not.toContain("window.addEventListener('keydown', onGlobalKeyDown)");
  });
});

describe('the keys after a menu or the scale settings', () => {
  const chartSource = () => readFileSync(resolve(process.cwd(), 'src/components/ChartCanvas.tsx'), 'utf8').replace(/\r\n/g, '\n');
  const key = (name: string) => ({ key: name, preventDefault: vi.fn(), stopPropagation: vi.fn() });

  it('closes the menu by Escape, also while one of its own entries has the focus', () => {
    // A click on "Remove drawings" gives that entry the focus, so the chart does not see the key.
    const close = vi.fn();
    const escape = key('Escape');
    closeMenuOnEscape(escape, close);
    expect(close).toHaveBeenCalledTimes(1);
    // The key is used up: it does not close a window behind the menu too.
    expect(escape.preventDefault).toHaveBeenCalledTimes(1);
    expect(escape.stopPropagation).toHaveBeenCalledTimes(1);
  });

  it('leaves every other key to the menu', () => {
    const close = vi.fn();
    for (const name of ['Enter', ' ', 'Tab', 'Delete', 'ArrowDown']) {
      const event = key(name);
      closeMenuOnEscape(event, close);
      expect(event.preventDefault).not.toHaveBeenCalled();
      expect(event.stopPropagation).not.toHaveBeenCalled();
    }
    expect(close).not.toHaveBeenCalled();
  });

  it('gives the keys back to the chart from the wheel button and from an entry that is gone', () => {
    const [body, wheel] = [new EventTarget(), new EventTarget()];
    expect(chartTakesKeysBack(wheel, body, wheel)).toBe(true);
    expect(chartTakesKeysBack(body, body, wheel)).toBe(true);
    expect(chartTakesKeysBack(body, body, null)).toBe(true);
  });

  it('does not take them from a field, a window or another chart that has them by now', () => {
    const [body, wheel, other] = [new EventTarget(), new EventTarget(), new EventTarget()];
    expect(chartTakesKeysBack(other, body, wheel)).toBe(false);
    expect(chartTakesKeysBack(other, body, null)).toBe(false);
    expect(chartTakesKeysBack(null, body, null)).toBe(false);
  });

  it('uses both in the chart and in its menu', () => {
    const chart = chartSource();
    const menu = readFileSync(resolve(process.cwd(), 'src/components/ChartContextMenu.tsx'), 'utf8');
    expect(menu).toContain('onKeyDown={(event) => closeMenuOnEscape(event, onEscape)}');
    // After Escape the chart has the keys. An entry may open a window, so a click on one does not do this.
    expect(chart).toMatch(/onEscape=\{\(\) => \{\n\s+setChartContextMenu\(null\);\n\s+chartViewportRef\.current\?\.focus\(\{ preventScroll: true \}\);\n\s+\}\}/);
    expect(chart).toContain('const takesKeys = drawingProperties !== null || inlineTextEditor !== null || chartSettingsOpen;');
    expect(chart).toContain('chartTakesKeysBack(document.activeElement, document.body, scaleSettingsButtonRef.current)');
    expect(chart).toMatch(/ref=\{scaleSettingsButtonRef\}[\s\S]{0,900}aria-label="Scale settings"/);
  });
});
