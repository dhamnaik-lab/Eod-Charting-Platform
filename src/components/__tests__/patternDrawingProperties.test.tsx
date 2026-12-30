import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ChartDrawingPropertiesDialog, type DrawingPropertiesState } from '@/components/ChartDrawingPropertiesDialog';
import { createDrawingPresentationDraft } from '@/engine/DrawingStyleSchema';
import type { ChartDrawing } from '@/engine/types';

// Advanced Charting plan, step 0.5: Drawing Properties offers every line and fill of a pattern
// drawing, and no setting that changes nothing.

function openProperties(kind: ChartDrawing['kind']): string {
  const drawing = {
    id: 'p', kind, color: '#20d18b', lineWidth: 1.5, lineStyle: 'solid', locked: false,
    anchors: [{ barIndex: 1, price: 100 }, { barIndex: 3, price: 90 }, { barIndex: 5, price: 110 }],
  } as ChartDrawing;
  const state = {
    drawingId: 'p', color: '#20d18b', lineWidth: '1.5', lineStyle: 'solid', locked: false, anchorCoordinates: [],
    presentation: createDrawingPresentationDraft(drawing), visibility: {},
  } as unknown as DrawingPropertiesState;
  return renderToStaticMarkup(
    <ChartDrawingPropertiesDialog
      embedded
      drawingProperties={state}
      selectedDrawing={drawing}
      setDrawingProperties={() => undefined}
      onClose={() => undefined}
      onDelete={() => undefined}
      onSave={() => undefined}
    />,
  );
}

describe('Drawing Properties of the pattern drawings', () => {
  it.each([
    ['xabcdPattern', ['Pattern Lines', 'Ratio Labels'], ['Pattern Fill']],
    ['abcdPattern', ['Pattern Lines'], []],
    ['headAndShouldersPattern', ['Pattern Lines', 'Neckline'], ['Shoulders Fill']],
    ['doubleTopBottomPattern', ['Pattern Lines', 'Neckline'], ['Pattern Fill']],
    ['tripleTopBottomPattern', ['Pattern Lines', 'Neckline'], ['Pattern Fill']],
    ['elliottImpulse', ['Wave Lines'], []],
    ['elliottCorrection', ['Wave Lines'], []],
  ] as const)('%s', (kind, lines, fills) => {
    const html = openProperties(kind);
    for (const line of lines) {
      expect(html).toContain(`aria-label="Choose ${line} color"`);
      expect(html).toContain(`aria-label="${line} width"`);
      expect(html).toContain(`aria-label="${line} style"`);
    }
    for (const fill of fills) {
      expect(html).toContain(`aria-label="Choose ${fill} color"`);
      expect(html).toContain(`aria-label="${fill} opacity percent"`);
    }
    expect(html).toContain('Lock position');
    expect(html.includes('aria-label="Label font size"')).toBe(kind === 'xabcdPattern');
  });
});

// The colour button with its hex text was up to 130px wide and once lay over the Width field. In the
// small window it is the colour alone, and the controls of a row must leave room for its name.
describe('the rows of the Style tab', () => {
  const rowOf = (html: string, name: string) => {
    const start = html.indexOf(`title="${name}"`);
    return html.slice(start, html.indexOf('</label>', html.indexOf(`aria-label="${name} opacity percent"`, start)));
  };
  const widths = (row: string) => [...row.matchAll(/<(?:button|select|input)[^>]*style="[^"]*?(?<![-\w])width:(\d+)px/g)].map((match) => Number(match[1]));

  it('leave room for the name of the line in the narrowest window', () => {
    const row = rowOf(openProperties('xabcdPattern'), 'Pattern Lines');
    const controls = widths(row).filter((width) => width > 14);
    // Colour, width, line style and opacity.
    expect(controls).toEqual([26, 48, 72, 50]);
    // The window is 340px at least, 318px within its edges. The gaps are 5px, and "%" is about 14px.
    expect(318 - controls.reduce((sum, width) => sum + width, 14 + 5 * 5)).toBeGreaterThanOrEqual(80);
  });
});
