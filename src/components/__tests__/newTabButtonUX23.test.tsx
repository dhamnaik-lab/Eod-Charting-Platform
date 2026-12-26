import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { ChartTabs, newChartTabAction } from '@/components/ChartTabs';
import { IntradayChartNotice } from '@/components/FeedbackStates';
import { createChartTabSessionController } from '@/features/charts/chartTabSessionController';
import { createBlankChartTab } from '@/features/charts/chartTabWorkspaceService';
import type { ChartStoreState } from '@/store/chartStoreTypes';

// UX-23: the + button copies the chart shown.

vi.mock('@/store/chartStore', () => ({
  useChartStore: (select: (value: unknown) => unknown) =>
    select({
      chartTabs: [{ id: 'tab-1', title: 'NSE:RELIANCE', instrument: { symbol: 'RELIANCE', exchange: 'NSE' }, timeframe: '5m' }],
      activeChartTabId: 'tab-1',
    }),
}));

const source = (path: string) => readFileSync(resolve(process.cwd(), path), 'utf8').replace(/\r\n/g, '\n');

describe('UX-23 the + button', () => {
  it('copies a chart with a symbol and opens a blank tab for a chart without one', () => {
    expect(newChartTabAction({ instrument: { symbol: 'ABC', exchange: 'NSE' } })).toBe('copy');
    // A chart that is still loading its symbol has one.
    expect(newChartTabAction({ instrument: null, requestedInstrument: { symbol: 'ABC', exchange: 'NSE' } })).toBe('copy');
    expect(newChartTabAction({ instrument: null, requestedInstrument: null })).toBe('blank');
    expect(newChartTabAction(undefined)).toBe('blank');

    const tabs = source('src/components/ChartTabs.tsx');
    expect(tabs).toContain(`  const addSameOrBlankTab = () => {
    if (activeTab && canCopyActiveTab) duplicateChartTab(activeTab.id);
    else createChartTab();
  };`);
    expect(tabs).toContain('onClick={addSameOrBlankTab}');
  });

  it('has a menu beside it with five choices, for the keyboard too', () => {
    const tabs = source('src/components/ChartTabs.tsx');
    for (const label of ['Same Chart', 'Blank Chart', 'Reopen Closed Tab', 'Scanner', 'Backtester']) {
      expect(tabs).toContain(`label: '${label}'`);
    }
    // Arrow keys, Home and End move in the menu; Esc closes it and gives the button the keys again.
    expect(tabs).toContain(`onKeyDown={(event) => moveRovingFocus(event, '[role="menuitem"]', 'vertical')}`);
    expect(tabs).toContain(`      if (event.key === 'Escape') {
        event.preventDefault();
        setNewTabMenu(null);
        newTabMenuButtonRef.current?.focus();`);
    expect(tabs).toContain(`querySelector<HTMLElement>('[role="menuitem"]:not(:disabled)')?.focus();`);

    const html = renderToStaticMarkup(createElement(ChartTabs));
    expect(html).toContain('aria-label="New chart tab"');
    expect(html).toContain('title="New tab with the same chart"');
    expect(html).toContain('aria-label="More ways to open a tab"');
    expect(html).toContain('aria-haspopup="menu"');
    expect(html).toContain('aria-expanded="false"');
    // Closed until it is asked for.
    expect(html).not.toContain('role="menu"');
  });

  it('leaves the blank tab of the layout presets, the Scanner and the Symbols panel as it was', () => {
    const loaded = {
      ...createBlankChartTab(1), id: 'loaded', timeframe: '5m' as const,
      instrument: { symbol: 'ABC', exchange: 'NSE' },
      drawings: [{ id: 'line', kind: 'hline', price: 10 }] as never,
    };
    let state = { chartTabs: [loaded], activeChartTabId: 'loaded', maximizedChartTabId: null } as unknown as ChartStoreState;
    const session = createChartTabSessionController({
      getState: () => state,
      setState: (update) => {
        state = { ...state, ...(typeof update === 'function' ? update(state) : update) };
      },
      resetChartInteractionUi: vi.fn(),
      hydrateChartTabData: vi.fn(async () => undefined),
    });

    session.createChartTab();

    const created = state.chartTabs[1]!;
    expect(created.instrument).toBeNull();
    expect(created.drawings).toEqual([]);
    // UX-10: the time frame of the chart shown before.
    expect(created.timeframe).toBe('5m');
    expect(state.activeChartTabId).toBe(created.id);
  });

  it('offers the daily chart on an intraday chart without data, beside Import data', () => {
    const noop = () => undefined;
    const both = renderToStaticMarkup(createElement(IntradayChartNotice, {
      text: 'ABC has no intraday data.', onImport: noop, onShowDaily: noop,
    }));
    expect(both.indexOf('Import data')).toBeGreaterThan(-1);
    expect(both.indexOf('Show daily chart')).toBeGreaterThan(both.indexOf('Import data'));
    expect(both.match(/pointer-events:auto/g)).toHaveLength(2);
    expect(renderToStaticMarkup(createElement(IntradayChartNotice, { text: 'Loading...' }))).not.toContain('Show daily chart');

    const canvas = source('src/components/ChartCanvas.tsx');
    expect(canvas).toContain(`                  onShowDaily: () => {
                    if (tabId && tabId !== useChartStore.getState().activeChartTabId) activateChartTab(tabId);
                    setTimeframe('D');
                  },`);
  });
});
