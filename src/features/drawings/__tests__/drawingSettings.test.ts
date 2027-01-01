import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { drawingSupportsExtension, drawingSupportsLabelPosition, drawingSupportsLabelVisibility } from '@/engine/DrawingCapabilities';
import { isFibonacciToolKind } from '@/engine/DrawingFibonacciContracts';
import { getDrawingStyleSchema, getDrawingStyleSchemas, hasDrawingBorder, isAdvancedDrawingStyleKind, isDrawingVisibleOnTimeframe } from '@/engine/DrawingStyleSchema';
import { drawDrawing, getTextBoxBounds } from '@/engine/Renderer';
import { newDrawingStyle } from '@/engine/newDrawingStyle';
import { drawingOf, flatBars, HEIGHT, installPage, WIDTH } from '@/engine/__tests__/engineHarness';
import type { ChartDrawing, DrawingTool, OHLCBar } from '@/engine/types';
import { TIMEFRAME_GROUPS } from '@/engine/chartTimeframeKind';
import type { DrawingPropertiesState } from '@/components/ChartDrawingPropertiesDialog';
import { barCalendarForExchange } from '@/features/charts/drawingTimeframeAnchorService';
import { barDatesOf } from '../barDates';
import {
  applyDrawingPropertiesToDrawing,
  createDrawingPropertiesState,
  fibonacciLevelName,
  mergeDrawingPropertiesEdits,
  previewDrawingProperties,
  savedAfterDrag,
  withMyDefaultStyle,
  withTemplateStyle,
  withTickAnvilStyle,
} from '../drawingPropertiesForm';
import { extractTemplateStyle, getDefaultDrawingTemplate, getDrawingTemplates, removeMyDefaultDrawingStyle, saveDrawingTemplate, saveMyDefaultDrawingStyle } from '../drawingTemplates';

const page = installPage();
const bars = flatBars(120);
const chart = page.mount(bars);
const { scaleX, renderState: { pricePane: pane }, layout: { chartWidth } } = chart.inner.getPointerState(300, 200, WIDTH, HEIGHT);
const KINDS = getDrawingStyleSchemas().map(({ kind }) => kind);
const LEVEL_KINDS = KINDS.filter((kind) => createDrawingPropertiesState(drawingOf(kind)).fibLevels.length > 0);

/** Everything a drawing puts on the canvas, with its colors and its opacity. */
function painted(drawing: ChartDrawing, selected = false): string[] {
  const log: string[] = [];
  let path: string[] = [];
  type State = Record<string, unknown>;
  let state: State = { globalAlpha: 1, fillStyle: '', strokeStyle: '', lineWidth: 1, dash: '', font: '' };
  const saved: State[] = [];
  const write = (what: string, color: unknown, more: unknown) => {
    if (Number(state.globalAlpha) > 0) log.push(`${what} ${color} ${Number(state.globalAlpha).toFixed(3)} ${more}`);
  };
  const operations: Record<string, unknown> = {
    save: () => saved.push({ ...state }),
    restore: () => { state = saved.pop() ?? state; },
    setLineDash: (dash: number[]) => { state.dash = dash.join(); },
    measureText: (text: string) => ({ width: text.length * 6 }),
    beginPath: () => { path = []; },
    stroke: () => write('line', state.strokeStyle, `${state.lineWidth} ${state.dash} ${path}`),
    fill: () => write('area', state.fillStyle, path),
    strokeRect: (...box: number[]) => write('line', state.strokeStyle, `${state.lineWidth} ${state.dash} ${box}`),
    fillRect: (...box: number[]) => write('area', state.fillStyle, box),
    fillText: (text: string, x: number, y: number) => write('text', state.fillStyle, `${state.font} ${text} ${x} ${y}`),
  };
  const context = new Proxy({}, {
    get: (_target, key: string) => (key === 'canvas' ? { width: WIDTH, height: HEIGHT }
      : operations[key] ?? (key in state ? state[key] : (...values: unknown[]) => { path.push(`${key} ${values}`); })),
    set: (_target, key: string, value) => { state[key] = value; return true; },
  }) as unknown as CanvasRenderingContext2D;
  drawDrawing(context, drawing, chart.inner.viewport, scaleX, pane.scaleY, chartWidth, pane.plotHeight, selected, bars);
  return log;
}

