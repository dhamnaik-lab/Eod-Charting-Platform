import { describe, expect, it } from 'vitest';
import type { ChartDrawing, OHLCBar, OverlayIndicator } from '@/engine/types';
import type { ChartTabState } from '@/store/chartStoreTypes';
import { createBlankChartTab } from '@/features/charts/chartTabWorkspaceService';
import {
  addTabDrawing,
  addTabIndicatorCatalog,
  applyTimeframeToTab,
  clearTabDrawings,
  clearTabIndicators,
  deleteSelectedTabDrawing,
  moveTabIndicatorPane,
  removeTabIndicator,
  selectTabDrawing,
  setTabChartType,
  setTabIndicatorPaneCollapsed,
  setTabIndicatorPaneHeight,
  setTabPaneScaleOverride,
  toggleTabDrawingLock,
  updateTabDrawing,
  updateTabIndicator,
} from '@/features/charts/chartTabStateMutationService';
import {
  MAX_CHART_HISTORY_STEPS,
  recordDrawingStep,
  recordIndicatorStep,
  redoChartStep,
  redoStepLabel,
  undoChartStep,
  undoStepLabel,
  type DrawingStepOptions,
} from '@/features/charts/chartHistoryService';

const A = { exchange: 'NSE', symbol: 'AAA' };
const B = { exchange: 'NSE', symbol: 'BBB' };

/** Weekdays from Monday 6 October 2025. */
function dailyBars(count: number, from = new Date(2025, 9, 6)): OHLCBar[] {
  const bars: OHLCBar[] = [];
  for (const at = new Date(from); bars.length < count; at.setDate(at.getDate() + 1)) {
    if (at.getDay() === 0 || at.getDay() === 6) continue;
    const date = `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, '0')}-${String(at.getDate()).padStart(2, '0')}`;
    const close = 100 + Math.round(20 * Math.sin(bars.length / 4));
    bars.push({ date, timestamp: at.getTime(), open: close - 1, high: close + 2, low: close - 3, close, volume: 1_000 });
  }
  return bars;
}

const BARS = dailyBars(60);

function chart(bars: OHLCBar[] = BARS): ChartTabState {
  return { ...createBlankChartTab(1), instrument: A, requestedInstrument: A, rawBars: bars, displayBars: bars };
}

const hline = (id: string, price = 100): ChartDrawing => ({ id, kind: 'hline', price, color: '#fff', locked: false });
const trend = (id: string, start: number, end: number, bars = BARS): ChartDrawing => ({
  id, kind: 'trendline', color: '#fff', locked: false,
  startIndex: start, startPrice: 90, endIndex: end, endPrice: 110,
  startTimestamp: bars[Math.min(start, bars.length - 1)].timestamp,
  endTimestamp: bars[Math.min(end, bars.length - 1)].timestamp,
});

const record = (tab: ChartTabState, change: (tab: ChartTabState) => ChartTabState, options?: DrawingStepOptions) =>
  recordDrawingStep(tab, change(tab), options);
const add = (tab: ChartTabState, drawing: ChartDrawing, options?: DrawingStepOptions) =>
  record(tab, (current) => addTabDrawing(current, drawing), options);
const update = (tab: ChartTabState, drawing: ChartDrawing, options?: DrawingStepOptions) =>
  record(tab, (current) => updateTabDrawing(current, drawing), options);
const remove = (tab: ChartTabState, id: string, options?: DrawingStepOptions) =>
  record(selectTabDrawing(tab, id), deleteSelectedTabDrawing, options);
const ids = (tab: ChartTabState) => tab.drawings.map((drawing) => drawing.id);
const stepCount = (tab: ChartTabState) => tab.history?.done.length ?? 0;

/** The tab with another symbol on it, as a symbol change leaves the drawings. */
function show(tab: ChartTabState, instrument: typeof A): ChartTabState {
  const key = `${instrument.exchange}:${instrument.symbol}`;
  return { ...tab, instrument, requestedInstrument: instrument, drawings: tab.drawingScopes[key] ?? [], selectedDrawingId: null };
}

