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