const edit = (drawing: ChartDrawing, change: (state: DrawingPropertiesState) => Partial<DrawingPropertiesState>, on: readonly OHLCBar[] = bars) => {
  const opened = createDrawingPropertiesState(drawing);
  return applyDrawingPropertiesToDrawing(drawing, opened, { ...opened, ...change(opened) }, on);
};
const edited = (...input: Parameters<typeof edit>): ChartDrawing => {
  const result = edit(...input);
  if ('error' in result) throw new Error(result.error);
  return result.drawing;
};
const line = (name: string, patch: object) => (state: DrawingPropertiesState) => ({
  presentation: { ...state.presentation, lines: { ...state.presentation.lines, [name]: { ...state.presentation.lines?.[name], ...patch } } },
});
const fill = (name: string, patch: object) => (state: DrawingPropertiesState) => ({
  presentation: { ...state.presentation, fills: { ...state.presentation.fills, [name]: { ...state.presentation.fills?.[name], ...patch } } },
});

beforeEach(() => {
  const store = new Map<string, string>();
  (globalThis as unknown as { localStorage: unknown }).localStorage = {
    getItem: (key: string) => store.get(key) ?? null, setItem: (key: string, value: string) => { store.set(key, value); },
  };
});
afterAll(() => page.uninstall());

describe('a control of Drawing Properties', () => {
  it.each(KINDS)('changes what the chart draws: %s', (kind) => {
    const drawing = drawingOf(kind);
    const { lines, fills, supportsLabelStyle } = getDrawingStyleSchema(kind);
    const isArrow = ['arrowMarker', 'arrowUp', 'arrowDown'].includes(kind);
    const controls: Record<string, (state: DrawingPropertiesState) => Partial<DrawingPropertiesState>> = {
      color: () => ({ color: '#123456' }),
      ...(drawingSupportsLabelVisibility(kind) ? { labels: () => ({ showLabel: false }) } : {}),
      ...(drawingSupportsLabelPosition(kind) ? { side: () => ({ labelPosition: 'right' as const }) } : {}),
      ...(drawingSupportsExtension(kind) ? { extend: (state) => ({ extendLeft: true, extendRight: !state.extendRight }) } : {}),
      ...(supportsLabelStyle ? { letters: (state) => ({ presentation: { ...state.presentation, labels: { fontSize: 16 } } }) } : {}),
    };
    for (const { id } of kind === 'text' || isAdvancedDrawingStyleKind(kind) ? [] : lines.slice(0, 1)) {
      controls.width = () => ({ lineWidth: '5' });
      if (!isArrow) controls.style = () => ({ lineStyle: 'dotted' });
      controls.opacity = line(id, { opacity: 0.4 });
      if (hasDrawingBorder(kind)) controls.border = line(id, { visible: false });
    }
    for (const { id } of fills) {
      const shown = fill(id, { visible: true, opacity: 0.5 });
      const before = painted(edited(drawing, shown), true);
      expect(painted(edited(drawing, fill(id, { visible: false, opacity: 0.5 })), true), `${id} off`).not.toEqual(before);
      expect(painted(edited(drawing, fill(id, { visible: true, opacity: 0.2 })), true), `${id} opacity`).not.toEqual(before);
    }
    for (const [name, change] of Object.entries(controls)) {
      expect(painted(edited(drawing, change), true), name).not.toEqual(painted(drawing, true));
    }
  });

  it('leaves the look of a drawing alone when only its lock is changed', () => {
    for (const kind of KINDS) {
      const drawing = drawingOf(kind);
      expect(painted(edited(drawing, () => ({ locked: true }))), kind).toEqual(painted(drawing));
    }
  });

  it('lets the target of a Projection go on changing color with its direction', () => {
    const drawing = edited(drawingOf('projection'), line('projection', { lineWidth: 3 })) as Extract<ChartDrawing, { kind: 'projection' }>;
    const turned = { ...drawing, anchors: drawing.anchors.map((anchor, index) => (index === 1 ? { ...anchor, price: 71 } : anchor)) };
    expect(painted(drawing).join()).toContain('#26a69a');
    expect(painted(turned).join()).toContain('#ef5350');
    expect(painted(turned).join()).not.toContain('#26a69a');
  });
});