describe('undo and redo of one change', () => {
  const start = add(add(add(chart(), hline('one', 1)), hline('two', 2)), hline('three', 3));

  it.each<[string, (tab: ChartTabState) => ChartTabState, string]>([
    ['add', (tab) => add(tab, trend('new', 5, 20)), 'add Trend Line'],
    ['edit', (tab) => update(tab, { ...hline('two', 2), color: '#f00' }), 'edit Horizontal Line'],
    ['move', (tab) => update(tab, hline('two', 50), { verb: 'move' }), 'move Horizontal Line'],
    ['lock', (tab) => record(tab, (current) => toggleTabDrawingLock(current, 'two')), 'lock Horizontal Line'],
    ['delete', (tab) => remove(tab, 'two'), 'delete Horizontal Line'],
    ['clear', (tab) => record(tab, clearTabDrawings), 'delete 3 drawings'],
  ])('%s', (_name, change, label) => {
    const changed = change(start);
    expect(undoStepLabel(changed)).toBe(label);
    expect(redoStepLabel(changed)).toBeNull();
    const undone = undoChartStep(changed);
    expect(undone.drawings).toEqual(start.drawings);
    expect(undone.drawingScopes['NSE:AAA']).toEqual(undone.drawings);
    expect(redoStepLabel(undone)).toBe(label);
    const redone = redoChartStep(undone);
    expect(redone.drawings).toEqual(changed.drawings);
    expect(redone.drawingScopes).toEqual(changed.drawingScopes);
    expect(redoStepLabel(redone)).toBeNull();
  });

  it('brings a deleted drawing back in its old place and selects it', () => {
    const undone = undoChartStep(remove(start, 'two'));
    expect(ids(undone)).toEqual(['one', 'two', 'three']);
    expect(undone.selectedDrawingId).toBe('two');
    expect(redoChartStep(undone).selectedDrawingId).toBeNull();
  });

  it('selects nothing after a group, so that Delete cannot hit one of it', () => {
    expect(undoChartStep(record(start, clearTabDrawings)).selectedDrawingId).toBeNull();
  });

  it('takes a lock back first, and only then the drawing', () => {
    const locked = record(add(chart(), hline('mine')), (tab) => toggleTabDrawingLock(tab, 'mine'));
    const once = undoChartStep(locked);
    expect(once.drawings).toEqual([hline('mine')]);
    expect(undoChartStep(once).drawings).toEqual([]);
    expect(redoChartStep(redoChartStep(undoChartStep(once))).drawings[0].locked).toBe(true);
  });

  it('adds no step for a save without a change, also when absent fields are written as undefined', () => {
    const saved = update(start, { ...hline('two', 2), lineWidth: undefined, renkoAnchor: undefined } as ChartDrawing);
    expect(stepCount(saved)).toBe(3);
    expect(stepCount(update(start, hline('not there', 7)))).toBe(3);
    expect(stepCount(record({ ...start, selectedDrawingId: null }, deleteSelectedTabDrawing))).toBe(3);
  });

  it('gives the same tab when there is nothing to do, and while the chart has no bars', () => {
    const blank = chart();
    expect(undoChartStep(blank)).toBe(blank);
    expect(redoChartStep(start)).toBe(start);
    const loading = { ...start, displayBars: [] };
    expect(undoChartStep(loading)).toBe(loading);
    expect(undoStepLabel(loading)).toBeNull();
    expect(undoStepLabel(null)).toBeNull();
  });

  it('a new change clears Redo', () => {
    const undone = undoChartStep(undoChartStep(start));
    expect(redoStepLabel(undone)).not.toBeNull();
    const changed = add(undone, hline('other', 9));
    expect(redoStepLabel(changed)).toBeNull();
    expect(ids(undoChartStep(changed))).toEqual(['one']);
  });

  it(`keeps the last ${MAX_CHART_HISTORY_STEPS} steps`, () => {
    let tab = chart();
    for (let index = 0; index < MAX_CHART_HISTORY_STEPS + 5; index += 1) tab = add(tab, hline(`d${index}`, index));
    expect(stepCount(tab)).toBe(MAX_CHART_HISTORY_STEPS);
    while (undoStepLabel(tab)) tab = undoChartStep(tab);
    expect(ids(tab)).toEqual(['d0', 'd1', 'd2', 'd3', 'd4']);
  });
});

