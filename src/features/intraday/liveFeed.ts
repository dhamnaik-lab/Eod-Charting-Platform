// The live feed as the screens word it (scanner roadmap, phase 9).
//
// Record: docs/changes/2026-12-22_IST_SCN_PHASE9_LIVE_TICK_LOG.md.
//
// Pure rules, and the one listener that has charts read again. The backend
// runs the feed and decides everything that is written (`live_feed_*.rs`).
// No market is named.

import { notifyIntradayImported } from '@/features/intraday/intradayImportEvents';
import type {
  DesktopApi,
  LiveFeedState,
  LiveFeedStatus,
  LiveReplaySpeed,
  SaveWaitingTicksResult,
  StartLiveReplayInput,
} from '@/platform';

export const LIVE_REPLAY_SPEEDS: Array<{ value: LiveReplaySpeed; label: string }> = [
  { value: '1x', label: '1×: as it happened' },
  { value: '10x', label: '10× faster' },
  { value: 'full', label: 'Full speed' },
];

/** The exchange name a replay is stored under when the user names no other. */
export const REPLAY_EXCHANGE = 'REPLAY';

const STATE_LABELS: Record<LiveFeedState, string> = {
  connected: 'Connected',
  delayed: 'Delayed',
  stale: 'Stale',
  replaying: 'Replaying',
  stopped: 'Stopped',
};

export function liveFeedStateLabel(state: LiveFeedState): string {
  return STATE_LABELS[state];
}

function count(value: number, one: string, many: string): string {
  return `${value.toLocaleString('en-US')} ${value === 1 ? one : many}`;
}

function lastTickText(timeUs: number): string {
  // The seconds are enough here; the store keeps the microseconds.
  return `${new Date(timeUs / 1000).toISOString().slice(0, 19).replace('T', ' ')} UTC`;
}

/** How a feed stands, as lines for the screen. */
export function liveFeedLines(status: LiveFeedStatus): string[] {
  const lines: string[] = [];
  const more = status.symbolCount - status.symbols.length;
  if (status.feedName !== null) {
    lines.push(
      `${status.feedName}: ${status.symbols.join(', ')}${more > 0 ? ` and ${count(more, 'more symbol', 'more symbols')}` : ''}`,
    );
  }
  if (status.progressTotal > 0) {
    const percent = Math.floor((status.progressDone / status.progressTotal) * 100);
    lines.push(`Sent ${status.progressDone.toLocaleString('en-US')} of ${count(status.progressTotal, 'tick', 'ticks')} (${percent}%).`);
  }
  if (status.lastTradeTimeUs !== null) lines.push(`Last tick: ${lastTickText(status.lastTradeTimeUs)}`);
  const waiting = status.tradesLogged - status.tradesJoined;
  if (status.tradesLogged > 0) {
    lines.push(
      `${count(status.tradesLogged, 'tick', 'ticks')} in the live log, ${status.tradesJoined.toLocaleString('en-US')} of them saved to the day files${waiting > 0 ? ` and ${waiting.toLocaleString('en-US')} waiting` : ''}.`,
    );
    const known = status.tradesJoined - status.tradesStored;
    if (status.tradesJoined > 0) {
      lines.push(
        `${count(status.tradesStored, 'saved tick was', 'saved ticks were')} new; ${known.toLocaleString('en-US')} ${known === 1 ? 'was' : 'were'} stored before.`,
      );
    }
  }
  if (status.tradesRecovered > 0) {
    lines.push(`${count(status.tradesRecovered, 'tick', 'ticks')} from an earlier feed that was cut off ${status.tradesRecovered === 1 ? 'was' : 'were'} saved too.`);
  }
  if (status.tradesLate > 0) lines.push(`${count(status.tradesLate, 'tick', 'ticks')} came late and went to the right place.`);
  if (status.tradesRepeated > 0) lines.push(`${count(status.tradesRepeated, 'tick', 'ticks')} came twice and counted once.`);
  if (status.tradesRefused > 0) {
    lines.push(`${count(status.tradesRefused, 'tick', 'ticks')} could not be stored. ${status.firstRefusal ?? ''}`.trimEnd());
  }
  if (status.gaps > 0) {
    lines.push(
      status.openGaps > 0
        ? 'The connection is lost. Ticks may be missing until it is back.'
        : `The connection was lost ${count(status.gaps, 'time', 'times')}. Ticks may be missing there.`,
    );
  }
  if (status.saveNote !== null) lines.push(status.saveNote);
  if (status.endNote !== null && !status.failed) lines.push(status.endNote);
  return lines;
}

