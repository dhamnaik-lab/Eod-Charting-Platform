import { describe, expect, it, vi } from 'vitest';
import type { DrawingPropertiesState } from '@/components/ChartDrawingPropertiesDialog';
import { getRequiredMultiAnchorCount, isMultiAnchorDrawingTool } from '@/engine/DrawingMultiAnchorGeometry';
import { getDrawingStyleSchemaForDrawing, getDrawingStyleSchemas } from '@/engine/DrawingStyleSchema';
import { drawDrawing } from '@/engine/Renderer';
import { buildScaleX } from '@/engine/ScaleManager';
import type { ChartDrawing, OHLCBar, ScaleY } from '@/engine/types';
import { timeOfBarIndex } from '@/engine/barTimes';
import { remapDrawingsAcrossTimeframe } from '@/features/charts/drawingTimeframeAnchorService';
import {
  adaptTemplatePresentation,
  applyDrawingPropertiesToDrawing,
  createDrawingPropertiesState,
  isDrawingPropertiesOfChart,
  mergeDrawingPropertiesEdits,
  presentationToSave,
} from '@/features/drawings/drawingPropertiesForm';

// Drawing tools audit, batch 1: Drawing Properties shows and saves exactly what was typed, and a
// save moves nothing that the user did not move.

const iso = (at: Date) =>
  `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, '0')}-${String(at.getDate()).padStart(2, '0')}`;
const bar = (at: Date): OHLCBar =>
  ({ date: iso(at), timestamp: at.getTime(), open: 100, high: 104, low: 96, close: 101, volume: 1_000 });

/** 200 days from Monday 5 January 2026, without the weekends. */
const days: OHLCBar[] = Array.from({ length: 280 }, (_, index) => new Date(2026, 0, 5 + index))
  .filter((at) => at.getDay() !== 0 && at.getDay() !== 6)
  .map(bar);
const weeks = days.filter((day) => new Date(day.timestamp).getDay() === 1);
/** 75 bars of 5 minutes on each of the last three days, from 9:15 on the PC's clock. */
const minutes: OHLCBar[] = days.slice(-3).flatMap((day, dayIndex) => Array.from({ length: 75 }, (_, index) => {
  const at = new Date(day.timestamp + (555 + index * 5) * 60_000);
  const day0 = new Date(day.timestamp);
  return {
    ...bar(at),
    date: `${iso(at)}T${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}:00`,
    dayKey: Math.round(Date.UTC(day0.getFullYear(), day0.getMonth(), day0.getDate()) / 86_400_000),
    sessionKey: dayIndex,
  };
}));

const ALL_KINDS = getDrawingStyleSchemas().map((schema) => schema.kind);
const POINT_KINDS = ['horizontalRay', 'crossLine', 'arrowMarker', 'arrowUp', 'arrowDown', 'text'];

/** A drawing of this kind on the bars, from the given bar on. */
function drawingOf(kind: ChartDrawing['kind'], bars: readonly OHLCBar[], from = 23): ChartDrawing {
  const common = { id: 'd', kind, color: '#20d18b', lineWidth: 1.4, lineStyle: 'solid', locked: false };
  const time = (index: number) => bars[index].timestamp;
  if (kind === 'hline') return { ...common, price: 100 } as ChartDrawing;
  if (kind === 'vline') return { ...common, barIndex: from, anchorTimestamp: time(from) } as ChartDrawing;
  if (POINT_KINDS.includes(kind)) {
    return { ...common, barIndex: from, price: 100, anchorTimestamp: time(from), ...(kind === 'text' ? { text: 'Note' } : {}) } as ChartDrawing;
  }
  if (isMultiAnchorDrawingTool(kind)) {
    const prices = kind === 'shortPosition' ? [100, 90, 105] : [100, 115, 92, 110, 95, 108, 99];
    return {
      ...common,
      anchors: Array.from({ length: getRequiredMultiAnchorCount(kind) }, (_, index) => {
        const barIndex = from + (kind === 'longPosition' || kind === 'shortPosition' ? Math.min(index, 1) : index) * 6;
        return { barIndex, price: prices[index], timestamp: time(barIndex) };
      }),
    } as ChartDrawing;
  }
  return {
    ...common, startIndex: from, endIndex: from + 29, startPrice: 95, endPrice: 110,
    startTimestamp: time(from), endTimestamp: time(from + 29), ...(kind === 'channel' ? { offset: 6 } : {}),
  } as ChartDrawing;
}