describe('updates that belong together', () => {
  it('a drag of 200 updates is one step', () => {
    const start = add(chart(), hline('line', 100));
    let tab = start;
    for (let at = 1; at <= 200; at += 1) tab = update(tab, hline('line', 100 + at), { mergeKey: 'drag:1', verb: 'move' });
    expect(stepCount(tab)).toBe(2);
    expect(undoStepLabel(tab)).toBe('move Horizontal Line');
    const undone = undoChartStep(tab);
    expect(undone.drawings).toEqual(start.drawings);
    expect(redoChartStep(undone).drawings).toEqual([hline('line', 300)]);
  });

  it('two drags are two steps', () => {
    const start = add(chart(), hline('line', 100));
    const twice = update(update(start, hline('line', 110), { mergeKey: 'drag:1' }), hline('line', 120), { mergeKey: 'drag:2' });
    expect(undoChartStep(twice).drawings).toEqual([hline('line', 110)]);
  });

  it('a drag back to the start leaves no step, and going on makes one again', () => {
    const start = add(chart(), hline('line', 100));
    const options = { mergeKey: 'drag:1', verb: 'move' } as const;
    const back = update(update(start, hline('line', 105), options), hline('line', 100), options);
    expect(stepCount(back)).toBe(1);
    const onward = update(back, hline('line', 103), options);
    expect(stepCount(onward)).toBe(2);
    expect(undoChartStep(onward).drawings).toEqual(start.drawings);
  });

  it('a new text is one step with its words, and none when it is cancelled', () => {
    const text = { id: 't', kind: 'text', barIndex: 5, price: 100, color: '#fff', text: '', anchorTimestamp: BARS[5].timestamp } as ChartDrawing;
    const options = { mergeKey: 'text:t' };
    const placed = add(chart(), text, options);
    const typed = update(placed, { ...text, text: 'Breakout' } as ChartDrawing, options);
    expect(stepCount(typed)).toBe(1);
    expect(undoStepLabel(typed)).toBe('add Text');
    expect(undoChartStep(typed).drawings).toEqual([]);
    expect(redoChartStep(undoChartStep(typed)).drawings).toMatchObject([{ id: 't', text: 'Breakout' }]);

    const cancelled = remove(placed, 't', options);
    expect(cancelled.drawings).toEqual([]);
    expect(stepCount(cancelled)).toBe(0);

    const later = update(typed, { ...text, text: 'Changed' } as ChartDrawing);
    expect(undoChartStep(later).drawings).toMatchObject([{ text: 'Breakout' }]);
  });
});

describe('another symbol on the chart', () => {
  it('leaves the steps of the first symbol alone until it is back', () => {
    const onA = add(add(chart(), hline('a1')), hline('a2'));
    const onB = show(onA, B);
    expect(undoStepLabel(onB)).toBeNull();
    expect(undoChartStep(onB)).toBe(onB);

    const withB = add(onB, hline('b1'));
    const undone = undoChartStep(withB);
    expect(undone.drawings).toEqual([]);
    expect(undone.drawingScopes['NSE:AAA'].map((drawing) => drawing.id)).toEqual(['a1', 'a2']);

    const back = undoChartStep(show(undone, A));
    expect(ids(back)).toEqual(['a1']);
    expect(ids(redoChartStep(back))).toEqual(['a1', 'a2']);
    expect(ids(redoChartStep(show(back, B)))).toEqual(['b1']);
  });

  it('keeps the Redo of the other symbol when a new change clears Redo here', () => {
    const undoneOnA = undoChartStep(add(chart(), hline('a1')));
    const changedOnB = add(show(undoneOnA, B), hline('b1'));
    expect(redoStepLabel(changedOnB)).toBeNull();
    expect(ids(redoChartStep(show(changedOnB, A)))).toEqual(['a1']);
  });
});

