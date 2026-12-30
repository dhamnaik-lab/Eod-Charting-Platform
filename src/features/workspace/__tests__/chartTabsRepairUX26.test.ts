import { describe, expect, it } from 'vitest';
import type { ChartDrawing } from '@/engine/types';
import { createBlankChartTab } from '@/features/charts/chartTabWorkspaceService';
import {
  addBlankChartGroup,
  addChartToGroup,
  chartGroupCanUseGrid,
  closeChart,
  closeChartGroups,
  closeChartGroupsToRight,
  closeOtherChartGroups,
  copyChartGroup,
  copyChartToNewGroup,
  moveChartGroup,
  moveChartInGroup,
  moveChartToGroup,
  moveChartToNewGroup,
  openChartsAsNewGroup,
  renameChartGroup,
  resetChartGroup,
  selectChart,
  selectChartGroup,
  setChartGroupGrid,
  type GroupedCharts,
} from '@/features/workspace/chartGroupActions';
import {
  MAX_CHARTS_IN_TAB,
  chartGroupAutoName,
  chartsOnScreen,
  repairChartGroups,
  withRepairedChartGroups,
  type ChartGroupState,
} from '@/features/workspace/chartGroups';
import type { ChartTabState } from '@/store/chartStoreTypes';

// UX-26, step 2 of "several charts in one tab": the one rule that keeps charts and tabs
// together, and what can be done with tabs and with the charts in a tab.

const line = (id: string) => ({ id, kind: 'hline', price: 10 }) as unknown as ChartDrawing;
const chart = (id: string, symbol = id.toUpperCase(), over: Partial<ChartTabState> = {}): ChartTabState => ({
  ...createBlankChartTab(1), id, title: `NSE:${symbol}`, instrument: { symbol, exchange: 'NSE' }, ...over,
});
const charts = (...ids: string[]) => ids.map((id) => chart(id));
const group = (id: string, chartIds: string[], over: Partial<ChartGroupState> = {}): ChartGroupState => ({
  id, grid: chartIds.length > 1 ? 'auto' : 'single', activeChartId: chartIds[0]!, chartIds, ...over,
});
const ids = (tabs: ReadonlyArray<{ id: string }>) => tabs.map((tab) => tab.id);
const shape = (groups: readonly ChartGroupState[]) => groups.map((item) => item.chartIds.join(''));

/** Two tabs: a, b and c together, and d alone. */
const twoTabs = (activeChartTabId = 'a') => ({
  chartTabs: charts('a', 'b', 'c', 'd'),
  chartGroups: [group('a', ['a', 'b', 'c']), group('d', ['d'])],
  activeChartTabId,
});

/** Every chart is in exactly one tab, no tab is empty, and the charts of a tab stand next to each other. */
function expectSound(result: { chartTabs: ReadonlyArray<{ id: string }>; chartGroups: readonly ChartGroupState[] }) {
  const placed = result.chartGroups.flatMap((item) => item.chartIds);
  expect(placed).toEqual(ids(result.chartTabs));
  expect(new Set(placed).size).toBe(placed.length);
  for (const item of result.chartGroups) {
    expect(item.chartIds.length).toBeGreaterThan(0);
    expect(item.chartIds).toContain(item.activeChartId);
    expect(item.grid === 'single').toBe(item.chartIds.length === 1);
  }
  expect(new Set(result.chartGroups.map((item) => item.id)).size).toBe(result.chartGroups.length);
}

