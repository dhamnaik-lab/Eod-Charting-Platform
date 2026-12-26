import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChartTimeframe } from '@/engine/types';
import { createBlankChartTab } from '@/features/charts/chartTabWorkspaceService';
import { MAX_CHARTS_IN_TAB, TAB_FULL_MESSAGE, type ChartGroupState } from '@/features/workspace/chartGroups';
import type { ChartTabState } from '@/store/chartStoreTypes';

// UX-26, step 2 of "several charts in one tab": what the tab row, the bar above the charts of a
// tab and the header of a chart show.

const shown = vi.hoisted(() => ({
  chartTabs: [] as unknown[],
  chartGroups: [] as unknown[],
  activeChartTabId: 'n1',
}));
vi.mock('@/store/chartStore', () => {
  const state = () => ({
    chartTabs: shown.chartTabs,
    chartGroups: shown.chartGroups,
    activeChartTabId: shown.activeChartTabId,
    activateChartTab: () => {},
  });
  const useChartStore = (selector: (value: object) => unknown) => selector(state());
  useChartStore.getState = state;
  return { useChartStore };
});

import { ChartGroupBar } from '@/components/ChartGroupBar';
import { ChartTabs, describeChartTabRowEntry } from '@/components/ChartTabs';
import { TileHeader, chartGroupMenuLabel } from '@/components/TileHeader';

const source = (path: string) => readFileSync(resolve(process.cwd(), path), 'utf8').replace(/\r\n/g, '\n');

const chart = (id: string, symbol: string, timeframe: ChartTimeframe = 'D'): ChartTabState => ({
  ...createBlankChartTab(1), id, timeframe, title: `NSE:${symbol}`, instrument: { symbol, exchange: 'NSE' },
});
const group = (id: string, chartIds: string[], over: Partial<ChartGroupState> = {}): ChartGroupState => ({
  id, grid: chartIds.length > 1 ? 'auto' : 'single', activeChartId: chartIds[0]!, chartIds, ...over,
});

const nifty = [chart('n1', 'NIFTY', '1m'), chart('n2', 'NIFTY', '5m'), chart('n3', 'NIFTY', '15m'), chart('n4', 'NIFTY', '1h')];
const banks = [chart('b1', 'HDFCBANK'), chart('b2', 'ICICIBANK')];
const alone = chart('r1', 'RELIANCE', '5m');

beforeEach(() => {
  shown.chartTabs = [...nifty, ...banks, alone];
  shown.chartGroups = [
    group('n1', ['n1', 'n2', 'n3', 'n4'], { grid: '2x2' }),
    group('b1', ['b1', 'b2'], { title: 'Banks' }),
    group('r1', ['r1']),
  ];
  shown.activeChartTabId = 'n1';
});

describe('UX-26 the name of a tab', () => {
  it('is that of its chart, with its time frame, for a tab of one chart, as before', () => {
    const entry = describeChartTabRowEntry(group('r1', ['r1']), [alone], ['NSE:RELIANCE']);
    expect(entry).toEqual({ label: 'RELIANCE', timeframeLabel: '5m', tooltip: 'NSE:RELIANCE (5 minutes)' });
    // The exchange comes back when two tabs of one chart show the same symbol of two exchanges.
    expect(describeChartTabRowEntry(group('r1', ['r1']), [alone], ['NSE:RELIANCE', 'BSE:RELIANCE']).label).toBe('RELIANCE \u00b7 NSE');
  });

  it('is the symbol of the first chart and the number of charts for a tab of several', () => {
    const entry = describeChartTabRowEntry(group('n1', ['n1', 'n2', 'n3', 'n4']), nifty, []);
    expect(entry.label).toBe('NIFTY \u00b7 4 charts');
    expect(entry.timeframeLabel).toBeNull();
    expect(entry.tooltip).toBe('NIFTY \u00b7 4 charts: NSE:NIFTY (1 minute), NSE:NIFTY (5 minutes), NSE:NIFTY (15 minutes), NSE:NIFTY (1 hour)');
    expect(describeChartTabRowEntry(group('b1', ['b1', 'b2']), banks, []).label).toBe('HDFCBANK \u00b7 2 charts');
  });

  it('is the name the person gave, for one chart and for several', () => {
    expect(describeChartTabRowEntry(group('b1', ['b1', 'b2'], { title: 'Banks' }), banks, []).label).toBe('Banks');
    const one = describeChartTabRowEntry(group('r1', ['r1'], { title: 'My stock' }), [alone], []);
    expect(one.label).toBe('My stock');
    expect(one.timeframeLabel).toBe('5m');
    expect(describeChartTabRowEntry(group('gone', ['gone'], { title: 'Kept' }), [], []).label).toBe('Kept');
  });

  it('names a tab in the list of "Move to another tab"', () => {
    const chartTabs = [...nifty, ...banks, alone];
    expect(chartGroupMenuLabel(group('n1', ['n1', 'n2', 'n3', 'n4']), chartTabs)).toBe('NIFTY \u00b7 4 charts');
    expect(chartGroupMenuLabel(group('b1', ['b1', 'b2'], { title: 'Banks' }), chartTabs)).toBe('Banks');
    expect(chartGroupMenuLabel(group('r1', ['r1']), chartTabs)).toBe('RELIANCE 5m');
  });
});

