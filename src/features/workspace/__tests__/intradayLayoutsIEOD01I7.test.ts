import { describe, expect, it } from 'vitest';
import { parsePersistedWorkspace } from '@/features/workspace/workspacePersistence';

// IEOD-01 I7: saved workspaces, named layouts and sheets on intraday charts.
//
// A named layout is a saved workspace under a name, and a sheet holds the same
// tab content, so the three share one reader. Phase I6 made that reader accept
// intraday time frames. Phase I7 adds two marks to a drawing; the reader must
// keep them, or a drawing made on an intraday chart would lose its place.

const INTRADAY_LINE = {
  id: 'line-1', kind: 'trendline', color: '#fff', startIndex: 26, startPrice: 100, endIndex: 30, endPrice: 101,
  startTimestamp: Date.UTC(2026, 9, 5, 20, 30), endTimestamp: Date.UTC(2026, 9, 6, 0, 0),
  intradayAnchors: true,
};
const HIDDEN_DAILY_MARK = {
  id: 'mark-1', kind: 'vline', color: '#fff', barIndex: 0,
  anchorTimestamp: new Date(2026, 5, 1).getTime(), offLoadedBars: true,
};

function tabContent(id: string, timeframe: string, drawings: unknown[]) {
  return {
    id, title: 'ABC', instrument: { exchange: 'XCH', symbol: 'ABC' }, timeframe, chartType: 'candles', renkoBrickSize: 10,
    viewport: { startIndex: 0, endIndex: 120 }, indicators: [], drawings, indicatorPaneHeight: 160,
  };
}

function workspace(timeframe: string, drawings: unknown[], sheets: unknown[] = []): string {
  return JSON.stringify({
    version: 1,
    activeChartTabId: 'tab-1',
    chartTabs: [{ ...tabContent('tab-1', timeframe, drawings), sheets, activeSheetId: null, layoutMode: 'single' }],
  });
}

describe('IEOD-01 I7 saved workspaces and named layouts on intraday charts', () => {
  it('keeps the time frame, the anchor times and the two marks of each drawing', () => {
    const restored = parsePersistedWorkspace(workspace('5m', [INTRADAY_LINE, HIDDEN_DAILY_MARK]));
    const tab = restored?.chartTabs[0];
    expect(tab?.timeframe).toBe('5m');
    expect(tab?.drawings).toEqual([INTRADAY_LINE, HIDDEN_DAILY_MARK]);
  });

  it('keeps the drawings under the symbol, so every time frame of the symbol shows the same ones', () => {
    const restored = parsePersistedWorkspace(workspace('100t', [INTRADAY_LINE]));
    expect(restored?.chartTabs[0].drawingScopes?.['XCH:ABC']).toEqual([INTRADAY_LINE]);
  });

  it('reads a drawing saved before phase I7, which has neither mark', () => {
    const { intradayAnchors: _mark, ...older } = INTRADAY_LINE;
    const restored = parsePersistedWorkspace(workspace('D', [older]));
    expect(restored?.chartTabs[0].drawings).toEqual([older]);
  });
});

describe('IEOD-01 I7 sheets on intraday charts', () => {
  it('keeps a sheet\'s intraday time frame and its drawings', () => {
    const sheet = {
      id: 'sheet-1', name: 'Intraday', createdAt: '2026-12-19T00:00:00.000Z',
      workspace: {
        version: 1, activeChartTabId: 'content-1', layoutMode: 'single',
        chartTabs: [tabContent('content-1', '2h', [INTRADAY_LINE])],
      },
    };
    const restored = parsePersistedWorkspace(workspace('D', [], [sheet]));
    const content = restored?.chartTabs[0].sheets?.[0]?.workspace.chartTabs[0];
    expect(content?.timeframe).toBe('2h');
    expect(content?.drawings).toEqual([INTRADAY_LINE]);
  });
});
