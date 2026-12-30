import { describe, expect, it } from 'vitest';
import { DEFAULT_CHART_VISUAL_SETTINGS, type ChartDrawing } from '@/engine/types';
import { DEFAULT_RENKO_SETTINGS } from '@/features/charts/chartTypeTransformService';
import {
  buildLoadSheetState,
  buildSaveCurrentAsSheetState,
  createChartTabStateFromPersistedContent,
  createPlainCandleSheetContent,
  newSheetKeepsChart,
  restoreWorkspaceState,
  serializePersistedSheetWorkspace,
} from '@/features/charts/chartSheetWorkspaceService';
import {
  parsePersistedWorkspace,
  stringifyWorkspaceState,
  type PersistedChartContent,
} from '@/features/workspace/workspacePersistence';
import { createBlankChartTab } from '@/features/charts/chartTabWorkspaceService';
import type { ChartTabState, Sheet } from '@/store/chartStoreTypes';

function createPersistedContent(chartType: 'candles' | 'renko'): PersistedChartContent {
  return {
    id: `${chartType}-tab`,
    title: chartType,
    instrument: null,
    timeframe: 'D',
    chartType,
    renkoBrickSize: 15,
    visualSettings: {
      ...DEFAULT_CHART_VISUAL_SETTINGS,
      renkoProjectionUpColor: '#123456',
    },
    viewport: { startIndex: 0, endIndex: 120 },
    indicators: [],
    drawings: [],
    indicatorPaneHeight: 160,
  };
}

describe('chartSheetWorkspaceService Renko restoration', () => {
  it('keeps legacy brick size scoped to restored Renko sheet charts', () => {
    const candlesTab = createChartTabStateFromPersistedContent(createPersistedContent('candles'), 0);
    const renkoTab = createChartTabStateFromPersistedContent(createPersistedContent('renko'), 1);

    expect(candlesTab.renkoSettings).toEqual(DEFAULT_RENKO_SETTINGS);
    expect(renkoTab.renkoSettings).toMatchObject({
      boxSizeMode: 'traditional',
      boxSize: 15,
    });
    expect(renkoTab.visualSettings).toMatchObject({
      renkoProjectionUpColor: '#123456',
    });
  });
});


function scopedLine(id: string, price: number): ChartDrawing {
  return {
    id,
    kind: 'hline',
    price,
    color: '#4fa7ff',
    lineWidth: 1.4,
    lineStyle: 'dashed',
    locked: false,
    paneId: 'price',
  };
}

function sheetWithContent(id: string, name: string, content: PersistedChartContent): Sheet {
  return {
    id,
    name,
    createdAt: '2026-08-10T12:00:00.000Z',
    workspace: {
      version: 1,
      activeChartTabId: content.id,
      chartTabs: [content],
      layoutMode: 'single',
    },
  };
}

