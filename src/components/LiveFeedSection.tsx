// The live feed in the Live window (scanner roadmap, phase 9; UX-09).
//
// Shows how the feed stands, starts a replay of a stored day, stops it, and
// saves the ticks a feed left in its log when the app was closed. Nothing
// runs until Start replay is pressed. The rules are in
// features/intraday/liveFeed.ts; this file only draws them.

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  buttonsStyle,
  buttonStyle,
  errorStyle,
  fieldStyle,
  gridStyle,
  hintStyle,
  inputStyle,
  rowStyle,
  sectionLabelStyle,
  sectionStyle,
  summaryStyle,
} from '@/components/intradaySectionStyles';
import { notifyIntradayImported } from '@/features/intraday/intradayImportEvents';
import {
  dayFieldValue,
  LIVE_REPLAY_SPEEDS,
  liveFeedLines,
  liveFeedStateLabel,
  liveReplayInputFromForm,
  REPLAY_EXCHANGE,
  savedWaitingTicksLines,
  waitingTicksText,
  type LiveReplayForm,
} from '@/features/intraday/liveFeed';
import type { DesktopApi, LiveFeedOverview, LiveReplaySpeed } from '@/platform';

type LiveFeedApi = Pick<
  DesktopApi,
  | 'getLiveFeed'
  | 'startLiveReplay'
  | 'stopLiveFeed'
  | 'saveWaitingLiveTicks'
  | 'onLiveFeedStatus'
  | 'getIntradayStoredData'
>;

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export interface LiveFeedSectionProps {
  api: LiveFeedApi | null;
  /** The symbol the section opens on: the chart's. */
  initialExchange?: string;
  initialSymbol?: string;
  /** How the feed stands, to show before the first read. Given by tests. */
  initialOverview?: LiveFeedOverview;
}

