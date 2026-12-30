import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChartDrawing, ChartTimeframe, OHLCBar } from '@/engine/types';
import { createDrawingAlertRule } from '@/features/alerts/eodAlerts';
import { buildLoadSheetState, buildSaveCurrentAsSheetState } from '@/features/charts/chartSheetWorkspaceService';
import { createChartTabSessionController } from '@/features/charts/chartTabSessionController';
import { createBlankChartTab } from '@/features/charts/chartTabWorkspaceService';
import {
  MAX_CLOSED_CHART_TABS,
  clearClosedChartTabs,
  restoreClosedChartTabs,
  useClosedChartTabsStore,
  type ClosedChartTabsEntry,
} from '@/features/charts/closedChartTabs';
import { stringifyWorkspaceState } from '@/features/workspace/workspacePersistence';
import type { ChartStoreState, ChartTabState } from '@/store/chartStoreTypes';

// UX-21: a closed chart tab can come back, with what was on it.

const source = (path: string) => readFileSync(resolve(process.cwd(), path), 'utf8');

const bar = (day: number): OHLCBar => ({
  date: `2026-12-0${day}`, timestamp: Date.UTC(2026, 11, day), open: 10, high: 11, low: 9, close: 10, volume: 1,
});
const level = (id: string, price = 10) => ({ id, kind: 'hline', price, color: '#fff', locked: false }) as unknown as ChartDrawing;
const indicator = (id: string) => ({ id, kind: 'SMA', period: 20 }) as unknown as ChartTabState['indicators'][number];

const tab = (id: string, symbol: string, timeframe: ChartTimeframe = 'D', over: Partial<ChartTabState> = {}): ChartTabState => ({
  ...createBlankChartTab(1), id, timeframe, title: `NSE:${symbol}`,
  instrument: { symbol, exchange: 'NSE' }, requestedInstrument: { symbol, exchange: 'NSE' },
  rawBars: [bar(1), bar(2), bar(3)], displayBars: [bar(1), bar(2), bar(3)],
  loadedAdjusted: false, loadedDividendAdjusted: false, loadedRightsAdjusted: false,
  ...over,
});

function harness(chartTabs: ChartTabState[], activeChartTabId = chartTabs[0]!.id) {
  let state = {
    chartTabs, activeChartTabId, workspaceLayoutMode: 'single', maximizedChartTabId: null,
    adjustedMode: false, includeDividendAdjustments: false, includeRightsAdjustments: false,
  } as ChartStoreState;
  const messages: ClosedChartTabsEntry[] = [];
  const hydrateChartTabData = vi.fn(async (_tabId: string) => undefined);
  const session = createChartTabSessionController({
    getState: () => state,
    setState: (update) => {
      state = { ...state, ...(typeof update === 'function' ? update(state) : update) };
    },
    resetChartInteractionUi: vi.fn(),
    hydrateChartTabData,
    onChartTabsClosed: (entry) => messages.push(entry),
  });
  const ids = () => state.chartTabs.map((item) => item.id);
  return { session, getState: () => state, messages, hydrateChartTabData, ids };
}

const settle = async () => {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
};

beforeEach(() => clearClosedChartTabs());