describe('chartSheetWorkspaceService drawing ownership', () => {
  it('commits the active sheet drawings before creating a new sheet', () => {
    const tab = createBlankChartTab(1);
    tab.id = 'tab-1';
    tab.instrument = { exchange: 'NSE', symbol: 'TCS' };
    tab.requestedInstrument = tab.instrument;
    tab.drawings = [scopedLine('sheet-1-tcs', 3500)];
    tab.drawingScopes = { 'NSE:TCS': tab.drawings };
    const existing = sheetWithContent('sheet-1', 'Sheet 1', createPlainCandleSheetContent(tab));
    tab.sheets = [existing];
    tab.activeSheetId = existing.id;

    const result = buildSaveCurrentAsSheetState([tab], tab.id, 'Sheet 2');
    expect(result).not.toBeNull();
    const nextTab = result!.chartTabs[0];
    expect(nextTab.activeSheetId).not.toBe('sheet-1');
    expect(nextTab.drawings).toEqual([]);

    const committedSheet1 = nextTab.sheets.find((sheet) => sheet.id === 'sheet-1');
    const committedContent = committedSheet1?.workspace.chartTabs[0];
    expect(committedContent?.drawings.map((drawing) => drawing.id)).toEqual(['sheet-1-tcs']);
    expect(committedContent?.drawingScopes?.['NSE:TCS'].map((drawing) => drawing.id)).toEqual(['sheet-1-tcs']);
  });

  it('restores a different drawing collection for the same symbol on each sheet', () => {
    const tab = createBlankChartTab(1);
    tab.id = 'tab-1';
    tab.instrument = { exchange: 'NSE', symbol: 'TCS' };
    tab.requestedInstrument = tab.instrument;

    const first = scopedLine('sheet-1-line', 3500);
    const second = scopedLine('sheet-2-line', 3600);
    const sheet1Content = {
      ...createPlainCandleSheetContent(tab),
      drawings: [first],
      drawingScopes: { 'NSE:TCS': [first] },
    };
    const sheet2Content = {
      ...createPlainCandleSheetContent(tab),
      drawings: [second],
      drawingScopes: { 'NSE:TCS': [second] },
    };
    const sheet1 = sheetWithContent('sheet-1', 'Sheet 1', sheet1Content);
    const sheet2 = sheetWithContent('sheet-2', 'Sheet 2', sheet2Content);
    tab.sheets = [sheet1, sheet2];
    tab.activeSheetId = sheet1.id;
    tab.drawings = [first];
    tab.drawingScopes = { 'NSE:TCS': [first] };

    const toSheet2 = buildLoadSheetState([tab], tab.id, sheet2.id);
    expect(toSheet2?.chartTabs[0].drawings.map((drawing) => drawing.id)).toEqual(['sheet-2-line']);

    const backToSheet1 = buildLoadSheetState(toSheet2!.chartTabs, tab.id, sheet1.id);
    expect(backToSheet1?.chartTabs[0].drawings.map((drawing) => drawing.id)).toEqual(['sheet-1-line']);
  });
});

function tcsChart(): ChartTabState {
  const tab = createBlankChartTab(1);
  tab.id = 'tab-1';
  tab.instrument = { exchange: 'NSE', symbol: 'TCS' };
  tab.requestedInstrument = tab.instrument;
  tab.viewport = { startIndex: 0, endIndex: 120 };
  return tab;
}

const ids = (items: ReadonlyArray<{ id: string }> | undefined) => (items ?? []).map((item) => item.id);