const PLACE_KEYS = [
  'price', 'barIndex', 'anchorTimestamp', 'startIndex', 'endIndex', 'startPrice', 'endPrice', 'startTimestamp',
  'endTimestamp', 'anchors', 'offset', 'intradayAnchors', 'offLoadedBars',
] as const;
const placeOf = (drawing: ChartDrawing) =>
  Object.fromEntries(PLACE_KEYS.flatMap((key) => {
    const value = (drawing as unknown as Record<string, unknown>)[key];
    return value === undefined ? [] : [[key, value]];
  }));

function save(drawing: ChartDrawing, edit: Partial<DrawingPropertiesState>, bars: readonly OHLCBar[]): ChartDrawing {
  const opened = createDrawingPropertiesState(drawing);
  const result = applyDrawingPropertiesToDrawing(drawing, opened, { ...opened, ...edit }, bars);
  if ('error' in result) throw new Error(result.error);
  return result.drawing;
}

it('knows every kind of drawing', () => {
  expect(ALL_KINDS).toHaveLength(56);
});

describe('a save that changes only the style (C-03)', () => {
  it.each(ALL_KINDS)('%s keeps its place, also when saved on another time frame', (kind) => {
    const drawing = drawingOf(kind, days);
    expect(placeOf(save(drawing, { color: '#ff0000' }, days))).toEqual(placeOf(drawing));

    const [onWeeks] = remapDrawingsAcrossTimeframe([drawing], days, weeks);
    const saved = save(onWeeks, { color: '#ff0000' }, weeks);
    expect(saved.color).toBe('#ff0000');
    const [back] = remapDrawingsAcrossTimeframe([saved], weeks, days);
    expect(placeOf(back)).toEqual(placeOf(drawing));
  });

  it.each(ALL_KINDS)('%s made on 5 minute bars and saved on daily bars goes back to its bars', (kind) => {
    const drawing = { ...drawingOf(kind, minutes, 90), ...(kind === 'hline' ? {} : { intradayAnchors: true }) } as ChartDrawing;
    const [onDays] = remapDrawingsAcrossTimeframe([drawing], minutes, days);
    const [back] = remapDrawingsAcrossTimeframe([save(onDays, { color: '#ff0000' }, days)], days, minutes);
    expect(placeOf(back)).toEqual(placeOf(drawing));
  });

  it.each(ALL_KINDS)('%s gets no value that it did not have', (kind) => {
    const { lineWidth: _width, lineStyle: _style, ...bare } = drawingOf(kind, days) as ChartDrawing & { lineWidth?: number };
    const saved = save(bare as ChartDrawing, { color: '#ff0000' }, days);
    const { presentation: _presentation, visibility: _visibility, toolSettings: _settings, ...rest } = saved;
    expect(rest).toEqual({ ...bare, color: '#ff0000' });
  });

  it('leaves the size of a text that fits its words to the words, until a size is typed', () => {
    const drawing = drawingOf('text', days);
    expect(save(drawing, { color: '#ff0000' }, days)).toMatchObject({ width: undefined, height: undefined, fontSize: undefined });
    expect(save(drawing, { boxWidth: '240' }, days)).toMatchObject({ width: 240, height: undefined });
    const small = { ...drawing, width: 40, height: 12 } as ChartDrawing;
    expect(save(small, { color: '#ff0000' }, days)).toMatchObject({ width: 40, height: 12, color: '#ff0000' });
  });

  it('leaves a point ahead of the last bar where it is', () => {
    const drawing = drawingOf('headAndShouldersPattern', days);
    if (!('anchors' in drawing)) throw new Error('no anchors');
    drawing.anchors[6] = { barIndex: 205, price: 120 };
    expect(placeOf(save(drawing, { color: '#ff0000' }, days))).toEqual(placeOf(drawing));
  });
});