describe('UX-21 a closed tab comes back', () => {
  it('closes a tab by the x, by a middle click and by Close tab through the same action, and a grid chart by its own', () => {
    // UX-26: a tab can hold several charts. The tab row closes the whole tab, named by the chart
    // selected in it. The x of a grid chart closes only that chart.
    const tabs = source('src/components/ChartTabs.tsx').replace(/\r\n/g, '\n');
    // Middle click.
    expect(tabs).toMatch(/onAuxClick=\{\(event\) => \{\n\s+if \(event\.button !== 1 \|\| !canCloseChartTab\) return;\n\s+event\.preventDefault\(\);\n\s+closeChartTab\(group\.activeChartId\);/);
    // The x of a tab, and Close tab in the right-click menu.
    expect(tabs.match(/closeChartTab\(group\.activeChartId\)/g)).toHaveLength(2);
    expect(tabs).toContain('closeChartTab(contextMenuChartId)');
    // The x of a grid chart.
    expect(source('src/components/TileHeader.tsx')).toContain('closeChart(tab.id)');
  });

  it('returns a tab closed by a middle click at its old place, with its drawings, indicators and time frame', async () => {
    const closing = tab('two', 'NIFTY', '5m', { drawings: [level('line-1'), level('line-2', 12)], indicators: [indicator('sma-1')] });
    const h = harness([tab('one', 'AAA'), closing, tab('three', 'CCC')], 'two');

    h.session.closeChartTab('two');
    expect(h.ids()).toEqual(['one', 'three']);
    expect(h.messages.map((entry) => entry.message)).toEqual(['Closed NIFTY 5m']);
    // The price bars are not kept.
    const kept = JSON.stringify(useClosedChartTabsStore.getState().entries);
    expect(kept).not.toContain('rawBars');
    expect(kept).not.toContain('displayBars');
    expect(kept).not.toContain('2026-12-01');

    expect(h.session.reopenClosedChartTab()).toBe(true);
    expect(h.ids()).toEqual(['one', 'two', 'three']);
    const back = h.getState().chartTabs[1]!;
    expect(h.getState().activeChartTabId).toBe('two');
    expect(back.instrument).toEqual({ symbol: 'NIFTY', exchange: 'NSE' });
    expect(back.timeframe).toBe('5m');
    expect(back.drawings.map((drawing) => drawing.id)).toEqual(['line-1', 'line-2']);
    expect(back.indicators).toEqual(closing.indicators);
    // The bars are read again.
    expect(back.rawBars).toEqual([]);
    await settle();
    expect(h.hydrateChartTabData).toHaveBeenCalledWith('two');
    // The list is used up.
    expect(h.session.reopenClosedChartTab()).toBe(false);
  });

  it('returns all tabs of Close other tabs together, each at its old place', () => {
    const h = harness([tab('a', 'AAA'), tab('b', 'BBB', 'W'), tab('c', 'CCC'), tab('d', 'DDD', '15m')], 'c');
    h.session.closeOtherChartTabs('c');
    expect(h.ids()).toEqual(['c']);
    expect(h.messages.map((entry) => entry.message)).toEqual(['Closed 3 tabs']);

    expect(h.session.reopenClosedChartTab()).toBe(true);
    expect(h.ids()).toEqual(['a', 'b', 'c', 'd']);
    expect(h.getState().chartTabs.map((item) => item.timeframe)).toEqual(['D', 'W', 'D', '15m']);
    // The chart shown stays the chart shown.
    expect(h.getState().activeChartTabId).toBe('c');
  });

  it('returns the tabs of Close tabs to the right', () => {
    const h = harness([tab('a', 'AAA'), tab('b', 'BBB'), tab('c', 'CCC')], 'a');
    h.session.closeChartTabsToRight('a');
    expect(h.ids()).toEqual(['a']);
    expect(h.session.reopenClosedChartTab()).toBe(true);
    expect(h.ids()).toEqual(['a', 'b', 'c']);
  });

  it('returns a tab after Reset tab to blank beside the blank tab, and replaces nothing', () => {
    const h = harness([tab('a', 'AAA', 'D', { drawings: [level('kept')] }), tab('b', 'BBB')], 'a');
    h.session.resetChartTab('a');
    const blankId = h.getState().chartTabs[0]!.id;
    expect(blankId).not.toBe('a');
    expect(h.messages.map((entry) => entry.message)).toEqual(['Reset AAA D to blank']);

    expect(h.session.reopenClosedChartTab()).toBe(true);
    expect(h.ids()).toEqual(['a', blankId, 'b']);
    expect(h.getState().chartTabs[0]!.drawings.map((drawing) => drawing.id)).toEqual(['kept']);
    expect(h.getState().chartTabs[1]!.instrument).toBeNull();
  });

  it('keeps the tabs that a loaded layout replaced as one entry, and returns them beside the tabs of the layout', () => {
    const mine = tab('a', 'AAA', 'D', { drawings: [level('my-line')] });
    const h = harness([mine, tab('b', 'BBB', '5m')], 'a');
    // The layout was saved from this workspace once, so one of its tabs has the id of an open tab.
    const layout = stringifyWorkspaceState({ chartTabs: [tab('a', 'XXX'), tab('x', 'YYY')], activeChartTabId: 'x' });

    h.session.loadWorkspaceFromLayout(layout);
    expect(h.getState().chartTabs.map((item) => item.instrument?.symbol)).toEqual(['XXX', 'YYY']);
    expect(useClosedChartTabsStore.getState().entries).toHaveLength(1);
    expect(h.messages.map((entry) => entry.message)).toEqual(['The loaded layout replaced 2 tabs']);

    expect(h.session.reopenClosedChartTab()).toBe(true);
    const tabs = h.getState().chartTabs;
    expect(tabs.map((item) => item.instrument?.symbol)).toEqual(['AAA', 'BBB', 'XXX', 'YYY']);
    // No two tabs with the same id: the old id was in use, so the tab that came back has a new one.
    expect(new Set(tabs.map((item) => item.id)).size).toBe(4);
    expect(tabs[2]!.id).toBe('a');
    expect(tabs[0]!.id).not.toBe('a');
    expect(tabs[1]!.id).toBe('b');
    // The ids of its drawings stay, whatever the id of the tab.
    expect(tabs[0]!.drawings.map((drawing) => drawing.id)).toEqual(['my-line']);
  });

  it('returns a tab with its sheets and the sheet that was shown', () => {
    // A chart opens on the sheet "1" (30 December 2026), so the first "+" keeps that sheet beside the new one.
    let tabs = [tab('s', 'AAA')];
    tabs = buildSaveCurrentAsSheetState(tabs, 's', 'First')!.chartTabs;
    tabs = [{ ...tabs[0]!, drawings: [level('on-first')] }];
    tabs = buildSaveCurrentAsSheetState(tabs, 's', 'Second')!.chartTabs;
    tabs = [{ ...tabs[0]!, drawings: [level('on-second')], indicators: [indicator('rsi-second')] }, tab('other', 'BBB')];
    const [one, first, second] = tabs[0]!.sheets;
    const h = harness(tabs, 'other');

    h.session.closeChartTab('s');
    expect(h.session.reopenClosedChartTab()).toBe(true);

    const back = h.getState().chartTabs[0]!;
    expect(back.id).toBe('s');
    expect(back.sheets.map((sheet) => [sheet.id, sheet.name])).toEqual([[one!.id, '1'], [first!.id, 'First'], [second!.id, 'Second']]);
    expect(back.activeSheetId).toBe(second!.id);
    expect(back.drawings.map((drawing) => drawing.id)).toEqual(['on-second']);
    expect(back.indicators.map((item) => item.id)).toEqual(['rsi-second']);
    // The other sheet still opens with its own drawing.
    const onFirst = buildLoadSheetState(h.getState().chartTabs, 's', first!.id)!.chartTabs[0]!;
    expect(onFirst.drawings.map((drawing) => drawing.id)).toEqual(['on-first']);
    expect(onFirst.activeSheetId).toBe(first!.id);
  });

  it('keeps the id of a drawing with an alert, so the alert stays linked', () => {
    const line = level('alert-line', 10);
    const closing = tab('t', 'AAA', 'D', { drawings: [line] });
    const rule = createDrawingAlertRule(closing.instrument!, line, closing.rawBars as never)!;
    expect(rule.drawingId).toBe('alert-line');
    const h = harness([closing, tab('u', 'BBB')], 'u');

    h.session.closeChartTab('t');
    h.session.reopenClosedChartTab();

    const drawings = h.getState().chartTabs[0]!.drawings;
    expect(drawings.map((drawing) => drawing.id)).toContain(rule.drawingId);
    expect(drawings[0]).toEqual(line);
    // Closing a tab never tells the alerts that a drawing was deleted.
    const controller = source('src/features/charts/chartTabSessionController.ts');
    expect(controller).not.toContain('notifyDrawingsChanged');
  });

  it('does not keep a tab without a symbol', () => {
    const h = harness([tab('a', 'AAA'), { ...createBlankChartTab(2), id: 'blank' }], 'a');
    h.session.closeChartTab('blank');
    expect(h.messages).toEqual([]);
    expect(useClosedChartTabsStore.getState().entries).toEqual([]);
    expect(h.session.reopenClosedChartTab()).toBe(false);
  });

  it('keeps the last 20 closed tabs and lets the oldest go', () => {
    const many = Array.from({ length: 26 }, (_, index) => tab(`t${index}`, `S${index}`));
    const h = harness(many, 't0');
    for (let index = 25; index >= 1; index -= 1) h.session.closeChartTab(`t${index}`);
    const kept = useClosedChartTabsStore.getState().entries;
    expect(kept.reduce((sum, entry) => sum + entry.tabs.length, 0)).toBe(MAX_CLOSED_CHART_TABS);
    // t25 to t21 were closed first, and are gone.
    expect(kept[0]!.tabs[0]!.tab.id).toBe('t20');
    expect(kept[kept.length - 1]!.tabs[0]!.tab.id).toBe('t1');
  });

  it('brings back the tabs of one message by its Undo, and nothing for a message that was used', () => {
    const h = harness([tab('a', 'AAA'), tab('b', 'BBB'), tab('c', 'CCC')], 'a');
    h.session.closeChartTab('b');
    h.session.closeChartTab('c');
    const [closedB] = h.messages;

    expect(h.session.reopenClosedChartTab(closedB!.id)).toBe(true);
    expect(h.ids()).toEqual(['a', 'b']);
    expect(h.session.reopenClosedChartTab(closedB!.id)).toBe(false);
    expect(h.session.reopenClosedChartTab()).toBe(true);
    // Each tab returns to the place it had when it was closed: c was the second tab then.
    expect(h.ids()).toEqual(['a', 'c', 'b']);
  });

  it('gives a new id to a tab that comes back while its id is in use', () => {
    const entry: ClosedChartTabsEntry = (() => {
      const h = harness([tab('dup', 'AAA'), tab('z', 'ZZZ')], 'z');
      h.session.closeChartTab('dup');
      return h.messages[0]!;
    })();
    const { chartTabs, restoredTabIds } = restoreClosedChartTabs([tab('dup', 'OPEN')], entry);
    expect(chartTabs.map((item) => item.instrument?.symbol)).toEqual(['AAA', 'OPEN']);
    expect(restoredTabIds).toHaveLength(1);
    expect(restoredTabIds[0]).not.toBe('dup');
    expect(chartTabs[1]!.id).toBe('dup');
  });

  it('empties the list when another database is opened', () => {
    const h = harness([tab('a', 'AAA'), tab('b', 'BBB')], 'a');
    h.session.closeChartTab('b');
    clearClosedChartTabs();
    expect(h.session.reopenClosedChartTab()).toBe(false);
    const store = source('src/store/chartStore.ts');
    expect(store).toContain('if (nextDatabasePath !== previousDatabasePath) clearClosedChartTabs();');
  });
});