describe('other bars than the ones a step was made on', () => {
  const lineOf = (tab: ChartTabState) => tab.drawings[0] as Extract<ChartDrawing, { kind: 'trendline' }>;

  it('daily to weekly: the drawing comes back on its week, and on its days after the way back', () => {
    const deleted = remove(add(chart(), trend('line', 12, 33)), 'line');
    const weekly = undoChartStep(applyTimeframeToTab(deleted, 'W'));
    expect([lineOf(weekly).startIndex, lineOf(weekly).endIndex]).toEqual([2, 6]);
    const daily = applyTimeframeToTab(weekly, 'D');
    expect([lineOf(daily).startIndex, lineOf(daily).endIndex]).toEqual([12, 33]);
  });

  it('a step made on weekly bars is undone on daily bars', () => {
    const weekly = applyTimeframeToTab(add(chart(), trend('line', 12, 33)), 'W');
    const week = weekly.displayBars[8];
    const moved = update(weekly, { ...lineOf(weekly), endIndex: 8, endTimestamp: week.timestamp }, { mergeKey: 'drag:1', verb: 'move' });
    const daily = applyTimeframeToTab(moved, 'D');
    expect(lineOf(daily).endIndex).toBe(40);
    expect(lineOf(undoChartStep(daily)).endIndex).toBe(33);
    expect(lineOf(redoChartStep(undoChartStep(daily))).endIndex).toBe(40);
  });

  it('to Renko and back: every point returns to its day', () => {
    const start = add(chart(), trend('line', 12, 33));
    const renko = setTabChartType({ ...remove(start, 'line'), renkoSettings: { ...start.renkoSettings, boxSizeMode: 'traditional', boxSize: 2 }, renkoBrickSize: 2 }, 'renko');
    expect(renko.displayBars.length).not.toBe(BARS.length);
    const undone = undoChartStep(renko);
    expect(undone.displayBars[lineOf(undone).startIndex].timestamp).toBeLessThanOrEqual(BARS[12].timestamp + 86_400_000);
    const candles = setTabChartType(undone, 'candles');
    expect([lineOf(candles).startIndex, lineOf(candles).endIndex]).toEqual([12, 33]);
  });

  it('daily to 5 minutes, before and after older days were loaded: the drawing starts on the first bar of its day', () => {
    const minutes = (from: number, to: number) => BARS.slice(from, to).flatMap((day) => Array.from({ length: 75 }, (_, slot): OHLCBar => {
      const at = new Date(day.timestamp + (555 + slot * 5) * 60_000);
      const clock = `${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}`;
      const dayKey = Date.parse(`${day.date}T00:00:00Z`) / 86_400_000;
      return { ...day, date: `${day.date} ${clock}`, timestamp: at.getTime(), dayKey };
    }));
    const deleted = remove(add(chart(), trend('line', 42, 45)), 'line');
    const newest = { ...deleted, timeframe: '5m' as ChartTabState['timeframe'], displayBars: minutes(40, 48) };
    const undone = undoChartStep(newest);
    expect([lineOf(undone).startIndex, lineOf(undone).endIndex]).toEqual([2 * 75, 5 * 75]);
    const older = undoChartStep({ ...newest, displayBars: minutes(35, 48) });
    expect([lineOf(older).startIndex, lineOf(older).endIndex]).toEqual([7 * 75, 10 * 75]);
    // Its days are not among the loaded ones: it lies before them by the bars of the days between, and is not hidden.
    const before = lineOf(undoChartStep({ ...newest, displayBars: minutes(47, 50) }));
    expect([before.startIndex, before.endIndex, before.offLoadedBars]).toEqual([-5 * 75, -2 * 75, undefined]);
  });

  it('older bars were loaded in front: the drawing keeps its day', () => {
    const late = BARS.slice(20);
    const deleted = remove(add(chart(late), trend('line', 5, 10, late)), 'line');
    const undone = undoChartStep({ ...deleted, rawBars: BARS, displayBars: BARS });
    expect([lineOf(undone).startIndex, lineOf(undone).endIndex]).toEqual([25, 30]);
  });

  it('a point ahead of the last bar stays there, also after a new bar came', () => {
    const early = BARS.slice(0, 50);
    const drawn = trend('line', 40, 56, early);
    const deleted = remove(add(chart(early), drawn), 'line');
    expect(undoChartStep(deleted).drawings).toEqual([drawn]);
    expect(undoChartStep({ ...deleted, displayBars: BARS.slice(0, 51) }).drawings).toEqual([drawn]);
  });

  it('a point ahead goes by its day when the bars that came were other ones than expected', () => {
    const early = BARS.slice(0, 50);
    const drawn = { ...trend('line', 40, 49, early), endIndex: 53, endTimestamp: BARS[53].timestamp } as ChartDrawing;
    const recoloured = update(add(chart(early), drawn), { ...drawn, color: '#f00' });
    // Two of the days that came had no bar.
    const later = BARS.filter((_, index) => index !== 50 && index !== 52);
    const undone = lineOf(undoChartStep({ ...recoloured, displayBars: later }));
    expect([undone.color, undone.startIndex, undone.endIndex]).toEqual(['#fff', 40, 51]);
    expect(later[undone.endIndex].timestamp).toBe(BARS[53].timestamp);
  });

  it('a drawing of an old workspace without times is placed by its day too', () => {
    const { startTimestamp: _start, endTimestamp: _end, ...untimed } = trend('line', 12, 33) as Extract<ChartDrawing, { kind: 'trendline' }>;
    const old = { ...chart(), drawings: [untimed as ChartDrawing], drawingScopes: { 'NSE:AAA': [untimed as ChartDrawing] } };
    const deleted = remove(old, 'line');
    expect(undoChartStep(deleted).drawings).toEqual([untimed]);
    const weekly = undoChartStep(applyTimeframeToTab(deleted, 'W'));
    expect([lineOf(weekly).startIndex, lineOf(weekly).endIndex]).toEqual([2, 6]);
  });
});