describe('a save that changes the place', () => {
  it('moves only the point whose bar number was typed', () => {
    const drawing = drawingOf('trendline', days);
    const saved = save(drawing, { startIndex: '30' }, days) as Extract<ChartDrawing, { startIndex: number }>;
    expect(saved).toMatchObject({ startIndex: 30, startTimestamp: days[30].timestamp, startPrice: 95 });
    expect(saved).toMatchObject({ endIndex: 52, endTimestamp: days[52].timestamp, endPrice: 110 });
  });

  it('keeps the time of a point whose price was typed', () => {
    const [onWeeks] = remapDrawingsAcrossTimeframe([drawingOf('triangle', days)], days, weeks);
    const { anchorCoordinates } = createDrawingPropertiesState(onWeeks);
    const typed = anchorCoordinates.map((anchor, index) => (index === 1 ? { ...anchor, price: '130.55' } : anchor));
    const [back] = remapDrawingsAcrossTimeframe([save(onWeeks, { anchorCoordinates: typed }, weeks)], weeks, days);
    const before = drawingOf('triangle', days);
    if (!('anchors' in back) || !('anchors' in before)) throw new Error('no anchors');
    expect(back.anchors.map(({ barIndex }) => barIndex)).toEqual(before.anchors.map(({ barIndex }) => barIndex));
    expect(back.anchors.map(({ price }) => price)).toEqual([100, 130.55, 92]);
  });

  it('puts one point of a daily line on a 5 minute bar and leaves the other on its day', () => {
    const drawing = drawingOf('trendline', days, days.length - 31);
    const [onMinutes] = remapDrawingsAcrossTimeframe([drawing], days, minutes);
    const saved = save({ ...onMinutes, offLoadedBars: undefined }, { endIndex: '200' }, minutes);
    expect(saved).toMatchObject({ endIndex: 200, endTimestamp: minutes[200].timestamp });
    const [back] = remapDrawingsAcrossTimeframe([saved], minutes, days);
    expect(back).toMatchObject({ startIndex: days.length - 31, endIndex: days.length - 1 });
  });

  it('keeps Target and Stop of a position on one bar and mirrors a wrong side, as before', () => {
    const drawing = drawingOf('longPosition', days);
    const saved = save(drawing, { positionStop: '90' }, days);
    if (!('anchors' in saved)) throw new Error('no anchors');
    expect(saved.anchors.map(({ price }) => price)).toEqual([100, 115, 90]);
    expect(saved.anchors[2].timestamp).toBe(saved.anchors[1].timestamp);
  });

  it.each([
    ['trendline', { startPrice: '' }],
    ['hline', { price: 'abc' }],
    ['triangle', { anchorCoordinates: [{ barIndex: '1', price: '' }, { barIndex: '2', price: '1' }, { barIndex: '3', price: '1' }] }],
    ['longPosition', { positionTarget: '100' }],
    ['text', { fontSize: '0' }],
    ['rect', { lineWidth: '' }],
  ] as const)('%s says so when a value cannot be used, and saves nothing', (kind, edit) => {
    const drawing = drawingOf(kind, days);
    const opened = createDrawingPropertiesState(drawing);
    const result = applyDrawingPropertiesToDrawing(drawing, opened, { ...opened, ...edit } as DrawingPropertiesState, days);
    expect(result).toEqual({ error: expect.stringContaining('Nothing was saved') });
  });
});

