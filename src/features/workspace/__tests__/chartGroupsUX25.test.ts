import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { ChartDrawing } from '@/engine/types';
import { getChartsOnScreen, type ChartTilePreset } from '@/features/charts/chartLayoutPresets';
import {
  buildSaveCurrentAsSheetState,
  restoreWorkspaceState,
  serializePersistedSheetWorkspace,
} from '@/features/charts/chartSheetWorkspaceService';
import { createBlankChartTab } from '@/features/charts/chartTabWorkspaceService';
import { deriveChartGroups, readChartGroups, storedWorkspaceHasChartGroups } from '@/features/workspace/chartGroups';
import {
  parsePersistedWorkspace,
  resolveWorkspaceLayoutMode,
  serializeWorkspaceState,
  stringifyWorkspaceState,
  type PersistedChartWorkspace,
} from '@/features/workspace/workspacePersistence';
import type { ChartTabState } from '@/store/chartStoreTypes';

// UX-25, part 2: which charts belong together is worked out at each save and saved with the workspace.

const source = (path: string) => readFileSync(resolve(process.cwd(), path), 'utf8').replace(/\r\n/g, '\n');

const GRIDS: ReadonlyArray<[ChartTilePreset, number]> = [['auto', 6], ['2x1', 2], ['1x2', 2], ['2x2', 4], ['1+2', 3]];

const level = (id: string, price = 10) => ({ id, kind: 'hline', price, color: '#fff', locked: false }) as unknown as ChartDrawing;
const indicator = (id: string) => ({ id, kind: 'SMA', period: 20 }) as unknown as ChartTabState['indicators'][number];

const chart = (index: number, over: Partial<ChartTabState> = {}): ChartTabState => ({
  ...createBlankChartTab(index + 1), id: `t${index}`, title: `NSE:S${index}`,
  instrument: { symbol: `S${index}`, exchange: 'NSE' }, requestedInstrument: { symbol: `S${index}`, exchange: 'NSE' },
  viewport: { startIndex: 10, endIndex: 120 },
  ...over,
});
const charts = (count: number) => Array.from({ length: count }, (_, index) => chart(index));

/**
 * A workspace as an older version saved it: drawings, indicators, sheets on one chart, and a grid.
 * The chart had a drawing before its first sheet, so "+" kept it as the sheet "1" (audit H1 of
 * 30 December 2026); "First" and "Second" are the two sheets made by "+".
 */
function olderWorkspace(): ChartTabState[] {
  let withSheets = [chart(1, { drawings: [level('before-sheets')] })];
  withSheets = buildSaveCurrentAsSheetState(withSheets, 't1', 'First')!.chartTabs;
  withSheets = [{ ...withSheets[0]!, drawings: [level('on-first')], indicators: [indicator('rsi-first')] }];
  withSheets = buildSaveCurrentAsSheetState(withSheets, 't1', 'Second')!.chartTabs;
  withSheets = [{ ...withSheets[0]!, drawings: [level('on-second')] }];
  return [
    chart(0, { drawings: [level('line-a'), level('line-b', 12)], indicators: [indicator('sma-1'), indicator('sma-2')], timeframe: '5m' }),
    withSheets[0]!,
    chart(2, { logScale: true, showVolume: false }),
    chart(3),
    chart(4, { drawings: [level('line-outside-grid')] }),
  ];
}

/** Built once: a sheet gets a new id and time each time it is made. */
const OLDER_WORKSPACE = olderWorkspace();

/** The saved text without the two new fields. */
function withoutGroups(text: string): unknown {
  const workspace = JSON.parse(text) as Record<string, unknown> & { chartTabs: Array<Record<string, unknown>> };
  const { chartGroups: _groups, ...rest } = workspace;
  return { ...rest, chartTabs: workspace.chartTabs.map(({ groupId: _groupId, ...tab }) => tab) };
}

