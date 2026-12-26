import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { ChartGroupState } from '@/features/workspace/chartGroups';

// UX-27, step 3 of "several charts in one tab": the three links in the bar of a tab, and the
// time frame tab in the menu beside +.

vi.mock('@/store/chartStore', () => ({
  useChartStore: (selector: (value: object) => unknown) => selector({}),
}));

import { ChartGroupBar } from '@/components/ChartGroupBar';

const source = (path: string) => readFileSync(resolve(process.cwd(), path), 'utf8').replace(/\r\n/g, '\n');
const group = (over: Partial<ChartGroupState> = {}): ChartGroupState => ({
  id: 'g', grid: 'auto', activeChartId: 'a', chartIds: ['a', 'b', 'c'], ...over,
});

describe('UX-27 the links in the bar of a tab', () => {
  const button = (markup: string, kind: string) => markup.match(new RegExp(`<button[^>]*data-group-link="${kind}"[^>]*>[^<]*</button>`))![0];

  it('are three: Symbol, Time frame and Crosshair, all off for a tab without links', () => {
    const markup = renderToStaticMarkup(createElement(ChartGroupBar, { group: group() }));
    expect(markup.match(/data-group-link="/g)).toHaveLength(3);
    expect(markup).toContain('aria-label="Links of this tab"');
    for (const [kind, label] of [['symbol', 'Symbol'], ['timeframe', 'Time frame'], ['crosshair', 'Crosshair']] as const) {
      expect(button(markup, kind)).toContain(`>${label}</button>`);
      expect(button(markup, kind)).toContain('aria-pressed="false"');
    }
    // What a link does once it is on, and that it starts with the next choice.
    expect(button(markup, 'symbol')).toContain('the next symbol you choose is shown on every chart of this tab');
    expect(button(markup, 'timeframe')).toContain('the next time frame you choose is set on every chart of this tab');
  });

  it('show which links of the tab are on', () => {
    const markup = renderToStaticMarkup(createElement(ChartGroupBar, { group: group({ links: { symbol: true, crosshair: true } }) }));
    expect(button(markup, 'symbol')).toContain('aria-pressed="true"');
    expect(button(markup, 'timeframe')).toContain('aria-pressed="false"');
    expect(button(markup, 'crosshair')).toContain('aria-pressed="true"');
    expect(button(markup, 'symbol')).toContain('Symbol link is on');
  });

  it('switch one link of this tab with a click', () => {
    expect(source('src/components/ChartGroupBar.tsx')).toContain('onClick={() => setChartGroupLinks(group.id, { [link.kind]: !on })}');
  });
});

describe('UX-27 the time frame tab in the menu beside +', () => {
  const tabs = source('src/components/ChartTabs.tsx');

  it('is the entry "1m, 5m, 15m, 1h", greyed without a symbol', () => {
    expect(source('src/features/charts/chartArrangement.ts')).toContain("label: '1m, 5m, 15m, 1h',");
    expect(tabs).toContain(`    {
      label: TIME_FRAME_TAB.label,
      title: activeTab?.instrument ? TIME_FRAME_TAB.description : 'Open a symbol first',
      disabled: !activeTab?.instrument,
      run: openTimeFrameTab,
    },`);
    // It stands with the ways of opening a chart, before Reopen Closed Tab.
    expect(tabs.indexOf('label: TIME_FRAME_TAB.label')).toBeGreaterThan(tabs.indexOf("label: 'Blank Chart'"));
    expect(tabs.indexOf('label: TIME_FRAME_TAB.label')).toBeLessThan(tabs.indexOf("label: 'Reopen Closed Tab'"));
  });

  it('opens new charts of the selected symbol as one tab, and copies no chart', () => {
    expect(tabs).toContain(`    const charts = buildArrangementCharts(activeTab, TIME_FRAME_TAB.timeframes);
    if (charts) openChartGroup({ charts, grid: TIME_FRAME_TAB.grid, links: TIME_FRAME_TAB.links });`);
  });

  it('leaves a symbol without minute data to the present notice, which offers the daily chart for that chart alone', () => {
    // Each of the four charts is an intraday chart like any other, so the notice of UX-23 shows on it.
    expect(source('src/components/FeedbackStates.tsx')).toContain('Show daily chart');
    expect(source('src/components/ChartCanvas.tsx')).toContain(`                  onShowDaily: () => {
                    if (tabId && tabId !== useChartStore.getState().activeChartTabId) activateChartTab(tabId);
                    setTimeframe('D');
                  },`);
    // The time frame link of the tab is off, so only the chart that was clicked goes to daily.
    expect(source('src/features/charts/chartArrangement.ts')).toContain('links: { symbol: true, crosshair: true } as const,');
  });
});
