import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import {
  ChartTabs,
  computeChartTabScrollState,
  computeChartTabScrollStep,
  EMPTY_CHART_TAB_SCROLL_STATE,
  formatChartTabTooltip,
  formatCompactTabLabel,
  getChartTabContextMenuAvailability,
} from '../ChartTabs';

const state = vi.hoisted(() => ({
  chartTabs: [
    {
      id: 'tab-1',
      title: 'NSE:RELIANCE',
      instrument: { symbol: 'RELIANCE', exchange: 'NSE' } as { symbol: string; exchange: string } | null,
      timeframe: '1m' as string | undefined,
    },
    {
      id: 'tab-2',
      title: 'NSE:INFY',
      instrument: { symbol: 'INFY', exchange: 'NSE' } as { symbol: string; exchange: string } | null,
      timeframe: 'D' as string | undefined,
    },
  ],
  activeChartTabId: 'tab-1',
}));

vi.mock('@/store/chartStore', () => ({
  useChartStore: (select: (value: unknown) => unknown) =>
    select({
      chartTabs: state.chartTabs,
      activeChartTabId: state.activeChartTabId,
      activateChartTab: vi.fn(),
      closeChartTab: vi.fn(),
      closeOtherChartTabs: vi.fn(),
      closeChartTabsToRight: vi.fn(),
      resetChartTab: vi.fn(),
      createChartTab: vi.fn(),
      duplicateChartTab: vi.fn(),
    }),
}));

const source = (path: string) => readFileSync(resolve(process.cwd(), path), 'utf8').replace(/\r\n/g, '\n');

describe('formatCompactTabLabel', () => {
  it('drops the exchange prefix when the short name is unique', () => {
    expect(formatCompactTabLabel('NSE:RELIANCE', ['NSE:RELIANCE', 'NSE:INFY'])).toBe('RELIANCE');
    expect(formatCompactTabLabel('NSE INDEX:NIFTY 50', ['NSE INDEX:NIFTY 50'])).toBe('NIFTY 50');
  });

  it('keeps the exchange as a suffix when the short name is ambiguous', () => {
    const titles = ['NSE:RELIANCE', 'BSE:RELIANCE'];
    expect(formatCompactTabLabel('NSE:RELIANCE', titles)).toBe('RELIANCE \u00b7 NSE');
    expect(formatCompactTabLabel('BSE:RELIANCE', titles)).toBe('RELIANCE \u00b7 BSE');
  });

  it('leaves titles without an exchange prefix unchanged', () => {
    expect(formatCompactTabLabel('Untitled', ['Untitled'])).toBe('Untitled');
  });
});

describe('ChartTabs scroll button state helpers', () => {
  it('returns empty state when tabs fit, within 1px HiDPI tolerance, or with invalid width', () => {
    expect(computeChartTabScrollState({ scrollLeft: 0, scrollWidth: 300, clientWidth: 400 }))
      .toEqual(EMPTY_CHART_TAB_SCROLL_STATE);
    expect(computeChartTabScrollState({ scrollLeft: 0, scrollWidth: 401, clientWidth: 400 }))
      .toEqual(EMPTY_CHART_TAB_SCROLL_STATE);
    expect(computeChartTabScrollState({ scrollLeft: 0, scrollWidth: 800, clientWidth: 0 }))
      .toEqual(EMPTY_CHART_TAB_SCROLL_STATE);
    expect(computeChartTabScrollState({ scrollLeft: 0, scrollWidth: Number.NaN, clientWidth: 400 }))
      .toEqual(EMPTY_CHART_TAB_SCROLL_STATE);
    expect(computeChartTabScrollState({ scrollLeft: 0, scrollWidth: 800, clientWidth: Number.POSITIVE_INFINITY }))
      .toEqual(EMPTY_CHART_TAB_SCROLL_STATE);
  });

  it('tracks left edge, middle, and right edge with 1px HiDPI tolerance', () => {
    expect(computeChartTabScrollState({ scrollLeft: 0, scrollWidth: 800, clientWidth: 400 })).toEqual({
      hasOverflow: true,
      canScrollLeft: false,
      canScrollRight: true,
    });
    expect(computeChartTabScrollState({ scrollLeft: 180, scrollWidth: 800, clientWidth: 400 })).toEqual({
      hasOverflow: true,
      canScrollLeft: true,
      canScrollRight: true,
    });
    expect(computeChartTabScrollState({ scrollLeft: 400, scrollWidth: 800, clientWidth: 400 })).toEqual({
      hasOverflow: true,
      canScrollLeft: true,
      canScrollRight: false,
    });
    expect(computeChartTabScrollState({ scrollLeft: 399.5, scrollWidth: 800, clientWidth: 400 })).toEqual({
      hasOverflow: true,
      canScrollLeft: true,
      canScrollRight: false,
    });
  });

  it('computes scroll step with 140px floor, 50% width scaling, and 160px invalid fallback', () => {
    expect(computeChartTabScrollStep(200)).toBe(140);
    expect(computeChartTabScrollStep(500)).toBe(250);
    expect(computeChartTabScrollStep(0)).toBe(160);
    expect(computeChartTabScrollStep(Number.NaN)).toBe(160);
  });
});