describe('UX-25 working the groups out', () => {
  it('makes each chart a group of its own in single mode', () => {
    const { groups, groupIdByChartId } = deriveChartGroups({
      chartTabs: charts(3), activeChartTabId: 't1', layoutMode: 'single', tilePreset: '2x2',
    });
    expect(groups).toEqual([
      { id: 't0', grid: 'single', activeChartId: 't0' },
      { id: 't1', grid: 'single', activeChartId: 't1' },
      { id: 't2', grid: 'single', activeChartId: 't2' },
    ]);
    expect([...groupIdByChartId]).toEqual([['t0', 't0'], ['t1', 't1'], ['t2', 't2']]);
  });

  describe.each(GRIDS)('grid %s', (grid, slots) => {
    it.each([1, 3, 6, 8])('puts the charts on screen in one group and every other chart in its own, with %i charts', (count) => {
      for (const activeChartTabId of ['t0', `t${count - 1}`]) {
        const chartTabs = charts(count);
        const onScreen = getChartsOnScreen({
          chartTabs, activeChartTabId, layoutMode: 'tile', maximizedChartTabId: null, tilePreset: grid,
        }).map((tab) => tab.id);
        const { groups, groupIdByChartId } = deriveChartGroups({ chartTabs, activeChartTabId, layoutMode: 'tile', tilePreset: grid });

        const gridGroup = groups[0]!;
        // The group is named by its first chart.
        expect(gridGroup).toEqual({ id: 't0', grid, activeChartId: activeChartTabId });
        expect(chartTabs.filter((tab) => groupIdByChartId.get(tab.id) === 't0').map((tab) => tab.id).sort()).toEqual([...onScreen].sort());
        expect(onScreen).toHaveLength(Math.min(count, slots));
        // Every other chart is a group of its own.
        const others = chartTabs.filter((tab) => !onScreen.includes(tab.id));
        expect(groups.slice(1)).toEqual(others.map((tab) => ({ id: tab.id, grid: 'single', activeChartId: tab.id })));
        expect(groupIdByChartId.size).toBe(count);
      }
    });
  });

  it('does not change the groups for a maximized chart', () => {
    // The groups have no input for it, and a save does not pass it.
    const store = source('src/store/chartStore.ts');
    const save = store.slice(store.indexOf('function stringifyWorkspaceForSave('), store.indexOf('function scheduleWorkspaceAutosave('));
    // UX-26: the store keeps the tabs, and a save passes them as they are.
    expect(save).toContain('chartGroups: state.chartGroups,');
    expect(save).not.toContain('maximizedChartTabId');
    const state = { chartTabs: charts(4), activeChartTabId: 't1', workspaceLayoutMode: 'tile' as const, chartGroupsGrid: '2x2' as const };
    expect(stringifyWorkspaceState({ ...state, maximizedChartTabId: 't1' } as typeof state)).toBe(stringifyWorkspaceState(state));
  });
});

