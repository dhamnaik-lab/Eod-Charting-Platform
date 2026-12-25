// The results of the intraday scan and of the live scan (scanner roadmap,
// part 7b).
//
// They are held here and not in the Scanner window: the window is taken away
// when it is closed, a live scan goes on, and its matches are told only once,
// as events. Nothing is stored on disk.

import { create } from 'zustand';
import { intradayMatchKey } from '@/features/scanner/intradayScan';
import type {
  DesktopApi,
  IntradayScanExchange,
  IntradayScanInput,
  IntradayScanMatch,
  IntradayScanNote,
  IntradayScanProgress,
  IntradayScanReport,
  IntradayScanSkip,
  IntradayScanTimeFrame,
  LiveFeedState,
  LiveFeedStatus,
  LiveScanEnd,
  LiveScanUpdate,
} from '@/platform';

export interface StoredScanState {
  running: boolean;
  stopping: boolean;
  progress: IntradayScanProgress | null;
  report: IntradayScanReport | null;
  /** The database the report was made from. */
  databasePath: string | null;
  error: string | null;
}

/** `start`: found by the first pass, so the day already held it. `new`: found by a later pass. */
export type LiveRowState = 'start' | 'new' | 'withdrawn';

export interface LiveScanRow {
  match: IntradayScanMatch;
  state: LiveRowState;
  /** The pass that gave the row its state. */
  pass: number;
}

export type LiveScanStatus = 'idle' | 'starting' | 'running' | 'stopping' | 'ended';

/** What the newest pass said about the feed's symbols. */
export interface LiveScanPass {
  pass: number;
  last: boolean;
  timeFrame: IntradayScanTimeFrame;
  exchanges: IntradayScanExchange[];
  targets: number;
  scanned: number;
  skipped: IntradayScanSkip[];
  notEvaluated: IntradayScanNote[];
  failed: IntradayScanNote[];
}

export interface LiveScanState {
  status: LiveScanStatus;
  /** By exchange, symbol, rule and bar. */
  rows: ReadonlyMap<string, LiveScanRow>;
  latest: LiveScanPass | null;
  /** The matches here are not the ones the backend counts: a pass was not heard. */
  incomplete: boolean;
  /** The database the feed saves into. Null when the scan was not started from this window. */
  databasePath: string | null;
  /** The rules the scan judges. Null when the scan was not started from this window. */
  rules: readonly string[] | null;
  error: string | null;
}

/** The running feed, as far as the Scanner needs it. */
export interface LiveFeedGlance {
  running: boolean;
  state: LiveFeedState;
  name: string | null;
  symbolCount: number;
}

export interface IntradayScanStore {
  stored: StoredScanState;
  live: LiveScanState;
  feed: LiveFeedGlance | null;
}

export const EMPTY_INTRADAY_SCAN: IntradayScanStore = {
  stored: { running: false, stopping: false, progress: null, report: null, databasePath: null, error: null },
  live: { status: 'idle', rows: new Map(), latest: null, incomplete: false, databasePath: null, rules: null, error: null },
  feed: null,
};

export const useIntradayScanStore = create<IntradayScanStore>(() => EMPTY_INTRADAY_SCAN);

type ScanApi = Pick<
  DesktopApi,
  | 'runIntradayScan'
  | 'cancelIntradayScan'
  | 'startLiveScan'
  | 'stopLiveScan'
  | 'getLiveFeed'
  | 'onIntradayScanProgress'
  | 'onLiveScanUpdate'
  | 'onLiveScanEnd'
  | 'onLiveFeedStatus'
>;

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function setStored(part: Partial<StoredScanState>): void {
  useIntradayScanStore.setState(({ stored }) => ({ stored: { ...stored, ...part } }));
}

function setLive(part: Partial<LiveScanState>): void {
  useIntradayScanStore.setState(({ live }) => ({ live: { ...live, ...part } }));
}

/**
 * The rows after one more pass, by the rules of `LiveScanMemory` in
 * `live_scan.rs`: a new trading day of an exchange starts empty, and a match
 * that was withdrawn can come back. Withdrawn rows stay until that day.
 */
export function applyLiveScanUpdate(live: LiveScanState, update: LiveScanUpdate): LiveScanState {
  // The first pass begins a new scan. What an earlier scan found goes.
  const rows = new Map(update.first ? [] : live.rows);
  const known = update.first ? [] : live.latest?.exchanges ?? [];
  for (const { exchange, tradingDay } of update.exchanges) {
    const day = known.find((item) => item.exchange === exchange)?.tradingDay;
    if (day === undefined || day === tradingDay) continue;
    for (const [key, row] of rows) if (row.match.exchange === exchange) rows.delete(key);
  }
  for (const match of update.withdrawn) {
    rows.set(intradayMatchKey(match), { match, state: 'withdrawn', pass: update.pass });
  }
  for (const match of update.added) {
    rows.set(intradayMatchKey(match), { match, state: update.first ? 'start' : 'new', pass: update.pass });
  }
  let standing = 0;
  for (const row of rows.values()) if (row.state !== 'withdrawn') standing += 1;
  // An exchange this pass did not judge keeps the day it had.
  const heard = new Set(update.exchanges.map((item) => item.exchange));
  const kept = known.filter((item) => !heard.has(item.exchange));
  const { pass, last, timeFrame, targets, scanned, skipped, notEvaluated, failed } = update;
  return {
    ...live,
    // A scan that is being stopped can still tell one pass.
    status: live.status === 'stopping' ? 'stopping' : 'running',
    rows,
    latest: { pass, last, timeFrame, exchanges: [...update.exchanges, ...kept], targets, scanned, skipped, notEvaluated, failed },
    incomplete: standing !== update.standing,
    error: null,
  };
}

