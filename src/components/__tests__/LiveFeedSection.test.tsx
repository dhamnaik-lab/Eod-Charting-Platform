import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { LiveFeedSection } from '@/components/LiveFeedSection';
import type { LiveFeedOverview, LiveFeedStatus } from '@/platform';

// Scanner roadmap, phase 9: the live feed section as it is first drawn.
// Clicks are not driven here; the rules behind them are in liveFeed.test.ts.

const FEED: LiveFeedStatus = {
  version: 1, state: 'replaying', feedName: 'Replay of 20261001', symbolCount: 1, symbols: ['REPLAY:ABC'],
  lastTradeTimeUs: null, tradesReceived: 5, tradesLogged: 5, tradesJoined: 0, tradesStored: 0, tradesRecovered: 0,
  tradesRepeated: 0, tradesLate: 0, tradesRefused: 0, firstRefusal: null, gaps: 0, openGaps: 0, progressDone: 5,
  progressTotal: 10, saves: 0, saveNote: null, endNote: null, failed: false,
};

const draw = (overview?: LiveFeedOverview) =>
  renderToStaticMarkup(<LiveFeedSection api={{} as never} initialExchange="NSE" initialSymbol="ABC" initialOverview={overview} />);

const button = (markup: string, label: string) =>
  new RegExp(`<button[^>]*>${label}</button>`).exec(markup)?.[0] ?? '';

describe('the live feed section', () => {
  it('is stopped until the user starts a replay', () => {
    const markup = draw();
    expect(markup).toContain('aria-label="Feed status">Stopped</strong>');
    expect(markup).toContain('It runs only when you start it.');
    expect(markup).toMatch(/aria-label="Exchange name to replay"[^>]*value="NSE"/);
    expect(markup).toMatch(/aria-label="Symbols to replay"[^>]*value="ABC"/);
    expect(markup).toMatch(/aria-label="Exchange name to save the replay under"[^>]*value="REPLAY"/);
    expect(button(markup, 'Start replay')).not.toContain('disabled');
    expect(button(markup, 'Stop feed')).toContain('disabled');
    expect(markup).not.toContain('Save waiting ticks');
  });

  it('shows how a running feed stands, and only lets it be stopped', () => {
    const markup = draw({ version: 1, running: true, feed: FEED, waitingLogs: 0, waitingLogBytes: 0 });
    expect(markup).toContain('>Replaying</strong>');
    expect(markup).toContain('Sent 5 of 10 ticks (50%).');
    // The feed can be a broker's.
    expect(markup).not.toContain('No broker is connected');
    expect(button(markup, 'Start replay')).toContain('disabled');
    expect(button(markup, 'Stop feed')).not.toContain('disabled');
  });

  it('says why a feed failed, and offers the ticks that wait', () => {
    const markup = draw({
      version: 1, running: false, feed: { ...FEED, state: 'stopped', failed: true, endNote: 'The feed stopped. No connection.' },
      waitingLogs: 1, waitingLogBytes: 5_000,
    });
    expect(markup).toContain('role="alert">The feed stopped. No connection.</div>');
    expect(markup).toContain('1 live log (5 KB) waits.');
    expect(button(markup, 'Save waiting ticks')).not.toContain('disabled');
  });
});
