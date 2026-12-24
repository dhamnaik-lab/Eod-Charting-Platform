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
      actionButtonStyle={{}}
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
    expect(html.includes('Font Size')).toBe(kind === 'xabcdPattern');
  });
});

// The colour button (swatch, hex text and arrow) is up to 130px wide. Its column was 52px, so the
// button lay over the Width field, which could not be read or clicked.
describe('the rows of the Style tab', () => {
  const columnsOf = (html: string) =>
    [...html.matchAll(/grid-template-columns:(34px [^;"]+)/g)].map((match) => match[1].match(/minmax\([^)]*\)|\S+/g)!);
  const least = (column: string) => Number.parseFloat(column.replace('minmax(', ''));

  it('have room for the colour button, also in the narrowest window', () => {
    const [header, outline, ratios, fill, ...rest] = columnsOf(openProperties('xabcdPattern'));
    expect(rest).toEqual([]);
    expect(outline).toEqual(header);
    expect(ratios).toEqual(header);
    for (const row of [header, fill]) {
      expect(least(row[2])).toBeGreaterThanOrEqual(130);
      // A window of 560px leaves 497px for a row when the tab scrolls. The gaps are 8px.
      expect(row.reduce((sum, column) => sum + least(column), 8 * (row.length - 1))).toBeLessThanOrEqual(497);
    }
  });
});