describe('UX-25 saving the groups', () => {
  const state = { chartTabs: charts(6), activeChartTabId: 't5', workspaceLayoutMode: 'tile' as const };

  it('gives the same text when saved twice, and again after it was read', () => {
    const first = stringifyWorkspaceState({ ...state, chartGroupsGrid: '2x2' });
    expect(stringifyWorkspaceState({ ...state, chartGroupsGrid: '2x2' })).toBe(first);

    const read = parsePersistedWorkspace(first)!;
    const restored = restoreWorkspaceState(read);
    expect(stringifyWorkspaceState({ ...restored, workspaceLayoutMode: resolveWorkspaceLayoutMode(read), chartGroupsGrid: '2x2' })).toBe(first);
  });

  it('saves the autosaved workspace with groups and without a top-level grid, and a named layout with both', () => {
    const autosaved = JSON.parse(stringifyWorkspaceState({ ...state, chartGroupsGrid: '2x2' })) as PersistedChartWorkspace;
    expect('tilePreset' in autosaved).toBe(false);
    expect(autosaved.version).toBe(1);
    expect(autosaved.layoutMode).toBe('tile');
    expect(autosaved.chartGroups).toEqual([
      { id: 't0', grid: '2x2', activeChartId: 't5' },
      { id: 't3', grid: 'single', activeChartId: 't3' },
      { id: 't4', grid: 'single', activeChartId: 't4' },
    ]);
    expect(autosaved.chartTabs.map((tab) => tab.groupId)).toEqual(['t0', 't0', 't0', 't3', 't4', 't0']);
    // The flat list of charts keeps its order.
    expect(autosaved.chartTabs.map((tab) => tab.id)).toEqual(['t0', 't1', 't2', 't3', 't4', 't5']);

    const named = serializeWorkspaceState({ ...state, tilePreset: '2x2', chartGroupsGrid: '2x2' });
    expect(named.tilePreset).toBe('2x2');
    expect(named.chartGroups).toEqual(autosaved.chartGroups);
    const dialog = source('src/components/LayoutManagerDialog.tsx');
    // UX-26: a named layout saves the tabs of the store, and names the grid of the tab shown at the top.
    expect(dialog).toContain("chartTabs, activeChartTabId, chartGroups, ...(activeGrid === 'single' ? {} : { tilePreset: activeGrid }),");
  });

  it('gives another text for another grid, so a change of grid is saved', () => {
    const before = stringifyWorkspaceState({ ...state, chartGroupsGrid: '2x1' });
    const after = stringifyWorkspaceState({ ...state, chartGroupsGrid: '2x2' });
    expect(after).not.toBe(before);
    // UX-26: the grid stands in the tabs of the chart store, so a change of the tabs starts the save.
    const store = source('src/store/chartStore.ts').replace(/\r\n/g, '\n');
    expect(store).toContain('    state.chartTabs === previousState.chartTabs &&\n    state.chartGroups === previousState.chartGroups &&');
    expect(store).not.toContain('watchTilePreset');
    // Looking at charts changes neither the grid nor the groups: the same state gives the same text.
    expect(stringifyWorkspaceState({ ...state, chartGroupsGrid: '2x2' })).toBe(after);
  });

  it('keeps sheets and closed tabs without groups', () => {
    const chartTabs = OLDER_WORKSPACE;
    const saved = serializeWorkspaceState({ chartTabs, activeChartTabId: 't0', workspaceLayoutMode: 'tile', chartGroupsGrid: '2x2' });
    const withSheets = saved.chartTabs[1]!;
    expect(withSheets.groupId).toBe('t0');
    expect(withSheets.sheets).toHaveLength(3);
    const sheetsText = JSON.stringify(withSheets.sheets);
    expect(sheetsText).not.toContain('groupId');
    expect(sheetsText).not.toContain('chartGroups');
    // The sheet serializer of chartSheetWorkspaceService.ts, and a save without the grid.
    const sheetText = JSON.stringify(serializePersistedSheetWorkspace(chartTabs[1]!));
    expect(sheetText).not.toContain('groupId');
    expect(sheetText).not.toContain('chartGroups');
    const plain = JSON.stringify(serializeWorkspaceState({ chartTabs, activeChartTabId: 't0' }));
    expect(plain).not.toContain('groupId');
    expect(plain).not.toContain('chartGroups');
  });
});