// Audit of 30 December 2026, H2: each sheet took the whole saved chart, its list of sheets
// included, so every sheet held every other sheet and the saved text grew with each switch.
describe('a sheet holds the chart alone (audit H2)', () => {
  it('saves a chart into a sheet without the sheets of the chart', () => {
    const tab = tcsChart();
    const other = sheetWithContent('sheet-2', 'Sheet 2', createPlainCandleSheetContent(tab));
    const active = sheetWithContent('sheet-1', 'Sheet 1', createPlainCandleSheetContent(tab));
    tab.sheets = [active, other];
    tab.activeSheetId = active.id;
    tab.drawings = [scopedLine('line', 3500)];

    const workspace = serializePersistedSheetWorkspace(tab);
    const saved = workspace.chartTabs[0];

    expect(ids(saved.drawings)).toEqual(['line']);
    expect(Object.keys(saved)).not.toContain('sheets');
    expect(Object.keys(saved)).not.toContain('activeSheetId');
    expect(Object.keys(saved)).not.toContain('layoutMode');
    expect(workspace.layoutMode).toBe(tab.layoutMode);
  });

  it.each([2, 3, 4])('keeps the saved text the same size however often %i sheets are switched', (sheetCount) => {
    let tabs = [tcsChart()];
    const chartId = tabs[0].id;
    for (let number = 1; number <= sheetCount; number += 1) {
      tabs = buildSaveCurrentAsSheetState(tabs, chartId, `${number}`)!.chartTabs;
      tabs = [{ ...tabs[0], drawings: [scopedLine(`line-${number}`, 3500 + number)] }];
    }
    const sheetIds = tabs[0].sheets.map((sheet) => sheet.id);
    expect(sheetIds).toHaveLength(sheetCount);

    const savedSize = () => stringifyWorkspaceState({ chartTabs: tabs, activeChartTabId: chartId, chartGroups: [] }).length;
    const switchSheets = (from: number, to: number) => {
      for (let turn = from; turn < to; turn += 1) {
        tabs = buildLoadSheetState(tabs, chartId, sheetIds[turn % sheetCount])!.chartTabs;
      }
    };

    // One round, so that every sheet was left once. Then many more, ending on the same sheet.
    switchSheets(0, sheetCount);
    const afterOneRound = savedSize();
    switchSheets(sheetCount, sheetCount * 12);

    expect(savedSize()).toBe(afterOneRound);
    // Every sheet still shows its own drawing, and no sheet holds another one.
    for (const sheet of tabs[0].sheets) {
      expect(Object.keys(sheet.workspace.chartTabs[0])).not.toContain('sheets');
    }
    expect(tabs[0].sheets.map((sheet) => ids(sheet.workspace.chartTabs[0].drawings)[0]).slice(0, -1))
      .toEqual(Array.from({ length: sheetCount - 1 }, (_, index) => `line-${index + 1}`));
    expect(ids(tabs[0].drawings)).toEqual([`line-${sheetCount}`]);
  });
});

