import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { RunningFeed } from '@/features/intraday/liveFeedStore';

// The server render of a Zustand store shows its first state, so the state is given here.
const shown = vi.hoisted(() => ({ feed: null as unknown }));
vi.mock('@/store/chartStore', () => ({
  useChartStore: (selector: (state: object) => unknown) => selector({ snapshot: { activeDatabasePath: 'E:\\db' } }),
}));
vi.mock('@/features/intraday/liveFeedStore', () => ({
  useRunningFeedStore: (selector: (state: object) => unknown) => selector({ feed: shown.feed }),
}));

import { ChartLegendDataStatus, StatusBarDataStatus } from '@/components/ChartDataStatusTag';
import { createBlankChartTab } from '@/features/charts/chartTabWorkspaceService';
import type { ChartTabState } from '@/store/chartStoreTypes';

const bar = { date: '2026-12-24T10:45:00', timestamp: 1, open: 1, high: 1, low: 1, close: 1, volume: 1 };
const tab = (part: Partial<ChartTabState> = {}): ChartTabState => ({
  ...createBlankChartTab(1), instrument: { symbol: 'ABC', exchange: 'NSE' }, timeframe: '5m', displayBars: [bar], ...part,
});
const replay: RunningFeed = { state: 'replaying', name: 'Replay of 20261224', symbols: ['NSE:ABC'], symbolCount: 1, databasePath: 'E:\\db' };

describe('UX-03 the label of the prices', () => {
  it('stands in the status bar as a button on an intraday chart', () => {
    shown.feed = replay;
    const markup = renderToStaticMarkup(<StatusBarDataStatus tab={tab()} />);
    expect(markup).toContain('<button');
    expect(markup).toContain('Replay');
    expect(markup).toContain('24 Dec 2026 10:45');
    expect(markup).toContain('not live prices');
  });

  it('stands in the status bar without a button on a daily chart, and not beside its symbol', () => {
    shown.feed = null;
    const day = tab({ timeframe: 'D', displayBars: [{ ...bar, date: '2026-12-24' }] });
    const markup = renderToStaticMarkup(<StatusBarDataStatus tab={day} />);
    expect(markup).toContain('End of day');
    expect(markup).not.toContain('<button');
    expect(renderToStaticMarkup(<ChartLegendDataStatus tab={day} />)).toBe('');
  });

  it('stands beside the symbol of an intraday chart, in words and not in color alone', () => {
    shown.feed = null;
    expect(renderToStaticMarkup(<ChartLegendDataStatus tab={tab()} />)).toContain('>Stored</span>');
    shown.feed = replay;
    expect(renderToStaticMarkup(<ChartLegendDataStatus tab={tab()} />)).toContain('>Replay</span>');
  });

  it('is not there without a chart, a symbol or bars', () => {
    for (const none of [null, undefined, tab({ instrument: null }), tab({ displayBars: [] })]) {
      expect(renderToStaticMarkup(<StatusBarDataStatus tab={none} />)).toBe('');
      expect(renderToStaticMarkup(<ChartLegendDataStatus tab={none} />)).toBe('');
    }
  });
});
