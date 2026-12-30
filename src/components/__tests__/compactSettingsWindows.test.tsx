import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it } from 'vitest';
import { ChartPaneControlsOverlay } from '@/components/ChartPaneControlsOverlay';
import { placeColorPopover } from '@/components/common/ColorToolbox';
import { COMPACT_SETTINGS_WIDTH, LineWidthSelect } from '@/components/common/CompactSettings';
import { FloatingWindow } from '@/components/FloatingWindow';
import type { ChartDrawing, OverlayIndicator } from '@/engine/types';
import { movePaneIndicator } from '@/features/charts/chartIndicatorPaneService';
import { withoutPreviewEdits } from '@/features/drawings/drawingPropertiesForm';
import { isIndicatorOnChart } from '@/indicators/indicatorPresentation';
import { useWindowStore } from '@/store/windowStore';

// The small settings windows: as tall as their contents, over the chart that they change, which
// follows each change before it is saved.

const source = (path: string) => readFileSync(resolve(process.cwd(), path), 'utf8');

describe('a window that is as tall as its contents', () => {
  const ID = 'compact-window';
  afterEach(() => useWindowStore.getState().unregisterWindow(ID));
  const render = (element: ReactElement) => {
    useWindowStore.getState().registerWindow({ id: ID, title: 'RSI Settings', bounds: { x: 20, y: 90, width: COMPACT_SETTINGS_WIDTH, height: 260 }, minWidth: 340, minHeight: 200 });
    useWindowStore.getState().openWindow(ID);
    // The markup is made as on a server, where the store shows its first state; the window reads the live one.
    const html = renderToStaticMarkup(element);
    return html;
  };

  it('keeps the size of every other window', () => {
    const code = source('src/components/FloatingWindow.tsx');
    expect(code).toContain('autoHeight = false,');
    expect(code).toContain('style={autoHeight && !isMaximized ? autoHeightBodyStyle : bodyStyle}');
    // It ends at the bottom of the screen, and cannot be made larger than it needs to be.
    expect(code).toContain('maxHeight: `max(${MIN_AUTO_HEIGHT}px, calc(100vh - ${Math.round(bounds.y)}px))`');
    expect(code).toContain('{autoHeight && !isMaximized ? null : <button');
    expect(code).toContain('(autoHeightRef.current ? 0 : deltaY)');
    expect(() => render(<FloatingWindow id={ID} autoHeight subtitle="TCS, D">x</FloatingWindow>)).not.toThrow();
  });

  it('is used by both settings windows, which open small and at the left of the chart', () => {
    expect(COMPACT_SETTINGS_WIDTH).toBe(360);
    for (const file of ['IndicatorSettingsWindow', 'DrawingPropertiesWindow']) {
      const code = source(`src/components/${file}.tsx`);
      expect(code).toContain('autoHeight');
      expect(code).toContain('width: COMPACT_SETTINGS_WIDTH,');
      expect(code).toContain('openAt');
    }
    const chart = source('src/components/ChartCanvas.tsx');
    expect(chart).toContain('openAt={settingsWindowPlace()}');
    expect(chart).toContain('setPaneSettingsOpenAt(settingsWindowPlace());');
  });
});

describe('the color palette of a small window', () => {
  const screen = { width: 1000, height: 700 };
  const popover = { width: 254, height: 330 };

  it('opens under its button, or over it when there is no room below', () => {
    expect(placeColorPopover({ left: 200, top: 100, bottom: 124 }, popover, screen)).toEqual({ left: 200, top: 130 });
    expect(placeColorPopover({ left: 200, top: 600, bottom: 624 }, popover, screen)).toEqual({ left: 200, top: 264 });
  });

  it('stays inside the screen, whatever the place of the button', () => {
    for (const left of [-40, 0, 500, 990]) {
      for (const top of [0, 200, 340, 690]) {
        const place = placeColorPopover({ left, top, bottom: top + 24 }, popover, screen);
        expect(place.left).toBeGreaterThanOrEqual(0);
        expect(place.top).toBeGreaterThanOrEqual(0);
        expect(place.left + popover.width).toBeLessThanOrEqual(screen.width);
        expect(place.top + popover.height).toBeLessThanOrEqual(screen.height);
      }
    }
  });
});

describe('the width of a line', () => {
  it('is offered also when it is not one of the usual ones', () => {
    const html = renderToStaticMarkup(<LineWidthSelect value={1.8} onChange={() => undefined} />);
    expect(html).toContain('<option value="1.8" selected="">1.8</option>');
    expect(html.indexOf('>1.5<')).toBeLessThan(html.indexOf('>1.8<'));
    expect(html.indexOf('>1.8<')).toBeLessThan(html.indexOf('>2<'));
  });
});

describe('the chart while settings are open', () => {
  const chart = source('src/components/ChartCanvas.tsx');

  it('draws the open edits and stores nothing before OK', () => {
    expect(chart).toContain('engineRef.current?.setOverlays(chartOverlays);');
    expect(chart).toContain('onPreviewSettingsIndicator={(indicator) =>');
    // Alerts, sources and the settings themselves still read what is stored.
    expect(chart).toContain('paneSettingsAllIndicators={paneSettingsOnShownTab ? overlays : paneSettingsIndicators}');
    const dialog = source('src/components/IndicatorSettingsDialog.tsx');
    expect(dialog).toContain('onPreviewRef.current?.(hasUnsavedChanges ? draft : null)');
    expect(dialog).toContain('useEffect(() => () => onPreviewRef.current?.(null), []);');
    expect(dialog.split('onSave(draft)').length - 1).toBe(1);
  });

  it('asks before another indicator\'s settings take the place of unsaved ones', () => {
    expect(chart).toContain('paneSettingsCloseRequestRef.current(open);');
  });
});

