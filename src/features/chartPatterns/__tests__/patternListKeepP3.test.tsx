import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement, isValidElement, type ReactElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { HistoricalPatternExplorer, PatternListPanel } from '@/components/HistoricalPatternExplorer';
import type { ChartDrawing, OHLCBar } from '@/engine/types';
import type { ChartPatternGeometry } from '@/features/chartPatterns/types';
import {
  buildKeptPatternDrawings,
  buildPatternListRows,
  findPatternBarIndex,
  KEPT_PATTERN_DRAWING_ID_PREFIX,
  resolvePatternLengthBars,
  type KeptPatternSource,
} from '@/features/chartPatterns/patternToDrawings';
import type { HistoricalPatternEpisode } from '@/features/scanner/historicalPatternExplorer';

const DAY = 86_400_000;
const bars: OHLCBar[] = Array.from({ length: 40 }, (_, index) => {
  const timestamp = Date.UTC(2026, 2, 1) + index * DAY;
  return { date: new Date(timestamp).toISOString().slice(0, 10), timestamp, open: 100, high: 110, low: 90, close: 105, volume: 1000 };
});

const dateAt = (index: number) => bars[index]!.date;

const rangeGeometry: ChartPatternGeometry = {
  family: 'channel',
  zones: [{ id: 'span', role: 'pattern-span', startDate: dateAt(5), endDate: dateAt(20), low: 95, high: 108 }],
  trendLines: [
    { id: 'res', role: 'resistance', start: { date: dateAt(5), price: 108 }, end: { date: dateAt(20), price: 108 } },
  ],
  targetProjection: {
    breakoutPrice: 108,
    targetPrice: 121,
    stopLossPrice: 95,
    patternHeight: 13,
    potentialGainPct: 12,
    riskRewardRatio: 1,
  },
};

const triangleGeometry: ChartPatternGeometry = {
  family: 'triangle',
  trendLines: [
    { id: 'up', role: 'upper', start: { date: dateAt(10), price: 120 }, end: { date: dateAt(30), price: 110 } },
    { id: 'lo', role: 'lower', start: { date: dateAt(10), price: 90 }, end: { date: dateAt(30), price: 100 }, extendRight: true },
  ],
};

const headAndShouldersGeometry: ChartPatternGeometry = {
  family: 'head-and-shoulders',
  pivotMarkers: [
    { id: 'ls', label: 'LS', kind: 'high', date: dateAt(4), price: 110 },
    { id: 'n1', label: 'N1', kind: 'low', date: dateAt(8), price: 100 },
    { id: 'h', label: 'H', kind: 'high', date: dateAt(12), price: 120 },
    { id: 'n2', label: 'N2', kind: 'low', date: dateAt(16), price: 100 },
    { id: 'rs', label: 'RS', kind: 'high', date: dateAt(20), price: 110 },
  ],
  trendLines: [
    { id: 'neck', role: 'neckline', start: { date: dateAt(8), price: 100 }, end: { date: dateAt(16), price: 100 } },
  ],
  targetProjection: {
    breakoutPrice: 100,
    targetPrice: 80,
    stopLossPrice: 112,
    patternHeight: 20,
    potentialGainPct: 20,
    riskRewardRatio: 1.6,
  },
};

const kinds = (drawings: ChartDrawing[]) => drawings.map((drawing) => drawing.kind);

describe('P3 pattern figures', () => {
  it('finds bar indexes on or after a date', () => {
    expect(findPatternBarIndex(bars, dateAt(3))).toBe(3);
    expect(findPatternBarIndex(bars, '2000-01-01')).toBe(0);
    expect(findPatternBarIndex(bars, '2999-01-01')).toBe(bars.length - 1);
    expect(findPatternBarIndex([], dateAt(3))).toBe(-1);
  });

  it('measures the pattern length from its start date, else from its geometry', () => {
    expect(resolvePatternLengthBars(bars, { date: dateAt(20), patternStartDate: dateAt(5), levels: [] })).toBe(16);
    expect(resolvePatternLengthBars(bars, { date: dateAt(30), levels: [], geometry: triangleGeometry })).toBe(21);
    expect(resolvePatternLengthBars(bars, { date: dateAt(30), levels: [] })).toBeNull();
  });

  it('builds list rows newest first with stage, quality, bars, breakout and target', () => {
    const episodes = [
      { id: 'a', scannerName: 'Rectangle', date: dateAt(20), patternStartDate: dateAt(5), direction: 'bullish' as const,
        score: 71.6, lifecycleStage: 'breakout' as const, levels: [{ label: 'Breakout', value: 108 }], geometry: rangeGeometry },
      { id: 'b', scannerName: 'Symmetrical Triangle', date: dateAt(30), direction: 'neutral' as const,
        levels: [], geometry: triangleGeometry },
    ];
    const rows = buildPatternListRows(episodes, bars);
    expect(rows.map((row) => row.id)).toEqual(['b', 'a']);
    expect(rows[1]).toMatchObject({ episodeIndex: 0, name: 'Rectangle', score: 72, bars: 16, breakout: [108], target: 121, lifecycleStage: 'breakout' });
    // A two-sided setup has both edges as triggers and no measured target.
    expect(rows[0]).toMatchObject({ episodeIndex: 1, score: null, bars: 21, target: null });
    expect(rows[0]!.breakout).toEqual([110, 100]);
  });
});

