import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it } from 'vitest';
import { ChartDrawingPropertiesDialog } from '@/components/ChartDrawingPropertiesDialog';
import { ChartPaneControlsOverlay } from '@/components/ChartPaneControlsOverlay';
import { placeColorPopover } from '@/components/common/ColorToolbox';
import { ActionMenu, COMPACT_SETTINGS_WIDTH, LineWidthSelect, TypedNumberInput } from '@/components/common/CompactSettings';
import { FloatingWindow } from '@/components/FloatingWindow';
import type { ChartDrawing, OverlayIndicator } from '@/engine/types';
import { movePaneIndicator } from '@/features/charts/chartIndicatorPaneService';
import {
  createDrawingPropertiesState,
  previewDrawingProperties,
  withDraggedPlace,
  withoutPreviewEdits,
} from '@/features/drawings/drawingPropertiesForm';
import { isIndicatorOnChart } from '@/indicators/indicatorPresentation';
import { useWindowStore } from '@/store/windowStore';

// The small settings windows: as tall as their contents, over the chart that they change, which
// follows each change before it is saved.

// With "\n" at the end of each line, also where git has written the files with "\r\n" (Windows).
const source = (path: string) => readFileSync(resolve(process.cwd(), path), 'utf8').replace(/\r\n/g, '\n');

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

  it('stays closed when its indicator left the chart with a sheet and came back', () => {
    expect(chart).toContain('if (paneSettingsTarget && !paneSettingsIndicator) setPaneSettingsTarget(null);');
    expect(chart).toContain('}, [paneSettingsTarget, paneSettingsIndicator]);');
  });

  it('gives a screenshot the names and values of what it shows', () => {
    const start = chart.indexOf('buildChartPriceLegendSnapshot({');
    expect(chart.slice(start, chart.indexOf('})', start))).toContain('overlays: chartOverlays,');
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
    expect(source('src/components/ChartCanvas.tsx')).toContain('withoutPreviewEdits(preview.stored, preview.shown, dragged) : dragged;');
  });
});

describe('what the chart draws while Drawing Properties is open', () => {
  const line = { id: 'h', kind: 'hline', color: '#00ff00', lineWidth: 1, lineStyle: 'solid', locked: true, price: 100 } as ChartDrawing;
  const opened = createDrawingPropertiesState(line);

  it('keeps a new color in view while the price is typed again', () => {
    expect(previewDrawingProperties(line, opened, { ...opened, locked: false, color: '#ff0000', price: '120' }, [])).toMatchObject({ color: '#ff0000', price: 120 });
    expect(previewDrawingProperties(line, opened, { ...opened, locked: false, color: '#ff0000', price: '' }, [])).toMatchObject({ color: '#ff0000', price: 100 });
  });

  it('holds a locked drawing until its lock is taken off with OK', () => {
    expect(previewDrawingProperties(line, opened, { ...opened, locked: false }, [])?.locked).toBe(true);
    expect(previewDrawingProperties({ ...line, locked: false }, { ...opened, locked: false }, opened, [])?.locked).toBe(false);
  });

  it('takes a typed place along with the hand', () => {
    const typed = { ...opened, color: '#ff0000', price: '120' };
    const shown = { ...line, price: 120 } as ChartDrawing;
    expect(withDraggedPlace(typed, shown, { ...shown, price: 111 } as ChartDrawing)).toMatchObject({ price: '111', color: '#ff0000' });
    const pattern = { id: 'p', kind: 'abcdPattern', color: '#fff', lineWidth: 1, anchors: [{ barIndex: 1, price: 101 }, { barIndex: 5, price: 125 }] } as unknown as ChartDrawing;
    const moved = { ...pattern, anchors: [{ barIndex: 1, price: 101 }, { barIndex: 6, price: 125 }] } as unknown as ChartDrawing;
    const edited = { ...createDrawingPropertiesState(pattern), anchorCoordinates: [{ barIndex: '1', price: '' }, { barIndex: '5', price: '125' }] };
    expect(withDraggedPlace(edited, pattern, moved).anchorCoordinates).toEqual([{ barIndex: '1', price: '' }, { barIndex: '6', price: '125' }]);
  });
});

describe('the parts of a settings window', () => {
  it('mark a number that cannot be kept, and show it as it was typed', () => {
    const html = renderToStaticMarkup(<TypedNumberInput value={100} badText="1000" label="Shift in bars" step={1} accept={() => false} rule="a whole number from -500 to 500" onChange={() => undefined} />);
    expect(html).toContain('value="1000"');
    expect(html).toContain('aria-invalid="true"');
    expect(html).toContain('title="Shift in bars: a whole number from -500 to 500"');
    const dialog = source('src/components/IndicatorSettingsDialog.tsx');
    expect(dialog).toContain('Object.keys(numericErrors).length > 0 || badOtherNumbers.length > 0;');
  });

  it('open a list of actions with a button, and delete a template only after a second press', () => {
    const html = renderToStaticMarkup(<ActionMenu label="Defaults" title="Defaults and templates" items={[]} onAction={() => undefined} onUseTemplate={() => undefined} onDeleteTemplate={() => undefined} />);
    expect(html).toMatch(/^<button type="button" aria-haspopup="menu" aria-expanded="false"/);
    const menu = source('src/components/common/CompactSettings.tsx');
    expect(menu).toContain('onClick={() => setAskedId(item.id)}');
    expect(menu.split('onDeleteTemplate(item.id)').length - 1).toBe(1);
  });

  it('are windows of their own for the keyboard where they lie over everything', () => {
    // Ctrl+Z belongs to the chart unless the focus is in a dialog, and these are not in the window's element.
    expect(source('src/components/common/ColorToolbox.tsx')).toContain("compact ? { role: 'dialog', 'aria-label':");
    expect(source('src/components/common/CompactSettings.tsx')).toContain('role="dialog"');
  });

  it('give a drawing no second opacity in the palette, since each line and fill has one in its row', () => {
    const dialog = source('src/components/ChartDrawingPropertiesDialog.tsx');
    const levels = source('src/components/drawings/FibonacciLevelEditor.tsx');
    for (const [text, count] of [[dialog, 5], [levels, 1]] as const) {
      expect(text.split('<ColorSwatch').length - 1).toBe(count);
      expect(text.split('allowAlpha={false}').length - 1).toBe(count);
    }
  });
});