function sizeText(bytes: number): string {
  return bytes < 1_000_000 ? `${Math.max(1, Math.round(bytes / 1_000)).toLocaleString('en-US')} KB` : `${(bytes / 1_000_000).toFixed(1)} MB`;
}

/**
 * What is said when a feed left its log behind, as it does when the app is
 * closed while it runs. The ticks in it can all be saved already.
 */
export function waitingTicksText(logs: number, bytes: number): string {
  const one = logs === 1;
  return `${count(logs, 'live log', 'live logs')} (${sizeText(bytes)}) ${one ? 'waits' : 'wait'}. ${one ? 'It is' : 'They are'} from an earlier feed, and the last ticks may not be saved yet. The next feed saves them too.`;
}

export function savedWaitingTicksLines(result: SaveWaitingTicksResult): string[] {
  const known = result.tradesRead - result.tradesStored;
  const lines = [
    `${count(result.tradesRead, 'waiting tick', 'waiting ticks')} read: ${result.tradesStored.toLocaleString('en-US')} saved, ${known.toLocaleString('en-US')} stored before.`,
  ];
  if (result.damagedLogs > 0) {
    lines.push(
      `${count(result.damagedLogs, 'log is', 'logs are')} damaged. The ticks before the damage are saved, and the file is kept.`,
    );
  }
  return lines;
}

export interface LiveReplayForm {
  exchange: string;
  /** One or more symbols, with commas or spaces between them. */
  symbolsText: string;
  /** `YYYY-MM-DD`, as a date field gives it. */
  day: string;
  speed: LiveReplaySpeed;
  saveAsExchange: string;
}

export type LiveReplayInputResult =
  | { ok: true; input: StartLiveReplayInput }
  | { ok: false; error: string };

/** The request a form stands for. The backend checks the names and the day again. */
export function liveReplayInputFromForm(form: LiveReplayForm): LiveReplayInputResult {
  const symbols = form.symbolsText.split(/[\s,]+/).filter((symbol) => symbol !== '');
  if (form.exchange.trim() === '' || symbols.length === 0) {
    return { ok: false, error: 'Name the exchange and at least one symbol to replay.' };
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(form.day)) {
    return { ok: false, error: 'Pick the day to replay.' };
  }
  if (form.saveAsExchange.trim() === '') {
    return { ok: false, error: `Name the exchange to save the replay under, such as ${REPLAY_EXCHANGE}.` };
  }
  return {
    ok: true,
    input: {
      version: 1,
      exchange: form.exchange.trim(),
      symbols,
      day: form.day.replaceAll('-', ''),
      speed: form.speed,
      saveAsExchange: form.saveAsExchange.trim(),
    },
  };
}

/** `20261001` as a date field takes it, or an empty text. */
export function dayFieldValue(day: string | null): string {
  return day !== null && /^\d{8}$/.test(day) ? `${day.slice(0, 4)}-${day.slice(4, 6)}-${day.slice(6)}` : '';
}

/**
 * Has open charts and the symbol list read again each time a feed saved ticks
 * to the day files, also while the settings window is closed. The charts keep
 * their place (UX-02), unless the feed also saved ticks that an earlier feed
 * left behind: those can belong to any day.
 */
export function reloadChartsWhenLiveTicksAreSaved(api: Pick<DesktopApi, 'onLiveFeedStatus'>): () => void {
  let saves = 0;
  let recovered = 0;
  return api.onLiveFeedStatus((status) => {
    const saved = status.saves > 0 && status.saves !== saves;
    saves = status.saves;
    if (!saved) return;
    const newestTicksOnly = status.tradesRecovered === 0 || status.tradesRecovered === recovered;
    recovered = status.tradesRecovered;
    notifyIntradayImported({ newestTicksOnly });
  });
}