describe('the style of a new drawing', () => {
  const styled = (kind: ChartDrawing['kind']) => edited(drawingOf(kind), (state) => ({
    color: '#123456', lineWidth: '4', lineStyle: 'dashed', extendLeft: drawingSupportsExtension(kind), fontSize: '20', bold: kind === 'text',
    presentation: { ...state.presentation, fills: Object.fromEntries(getDrawingStyleSchema(kind).fills.map(({ id }) => [id, { visible: true, color: '#654321', opacity: 0.33 }])) },
  }));
  const keep = (drawing: ChartDrawing) => saveMyDefaultDrawingStyle(drawing.kind as DrawingTool, createDrawingPropertiesState(drawing));

  it.each(KINDS)('is the one kept as the default of its tool, at its own place: %s', (kind) => {
    keep(styled(kind));
    const place = { ...drawingOf(kind), presentation: undefined, toolSettings: undefined, ...newDrawingStyle(kind), id: 'new' } as ChartDrawing;
    const made = withMyDefaultStyle(place);
    expect(extractTemplateStyle(createDrawingPropertiesState(made))).toEqual(extractTemplateStyle(createDrawingPropertiesState(styled(kind))));
    const placeOf = ({ id, anchors, startIndex, startPrice, endIndex, endPrice, barIndex, price }: Record<string, unknown>) =>
      ({ id, anchors, startIndex, startPrice, endIndex, endPrice, barIndex, price });
    expect(placeOf(made as never)).toEqual(placeOf(place as never));
    expect(withMyDefaultStyle(drawingOf(kind === 'ray' ? 'trendline' : 'ray'))).toEqual(drawingOf(kind === 'ray' ? 'trendline' : 'ray'));
  });

  it.each(KINDS)('is that of TickAnvil after a reset: %s', (kind) => {
    const drawing = styled(kind);
    const state = createDrawingPropertiesState(drawing);
    const reset = applyDrawingPropertiesToDrawing(drawing, state, withTickAnvilStyle(drawing, state), bars);
    const fresh = { ...drawingOf(kind), ...newDrawingStyle(kind) } as ChartDrawing;
    expect('drawing' in reset && painted(reset.drawing)).toEqual(painted(fresh));
  });

  it('is kept once under the name My default, and can be taken away', () => {
    saveDrawingTemplate('Red', 'ray', createDrawingPropertiesState(styled('ray')), true);
    keep(styled('ray'));
    keep(styled('ray'));
    expect(getDrawingTemplates('ray').map(({ name, isDefault }) => [name, isDefault])).toEqual([['Red', false], ['My default', true]]);
    removeMyDefaultDrawingStyle('ray');
    expect(getDefaultDrawingTemplate('ray')).toBeNull();
    expect(getDrawingTemplates('ray').map(({ name }) => name)).toEqual(['Red']);
    expect(withMyDefaultStyle(drawingOf('ray'))).toEqual(drawingOf('ray'));
  });

  it('is given to a drawing made on the chart, and to its preview', () => {
    keep(styled('trendline'));
    const other = page.mount(bars);
    other.engine.setNewDrawingStyler(withMyDefaultStyle);
    other.engine.setDrawingTool('trendline');
    const drawn: ChartDrawing[] = [];
    const draw = other.inner.drawDrawingInPane.bind(other.inner);
    other.inner.drawDrawingInPane = (...input: unknown[]) => { drawn.push(input[1] as ChartDrawing); return draw(...input); };
    const [from, to] = [other.at(40, 90), other.at(60, 110)];
    other.press(from); other.release(from); other.move(to);
    other.engine.flushRenderFrame();
    expect(drawn.at(-1)).toMatchObject({ id: 'preview-trendline', color: '#123456', lineWidth: 4 });
    other.press(to); other.release(to);
    expect(other.last('drawingComplete')?.drawing).toMatchObject({ kind: 'trendline', startIndex: 40, endIndex: 60, color: '#123456', lineWidth: 4, lineStyle: 'dashed' });
  });

  it('comes from a template that was saved before the levels could be edited', () => {
    const { fibLevels: _levels, fibReverse: _reverse, ...older } = extractTemplateStyle(createDrawingPropertiesState(styled('fib')));
    const state = createDrawingPropertiesState(drawingOf('fib'));
    const applied = withTemplateStyle(drawingOf('fib'), state, older);
    expect(applied.fibLevels).toEqual(state.fibLevels);
    expect(applied.color).toBe('#123456');
  });

  it.each(['crossLine', 'projection'] as const)('comes from a template that was saved when the tool had one line style: %s', (kind) => {
    const older = { color: '#ff0000', lineWidth: '4', lineStyle: 'dashed' as const, presentation: {} };
    const applied = edited(drawingOf(kind), (state) => withTemplateStyle(drawingOf(kind), state, older));
    const lines = painted(applied).filter((entry) => entry.startsWith('line'));
    expect(lines.length).toBeGreaterThan(1);
    expect(lines.filter((entry) => entry.includes('#3b82f6'))).toEqual([]);
    expect(lines.some((entry) => entry.startsWith('line #ff0000 1.000 4'))).toBe(true);
  });

  it('stays when the drawing is dragged, or a candle comes, while the window is open', () => {
    const drawing = edited(edited(drawingOf('rect'), fill('fill', { visible: true, color: '#ff0000', opacity: 0.4 })), line('border', { visible: false }));
    const opened = createDrawingPropertiesState(drawing);
    const reset = withTickAnvilStyle(drawing, opened);
    const dragged = createDrawingPropertiesState({ ...drawing, startIndex: 41 } as ChartDrawing);
    expect(opened.presentation).not.toEqual({});
    expect(mergeDrawingPropertiesEdits(opened, reset, dragged)).toEqual({ ...reset, startIndex: '41' });
  });
});