describe('indicators', () => {
  const change = (tab: ChartTabState, apply: (tab: ChartTabState) => ChartTabState, movedId?: string) =>
    recordIndicatorStep(tab, apply(tab), movedId);
  const addOf = (tab: ChartTabState, id: Parameters<typeof addTabIndicatorCatalog>[1]) =>
    change(tab, (current) => addTabIndicatorCatalog(current, id));
  const kinds = (tab: ChartTabState) => tab.indicators.map((indicator) => indicator.kind);
  const idOf = (tab: ChartTabState, kind: string) => tab.indicators.find((indicator) => indicator.kind === kind)!.id;
  const settings = ({ indicators, indicatorPaneHeights, collapsedIndicatorPanes, paneScaleOverrides }: ChartTabState) =>
    ({ indicators, indicatorPaneHeights, collapsedIndicatorPanes, paneScaleOverrides });
  /** SMA on the price, RSI and MACD in panes, with a height, a price range and a collapsed pane of their own. */
  function studies(): ChartTabState {
    let tab = addOf(addOf(addOf(chart(), 'sma'), 'rsi'), 'macd');
    tab = setTabIndicatorPaneHeight(tab, 150, idOf(tab, 'RSI'));
    tab = setTabPaneScaleOverride(tab, idOf(tab, 'RSI'), { min: 20, max: 80 });
    tab = setTabPaneScaleOverride(tab, 'price', { min: 50, max: 150 });
    return setTabIndicatorPaneCollapsed(tab, idOf(tab, 'MACD'), true);
  }

  it.each<[string, (tab: ChartTabState) => ChartTabState, RegExp]>([
    ['add', (tab) => addOf(tab, 'atr'), /^add ATR/],
    ['edit', (tab) => change(tab, (now) => updateTabIndicator(now, { ...now.indicators[1], period: 21 } as OverlayIndicator)), /^edit RSI/],
    ['hide', (tab) => change(tab, (now) => updateTabIndicator(now, { ...now.indicators[0], visible: false })), /^hide SMA/],
    ['remove', (tab) => change(tab, (now) => removeTabIndicator(now, idOf(now, 'RSI'))), /^remove RSI/],
    ['move', (tab) => change(tab, (now) => moveTabIndicatorPane(now, idOf(now, 'MACD'), 'up'), idOf(tab, 'MACD')), /^move MACD/],
    ['clear', (tab) => change(tab, clearTabIndicators), /^remove 3 indicators$/],
    ['turn a pane study into one on the price', (tab) => change(tab, (now) => updateTabIndicator(now, { ...now.indicators[1], placement: 'overlay' } as OverlayIndicator)), /^edit RSI/],
  ])('%s: undo and redo give back the studies with their panes', (_name, act, label) => {
    const before = studies();
    const after = act(before);
    expect(undoStepLabel(after)).toMatch(label);
    const undone = undoChartStep(after);
    expect(settings(undone)).toEqual(settings(before));
    expect(redoStepLabel(undone)).toMatch(label);
    const redone = redoChartStep(undone);
    expect(settings(redone)).toEqual(settings(after));
    expect(settings(undoChartStep(redone))).toEqual(settings(before));
  });

  it('says "show" when a hidden study is shown again', () => {
    const hidden = change(studies(), (now) => updateTabIndicator(now, { ...now.indicators[0], visible: false }));
    const shown = change(hidden, (now) => updateTabIndicator(now, { ...now.indicators[0], visible: true }));
    expect(undoStepLabel(shown)).toMatch(/^show SMA/);
  });

  it('keeps what was set on the other panes since, and what was set on a pane before its study went by undo', () => {
    const start = studies();
    const macd = idOf(start, 'MACD');
    const removed = setTabIndicatorPaneHeight(change(start, (now) => removeTabIndicator(now, idOf(now, 'RSI'))), 90, macd);
    expect(undoChartStep(removed).indicatorPaneHeights).toEqual({ [idOf(start, 'RSI')]: 150, [macd]: 90 });

    const added = addOf(chart(), 'rsi');
    const rsi = idOf(added, 'RSI');
    const back = redoChartStep(undoChartStep(setTabPaneScaleOverride(setTabIndicatorPaneHeight(added, 160, rsi), rsi, { min: 10, max: 90 })));
    expect(back.indicatorPaneHeights).toEqual({ [rsi]: 160 });
    expect(back.paneScaleOverrides).toEqual({ [rsi]: { min: 10, max: 90 } });
  });

  it('adds no step for a save without a change', () => {
    const start = studies();
    const count = stepCount(start);
    expect(stepCount(change(start, (now) => updateTabIndicator(now, { ...now.indicators[0] })))).toBe(count);
    expect(stepCount(change(start, (now) => removeTabIndicator(now, 'not there')))).toBe(count);
    expect(stepCount(change(start, (now) => moveTabIndicatorPane(now, idOf(now, 'RSI'), 'up')))).toBe(count);
    expect(stepCount(change(chart(), clearTabIndicators))).toBe(0);
  });

  it('a study that feeds another one works again after undo', () => {
    let tab = addOf(chart(), 'rsi');
    const source = idOf(tab, 'RSI');
    tab = addOf(tab, 'sma');
    tab = change(tab, (now) => updateTabIndicator(now, { ...now.indicators[1], sourceIndicatorId: source } as OverlayIndicator));
    const undone = undoChartStep(change(tab, (now) => removeTabIndicator(now, source)));
    expect(undone.indicators.map((indicator) => indicator.id)).toContain((undone.indicators[1] as { sourceIndicatorId?: string }).sourceIndicatorId);
    expect(kinds(undone)).toEqual(['RSI', 'SMA']);
  });

  it('is one list with the drawings, newest first', () => {
    const tab = add(addOf(add(chart(), hline('first')), 'rsi'), hline('second'));
    const labels: Array<string | null> = [];
    for (let now = tab; undoStepLabel(now); now = undoChartStep(now)) labels.push(undoStepLabel(now)!.split('(')[0]);
    expect(labels).toEqual(['add Horizontal Line', 'add RSI', 'add Horizontal Line']);
    const undone = undoChartStep(undoChartStep(tab));
    expect(ids(undone)).toEqual(['first']);
    expect(kinds(undone)).toEqual([]);
    expect(undone.selectedDrawingId).toBeNull();
    // A new change of either kind clears Redo of both.
    expect(redoStepLabel(addOf(undone, 'atr'))).toBeNull();
    expect(redoStepLabel(add(undone, hline('other')))).toBeNull();
  });

  it('is undone on every symbol, and the drawings of another symbol wait', () => {
    const onA = add(chart(), hline('a1'));
    const onB = addOf(show(onA, B), 'rsi');
    const once = undoChartStep(onB);
    expect(kinds(once)).toEqual([]);
    expect(undoStepLabel(once)).toBeNull();
    expect(undoChartStep(once)).toBe(once);
    const back = show(once, A);
    expect(undoStepLabel(back)).toBe('add Horizontal Line');
    // Redo brings back what was undone last, whatever it was.
    const undone = undoChartStep(back);
    expect(redoStepLabel(undone)).toBe('add Horizontal Line');
    expect(redoStepLabel(redoChartStep(undone))).toMatch(/^add RSI/);
  });

  it('works on a chart without bars, but does not jump over a drawing that has to wait for them', () => {
    const empty = { ...addOf(chart(), 'rsi'), instrument: null, displayBars: [] };
    expect(kinds(undoChartStep(empty))).toEqual([]);
    const loading = { ...add(addOf(chart(), 'rsi'), hline('newest')), displayBars: [] };
    expect(undoStepLabel(loading)).toBeNull();
    expect(undoChartStep(loading)).toBe(loading);
  });

  it('a long series of drawings and studies on two symbols loses nothing', () => {
    const catalog = ['sma', 'rsi', 'macd', 'atr'] as const;
    for (let seed = 1; seed <= 30; seed += 1) {
      let random = seed * 7_919;
      const pick = (limit: number) => {
        random = (random * 48_271) % 2_147_483_647;
        return random % limit;
      };
      let tab = chart();
      for (let count = 0; count < 70; count += 1) {
        const action = pick(12);
        const study = tab.indicators[pick(Math.max(1, tab.indicators.length))];
        if (action === 0) tab = show(tab, tab.instrument!.symbol === 'AAA' ? B : A);
        else if (action === 1) {
          const undone = undoChartStep(tab);
          if (undone !== tab) {
            const again = redoChartStep(undone);
            expect([again.drawings, settings(again)]).toEqual([tab.drawings, settings(tab)]);
          }
          tab = undone;
        } else if (action === 2) tab = redoChartStep(tab);
        else if (action <= 5) tab = add(tab, hline(`${seed}-${count}`, pick(500)));
        else if (action === 6 && tab.drawings.length) tab = remove(tab, tab.drawings[pick(tab.drawings.length)].id);
        else if (action <= 8 || !study) tab = addOf(tab, catalog[pick(catalog.length)]);
        else if (action === 9) tab = change(tab, (now) => removeTabIndicator(now, study.id));
        else if (action === 10) tab = change(tab, (now) => moveTabIndicatorPane(now, study.id, pick(2) ? 'up' : 'down'), study.id);
        else tab = change(tab, (now) => updateTabIndicator(now, { ...study, visible: study.visible === false }));
        expect(tab.drawingScopes[`NSE:${tab.instrument!.symbol}`] ?? []).toEqual(tab.drawings);
      }
      for (const instrument of [A, B]) {
        tab = show(tab, instrument);
        while (undoStepLabel(tab)) tab = undoChartStep(tab);
        expect(tab.drawings).toEqual([]);
        expect(tab.indicators).toEqual([]);
      }
    }
  });
});

