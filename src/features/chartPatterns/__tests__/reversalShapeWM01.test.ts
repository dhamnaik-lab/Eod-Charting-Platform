import { describe, expect, it } from 'vitest';
import { loadSourceFunctions } from '@/components/__tests__/scannerDrawingTestHarness';
import { chartPatternScannerDefinitions, runChartPatternScanner } from '@/features/chartPatterns';
import { buildKeptPatternDrawings, buildReversalShapeAnchors } from '@/features/chartPatterns/patternToDrawings';
import * as patternGeometry from '@/engine/DrawingPatternGeometry';
import type { ChartDrawing, OHLCBar } from '@/engine/types';
import type { ChartPatternGeometry } from '@/features/chartPatterns/types';
import type { EodBar } from '@/features/scanner/types';
import tcsDailyBars from '@/features/chartPatterns/fixtures/tcsDailyMED02.v1.json';

// WM01: Double / Triple Tops and Bottoms draw as a filled W / M
// (start → pivot → peak → pivot (→ peak → pivot) → end) on the overlay and as a kept drawing.

const canvas = loadSourceFunctions('src/components/ChartCanvas.tsx', [
  'geometryToMultiAnchorDrawing', 'buildScannerOverlayDrawings', 'findScannerGeometryPointIndex',
  'findBarIndexOnOrAfter', 'isFinitePrice', 'getScannerOverlayColor',
]);

const dateAt = (index: number) => new Date(Date.UTC(2028, 0, 1 + index)).toISOString().slice(0, 10);

function barsFromCloses(closes: number[], mirror = false): OHLCBar[] {
  return closes.map((raw, index) => {
    const close = mirror ? 200 - raw : raw;
    return {
      date: dateAt(index),
      timestamp: Date.UTC(2028, 0, 1 + index),
      open: close,
      high: close + 1,
      low: close - 1,
      close,
      volume: 1000,
    };
  });
}

// VS3: the start is the highest high in the half pivot gap before L1 (bars 4-7 here).
// L1 at 8 (low 89), peak at 12 (high 109), L2 at 16 (low 90), first close above 109 at 21.
const DOUBLE_CLOSES = [110, 115, 120, 116, 110, 104, 98, 94, 90, 94, 99, 104, 108, 104, 99, 94, 91, 95, 100, 104, 107, 111, 113, 112];
// Adds a second peak at 20 (high 107) and L3 at 24 (low 90); first close above 109 at 28.
const TRIPLE_CLOSES = [110, 115, 120, 116, 110, 104, 98, 94, 90, 94, 99, 104, 108, 104, 99, 94, 91, 95, 100, 104, 106, 102, 97, 93, 91, 96, 101, 105, 110, 112];

function reversalGeometry(
  family: 'double-top-bottom' | 'triple-top-bottom',
  kind: 'low' | 'high',
  pivots: Array<[number, number]>,
  neckline: number,
  endIndex: number,
): ChartPatternGeometry {
  const letter = kind === 'low' ? 'L' : 'H';
  return {
    family,
    zones: [{
      id: 'reversal-base', role: 'base', startDate: dateAt(pivots[0]![0]), endDate: dateAt(pivots[pivots.length - 1]![0]),
      low: Math.min(neckline, ...pivots.map(([, p]) => p)), high: Math.max(neckline, ...pivots.map(([, p]) => p)), fillOpacity: 0.08,
    }],
    pivotMarkers: pivots.map(([index, price], i) => ({
      id: `pivot-${i + 1}`, label: `${letter}${i + 1}`, kind, index, date: dateAt(index), price,
    })),
    trendLines: [{
      id: 'confirmation-level', label: kind === 'low' ? 'Neckline' : 'Support', role: kind === 'low' ? 'neckline' : 'support',
      start: { date: dateAt(pivots[0]![0]), price: neckline }, end: { date: dateAt(endIndex), price: neckline }, extendRight: true,
    }],
    labels: [{ id: 'pattern', text: 'Double Bottom', point: { date: dateAt(endIndex), price: neckline } }],
  };
}

const simple = (anchors: Array<{ barIndex: number; price: number }>) => anchors.map((a) => [a.barIndex, a.price]);
const instrument = { exchange: 'NSE', symbol: 'WM' };
const overlayOf = (geometry: ChartPatternGeometry, date: string, direction: 'bullish' | 'bearish' = 'bullish') => ({
  id: 'wm01', instrument, date, scannerName: 'Double Bottom', direction, levels: [], geometry,
});