describe('the levels of a Fibonacci tool', () => {
  const withValue = (at: number, value: number) => (state: DrawingPropertiesState) =>
    ({ fibLevels: state.fibLevels.map((level, index) => (index === at ? { ...level, value } : level)) });

  it('can be edited for every tool that has levels of its own', () => {
    expect(LEVEL_KINDS).toEqual(['trendFibExtension', 'fibChannel', 'fibTimeExtension', 'fibWedge', 'fibTimeZone', 'fibCircles', 'fibArcs', 'fib', 'fibFan']
      .sort((a, b) => KINDS.indexOf(a as never) - KINDS.indexOf(b as never)));
  });

  it.each(LEVEL_KINDS)('take another number and keep their color: %s', (kind) => {
    const before = createDrawingPropertiesState(drawingOf(kind));
    const drawing = edited(drawingOf(kind), withValue(3, 0.57));
    const after = createDrawingPropertiesState(drawing);
    const row = after.fibLevels.find((level) => level.value === 0.57)!;
    expect(row.id).toBe(before.fibLevels[3].id);
    const name = fibonacciLevelName(row);
    expect(after.presentation.lines?.[name]).toEqual(before.presentation.lines?.[name]);
    expect(painted(drawing).join()).toContain('0.57');
    // No older name of the former number is left behind.
    expect(Object.keys(drawing.presentation?.lines ?? {}).filter((id) => id.includes(':'))).toHaveLength(after.fibLevels.length);
  });

  it.each(LEVEL_KINDS)('can be added and taken away: %s', (kind) => {
    const { family } = createDrawingPropertiesState(drawingOf(kind)).fibLevels[0];
    const added = edited(drawingOf(kind), (state) => ({
      fibLevels: [...state.fibLevels, { family, id: 'custom-1', value: 0.91 }],
      ...line(`${family}:custom-1`, { visible: true, color: '#abcdef', lineWidth: 2, lineStyle: 'solid', opacity: 1 })(state),
    }));
    expect(painted(added).join()).toContain('#abcdef');
    expect(painted(added).join()).toContain('0.91');
    const values = createDrawingPropertiesState(added).fibLevels.filter((level) => level.family === family).map((level) => level.value);
    expect(values).toEqual([...values].sort((a, b) => a - b));
    const gone = edited(added, (state) => ({ fibLevels: state.fibLevels.filter((level) => level.id !== 'custom-1') }));
    expect(painted(gone).join()).not.toContain('#abcdef');
    expect(gone.presentation?.lines).not.toHaveProperty(`${family}:custom-1`);
  });

  it.each(LEVEL_KINDS)('can be shown in percent: %s', (kind) => {
    const drawing = edited(drawingOf(kind), () => ({
      fibCoefficientFormat: 'percent', fibArcCoefficientFormat: 'percent', fibWedgeCoefficientFormat: 'percent', fibFanCoefficientFormat: 'percent',
    }));
    expect(painted(drawing).join()).toMatch(/\d%/);
    expect(painted(drawingOf(kind)).join()).not.toMatch(/\d%/);
  });

  it.each(['fib', 'trendFibExtension'] as const)('can be turned round, without prices and on a log scale, and are clicked where they are: %s', (kind) => {
    const drawing = drawingOf(kind);
    expect(painted(edited(drawing, () => ({ fibReverse: true })))).not.toEqual(painted(drawing));
    const bare = painted(edited(drawing, () => ({ fibShowPrices: false }))).filter((entry) => entry.startsWith('text'));
    expect(bare.length).toBeGreaterThan(3);
    expect(bare.every((entry) => /px "Segoe UI", sans-serif -?[\d.]+ /.test(entry))).toBe(true);

    const wide = { ...drawing, ...(kind === 'fib' ? { startPrice: 74, endPrice: 126 } : {}) } as ChartDrawing;
    const log = edited(wide, () => ({ fibLogLevels: true }));
    chart.engine.setDrawings([log]);
    const pointer = chart.inner.getPointerState(300, 200, WIDTH, HEIGHT);
    const levels = painted(log).filter((entry) => entry.startsWith('line')).map((entry) => /moveTo ([\d.]+),([\d.-]+)/.exec(entry)!.slice(1).map(Number));
    expect(levels.length).toBeGreaterThan(5);
    for (const [x, y] of levels.filter(([, y]) => y > 0 && y < pane.plotHeight)) {
      expect(chart.inner.hitTestDrawing({ ...pointer, clampedX: x + 30, localY: y }), `${x},${y}`).not.toBeNull();
    }
    expect(painted(log)).not.toEqual(painted(wide));
  });
});

