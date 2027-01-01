import { describe, expect, it } from 'vitest';
import { loadSourceFunctions } from './scannerDrawingTestHarness';
import { chartPatternScannerDefinitions, runChartPatternScanner } from '@/features/chartPatterns';
import { rayToPaneEdge } from '@/engine/DrawingGeometry';
import { buildScaleX, buildScaleY } from '@/engine/ScaleManager';
import { getDrawingStyleSchema, resolveDrawingFillPresentationForSlot, resolveOwnLine } from '@/engine/DrawingStyleSchema';
import { showsAnchorGuide } from '@/engine/Renderer';
import {
  resolveMeasuredMoveTarget,
  resolvePatternTriggers,
  shouldDrawPatternZone,
} from '@/features/chartPatterns/overlayLevels';
import {
  DARK_PATTERN_OVERLAY_PALETTE,
  LIGHT_PATTERN_OVERLAY_PALETTE,
} from '@/features/chartPatterns/overlayPalette';

const canvas = loadSourceFunctions('src/components/ChartCanvas.tsx', [
  'geometryToMultiAnchorDrawing', 'buildScannerOverlayDrawings', 'buildScannerPatternMapGeometryDrawings',
  'findScannerGeometryPointIndex', 'findBarIndexOnOrAfter', 'isFinitePrice', 'getScannerOverlayColor',
]);
/** What the drawing functions of the renderer use to stroke and fill a tool with one line. */
const OWN_STYLE = ['strokeOwnLine', 'fillOwnArea', 'traceSegments', 'traceBox'];
const styles = { getDrawingStyleSchema, resolveDrawingFillPresentationForSlot, resolveOwnLine, showsAnchorGuide, sharpSegment: (_ctx: unknown, segment: unknown) => segment };
const instrument = { exchange: 'NSE', symbol: 'ABC' };
const bars = Array.from({ length: 25 }, (_, index) => ({
  date: `2028-06-${String(index + 1).padStart(2, '0')}`,
  open: 100, high: 120, low: 90, close: 105, volume: 100000,
}));
const point = (index: number, price: number) => ({ date: bars[index].date, price });
const overlay = (geometry: unknown) => ({
  id: 'regression', instrument, date: bars[20].date, scannerName: 'Fixture',
  direction: 'bullish', levels: [], geometry,
});

