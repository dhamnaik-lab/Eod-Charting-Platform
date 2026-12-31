import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChartDrawing } from '@/engine/types';
import { copyChartTab } from '@/features/charts/chartTabWorkspaceService';

// H-20 and H-21 of the drawing tools audit, in the real chart store: a drawing stays on its candles when
// the prices of the chart change, and it stays with its symbol when its chart is closed.

const DAY_MS = 86_400_000;
const day = (index: number) => new Date(Date.UTC(2025, 0, 1) + index * DAY_MS).toISOString().slice(0, 10);
const platform = vi.hoisted(() => ({
  open: 'E:\\db\\eod',
  settings: {} as Record<string, Map<string, string>>,
  writes: [] as string[],
  unreadable: false,
  failWrites: false,
}));
vi.mock('@/platform', async (importOriginal) => {
  const settings = () => (platform.settings[platform.open] ??= new Map([['default_price_mode', 'raw']]));
  const api = {
    getAppSnapshot: async () => ({ activeDatabasePath: platform.open, knownDatabases: [], dbStats: null, watchlists: [], theme: 'dark' }),
    getDbStats: async () => null,
    listWatchlists: async () => [],
    getWatchlists: async () => [],
    getIntradaySettings: async () => { throw new Error('no settings in this test'); },
    getSetting: async (key: string) => {
      if (platform.unreadable && key === 'drawings.bySymbol.v1') throw new Error('disk error');
      return settings().get(key) ?? null;
    },
    setSetting: async ({ key, value, expectedDatabasePath }: { key: string; value: string; expectedDatabasePath?: string }) => {
      if (expectedDatabasePath && expectedDatabasePath !== platform.open) throw new Error('WORKSPACE_DATABASE_CHANGED');
      if (platform.failWrites && key === 'drawings.bySymbol.v1') throw new Error('disk is full');
      settings().set(key, value);
      platform.writes.push(key);
      return { success: true };
    },
    // 100 days at 1000, a 1:5 split, then 100 days at 200.
    getEodData: async ({ symbol, exchange, adjusted }: { symbol: string; exchange: string; adjusted: boolean }) => ({
      instrument: { symbol, exchange, name: symbol },
      bars: Array.from({ length: 200 }, (_, index) => {
        const price = (200 + (index % 5)) * (index < 100 && !adjusted ? 5 : 1);
        return { date: day(index), open: price, high: price, low: price, close: price, volume: 1 };
      }),
      events: [],
      adjusted,
      includeDividendAdjustments: false,
      includeRightsAdjustments: false,
    }),
  };
  return { ...(await importOriginal<object>()), getDesktopApi: () => api, requireDesktopApi: () => api };
});

import { saveWaitingWorkspaceChange, useChartStore } from '@/store/chartStore';
import { useUiStore } from '@/store/uiStore';

const KEY = 'drawings.bySymbol.v1';
const NSE = (symbol: string) => ({ symbol, exchange: 'NSE' });
const store = () => useChartStore.getState();
const tabOf = (id: string) => store().chartTabs.find((tab) => tab.id === id)!;
const active = () => tabOf(store().activeChartTabId);
const ids = (id: string) => tabOf(id).drawings.map((drawing) => drawing.id);
const saved = () => JSON.parse(platform.settings[platform.open]!.get(KEY)!) as { shared: boolean; symbols: Record<string, ChartDrawing[]> };
const savedIds = (symbol: string) => (saved().symbols[`NSE:${symbol}`] ?? []).map((drawing) => drawing.id);
const level = (id: string, price = 200) => ({ id, kind: 'hline', price, color: '#fff', locked: false }) as ChartDrawing;
const timeOf = (index: number) => active().displayBars[index]!.timestamp;
const trend = (id: string, from: number, to: number, price: number): ChartDrawing => ({
  id, kind: 'trendline', color: '#fff', locked: false,
  startIndex: from, startPrice: price, startTimestamp: timeOf(from), endIndex: to, endPrice: price, endTimestamp: timeOf(to),
}) as ChartDrawing;
const wait = (ms = 0) => vi.advanceTimersByTimeAsync(ms);
const open = async (symbol: string) => { await store().loadInstrument(NSE(symbol)); await wait(10); };
const newChart = async (symbol?: string) => {
  store().createChartTab();
  if (symbol) await open(symbol);
  return store().activeChartTabId;
};
const start = async (path = platform.open) => {
  platform.open = path;
  await store().refreshSnapshot();
  await wait(100);
};
const restart = async () => {
  await saveWaitingWorkspaceChange(true);
  useChartStore.setState({ snapshot: null });
  await start();
};