describe('WM01: filled W / M for Double and Triple Tops and Bottoms', () => {
  const bars = barsFromCloses(DOUBLE_CLOSES);
  const wGeometry = reversalGeometry('double-top-bottom', 'low', [[8, 89], [16, 90]], 109, 23);

  it('places start, L1, the peak, L2 and the breakout for a Double Bottom', () => {
    const shape = buildReversalShapeAnchors(bars, wGeometry, dateAt(23));
    expect(shape?.kind).toBe('doubleTopBottomPattern');
    expect(simple(shape!.anchors)).toEqual([[4, 111], [8, 89], [12, 109], [16, 90], [21, 109]]);
  });

  it('ends a developing W at the detection bar close', () => {
    const shape = buildReversalShapeAnchors(bars, wGeometry, dateAt(20));
    expect(simple(shape!.anchors)).toEqual([[4, 111], [8, 89], [12, 109], [16, 90], [20, 107]]);
  });

  it('mirrors into an M for a Double Top', () => {
    const mBars = barsFromCloses(DOUBLE_CLOSES, true);
    const mGeometry = reversalGeometry('double-top-bottom', 'high', [[8, 111], [16, 110]], 91, 23);
    const shape = buildReversalShapeAnchors(mBars, mGeometry, dateAt(23));
    expect(simple(shape!.anchors)).toEqual([[4, 89], [8, 111], [12, 91], [16, 110], [21, 91]]);
  });

  it('uses seven anchors for a Triple Bottom', () => {
    const tBars = barsFromCloses(TRIPLE_CLOSES);
    const tGeometry = reversalGeometry('triple-top-bottom', 'low', [[8, 89], [16, 90], [24, 90]], 109, 29);
    const shape = buildReversalShapeAnchors(tBars, tGeometry, dateAt(29));
    expect(shape?.kind).toBe('tripleTopBottomPattern');
    expect(simple(shape!.anchors)).toEqual([[4, 111], [8, 89], [12, 109], [16, 90], [20, 107], [24, 90], [28, 109]]);
    const drawing = canvas.geometryToMultiAnchorDrawing(overlayOf(tGeometry, dateAt(29)), tBars, '#fff', true);
    expect(drawing.kind).toBe('tripleTopBottomPattern');
    expect(simple(drawing.anchors)).toEqual(simple(shape!.anchors));
  });

  it('falls back to the generic drawing when the pivots are out of order or missing', () => {
    const swapped = reversalGeometry('double-top-bottom', 'low', [[16, 90], [8, 89]], 109, 23);
    expect(buildReversalShapeAnchors(bars, swapped, dateAt(23))).toBeNull();
    expect(canvas.geometryToMultiAnchorDrawing(overlayOf(swapped, dateAt(23)), bars, '#fff', true)).toBeNull();
    const noMarkers = { ...wGeometry, pivotMarkers: undefined };
    expect(buildReversalShapeAnchors(bars, noMarkers, dateAt(23))).toBeNull();
    expect(canvas.geometryToMultiAnchorDrawing(overlayOf(noMarkers, dateAt(23)), bars, '#fff', true)).toBeNull();
  });

  it('draws the overlay as the W instead of the base box, with the same anchors as Keep as drawing', () => {
    const drawings = canvas.buildScannerOverlayDrawings(overlayOf(wGeometry, dateAt(23)), instrument, bars) as ChartDrawing[];
    expect(drawings.some((d) => d.kind === 'rect')).toBe(false);
    const shape = drawings.find((d) => d.kind === 'doubleTopBottomPattern') as Extract<ChartDrawing, { kind: 'doubleTopBottomPattern' }>;
    expect(shape).toBeTruthy();
    expect(shape.id).toBe('scanner-overlay:wm01:reversalShape');
    expect(simple(shape.anchors)).toEqual(simple(buildReversalShapeAnchors(bars, wGeometry, dateAt(23))!.anchors));
  });

  it('locks every drawing of the live overlay, so the mouse cannot move it (plan step 0.5)', () => {
    const drawings = canvas.buildScannerOverlayDrawings(overlayOf(wGeometry, dateAt(23)), instrument, bars) as ChartDrawing[];
    expect(drawings.length).toBeGreaterThan(0);
    expect(drawings.every((drawing) => drawing.locked === true && drawing.id.startsWith('scanner-overlay:'))).toBe(true);
  });

  it('keeps the W as one editable drawing with its label, and no box', () => {
    const kept = buildKeptPatternDrawings(
      { date: dateAt(23), direction: 'bullish', levels: [{ label: 'Neckline', value: 109 }], geometry: wGeometry, scannerName: 'Double Bottom' },
      bars,
      { idSeed: 'wm01' },
    );
    expect(kept.some((d) => d.kind === 'rect')).toBe(false);
    const shape = kept.find((d) => d.kind === 'doubleTopBottomPattern') as Extract<ChartDrawing, { kind: 'doubleTopBottomPattern' }>;
    expect(shape.locked).toBe(false);
    expect(shape.anchors[0]).toEqual({ barIndex: 4, price: 111, timestamp: bars[4]!.timestamp });
    expect(kept.some((d) => d.kind === 'text')).toBe(true);
    expect(kept.some((d) => d.id.includes(':breakout:'))).toBe(false);
  });

  it('draws the TCS daily W of 1 Jul and 29 Sep 2026 from the 2 Jun high to the 21 Oct breakout (real NSE bars)', () => {
    const eodBars = tcsDailyBars as EodBar[];
    const definition = chartPatternScannerDefinitions.find((entry) => entry.id === 'chart_double_bottom')!;
    const result = runChartPatternScanner(
      { symbol: 'TCS', exchange: 'NSE', instrument: { exchange: 'NSE', symbol: 'TCS' }, bars: eodBars },
      definition,
    );
    const geometry = result!.chartPattern!.geometry!;
    const chartBars: OHLCBar[] = eodBars.map((bar, index) => ({ ...bar, timestamp: index }));
    const detectionDate = chartBars[chartBars.length - 1]!.date;
    const shape = buildReversalShapeAnchors(chartBars, geometry, detectionDate);
    expect(shape!.anchors.map((a) => chartBars[a.barIndex]!.date)).toEqual([
      '2026-06-02', '2026-07-01', '2026-07-30', '2026-09-29', '2026-10-21',
    ]);
    expect(shape!.anchors[0]!.price).toBe(2457.4);
    expect(shape!.anchors[2]!.price).toBe(2495);
    expect(shape!.anchors[4]!.price).toBe(2495);
    const drawing = canvas.geometryToMultiAnchorDrawing(overlayOf(geometry, detectionDate), chartBars, '#fff', true);
    expect(simple(drawing.anchors)).toEqual(simple(shape!.anchors));
  });

  it('renders the filled W with L1 / N / L2 badges and a neckline from the peak to the end', () => {
    const badges: string[] = [];
    const segments: Array<{ start: { x: number; y: number }; end: { x: number; y: number } }> = [];
    let fills = 0;
    const fillAlphas: number[] = [];
    const renderer = loadSourceFunctions('src/engine/Renderer.ts', ['drawReversalShapePattern', 'fillPatternArea', 'toMultiAnchorPixels'], {
      ...patternGeometry,
      resolveDrawingLinePresentationForSlot: () => ({ color: '#0f0' }),
      resolveDrawingFillPresentationForSlot: () => ({ visible: true, opacity: 0.1, color: 'rgba(0,255,0,0.1)' }),
      strokeDrawingPathWithPresentation: (_ctx: unknown, _style: unknown, build: () => void) => build(),
      strokeDrawingSegmentWithPresentation: (_ctx: unknown, segment: (typeof segments)[number]) => segments.push(segment),
      drawPatternPointBadge: (_ctx: unknown, _point: unknown, label: string) => badges.push(label),
      drawMultiAnchorHandles: () => {},
    });
    const ctx = { fillStyle: '', save() {}, restore() {}, beginPath() {}, closePath() {}, fill() { fills += 1; fillAlphas.push(this.globalAlpha); }, moveTo() {}, lineTo() {}, globalAlpha: 1 };
    const anchors = [{ barIndex: 2, price: 121 }, { barIndex: 8, price: 89 }, { barIndex: 12, price: 109 }, { barIndex: 16, price: 90 }, { barIndex: 21, price: 109 }];
    renderer.drawReversalShapePattern(ctx, { kind: 'doubleTopBottomPattern', anchors }, { toPixel: (n: number) => n * 10 }, { toPixel: (n: number) => 300 - n }, false);
    expect(fills).toBe(1);
    // VS3: the fill is drawn at its opacity, and the alpha is restored afterwards.
    expect(fillAlphas).toEqual([0.1]);
    expect(ctx.globalAlpha).toBe(1);
    expect(badges).toEqual(['L1', 'N', 'L2']);
    expect(segments).toEqual([{ start: { x: 120, y: 191 }, end: { x: 210, y: 191 } }]);

    badges.length = 0;
    const mAnchors = anchors.map((a) => ({ ...a, price: 200 - a.price }));
    renderer.drawReversalShapePattern(ctx, { kind: 'doubleTopBottomPattern', anchors: mAnchors }, { toPixel: (n: number) => n * 10 }, { toPixel: (n: number) => 300 - n }, false);
    expect(badges).toEqual(['H1', 'N', 'H2']);
  });
});