describe('the time frames that show a drawing', () => {
  const shownOn = (timeframes: object) => ['100t', '30s', '5m', '2h', '10r', 'D', '3D', 'W', 'M', 'Q', 'Y']
    .filter((timeframe) => isDrawingVisibleOnTimeframe({ ...drawingOf('ray'), visibility: { timeframes } } as ChartDrawing, timeframe as never));

  it('are chosen by group, and an intraday group that was never set follows D', () => {
    expect(TIMEFRAME_GROUPS).toHaveLength(10);
    expect(shownOn({ D: false })).toEqual(['W', 'M', 'Q', 'Y']);
    expect(shownOn({ minutes: false })).toEqual(['100t', '30s', '2h', '10r', 'D', '3D', 'W', 'M', 'Q', 'Y']);
    expect(shownOn({ D: false, minutes: true })).toEqual(['5m', 'W', 'M', 'Q', 'Y']);
  });
});

describe('the date of a point', () => {
  const daily = barDatesOf(bars, barCalendarForExchange('NSE', 'D'))!;
  const intraday: OHLCBar[] = ['2026-01-19', '2026-01-20'].flatMap((day) => Array.from({ length: 75 }, (_, index) => {
    const minutes = 9 * 60 + 15 + index * 5;
    const date = `${day}T${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}:00`;
    return { date, timestamp: Date.parse(`${date}+05:30`), open: 1, high: 2, low: 1, close: 2, volume: 1 } as OHLCBar;
  }));
  const minutes = barDatesOf(intraday, barCalendarForExchange('NSE', '5m'))!;

  it('is that of its bar, there and back, also after the newest bar', () => {
    for (const index of [0, 1, 57, 118, 119, 121, 130]) {
      expect(daily.barOf(daily.dateOf(index)), `day ${index}`).toBe(index);
      expect(minutes.barOf(minutes.dateOf(index)), `minute ${index}`).toBe(index);
    }
    expect([daily.type, daily.dateOf(119)]).toEqual(['date', '2026-01-21']);
    expect([minutes.type, minutes.dateOf(0), minutes.dateOf(75)]).toEqual(['datetime-local', '2026-01-19T09:15', '2026-01-20T09:15']);
    expect(minutes.barOf('2026-01-21T09:20')).toBe(151);
  });

  it('goes to the bar that holds it, and to none before the first bar', () => {
    expect(daily.dateOf(daily.barOf('2026-01-18')!)).toBe('2026-01-16');
    expect(minutes.dateOf(minutes.barOf('2026-01-19T10:03')!)).toBe('2026-01-19T10:00');
    expect(minutes.dateOf(minutes.barOf('2026-01-20T16:00')!)).toBe('2026-01-20T15:25');
    expect(daily.barOf('1999-01-01')).toBeNull();
    expect(minutes.barOf('2026-01-18T10:00')).toBeNull();
    expect(daily.barOf('')).toBeNull();
  });

  it('stays on the typed day when its time is before the first bar of that day', () => {
    // The test in the application of 31 December 2026: the broker's 5 minute bars carry the time they
    // end, the first one 09:20, and 09:15 two weeks ahead was saved as 15:40 of the day before.
    const shifted = (bar: OHLCBar): OHLCBar => {
      const timestamp = bar.timestamp + 5 * 60_000;
      return { ...bar, timestamp, date: new Date(timestamp + 5.5 * 3_600_000).toISOString().slice(0, 19) };
    };
    const byEnd = barDatesOf(intraday.map(shifted), barCalendarForExchange('NSE', '5m'))!;
    const placeOf = (date: string) => byEnd.dateOf(byEnd.barOf(date)!);
    // Two weeks ahead, the next day, a day that is loaded, and the first day of the chart.
    for (const day of ['2026-02-03', '2026-01-21', '2026-01-20', '2026-01-19']) {
      expect(placeOf(`${day}T09:15`), day).toBe(`${day}T09:20`);
      expect(placeOf(`${day}T03:00`), day).toBe(`${day}T09:20`);
      expect(placeOf(`${day}T09:20`), day).toBe(`${day}T09:20`);
      expect(placeOf(`${day}T18:00`), day).toBe(`${day}T15:30`);
    }
    // A Saturday has no bar of its own: it goes to the last one before it, ahead of the chart too.
    expect(placeOf('2026-01-24T09:15')).toBe('2026-01-23T15:30');
    expect(byEnd.barOf('2026-01-18T09:15')).toBeNull();
    // With bars that carry the time they begin, 09:15 is the first bar itself.
    expect(minutes.dateOf(minutes.barOf('2026-01-20T03:00')!)).toBe('2026-01-20T09:15');
    // A day of which older bars are not loaded: what lies before them is not known to be its first bar.
    const cut = barDatesOf(intraday.slice(30).map((bar, index) => (index === 0 ? { ...bar, olderBarsNotLoaded: true } : bar)), barCalendarForExchange('NSE', '5m'))!;
    expect(cut.barOf('2026-01-19T09:15')).toBeNull();
  });

  it('is not taken when it is too far ahead to be kept', () => {
    const vertical = drawingOf('vline');
    for (const date of ['2026-03-20', '2029-01-01', '2044-12-30']) {
      const index = daily.barOf(date)!;
      const placed = edited(vertical, () => ({ barIndex: String(index) })) as Extract<ChartDrawing, { kind: 'vline' }>;
      expect(daily.dateOf(placed.barIndex), date).toBe(daily.dateOf(index));
    }
    expect(daily.barOf('2050-01-01')).toBeNull();
    expect(minutes.barOf('2026-02-10T09:15')).toBeGreaterThan(150 + 500);
    expect(minutes.barOf('2027-01-19T09:15')).toBeNull();
  });

  it('finds the week or the month that holds a day', () => {
    const weekOf = (date: string) => ({ ...bars[0], date, timestamp: new Date(`${date}T00:00:00`).getTime() });
    const weekly = barDatesOf(['2026-01-05', '2026-01-13', '2026-01-19'].map(weekOf), barCalendarForExchange('NSE', 'W'))!;
    // The week of the 13th begins on Monday the 12th, a day without trading.
    expect(['2026-01-05', '2026-01-09', '2026-01-12', '2026-01-15', '2026-01-19', '2026-01-23'].map(weekly.barOf)).toEqual([0, 0, 1, 1, 2, 2]);
  });

  it('is not used where several bars can have one time', () => {
    expect(barDatesOf([], {})).toBeNull();
    expect(barDatesOf(intraday, barCalendarForExchange('NSE', '100t'))).toBeNull();
    expect(barDatesOf(bars.map((bar) => ({ ...bar, renkoSourceTimestamp: bar.timestamp })), {})).toBeNull();
  });

  it('moves the start and the end of a position, and keeps the end after the start', () => {
    const position = drawingOf('longPosition') as Extract<ChartDrawing, { kind: 'longPosition' }>;
    const at = (from: number, to: number) => (state: DrawingPropertiesState) => ({
      anchorCoordinates: state.anchorCoordinates.map((anchor, index) => ({ ...anchor, barIndex: String(index === 0 ? from : index === 1 ? to : anchor.barIndex) })),
    });
    const moved = edited(position, at(20, 125)) as typeof position;
    expect(moved.anchors.map((anchor) => anchor.barIndex)).toEqual([20, 125, 125]);
    expect(moved.anchors.map((anchor) => anchor.price)).toEqual(position.anchors.map((anchor) => anchor.price));
    expect(moved.anchors[0].timestamp).toBe(bars[20].timestamp);
    expect(moved.anchors[2].timestamp).toBe(moved.anchors[1].timestamp);
    expect(edit(position, at(60, 60))).toEqual({ error: 'A position must end after the bar it begins on. Nothing was saved.' });
  });
});

