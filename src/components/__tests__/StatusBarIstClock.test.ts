import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { formatTimeForExchange } from '@/plugins/exchangeProfiles';

const storeState = vi.hoisted(() => ({
  activeTab: null as {
    instrument: { symbol: string; exchange: string };
    viewport: { startIndex: number; endIndex: number };
    displayBars: Array<{ date: string }>;
  } | null,
}));

vi.mock('@/store/chartStore', () => ({
  getActiveChartTab: () => storeState.activeTab,
  useChartStore: (selector: (state: Record<string, unknown>) => unknown) => selector({
    snapshot: null,
    chartTabs: [],
    activeChartTabId: '',
    isDatabaseTransitioning: false,
    databaseTransitionMessage: null,
    importProgress: { running: false },
    downloadProgress: { running: false, error: null },
    workspaceAutosaveError: null,
  }),
}));

import { StatusBar } from '../StatusBar';

const source = readFileSync(resolve(process.cwd(), 'src/components/StatusBar.tsx'), 'utf8');

afterEach(() => {
  storeState.activeTab = null;
});

describe('Status bar exchange clock contract', () => {
  it('delegates clock formatting to ExchangeProfile policy with generic null default', () => {
    expect(source).toContain("import { formatTimeForExchange } from '@/plugins/exchangeProfiles';");
    expect(source).toContain('formatTimeForExchange(clock, exchange ?? null)');
    expect(source).not.toContain("exchange ?? 'NSE'");
    expect(source).toContain('{timeText}');
    expect(source).toContain('{timezoneLabel}');
  });

  it('preserves the existing one-second update and other status fields', () => {
    expect(source).toContain('window.setInterval(() => setClock(new Date()), 1000)');
    expect(source).toContain('window.clearInterval(timer)');
    expect(source).toContain('countVisibleBars(activeTab.viewport, activeTab.displayBars.length)');
    expect(source).toContain('{visibleBarCount}');
    expect(source).toContain("snapshot?.dbStats?.dateFrom ?? '-'");
    expect(source).toContain("import { formatVisibleDateRange } from '@/features/charts/chartScrollbarModel';");
    expect(source).toContain('visibleDateRangeLabel');
    expect(source).toContain("fontVariantNumeric: 'tabular-nums'");
  });

  it('renders the active chart visible date range badge when bars are visible', () => {
    storeState.activeTab = {
      instrument: { symbol: 'RELIANCE', exchange: 'NSE' },
      viewport: { startIndex: 0, endIndex: 2 },
      displayBars: [{ date: '2026-03-27' }, { date: '2026-12-18' }],
    };
    const markup = renderToStaticMarkup(createElement(StatusBar));
    expect(markup).toContain('Visible chart date range');
    expect(markup).toContain('27 Mar 26 -&gt; 18 Dec 26');

    storeState.activeTab = null;
    expect(renderToStaticMarkup(createElement(StatusBar))).not.toContain('Visible chart date range');
  });

  it('uses India local civil time (IST / Asia/Kolkata) for NSE/BSE/MCX and UTC fallback for null/generic venues', () => {
    const reference = new Date('2026-11-04T15:30:00.000Z');
    expect(formatTimeForExchange(reference, 'NSE')).toEqual({
      timeText: '21:00:00',
      timezoneLabel: 'IST',
    });
    expect(formatTimeForExchange(reference, 'BSE')).toEqual({
      timeText: '21:00:00',
      timezoneLabel: 'IST',
    });
    expect(formatTimeForExchange(reference, 'MCX')).toEqual({
      timeText: '21:00:00',
      timezoneLabel: 'IST',
    });
    expect(formatTimeForExchange(reference, null)).toEqual({
      timeText: '15:30:00',
      timezoneLabel: 'UTC',
    });
    expect(formatTimeForExchange(reference, undefined)).toEqual({
      timeText: '15:30:00',
      timezoneLabel: 'UTC',
    });
    expect(formatTimeForExchange(reference, 'NASDAQ')).toEqual({
      timeText: '15:30:00',
      timezoneLabel: 'UTC',
    });
  });
});