describe('UX-26 the tab row', () => {
  it('shows one entry for each tab, not for each chart', () => {
    const markup = renderToStaticMarkup(createElement(ChartTabs));
    expect(markup.match(/role="tab"/g)).toHaveLength(3);
    expect(markup.match(/data-chart-group-id="/g)).toHaveLength(3);
    expect(markup).toContain('data-chart-group-id="n1" data-chart-tab-id="n1" data-chart-count="4" data-active="true"');
    expect(markup).toContain('>NIFTY \u00b7 4 charts</span>');
    expect(markup).toContain('>Banks</span>');
    expect(markup).toContain('>RELIANCE</span>');
    // Only the tab of one chart shows a time frame.
    expect(markup.match(/data-tab-timeframe/g)).toHaveLength(1);
    expect(markup.match(/aria-selected="true"/g)).toHaveLength(1);
    // The x of a tab says how much it closes.
    expect(markup).toContain('title="Close tab (4 charts)"');
    expect(markup).toContain('aria-label="Close chart tab NIFTY \u00b7 4 charts"');
    expect(markup).toContain('aria-label="Close chart tab NSE:RELIANCE"');
  });

  it('marks the tab of the selected chart, whichever of its charts is selected', () => {
    shown.activeChartTabId = 'b2';
    shown.chartGroups = [group('n1', ['n1', 'n2', 'n3', 'n4']), group('b1', ['b1', 'b2'], { title: 'Banks', activeChartId: 'b2' }), group('r1', ['r1'])];
    const markup = renderToStaticMarkup(createElement(ChartTabs));
    expect(markup).toContain('data-chart-group-id="b1" data-chart-tab-id="b2" data-chart-count="2" data-active="true"');
    expect(markup.match(/data-active="true"/g)).toHaveLength(1);
  });

  it('has Rename tab, Add chart and Duplicate tab in the right-click menu, and renames by a double click', () => {
    const tabs = source('src/components/ChartTabs.tsx');
    expect(tabs).toContain('            Rename tab\n');
    expect(tabs).toContain('            Add chart\n');
    expect(tabs).toContain('duplicateChartGroup(contextMenu.groupId);');
    expect(tabs).toContain('addChartToGroup(contextMenu.groupId);');
    expect(tabs).toContain('disabled={!chartGroupHasRoom(contextMenuGroup)}');
    expect(tabs).toContain("title={chartGroupHasRoom(contextMenuGroup) ? 'Copies the selected chart into this tab' : TAB_FULL_MESSAGE}");
    expect(tabs).toMatch(/onDoubleClick=\{\(event\) => \{\n\s+if \(\(event\.target as HTMLElement\)\.closest\('\.eod-chart-tab-close'\)\) return;\n\s+startRename\(group\);/);
    // An empty name brings the automatic one back: the store takes the name as typed.
    expect(tabs).toContain('if (renaming) renameChartGroup(renaming.groupId, renaming.value);');
    // + and Same Chart copy only the selected chart into a new tab.
    expect(tabs).toContain('if (activeTab && canCopyActiveTab) duplicateChartTab(activeTab.id);');
    // A whole tab moves, closes and resets by a chart of it.
    expect(tabs).toContain('moveChartTab(contextMenuChartId, contextMenuIndex + step);');
    expect(tabs).toContain('resetChartTab(contextMenuChartId);');
  });
});

describe('UX-26 the bar above the charts of a tab', () => {
  const bar = (item: ChartGroupState) => renderToStaticMarkup(createElement(ChartGroupBar, { group: item }));
  const button = (markup: string, grid: string) => markup.match(new RegExp(`<button[^>]*data-group-grid="${grid.replace('+', '\\+')}"[^>]*>`))![0];

  it('shows the grid of the tab and greys a grid with fewer places than the tab has charts', () => {
    const markup = bar(group('n1', ['n1', 'n2', 'n3'], { grid: '1+2' }));
    expect(markup).toContain(`3 of ${MAX_CHARTS_IN_TAB} charts`);
    expect(button(markup, '1+2')).toContain('aria-pressed="true"');
    expect(button(markup, 'auto')).toContain('aria-pressed="false"');
    for (const grid of ['2x1', '1x2']) {
      expect(button(markup, grid)).toContain('disabled=""');
      expect(button(markup, grid)).toContain('This tab has 3 charts, and');
    }
    for (const grid of ['auto', '2x2', '1+2']) expect(button(markup, grid)).not.toContain('disabled');
  });

  it('greys "Add chart" at the limit and says why', () => {
    const add = (markup: string) => markup.match(/<button[^>]*data-group-add-chart[^>]*>/)![0];
    expect(add(bar(group('n1', ['n1', 'n2'])))).not.toContain('disabled');
    expect(add(bar(group('n1', ['n1', 'n2'])))).toContain('title="Copies the selected chart into this tab"');
    const full = add(bar(group('f', Array.from({ length: MAX_CHARTS_IN_TAB }, (_, index) => `f${index}`))));
    expect(full).toContain('disabled=""');
    expect(full).toContain(`title="${TAB_FULL_MESSAGE}"`);
    // UX-28 raised the limit from 6 to 10.
    expect(TAB_FULL_MESSAGE).toBe('A tab holds at most 10 charts.');
  });

  it('stands above the charts only when the tab has several, also while one is maximized', () => {
    const app = source('src/RootApp.tsx');
    expect(app).toContain('{severalCharts && activeGroup ? <ChartGroupBar group={activeGroup} /> : null}');
    expect(app).toContain('const showTiled = severalCharts && maximizedChartTabId === null;');
    // The grid of the tab, and no longer the grid preference, lays the charts out.
    expect(app).toContain("const tileGrid = !activeGroup || activeGroup.grid === 'single' ? 'auto' : activeGroup.grid;");
  });
});

describe('UX-26 the header of a chart in a tab', () => {
  it('has maximize, close and a menu to move the chart', () => {
    const markup = renderToStaticMarkup(createElement(TileHeader, { tab: nifty[1]!, isActive: true }));
    expect(markup).toContain('data-tile-control="maximize"');
    expect(markup).toContain('data-tile-control="close"');
    expect(markup).toContain('title="Close this chart"');
    expect(markup).toContain('data-tile-control="menu"');
    expect(markup).toContain('aria-haspopup="menu"');
    // Closed until it is opened.
    expect(markup).not.toContain('role="menu"');
  });

  it('closes only its chart, and moves it left, right, to a new tab or to another tab', () => {
    const header = source('src/components/TileHeader.tsx');
    expect(header).toContain('onClick={(event) => { event.stopPropagation(); closeChart(tab.id); }}');
    expect(header).not.toContain('closeChartTab');
    expect(header).toContain("label: 'Move left', separatorBefore: true, disabled: placeInGroup <= 0, run: () => moveChartInGroup(tab.id, -1)");
    expect(header).toContain("key: 'right', label: 'Move right',");
    expect(header).toContain("key: 'new', label: 'Move to a new tab',");
    expect(header).toContain('<div style={tileMenuHeadingStyle}>Move to another tab</div>');
    expect(header).toContain('onClick={() => { setMenu(null); moveChartToGroup(tab.id, group.id); }}');
    // A full tab is greyed in the list, with the reason.
    expect(header).toContain('disabled={full} title={full ? TAB_FULL_MESSAGE : undefined}');
    // A click on the menu does not select the chart again or start a drag in the grid.
    // UX-28: the chart of a tab is drawn by ChartTile.
    expect(source('src/components/ChartTile.tsx')).toContain("if ((event.target as HTMLElement).closest('button[data-tile-control]')) return;");
  });
});