describe('a locked drawing (M-12)', () => {
  it.each(ALL_KINDS)('%s takes a new colour and keeps its place', (kind) => {
    const drawing = { ...drawingOf(kind, days), locked: true } as ChartDrawing;
    const saved = save(drawing, {
      color: '#ff0000', price: '1', barIndex: '1', startIndex: '1', startPrice: '1', endPrice: '2', offset: '1',
      positionEntry: '5', positionTarget: '9', positionStop: '3',
      anchorCoordinates: createDrawingPropertiesState(drawing).anchorCoordinates.map(() => ({ barIndex: '1', price: '1' })),
    }, days);
    expect(saved.color).toBe('#ff0000');
    expect(placeOf(saved)).toEqual(placeOf(drawing));
  });

  it('moves when the lock is taken off in the same save', () => {
    const saved = save({ ...drawingOf('hline', days), locked: true } as ChartDrawing, { locked: false, price: '120' }, days);
    expect(saved).toMatchObject({ locked: false, price: 120 });
  });
});

describe('the levels of a Fibonacci tool (C-04, H-15, M-06)', () => {
  const TOOLS = [
    'fib', 'trendFibExtension', 'fibChannel', 'fibTimeZone', 'fibTimeExtension', 'fibCircles', 'fibArcs', 'fibWedge', 'fibFan',
  ] as const;

  /** The tool where all of its levels fall inside the picture: a time zone repeats its first distance 89 times. */
  const inPicture = (kind: (typeof TOOLS)[number]) =>
    ({ ...drawingOf(kind, days, 5), ...(kind === 'fibTimeZone' ? { endIndex: 6, endTimestamp: days[6].timestamp } : {}) }) as ChartDrawing;

  /** The colours of every line the renderer strokes. */
  function strokedColours(drawing: ChartDrawing): Set<string> {
    const colours = new Set<string>();
    const state: Record<string, unknown> = {};
    const context = new Proxy(state, {
      get: (target, key: string) => {
        if (key === 'stroke') return () => colours.add(String(target.strokeStyle));
        if (key === 'measureText') return (text: string) => ({ width: text.length * 6 });
        return key in target ? target[key] : vi.fn();
      },
      set: (target, key: string, value) => { target[key] = value; return true; },
    }) as unknown as CanvasRenderingContext2D;
    const viewport = { startIndex: 0, endIndex: 180 };
    const scaleX = buildScaleX(viewport, 1_200);
    const scaleY: ScaleY = { min: 20, max: 220, toPixel: (price) => (220 - price) * 4, toPrice: (y) => 220 - y / 4 };
    drawDrawing(context, drawing, viewport, scaleX, scaleY, 1_200, 800, false, days);
    return colours;
  }

  const editRow = (drawing: ChartDrawing, rowId: string, patch: Record<string, unknown>) => {
    const { presentation } = createDrawingPropertiesState(drawing);
    return save(drawing, {
      presentation: { ...presentation, lines: { ...presentation.lines, [rowId]: { ...presentation.lines?.[rowId], ...patch } } },
    }, days);
  };

  it.each(TOOLS)('%s takes a second change, and a third, of every one of its levels', (kind) => {
    const rows = getDrawingStyleSchemaForDrawing(drawingOf(kind, days)).lines.filter((row) => row.semantic === 'level');
    expect(rows.length).toBeGreaterThanOrEqual(10);
    for (const row of rows) {
      let drawing = editRow(inPicture(kind), row.id, { visible: true, color: '#010203', opacity: 1 });
      expect(strokedColours(drawing).has('#010203')).toBe(true);
      drawing = editRow(drawing, row.id, { color: '#0a0b0c' });
      expect(createDrawingPropertiesState(drawing).presentation.lines?.[row.id]?.color).toBe('#0a0b0c');
      expect(strokedColours(drawing).has('#010203')).toBe(false);
      expect(strokedColours(drawing).has('#0a0b0c')).toBe(true);
      drawing = editRow(drawing, row.id, { visible: false });
      expect(strokedColours(drawing).has('#0a0b0c')).toBe(false);
      drawing = editRow(drawing, row.id, { visible: true });
      expect(strokedColours(drawing).has('#0a0b0c')).toBe(true);
    }
  });

  it('shows the style of a level that was saved under its number, and saves it under the name of the level', () => {
    const old = { ...drawingOf('fib', days), presentation: { lines: { 'level:0.618': { color: '#123456', lineWidth: 3 } } } } as ChartDrawing;
    const { presentation } = createDrawingPropertiesState(old);
    expect(presentation.lines?.['level:retracement-05']).toMatchObject({ color: '#123456', lineWidth: 3 });
    const saved = save(old, { color: '#ffffff' }, days);
    expect(saved.presentation?.lines?.['level:retracement-05']).toMatchObject({ color: '#123456', lineWidth: 3 });
    expect(saved.presentation?.lines).not.toHaveProperty('level:0.618');
  });

  it('makes a template without the older names, so that it gives back what the window showed', () => {
    const old = { ...drawingOf('fib', days), presentation: { lines: { 'level:0.618': { color: '#123456' } } } } as ChartDrawing;
    const { presentation } = createDrawingPropertiesState(old);
    const recoloured = {
      ...presentation, lines: { ...presentation.lines, 'level:retracement-05': { ...presentation.lines?.['level:retracement-05'], color: '#abcdef' } },
    };
    const template = presentationToSave(old, recoloured);
    const fresh = drawingOf('fib', days);
    const applied = adaptTemplatePresentation(fresh, createDrawingPropertiesState(fresh).presentation, template);
    expect(applied.lines?.['level:retracement-05']?.color).toBe('#abcdef');
  });

  it('shows and keeps the older names of a Fib Wedge, the guide and the wedge fill', () => {
    const old = {
      ...drawingOf('fibWedge', days),
      presentation: { lines: { guide: { color: '#123456' } }, fills: { wedge: { visible: true, opacity: 0.3 } } },
    } as ChartDrawing;
    const { presentation } = createDrawingPropertiesState(old);
    expect(presentation.lines?.trend?.color).toBe('#123456');
    expect(presentation.fills?.background).toMatchObject({ visible: true, opacity: 0.3 });
    const saved = save(old, {
      presentation: { ...presentation, fills: { ...presentation.fills, background: { ...presentation.fills?.background, visible: false } } },
    }, days);
    expect(saved.presentation?.lines).not.toHaveProperty('guide');
    expect(saved.presentation?.fills).not.toHaveProperty('wedge');
    expect(saved.presentation?.fills?.background?.visible).toBe(false);
    expect(strokedColours(saved).has('#123456')).toBe(true);
  });

  it('reads a template that names its levels by number', () => {
    const drawing = drawingOf('fib', days);
    const { presentation } = createDrawingPropertiesState(drawing);
    const adapted = adaptTemplatePresentation(drawing, presentation, {
      lines: { 'level:0.236': { color: '#abcdef' }, trend: { color: '#fedcba' } },
    });
    expect(adapted.lines?.['level:retracement-02']?.color).toBe('#abcdef');
    expect(adapted.lines?.trend?.color).toBe('#fedcba');
    expect(adapted.lines?.['level:retracement-05']).toEqual(presentation.lines?.['level:retracement-05']);
  });
});