/** The database and the rules of the live scan that is being started. They count from its first pass. */
let started: Pick<LiveScanState, 'databasePath' | 'rules'> = { databasePath: null, rules: null };

function hearLiveScanUpdate(update: LiveScanUpdate): void {
  useIntradayScanStore.setState(({ live }) => {
    const next = applyLiveScanUpdate(live, update);
    return { live: update.first ? { ...next, ...started } : next };
  });
}

function hearLiveScanEnd(end: LiveScanEnd): void {
  setLive({ status: 'ended', error: end.error });
}

function hearFeed(running: boolean, status: LiveFeedStatus | null): void {
  const { feed } = useIntradayScanStore.getState();
  if (!status) {
    if (feed) useIntradayScanStore.setState({ feed: null });
    return;
  }
  const next: LiveFeedGlance = { running, state: status.state, name: status.feedName, symbolCount: status.symbolCount };
  // The feed tells its state four times a second. Only a change is passed on.
  if (feed && feed.running === next.running && feed.state === next.state
    && feed.name === next.name && feed.symbolCount === next.symbolCount) return;
  useIntradayScanStore.setState({ feed: next });
}

let connectedApi: ScanApi | null = null;
let feedQuestion = 0;

/**
 * Listens to the scans and the feed from the start of the app, and does not
 * stop: a live scan goes on when the Scanner is closed.
 */
export function listenToIntradayScans(api: ScanApi): void {
  if (connectedApi === api) return;
  connectedApi = api;
  api.onIntradayScanProgress((progress) => {
    if (useIntradayScanStore.getState().stored.running) setStored({ progress });
  });
  api.onLiveScanUpdate(hearLiveScanUpdate);
  api.onLiveScanEnd(hearLiveScanEnd);
  api.onLiveFeedStatus((status) => {
    // News is newer than the answer to a question that is still on its way.
    feedQuestion += 1;
    hearFeed(status.state !== 'stopped', status);
  });
}

/** Listens, and asks how the feed stands now. Called when the Intraday section is shown. */
export function connectIntradayScans(api: ScanApi): void {
  listenToIntradayScans(api);
  feedQuestion += 1;
  const question = feedQuestion;
  api.getLiveFeed({ version: 1 }).then(
    (overview) => {
      if (question === feedQuestion) hearFeed(overview.running, overview.feed);
    },
    () => {
      // The section then says that no feed runs. Starting a live scan tells the reason.
    },
  );
}

/** Scans the stored bars. The report before stays until the new one is there. */
export async function runStoredScan(api: ScanApi, input: IntradayScanInput, databasePath: string | null): Promise<void> {
  if (useIntradayScanStore.getState().stored.running) return;
  setStored({ running: true, stopping: false, progress: null, error: null });
  try {
    const report = await api.runIntradayScan(input);
    setStored({ report, databasePath });
  } catch (error) {
    setStored({ error: messageOf(error) });
  } finally {
    setStored({ running: false, stopping: false, progress: null });
  }
}

export async function cancelStoredScan(api: ScanApi): Promise<void> {
  setStored({ stopping: true });
  try {
    await api.cancelIntradayScan();
  } catch (error) {
    setStored({ stopping: false, error: messageOf(error) });
  }
}

/** Starts a live scan. What the last one found stays until the first pass, and when the start is refused. */
export async function startLiveScan(api: ScanApi, input: IntradayScanInput, databasePath: string | null): Promise<void> {
  const before = useIntradayScanStore.getState().live.status;
  if (before !== 'idle' && before !== 'ended') return;
  started = { databasePath, rules: input.rules };
  setLive({ status: 'starting', error: null });
  try {
    await api.startLiveScan(input);
    // The first pass, or the end of a short feed, can be told before this answer.
    if (useIntradayScanStore.getState().live.status === 'starting') setLive({ status: 'running' });
  } catch (error) {
    setLive({ status: before, error: messageOf(error) });
  }
}

/** Asks the live scan to stop. Its end is told as an event. */
export async function stopLiveScan(api: ScanApi): Promise<void> {
  const before = useIntradayScanStore.getState().live.status;
  setLive({ status: 'stopping', error: null });
  try {
    const { stopped } = await api.stopLiveScan();
    if (!stopped && useIntradayScanStore.getState().live.status === 'stopping') setLive({ status: 'ended' });
  } catch (error) {
    setLive({ status: before, error: messageOf(error) });
  }
}

/** How the live scan stands, in words. */
export function liveStatusText({ live }: Pick<IntradayScanStore, 'live'>): string {
  switch (live.status) {
    case 'idle':
      return 'No live scan is running.';
    case 'starting':
      return 'Starting...';
    case 'running':
      return live.latest ? `Running. Pass ${live.latest.pass}.` : 'Running. The first pass comes in a moment.';
    case 'stopping':
      return 'Stopping...';
    case 'ended':
      if (live.error) return 'No live scan is running.';
      return live.latest?.last ? 'The feed has ended, and the last pass is done.' : 'The live scan was stopped. The feed goes on.';
  }
}