describe('the size of a position', () => {
  const position = { ...drawingOf('longPosition'), anchors: [{ barIndex: 40, price: 100 }, { barIndex: 60, price: 115 }, { barIndex: 60, price: 95 }] } as ChartDrawing;
  const size = (patch: object) => (state: DrawingPropertiesState) => ({ positionSizing: { ...state.positionSizing, ...patch } });
  const wordsOf = (drawing: ChartDrawing) => painted(drawing).filter((entry) => entry.startsWith('text')).join();

  it.each([
    // 1% of 1,00,000 is 1,000, and one share loses 5.
    [{ account: '100000', risk: '1' }, 'Qty 200', '+₹3,000', '-₹1,000'],
    [{ risk: '999', riskUnit: 'amount' }, 'Qty 199', '+₹2,985', '-₹995.00'],
    [{ account: '100000', risk: '1', lot: '75' }, 'Qty 150', '+₹2,250', '-₹750.00'],
    [{ account: '100000', risk: '1', lot: '75', quantity: '40' }, 'Qty 40', '+₹600.00', '-₹200.00'],
    [{ risk: '100', riskUnit: 'amount', lot: '75' }, 'Qty 0', '+₹0.00', '-₹0.00'],
  ])('%j gives %s', (patch, quantity, profit, loss) => {
    const words = wordsOf(edited(position, size(patch)));
    for (const word of [quantity, profit, loss]) expect(words).toContain(word);
  });

  it('is left out until there is enough to work it out, and is taken out again', () => {
    expect(edited(position, size({})).toolSettings).toBeUndefined();
    expect(wordsOf(edited(position, size({ account: '100000' })))).not.toContain('Qty');
    const sized = edited(position, size({ account: '100000', risk: '1' }));
    expect(edited(sized, size({ account: '', risk: '' })).toolSettings).toBeUndefined();
  });

  it('is refused with a reason when it is no number above 0, and the chart goes on showing the other edits', () => {
    for (const patch of [{ account: '-5' }, { risk: '0' }, { lot: 'x' }, { quantity: '-1' }]) {
      expect(edit(position, size(patch))).toEqual({ error: expect.stringContaining('must be more than 0, or empty') });
    }
    const opened = createDrawingPropertiesState(position);
    const shown = previewDrawingProperties(position, opened, { ...opened, color: '#ff0000', positionStop: '90', ...size({ risk: '0' })(opened) }, bars);
    expect(shown).toMatchObject({ color: '#ff0000' });
    expect(shown && 'anchors' in shown && shown.anchors[2].price).toBe(90);
  });

  it('is kept as the default for new ones, and by a locked one', () => {
    const sized = edited(position, size({ account: '100000', risk: '1' }));
    saveMyDefaultDrawingStyle('longPosition', createDrawingPropertiesState(sized));
    expect(withMyDefaultStyle(position).toolSettings).toEqual(sized.toolSettings);
    removeMyDefaultDrawingStyle('longPosition');
    expect(edited({ ...position, locked: true } as ChartDrawing, size({ quantity: '5' })).toolSettings).toEqual({ position: { quantity: 5 } });
  });

  it('stays when a template or "Reset to default" changes the colours, and a template carries no quantity', () => {
    const sized = edited(position, size({ account: '100000', risk: '1' }));
    const opened = createDrawingPropertiesState(sized);
    const blue = extractTemplateStyle({ ...createDrawingPropertiesState(position), color: '#0000ff' });
    expect(withTemplateStyle(sized, opened, blue)).toMatchObject({ color: '#0000ff', positionSizing: opened.positionSizing });
    expect(withTickAnvilStyle(sized, opened).positionSizing).toEqual(opened.positionSizing);
    const other = extractTemplateStyle(createDrawingPropertiesState(edited(sized, size({ account: '500000', quantity: '40' }))));
    expect(withTemplateStyle(sized, opened, other).positionSizing).toEqual(opened.positionSizing);
    // One without a size of its own takes the account and the risk, and not the quantity of another trade.
    expect(withTemplateStyle(position, createDrawingPropertiesState(position), other).positionSizing)
      .toEqual({ account: '500000', risk: '1', riskUnit: 'percent', lot: '', quantity: '' });
  });

  it('a level dragged against an entry that is only typed yet is saved with that entry', () => {
    const typed = edited(position, () => ({ positionEntry: '105' })) as Extract<ChartDrawing, { kind: 'longPosition' }>;
    const pricesOf = (drawing: ChartDrawing) => ('anchors' in drawing ? drawing.anchors.map(({ price }) => price) : []);
    const stopAt = (price: number) => ({ ...typed, anchors: typed.anchors.map((anchor, index) => (index === 2 ? { ...anchor, price } : anchor)) });
    expect(pricesOf(savedAfterDrag(position, typed, stopAt(103)))).toEqual([105, 115, 103]);
    // Where it fits the saved entry, that one stays, and what is typed waits for OK.
    expect(pricesOf(savedAfterDrag(position, typed, stopAt(97)))).toEqual([100, 115, 97]);
  });

  it.each([
    ['longPosition', { positionTarget: '90' }, 'the target is above the entry'],
    ['longPosition', { positionStop: '100' }, 'the target is above the entry'],
    ['longPosition', { positionEntry: '120' }, 'the target is above the entry'],
    ['shortPosition', { positionTarget: '110' }, 'the target is below the entry'],
  ] as const)('%s with %j says why it is refused', (kind, patch, reason) => {
    expect(edit(drawingOf(kind), () => patch)).toEqual({ error: expect.stringContaining(reason) });
  });
});