describe('while the window is open', () => {
  it('keeps what was typed when a new candle comes, and follows the drawing elsewhere (H-16)', () => {
    const drawing = drawingOf('trendline', days);
    const opened = createDrawingPropertiesState(drawing);
    const edited = { ...opened, color: '#ff0000', endPrice: '123.4' };
    // 100 older bars were loaded in front: the drawing has other bar numbers now.
    const latest = createDrawingPropertiesState({ ...drawing, startIndex: 123, endIndex: 152 } as ChartDrawing);
    expect(mergeDrawingPropertiesEdits(opened, edited, latest)).toEqual({
      ...latest, color: '#ff0000', endPrice: '123.4', startIndex: '123', endIndex: '152',
    });
  });

  it('drops a typed bar number when the bars get other numbers, and keeps typed prices', () => {
    const line = drawingOf('trendline', days);
    const opened = createDrawingPropertiesState(line);
    const latest = createDrawingPropertiesState({ ...line, startIndex: 123, endIndex: 152 } as ChartDrawing);
    expect(mergeDrawingPropertiesEdits(opened, { ...opened, endIndex: '40', endPrice: '123.4' }, latest))
      .toEqual({ ...latest, endPrice: '123.4' });
    // The same bars, one candle more: it stays.
    expect(mergeDrawingPropertiesEdits(opened, { ...opened, endIndex: '40' }, createDrawingPropertiesState(line)).endIndex).toBe('40');

    const triangle = drawingOf('triangle', days);
    if (!('anchors' in triangle)) throw new Error('no anchors');
    const shown = createDrawingPropertiesState(triangle);
    const typed = shown.anchorCoordinates.map((anchor, index) => (index === 0 ? { barIndex: '7', price: '88' } : anchor));
    const older = createDrawingPropertiesState({
      ...triangle, anchors: triangle.anchors.map((anchor) => ({ ...anchor, barIndex: anchor.barIndex + 100 })),
    } as ChartDrawing);
    expect(mergeDrawingPropertiesEdits(shown, { ...shown, anchorCoordinates: typed }, older).anchorCoordinates)
      .toEqual(older.anchorCoordinates.map((anchor, index) => (index === 0 ? { ...anchor, price: '88' } : anchor)));
  });

  it('keeps a change of one level beside a change of another made elsewhere', () => {
    const drawing = drawingOf('fib', days);
    const opened = createDrawingPropertiesState(drawing);
    const withLine = (state: DrawingPropertiesState, id: string, color: string): DrawingPropertiesState => ({
      ...state,
      presentation: { ...state.presentation, lines: { ...state.presentation.lines, [id]: { ...state.presentation.lines?.[id], color } } },
    });
    const merged = mergeDrawingPropertiesEdits(
      opened,
      withLine(opened, 'level:retracement-02', '#111111'),
      withLine(opened, 'level:retracement-03', '#222222'),
    );
    expect(merged.presentation.lines?.['level:retracement-02']?.color).toBe('#111111');
    expect(merged.presentation.lines?.['level:retracement-03']?.color).toBe('#222222');
  });

  it('belongs to one chart of the tab (C-01)', () => {
    const open = { drawingPropertiesDrawingId: 'd', drawingPropertiesTabId: 'left' };
    expect(isDrawingPropertiesOfChart(open, 'left', 'left')).toBe(true);
    expect(isDrawingPropertiesOfChart(open, 'right', 'left')).toBe(false);
    // Another chart is made active: the window stays with its own.
    expect(isDrawingPropertiesOfChart(open, 'left', 'right')).toBe(true);
    expect(isDrawingPropertiesOfChart(open, 'right', 'right')).toBe(false);
    expect(isDrawingPropertiesOfChart({ drawingPropertiesDrawingId: null, drawingPropertiesTabId: null }, 'left', 'left')).toBe(false);
  });
});

