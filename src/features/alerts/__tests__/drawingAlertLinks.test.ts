import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChartDrawing, OHLCBar } from '@/engine/types';
import { buildScaleY } from '@/engine/ScaleManager';
import { createDrawingAlertRule, getDrawingAlertLineValue, normalizeEodAlertRules, type EodAlertRule } from '@/features/alerts/eodAlerts';
import { startDrawingAlertLinks, toAlertBars } from '@/features/alerts/drawingAlertLinks';
import { createBlankChartTab } from '@/features/charts/chartTabWorkspaceService';
import { getActiveChartTab, useChartStore } from '@/store/chartStore';
import type { ChartTabState } from '@/store/chartStoreTypes';
import { getUiStoreState } from '@/store/uiStore';

// Undo design, step 2: alerts follow their drawings, whatever removes, moves or brings them back.
// The real chart store and the real settings service run here; only the settings file is made up.

const platform = vi.hoisted(() => ({ saved: {} as Record<string, unknown>, reads: 0, writes: 0 }));
vi.mock('@/platform', async (importOriginal) => {
  const api = {
    getAppProfileSettings: async () => {
      platform.reads += 1;
      return structuredClone(platform.saved);
    },
    saveAppProfileSettings: async (next: Record<string, unknown>) => {
      platform.writes += 1;
      platform.saved = structuredClone(next);
    },
  };
  return { ...(await importOriginal<object>()), getDesktopApi: () => api, requireDesktopApi: () => api };
});

const INSTRUMENT = { exchange: 'NSE', symbol: 'AAA' };
const dailyBars = (count: number, offset = 0): OHLCBar[] => Array.from({ length: count }, (_, index) => {
  const at = new Date(2026, 0, 1 + index + offset);
  const date = `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, '0')}-${String(at.getDate()).padStart(2, '0')}`;
  return { date, timestamp: at.getTime(), open: 9, high: 12, low: 8, close: 10, volume: 1 };
});
const BARS = dailyBars(60);

const level = (id: string, price = 10): ChartDrawing => ({ id, kind: 'hline', price, color: '#fff', locked: false });
const trend = (id: string, start: number, end: number): ChartDrawing => ({
  id, kind: 'trendline', color: '#fff', locked: false, startIndex: start, startPrice: 9, endIndex: end, endPrice: 11,
  startTimestamp: BARS[start].timestamp, endTimestamp: BARS[end].timestamp,
});

const store = () => useChartStore.getState();
const tab = () => getActiveChartTab(store().chartTabs, store().activeChartTabId)!;
const rules = () => platform.saved.eodAlertRules as EodAlertRule[];
const alertOf = (drawingId: string) => rules().find((rule) => rule.drawingId === drawingId)!;
const state = (drawingId: string) => {
  const { enabled, drawingStatus, drawingMissingAt } = alertOf(drawingId);
  return { enabled, drawingStatus, noted: Boolean(drawingMissingAt) };
};
const ON = { enabled: true, drawingStatus: 'linked', noted: false };
const GONE = { enabled: false, drawingStatus: 'missing', noted: true };
const withoutTimes = ({ updatedAt: _updatedAt, ...rule }: EodAlertRule) => rule;

/** Lets the settings queue finish without letting the time for a move pass. */
const settle = () => vi.advanceTimersByTimeAsync(0);
const waitForMove = () => vi.advanceTimersByTimeAsync(300);

/** Draws, and gives each drawing an alert. */
function drawWithAlerts(...drawings: ChartDrawing[]) {
  drawings.forEach((drawing) => store().addDrawing(drawing));
  platform.saved = {
    ...platform.saved,
    // As the settings service reads them.
    eodAlertRules: normalizeEodAlertRules(
      drawings.map((drawing) => createDrawingAlertRule(INSTRUMENT, drawing, toAlertBars('AAA', tab().displayBars))),
    ),
  };
  platform.reads = 0;
  platform.writes = 0;
}