describe('ChartTabs overflow scroll buttons rendering and wiring', () => {
  it('omits left/right scroll buttons when there is no overflow', () => {
    const html = renderToStaticMarkup(createElement(ChartTabs));
    expect(html).toContain('role="tablist"');
    expect(html).toContain('aria-label="New chart tab"');
    expect(html).not.toContain('aria-label="Scroll chart tabs left"');
    expect(html).not.toContain('aria-label="Scroll chart tabs right"');
  });

  it('places left button before tablist, right button before +, and preserves wheel/scroll observers', () => {
    const text = source('src/components/ChartTabs.tsx');
    const leftIdx = text.indexOf('aria-label="Scroll chart tabs left"');
    const listIdx = text.indexOf('role="tablist"');
    const rightIdx = text.indexOf('aria-label="Scroll chart tabs right"');
    const newBtnIdx = text.indexOf('aria-label="New chart tab"');

    expect(leftIdx).toBeGreaterThan(-1);
    expect(listIdx).toBeGreaterThan(leftIdx);
    expect(rightIdx).toBeGreaterThan(listIdx);
    expect(newBtnIdx).toBeGreaterThan(rightIdx);

    expect(text).toContain("element.addEventListener('scroll', updateScrollState, { passive: true });");
    expect(text).toContain('new ResizeObserver(() => updateScrollState())');
    expect(text).toContain("activeTabButton?.scrollIntoView({ inline: 'nearest', block: 'nearest' });");
    expect(text).toContain('element.scrollLeft += delta;');
  });

  it('shows the close button only on the active tab when multiple tabs are open and hides it on the sole tab', () => {
    const originalTabs = state.chartTabs;
    const originalActiveId = state.activeChartTabId;
    try {
      const multipleHtml = renderToStaticMarkup(createElement(ChartTabs));
      expect(multipleHtml).toContain('aria-label="Close chart tab NSE:RELIANCE"');
      expect(multipleHtml).not.toContain('aria-label="Close chart tab NSE:INFY"');
      expect(multipleHtml.match(/title="Close tab"/g)).toHaveLength(1);
      expect(multipleHtml).toContain('title="NSE:RELIANCE (1 minute)"');
      expect(multipleHtml).toContain('title="NSE:INFY (Daily)"');

      state.chartTabs = [originalTabs[0]];
      state.activeChartTabId = 'tab-1';
      const singleHtml = renderToStaticMarkup(createElement(ChartTabs));
      expect(singleHtml).not.toContain('title="Close tab"');
    } finally {
      state.chartTabs = originalTabs;
      state.activeChartTabId = originalActiveId;
    }
  });

  it('formats tab hover tooltips with symbol and timeframe labels', () => {
    expect(formatChartTabTooltip({
      title: 'Chart 1',
      instrument: { exchange: 'NSE', symbol: 'HDFCBANK' },
      timeframe: '1m',
    })).toBe('NSE:HDFCBANK (1 minute)');
    expect(formatChartTabTooltip({
      title: 'NSE:TCS',
      instrument: { exchange: 'NSE', symbol: 'TCS' },
      timeframe: '5m',
    })).toBe('NSE:TCS (5 minutes)');
    expect(formatChartTabTooltip({
      title: 'NSE:INFY',
      instrument: { exchange: 'NSE', symbol: 'INFY' },
      timeframe: 'D',
    })).toBe('NSE:INFY (Daily)');
    expect(formatChartTabTooltip({
      title: 'NSE:SBIN',
      instrument: { exchange: 'NSE', symbol: 'SBIN' },
      timeframe: 'W',
    })).toBe('NSE:SBIN (Weekly)');
    expect(formatChartTabTooltip({
      title: 'Chart 1',
      instrument: null,
      timeframe: 'D',
    })).toBe('Chart 1 (Daily)');
    expect(formatChartTabTooltip({
      title: 'Chart 2',
      instrument: null,
    })).toBe('Chart 2');
  });
});

describe('ChartTabs right-click context menu actions', () => {
  it('computes menu action availability for sole, first, middle, last, and missing tabs', () => {
    const one = [{ id: 'a' }];
    expect(getChartTabContextMenuAvailability(one, 'a')).toEqual({
      canCloseTab: false,
      canCloseOtherTabs: false,
      canCloseTabsToRight: false,
      canResetTab: true,
    });

    const three = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];
    expect(getChartTabContextMenuAvailability(three, 'a')).toEqual({
      canCloseTab: true,
      canCloseOtherTabs: true,
      canCloseTabsToRight: true,
      canResetTab: true,
    });
    expect(getChartTabContextMenuAvailability(three, 'b')).toEqual({
      canCloseTab: true,
      canCloseOtherTabs: true,
      canCloseTabsToRight: true,
      canResetTab: true,
    });
    expect(getChartTabContextMenuAvailability(three, 'c')).toEqual({
      canCloseTab: true,
      canCloseOtherTabs: true,
      canCloseTabsToRight: false,
      canResetTab: true,
    });
    expect(getChartTabContextMenuAvailability(three, 'missing')).toEqual({
      canCloseTab: false,
      canCloseOtherTabs: false,
      canCloseTabsToRight: false,
      canResetTab: false,
    });
  });

  it('wires all five menu items and Escape dismissal in ChartTabs', () => {
    const text = source('src/components/ChartTabs.tsx');
    for (const label of [
      'Duplicate tab',
      'Reset tab to blank',
      'Close tab',
      'Close other tabs',
      'Close tabs to the right',
    ]) {
      expect(text).toContain(label);
    }
    expect(text).toContain("if (event.key === 'Escape')");
    expect(text).toContain("window.addEventListener('keydown', onKeyDown);");
  });
});