export function LiveFeedSection({
  api,
  initialExchange = '',
  initialSymbol = '',
  initialOverview,
}: LiveFeedSectionProps) {
  const [overview, setOverview] = useState<LiveFeedOverview | null>(initialOverview ?? null);
  const [form, setForm] = useState<LiveReplayForm>({
    exchange: initialExchange,
    symbolsText: initialSymbol,
    day: '',
    speed: '10x',
    saveAsExchange: REPLAY_EXCHANGE,
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lines, setLines] = useState<string[]>([]);
  const running = overview?.running ?? false;
  const feed = overview?.feed ?? null;

  // Only the answer to the newest question counts, so a feed that ended
  // while an older question was on its way is not shown as running.
  const asked = useRef(0);
  const read = useCallback(async () => {
    if (!api) return;
    asked.current += 1;
    const question = asked.current;
    try {
      const next = await api.getLiveFeed({ version: 1 });
      if (question === asked.current) setOverview(next);
    } catch (reason) {
      if (question === asked.current) setError(messageOf(reason));
    }
  }, [api]);

  useEffect(() => {
    if (!api) return;
    const stopListening = api.onLiveFeedStatus((status) => {
      if (status.state === 'stopped') {
        // The feed has ended: ask once more whether ticks still wait.
        void read();
        return;
      }
      setOverview({ version: 1, running: true, feed: status, waitingLogs: 0, waitingLogBytes: 0 });
    });
    void read();
    return () => {
      asked.current += 1;
      stopListening();
    };
  }, [api, read]);

  // The newest stored day of the chart's symbol is the day to replay first.
  useEffect(() => {
    if (!api || initialExchange === '' || initialSymbol === '') return;
    let active = true;
    api
      .getIntradayStoredData({ version: 1, exchange: initialExchange, symbol: initialSymbol })
      .then((stored) => {
        if (active) setForm((now) => (now.day === '' ? { ...now, day: dayFieldValue(stored.lastTickDay) } : now));
      })
      .catch(() => {
        // The day stays empty, and the user picks one.
      });
    return () => {
      active = false;
    };
  }, [api, initialExchange, initialSymbol]);

  const change = (part: Partial<LiveReplayForm>) => {
    setForm({ ...form, ...part });
    setError(null);
  };

  const run = async (work: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    setLines([]);
    try {
      await work();
    } catch (reason) {
      setError(messageOf(reason));
    } finally {
      setBusy(false);
    }
  };

  const start = () => {
    if (!api) return;
    const request = liveReplayInputFromForm(form);
    if (!request.ok) {
      setError(request.error);
      return;
    }
    void run(async () => {
      await api.startLiveReplay(request.input);
      await read();
    });
  };

  const stop = () => {
    if (api) void run(async () => void (await api.stopLiveFeed({ version: 1 })));
  };

  const saveWaiting = () => {
    if (!api) return;
    void run(async () => {
      const result = await api.saveWaitingLiveTicks({ version: 1 });
      setLines(savedWaitingTicksLines(result));
      if (result.tradesStored > 0) notifyIntradayImported();
      await read();
    });
  };

  const locked = !api || busy || running;

  return (
    <div style={sectionStyle}>
      <div style={sectionLabelStyle}>Live feed: replay a stored day</div>
      <div style={hintStyle}>
        Plays the stored ticks of one day again, as a live feed would send them. The ticks go to a live log first and
        are saved to the day files about once a minute. No broker is connected, and nothing runs until you start it.
      </div>
      <div style={rowStyle}>
        <strong role="status" aria-label="Feed status">{liveFeedStateLabel(feed?.state ?? 'stopped')}</strong>
        <span style={buttonsStyle}>
          <button type="button" style={buttonStyle} disabled={!api || busy || !running} onClick={stop}>
            Stop feed
          </button>
        </span>
      </div>
      {feed ? (
        <div style={summaryStyle}>
          {liveFeedLines(feed).map((line) => <div key={line}>{line}</div>)}
        </div>
      ) : null}
      {feed?.failed && feed.endNote ? <div style={errorStyle} role="alert">{feed.endNote}</div> : null}
      {overview && overview.waitingLogs > 0 ? (
        <div style={summaryStyle}>
          <div>{waitingTicksText(overview.waitingLogs, overview.waitingLogBytes)}</div>
          <span>
            <button type="button" style={buttonStyle} disabled={locked} onClick={saveWaiting}>
              Save waiting ticks
            </button>
          </span>
        </div>
      ) : null}
      <div style={gridStyle}>
        <label style={fieldStyle}>
          <span>Exchange to replay</span>
          <input
            type="text"
            aria-label="Exchange name to replay"
            value={form.exchange}
            disabled={locked}
            onChange={(event) => change({ exchange: event.target.value })}
            style={inputStyle}
          />
        </label>
        <label style={fieldStyle}>
          <span>Symbols, with commas between them</span>
          <input
            type="text"
            aria-label="Symbols to replay"
            value={form.symbolsText}
            disabled={locked}
            onChange={(event) => change({ symbolsText: event.target.value })}
            style={inputStyle}
          />
        </label>
        <label style={fieldStyle}>
          <span>Day (UTC)</span>
          <input
            type="date"
            aria-label="Day to replay"
            value={form.day}
            disabled={locked}
            onChange={(event) => change({ day: event.target.value })}
            style={inputStyle}
          />
        </label>
        <label style={fieldStyle}>
          <span>Speed</span>
          <select
            aria-label="Replay speed"
            value={form.speed}
            disabled={locked}
            onChange={(event) => change({ speed: event.target.value as LiveReplaySpeed })}
            style={inputStyle}
          >
            {LIVE_REPLAY_SPEEDS.map((speed) => (
              <option key={speed.value} value={speed.value}>{speed.label}</option>
            ))}
          </select>
        </label>
        <label style={fieldStyle}>
          <span>Save under the exchange name</span>
          <input
            type="text"
            aria-label="Exchange name to save the replay under"
            value={form.saveAsExchange}
            disabled={locked}
            onChange={(event) => change({ saveAsExchange: event.target.value })}
            style={inputStyle}
          />
        </label>
      </div>
      <div style={rowStyle}>
        <span style={hintStyle}>
          A replay saved under a name of its own is a copy you can compare on a chart, and delete in Intraday
          Settings when you are done.
        </span>
        <button type="button" style={buttonStyle} disabled={locked} onClick={start}>
          Start replay
        </button>
      </div>
      {error ? <div style={errorStyle} role="alert">{error}</div> : null}
      {lines.length > 0 ? (
        <div style={summaryStyle} role="status" aria-live="polite">
          {lines.map((line) => <div key={line}>{line}</div>)}
        </div>
      ) : null}
    </div>
  );
}