// Audit of 30 December 2026, H1: a chart starts without sheets. The first "+" put a blank sheet
// in its place, and its indicators and drawings were in no sheet and could not come back.
describe('"+" on a chart without sheets (audit H1)', () => {
  function chartWithWork(): ChartTabState {
    const tab = tcsChart();
    tab.drawings = [scopedLine('tcs-line', 3500)];
    tab.drawingScopes = { 'NSE:INFY': [scopedLine('infy-line', 1500)] };
    tab.indicators = [{ id: 'sma-20', kind: 'SMA', placement: 'overlay', period: 20, color: '#ffcc00' }];
    tab.logScale = true;
    return tab;
  }

  it('keeps the chart as the first sheet and shows the new blank one', () => {
    const tab = chartWithWork();
    expect(newSheetKeepsChart(tab)).toBe(true);

    const next = buildSaveCurrentAsSheetState([tab], tab.id, '2')!.chartTabs[0];

    expect(next.sheets.map((sheet) => sheet.name)).toEqual(['1', '2']);
    expect(next.activeSheetId).toBe(next.sheets[1].id);
    // The new sheet is blank, as it always was.
    expect(next.drawings).toEqual([]);
    expect(next.indicators).toEqual([]);
    expect(next.logScale).toBe(false);
    expect(next.sheets[1].workspace.chartTabs[0].drawings).toEqual([]);

    const kept = next.sheets[0].workspace.chartTabs[0];
    expect(ids(kept.drawings)).toEqual(['tcs-line']);
    expect(ids(kept.drawingScopes?.['NSE:INFY'])).toEqual(['infy-line']);
    expect(ids(kept.indicators)).toEqual(['sma-20']);
    expect(kept.logScale).toBe(true);
  });

  it('brings everything back when the kept sheet is selected', () => {
    const tab = chartWithWork();
    const withSheets = buildSaveCurrentAsSheetState([tab], tab.id, '2')!.chartTabs;

    const back = buildLoadSheetState(withSheets, tab.id, withSheets[0].sheets[0].id)!.chartTabs[0];

    expect(back.activeSheetId).toBe(withSheets[0].sheets[0].id);
    expect(ids(back.drawings)).toEqual(['tcs-line']);
    expect(ids(back.drawingScopes['NSE:INFY'])).toEqual(['infy-line']);
    expect(ids(back.indicators)).toEqual(['sma-20']);
    expect(back.logScale).toBe(true);
    expect(back.sheets.map((sheet) => sheet.name)).toEqual(['1', '2']);
  });

  it('survives a save and a read of the workspace', () => {
    const tab = chartWithWork();
    const withSheets = buildSaveCurrentAsSheetState([tab], tab.id, '2')!.chartTabs;

    const text = stringifyWorkspaceState({ chartTabs: withSheets, activeChartTabId: tab.id, chartGroups: [] });
    const read = restoreWorkspaceState(parsePersistedWorkspace(text)).chartTabs[0];

    expect(read.sheets.map((sheet) => sheet.name)).toEqual(['1', '2']);
    expect(ids(read.sheets[0].workspace.chartTabs[0].drawings)).toEqual(['tcs-line']);
    expect(ids(read.sheets[0].workspace.chartTabs[0].indicators)).toEqual(['sma-20']);
  });

  it('gives the kept sheet a number that the new sheet does not have', () => {
    const tab = chartWithWork();

    const next = buildSaveCurrentAsSheetState([tab], tab.id, '1')!.chartTabs[0];

    expect(next.sheets.map((sheet) => sheet.name)).toEqual(['2', '1']);
    expect(ids(next.sheets[0].workspace.chartTabs[0].drawings)).toEqual(['tcs-line']);
  });

  it.each([
    ['a drawing', (tab: ChartTabState) => { tab.drawings = [scopedLine('line', 3500)]; }],
    ['a drawing on another symbol only', (tab: ChartTabState) => { tab.drawingScopes = { 'NSE:INFY': [scopedLine('line', 1500)] }; }],
    ['another chart type', (tab: ChartTabState) => { tab.chartType = 'line'; }],
    ['a setting such as the log scale', (tab: ChartTabState) => { tab.logScale = true; }],
    ['the left axis', (tab: ChartTabState) => { tab.showLeftAxis = true; }],
  ])('keeps a chart that has %s', (_what, change) => {
    const tab = tcsChart();
    change(tab);

    expect(newSheetKeepsChart(tab)).toBe(true);
    expect(buildSaveCurrentAsSheetState([tab], tab.id, '2')!.chartTabs[0].sheets).toHaveLength(2);
  });

  it('adds one sheet to a chart that shows only plain candles, as before', () => {
    const withSymbol = tcsChart();
    const blank = createBlankChartTab(1);

    for (const tab of [withSymbol, blank]) {
      expect(newSheetKeepsChart(tab)).toBe(false);
      const next = buildSaveCurrentAsSheetState([tab], tab.id, '1')!.chartTabs[0];
      expect(next.sheets.map((sheet) => sheet.name)).toEqual(['1']);
      expect(next.activeSheetId).toBe(next.sheets[0].id);
    }
  });

  it('still counts a plain chart as plain after a save and a read', () => {
    const tab = tcsChart();
    const text = stringifyWorkspaceState({ chartTabs: [tab], activeChartTabId: tab.id, chartGroups: [] });

    const read = restoreWorkspaceState(parsePersistedWorkspace(text)).chartTabs[0];

    expect(newSheetKeepsChart(read)).toBe(false);
  });

  it('keeps nothing extra for a chart that has sheets: its active sheet takes the chart', () => {
    const tab = chartWithWork();
    const existing = sheetWithContent('sheet-1', 'Sheet 1', createPlainCandleSheetContent(tab));
    tab.sheets = [existing];
    tab.activeSheetId = existing.id;

    expect(newSheetKeepsChart(tab)).toBe(false);
    const next = buildSaveCurrentAsSheetState([tab], tab.id, 'Sheet 2')!.chartTabs[0];

    expect(next.sheets.map((sheet) => sheet.name)).toEqual(['Sheet 1', 'Sheet 2']);
    expect(ids(next.sheets[0].workspace.chartTabs[0].drawings)).toEqual(['tcs-line']);
  });
});