describe('UX-26 the rule that keeps charts and tabs together', () => {
  it('gives every chart a tab of its own when there are no tabs', () => {
    const chartTabs = charts('a', 'b', 'c');
    for (const chartGroups of [undefined, null, []]) {
      const repaired = repairChartGroups({ chartTabs, chartGroups, activeChartTabId: 'b' });
      expect(repaired.chartTabs).toBe(chartTabs);
      expect(repaired.chartGroups).toEqual([group('a', ['a']), group('b', ['b']), group('c', ['c'])]);
      expect(repaired.workspaceLayoutMode).toBe('single');
      expectSound(repaired);
    }
  });

  it('returns what it was given when nothing has to change', () => {
    const state = twoTabs();
    const repaired = repairChartGroups(state);
    expect(repaired.chartTabs).toBe(state.chartTabs);
    expect(repaired.chartGroups).toBe(state.chartGroups);
    expect(repaired.chartGroups[0]).toBe(state.chartGroups[0]);
    expect(repaired.workspaceLayoutMode).toBe('tile');
    // A tab keeps its object while only another tab changes.
    const selected = repairChartGroups({ ...state, activeChartTabId: 'b' });
    expect(selected.chartGroups[0]).not.toBe(state.chartGroups[0]);
    expect(selected.chartGroups[1]).toBe(state.chartGroups[1]);
  });

  it('gives a chart with a missing tab a tab of its own, and drops a tab without charts', () => {
    const repaired = repairChartGroups({
      chartTabs: charts('a', 'b', 'new'),
      chartGroups: [group('a', ['a', 'b']), group('gone', ['x', 'y'])],
      activeChartTabId: 'a',
    });
    expect(shape(repaired.chartGroups)).toEqual(['ab', 'new']);
    expect(repaired.chartGroups[1]).toEqual(group('new', ['new']));
    expectSound(repaired);
  });

  it('puts the charts of a tab next to each other, at the place of its first chart', () => {
    const chartTabs = charts('a', 'x', 'b', 'y', 'c');
    const repaired = repairChartGroups({ chartTabs, chartGroups: [group('a', ['c', 'a', 'b'])], activeChartTabId: 'x' });
    // The order inside a tab is that of the row, not that of the list the tab came with.
    expect(ids(repaired.chartTabs)).toEqual(['a', 'b', 'c', 'x', 'y']);
    expect(shape(repaired.chartGroups)).toEqual(['abc', 'x', 'y']);
    // No chart is copied or lost: the same objects, in another order.
    expect(new Set(repaired.chartTabs)).toEqual(new Set(chartTabs));
    expectSound(repaired);
  });

  it('lets each tab remember its selected chart, and the tab of the active chart select that chart', () => {
    const state = { ...twoTabs('d'), chartGroups: [group('a', ['a', 'b', 'c'], { activeChartId: 'c' }), group('d', ['d'])] };
    expect(repairChartGroups(state).chartGroups[0]!.activeChartId).toBe('c');
    expect(repairChartGroups({ ...state, activeChartTabId: 'b' }).chartGroups[0]!.activeChartId).toBe('b');
    // A remembered chart that is gone gives way to the first chart of the tab.
    const closed = repairChartGroups({ ...state, chartTabs: charts('a', 'b', 'd') });
    expect(closed.chartGroups[0]!.activeChartId).toBe('a');
    // An active chart that is not open changes no tab.
    expect(repairChartGroups({ ...state, activeChartTabId: 'nowhere' }).chartGroups).toBe(state.chartGroups);
  });

  it('gives one chart the grid single, and several a grid with a place for each', () => {
    const grids = (chartIds: string[], grid: ChartGroupState['grid']) =>
      repairChartGroups({ chartTabs: charts(...chartIds), chartGroups: [group('a', chartIds, { grid })], activeChartTabId: 'a' }).chartGroups[0]!.grid;
    expect(grids(['a'], '2x2')).toBe('single');
    expect(grids(['a', 'b'], 'single')).toBe('auto');
    expect(grids(['a', 'b'], '2x2')).toBe('2x2');
    expect(grids(['a', 'b', 'c'], '1+2')).toBe('1+2');
    // A full grid gives way to the automatic one.
    expect(grids(['a', 'b', 'c'], '2x1')).toBe('auto');
    expect(grids(['a', 'b', 'c', 'd', 'e'], '2x2')).toBe('auto');
    expect(grids(['a', 'b'], 'nonsense' as never)).toBe('auto');
  });

  it('keeps a maximized chart only among several charts of the active tab', () => {
    const state = twoTabs('b');
    expect(repairChartGroups({ ...state, maximizedChartTabId: 'b' })).toMatchObject({ maximizedChartTabId: 'b', workspaceLayoutMode: 'single' });
    expect(repairChartGroups({ ...state, maximizedChartTabId: 'd' }).maximizedChartTabId).toBeNull();
    expect(repairChartGroups({ ...state, activeChartTabId: 'd', maximizedChartTabId: 'd' })).toMatchObject({
      maximizedChartTabId: null, workspaceLayoutMode: 'single',
    });
    expect(repairChartGroups({ ...state, maximizedChartTabId: 'gone' }).maximizedChartTabId).toBeNull();
  });

  it.each<[string, unknown]>([
    ['tabs that are not a list', 'broken'],
    ['entries that are not tabs', [null, 7, 'x', { id: 5 }, { grid: '2x2' }, { id: 'no-charts' }]],
    ['a tab whose charts are not a list', [{ id: 'a', grid: 'auto', activeChartId: 'a', chartIds: 'abc' }]],
    ['the same tab twice', [group('a', ['a', 'b']), group('a', ['c', 'd'], { title: 'Second' })]],
    ['two tabs that name the same chart', [group('a', ['a', 'b']), group('z', ['b', 'c'])]],
    ['a tab that names a chart twice', [group('a', ['a', 'a', 'b', 'b'])]],
    ['a tab named like a chart of another tab', [group('c', ['a', 'b']), group('q', ['d'])]],
    ['charts that are not open', [group('a', ['gone', 'a', 'also-gone', 'b']), group('lost', ['lost'])]],
    ['an unknown grid and a remembered chart of another tab', [group('a', ['a', 'b'], { grid: '9x9' as never, activeChartId: 'd' })]],
    ['a name that is not text', [{ ...group('a', ['a', 'b']), title: 42 }]],
  ])('never costs a chart, a drawing or a sheet for damaged tabs: %s', (_name, chartGroups) => {
    const sheet = { id: 's1', name: 'One', createdAt: '2026-12-26', workspace: { version: 1 as const, activeChartTabId: 'a', chartTabs: [], layoutMode: 'single' as const } };
    const chartTabs = [
      chart('a', 'A', { drawings: [line('line-1'), line('line-2')], sheets: [sheet], activeSheetId: 's1' }),
      chart('b', 'B', { drawings: [line('line-3')] }),
      chart('c'),
      chart('d'),
    ];
    const repaired = repairChartGroups({ chartTabs, chartGroups: chartGroups as never, activeChartTabId: 'a' });
    expectSound(repaired);
    // Every chart is still there, as the same object: its drawings, their ids and its sheets are untouched.
    expect(new Set(repaired.chartTabs)).toEqual(new Set(chartTabs));
    expect(repaired.chartTabs).toHaveLength(4);
    expect(repaired.chartTabs.flatMap((tab) => tab.drawings.map((drawing) => drawing.id)).sort()).toEqual(['line-1', 'line-2', 'line-3']);
    expect(repaired.chartTabs.find((tab) => tab.id === 'a')!.sheets).toEqual([sheet]);
    // Repairing what was repaired changes nothing more.
    const again = repairChartGroups({ ...repaired, activeChartTabId: 'a' });
    expect(again.chartTabs).toBe(repaired.chartTabs);
    expect(again.chartGroups).toBe(repaired.chartGroups);
  });

  it('gives a chart whose id is taken by a tab a tab with another id', () => {
    const repaired = repairChartGroups({
      chartTabs: charts('a', 'b', 'c'),
      chartGroups: [group('c', ['a', 'b'])],
      activeChartTabId: 'a',
    });
    expect(repaired.chartGroups.map((item) => item.id)).toEqual(['c', 'c:own']);
    expectSound(repaired);
  });

  it('keeps a tab that holds more charts than the limit, and shows them all', () => {
    const many = Array.from({ length: MAX_CHARTS_IN_TAB + 3 }, (_, index) => `c${index}`);
    const repaired = repairChartGroups({ chartTabs: charts(...many), chartGroups: [group('c0', many, { grid: '2x2' })], activeChartTabId: 'c0' });
    expect(repaired.chartGroups).toEqual([group('c0', many, { grid: 'auto' })]);
    expect(ids(chartsOnScreen({ ...repaired, activeChartTabId: 'c0' }))).toEqual(many);
  });
});