describe('what the test in the application found', () => {
  it('shows the buttons of a pane only with the pointer on their own place, and keeps them small', () => {
    // The owner tried them for the whole pane on 31 December 2026 and found them in the way.
    expect(source('src/styles/global.css')).toMatch(/\.pane-controls:hover,\n\.pane-controls:has\(:focus-visible\) \{\n  opacity: 1;/);
    const buttons = source('src/components/ChartPaneControlsOverlay.tsx');
    expect(buttons).not.toContain('pointermove');
    expect(buttons).toMatch(/paneActionButtonStyle: CSSProperties = \{\n  width: 16,\n  height: 16,/);
  });

  it('puts the number from before the typing back when the typed one cannot be kept', () => {
    // On the way to 1000 the good 100 is taken; the chart must not stay there.
    const parts = source('src/components/common/CompactSettings.tsx');
    expect(parts).toContain('else if (beforeTyping.current !== value) onChange(beforeTyping.current);');
    expect(parts).toContain('onFocus={() => { beforeTyping.current = value; }}');
    expect(source('src/components/IndicatorSettingsDialog.tsx')).toContain('if (before?.key === field.key) setDraft((state) => withIndicatorValue(state, field.key, before.value));');
  });

  it('marks a wrong number with a colour that every theme has', () => {
    // The test in the application of 31 December 2026: a Shift of 1000 was not red. The windows used
    // var(--danger), and no theme has a colour of that name, so the border and the red text were lost.
    const themes = source('src/styles/theme-tokens.generated.css').split(/^(?=:root \{|\[data-theme="[^"]+"\] \{)/m).filter((block) => /^(:root|\[data-theme)/.test(block));
    expect(themes).toHaveLength(5);
    const namesIn = (css: string) => new Set([...css.matchAll(/^\s*(--[a-z0-9-]+)\s*:/gm)].map((match) => match[1]));
    const everywhere = namesIn(source('src/styles/global.css'));
    for (const file of ['src/components/common/CompactSettings.tsx', 'src/components/IndicatorSettingsDialog.tsx']) {
      // Every var(--name) that has no second value to fall back on.
      const used = [...new Set([...source(file).matchAll(/var\((--[a-z0-9-]+)\)/g)].map((match) => match[1]))];
      expect(used.length).toBeGreaterThan(3);
      for (const theme of themes) {
        const known = namesIn(theme);
        expect(used.filter((name) => !known.has(name) && !everywhere.has(name)), `${file}, theme ${theme.slice(0, theme.indexOf(' {'))}`).toEqual([]);
      }
    }
    expect(source('src/components/common/CompactSettings.tsx')).toContain("{ border: '1px solid var(--red-text)' }");
    expect(source('src/components/IndicatorSettingsDialog.tsx')).toContain("<span role=\"alert\" style={{ color: 'var(--red-text)', fontSize: 11 }}>{min} to {max}</span>");
  });

  it('names the chart of a window in full before the rest of a long name', () => {
    const code = source('src/components/FloatingWindow.tsx');
    expect(code).toMatch(/const subtitleStyle[^}]*flex: 'none',\n  maxWidth: '70%'/);
    expect(code).toContain('title={subtitle ? `${title}, ${subtitle}` : undefined}');
    expect(source('src/components/IndicatorSettingsWindow.tsx')).toContain('shownTitle={name}');
  });

  it('keeps every line of a long tab at its own height, so that none lies over the next', () => {
    // The test in the application of 31 December 2026: the Style tab of a Text is higher than the part
    // that scrolls. That part was the column of the lines too, so it pressed them together before it
    // scrolled, and the Font line lay over the words. The lines now have a column of their own inside it.
    const text = {
      id: 't', kind: 'text', color: '#3b82f6', lineWidth: 1, lineStyle: 'solid', locked: false,
      barIndex: 1, price: 100, text: 'First\nSecond\nThird', fontSize: 13,
    } as ChartDrawing;
    const html = renderToStaticMarkup(
      <ChartDrawingPropertiesDialog
        embedded
        drawingProperties={createDrawingPropertiesState(text)}
        selectedDrawing={text}
        setDrawingProperties={() => undefined}
        onClose={() => undefined}
        onDelete={() => undefined}
        onSave={() => undefined}
      />,
    );
    const scrolling = [...html.matchAll(/<div style="([^"]*overflow-y:auto[^"]*)"><div style="([^"]*)"/g)];
    expect(scrolling).toHaveLength(1);
    const [, outer, inner] = scrolling[0];
    expect(outer).not.toContain('flex-direction');
    expect(inner).toContain('flex-direction:column');
    expect(inner).not.toMatch(/height|overflow/);
    expect(html).toContain('<textarea');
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
        collapsedIndicatorPanes={{}}
        paneScaleOverrides={{}}
        paneSettingsIndicator={null}
        onStartPaneResize={() => undefined}
        onResizePane={() => undefined}
        onResetPaneHeight={() => undefined}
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