describe('scanner geometry conversion', () => {
  it.each(['top', 'bottom'])('uses the detector turning points for %s H&S', (kind) => {
    const prices = [
      [88,92,86,90],[90,96,88,94],[94,104,92,101],[101,110,99,106],
      [105,108,96,98],[98,103,92,95],[96,112,95,110],[110,124,108,120],
      [118,121,104,106],[106,111,94,96],[98,108,96,106],[106,112,102,108],
      [104,108,98,100],[100,104,96,98],[98,101,93,95],[94,98,89,91],
    ];
    const input = prices.map(([open, high, low, close], index) => ({
      ...bars[index], symbol: 'ABC',
      ...(kind === 'top' ? { open, high, low, close } : { open: 220-open, high: 220-low, low: 220-high, close: 220-close }),
    }));
    const id = kind === 'top' ? 'chart_head_shoulders' : 'chart_inverse_head_shoulders';
    const result = runChartPatternScanner({ ...instrument, instrument, bars: input }, chartPatternScannerDefinitions.find(d => d.id === id)!);
    expect(result?.matched).toBe(true);
    const geometry = result!.chartPattern!.geometry!;
    const fixture = { ...overlay(geometry), date: result!.date };
    const drawing = canvas.geometryToMultiAnchorDrawing(fixture, input, '#fff', true);
    expect(drawing.anchors.map((anchor: { barIndex: number }) => anchor.barIndex)).toEqual([3,5,7,9,11]);
    expect(drawing.anchors.map((anchor: { price: number }) => anchor.price)).toEqual(
      [110,92,124,94,112].map(price => kind === 'top' ? price : 220-price),
    );
    expect(geometry.trendLines?.[0]).toMatchObject({
      start: { date: bars[5].date, price: kind === 'top' ? 92 : 128 },
      end: { date: bars[9].date, price: kind === 'top' ? 94 : 126 },
    });
  });

  it('falls back to supplied lines when H&S has no explicit trough anchors', () => {
    const fixture = overlay({ family: 'head-and-shoulders', pivotMarkers: [
      { label: 'LS', ...point(3,110) }, { label: 'H', ...point(7,124) }, { label: 'RS', ...point(11,112) },
    ], trendLines: [{ id:'neck', role:'neckline', start:point(3,97), end:point(15,97), extendRight:true }] });
    expect(canvas.geometryToMultiAnchorDrawing(fixture, bars, '#fff', true)).toBeNull();
    expect(canvas.buildScannerOverlayDrawings(fixture, instrument, bars)).toContainEqual(expect.objectContaining({ kind:'ray', startIndex:3, endIndex:15 }));
  });
  it.each([
    ['symmetrical triangle', 'triangle', 'upper', 'lower', 120, 108, 90, 103],
    ['ascending triangle', 'triangle', 'resistance', 'lower', 120, 120, 90, 103],
    ['descending triangle', 'triangle', 'upper', 'support', 120, 108, 90, 90],
    ['falling wedge', 'wedge', 'upper', 'lower', 120, 108, 105, 100],
    ['rising wedge', 'wedge', 'upper', 'lower', 110, 120, 90, 115],
  ])('preserves both independent %s boundaries', (_name, family, upperRole, lowerRole, u1, u2, l1, l2) => {
    const geometry = { family, trendLines: [
      { id: 'upper', role: upperRole, start: point(1, Number(u1)), end: point(13, Number(u2)), extendRight: true },
      { id: 'lower', role: lowerRole, start: point(4, Number(l1)), end: point(17, Number(l2)), extendRight: true },
    ] };
    const drawings = canvas.buildScannerOverlayDrawings(overlay(geometry), instrument, bars);
    const boundaries = drawings.filter((drawing: { kind: string }) => drawing.kind === 'ray');
    expect(boundaries).toMatchObject([
      { startIndex: 1, startPrice: u1, endIndex: 13, endPrice: u2, locked: true },
      { startIndex: 4, startPrice: l1, endIndex: 17, endPrice: l2, locked: true },
    ]);
    expect(drawings.some((drawing: { kind: string }) => drawing.kind === 'triangle')).toBe(false);
  });

  it('preserves finite segments, generic fallback and instrument isolation', () => {
    const fixture = overlay({ family: 'generic', trendLines: [
      { id: 'line', role: 'generic', start: point(2, 100), end: point(8, 105), extendRight: false },
    ] });
    expect(canvas.buildScannerOverlayDrawings(fixture, instrument, bars)).toContainEqual(expect.objectContaining({
      kind: 'trendline', startIndex: 2, endIndex: 8, startPrice: 100, endPrice: 105,
    }));
    expect(canvas.buildScannerOverlayDrawings(fixture, { exchange: 'BSE', symbol: 'ABC' }, bars)).toEqual([]);
  });

  it('emits shaded consolidation bounding zones, horizontal pivot lines, and breakout markers', () => {
    // OV-1: the box is kept where it matches the shape (flat boundaries); the sloped-flag
    // case that used to carry this assertion is covered in the OV-1 block below.
    const fixture = {
      ...overlay({
        family: 'range',
        zones: [{ id: 'consolidation-zone', label: 'Range base', role: 'base', startDate: bars[5].date, endDate: bars[12].date, low: 98, high: 112 }],
        trendLines: [
          { id: 'upper', role: 'upper', start: point(5, 112), end: point(12, 112), extendRight: true },
          { id: 'lower', role: 'lower', start: point(5, 98), end: point(12, 98), extendRight: true },
        ],
      }),
      levels: [{ label: 'Breakout', value: 112 }],
    };
    const drawings = canvas.buildScannerOverlayDrawings(fixture, instrument, bars);
    const zoneRect = drawings.find((d: { kind: string }) => d.kind === 'rect');
    expect(zoneRect).toMatchObject({
      kind: 'rect',
      startIndex: 5,
      endIndex: 12,
      startPrice: 112,
      endPrice: 98,
      presentation: { fills: { body: { visible: true, opacity: 0.12 } } },
    });
    expect(drawings).toContainEqual(expect.objectContaining({
      id: 'scanner-overlay:regression:level:0',
      kind: 'ray',
      startPrice: 112,
      endPrice: 112,
      lineStyle: 'dashed',
    }));
    expect(drawings).toContainEqual(expect.objectContaining({
      id: 'scanner-overlay:regression:breakout-marker',
      kind: 'arrowUp',
      barIndex: 20,
    }));

    const filledRects: number[][] = [];
    const renderer = loadSourceFunctions('src/engine/Renderer.ts', ['drawRectangle', ...OWN_STYLE], {
      ...styles, drawAnchorHandle: () => {},
    });
    let path: number[] = [];
    const ctx = {
      fillStyle: '', globalAlpha: 1,
      save() {}, restore() {}, beginPath() {}, stroke() {},
      rect(x: number, y: number, w: number, h: number) { path = [x, y, w, h]; },
      fill() { filledRects.push([...path, ctx.globalAlpha]); },
    };
    renderer.drawRectangle(ctx, zoneRect, { toPixel: (n: number) => n * 10 }, { toPixel: (n: number) => 200 - n }, false);
    expect(filledRects).toEqual([[50, 88, 70, 14, 0.12]]);

    const reversalWithConfirmationLine = {
      ...overlay({
        family: 'triple-top-bottom',
        trendLines: [
          { id: 'confirmation-level', role: 'support', start: point(3, 95), end: point(20, 95), extendRight: true },
        ],
      }),
      levels: [
        { label: 'Breakout', value: 95 },
        { label: 'Support', value: 95 },
        { label: 'Resistance', value: 112 },
      ],
    };
    const reversalDrawings = canvas.buildScannerOverlayDrawings(reversalWithConfirmationLine, instrument, bars);
    expect(reversalDrawings.some((d: { id: string }) => d.id.includes(':level:'))).toBe(false);
  });

  it('keeps the manual three-anchor triangle renderer contract unchanged', () => {
    const paths: number[][] = [];
    const renderer = loadSourceFunctions('src/engine/Renderer.ts', ['drawTriangle', 'toMultiAnchorPixels', ...OWN_STYLE], {
      ...styles, drawMultiAnchorHandles: () => {},
    });
    const ctx = { save() {}, restore() {}, beginPath() {}, closePath() {}, fill() {}, stroke() {},
      moveTo(x: number, y: number) { paths.push([x, y]); }, lineTo(x: number, y: number) { paths.push([x, y]); } };
    renderer.drawTriangle(ctx, { kind: 'triangle', anchors: [
      { barIndex: 1, price: 120 }, { barIndex: 13, price: 108 }, { barIndex: 4, price: 90 },
    ] }, { toPixel: (n: number) => n * 2 }, { toPixel: (n: number) => n * 3 }, false);
    expect(paths).toEqual([[2, 360], [26, 324], [8, 270]]);
  });

  it.each([false, true])('keeps boundary rays on their two touches across pan/zoom (log=%s)', (logScale) => {
    const fixture = overlay({ family:'triangle', trendLines:[
      { id:'u', role:'upper', start:point(1,120), end:point(13,108), extendRight:true },
      { id:'l', role:'lower', start:point(4,90), end:point(17,103), extendRight:true },
    ] });
    const boundaries = canvas.buildScannerOverlayDrawings(fixture, instrument, bars).filter((d: { kind:string }) => d.kind === 'ray');
    const renderer = loadSourceFunctions('src/engine/Renderer.ts', ['drawRay', 'drawAnchorHandle', ...OWN_STYLE], { ...styles, rayToPaneEdge });
    for (const [startIndex, endIndex, width] of [[0, 25, 800], [5, 20, 1000]] as const) {
      const viewport = { startIndex, endIndex };
      const x = buildScaleX(viewport, width);
      const y = buildScaleY(bars.map((bar, i) => ({ ...bar, timestamp:Date.UTC(2028,5,i+1) })), 0, 24, 400, 0, 0, [], { min:80, max:130 }, logScale);
      boundaries.forEach((drawing: any) => {
        const path: number[][] = [];
        const ctx = { save() {}, restore() {}, beginPath() {}, stroke() {}, setLineDash() {}, arc() {}, fill() {},
          moveTo(px:number, py:number) { path.push([px,py]); }, lineTo(px:number, py:number) { path.push([px,py]); } };
        renderer.drawRay(ctx, drawing, x, y, width, false);
        const [[startX, startY], [edgeX, edgeY]] = path;
        expect([startX, startY, edgeX]).toEqual([x.toPixel(drawing.startIndex), y.toPixel(drawing.startPrice), width]);
        const part = (x.toPixel(drawing.endIndex) - startX) / (edgeX - startX);
        expect(startY + (edgeY - startY) * part).toBeCloseTo(y.toPixel(drawing.endPrice), 6);
      });
    }
  });

  it('keeps the target and the stop of a pattern on the newest bar level, where both points of the ray are one', () => {
    const last = { ...overlay({ family: 'triangle', targetProjection: { targetPrice: 115, stopLossPrice: 95 } }), date: bars[24].date };
    const rays = canvas.buildScannerOverlayDrawings(last, instrument, bars).filter((d: { id: string }) => /(target|stop)-price$/.test(d.id));
    expect(rays.map((ray: { startIndex: number; endIndex: number }) => [ray.startIndex, ray.endIndex])).toEqual([[24, 24], [24, 24]]);
    const renderer = loadSourceFunctions('src/engine/Renderer.ts', ['drawRay', 'drawAnchorHandle', ...OWN_STYLE], { ...styles, rayToPaneEdge });
    const x = buildScaleX({ startIndex: 0, endIndex: 30 }, 800);
    const y = buildScaleY([], 0, 24, 400, 0, 0, [], { min: 80, max: 130 });
    for (const ray of rays) {
      const path: number[][] = [];
      const point = (px: number, py: number) => { path.push([px, py]); };
      renderer.drawRay({ save() {}, restore() {}, beginPath() {}, stroke() {}, setLineDash() {}, arc() {}, fill() {}, moveTo: point, lineTo: point }, ray, x, y, 800, false);
      expect(path).toEqual([[x.toPixel(24), y.toPixel(ray.startPrice)], [800, y.toPixel(ray.startPrice)]]);
    }
  });

  it('keeps historical Pattern Map geometry visible whenever any part of its span intersects the viewport (ACP-01)', () => {
    const entry = {
      id: 'scanner-map:NSE:ABC:chart_ascending_triangle:2028-06-11:2028-06-03',
      resultKey: 'NSE:ABC:chart_ascending_triangle:2028-06-11:2028-06-03',
      instrument,
      date: bars[10].date,
      patternStartDate: bars[2].date,
      scannerName: 'Ascending Triangle',
      scannerId: 'chart_ascending_triangle',
      direction: 'bullish',
      score: 76,
      levels: [],
      geometry: {
        family: 'triangle',
        trendLines: [
          { id: 'upper', role: 'resistance', start: point(2, 118), end: point(10, 118), extendRight: false },
          { id: 'lower', role: 'lower', start: point(2, 95), end: point(10, 112), extendRight: false },
        ],
      },
      editable: false,
      family: 'continuation',
      priority: 1,
      status: 'confirmed',
    };

    // Start visible while final bar (index 10) is off-screen to the right
    expect(canvas.buildScannerPatternMapGeometryDrawings([entry], instrument, bars, { startIndex: 0, endIndex: 5 }).length).toBeGreaterThan(0);
    // Middle of structure visible while both endpoints are outside viewport
    expect(canvas.buildScannerPatternMapGeometryDrawings([entry], instrument, bars, { startIndex: 4, endIndex: 7 }).length).toBeGreaterThan(0);
    // Completely off-screen to the left
    expect(canvas.buildScannerPatternMapGeometryDrawings([entry], instrument, bars, { startIndex: 12, endIndex: 24 })).toEqual([]);
  });

  it('styles developing patterns dashed, active breakouts solid, and terminal historical outcomes muted (ACP-05B2)', () => {
    const baseGeometry = {
      family: 'triangle',
      trendLines: [
        { id: 'upper', role: 'resistance', start: point(2, 118), end: point(18, 118), extendRight: false },
        { id: 'lower', role: 'lower', start: point(2, 95), end: point(18, 114), extendRight: false },
      ],
      labels: [{ id: 'pattern', text: 'Ascending Triangle', point: point(18, 118) }],
    };

    // 1. Near-Breakout / Developing -> dashed boundaries, stage+distance badge, no premature breakout arrow
    const nearDrawings = canvas.buildScannerOverlayDrawings(
      {
        ...overlay(baseGeometry),
        lifecycleStage: 'near-breakout',
        breakoutDistancePct: 1.4,
        levels: [{ label: 'Breakout', value: 118 }],
      },
      instrument,
      bars,
    );
    const nearLines = nearDrawings.filter((d: { kind: string }) => d.kind === 'trendline');
    expect(nearLines.every((l: { lineStyle: string; lineWidth: number; color: string }) =>
      l.lineStyle === 'dashed' && l.lineWidth === 1.4 && l.color === '#20d18b',
    )).toBe(true);
    expect(nearDrawings.find((d: { id: string }) => d.id.includes(':geometry-label:pattern'))?.text)
      .toBe('Ascending Triangle [Near Breakout · 1.4%]');
    expect(nearDrawings.some((d: { id: string }) => d.id.includes(':breakout-marker'))).toBe(false);

    // 2. Active Retest -> solid crisp direction stroke with [Retest] badge
    const retestDrawings = canvas.buildScannerOverlayDrawings(
      { ...overlay(baseGeometry), lifecycleStage: 'retest' },
      instrument,
      bars,
    );
    expect(retestDrawings.filter((d: { kind: string }) => d.kind === 'trendline').every(
      (l: { lineStyle: string; lineWidth: number; color: string }) =>
        l.lineStyle === 'solid' && l.lineWidth === 1.5 && l.color === '#20d18b',
    )).toBe(true);
    expect(retestDrawings.find((d: { id: string }) => d.id.includes(':geometry-label:pattern'))?.text)
      .toBe('Ascending Triangle [Retest]');

    // 3. Target Reached -> muted emerald color & thinner 1.2 stroke
    const targetDrawings = canvas.buildScannerOverlayDrawings(
      { ...overlay(baseGeometry), lifecycleStage: 'target-reached' },
      instrument,
      bars,
    );
    expect(targetDrawings.filter((d: { kind: string }) => d.kind === 'trendline').every(
      (l: { lineStyle: string; lineWidth: number; color: string }) =>
        l.lineStyle === 'solid' && l.lineWidth === 1.2 && l.color === '#5a9e82',
    )).toBe(true);
    expect(targetDrawings.find((d: { id: string }) => d.id.includes(':geometry-label:pattern'))?.text)
      .toBe('Ascending Triangle [Target Reached]');

    // 4. Failed -> muted rose color & dotted 1.2 stroke, forwarded through Pattern Map entries too
    const failedEntry = {
      id: 'scanner-map:NSE:ABC:chart_ascending_triangle:2028-06-19:2028-06-03',
      resultKey: 'NSE:ABC:chart_ascending_triangle:2028-06-19:2028-06-03',
      instrument,
      date: bars[18].date,
      patternStartDate: bars[2].date,
      scannerName: 'Ascending Triangle',
      scannerId: 'chart_ascending_triangle',
      direction: 'bullish',
      score: 76,
      lifecycleStage: 'failed',
      levels: [],
      geometry: baseGeometry,
      editable: false,
      family: 'continuation',
      priority: 1,
      status: 'confirmed',
    };
    const failedMapDrawings = canvas.buildScannerPatternMapGeometryDrawings(
      [failedEntry],
      instrument,
      bars,
      { startIndex: 0, endIndex: 24 },
    );
    expect(failedMapDrawings.filter((d: { kind: string }) => d.kind === 'trendline').every(
      (l: { lineStyle: string; lineWidth: number; color: string }) =>
        l.lineStyle === 'dotted' && l.lineWidth === 1.2 && l.color === '#a8646a',
    )).toBe(true);
    // OV-1: the pattern label ends with the entry's quality score.
    expect(failedMapDrawings.find((d: { id: string }) => d.id.includes(':geometry-label:pattern'))?.text)
      .toBe('Ascending Triangle [Failed] · Q76');
  });
});