describe('UX-26 a change of the store, repaired', () => {
  const state = { ...twoTabs(), maximizedChartTabId: null as string | null, workspaceLayoutMode: 'tile' };

  it('passes a change that leaves the list of charts alone, untouched', () => {
    const scrolled = { chartTabs: state.chartTabs.map((tab) => (tab.id === 'b' ? { ...tab, viewport: { startIndex: 3, endIndex: 9 } } : tab)) };
    expect(withRepairedChartGroups(state, scrolled)).toBe(scrolled);
    const other = { isLoadingBars: true } as never;
    expect(withRepairedChartGroups(state, other)).toBe(other);
    expect(withRepairedChartGroups(state, state as never)).toBe(state);
  });

  it('repairs a change that adds, takes away or moves a chart, whoever makes it', () => {
    const added = withRepairedChartGroups(state, { chartTabs: [...state.chartTabs, chart('e')] });
    expect(shape(added.chartGroups as ChartGroupState[])).toEqual(['abc', 'd', 'e']);

    const taken = withRepairedChartGroups(state, { chartTabs: charts('b', 'd'), activeChartTabId: 'd' });
    expect(shape(taken.chartGroups as ChartGroupState[])).toEqual(['b', 'd']);
    expect(taken.workspaceLayoutMode).toBe('single');

    const moved = withRepairedChartGroups(state, { chartTabs: [state.chartTabs[3]!, ...state.chartTabs.slice(0, 3)] });
    expect(shape(moved.chartGroups as ChartGroupState[])).toEqual(['d', 'abc']);
  });

  it('works the layout mode and the maximized chart out, whatever the change says', () => {
    expect(withRepairedChartGroups(state, { workspaceLayoutMode: 'single' }).workspaceLayoutMode).toBe('tile');
    expect(withRepairedChartGroups(state, { activeChartTabId: 'd' })).toMatchObject({ workspaceLayoutMode: 'single' });
    expect(withRepairedChartGroups(state, { maximizedChartTabId: 'c' })).toMatchObject({ workspaceLayoutMode: 'single' });
    expect(withRepairedChartGroups(state, { maximizedChartTabId: 'd' })).toMatchObject({ maximizedChartTabId: null });
    expect(withRepairedChartGroups({ ...state, maximizedChartTabId: 'c' }, { activeChartTabId: 'd' })).toMatchObject({
      maximizedChartTabId: null, workspaceLayoutMode: 'single',
    });
  });

  it('repairs a state that has no tabs yet', () => {
    const bare = { chartTabs: charts('a', 'b'), activeChartTabId: 'a' };
    const patch = withRepairedChartGroups(bare as never, { activeChartTabId: 'b' } as never) as { chartGroups: ChartGroupState[] };
    expect(shape(patch.chartGroups)).toEqual(['a', 'b']);
  });
});

