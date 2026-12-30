import { describe, expect, it } from 'vitest';
import { DEFAULT_CHART_VISUAL_SETTINGS, type ChartDrawing } from '@/engine/types';
import { DEFAULT_RENKO_SETTINGS } from '@/features/charts/chartTypeTransformService';
import {
  buildDeleteSheetState,
  buildLoadSheetState,
  buildRenameSheetState,
  buildSaveCurrentAsSheetState,
  createChartTabStateFromPersistedContent,
  createPlainCandleSheetContent,
  FIRST_SHEET_ID,
  restoreWorkspaceState,
  serializePersistedSheetWorkspace,
  shownSheets,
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
    // The chart is on its first sheet, "1"; "+" adds the sheets after it.
    let tabs = [{ ...tcsChart(), drawings: [scopedLine('line-1', 3501)] }];
    const chartId = tabs[0].id;
    for (let number = 2; number <= sheetCount; number += 1) {
      tabs = buildSaveCurrentAsSheetState(tabs, chartId, `${number}`)!.chartTabs;
      tabs = [{ ...tabs[0], drawings: [scopedLine(`line-${number}`, 3500 + number)] }];
    }
    const sheetIds = tabs[0].sheets.map((sheet) => sheet.id);
    expect(tabs[0].sheets.map((sheet) => sheet.name))
      .toEqual(Array.from({ length: sheetCount }, (_, index) => `${index + 1}`));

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

function chartWithWork(): ChartTabState {
  const tab = tcsChart();
  tab.drawings = [scopedLine('tcs-line', 3500)];
  tab.drawingScopes = { 'NSE:INFY': [scopedLine('infy-line', 1500)] };
  tab.indicators = [{ id: 'sma-20', kind: 'SMA', placement: 'overlay', period: 20, color: '#ffcc00' }];
  tab.logScale = true;
  return tab;
}

/** A chart with the sheets "1", "2" and "3", each with a drawing of its own, on the sheet "3". */
function chartWithThreeSheets(): ChartTabState[] {
  let tabs = [{ ...tcsChart(), drawings: [scopedLine('line-1', 3501)] }];
  for (const number of [2, 3]) {
    tabs = buildSaveCurrentAsSheetState(tabs, 'tab-1', `${number}`)!.chartTabs;
    tabs = [{ ...tabs[0], drawings: [scopedLine(`line-${number}`, 3500 + number)] }];
  }
  return tabs;
}

const savedText = (tabs: ChartTabState[]) =>
  stringifyWorkspaceState({ chartTabs: tabs, activeChartTabId: tabs[0].id, chartGroups: [] });

// The owner's word of 30 December 2026: a chart opens on the sheet "1". Until then a chart had no
// sheet, the strip showed only "+", and the first "+" made the sheet 1 before a second "+" could
// make the sheet 2. Nothing is stored for the first sheet until a second one is made.
describe('a chart opens on the sheet "1"', () => {
  it('shows the first sheet for a chart without stored sheets, and it cannot be deleted', () => {
    const shown = shownSheets(tcsChart());

    expect(shown.sheets).toEqual([{ id: FIRST_SHEET_ID, name: '1' }]);
    expect(shown.activeSheetId).toBe(FIRST_SHEET_ID);
    expect(shown.canDelete).toBe(false);
  });

  it('shows the stored sheets as they are, and lets one be deleted while another is left', () => {
    const tabs = chartWithThreeSheets();
    const shown = shownSheets(tabs[0]);

    expect(shown.sheets.map((sheet) => sheet.name)).toEqual(['1', '2', '3']);
    expect(shown.activeSheetId).toBe(tabs[0].sheets[2].id);
    expect(shown.canDelete).toBe(true);

    const one = { ...tabs[0], sheets: [tabs[0].sheets[2]] };
    expect(shownSheets(one).canDelete).toBe(false);
  });

  it('stores nothing for a chart that stays on its first sheet', () => {
    const tab = chartWithWork();

    // A click on the first sheet loads nothing and makes no sheet.
    expect(buildLoadSheetState([tab], tab.id, FIRST_SHEET_ID)).toBeNull();
    expect(JSON.parse(savedText([tab])).chartTabs[0].sheets).toEqual([]);
  });
});

// Audit of 30 December 2026, H1: the first "+" put a blank sheet in the place of the chart, and its
// indicators and drawings were in no sheet and could not come back.
describe('"+" on a chart that is on its first sheet (audit H1)', () => {
  it('keeps the chart as the sheet "1" and shows the new blank sheet "2"', () => {
    const tab = chartWithWork();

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

  it('does the same for a chart with plain candles: one "+" gives the sheets "1" and "2"', () => {
    for (const tab of [tcsChart(), createBlankChartTab(1)]) {
      const next = buildSaveCurrentAsSheetState([tab], tab.id, '2')!.chartTabs[0];

      expect(next.sheets.map((sheet) => sheet.name)).toEqual(['1', '2']);
      expect(next.activeSheetId).toBe(next.sheets[1].id);
    }
  });

  it('brings everything back when the first sheet is selected', () => {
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

    const read = restoreWorkspaceState(parsePersistedWorkspace(savedText(withSheets))).chartTabs[0];

    expect(read.sheets.map((sheet) => sheet.name)).toEqual(['1', '2']);
    expect(ids(read.sheets[0].workspace.chartTabs[0].drawings)).toEqual(['tcs-line']);
    expect(ids(read.sheets[0].workspace.chartTabs[0].indicators)).toEqual(['sma-20']);
  });

  it('gives the first sheet a number that the new sheet does not have', () => {
    const tab = chartWithWork();

    const next = buildSaveCurrentAsSheetState([tab], tab.id, '1')!.chartTabs[0];

    expect(next.sheets.map((sheet) => sheet.name)).toEqual(['2', '1']);
    expect(ids(next.sheets[0].workspace.chartTabs[0].drawings)).toEqual(['tcs-line']);
  });

  it('puts the chart into its active sheet when it has stored sheets, and adds one sheet', () => {
    const tab = chartWithWork();
    const existing = sheetWithContent('sheet-1', 'Sheet 1', createPlainCandleSheetContent(tab));
    tab.sheets = [existing];
    tab.activeSheetId = existing.id;

    const next = buildSaveCurrentAsSheetState([tab], tab.id, 'Sheet 2')!.chartTabs[0];

    expect(next.sheets.map((sheet) => sheet.name)).toEqual(['Sheet 1', 'Sheet 2']);
    expect(ids(next.sheets[0].workspace.chartTabs[0].drawings)).toEqual(['tcs-line']);
  });
});

describe('a name for the first sheet', () => {
  it('stores the first sheet under that name, with what the chart shows, and changes nothing on the chart', () => {
    const tab = chartWithWork();

    const next = buildRenameSheetState([tab], tab.id, FIRST_SHEET_ID, 'Swing').chartTabs[0];

    expect(next.sheets.map((sheet) => sheet.name)).toEqual(['Swing']);
    expect(next.activeSheetId).toBe(next.sheets[0].id);
    expect(ids(next.sheets[0].workspace.chartTabs[0].drawings)).toEqual(['tcs-line']);
    expect(next.drawings).toBe(tab.drawings);
    expect(next.indicators).toBe(tab.indicators);
    expect(shownSheets(next).canDelete).toBe(false);

    // "+" then adds the second sheet beside it.
    const withSecond = buildSaveCurrentAsSheetState([next], tab.id, '2')!.chartTabs[0];
    expect(withSecond.sheets.map((sheet) => sheet.name)).toEqual(['Swing', '2']);
  });

  it('renames a stored sheet as before', () => {
    const tabs = chartWithThreeSheets();

    const next = buildRenameSheetState(tabs, 'tab-1', tabs[0].sheets[1].id, 'Trend').chartTabs[0];

    expect(next.sheets.map((sheet) => sheet.name)).toEqual(['1', 'Trend', '3']);
    expect(next.activeSheetId).toBe(tabs[0].activeSheetId);
  });
});

// The second half of H1: after the active sheet was deleted, the chart went on showing what the
// sheet held, with no active sheet, and the next click on a sheet or on "+" discarded it.
describe('Delete shows the sheet next to the deleted one', () => {
  it('does not delete the last sheet', () => {
    const tab = chartWithWork();
    const only = sheetWithContent('sheet-1', 'Sheet 1', createPlainCandleSheetContent(tab));

    expect(buildDeleteSheetState([{ ...tab, sheets: [only], activeSheetId: only.id }], tab.id, only.id)).toBeNull();
    // The first sheet of a chart without stored sheets, and a sheet that is not there.
    expect(buildDeleteSheetState([tab], tab.id, FIRST_SHEET_ID)).toBeNull();
    expect(buildDeleteSheetState(chartWithThreeSheets(), 'tab-1', 'gone')).toBeNull();
  });

  it('shows the sheet before the deleted one, and what the deleted sheet held is gone', () => {
    const tabs = chartWithThreeSheets();
    const [first, second, third] = tabs[0].sheets;
    // Drawn on the sheet "3" since it was shown, and so held by no stored sheet yet.
    expect(ids(tabs[0].drawings)).toEqual(['line-3']);

    const result = buildDeleteSheetState(tabs, 'tab-1', third.id)!;
    const next = result.chartTabs[0];

    expect(next.sheets.map((sheet) => sheet.id)).toEqual([first.id, second.id]);
    expect(next.activeSheetId).toBe(second.id);
    expect(ids(next.drawings)).toEqual(['line-2']);
    expect(result.activeChartTabId).toBe('tab-1');
    expect(result.shouldHydrate).toBe(false);
    // Not kept as a sheet of its own: the person deleted it.
    expect(savedText(result.chartTabs)).not.toContain('line-3');
    expect(shownSheets(next).activeSheetId).toBe(second.id);
  });

  it('shows the sheet after it when the first sheet is deleted', () => {
    let tabs = chartWithThreeSheets();
    const [first, second] = tabs[0].sheets;
    tabs = buildLoadSheetState(tabs, 'tab-1', first.id)!.chartTabs;

    const next = buildDeleteSheetState(tabs, 'tab-1', first.id)!.chartTabs[0];

    expect(next.sheets.map((sheet) => sheet.name)).toEqual(['2', '3']);
    expect(next.activeSheetId).toBe(second.id);
    expect(ids(next.drawings)).toEqual(['line-2']);
  });

  it('leaves the chart as it is when the deleted sheet is not the one shown', () => {
    const tabs = chartWithThreeSheets();

    const result = buildDeleteSheetState(tabs, 'tab-1', tabs[0].sheets[0].id)!;
    const next = result.chartTabs[0];

    expect(next.sheets.map((sheet) => sheet.name)).toEqual(['2', '3']);
    expect(next.activeSheetId).toBe(tabs[0].activeSheetId);
    expect(next.drawings).toBe(tabs[0].drawings);
    expect(result.shouldHydrate).toBe(false);
  });

  it('asks for a read when the sheet shown next has another time frame', () => {
    let tabs = [tcsChart()];
    tabs = buildSaveCurrentAsSheetState(tabs, 'tab-1', '2')!.chartTabs;
    tabs = [{ ...tabs[0], timeframe: 'W' }];

    const result = buildDeleteSheetState(tabs, 'tab-1', tabs[0].sheets[1].id)!;

    expect(result.chartTabs[0].timeframe).toBe('D');
    expect(result.shouldHydrate).toBe(true);
  });
});

// A chart saved by a version before this one, after its active sheet was deleted: it has sheets
// and none is active, and what it shows is held by no sheet.
describe('a chart with sheets and none active', () => {
  function leftOnScreen(): ChartTabState {
    const tab = tcsChart();
    tab.sheets = [sheetWithContent('sheet-1', '1', createPlainCandleSheetContent(tab))];
    tab.activeSheetId = null;
    tab.drawings = [scopedLine('left-line', 3500)];
    return tab;
  }

  it('keeps what the chart shows as a sheet of its own when another sheet is selected', () => {
    const tab = leftOnScreen();

    const next = buildLoadSheetState([tab], tab.id, 'sheet-1')!.chartTabs[0];

    expect(next.sheets.map((sheet) => sheet.name)).toEqual(['1', '2']);
    expect(next.activeSheetId).toBe('sheet-1');
    expect(next.drawings).toEqual([]);
    expect(ids(next.sheets[1].workspace.chartTabs[0].drawings)).toEqual(['left-line']);
  });

  it('keeps it in the same way on "+"', () => {
    const tab = leftOnScreen();

    const next = buildSaveCurrentAsSheetState([tab], tab.id, '3')!.chartTabs[0];

    expect(next.sheets.map((sheet) => sheet.name)).toEqual(['1', '2', '3']);
    expect(next.activeSheetId).toBe(next.sheets[2].id);
    expect(ids(next.sheets[1].workspace.chartTabs[0].drawings)).toEqual(['left-line']);
  });
});