it('a long mixed series goes back to the start and forward to the end', () => {
  for (let seed = 1; seed <= 40; seed += 1) {
    let random = seed;
    const pick = (limit: number) => {
      random = (random * 48_271) % 2_147_483_647;
      return random % limit;
    };
    let tab = chart();
    const states = [tab.drawings];
    for (let count = 0; count < 60; count += 1) {
      const target = tab.drawings[pick(Math.max(1, tab.drawings.length))];
      const kind = pick(10);
      let next = tab;
      if (kind < 5 || !target) next = add(tab, pick(2) ? hline(`${seed}-${count}`, pick(500)) : trend(`${seed}-${count}`, pick(30), 30 + pick(30)));
      else if (kind < 7) next = update(tab, { ...target, color: `#${pick(1_000_000)}` });
      else if (kind === 7) next = record(tab, (current) => toggleTabDrawingLock(current, target.id));
      else if (kind === 8) next = remove(tab, target.id);
      else next = record(tab, clearTabDrawings);
      if (stepCount(next) > stepCount(tab)) states.push(next.drawings);
      tab = next;
    }
    for (let at = states.length - 2; at >= 0; at -= 1) {
      tab = undoChartStep(tab);
      expect(tab.drawings).toEqual(states[at]);
    }
    expect(undoStepLabel(tab)).toBeNull();
    for (let at = 1; at < states.length; at += 1) {
      tab = redoChartStep(tab);
      expect(tab.drawings).toEqual(states[at]);
    }
    expect(redoStepLabel(tab)).toBeNull();
  }
});