describe('UX-26 the charts on screen', () => {
  it('are every chart of the active tab, or only the maximized one', () => {
    const state = twoTabs('b');
    expect(ids(chartsOnScreen(state))).toEqual(['a', 'b', 'c']);
    expect(ids(chartsOnScreen({ ...state, maximizedChartTabId: 'c' }))).toEqual(['c']);
    expect(ids(chartsOnScreen({ ...state, activeChartTabId: 'd' }))).toEqual(['d']);
    expect(ids(chartsOnScreen({ ...state, activeChartTabId: 'd', maximizedChartTabId: 'c' }))).toEqual(['d']);
    expect(ids(chartsOnScreen({ ...state, chartGroups: null }))).toEqual(['b']);
    expect(chartsOnScreen({ chartTabs: [], chartGroups: [], activeChartTabId: '' })).toEqual([]);
  });
});

describe('UX-26 what can be done with tabs', () => {
  const done = (result: GroupedCharts | null) => {
    expect(result).not.toBeNull();
    expectSound(result!);
    return result!;
  };

  it('selects a chart with its tab, and a tab with the chart it remembers', () => {
    const start = done(selectChart(twoTabs('d'), 'c'));
    expect(start.activeChartTabId).toBe('c');
    const away = done(selectChart(start, 'd'));
    expect(done(selectChartGroup(away, 'a')).activeChartTabId).toBe('c');
    expect(selectChart(start, 'missing')).toBeNull();
    expect(selectChartGroup(start, 'missing')).toBeNull();
  });

  it('closes a whole tab, and shows the tab before it', () => {
    const state = { chartTabs: charts('x', 'a', 'b', 'c', 'd'), chartGroups: [group('x', ['x']), group('a', ['a', 'b', 'c']), group('d', ['d'])], activeChartTabId: 'b' };
    const closed = done(closeChartGroups(state, new Set(['a'])));
    expect(shape(closed.chartGroups)).toEqual(['x', 'd']);
    expect(closed.activeChartTabId).toBe('x');
    // A tab that is not shown closes without a change of what is shown.
    expect(done(closeChartGroups(state, new Set(['d']))).activeChartTabId).toBe('b');
    // The first tab closes: the first one left is shown.
    expect(done(closeChartGroups({ ...state, activeChartTabId: 'x' }, new Set(['x']))).activeChartTabId).toBe('a');
    // At least one tab stays open.
    expect(closeChartGroups(state, new Set(['x', 'a', 'd']))).toBeNull();
    expect(closeChartGroups(state, new Set(['missing']))).toBeNull();
  });

  it('closes one chart, and the tab with its last chart', () => {
    const one = done(closeChart(twoTabs('b'), 'b'));
    expect(shape(one.chartGroups)).toEqual(['ac', 'd']);
    expect(one.activeChartTabId).toBe('a');
    // Another chart of the tab closes: the selected chart stays.
    expect(done(closeChart(twoTabs('b'), 'c')).activeChartTabId).toBe('b');
    const last = done(closeChart(twoTabs('a'), 'd'));
    expect(shape(last.chartGroups)).toEqual(['abc']);
    // The last chart of the last tab stays.
    expect(closeChart({ chartTabs: charts('a'), chartGroups: [group('a', ['a'])], activeChartTabId: 'a' }, 'a')).toBeNull();
  });

  it('closes the other tabs and the tabs to the right as whole tabs', () => {
    const state = { chartTabs: charts('x', 'a', 'b', 'c', 'd'), chartGroups: [group('x', ['x']), group('a', ['a', 'b', 'c']), group('d', ['d'])], activeChartTabId: 'd' };
    const others = done(closeOtherChartGroups(state, 'a'));
    expect(shape(others.chartGroups)).toEqual(['abc']);
    expect(others.activeChartTabId).toBe('a');
    const right = done(closeChartGroupsToRight(state, 'x'));
    expect(shape(right.chartGroups)).toEqual(['x']);
    expect(right.activeChartTabId).toBe('x');
    expect(done(closeChartGroupsToRight({ ...state, activeChartTabId: 'b' }, 'a')).activeChartTabId).toBe('b');
    expect(closeChartGroupsToRight(state, 'd')).toBeNull();
    expect(closeOtherChartGroups({ chartTabs: charts('a'), chartGroups: [group('a', ['a'])], activeChartTabId: 'a' }, 'a')).toBeNull();
  });

  it('resets a tab to one blank chart, at its place', () => {
    const state = { ...twoTabs('b'), chartGroups: [group('a', ['a', 'b', 'c'], { title: 'Banks', grid: '2x2' }), group('d', ['d'])] };
    const reset = done(resetChartGroup(state, 'a'));
    expect(reset.chartTabs).toHaveLength(2);
    expect(reset.chartTabs[0]!.instrument).toBeNull();
    expect(reset.chartTabs[1]!.id).toBe('d');
    expect(reset.chartGroups[0]).toEqual({ id: 'a', grid: 'single', activeChartId: reset.chartTabs[0]!.id, chartIds: [reset.chartTabs[0]!.id] });
    expect(reset.activeChartTabId).toBe(reset.chartTabs[0]!.id);
    expect(done(resetChartGroup({ ...state, activeChartTabId: 'd' }, 'a')).activeChartTabId).toBe('d');
  });

  it('copies only the selected chart into a new tab for + and Same Chart, right of its tab', () => {
    const state = { ...twoTabs('b'), chartTabs: [chart('a'), chart('b', 'B', { drawings: [line('line-1')] }), chart('c'), chart('d')] };
    const copied = done(copyChartToNewGroup(state, 'b'));
    expect(copied.chartTabs).toHaveLength(5);
    expect(copied.chartGroups.map((item) => item.chartIds.length)).toEqual([3, 1, 1]);
    const copy = copied.chartTabs[3]!;
    expect(copied.activeChartTabId).toBe(copy.id);
    expect(copy.id).not.toBe('b');
    expect(copy.instrument).toEqual({ symbol: 'B', exchange: 'NSE' });
    expect(copy.drawings).toEqual([{ ...line('line-1'), id: expect.not.stringMatching(/^line-1$/) }]);
    expect(copy.drawings).not.toBe(state.chartTabs[1]!.drawings);
  });

  it('copies a whole tab with new chart ids for Duplicate Tab, with its grid, name and selected chart', () => {
    const state = { ...twoTabs('a'), chartGroups: [group('a', ['a', 'b', 'c'], { title: 'Banks', grid: '1+2', activeChartId: 'b' }), group('d', ['d'])], activeChartTabId: 'd' };
    const copied = done(copyChartGroup(state, 'a'));
    expect(copied.chartGroups.map((item) => item.chartIds.length)).toEqual([3, 3, 1]);
    const copy = copied.chartGroups[1]!;
    expect(copy).toMatchObject({ title: 'Banks', grid: '1+2' });
    expect(copy.chartIds.some((id) => ['a', 'b', 'c', 'd'].includes(id))).toBe(false);
    expect(new Set(copy.chartIds).size).toBe(3);
    expect(copied.chartTabs.slice(3, 6).map((tab) => tab.instrument?.symbol)).toEqual(['A', 'B', 'C']);
    // The copy is shown, on the copy of the chart that was selected in the tab.
    expect(copied.activeChartTabId).toBe(copy.chartIds[1]);
    expect(copy.activeChartId).toBe(copy.chartIds[1]);
  });

  it('adds a chart to a tab as a copy of the selected chart, up to the limit', () => {
    let state: GroupedCharts = done(addChartToGroup({ chartTabs: charts('a'), chartGroups: [group('a', ['a'])], activeChartTabId: 'a' }, 'a'));
    expect(state.chartGroups).toHaveLength(1);
    expect(state.chartGroups[0]!.grid).toBe('auto');
    expect(state.chartTabs.map((tab) => tab.instrument?.symbol)).toEqual(['A', 'A']);
    // The added chart is the last of the tab and is selected.
    expect(state.activeChartTabId).toBe(state.chartTabs[1]!.id);
    for (let count = 3; count <= MAX_CHARTS_IN_TAB; count += 1) state = done(addChartToGroup(state, 'a'));
    expect(state.chartTabs).toHaveLength(MAX_CHARTS_IN_TAB);
    expect(addChartToGroup(state, 'a')).toBeNull();
    expect(addChartToGroup(state, 'missing')).toBeNull();
  });

  it('sends a tab to Auto-Tile when a chart is added and its grid is full', () => {
    const full = { chartTabs: charts('a', 'b'), chartGroups: [group('a', ['a', 'b'], { grid: '2x1' })], activeChartTabId: 'a' };
    expect(done(addChartToGroup(full, 'a')).chartGroups[0]!.grid).toBe('auto');
    const room = { chartTabs: charts('a', 'b'), chartGroups: [group('a', ['a', 'b'], { grid: '2x2' })], activeChartTabId: 'a' };
    expect(done(addChartToGroup(room, 'a')).chartGroups[0]!.grid).toBe('2x2');
  });

  it('moves a whole tab in the row, with every chart in it', () => {
    const moved = done(moveChartGroup(twoTabs('b'), 'a', 1));
    expect(ids(moved.chartTabs)).toEqual(['d', 'a', 'b', 'c']);
    expect(moved.activeChartTabId).toBe('b');
    expect(moveChartGroup(twoTabs(), 'a', 0)).toBeNull();
    expect(moveChartGroup(twoTabs(), 'missing', 1)).toBeNull();
    expect(done(moveChartGroup(twoTabs(), 'd', -5)).chartGroups.map((item) => item.id)).toEqual(['d', 'a']);
  });

  it('moves a chart left and right in its tab, and not out of it', () => {
    expect(ids(done(moveChartInGroup(twoTabs(), 'a', 1)).chartTabs)).toEqual(['b', 'a', 'c', 'd']);
    expect(ids(done(moveChartInGroup(twoTabs(), 'c', -1)).chartTabs)).toEqual(['a', 'c', 'b', 'd']);
    expect(moveChartInGroup(twoTabs(), 'a', -1)).toBeNull();
    expect(moveChartInGroup(twoTabs(), 'c', 1)).toBeNull();
    expect(moveChartInGroup(twoTabs(), 'd', 1)).toBeNull();
  });

  it('moves a chart to a new tab, right of its tab, and shows it', () => {
    const moved = done(moveChartToNewGroup(twoTabs('a'), 'b'));
    expect(shape(moved.chartGroups)).toEqual(['ac', 'b', 'd']);
    expect(moved.activeChartTabId).toBe('b');
    // The first chart leaves: its old tab keeps its id, and the new tab gets another.
    const first = done(moveChartToNewGroup(twoTabs('a'), 'a'));
    expect(shape(first.chartGroups)).toEqual(['bc', 'a', 'd']);
    expect(first.chartGroups[0]!.id).toBe('a');
    expect(first.chartGroups[1]!.id).not.toBe('a');
    // The only chart of a tab has no tab to leave.
    expect(moveChartToNewGroup(twoTabs(), 'd')).toBeNull();
  });

  it('moves a chart to another tab, and not into a full one', () => {
    const moved = done(moveChartToGroup(twoTabs('a'), 'b', 'd'));
    expect(shape(moved.chartGroups)).toEqual(['ac', 'db']);
    expect(moved.activeChartTabId).toBe('b');
    // The last chart of a tab moves: its tab is gone.
    expect(shape(done(moveChartToGroup(twoTabs('a'), 'd', 'a')).chartGroups)).toEqual(['abcd']);
    expect(moveChartToGroup(twoTabs(), 'b', 'a')).toBeNull();
    const six = Array.from({ length: MAX_CHARTS_IN_TAB }, (_, index) => `f${index}`);
    const full = { chartTabs: charts(...six, 'z'), chartGroups: [group('f0', six), group('z', ['z'])], activeChartTabId: 'z' };
    expect(moveChartToGroup(full, 'z', 'f0')).toBeNull();
  });

  it('gives each tab its own grid, fills a larger grid with blank charts and refuses a smaller one', () => {
    expect(chartGroupCanUseGrid(3, '2x1')).toBe(false);
    expect(chartGroupCanUseGrid(3, '1+2')).toBe(true);
    expect(chartGroupCanUseGrid(6, 'auto')).toBe(true);
    expect(setChartGroupGrid(twoTabs(), 'a', '2x1')).toBeNull();

    const filled = done(setChartGroupGrid(twoTabs('b'), 'a', '2x2'));
    expect(shape(filled.chartGroups).map((text) => text.length > 3)).toEqual([true, false]);
    expect(filled.chartGroups[0]).toMatchObject({ grid: '2x2' });
    expect(filled.chartGroups[0]!.chartIds).toHaveLength(4);
    // The blank chart stands in this tab, and the other tab is as it was.
    expect(filled.chartTabs[3]!.instrument).toBeNull();
    expect(filled.chartGroups[1]).toEqual(group('d', ['d']));
    expect(filled.activeChartTabId).toBe('b');

    const one = done(setChartGroupGrid(twoTabs('d'), 'd', '2x1'));
    expect(one.chartGroups[1]).toMatchObject({ grid: '2x1' });
    expect(one.chartGroups[1]!.chartIds).toHaveLength(2);
    expect(one.chartGroups[0]).toEqual(group('a', ['a', 'b', 'c']));

    expect(done(setChartGroupGrid({ ...twoTabs(), chartGroups: [group('a', ['a', 'b', 'c'], { grid: '1+2' }), group('d', ['d'])] }, 'a', 'auto')).chartGroups[0]!.grid).toBe('auto');
    // The same grid again changes nothing.
    expect(setChartGroupGrid(twoTabs(), 'a', 'auto')).toBeNull();
  });

  it('gives a tab a name of its own, and the automatic one back for an empty name', () => {
    const named = done(renameChartGroup(twoTabs(), 'a', '  Banks  '));
    expect(named.chartGroups[0]!.title).toBe('Banks');
    expect(renameChartGroup(named, 'a', 'Banks')).toBeNull();
    const back = done(renameChartGroup(named, 'a', '   '));
    expect('title' in back.chartGroups[0]!).toBe(false);
    expect(chartGroupAutoName(back.chartGroups[0]!, back.chartTabs[0])).toBe('A \u00b7 3 charts');
    expect(chartGroupAutoName(back.chartGroups[1]!, back.chartTabs[3])).toBeNull();
  });

  it('opens a new tab with one blank chart, and given charts as one new tab', () => {
    const blank = done(addBlankChartGroup(twoTabs('b'), '5m'));
    expect(shape(blank.chartGroups).slice(0, 2)).toEqual(['abc', 'd']);
    expect(blank.chartTabs[4]).toMatchObject({ instrument: null, timeframe: '5m' });
    expect(blank.activeChartTabId).toBe(blank.chartTabs[4]!.id);

    const opened = done(openChartsAsNewGroup(twoTabs('b'), charts('p', 'q', 'r'), '1+2', 'Arranged'));
    expect(shape(opened.chartGroups)).toEqual(['abc', 'd', 'pqr']);
    expect(opened.chartGroups[2]).toMatchObject({ grid: '1+2', title: 'Arranged', activeChartId: 'p' });
    expect(opened.activeChartTabId).toBe('p');
    expect(openChartsAsNewGroup(twoTabs(), [], 'auto')).toBeNull();
  });

  it('works on a state that was never repaired', () => {
    const bare = { chartTabs: charts('a', 'b'), activeChartTabId: 'a' };
    expect(shape(done(addChartToGroup(bare, 'a')).chartGroups).map((text) => text.length > 1)).toEqual([true, false]);
    expect(shape(done(closeChart(bare, 'a')).chartGroups)).toEqual(['b']);
  });
});