describe('OV-1: de-cluttered labels, shape-true boxes, and developing trigger / target', () => {
  type Drawing = { id: string; kind: string; text?: string; barIndex?: number; price?: number;
    startIndex?: number; startPrice?: number; endIndex?: number; endPrice?: number };
  const indexOf = (date: string) => bars.findIndex((bar) => bar.date === date);

  // Converging coil: upper 118 -> 112 and lower 92 -> 98 over bars 2..14, so at the
  // detection bar (20) the extrapolated edges are 109 and 101; the close is 105.
  const coilGeometry = {
    family: 'coil',
    trendLines: [
      { id: 'upper-boundary', label: 'Coil upper boundary', role: 'upper', start: point(2, 118), end: point(14, 112), extendRight: true },
      { id: 'lower-boundary', label: 'Coil lower boundary', role: 'lower', start: point(2, 92), end: point(14, 98), extendRight: true },
    ],
    zones: [{ id: 'coil-base', label: 'Contracting range', role: 'base', startDate: bars[2].date, endDate: bars[14].date, low: 92, high: 118 }],
    labels: [{ id: 'pattern', text: 'Coil / Volatility Squeeze', point: point(20, 105) }],
  };
  const coilOverlay = {
    ...overlay(coilGeometry),
    direction: 'neutral',
    score: 76,
    lifecycleStage: 'developing',
    breakoutDistancePct: 4.2,
  };

  const triangleGeometry = {
    family: 'triangle',
    trendLines: [
      { id: 'upper', label: 'Resistance', role: 'resistance', start: point(2, 118), end: point(18, 118), extendRight: false },
      { id: 'lower', label: 'Rising support', role: 'lower', start: point(2, 95), end: point(18, 114), extendRight: false },
    ],
    labels: [{ id: 'pattern', text: 'Ascending Triangle', point: point(18, 118) }],
  };
  const triangleOverlay = {
    ...overlay(triangleGeometry),
    lifecycleStage: 'near-breakout',
    breakoutDistancePct: 1.4,
    levels: [{ label: 'Breakout', value: 118 }],
  };

  it('drops the flat base box and boundary captions for a sloped enclosure, keeping one pattern label above it', () => {
    const drawings: Drawing[] = canvas.buildScannerOverlayDrawings(coilOverlay, instrument, bars);
    expect(drawings.some((d) => d.kind === 'rect')).toBe(false);
    expect(drawings.filter((d) => d.id.includes(':trend:'))).toHaveLength(2);
    expect(drawings.some((d) => d.id.includes(':trend-label:') || d.id.includes(':zone-label:'))).toBe(false);
    const label = drawings.find((d) => d.id.includes(':geometry-label:pattern'))!;
    expect(label.text).toBe('Coil / Volatility Squeeze [Developing · 4.2%] · Q76');
    expect(label.barIndex).toBe(2);
    expect(label.price).toBeCloseTo(118 + 26 * 0.06, 6);
  });

  it('keeps neckline captions and the labels of multi-zone bases', () => {
    const drawings: Drawing[] = canvas.buildScannerOverlayDrawings(overlay({
      family: 'generic',
      trendLines: [{ id: 'neck', label: 'Neckline', role: 'neckline', start: point(3, 97), end: point(15, 97) }],
      zones: [
        { id: 't1', label: 'T1 (-12%)', role: 'base', startDate: bars[2].date, endDate: bars[6].date, low: 90, high: 110 },
        { id: 't2', label: 'T2 (-6%)', role: 'base', startDate: bars[8].date, endDate: bars[12].date, low: 96, high: 108 },
      ],
    }), instrument, bars);
    expect(drawings.find((d) => d.id.includes(':trend-label:neck'))?.text).toBe('Neckline');
    expect(drawings.filter((d) => d.id.includes(':zone-label:')).map((d) => d.text)).toEqual(['T1 (-12%)', 'T2 (-6%)']);
    expect(drawings.filter((d) => d.kind === 'rect')).toHaveLength(2);
  });

  it('draws both edges of a two-sided developing setup as BO triggers, with no measured target', () => {
    const drawings: Drawing[] = canvas.buildScannerOverlayDrawings(coilOverlay, instrument, bars);
    expect(drawings.find((d) => d.id.endsWith(':trigger:up'))).toMatchObject({
      kind: 'ray', startIndex: 14, endIndex: 20, startPrice: 109, endPrice: 109,
    });
    expect(drawings.find((d) => d.id.endsWith(':trigger:down'))).toMatchObject({
      kind: 'ray', startIndex: 14, endIndex: 20, startPrice: 101, endPrice: 101,
    });
    expect(drawings.find((d) => d.id.endsWith(':trigger-label:up'))?.text).toBe('BO↑ 109.00 (+3.8%)');
    expect(drawings.find((d) => d.id.endsWith(':trigger-label:down'))?.text).toBe('BO↓ 101.00 (-3.8%)');
    expect(drawings.some((d) => d.id.includes(':measured-target'))).toBe(false);
  });

  it('draws one BO trigger and a measured-move target for a directional developing setup', () => {
    const drawings: Drawing[] = canvas.buildScannerOverlayDrawings(triangleOverlay, instrument, bars);
    expect(drawings.find((d) => d.id.endsWith(':trigger:up'))).toMatchObject({
      kind: 'ray', startIndex: 18, endIndex: 20, startPrice: 118,
    });
    expect(drawings.find((d) => d.id.endsWith(':trigger-label:up'))?.text).toBe('BO 118.00 (+12.4%)');
    // Height at the pattern start (bar 2): 118 - 95 = 23, so target 118 + 23.
    expect(drawings.find((d) => d.id.endsWith(':measured-target'))).toMatchObject({ kind: 'ray', startPrice: 141, endPrice: 141 });
    expect(drawings.find((d) => d.id.endsWith(':measured-target-label'))?.text).toBe('T 141.00 (measured, +34.3%)');
    expect(drawings.some((d) => d.id.includes(':level:'))).toBe(false);
    expect(drawings.some((d) => d.id.includes(':breakout-marker'))).toBe(false);
  });

  it('honours the breakout-level and target display switches and skips the measured target when the pattern has its own', () => {
    const noLevels: Drawing[] = canvas.buildScannerOverlayDrawings({
      ...triangleOverlay,
      targetDisplay: 'none',
      drawingOptions: { showBreakoutLevels: false },
    }, instrument, bars);
    expect(noLevels.some((d) => d.id.includes(':trigger'))).toBe(false);
    expect(noLevels.some((d) => d.id.includes(':measured-target'))).toBe(false);

    const ownTarget: Drawing[] = canvas.buildScannerOverlayDrawings({
      ...triangleOverlay,
      geometry: { ...triangleGeometry, targetProjection: { breakoutPrice: 118, targetPrice: 130, stopLossPrice: 100, patternHeight: 12 } },
    }, instrument, bars);
    expect(ownTarget.some((d) => d.id.includes(':measured-target'))).toBe(false);
    expect(ownTarget.some((d) => d.id.endsWith(':target-price'))).toBe(true);

    const confirmed: Drawing[] = canvas.buildScannerOverlayDrawings({ ...triangleOverlay, lifecycleStage: 'confirmed' }, instrument, bars);
    expect(confirmed.some((d) => d.id.includes(':trigger') || d.id.includes(':measured-target'))).toBe(false);
  });

  it('agrees with the shared overlayLevels helper used by the chart cards', () => {
    expect(resolvePatternTriggers({ direction: 'neutral', geometry: coilGeometry as never, indexOf, atIndex: 20 }))
      .toEqual([{ side: 'up', price: 109 }, { side: 'down', price: 101 }]);
    expect(resolveMeasuredMoveTarget({ direction: 'neutral', geometry: coilGeometry as never, indexOf, atIndex: 20 })).toBeNull();
    const directional = { direction: 'bullish' as const, breakoutLevel: 118, geometry: triangleGeometry as never, indexOf, atIndex: 20 };
    expect(resolvePatternTriggers(directional)).toEqual([{ side: 'up', price: 118 }]);
    expect(resolveMeasuredMoveTarget(directional)).toBe(141);
    expect(shouldDrawPatternZone(coilGeometry.zones[0] as never, coilGeometry as never)).toBe(false);
  });

  it('OV-2: uses the light palette when given one and the dark colours otherwise', () => {
    const light = canvas.buildScannerOverlayDrawings(coilOverlay, instrument, bars, { palette: LIGHT_PATTERN_OVERLAY_PALETTE });
    const lightLines = light.filter((d: Drawing & { color?: string }) => d.id.includes(':trend:'));
    expect(lightLines.map((d: { color: string }) => d.color)).toEqual(['#b45309', '#b45309']);
    expect(light.find((d: Drawing) => d.id.endsWith(':trigger-label:up'))?.color).toBe('#b45309');

    const lightTarget = canvas.buildScannerOverlayDrawings(triangleOverlay, instrument, bars, { palette: LIGHT_PATTERN_OVERLAY_PALETTE });
    expect(lightTarget.find((d: Drawing) => d.id.endsWith(':trigger:up'))?.color).toBe('#047857');
    expect(lightTarget.find((d: Drawing) => d.id.endsWith(':measured-target'))?.color).toBe('#15803d');

    const dark = canvas.buildScannerOverlayDrawings(coilOverlay, instrument, bars);
    expect(dark.filter((d: Drawing) => d.id.includes(':trend:')).map((d: { color: string }) => d.color))
      .toEqual(['#f0c34e', '#f0c34e']);
    expect(canvas.buildScannerOverlayDrawings(triangleOverlay, instrument, bars)
      .find((d: Drawing) => d.id.endsWith(':measured-target'))?.color).toBe('#22c55e');
    expect(canvas.getScannerOverlayColor('neutral', undefined, DARK_PATTERN_OVERLAY_PALETTE)).toBe('#f0c34e');
  });
});