describe('a drag while Drawing Properties shows other values', () => {
  const stored = {
    id: 'd', kind: 'trendline', color: '#00ff00', lineWidth: 1.4, startIndex: 10, endIndex: 20, startPrice: 100, endPrice: 110,
  } as ChartDrawing;
  const previewed = { ...stored, color: '#ff0000', lineWidth: 4, showLabel: true } as ChartDrawing;

  it('saves the new place, and not the edits that wait for OK', () => {
    const moved = { ...previewed, startIndex: 12, endIndex: 22, startPrice: 104, endPrice: 114, startTimestamp: 5 } as ChartDrawing;
    expect(withoutPreviewEdits(stored, previewed, moved)).toEqual({
      ...stored, startIndex: 12, endIndex: 22, startPrice: 104, endPrice: 114, startTimestamp: 5,
    });
  });

  it('saves the drag of a point whose price was also typed, and leaves the other typed price open', () => {
    const anchors = [{ barIndex: 1, price: 100 }, { barIndex: 5, price: 120 }];
    const pattern = { id: 'p', kind: 'abcdPattern', color: '#fff', lineWidth: 1, anchors } as unknown as ChartDrawing;
    const typed = { ...pattern, anchors: [{ barIndex: 1, price: 101 }, { barIndex: 5, price: 125 }] } as unknown as ChartDrawing;
    const moved = { ...typed, anchors: [{ barIndex: 1, price: 101 }, { barIndex: 6, price: 130 }] } as unknown as ChartDrawing;
    expect(withoutPreviewEdits(pattern, typed, moved)).toEqual({
      ...pattern, anchors: [{ barIndex: 1, price: 100 }, { barIndex: 6, price: 130 }],
    });
  });

  it('keeps nested styles apart, and takes away what a drag takes away', () => {
    const line = (color: string) => ({ lines: { trend: { color, visible: true } } });
    const before = { ...stored, offLoadedBars: true, presentation: line('#111111') } as unknown as ChartDrawing;
    const shown = { ...before, presentation: line('#222222') } as unknown as ChartDrawing;
    const { offLoadedBars: _gone, ...moved } = { ...shown, startIndex: 11 } as unknown as Record<string, unknown>;
    expect(withoutPreviewEdits(before, shown, moved as unknown as ChartDrawing)).toEqual({
      ...stored, startIndex: 11, presentation: line('#111111'),
    });
  });

  it('is used for every move that the chart reports', () => {
    expect(source('src/components/ChartCanvas.tsx')).toContain('? withoutPreviewEdits(preview.stored, preview.shown, event.drawing)');
  });
});

describe('a pane that is not on the chart', () => {
  const pane = (id: string, extra: Partial<OverlayIndicator> = {}): OverlayIndicator =>
    ({ id, kind: 'RSI', placement: 'pane', period: 14, color: '#6a9bcc', ...extra }) as OverlayIndicator;
  const hidden = pane('hidden', { visible: false });
  const otherTimeframe = pane('weekly', { presentation: { timeframes: { D: false } } });

  it('is one that the user hid, or one left out on this time frame', () => {
    expect([pane('a'), hidden, otherTimeframe].map((item) => isIndicatorOnChart(item, 'D'))).toEqual([true, false, false]);
    expect(isIndicatorOnChart(otherTimeframe, 'W')).toBe(true);
  });

  it('keeps a line with its settings, and with Show where a press can show it', () => {
    const html = renderToStaticMarkup(
      <ChartPaneControlsOverlay
        paneIndicators={[pane('a')]}
        hiddenPaneIndicators={[hidden, otherTimeframe]}
        layout={{ paneTops: [400], priceHeight: 400, volumeHeight: 0, axisWidth: 70 }}
        indicatorPaneHeights={{}}
        indicatorPaneHeight={100}
        collapsedIndicatorPanes={{}}
        paneScaleOverrides={{}}
        paneSettingsIndicator={null}
        onStartPaneResize={() => undefined}
        onResizePane={() => undefined}
        onTogglePaneCollapsed={() => undefined}
        onResetPaneScale={() => undefined}
        onMovePane={() => undefined}
        onOpenPaneSettings={() => undefined}
        onCreateAlert={() => undefined}
        onSaveIndicator={() => undefined}
        onRemoveIndicator={() => undefined}
        onToggleIndicatorVisibility={() => undefined}
        onClosePaneSettings={() => undefined}
      />,
    );
    const lines = html.slice(html.indexOf('hidden-pane-controls'));
    expect(lines.match(/aria-label="Show RSI\(14\)"/g)).toHaveLength(1);
    expect(lines.match(/aria-label="RSI\(14\) settings"/g)).toHaveLength(2);
    expect(lines).toContain('(not on this time frame)');
  });

  it('is passed over when a pane is moved, so that each press moves it on the screen', () => {
    const list = [pane('a'), hidden, pane('b')];
    const shown = (item: OverlayIndicator) => item.visible !== false;
    expect(movePaneIndicator(list, 'b', 'up', shown).map((item) => item.id)).toEqual(['b', 'hidden', 'a']);
    expect(movePaneIndicator(list, 'b', 'up').map((item) => item.id)).toEqual(['a', 'b', 'hidden']);
    // With no pane on the chart in that direction it changes places with the hidden one, as before.
    expect(movePaneIndicator([hidden, pane('b')], 'b', 'up', shown).map((item) => item.id)).toEqual(['b', 'hidden']);
  });
});
