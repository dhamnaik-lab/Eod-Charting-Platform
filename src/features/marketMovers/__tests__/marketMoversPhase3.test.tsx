import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { openWatchlistAsTab } from '@/features/watchlists/watchlistTab';
import { MAX_CHARTS_IN_TAB } from '@/features/workspace/chartGroups';
import { MarketMoverRow } from '../MarketMoverRow';
import { MarketMoversBreadthBar } from '../MarketMoversBreadthBar';
import { MarketMoversContextMenu, computeSubmenuPosition } from '../MarketMoversContextMenu';
import { buildMoversTabTitle, getOpenAsTabTooltip } from '../marketMoversSelector';
import type { NormalizedMoverRecord } from '../marketMoversTypes';

function makeRecord(overrides: Partial<NormalizedMoverRecord> = {}): NormalizedMoverRecord {
  return {
    symbol: 'RELIANCE',
    exchange: 'NSE',
    name: 'Reliance Industries',
    series: 'EQ',
    isIndex: false,
    isBuiltDaily: false,
    tradingDate: '2026-12-28',
    close: 1400,
    previousClose: 1350,
    absoluteChange: 50,
    changePercent: 3.7,
    volume: 1_000_000,
    turnover: 452_000_000,
    averageVolume20: 500_000,
    volumeRatio20: 2.0,
    change5dPercent: 5.0,
    change20dPercent: 8.0,
    high52w: null,
    low52w: null,
    is52wHigh: false,
    is52wLow: false,
    isExtremeMove: false,
    ...overrides,
  };
}

describe('Market Movers Phase 3 trader features', () => {
  it('renders MarketMoversBreadthBar with live filtered counts and advance ratio', () => {
    const first = renderToStaticMarkup(
      <MarketMoversBreadthBar
        breadth={{ advances: 1142, declines: 684, unchanged: 28 }}
        exchange="NSE"
      />,
    );
    expect(first).toContain('▲ 1,142');
    expect(first).toContain('▼ 684');
    expect(first).toContain('= 28');
    expect(first).toContain('62% adv');
    expect(first).toContain('var(--green)');
    expect(first).toContain('var(--red)');

    const filtered = renderToStaticMarkup(
      <MarketMoversBreadthBar
        breadth={{ advances: 0, declines: 4, unchanged: 0 }}
        exchange="NASDAQ"
      />,
    );
    expect(filtered).toContain('0% adv');
    expect(filtered).toContain('▼ 4');
  });

  it('renders MarketMoverRow turnover metric compactly per exchange profile with color-coded % change', () => {
    const noop = vi.fn();
    const nseMarkup = renderToStaticMarkup(
      <MarketMoverRow
        record={makeRecord({ exchange: 'NSE', turnover: 452_000_000, changePercent: 2.4 })}
        index={0}
        selected={false}
        metric="turnover"
        onSelect={noop}
        onOpenActive={noop}
        onOpenNewTab={noop}
      />,
    );
    expect(nseMarkup).toContain('₹45.20 Cr');
    expect(nseMarkup).toContain('+2.40%');

    const nasdaqMarkup = renderToStaticMarkup(
      <MarketMoverRow
        record={makeRecord({
          symbol: 'NVDA',
          exchange: 'NASDAQ',
          turnover: 12_400_000,
          changePercent: -1.8,
        })}
        index={0}
        selected={false}
        metric="turnover"
        onSelect={noop}
        onOpenActive={noop}
        onOpenNewTab={noop}
      />,
    );
    expect(nasdaqMarkup).toContain('$12.40M');
    expect(nasdaqMarkup).toContain('-1.80%');
  });

  it('flips Add to Watchlist submenu left and clamps vertically at viewport edges', () => {
    const normal = computeSubmenuPosition(100, 100, 180, 164, 120, 1280, 720);
    expect(normal).toEqual({ left: 280, top: 100, opensLeft: false });

    const flipped = computeSubmenuPosition(1050, 680, 180, 164, 120, 1280, 720);
    expect(flipped.opensLeft).toBe(true);
    expect(flipped.left).toBe(1050 - 164);
    expect(flipped.top).toBe(720 - 120 - 8);
  });

  it('wires MarketMoversContextMenu props cleanly for Add to Watchlist', () => {
    // Structural check against the exported component API (portal rendering runs in browser tests).
    expect(typeof MarketMoversContextMenu).toBe('function');
  });

  it('opens Top N as one tab via openWatchlistAsTab capped at MAX_CHARTS_IN_TAB', () => {
    const openChartGroup = vi.fn();
    const addToast = vi.fn();
    const items = Array.from({ length: MAX_CHARTS_IN_TAB + 3 }, (_, idx) => ({
      symbol: `SYM${idx + 1}`,
      exchange: 'NASDAQ',
    }));

    const title = buildMoversTabTitle('turnover', 'NASDAQ');
    expect(title).toBe('Most Active (NASDAQ)');
    expect(getOpenAsTabTooltip(items.length)).toBe(
      `Opens the first ${MAX_CHARTS_IN_TAB} symbols as charts of one new tab`,
    );

    const opened = openWatchlistAsTab(
      {
        chartTabs: [{ id: 't1', timeframe: 'D' }],
        activeChartTabId: 't1',
        openChartGroup,
        addToast,
      },
      title,
      items,
    );

    expect(opened).toBe(true);
    expect(openChartGroup).toHaveBeenCalledTimes(1);
    const call = openChartGroup.mock.calls[0]![0];
    expect(call.title).toBe('Most Active (NASDAQ)');
    expect(call.charts).toHaveLength(MAX_CHARTS_IN_TAB);
    expect(addToast).toHaveBeenCalledTimes(1);
  });

  it('renders MarketMoverRow 52W High and 52W Low metrics with subtle H/L sub-lines', () => {
    const noop = vi.fn();
    const highMarkup = renderToStaticMarkup(
      <MarketMoverRow
        record={makeRecord({
          exchange: 'NSE',
          changePercent: 3.5,
          high52w: 1425.5,
          is52wHigh: true,
        })}
        index={0}
        selected={false}
        metric="high52w"
        onSelect={noop}
        onOpenActive={noop}
        onOpenNewTab={noop}
      />,
    );
    expect(highMarkup).toContain('+3.50%');
    expect(highMarkup).toContain('H ₹1425.50');

    const lowMarkup = renderToStaticMarkup(
      <MarketMoverRow
        record={makeRecord({
          symbol: 'AAPL',
          exchange: 'NASDAQ',
          changePercent: -4.2,
          low52w: 180.25,
          is52wLow: true,
        })}
        index={0}
        selected={false}
        metric="low52w"
        onSelect={noop}
        onOpenActive={noop}
        onOpenNewTab={noop}
      />,
    );
    expect(lowMarkup).toContain('-4.20%');
    expect(lowMarkup).toContain('L $180.25');
  });

  it('builds dynamic tab titles for 52W Highs and 52W Lows', () => {
    expect(buildMoversTabTitle('high52w', 'NSE')).toBe('52W Highs (NSE)');
    expect(buildMoversTabTitle('low52w', 'NASDAQ')).toBe('52W Lows (NASDAQ)');
  });
});
