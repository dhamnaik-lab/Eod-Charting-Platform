import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import ts from 'typescript-v6';
import { describe, expect, it, vi } from 'vitest';
import { evaluateSource } from './scannerDrawingTestHarness';

// The Text tool opens its field while the mouse button goes down, and the field takes the focus.
// After that the browser gives the focus to what was clicked: the chart. The field lost it, counted
// as left empty, and the text was removed, so no text could be typed on the chart.

/** The real mouse handler of the chart, taken from the source, with the values it reads. */
function chartMouseDown(activeDrawingTool: string, focusChart: () => void) {
  const path = 'src/components/ChartCanvas.tsx';
  const source = ts.createSourceFile(path, readFileSync(resolve(path), 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const handlers: string[] = [];
  const visit = (node: ts.Node) => {
    if (
      ts.isJsxAttribute(node) && node.name.getText(source) === 'onMouseDownCapture' &&
      node.initializer && ts.isJsxExpression(node.initializer) && node.getText(source).includes('latestChartPointerRef')
    ) {
      handlers.push(node.initializer.expression!.getText(source));
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  expect(handlers).toHaveLength(1);
  return evaluateSource(`globalThis.handler = ${handlers[0]};`, {
    activeDrawingTool,
    tabId: 'one',
    activeChartTabId: 'one',
    activateChartTab: vi.fn(),
    isChartExternalOrDialogEvent: () => false,
    chartViewportRef: { current: { focus: focusChart, getBoundingClientRect: () => ({ left: 0, top: 0 }) } },
    latestChartPointerRef: { current: null },
  }).handler as (event: object) => void;
}

/** One press of a mouse button on the chart, in the order of a browser. Gives what has the focus at the end. */
function press(tool: string, button = 0) {
  let focused = 'nothing';
  let prevented = false;
  chartMouseDown(tool, () => { focused = 'chart'; })({
    button, clientX: 10, clientY: 20, target: {}, currentTarget: {}, preventDefault: () => { prevented = true; },
  });
  const chartHadFocus = focused === 'chart';
  if (tool === 'text' && button === 0) focused = 'text field'; // the chart places the text and opens the field
  if (!prevented) focused = 'chart'; // what the browser does by itself
  return { focused, prevented, chartHadFocus };
}

describe('the focus after a click on the chart', () => {
  it('stays in the field that the Text tool opens', () => {
    expect(press('text')).toEqual({ focused: 'text field', prevented: true, chartHadFocus: true });
  });

  it.each(['cursor', 'crosshair', 'trendline', 'hline', 'xabcdPattern'])('goes to the chart as before: %s', (tool) => {
    expect(press(tool)).toEqual({ focused: 'chart', prevented: false, chartHadFocus: true });
  });

  it('goes to the chart as before with the other mouse buttons', () => {
    expect(press('text', 1).prevented).toBe(false);
    expect(press('text', 2).prevented).toBe(false);
  });
});

type Editor = { drawingId: string; text: string; isNew: boolean };

/** The real effect that gives the text field its focus, taken from the source, with what it depends on. */
function fieldEffect() {
  const path = 'src/components/ChartCanvas.tsx';
  const source = ts.createSourceFile(path, readFileSync(resolve(path), 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const effects: string[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isCallExpression(node) && node.expression.getText(source) === 'useLayoutEffect' && node.getText(source).includes('inlineTextInputRef')) {
      effects.push(`globalThis.effect = ${node.arguments[0].getText(source)}; globalThis.on = ${node.arguments[1].getText(source)};`);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  expect(effects).toHaveLength(1);
  return effects[0];
}

/** The text field on the page: the effect runs as React runs it, and a typed letter replaces what is selected. */
function textField() {
  const code = fieldEffect();
  const field = { from: 0, to: 0, focused: 0, focus: () => { field.focused += 1; }, select: () => { field.from = 0; field.to = editor?.text.length ?? 0; } };
  const cancelled = { current: false };
  let editor: Editor | null = null;
  let before: unknown[] | undefined;
  const show = (next: Editor | null) => {
    editor = next;
    const { effect, on } = evaluateSource(code, {
      inlineTextEditor: editor, inlineTextEditorCancelledRef: cancelled, inlineTextInputRef: { current: editor ? field : null },
    }) as unknown as { effect: () => void; on: unknown[] };
    if (!before || on.some((value, index) => !Object.is(value, before![index]))) effect();
    before = [...on];
  };
  show(null);
  return {
    field,
    cancelled,
    open: (next: Editor) => { field.from = field.to = next.text.length; show(next); },
    close: () => show(null),
    type: (letters: string) => {
      for (const letter of letters) {
        const text = editor!.text.slice(0, field.from) + letter + editor!.text.slice(field.to);
        field.from = field.to = field.from + 1;
        show({ ...editor!, text });
      }
      return editor!.text;
    },
  };
}

describe('typing in the text field', () => {
  it('keeps every letter when a text is changed, not only the last one', () => {
    const page = textField();
    page.open({ drawingId: 'a', text: 'Breakout', isNew: false });
    expect([page.field.from, page.field.to]).toEqual([0, 8]); // the old words are selected, so typing replaces them
    expect(page.type('Reversal')).toBe('Reversal');
  });

  it('adds to the old words after a click behind them', () => {
    const page = textField();
    page.open({ drawingId: 'a', text: 'Breakout', isNew: false });
    page.field.from = page.field.to = 8;
    expect(page.type(' day')).toBe('Breakout day');
  });

  it('keeps every letter of a new text', () => {
    const page = textField();
    page.open({ drawingId: 'a', text: '', isNew: true });
    expect(page.type('Breakout')).toBe('Breakout');
  });

  it('selects the words again each time the field opens, for the same text and for another', () => {
    const page = textField();
    page.open({ drawingId: 'a', text: 'One', isNew: false });
    page.cancelled.current = true; // Esc
    page.close();
    page.open({ drawingId: 'a', text: 'One', isNew: false });
    expect([page.field.from, page.field.to, page.field.focused, page.cancelled.current]).toEqual([0, 3, 2, false]);
    page.open({ drawingId: 'b', text: 'Other', isNew: false });
    expect([page.field.from, page.field.to, page.field.focused]).toEqual([0, 5, 3]);
  });
});
