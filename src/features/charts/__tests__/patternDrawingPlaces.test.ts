import { describe, expect, it } from 'vitest';
import { getRequiredMultiAnchorCount } from '@/engine/DrawingMultiAnchorGeometry';
import type { ChartDrawing, OHLCBar } from '@/engine/types';
import { aggregateBars } from '@/features/charts/chartDataUtils';
import { timeOfBarIndex } from '@/engine/barTimes';
import { applyAnchorCoordinates, remapDrawingsAcrossTimeframe } from '@/features/charts/drawingTimeframeAnchorService';
import { parsePersistedWorkspace } from '@/features/workspace/workspacePersistence';

// Advanced Charting plan, step 0.5: where the seven pattern kinds stand after a change of time
// frame, after the app is started again, and after their coordinates are typed.

const KINDS = [
  'xabcdPattern', 'abcdPattern', 'headAndShouldersPattern', 'doubleTopBottomPattern', 'tripleTopBottomPattern',
  'elliottImpulse', 'elliottCorrection',
] as const;
type PatternDrawing = Extract<ChartDrawing, { kind: (typeof KINDS)[number] }>;

const days: OHLCBar[] = Array.from({ length: 200 }, (_, index) => {
  const at = new Date(2026, 0, 1 + index);
  const date = `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, '0')}-${String(at.getDate()).padStart(2, '0')}`;
  return { date, timestamp: at.getTime(), open: 100, high: 102, low: 98, close: 101, volume: 10 };
});

const pattern = (kind: (typeof KINDS)[number]): PatternDrawing => ({
  id: `kept:${kind}`, kind, color: '#20d18b', lineWidth: 1.5, lineStyle: 'solid', locked: false,
  anchors: Array.from({ length: getRequiredMultiAnchorCount(kind) }, (_, index) => ({
    barIndex: 20 + index * 13, price: index % 2 ? 90 : 110, timestamp: days[20 + index * 13].timestamp,
  })),
} as PatternDrawing);
const barsOf = (drawing: ChartDrawing) => (drawing as PatternDrawing).anchors.map((anchor) => anchor.barIndex);

describe.each(KINDS)('%s', (kind) => {
  it('goes to the weeks of its days, and back to the same days', () => {
    const weeks = aggregateBars(days, 'W');
    const [onWeeks] = remapDrawingsAcrossTimeframe([pattern(kind)], days, weeks);
    barsOf(onWeeks).forEach((week, index) => {
      const time = days[20 + index * 13].timestamp;
      expect(weeks[week].timestamp).toBeLessThanOrEqual(time);
      expect(weeks[week + 1]?.timestamp ?? Infinity).toBeGreaterThan(time);
    });
    const [back] = remapDrawingsAcrossTimeframe([onWeeks], weeks, days);
    expect(barsOf(back)).toEqual(barsOf(pattern(kind)));
  });

  it('comes back from the saved workspace as it was, with its style', () => {
    const drawing = {
      ...pattern(kind),
      locked: true,
      presentation: { lines: { outline: { visible: true, color: '#ff0000', lineWidth: 2.2, lineStyle: 'dotted', opacity: 0.8 } } },
    };
    const workspace = parsePersistedWorkspace(JSON.stringify({
      version: 1,
      activeChartTabId: 'tab-1',
      chartTabs: [{
        id: 'tab-1', title: 'Patterns', instrument: null, timeframe: 'D', chartType: 'candles',
        viewport: { startIndex: 0, endIndex: 20 }, indicators: [], drawings: [drawing], indicatorPaneHeight: 160,
        sheets: [], activeSheetId: null, layoutMode: 'single',
      }],
    }));
    expect(workspace?.chartTabs[0].drawings).toEqual([drawing]);
  });

  it('takes typed coordinates, with the time of the new bar', () => {
    const { anchors } = pattern(kind);
    const typed = anchors.map(({ barIndex, price }) => ({ barIndex, price }));
    typed[1] = { barIndex: 41, price: 95.5 };
    typed[2] = { barIndex: 50_000, price: 97 };
    const next = applyAnchorCoordinates(anchors, typed, days);
    expect(next.map((anchor) => anchor.barIndex)).toEqual(anchors.map((anchor, index) => [41, 5_199][index - 1] ?? anchor.barIndex));
    expect(next[1]).toMatchObject({ price: 95.5, timestamp: days[41].timestamp });
    next.forEach((anchor) => expect(anchor.timestamp).toBe(timeOfBarIndex(days, anchor.barIndex)));
    expect(next[2].timestamp).toBeGreaterThan(days[199].timestamp);
  });
});

it('leaves Target and Stop ahead of the last bar when only a colour is saved', () => {
  const anchors = [180, 184, 188, 192, 197, 202, 202].map((barIndex, index) => ({ barIndex, price: 100 + index }));
  const saved = applyAnchorCoordinates(anchors, anchors, days);
  expect(saved.map((anchor) => anchor.barIndex)).toEqual([180, 184, 188, 192, 197, 202, 202]);
});