describe('P3 Keep as drawing', () => {
  const source = (geometry: ChartPatternGeometry, extra: Partial<KeptPatternSource> = {}): KeptPatternSource => ({
    scannerName: 'Pattern',
    date: dateAt(20),
    direction: 'bullish',
    levels: [],
    geometry,
    ...extra,
  });

  it('turns zones and lines into unlocked drawings with timestamps, a target ray and a label', () => {
    const drawings = buildKeptPatternDrawings(source(rangeGeometry, { scannerName: 'Rectangle' }), bars, { idSeed: 'one' });
    expect(kinds(drawings)).toEqual(['rect', 'trendline', 'horizontalRay', 'text']);
    expect(drawings.every((drawing) => drawing.locked === false)).toBe(true);
    expect(drawings.every((drawing) => drawing.id.startsWith(`${KEPT_PATTERN_DRAWING_ID_PREFIX}one:`))).toBe(true);
    const rect = drawings[0] as Extract<ChartDrawing, { kind: 'rect' }>;
    expect(rect).toMatchObject({ startIndex: 5, endIndex: 20, startPrice: 108, endPrice: 95, startTimestamp: bars[5]!.timestamp });
    const target = drawings[2] as Extract<ChartDrawing, { kind: 'horizontalRay' }>;
    expect(target).toMatchObject({ barIndex: 20, price: 121, anchorTimestamp: bars[20]!.timestamp });
    const label = drawings[3] as Extract<ChartDrawing, { kind: 'text' }>;
    expect(label).toMatchObject({ text: 'Rectangle', barIndex: 5 });
    // The resistance line already marks the breakout, so no separate breakout ray.
    expect(drawings.some((drawing) => drawing.id.endsWith(':breakout:up'))).toBe(false);
  });

  it('keeps triangle boundaries as a trend line and a ray plus breakout rays when no confirmation line exists', () => {
    const drawings = buildKeptPatternDrawings(source(triangleGeometry, { date: dateAt(30), direction: 'neutral' }), bars, { idSeed: 't' });
    expect(kinds(drawings)).toEqual(['trendline', 'ray', 'horizontalRay', 'horizontalRay', 'text']);
    expect(drawings.map((drawing) => drawing.id)).toContain(`${KEPT_PATTERN_DRAWING_ID_PREFIX}t:breakout:up`);
    expect(drawings.map((drawing) => drawing.id)).toContain(`${KEPT_PATTERN_DRAWING_ID_PREFIX}t:breakout:down`);
  });

  it('keeps a head-and-shoulders as the Head and Shoulders tool with its target and stop anchors', () => {
    const drawings = buildKeptPatternDrawings(source(headAndShouldersGeometry, { direction: 'bearish' }), bars, { idSeed: 'hs' });
    expect(kinds(drawings)).toEqual(['headAndShouldersPattern', 'text']);
    const shape = drawings[0] as Extract<ChartDrawing, { kind: 'headAndShouldersPattern' }>;
    expect(shape.anchors).toHaveLength(7);
    expect(shape.anchors.slice(0, 5).map((anchor) => anchor.barIndex)).toEqual([4, 8, 12, 16, 20]);
    expect(shape.anchors[5]).toMatchObject({ barIndex: 25, price: 80 });
    expect(shape.anchors[6]).toMatchObject({ barIndex: 25, price: 112 });
    expect(shape.locked).toBe(false);
  });

  it('gives each keep its own ids and returns nothing without bars or geometry', () => {
    const first = buildKeptPatternDrawings(source(rangeGeometry), bars, { idSeed: 'a' });
    const second = buildKeptPatternDrawings(source(rangeGeometry), bars, { idSeed: 'b' });
    expect(first.map((drawing) => drawing.id)).not.toEqual(second.map((drawing) => drawing.id));
    expect(buildKeptPatternDrawings(source(rangeGeometry), [], { idSeed: 'a' })).toEqual([]);
    expect(buildKeptPatternDrawings({ scannerName: 'Label only', date: dateAt(3), levels: [] }, bars, { idSeed: 'a' })).toEqual([]);
  });
});