describe('a bar number that is typed past the last bar', () => {
  const last = days.length - 1;

  it.each(['trendline', 'vline', 'triangle'] as const)('%s: the point gets the time that place will have', (kind) => {
    const drawing = drawingOf(kind, days);
    const typed = String(last + 5);
    const edit = kind === 'vline' ? { barIndex: typed } : kind === 'trendline' ? { endIndex: typed } : {
      anchorCoordinates: createDrawingPropertiesState(drawing).anchorCoordinates.map((anchor, index) => (index === 2 ? { ...anchor, barIndex: typed } : anchor)),
    };
    const place = placeOf(save(drawing, edit, days)) as Record<string, never>;
    const point = kind === 'vline' ? { barIndex: place.barIndex, timestamp: place.anchorTimestamp }
      : kind === 'trendline' ? { barIndex: place.endIndex, timestamp: place.endTimestamp } : place.anchors[2];
    expect(point).toMatchObject({ barIndex: last + 5, timestamp: timeOfBarIndex(days, last + 5) });
  });

  it('stops 5,000 bars after the last one, and at the first bar', () => {
    const drawing = drawingOf('vline', days);
    expect(placeOf(save(drawing, { barIndex: '99999' }, days)).barIndex).toBe(last + 5_000);
    expect(placeOf(save(drawing, { barIndex: '-3' }, days)).barIndex).toBe(0);
  });
});