describe('a Text on the chart', () => {
  const text = (rest: object) => ({ ...drawingOf('text'), fontSize: 13, ...rest }) as Extract<ChartDrawing, { kind: 'text' }>;
  const boxOf = (drawing: ReturnType<typeof text>) => getTextBoxBounds(drawing, scaleX, pane.scaleY);

  it('grows with its lines and is never cut', () => {
    const one = boxOf(text({ text: 'Buy' }));
    const three = boxOf(text({ text: 'Buy\nabove\n105' }));
    expect(three.height).toBeGreaterThan(one.height + 30);
    expect(three.top + three.height).toBeCloseTo(one.top + one.height);
    expect(painted(text({ text: 'Buy\nabove\n105' })).filter((entry) => entry.startsWith('text')).map((entry) => entry.split(' ').at(-3))).toEqual(['Buy', 'above', '105']);
    // An older Text has a box of 180 by 32. Its words fold in that width and are all shown.
    const long = text({ text: 'A long note about this level that does not fit in one line of the box', width: 180, height: 32 });
    expect(boxOf(long).width).toBe(180);
    expect(boxOf(long).height).toBeGreaterThan(40);
    expect(painted(long).filter((entry) => entry.startsWith('text')).length).toBeGreaterThan(1);
  });

  it('gets a background and a border that fit the words', () => {
    const plain = text({ text: 'TP' });
    const boxed = edited(edited(plain, fill('background', { visible: true, color: '#ffcc00', opacity: 0.4 })), line('border', { visible: true, color: '#ff0000', lineWidth: 2 }));
    expect(painted(plain).some((entry) => entry.startsWith('area #') && !entry.includes('arc'))).toBe(false);
    expect(painted(boxed).join()).toContain('area #ffcc00 0.400');
    expect(painted(boxed).join()).toContain('line #ff0000 1.000 2');
    expect(boxOf(boxed as typeof plain).width).toBeLessThan(boxOf(plain).width);
  });
});

it('covers every Fibonacci tool in the menu with levels, but the fixed old projection and the spiral', () => {
  expect(KINDS.filter((kind) => isFibonacciToolKind(kind) && !LEVEL_KINDS.includes(kind)).sort()).toEqual(['fibExtension', 'fibSpiral']);
});
