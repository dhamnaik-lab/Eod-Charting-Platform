import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it } from 'vitest';
import { ChartContextMenu } from '@/components/ChartContextMenu';
import { ChartDrawingContextMenu } from '@/components/ChartDrawingContextMenu';
import { DrawingBar, fitDrawingBar } from '@/components/DrawingBar';
import { drawingOf } from '@/engine/__tests__/engineHarness';
import type { ChartDrawing } from '@/engine/types';
import { useUiStore } from '@/store/uiStore';

// The bar over the chart for the selected drawing, and the two menus of the chart.

const canvas = readFileSync(resolve(process.cwd(), 'src/components/ChartCanvas.tsx'), 'utf8').replace(/\r\n/g, '\n');

describe('what is not on the chart', () => {
  it('is not selected, so no key deletes it', () => {
    expect(canvas).toContain('(drawingsHidden || !isDrawingVisibleOnTimeframe(drawing, timeframe)));');
    expect(canvas).toContain('if (selectedIsUnseen) selectDrawing(null, tabId ?? undefined);\n  }, [selectedIsUnseen, selectDrawing, tabId]);');
    // Shift and Delete clears the chart. Not while its drawings cannot be seen.
    expect(canvas).toMatch(/if \(drawingsHidden\) \{\s+addToast\('The drawings are hidden\./);
  });

  it('comes back with every drawing that is added', () => {
    // By hand, kept from the scanner, from Auto Draw, and as an editable pattern.
    expect(canvas.match(/^ +showNewDrawings\(\);$/gm)).toHaveLength(4);
    expect(canvas.match(/\baddDrawings\(\w/g)).toHaveLength(3);
  });
});

const nothing = () => undefined;
const bar = (drawing: ChartDrawing) => renderToStaticMarkup(
  <DrawingBar drawing={drawing} onOpenColors={nothing} onStyle={nothing} onOpenProperties={nothing} onClone={nothing} onOrder={nothing} onToggleLock={nothing} onHide={nothing} onDelete={nothing} />,
);

describe('the bar of the selected drawing', () => {
  it('stays inside the chart, wherever it was left', () => {
    const size = { width: 370, height: 28 };
    expect(fitDrawingBar({ across: 0.5, top: 32 }, size, { width: 1250, height: 700 })).toEqual({ left: 440, top: 32 });
    expect(fitDrawingBar({ across: 0, top: -50 }, size, { width: 1250, height: 700 })).toEqual({ left: 4, top: 4 });
    expect(fitDrawingBar({ across: 1, top: 900 }, size, { width: 1250, height: 700 })).toEqual({ left: 876, top: 668 });
    // A chart that is narrower than the bar shows its beginning.
    expect(fitDrawingBar({ across: 0.5, top: 32 }, size, { width: 300, height: 200 })).toEqual({ left: 4, top: 32 });
  });

  it('offers color, width and line type for a tool with one line, and only what fits for others', () => {
    const line = bar(drawingOf('trendline'));
    for (const label of ['Color', 'Width', 'Line type', 'Properties', 'Clone', 'Bring to front', 'Send to back', 'Lock', 'Delete']) {
      expect(line, label).toContain(`aria-label="${label}"`);
    }
    expect(bar(drawingOf('text'))).toContain('aria-label="Color"');
    expect(bar(drawingOf('text'))).not.toContain('aria-label="Width"');
    // A color for each level is chosen in Drawing Properties.
    expect(bar(drawingOf('fib'))).not.toContain('aria-label="Color"');
    expect(bar(drawingOf('fib'))).toContain('aria-label="Properties"');
  });

  it('has only what does something', () => {
    // An arrow is painted solid, and a vertical line lies in front of every other drawing.
    expect(bar(drawingOf('arrowUp'))).toContain('aria-label="Size"');
    expect(bar(drawingOf('arrowUp'))).not.toContain('aria-label="Line type"');
    expect(bar(drawingOf('vline'))).not.toContain('Bring to front');
    expect(bar(drawingOf('vline'))).toContain('aria-label="Clone"');
  });

  it('has no delete for a locked drawing', () => {
    const locked = bar({ ...drawingOf('trendline'), locked: true } as ChartDrawing);
    expect(locked).toMatch(/aria-label="Unlock the drawing before deleting it"[^>]*disabled/);
    expect(locked).toContain('aria-label="Unlock"');
  });
});

describe('the menus of the chart', () => {
  const drawingMenu = (isOwnDrawing: boolean, canOrder = true) => renderToStaticMarkup(
    <ChartDrawingContextMenu
      drawingContextMenu={{ x: 0, y: 0, drawingId: 'd' }} locked={false} isOwnDrawing={isOwnDrawing} canOrder={canOrder} canCreateAlert={false}
      onOpenProperties={nothing} onCreateAlert={nothing} onClone={nothing} onOrder={nothing} onToggleLock={nothing} onHide={nothing} onDelete={nothing}
    />,
  );
  it('have the actions of a drawing, and only Delete for a mark of the scanner', () => {
    const entries = (html: string) => [...html.matchAll(/<button[^>]*>([^<]*)</g)].map((match) => match[1]);
    expect(entries(drawingMenu(true))).toEqual(['Properties', 'Clone', 'Bring to front', 'Send to back', 'Lock', 'Hide', 'Delete']);
    expect(entries(drawingMenu(false))).toEqual(['Delete']);
    expect(entries(drawingMenu(true, false))).not.toContain('Bring to front');
  });

  it('offer to show hidden drawings only when there are any', () => {
    const chartMenu = (onShowHiddenDrawings?: () => void) => renderToStaticMarkup(
      <ChartContextMenu
        menu={{ x: 0, y: 0 }} drawingItems={[]} indicatorItems={[]} indicatorAlertItems={[]} onResetView={nothing} onOpenSettings={nothing}
        onOpenDrawingList={nothing} onShowHiddenDrawings={onShowHiddenDrawings} onRemoveDrawing={nothing} onRemoveIndicator={nothing}
        onCreateIndicatorAlert={nothing} onClose={nothing} onEscape={nothing}
      />,
    );
    expect(chartMenu()).toContain('List of drawings...');
    expect(chartMenu()).not.toContain('Show hidden drawings');
    expect(chartMenu(nothing)).toContain('Show hidden drawings');
  });
});

describe('the switches of the drawings', () => {
  const initial = useUiStore.getState();
  afterEach(() => useUiStore.setState({ drawingsHidden: initial.drawingsHidden, keepDrawing: initial.keepDrawing, drawingBarVisible: initial.drawingBarVisible }));
  it('begin with every drawing shown, the bar on and the tool put down after a drawing', () => {
    expect(initial).toMatchObject({ drawingsHidden: false, drawingBarVisible: true, keepDrawing: false, drawingListOpen: false });
    useUiStore.getState().toggleKeepDrawing();
    useUiStore.getState().toggleDrawingBar();
    expect(useUiStore.getState()).toMatchObject({ keepDrawing: true, drawingBarVisible: false });
  });
});
