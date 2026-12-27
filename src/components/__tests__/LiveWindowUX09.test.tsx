import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { LiveWindowActions } from '@/components/LiveWindow';
import { instrumentKeyOf, openInstrumentInNewTab } from '@/features/charts/openInNewTab';
import type { RunningFeed } from '@/features/intraday/liveFeedStore';
import { EMPTY_INTRADAY_SCAN, type IntradayScanStore } from '@/features/scanner/intradayScanStore';

const nothing = () => undefined;
const feed: RunningFeed = {
  state: 'replaying', name: 'Replay', symbols: ['REPLAY:AAA', 'REPLAY:BBB'], symbolCount: 5, databasePath: 'C:/data',
};

const draw = (runningFeed: RunningFeed | null, live: Partial<IntradayScanStore['live']> = {}) =>
  renderToStaticMarkup(
    <LiveWindowActions
      feed={runningFeed}
      scan={{ ...EMPTY_INTRADAY_SCAN, live: { ...EMPTY_INTRADAY_SCAN.live, ...live } }}
      message={null}
      onOpenChart={nothing}
      onStartScan={nothing}
      onStopScan={nothing}
      onOpenScanner={nothing}
      onOpenDatabaseSettings={nothing}
      onOpenIntradaySettings={nothing}
    />,
  );

const button = (html: string, label: string) =>
  html.match(/<button[^>]*>[^<]*<\/button>/g)?.find((item) => item.includes(`>${label}<`)) ?? '';

describe('UX-09: the Live window', () => {
  it('offers a chart for each symbol of the feed, and the live scan', () => {
    const html = draw(feed);
    expect(button(html, 'Open AAA')).toContain('Open REPLAY:AAA in a new chart tab');
    expect(button(html, 'Open BBB')).not.toBe('');
    expect(html).toContain('3 more in the Symbols list.');
    expect(button(html, 'Start live scan')).not.toContain('disabled');
    expect(button(html, 'Stop live scan')).toContain('disabled');
  });

  it('starts no scan without a feed, or while one runs', () => {
    const none = draw(null);
    expect(button(none, 'Start live scan')).toContain('disabled');
    expect(none).toContain('The symbols of a running feed are listed here');
    const running = draw(feed, { status: 'running' });
    expect(button(running, 'Start live scan')).toContain('disabled');
    expect(button(running, 'Stop live scan')).not.toContain('disabled');
  });

  it('says why a live scan was refused', () => {
    expect(draw(feed, { status: 'idle', error: 'The feed has no symbols.' })).toContain('The feed has no symbols.');
  });

  it('is opened from the Chart menu, the search, the status bar, the Scanner and Intraday Settings', () => {
    const source = (path: string) => readFileSync(resolve(process.cwd(), path), 'utf8');
    expect(source('src/features/app/menuCommandRouter.ts')).toContain("command === 'menu:openLiveWindow') ui.openLiveWindow();");
    expect(source('src/features/app/appMenuModel.ts')).toContain("command: 'menu:openLiveWindow'");
    for (const path of ['CommandPalette', 'ChartDataStatusTag', 'ScannerIntradaySection', 'IntradaySettingsDialog']) {
      expect(source(`src/components/${path}.tsx`)).toContain('openLiveWindow');
    }
  });
});

describe('UX-09: a symbol in a tab of its own', () => {
  it('reads the name that a feed gives a symbol', () => {
    expect(instrumentKeyOf('REPLAY:AAA')).toEqual({ exchange: 'REPLAY', symbol: 'AAA' });
    expect(instrumentKeyOf('X:A:B')).toEqual({ exchange: 'X', symbol: 'A:B' });
    for (const text of ['', 'AAA', ':AAA', 'X:']) expect(instrumentKeyOf(text)).toBeNull();
  });

  it('opens the tab first, then sets its time frame, then loads the symbol', async () => {
    const calls: string[] = [];
    const store = {
      createChartTab: vi.fn(() => { calls.push('tab'); }),
      setTimeframe: vi.fn((timeframe: string) => { calls.push(timeframe); }),
      loadInstrument: vi.fn(async (item: { symbol: string }) => { calls.push(item.symbol); }),
    };
    await openInstrumentInNewTab(store, { exchange: 'X', symbol: 'AAA' }, '5m');
    await openInstrumentInNewTab(store, { exchange: 'X', symbol: 'BBB' });
    expect(calls).toEqual(['tab', '5m', 'AAA', 'tab', 'BBB']);
  });
});