describe('UX-25 reading the groups', () => {
  const saved = () => JSON.parse(stringifyWorkspaceState({
    chartTabs: OLDER_WORKSPACE, activeChartTabId: 't0', workspaceLayoutMode: 'tile', chartGroupsGrid: '2x2',
  })) as Record<string, unknown> & { chartTabs: Array<Record<string, unknown>>; chartGroups: Array<Record<string, unknown>> };
  const everythingElse = (workspace: PersistedChartWorkspace) => withoutGroups(JSON.stringify(workspace));
  const intact = parsePersistedWorkspace(JSON.stringify(saved()))!;

  it('reads what was saved', () => {
    expect(intact.chartGroups).toEqual([
      { id: 't0', grid: '2x2', activeChartId: 't0' },
      { id: 't4', grid: 'single', activeChartId: 't4' },
    ]);
    expect(intact.chartTabs.map((tab) => tab.groupId)).toEqual(['t0', 't0', 't0', 't0', 't4']);
  });

  it.each<[string, (workspace: ReturnType<typeof saved>) => void, unknown[] | undefined, Array<string | undefined>]>([
    ['groups that are not a list', (w) => { (w as Record<string, unknown>).chartGroups = 'broken'; },
      undefined, [undefined, undefined, undefined, undefined, undefined]],
    ['an empty list of groups', (w) => { w.chartGroups = []; },
      ['t0', 't1', 't2', 't3', 't4'].map((id) => ({ id, grid: 'single', activeChartId: id })), ['t0', 't1', 't2', 't3', 't4']],
    ['entries that are not groups', (w) => { w.chartGroups = [null, 7, 'x', { id: 5 }, { grid: '2x2' }, ...w.chartGroups] as never; },
      intact.chartGroups, ['t0', 't0', 't0', 't0', 't4']],
    ['a chart with an unknown group', (w) => { w.chartTabs[2]!.groupId = 'nowhere'; },
      [{ id: 't0', grid: '2x2', activeChartId: 't0' }, { id: 't2', grid: 'single', activeChartId: 't2' }, { id: 't4', grid: 'single', activeChartId: 't4' }],
      ['t0', 't0', 't2', 't0', 't4']],
    ['a chart without a group, and one with a number for it', (w) => { delete w.chartTabs[1]!.groupId; w.chartTabs[3]!.groupId = 42; },
      [{ id: 't0', grid: '2x2', activeChartId: 't0' }, { id: 't1', grid: 'single', activeChartId: 't1' }, { id: 't3', grid: 'single', activeChartId: 't3' }, { id: 't4', grid: 'single', activeChartId: 't4' }],
      ['t0', 't1', 't0', 't3', 't4']],
    ['a group with no charts', (w) => { w.chartGroups.push({ id: 'empty', grid: '2x1', activeChartId: 'gone' }); },
      intact.chartGroups, ['t0', 't0', 't0', 't0', 't4']],
    ['an active chart that is not in the group, and an unknown grid', (w) => { w.chartGroups[0]!.activeChartId = 't4'; w.chartGroups[0]!.grid = '9x9'; },
      [{ id: 't0', grid: 'auto', activeChartId: 't0' }, { id: 't4', grid: 'single', activeChartId: 't4' }], ['t0', 't0', 't0', 't0', 't4']],
    ['the same group twice', (w) => { w.chartGroups.unshift({ ...w.chartGroups[0]!, grid: '1+2', title: 'Banks' }); },
      [{ id: 't0', title: 'Banks', grid: '1+2', activeChartId: 't0' }, { id: 't4', grid: 'single', activeChartId: 't4' }], ['t0', 't0', 't0', 't0', 't4']],
    ['a lone chart whose own id is the id of another group', (w) => { delete w.chartTabs[0]!.groupId; },
      [{ id: 't0:own', grid: 'single', activeChartId: 't0' }, { id: 't0', grid: '2x2', activeChartId: 't1' }, { id: 't4', grid: 'single', activeChartId: 't4' }],
      ['t0:own', 't0', 't0', 't0', 't4']],
  ])('repairs %s and loses no chart, drawing or sheet', (_what, damage, groups, groupIds) => {
    const workspace = saved();
    damage(workspace);
    const read = parsePersistedWorkspace(JSON.stringify(workspace))!;

    expect(read.chartGroups).toEqual(groups);
    expect(read.chartTabs.map((tab) => tab.groupId)).toEqual(groupIds);
    // Everything but the groups is what an undamaged text gives.
    expect(everythingElse(read)).toEqual(everythingElse(intact));
    const restored = restoreWorkspaceState(read);
    expect(restored.chartTabs.map((tab) => tab.drawings.map((drawing) => drawing.id))).toEqual([
      ['line-a', 'line-b'], ['on-second'], [], [], ['line-outside-grid'],
    ]);
    expect(restored.chartTabs[1]!.sheets.map((sheet) => sheet.name)).toEqual(['1', 'First', 'Second']);
  });

  it('never fails on its own input', () => {
    expect(readChartGroups(undefined, [{ id: 'a' }])).toBeNull();
    expect(readChartGroups({}, [{ id: 'a' }])).toBeNull();
    expect(readChartGroups([], [])).toEqual({ groups: [], groupIdByChartId: new Map() });
    expect(readChartGroups([{ id: 'g', title: '  ', grid: 'single' }], [{ id: 'a', groupId: 'g' }, { id: 'b', groupId: 'g' }])!.groups)
      .toEqual([{ id: 'g', grid: 'auto', activeChartId: 'a' }]);
    expect(storedWorkspaceHasChartGroups(null)).toBe(false);
    expect(storedWorkspaceHasChartGroups('not a layout {')).toBe(false);
    expect(storedWorkspaceHasChartGroups('{"version":1,"chartTabs":[]}')).toBe(false);
    expect(storedWorkspaceHasChartGroups('{"version":1,"chartTabs":[],"chartGroups":[]}')).toBe(true);
  });

  it('keeps the groups out of the charts of the store', () => {
    const restored = restoreWorkspaceState(intact);
    expect(JSON.stringify(Object.keys(restored.chartTabs[0]!))).not.toContain('groupId');
    expect(Object.keys(restored)).toEqual(['chartTabs', 'activeChartTabId']);
    // UX-26: the store keeps the tabs beside the charts, in a list of their own.
    const types = source('src/store/chartStoreTypes.ts');
    expect(types).toContain('chartGroups: ChartGroupState[];');
    expect(types.slice(types.indexOf('export interface ChartTabState {'), types.indexOf('export interface ChartStoreState {'))).not.toContain('group');
  });
});