const initial = useChartStore.getState();
beforeEach(async () => {
  vi.useFakeTimers();
  const stored = new Map<string, string>();
  vi.stubGlobal('window', {
    setTimeout: (run: () => void, ms: number) => setTimeout(run, ms),
    localStorage: { getItem: (key: string) => stored.get(key) ?? null, setItem: (key: string, value: string) => stored.set(key, value) },
  });
  Object.assign(platform, { open: 'E:\\db\\eod', settings: {}, writes: [], unreadable: false, failWrites: false });
  useUiStore.setState({ sharedDrawings: false });
  useChartStore.setState({ ...initial, toasts: [], snapshot: null, adjustedMode: false });
  await start();
});
afterEach(async () => {
  await wait(1_000);
  useChartStore.setState({ ...initial, snapshot: null });
  await wait(5_000);
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('H-20: a drawing stays on its candles', () => {
  beforeEach(() => open('SPLITCO'));

  it('follows Adjusted on and off, with a point before the split and one after it', async () => {
    store().addDrawings([{ ...trend('a', 50, 150, 1000), endPrice: 200 } as ChartDrawing, trend('old', 10, 40, 1000), level('now')]);
    const plain = active().drawings;
    await store().setAdjustedMode(true);
    await wait(10);
    expect(active().displayBars[50]!.close).toBe(200);
    expect(active().drawings).toMatchObject([{ startPrice: 200, endPrice: 200 }, { startPrice: 200, endPrice: 200 }, { price: 200 }]);
    await store().setAdjustedMode(false);
    await wait(10);
    expect(active().drawings).toMatchObject([{ startPrice: 1000, endPrice: 200 }, { startPrice: 1000, endPrice: 1000 }, { price: 200 }]);
    expect(active().drawings.map(({ priceBasis: _basis, ...drawing }) => drawing)).toEqual(plain.map(({ priceBasis: _basis, ...drawing }) => drawing));
  });

  it('puts back an older state with Undo on the prices of now', async () => {
    store().addDrawing(trend('a', 10, 40, 1000));
    store().updateDrawing(trend('a', 10, 40, 900));
    await store().setAdjustedMode(true);
    await wait(10);
    expect(active().drawings).toMatchObject([{ startPrice: 180, endPrice: 180 }]);
    store().undoChartChange();
    expect(active().drawings).toMatchObject([{ startPrice: 200, endPrice: 200 }]);
    store().redoChartChange();
    expect(active().drawings).toMatchObject([{ startPrice: 180, endPrice: 180 }]);
  });

  it('is right after a restart with other prices', async () => {
    store().addDrawing(trend('a', 10, 40, 1000));
    platform.settings[platform.open]!.set('default_price_mode', 'adjusted');
    await restart();
    expect(store().adjustedMode).toBe(true);
    expect(active().displayBars[20]!.close).toBeLessThan(210);
    expect(active().drawings).toMatchObject([{ id: 'a', startPrice: 200, endPrice: 200 }]);
  });

  it('is right on a sheet that was put away on other prices', async () => {
    store().addDrawing(trend('a', 10, 40, 1000));
    const chart = store().activeChartTabId;
    store().saveCurrentAsSheet(chart, 'Other');
    expect(active().drawings).toEqual([]);
    await store().setAdjustedMode(true);
    await wait(10);
    store().loadSheet(chart, active().sheets[0]!.id);
    await wait(10);
    expect(active().drawings).toMatchObject([{ id: 'a', startPrice: 200 }]);
  });
});

describe('H-21: the drawings of a closed chart', () => {
  it('are on the next chart of the symbol, also after a restart', async () => {
    const first = await newChart('AAA');
    store().addDrawings([trend('a', 10, 20, 200), level('b')]);
    store().closeChart(first);
    await restart();
    expect(savedIds('AAA')).toEqual(['a', 'b']);
    await open('AAA');
    expect(ids(store().activeChartTabId)).toEqual(['a', 'b']);
    expect(active().drawings[0]).toMatchObject({ startIndex: 10, endIndex: 20 });
  });

  it('go to one chart only, and not to a chart beside one that has them', async () => {
    const first = await newChart('AAA');
    store().addDrawing(level('a'));
    const beside = await newChart('AAA');
    expect(ids(beside)).toEqual([]);
    store().closeChart(first);
    expect(ids(await newChart('AAA'))).toEqual(['a']);
    expect(ids(await newChart('AAA'))).toEqual([]);
    expect(ids(beside)).toEqual([]);
  });

  it('go when they are deleted, and come back with Undo', async () => {
    await open('AAA');
    store().addDrawings([level('a'), level('b', 201)]);
    store().removeDrawing('a');
    await wait(300);
    expect(savedIds('AAA')).toEqual(['b']);
    store().undoChartChange();
    await wait(300);
    expect(savedIds('AAA')).toEqual(['a', 'b']);
  });

  it('do not come back at the old place when the same one was moved on a copy', async () => {
    const first = await newChart('AAA');
    store().addDrawing(level('a'));
    store().duplicateChartTab(first);
    const copy = store().activeChartTabId;
    expect(ids(copy)).not.toEqual(['a']);
    store().closeChart(first);
    const drawing = active().drawings[0]!;
    store().updateDrawing({ ...drawing, price: 250 } as ChartDrawing);
    expect(ids(await newChart('AAA'))).toEqual([]);
  });

  it('get names of their own when the closed chart comes back beside a chart that has them', async () => {
    const first = await newChart('AAA');
    store().addDrawing(level('a'));
    store().closeChart(first);
    const second = await newChart('AAA');
    expect(ids(second)).toEqual(['a']);
    store().reopenClosedChartTab();
    await wait(10);
    const reopened = active();
    expect(reopened.drawings).toHaveLength(1);
    expect(reopened.drawings[0]!.id).not.toBe('a');
  });

  it('keep their names when the closed chart comes back alone', async () => {
    const first = await newChart('AAA');
    store().addDrawing(level('a'));
    store().closeChart(first);
    store().reopenClosedChartTab();
    await wait(10);
    expect(ids(store().activeChartTabId)).toEqual(['a']);
  });

  it('leave those in the pane of an indicator with their chart', async () => {
    const first = await newChart('AAA');
    store().addDrawings([{ ...level('rsi', 70), paneId: 'indicator-1' } as ChartDrawing, level('a')]);
    store().closeChart(first);
    expect(ids(await newChart('AAA'))).toEqual(['a']);
  });
});

describe('H-21: the same drawings on all charts of a symbol', () => {
  let left: string;
  let right: string;
  beforeEach(async () => {
    left = await newChart('AAA');
    store().addDrawing(level('a'));
    right = await newChart('AAA');
    store().addDrawing(level('b', 201));
  });

  it('puts the drawings of all charts together, and follows every change', async () => {
    store().toggleSharedDrawings();
    expect(ids(left)).toEqual(['a', 'b']);
    expect(ids(right)).toEqual(['a', 'b']);
    store().addDrawing(trend('c', 5, 9, 200));
    expect(ids(left)).toEqual(['a', 'b', 'c']);
    store().updateDrawing({ ...level('a'), price: 205 } as ChartDrawing, left);
    expect(tabOf(right).drawings[0]).toMatchObject({ id: 'a', price: 205 });
    store().orderDrawing('a', 'front', right);
    expect(ids(left)).toEqual(['b', 'c', 'a']);
    store().removeDrawing('b', left);
    expect(ids(right)).toEqual(['c', 'a']);
    store().activateChartTab(left);
    store().undoChartChange();
    expect(ids(right)).toEqual(['b', 'c', 'a']);
  });

  it('places them on the bars of another time frame', async () => {
    store().toggleSharedDrawings();
    store().activateChartTab(left);
    store().addDrawing(trend('c', 50, 90, 200));
    store().activateChartTab(right);
    store().setTimeframe('W');
    store().updateDrawing({ ...tabOf(left).drawings[2]!, color: '#abc' } as ChartDrawing, left);
    const [, , onWeeks] = tabOf(right).drawings as Array<{ startIndex: number; startTimestamp: number }>;
    const onDays = tabOf(left).drawings[2] as unknown as { startIndex: number; startTimestamp: number };
    expect(onWeeks!.startTimestamp).toBe(onDays.startTimestamp);
    expect(onDays.startIndex).toBe(50);
    expect(onWeeks).toMatchObject({ color: '#abc', startIndex: 7 });
  });

  it('is on a chart that shows the symbol again, on a new chart, a copy and a new sheet', async () => {
    store().toggleSharedDrawings();
    await open('BBB');
    expect(ids(right)).toEqual([]);
    store().addDrawing(level('c', 202), left);
    store().removeDrawing('a', left);
    await open('AAA');
    expect(ids(right)).toEqual(['b', 'c']);
    expect(ids(await newChart('AAA'))).toEqual(['b', 'c']);
    store().duplicateChartTab(right);
    expect(ids(store().activeChartTabId)).toEqual(['b', 'c']);
    store().saveCurrentAsSheet(right, 'Other');
    expect(ids(right)).toEqual(['b', 'c']);
    store().removeDrawing('b', left);
    store().loadSheet(right, tabOf(right).sheets[0]!.id);
    expect(ids(right)).toEqual(['c']);
    await wait(300);
    expect(savedIds('AAA')).toEqual(['c']);
  });

  it('takes the same drawing of a copied chart once', () => {
    store().duplicateChartTab(left);
    const copy = store().activeChartTabId;
    expect(ids(copy)).not.toEqual(['a']);
    store().toggleSharedDrawings();
    expect(ids(left)).toHaveLength(2);
    expect(ids(copy)).toEqual(ids(left));
  });

  it('keeps what a sheet that is not shown had, when it is turned on', () => {
    store().saveCurrentAsSheet(right, 'Other');
    store().toggleSharedDrawings();
    expect(ids(left).sort()).toEqual(['a', 'b']);
  });

  it('leaves each chart what it shows when it is turned off, with one owner of each name', async () => {
    store().toggleSharedDrawings();
    store().activateChartTab(left);
    store().toggleSharedDrawings();
    expect(ids(left)).toEqual(['a', 'b']);
    expect(tabOf(right).drawings).toHaveLength(2);
    expect(ids(right).filter((id) => ids(left).includes(id))).toEqual([]);
    store().removeDrawing('a', left);
    expect(tabOf(right).drawings).toHaveLength(2);
    await wait(300);
    expect(saved().shared).toBe(false);
    expect(savedIds('AAA')).toHaveLength(3);
  });

  it('is the same after a restart, also in a database where it was changed while that was closed', async () => {
    store().toggleSharedDrawings();
    await restart();
    expect(ids(left)).toEqual(['a', 'b']);
    expect(ids(right)).toEqual(['a', 'b']);
    // Another database is opened, and there the switch goes off.
    await start('E:\\db\\intraday');
    store().toggleSharedDrawings();
    await start('E:\\db\\eod');
    expect(tabOf(left).drawings).toHaveLength(2);
    expect(new Set([...ids(left), ...ids(right)]).size).toBe(4);
    await start('E:\\db\\intraday');
    store().toggleSharedDrawings();
    await start('E:\\db\\eod');
    expect(ids(left)).toEqual(ids(right));
  });

  it('brings a closed chart back with the drawings of now', async () => {
    store().toggleSharedDrawings();
    store().closeChart(right);
    store().removeDrawing('a', left);
    store().reopenClosedChartTab();
    await wait(10);
    expect(ids(store().activeChartTabId)).toEqual(['b']);
  });

  it('has the prices of each chart', async () => {
    await open('SPLITCO');
    store().toggleSharedDrawings();
    store().addDrawing(trend('c', 10, 40, 1000));
    await store().setAdjustedMode(true);
    await wait(10);
    const third = await newChart('SPLITCO');
    expect(tabOf(third).drawings).toMatchObject([{ id: 'c', startPrice: 200 }]);
  });
});

describe('H-21: the saved drawings of the symbols', () => {
  it('writes nothing for a database without drawings', async () => {
    await open('AAA');
    await wait(300);
    expect(platform.writes).toContain('workspace.chartLayout.v1');
    expect(platform.writes).not.toContain(KEY);
  });

  it('takes the drawings of charts from before there was such a list', async () => {
    await open('AAA');
    store().addDrawing(level('a'));
    await wait(300);
    platform.settings[platform.open]!.delete(KEY);
    await restart();
    store().addDrawing(level('b', 201));
    await wait(300);
    expect(savedIds('AAA')).toEqual(['a', 'b']);
  });

  it('is never written over when it cannot be read, and the charts keep their own drawings', async () => {
    await open('AAA');
    store().addDrawing(level('a'));
    await wait(300);
    const text = platform.settings[platform.open]!.get(KEY);
    platform.unreadable = true;
    await restart();
    expect(ids(store().activeChartTabId)).toEqual(['a']);
    expect(store().toasts.at(-1)?.message).toContain('could not be read');
    store().addDrawing(level('b', 201));
    await wait(300);
    expect(platform.settings[platform.open]!.get(KEY)).toBe(text);
    platform.unreadable = false;
    platform.settings[platform.open]!.set(KEY, '{"version":2,"symbols":{}}');
    await restart();
    store().addDrawing(level('c', 202));
    await wait(300);
    expect(platform.settings[platform.open]!.get(KEY)).toBe('{"version":2,"symbols":{}}');
    expect(ids(store().activeChartTabId)).toEqual(['a', 'b', 'c']);
  });

  it('keeps an entry that this version cannot draw', async () => {
    const strange = { id: 'x', kind: 'triangle', anchors: 'later' };
    platform.settings[platform.open] = new Map([[KEY, JSON.stringify({ version: 1, shared: false, symbols: { 'NSE:AAA': [strange, level('a')] } })]]);
    await restart();
    await open('AAA');
    expect(ids(store().activeChartTabId)).toEqual(['a']);
    store().addDrawing(level('b', 201));
    await wait(300);
    expect(saved().symbols['NSE:AAA']).toContainEqual(strange);
    expect(savedIds('AAA')).toEqual(['a', 'b', 'x']);
  });

  it('says when a save fails, and tries again', async () => {
    await open('AAA');
    platform.failWrites = true;
    store().addDrawing(level('a'));
    await wait(300);
    expect(store().workspaceAutosaveError).toBe('disk is full');
    platform.failWrites = false;
    await wait(5_000);
    expect(savedIds('AAA')).toEqual(['a']);
    expect(store().workspaceAutosaveError).toBeNull();
  });

  it('is of one database', async () => {
    await open('AAA');
    store().addDrawing(level('a'));
    await wait(300);
    await start('E:\\db\\intraday');
    await open('AAA');
    expect(ids(store().activeChartTabId)).toEqual([]);
    await wait(300);
    await start('E:\\db\\eod');
    expect(savedIds('AAA')).toEqual(['a']);
  });
});

it('gives a copy the same names only while the drawings are the same on all charts', async () => {
  await open('AAA');
  store().addDrawing(level('a'));
  expect(copyChartTab(active()).drawings[0]!.id).not.toBe('a');
  store().toggleSharedDrawings();
  expect(copyChartTab(active()).drawings[0]!.id).toBe('a');
});
