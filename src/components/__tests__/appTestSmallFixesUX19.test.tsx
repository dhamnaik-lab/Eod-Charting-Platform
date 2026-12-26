import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { firstFavoriteToolbarPosition } from '@/components/FavoriteToolsToolbar';
import { TileHeader } from '@/components/TileHeader';
import { createBlankChartTab } from '@/features/charts/chartTabWorkspaceService';
import { fitWatchlistTrailing } from '@/features/watchlists/watchlistRowVisuals';

vi.mock('@/store/chartStore', () => ({ useChartStore: (selector: (state: object) => unknown) => selector({ activateChartTab: () => {} }) }));

const source = (path: string) => readFileSync(resolve(process.cwd(), path), 'utf8').replace(/\r\n/g, '\n');

describe('UX-19: the small faults seen in the application test', () => {
  it('shows the whole % beside a price above 1,000 at the usual sidebar width', () => {
    for (const price of ['999.95', '1,234.50', '23,456.70']) {
      expect(fitWatchlistTrailing(280, price, '+1.02%').change, price).toBe(true);
      expect(fitWatchlistTrailing(280, price, '+1.02%').sparkline, price).toBe(false);
    }
    expect(fitWatchlistTrailing(280, '1,234.50', '+1.02%').changeColumn).toBe(true);
    expect(fitWatchlistTrailing(280, '23,456.70', '+1.02%').changeColumn).toBe(false);
  });

  it('leaves out a % that has no room, and brings the drawings back in a wide sidebar', () => {
    expect(fitWatchlistTrailing(280, '1,23,456.00', '−12.34%').change).toBe(false);
    expect(fitWatchlistTrailing(320, '1,23,456.00', '−12.34%').change).toBe(true);
    expect(fitWatchlistTrailing(320, '1,234.50', '+1.02%').sparkline).toBe(true);
    expect(fitWatchlistTrailing(400, '23,456.70', '+1.02%')).toEqual({ sparkline: true, changeBar: true, change: true, changeColumn: true });
  });

  it('keeps the symbol of a narrow tile, and gives its full name on hover', () => {
    const tab = { ...createBlankChartTab(1), instrument: { symbol: 'RELIANCE', exchange: 'NSE' },
      displayBars: [{ date: '2026-12-24', timestamp: Date.UTC(2026, 11, 24), open: 100, high: 110, low: 95, close: 105, volume: 1 }] };
    const html = renderToStaticMarkup(<TileHeader tab={tab} isActive />);
    expect(html).toContain('title="NSE:RELIANCE"');
    expect(html).toMatch(/class="eod-tile-wide"[^>]*>NSE</);
    expect(html).toContain('<span class="eod-tile-wide">+5.00 (+5.00%)</span><span class="eod-tile-narrow">+5.00%</span>');
    const css = source('src/styles/global.css');
    expect(css).toMatch(/\.eod-tile-header \{\s*container-type: inline-size;/);
    expect(css).toMatch(/\.eod-tile-narrow \{\s*display: none;/);
  });

  it('opens the favorites toolbar on the charts, not over the time frame buttons', () => {
    expect(firstFavoriteToolbarPosition({ left: 1240, top: 110 }, { width: 200 })).toEqual({ x: 950, y: 150 });
    expect(source('src/components/ChartToolDock.tsx').match(/data-tool-dock/g)).toHaveLength(2);
    expect(source('src/components/FavoriteToolsToolbar.tsx')).toContain("document.querySelector('[data-tool-dock]')");
    // A window that is small for a moment does not change the place that was chosen.
    const toolbar = source('src/components/FavoriteToolsToolbar.tsx');
    expect(toolbar.match(/writeStoredPosition\(/g)).toHaveLength(2);
    expect(toolbar).toContain('const place = chosenPlaceRef.current ?? firstFavoriteToolbarPosition(dock, bounds);');
  });

  it('writes the count on the bell no smaller than 11px', () => {
    const badge = source('src/components/NotificationCenterButton.tsx').match(/const badgeStyle[\s\S]*?\n};/)?.[0] ?? '';
    expect(badge).toContain('fontSize: 11,');
  });
});