describe('UX-25 a workspace saved by an older version', () => {
  const chartTabs = OLDER_WORKSPACE;
  // What the version before wrote: the autosaved workspace, and a layout saved by name with its grid.
  const oldTexts = [
    stringifyWorkspaceState({ chartTabs, activeChartTabId: 't1', workspaceLayoutMode: 'tile' }),
    stringifyWorkspaceState({ chartTabs, activeChartTabId: 't1', workspaceLayoutMode: 'tile', tilePreset: '2x2' }),
    stringifyWorkspaceState({ chartTabs, activeChartTabId: 't4', workspaceLayoutMode: 'single' }),
  ];

  it.each(oldTexts.map((text, index) => [index + 1, text] as const))('reads old text %i and saves it with everything as it was', (_number, oldText) => {
    expect(oldText).not.toContain('chartGroups');
    expect(oldText).not.toContain('groupId');
    expect(oldText).toContain('on-first');
    expect(oldText).toContain('rsi-first');

    const read = parsePersistedWorkspace(oldText)!;
    // Read as before: no groups appear from nowhere.
    expect(read.chartGroups).toBeUndefined();
    expect(read.chartTabs.every((tab) => !('groupId' in tab))).toBe(true);

    const restored = restoreWorkspaceState(read);
    const tilePreset = (JSON.parse(oldText) as { tilePreset?: ChartTilePreset }).tilePreset;
    const newText = stringifyWorkspaceState({
      ...restored,
      workspaceLayoutMode: resolveWorkspaceLayoutMode(read),
      ...(tilePreset ? { tilePreset } : {}),
      chartGroupsGrid: tilePreset ?? '2x2',
    });

    // Everything except the two new fields is, sign for sign, what the version before saves
    // after it read the same old text.
    const savedByVersionBefore = stringifyWorkspaceState({
      ...restored,
      workspaceLayoutMode: resolveWorkspaceLayoutMode(read),
      ...(tilePreset ? { tilePreset } : {}),
    });
    expect(newText).toContain('"chartGroups"');
    expect(JSON.stringify(withoutGroups(newText)) === savedByVersionBefore).toBe(true);
    // And it reads back as the old text does: every chart, drawing, indicator, sheet and the grid.
    expect(withoutGroups(JSON.stringify(parsePersistedWorkspace(newText)))).toEqual(JSON.parse(JSON.stringify(read)));
    expect(parsePersistedWorkspace(newText)!.chartTabs[1]!.sheets.map((sheet) => sheet.name)).toEqual(['1', 'First', 'Second']);
    // The new fields come last, so an older version reads the charts as it always did.
    expect(Object.keys(JSON.parse(newText) as object).at(-1)).toBe('chartGroups');
    for (const tab of (JSON.parse(newText) as { chartTabs: object[] }).chartTabs) expect(Object.keys(tab).at(-1)).toBe('groupId');
  });

  it('opens in an older version with every chart, drawing, indicator and sheet', () => {
    const newText = stringifyWorkspaceState({ chartTabs, activeChartTabId: 't1', workspaceLayoutMode: 'tile', chartGroupsGrid: '2x2' });
    // The older version reads the fields it knows and passes over the rest.
    const byOlderVersion = parsePersistedWorkspace(JSON.stringify(withoutGroups(newText)))!;
    const byThisVersion = parsePersistedWorkspace(newText)!;
    expect(byOlderVersion).toEqual(JSON.parse(JSON.stringify(withoutGroups(JSON.stringify(byThisVersion)))));
    expect(byOlderVersion.chartTabs.map((tab) => tab.id)).toEqual(['t0', 't1', 't2', 't3', 't4']);
    expect(byOlderVersion.chartTabs[0]!.drawings.map((drawing) => drawing.id)).toEqual(['line-a', 'line-b']);
    expect(byOlderVersion.chartTabs[0]!.indicators.map((item) => item.id)).toEqual(['sma-1', 'sma-2']);
    expect(byOlderVersion.chartTabs[1]!.sheets.map((sheet) => sheet.name)).toEqual(['1', 'First', 'Second']);
    expect(resolveWorkspaceLayoutMode(byOlderVersion)).toBe('tile');
  });
});