function collectElements(node: ReactNode, predicate: (element: ReactElement<Record<string, any>>) => boolean): ReactElement<Record<string, any>>[] {
  const found: ReactElement<Record<string, any>>[] = [];
  const visit = (current: ReactNode) => {
    if (Array.isArray(current)) {
      current.forEach(visit);
      return;
    }
    if (!isValidElement(current)) return;
    const element = current as ReactElement<Record<string, any>>;
    if (predicate(element)) found.push(element);
    if (typeof element.type === 'function' && element.type === PatternListPanel) {
      visit(PatternListPanel(element.props as Parameters<typeof PatternListPanel>[0]));
    }
    visit(element.props.children);
  };
  visit(node);
  return found;
}

describe('P3 explorer List and Keep', () => {
  const instrument = { exchange: 'NSE', symbol: 'ABC' };
  const episodes: HistoricalPatternEpisode[] = [
    { id: 'e1', source: 'map', mapEntryId: 'm1', instrument, date: dateAt(20), scannerName: 'Rectangle', levels: [], score: 70 },
    { id: 'e2', source: 'map', mapEntryId: 'm2', instrument, date: dateAt(30), scannerName: 'Triangle', levels: [] },
  ];
  const rows = buildPatternListRows(episodes, bars);

  it('shows no List or Keep without the new props', () => {
    const markup = renderToStaticMarkup(
      createElement(HistoricalPatternExplorer, { episodes, activeIndex: 1, topOffset: 8, rightOffset: 70, onStep: vi.fn() }),
    );
    expect(markup).not.toContain('historical-pattern-explorer-keep');
    expect(markup).not.toContain('historical-pattern-explorer-list-toggle');
  });

  it('renders the list newest first, marks the active row and wires Keep, List and row clicks', () => {
    const onKeep = vi.fn();
    const onToggleList = vi.fn();
    const onSelectEpisode = vi.fn();
    const props = {
      episodes, activeIndex: 0, topOffset: 8, rightOffset: 70, onStep: vi.fn(),
      listOpen: true, listRows: rows, onKeep, onToggleList, onSelectEpisode,
    };
    const markup = renderToStaticMarkup(createElement(HistoricalPatternExplorer, props));
    expect(markup).toContain('data-testid="historical-pattern-list"');
    expect(markup.indexOf('Triangle')).toBeLessThan(markup.lastIndexOf('Rectangle'));
    expect(markup).toContain('aria-expanded="true"');

    const element = HistoricalPatternExplorer(props);
    const stopPropagation = vi.fn();
    const keep = collectElements(element, (el) => el.props['data-testid'] === 'historical-pattern-explorer-keep')[0]!;
    keep.props.onClick({ stopPropagation });
    expect(onKeep).toHaveBeenLastCalledWith(0);
    const toggle = collectElements(element, (el) => el.props['data-testid'] === 'historical-pattern-explorer-list-toggle')[0]!;
    toggle.props.onClick({ stopPropagation });
    expect(onToggleList).toHaveBeenCalledOnce();

    const tableRows = collectElements(element, (el) => el.props['data-testid'] === 'historical-pattern-list-row');
    expect(tableRows.map((row) => row.props['data-active'])).toEqual([undefined, 'true']);
    tableRows[0]!.props.onClick({ stopPropagation });
    expect(onSelectEpisode).toHaveBeenLastCalledWith(1);
    const rowKeep = collectElements(element, (el) => el.props['data-testid'] === 'historical-pattern-list-keep')[0]!;
    rowKeep.props.onClick({ stopPropagation });
    expect(onKeep).toHaveBeenLastCalledWith(1);
  });

  it('wires the list and Keep into ChartCanvas without changing the overlay builder', () => {
    const canvas = readFileSync(resolve(process.cwd(), 'src/components/ChartCanvas.tsx'), 'utf8');
    expect(canvas).toContain('onKeep={handleKeepPattern}');
    expect(canvas).toContain('onSelectEpisode={showExplorerEpisode}');
    expect(canvas).toContain('buildKeptPatternDrawings(overlay, bars, {');
    expect(canvas).toContain('scannerChartOverlay.id === keptScannerOverlayId');
    expect(canvas).toContain("addToast(`${scannerChartOverlay.scannerName} added as editable drawings.`, 'success', 'Scanner');");
  });
});
