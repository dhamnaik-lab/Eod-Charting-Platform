import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { OverlayIndicator } from '@/engine/types';
import { useWindowStore } from '@/store/windowStore';
import { openRegisteredWindow, resolveRegisteredWindowBounds } from '@/components/common/registeredWindow';
import { IndicatorSettingsDialog } from '@/components/IndicatorSettingsDialog';
import { chartSettingsWindowId } from '@/components/ChartSettingsWindow';
import { drawingPropertiesWindowId } from '@/components/DrawingPropertiesWindow';
import { indicatorSettingsWindowId } from '@/components/IndicatorSettingsWindow';

// PW2: Chart Settings, Indicator Settings and Drawing Properties open as full app windows.

const source = (path: string) => readFileSync(resolve(process.cwd(), path), 'utf8');
const rsi: Extract<OverlayIndicator, { kind: 'RSI' }> = { id: 'pw2-rsi', kind: 'RSI', placement: 'pane', period: 14, source: 'close', color: '#123456' };

afterEach(() => {
  for (const id of Object.keys(useWindowStore.getState().windows)) {
    if (id.startsWith('pw2-')) useWindowStore.getState().unregisterWindow(id);
  }
});

describe('PW2: popups as full windows', () => {
  it('centres a new window, starts from saved bounds and keeps the minimum size', () => {
    const base = { width: 720, height: 620, minWidth: 560, minHeight: 420 };
    expect(resolveRegisteredWindowBounds(base, { width: 1600, height: 900 })).toEqual({ x: 440, y: 93, width: 720, height: 620 });
    expect(resolveRegisteredWindowBounds({ ...base, initialBounds: { x: 30, y: 40, width: 800, height: 500 } }, { width: 1600, height: 900 }))
      .toEqual({ x: 30, y: 40, width: 800, height: 500 });
    // The old Drawing Properties bounds use -1 for "centre".
    expect(resolveRegisteredWindowBounds({ ...base, initialBounds: { x: -1, y: -1, width: 300, height: 200 } }, { width: 1600, height: 900 }))
      .toEqual({ x: 520, y: 160, width: 560, height: 420 });
  });

  it('opens, reports moves (not while maximized) and closes on cleanup', () => {
    const onBoundsChange = vi.fn();
    const close = openRegisteredWindow(
      { id: 'pw2-window', title: 'PW2', width: 600, height: 400, minWidth: 400, minHeight: 300, onBoundsChange },
      useWindowStore,
      { width: 1000, height: 700 },
    );
    expect(useWindowStore.getState().windows['pw2-window']).toMatchObject({ title: 'PW2', isOpen: true, bounds: { x: 200, y: 100 } });
    expect(useWindowStore.getState().activeWindowId).toBe('pw2-window');

    useWindowStore.getState().moveWindow('pw2-window', 10, 20);
    expect(onBoundsChange).toHaveBeenLastCalledWith({ x: 10, y: 20, width: 600, height: 400 });
    const callsBeforeMaximize = onBoundsChange.mock.calls.length;
    useWindowStore.getState().maximizeWindow('pw2-window');
    // The full-screen bounds of a maximized window are not saved.
    expect(onBoundsChange.mock.calls.length).toBe(callsBeforeMaximize);
    useWindowStore.getState().restoreWindow('pw2-window');

    close();
    expect(useWindowStore.getState().windows['pw2-window']!.isOpen).toBe(false);
    const calls = onBoundsChange.mock.calls.length;
    useWindowStore.getState().moveWindow('pw2-window', 50, 60);
    expect(onBoundsChange.mock.calls.length).toBe(calls);
  });

  it('gives each chart and indicator its own window', () => {
    expect(chartSettingsWindowId('tab-1')).toBe('chart-settings:tab-1');
    expect(chartSettingsWindowId('tab-2')).not.toBe(chartSettingsWindowId('tab-1'));
    expect(drawingPropertiesWindowId('tab-1')).toBe('drawing-window:tab-1');
    expect(indicatorSettingsWindowId('rsi-1')).toBe('indicator-window:rsi-1');
  });

  it('embeds Indicator Settings without modal markup and hands the window its guarded close', () => {
    const closeRequestRef: { current: (() => void) | null } = { current: null };
    const onClose = vi.fn();
    const html = renderToStaticMarkup(createElement(IndicatorSettingsDialog, {
      indicator: rsi, onSave: () => undefined, onRemove: () => undefined, onClose, embedded: true, closeRequestRef,
    }));
    expect(html).not.toContain('role="dialog"');
    expect(html).not.toContain('aria-modal');
    expect(html).not.toContain('⠿ Drag');
    for (const action of ['OK</button>', 'Cancel</button>', 'Remove from the chart</option>']) expect(html).toContain(action);
    // With no unsaved changes the guarded close closes at once.
    expect(closeRequestRef.current).toBeTypeOf('function');
    closeRequestRef.current!();
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('wires the windows into the chart and the indicator overlays', () => {
    const canvas = source('src/components/ChartCanvas.tsx');
    expect(canvas).toContain("<ChartSettingsWindow\n            windowId={chartSettingsWindowId(tabId ?? 'main')}".replace(/\n/g, canvas.includes('\r\n') ? '\r\n' : '\n'));
    expect(canvas).toContain('<DrawingPropertiesWindow');
    expect(canvas).not.toContain('<ChartSettingsDialog');
    expect(canvas).not.toContain('<ChartDrawingPropertiesDialog');
    for (const overlay of ['src/components/ChartPriceLegendOverlay.tsx', 'src/components/ChartPaneControlsOverlay.tsx']) {
      expect(source(overlay)).toContain('<IndicatorSettingsWindow');
      expect(source(overlay)).not.toContain('<IndicatorSettingsDialog');
    }
    const indicatorWindow = source('src/components/IndicatorSettingsWindow.tsx');
    expect(indicatorWindow).toContain('onClose={() => (closeRequestRef.current ?? props.onClose)()}');
    expect(indicatorWindow).toContain('<IndicatorSettingsDialog {...props} embedded closeRequestRef={closeRequestRef} />');
    expect(indicatorWindow).toContain('SETTINGS_DIALOG_POS_KEY');
    const drawingWindow = source('src/components/DrawingPropertiesWindow.tsx');
    expect(drawingWindow).toContain('const left = readDrawingPropertiesDialogBounds();');
    expect(drawingWindow).toContain('onBoundsChange: persistDrawingPropertiesDialogBounds');
    expect(source('src/components/ChartSettingsWindow.tsx')).toContain('<ChartSettingsDialog {...props} embedded />');
  });

  it('keeps the stand-alone dialogs and switches their own focus traps off when embedded', () => {
    const chart = source('src/components/ChartSettingsDialog.tsx');
    expect(chart).toContain('useDialogFocus(dialogRef, onClose, true, !embedded)');
    expect(chart).toContain('style={backdropStyle} onMouseDown={onClose}');
    const drawing = source('src/components/ChartDrawingPropertiesDialog.tsx');
    expect(drawing).toContain('useDialogFocus(panelRef, onClose, true, Boolean(drawingProperties) && !embedded)');
    expect(drawing).toContain('<div ref={backdropRef} style={propertiesBackdropStyle} onMouseDown={onClose}>');
    const indicator = source('src/components/IndicatorSettingsDialog.tsx');
    expect(indicator).toContain("if (event.key !== 'Tab' || !dialogRef.current || embedded) return;");
    expect(indicator).toContain('if (closeRequestRef) closeRequestRef.current = requestClose;');
  });
});