describe('alerts on drawings', () => {
  const initial = useChartStore.getState();
  let stop: () => void;

  beforeEach(() => {
    vi.useFakeTimers();
    platform.saved = {};
    const chart: ChartTabState = {
      ...createBlankChartTab(1), instrument: INSTRUMENT, requestedInstrument: INSTRUMENT, rawBars: BARS, displayBars: BARS,
    };
    useChartStore.setState({ chartTabs: [chart], activeChartTabId: chart.id });
    stop = startDrawingAlertLinks();
  });

  afterEach(async () => {
    stop();
    await waitForMove();
    vi.useRealTimers();
    getUiStoreState().closeDrawingProperties();
    useChartStore.setState({ chartTabs: initial.chartTabs, activeChartTabId: initial.activeChartTabId });
  });

  // The Tool Dock, the Draw menu, the keyboard, the right-click menu and Drawing Properties all use these.
  it.each<[string, () => void]>([
    ['delete', () => { store().selectDrawing('b'); store().deleteSelectedDrawing(); }],
    ['clear all', () => store().clearDrawings()],
    ['undo of the drawing itself', () => { store().undoChartChange(); }],
  ])('%s switches the alert off, and bringing the drawing back switches it on again', async (_name, removeIt) => {
    drawWithAlerts(trend('a', 5, 20), level('b'));
    const before = rules().map(withoutTimes);
    const undone = _name.startsWith('undo');
    removeIt();
    await settle();
    expect(state('b')).toEqual(GONE);
    expect(state('a')).toEqual(_name === 'clear all' ? GONE : ON);

    if (undone) store().redoChartChange();
    else store().undoChartChange();
    await waitForMove();
    expect(rules().map(withoutTimes)).toEqual(before);

    if (undone) store().undoChartChange();
    else store().redoChartChange();
    await settle();
    expect(state('b')).toEqual(GONE);
  });

  it('leaves an alert off that the user had switched off', async () => {
    drawWithAlerts(level('a'));
    alertOf('a').enabled = false;
    store().clearDrawings();
    await settle();
    expect(state('a')).toEqual(GONE);
    store().undoChartChange();
    await settle();
    expect(state('a')).toEqual({ enabled: false, drawingStatus: 'linked', noted: false });
  });

  it('ends right when delete and undo follow each other at once', async () => {
    drawWithAlerts(level('a'));
    store().clearDrawings();
    store().undoChartChange();
    store().redoChartChange();
    store().undoChartChange();
    await waitForMove();
    expect(state('a')).toEqual(ON);
  });

  it('saves a drag once, with the line it ended on, and undo gives the old line back', async () => {
    drawWithAlerts(trend('a', 5, 20));
    const before = withoutTimes(alertOf('a'));
    for (const end of [21, 25, 30]) {
      store().updateDrawing(trend('a', 5, end), undefined, { mergeKey: 'drag:1', verb: 'move' });
      await vi.advanceTimersByTimeAsync(100);
    }
    expect(platform.writes).toBe(0);
    await waitForMove();
    expect(platform.writes).toBe(1);
    expect(alertOf('a')).toMatchObject({ drawingEndIndex: 30, drawingEndDate: BARS[30].date, ...{ enabled: true } });

    store().undoChartChange();
    await waitForMove();
    expect(withoutTimes(alertOf('a'))).toEqual(before);
    store().redoChartChange();
    await waitForMove();
    expect(alertOf('a').drawingEndDate).toBe(BARS[30].date);
  });

  it('moves two alerts whose drawings change at nearly the same time', async () => {
    drawWithAlerts(level('a', 10), level('b', 20));
    store().updateDrawing(level('a', 11));
    store().updateDrawing(level('b', 21));
    await waitForMove();
    expect([alertOf('a').drawingPrice, alertOf('b').drawingPrice]).toEqual([11, 21]);
    store().undoChartChange();
    store().undoChartChange();
    await waitForMove();
    expect([alertOf('a').drawingPrice, alertOf('b').drawingPrice]).toEqual([10, 20]);
  });

  it('keeps the last move of a drawing that is deleted right after it', async () => {
    drawWithAlerts(level('a', 10));
    store().updateDrawing(level('a', 15));
    store().clearDrawings();
    await waitForMove();
    expect(alertOf('a').drawingPrice).toBe(15);
    expect(state('a')).toEqual(GONE);
    store().undoChartChange();
    await waitForMove();
    expect(alertOf('a').drawingPrice).toBe(15);
    expect(state('a')).toEqual(ON);
  });

  it('reads a move on the bars it was made on, also when the symbol changes at once', async () => {
    drawWithAlerts(trend('a', 5, 20));
    store().updateDrawing(trend('a', 5, 30));
    const other = dailyBars(60, 400);
    useChartStore.setState((current) => ({
      chartTabs: current.chartTabs.map((item) => ({
        ...item, instrument: { exchange: 'NSE', symbol: 'BBB' }, drawings: [], rawBars: other, displayBars: other,
      })),
    }));
    await waitForMove();
    expect(alertOf('a').drawingEndDate).toBe(BARS[30].date);
    expect(state('a')).toEqual(ON);
  });

  it('places a line that was moved on an intraday chart on the daily bars', async () => {
    drawWithAlerts(trend('a', 5, 20));
    const hours = BARS.slice(0, 40).flatMap((day) => [9, 10, 11].map((hour): OHLCBar => ({
      ...day,
      date: `${day.date} ${String(hour).padStart(2, '0')}:00`,
      timestamp: day.timestamp + hour * 3_600_000,
      dayKey: Date.parse(`${day.date}T00:00:00Z`) / 86_400_000,
    })));
    const at = (index: number) => ({ index, timestamp: hours[index].timestamp });
    useChartStore.setState((current) => ({
      chartTabs: current.chartTabs.map((item) => ({ ...item, timeframe: '1h' as ChartTabState['timeframe'], displayBars: hours })),
    }));
    const [start, end] = [at(6 * 3 + 1), at(30 * 3 + 2)];
    store().updateDrawing({
      ...trend('a', 5, 20), startIndex: start.index, startTimestamp: start.timestamp, endIndex: end.index,
      endTimestamp: end.timestamp, intradayAnchors: true,
    } as ChartDrawing);
    await waitForMove();
    expect(alertOf('a')).toMatchObject({ drawingStartDate: BARS[6].date, drawingEndDate: BARS[30].date });
  });

  it('keeps its dates when a drawing on a weekly chart only gets another colour', async () => {
    drawWithAlerts(trend('a', 5, 20), level('b'));
    const before = structuredClone(rules());
    const weeks = BARS.filter((_, index) => index % 7 === 0);
    const { id } = tab();
    useChartStore.setState({
      chartTabs: [{
        ...tab(),
        timeframe: 'W',
        displayBars: weeks,
        drawings: [{ ...trend('a', 5, 20), startIndex: 0, endIndex: 2 } as ChartDrawing, level('b')],
      }],
      activeChartTabId: id,
    });
    store().updateDrawing({ ...tab().drawings[0], color: '#f00' });
    store().updateDrawing({ ...tab().drawings[1], color: '#f00' });
    await waitForMove();
    expect(platform.reads).toBe(0);
    expect(rules()).toEqual(before);
  });

  describe('on a log chart', () => {
    /** As at a start of the application: the saved alerts are read. */
    const startAgain = async () => {
      stop();
      stop = startDrawingAlertLinks();
      await settle();
    };
    const alertBars = () => toAlertBars('AAA', BARS);
    const steep = (id: string, start: number, end: number) => ({ ...trend(id, Math.min(start, 59), Math.min(end, 59)), startIndex: start, endIndex: end, startPrice: 5, endPrice: 80 }) as ChartDrawing;
    const linePrices = (id: string) => [12, 30, 59].map((index) => getDrawingAlertLineValue(alertOf(id), alertBars(), index)!);
    /** What the chart shows: a line that is straight on the screen, read at the place of each bar. */
    const seen = (start: number, end: number, isLog: boolean) => {
      const scale = buildScaleY(BARS, 0, 59, 500, 0.05, 0.05, [], { min: 2, max: 200 }, isLog);
      const [from, to] = [scale.toPixel(5), scale.toPixel(80)];
      return [12, 30, 59].map((index) => scale.toPrice(from + ((to - from) * (index - start)) / (end - start)));
    };
    const same = (left: number[], right: number[]) => left.forEach((value, index) => expect(value).toBeCloseTo(right[index]!, 6));

    it.each([[10, 40], [10, 75], [70, 20]])('counts the line that is seen, from bar %i to bar %i', (start, end) => {
      const drawing = steep('a', start, end);
      for (const isLog of [true, false]) {
        const rule = normalizeEodAlertRules([createDrawingAlertRule(INSTRUMENT, drawing, alertBars(), isLog)])[0]!;
        expect(rule.drawingLogScale).toBe(isLog ? true : undefined);
        same([12, 30, 59].map((index) => getDrawingAlertLineValue(rule, alertBars(), index)!), seen(start, end, isLog));
      }
    });

    it('goes with the scale of the chart, and with a move on it', async () => {
      drawWithAlerts(steep('a', 10, 75), level('b'));
      same(linePrices('a'), seen(10, 75, false));
      store().setLogScale(true);
      await waitForMove();
      same(linePrices('a'), seen(10, 75, true));
      expect(alertOf('b')).not.toHaveProperty('drawingLogScale');
      expect(platform.writes).toBe(1);
      store().updateDrawing({ ...tab().drawings[0], color: '#f00' } as ChartDrawing);
      await waitForMove();
      expect(platform.writes).toBe(1);
      store().updateDrawing({ ...steep('a', 10, 40) });
      await waitForMove();
      same(linePrices('a'), seen(10, 40, true));
      store().setLogScale(false);
      await waitForMove();
      same(linePrices('a'), seen(10, 40, false));
      expect(alertOf('a').drawingLogScale).toBeUndefined();
    });

    it('keeps its dates on a weekly chart that goes to a log scale', async () => {
      drawWithAlerts(trend('a', 5, 20));
      const before = structuredClone(alertOf('a'));
      const weeks = BARS.filter((_, index) => index % 7 === 0);
      useChartStore.setState({
        chartTabs: [{ ...tab(), timeframe: 'W', displayBars: weeks, drawings: [{ ...trend('a', 5, 20), startIndex: 0, endIndex: 2 } as ChartDrawing] }],
        activeChartTabId: tab().id,
      });
      store().setLogScale(true);
      await waitForMove();
      expect(withoutTimes(alertOf('a'))).toEqual({ ...withoutTimes(before), drawingLogScale: true });
    });

    it('is exactly at the price of its ends, so that a close on an end is on the line', () => {
      for (let paise = 5005; paise < 60000; paise += 37) {
        const price = paise / 100;
        const at = (startPrice: number, endPrice: number, index: number) =>
          getDrawingAlertLineValue(createDrawingAlertRule(INSTRUMENT, { ...steep('a', 10, 40), startPrice, endPrice } as ChartDrawing, alertBars(), true)!, alertBars(), index);
        expect([at(price, 80, 10), at(80, price, 40), at(price, price, 25)]).toEqual([price, price, price]);
      }
    });

    it('keeps the prices of the alert when the chart shows others at the switch', async () => {
      const line = { ...trend('a', 5, 50), startPrice: 200, endPrice: 210 } as ChartDrawing;
      drawWithAlerts(line);
      const before = structuredClone(alertOf('a'));
      // Adjusted off: the same line, on the prices before a split.
      useChartStore.setState({ chartTabs: [{ ...tab(), drawings: [{ ...line, startPrice: 1000 } as ChartDrawing] }], activeChartTabId: tab().id });
      store().setLogScale(true);
      await waitForMove();
      expect(withoutTimes(alertOf('a'))).toEqual({ ...withoutTimes(before), drawingLogScale: true });
    });

    it('gives an end after the last bar the price of the new scale, also on a weekly chart', async () => {
      const weeks = BARS.filter((_, index) => index % 7 === 0);
      const line = { ...trend('a', 0, 56), startIndex: 0, endIndex: weeks.length + 9, startPrice: 50, endPrice: 400 } as ChartDrawing;
      useChartStore.setState({ chartTabs: [{ ...tab(), timeframe: 'W', displayBars: weeks }], activeChartTabId: tab().id });
      drawWithAlerts(line);
      const before = structuredClone(alertOf('a'));
      const last = () => getDrawingAlertLineValue(alertOf('a'), toAlertBars('AAA', weeks), weeks.length - 1)!;
      const part = (weeks.length - 1) / (weeks.length + 9);
      expect(last()).toBeCloseTo(50 + 350 * part, 6);
      store().setLogScale(true);
      await waitForMove();
      expect(last()).toBeCloseTo(50 * 8 ** part, 6);
      store().setLogScale(false);
      await waitForMove();
      const { drawingEndPrice, ...rest } = withoutTimes(alertOf('a'));
      const { drawingEndPrice: oldEnd, ...oldRest } = withoutTimes(before);
      expect(drawingEndPrice).toBeCloseTo(oldEnd!, 6);
      expect(normalizeEodAlertRules([{ ...rest, drawingEndPrice: 1 } as EodAlertRule])).toEqual(normalizeEodAlertRules([{ ...oldRest, drawingEndPrice: 1 } as EodAlertRule]));
    });

    it('keeps the points of a line on bricks, of which several can have one date', async () => {
      drawWithAlerts(trend('a', 5, 50));
      const before = structuredClone(alertOf('a'));
      const bricks = [BARS[0], BARS[4], BARS[4]].map((bar) => ({ ...bar }));
      const drawing = { ...trend('a', 5, 50), startIndex: 1, endIndex: 2 } as ChartDrawing;
      useChartStore.setState({ chartTabs: [{ ...tab(), chartType: 'renko', displayBars: bricks, drawings: [drawing] }], activeChartTabId: tab().id });
      store().setLogScale(true);
      await waitForMove();
      expect(withoutTimes(alertOf('a'))).toEqual({ ...withoutTimes(before), drawingLogScale: true });
    });

    it('takes the scale of the chart when its line comes back on one with another', async () => {
      drawWithAlerts(steep('a', 10, 75));
      await startAgain();
      const withLine = tab();
      // Another symbol is shown while the scale changes.
      useChartStore.setState({ chartTabs: [{ ...withLine, drawings: [] }] });
      store().setLogScale(true);
      await waitForMove();
      expect(alertOf('a').drawingLogScale).toBeUndefined();
      useChartStore.setState({ chartTabs: [{ ...tab(), drawings: withLine.drawings }] });
      await waitForMove();
      same(linePrices('a'), seen(10, 75, true));
      expect(platform.writes).toBe(1);
    });

    it('takes the scale of the chart when Undo brings its line back', async () => {
      store().setLogScale(true);
      drawWithAlerts(steep('a', 10, 75));
      await waitForMove();
      store().selectDrawing('a');
      store().deleteSelectedDrawing();
      await waitForMove();
      useChartStore.setState({ chartTabs: [{ ...tab(), logScale: false }] });
      await waitForMove();
      store().undoChartChange();
      await waitForMove();
      await waitForMove();
      expect(state('a')).toEqual(ON);
      expect(alertOf('a').drawingLogScale === true).toBe(tab().logScale);
      same(linePrices('a'), seen(10, 75, tab().logScale));
    });

    it('stays as it is while one chart still shows the line on its scale', async () => {
      drawWithAlerts(steep('a', 10, 75));
      await startAgain();
      const first = tab();
      useChartStore.setState({ chartTabs: [{ ...first, id: 'other', logScale: true }, first], activeChartTabId: 'other' });
      await waitForMove();
      expect(alertOf('a').drawingLogScale).toBeUndefined();
      expect(platform.writes).toBe(0);
      useChartStore.setState({ chartTabs: [{ ...first, id: 'other', logScale: true }] });
      await waitForMove();
      same(linePrices('a'), seen(10, 75, true));
    });

    it('counts a line from zero or below on a regular scale, as the chart does', () => {
      const rule = createDrawingAlertRule(INSTRUMENT, { ...steep('a', 10, 40), startPrice: 0 } as ChartDrawing, alertBars(), true)!;
      expect(getDrawingAlertLineValue(rule, alertBars(), 25)).toBe(40);
    });
  });

  it('writes nothing when no alert changes, and does not read for drawings that cannot have one', async () => {
    drawWithAlerts(level('a'));
    store().toggleDrawingLock('a');
    await waitForMove();
    expect(platform.writes).toBe(0);

    platform.reads = 0;
    store().addDrawing({ id: 'box', kind: 'rect', color: '#fff', startIndex: 1, startPrice: 1, endIndex: 5, endPrice: 5 } as ChartDrawing);
    store().addDrawing(level('new'));
    store().selectDrawing('box');
    store().deleteSelectedDrawing();
    await waitForMove();
    expect(platform.reads).toBe(0);
    store().selectDrawing('new');
    store().deleteSelectedDrawing();
    await waitForMove();
    expect(platform.writes).toBe(0);
    expect(state('a')).toEqual(ON);
  });

  it('keeps the alert on while a copy of the chart still has the drawing', async () => {
    drawWithAlerts(level('a'));
    const first = store().activeChartTabId;
    store().duplicateChartTab(first);
    store().clearDrawings();
    await settle();
    expect(state('a')).toEqual(ON);
    store().activateChartTab(first);
    store().clearDrawings();
    await settle();
    expect(state('a')).toEqual(GONE);
    store().undoChartChange();
    await settle();
    expect(state('a')).toEqual(ON);
  });

  it('counts a saved sheet that is not shown, and not the old copy of the sheet that is shown', async () => {
    drawWithAlerts(level('a'));
    const sheetWith = (drawing: ChartDrawing, id: string) => ({
      id, name: id, createdAt: '', workspace: { version: 1 as const, activeChartTabId: 'x', layoutMode: 'single' as const, chartTabs: [{ drawings: [drawing] }] },
    }) as unknown as ChartTabState['sheets'][number];
    const show = (activeSheetId: string) => useChartStore.setState((current) => ({
      chartTabs: current.chartTabs.map((item) => ({ ...item, sheets: [sheetWith(level('a'), 'one')], activeSheetId })),
    }));
    show('two');
    store().clearDrawings();
    await settle();
    expect(state('a')).toEqual(ON);
    store().undoChartChange();
    show('one');
    store().clearDrawings();
    await settle();
    expect(state('a')).toEqual(GONE);
  });

  it('touches only the alerts of that drawing', async () => {
    drawWithAlerts(level('a'), level('b'));
    const price = { ...alertOf('b'), id: 'price', conditionType: 'price', drawingId: null } as EodAlertRule;
    platform.saved = { ...platform.saved, eodAlertRules: [...rules(), price] };
    const others = rules().slice(1);
    store().selectDrawing('a');
    store().deleteSelectedDrawing();
    await settle();
    expect(rules().slice(1).map(withoutTimes)).toEqual(others.map(withoutTimes));
  });

  it('does not stop the chart when settings cannot be saved', async () => {
    drawWithAlerts(level('a'));
    const saved = platform.saved;
    Object.defineProperty(platform, 'saved', { configurable: true, get: () => { throw new Error('disk'); }, set: () => undefined });
    store().clearDrawings();
    await waitForMove();
    expect(tab().drawings).toEqual([]);
    Object.defineProperty(platform, 'saved', { configurable: true, writable: true, value: saved });
    store().undoChartChange();
    await waitForMove();
    expect(state('a')).toEqual(ON);
  });
});

it('is started once, by the main window', () => {
  const root = readFileSync(resolve(process.cwd(), 'src/RootApp.tsx'), 'utf8');
  expect(root.match(/startDrawingAlertLinks\(\)/g)).toHaveLength(1);
  // The chart itself changes no alert any more when a drawing changes: that left out the Tool Dock and the menu.
  const canvas = readFileSync(resolve(process.cwd(), 'src/components/ChartCanvas.tsx'), 'utf8');
  expect(canvas).not.toContain('drawingMissingAt');
  expect(canvas).not.toContain('buildDrawingAlertGeometryPatch');
});
