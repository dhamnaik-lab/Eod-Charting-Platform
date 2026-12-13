import type { CorporateActionOfficialFetchResult } from '@/platform';

export type CorporateActionNormalFetchExchangeSelection = 'BOTH' | 'NSE' | 'BSE';
type Venue = 'NSE' | 'BSE';
const states = ['Not attempted', 'Fetching', 'Complete', 'Partial', 'Failed', 'Interrupted', 'Warning'] as const;
type Outcome = { state: typeof states[number]; detail: string };
export interface FetchAttempt {
  scope: CorporateActionNormalFetchExchangeSelection;
  fromDate: string;
  toDate: string;
  forceRefresh: boolean;
  startedAt: string;
  results: (Outcome & { exchange: Venue })[];
}

export function beginFetch(scope: FetchAttempt['scope'], fromDate: string, toDate: string, forceRefresh: boolean): FetchAttempt {
  const venues: Venue[] = scope === 'BOTH' ? ['NSE', 'BSE'] : [scope];
  return { scope, fromDate, toDate, forceRefresh, startedAt: new Date().toISOString(),
    results: venues.map(exchange => ({ exchange, state: 'Not attempted', detail: '' })) };
}

export function updateFetch(attempt: FetchAttempt, exchange: Venue, outcome: Outcome): FetchAttempt {
  return { ...attempt, results: attempt.results.map(item => item.exchange === exchange ? { exchange, ...outcome } : item) };
}

type Receipt = Pick<CorporateActionOfficialFetchResult, 'exchange' | 'fromDate' | 'toDate' | 'requestedDays'
  | 'cachedDays' | 'fetchedDays' | 'rowsError' | 'errors' | 'rowsUnresolved'>;

export function fetchOutcome(attempt: FetchAttempt, exchange: Venue, result: Receipt): Outcome {
  const days = (Date.parse(attempt.toDate) - Date.parse(attempt.fromDate)) / 86400000 + 1;
  const { requestedDays, cachedDays, fetchedDays, rowsError, errors, rowsUnresolved } = result;
  if (exchange !== result.exchange || attempt.fromDate !== result.fromDate || attempt.toDate !== result.toDate ||
      requestedDays !== days || ![cachedDays, fetchedDays].every(n => Number.isInteger(n) && n >= 0)) {
    return { state: 'Partial', detail: 'Request and receipt differ. Coverage unknown.' };
  }
  // NSE reports planned days even when a row error prevents recording coverage.
  const partial = rowsError !== 0 || cachedDays + fetchedDays !== days;
  return {
    state: partial ? 'Partial' : errors.length ? 'Warning' : 'Complete',
    detail: `${cachedDays} cached · ${fetchedDays} ${partial ? 'reported fetch days' : 'fetched'} of ${days} days · ${rowsUnresolved} unresolved` +
      (partial ? ` · ${rowsError} row errors. Saved coverage uncertain.` : '') +
      (errors.length ? ` · ${errors.length} warnings. ${errors[0]}` : ''),
  };
}

// Last request only, per database. This is UI history, never a coverage ledger or approval input.
const attemptKey = (path: string) => 'eod-chart.ca.fetch-attempt.v1:' + path;

export function writeFetchAttempt(path: string, attempt: FetchAttempt, storage?: CorporateActionNormalFetchHistoryStorage) {
  try {
    (storage ?? window.localStorage).setItem(attemptKey(path), JSON.stringify(attempt));
  } catch { /* The current window still shows the in-memory attempt. */ }
}

export function readFetchAttempt(path: string | null, storage?: CorporateActionNormalFetchHistoryStorage): FetchAttempt | null {
  if (!path) return null;
  try {
    const saved: FetchAttempt = JSON.parse((storage ?? window.localStorage).getItem(attemptKey(path)) ?? 'null');
    const validDate = (date: string) => /^\d{4}-\d{2}-\d{2}$/.test(date) && new Date(date).toISOString().startsWith(date);
    if (!saved || !isCorporateActionNormalFetchScope(saved.scope) || typeof saved.forceRefresh !== 'boolean' ||
        !validDate(saved.fromDate) || !validDate(saved.toDate) || saved.fromDate > saved.toDate ||
        typeof saved.startedAt !== 'string' || !Number.isFinite(Date.parse(saved.startedAt))) return null;
    const expected = beginFetch(saved.scope, saved.fromDate, saved.toDate, saved.forceRefresh);
    if (!Array.isArray(saved.results) || saved.results.length !== expected.results.length ||
        saved.results.some((item,i) => item.exchange !== expected.results[i].exchange ||
          !states.includes(item.state) || typeof item.detail !== 'string')) return null;
    return { ...expected, startedAt: saved.startedAt, results: saved.results.map(item => item.state === 'Fetching'
      ? { exchange: item.exchange, state: 'Interrupted', detail: 'Completion unknown. Check saved results before retrying.' }
      : item) };
  } catch { return null; }
}

const NORMAL_FETCH_HISTORY_KEY = 'eod-chart.corporate-action.normal-last-fetch.v1';
const IST_OFFSET_MINUTES = 330;

export interface CorporateActionNormalLastFetchRecord {
  scope: CorporateActionNormalFetchExchangeSelection;
  completedAtIso: string;
}

export interface CorporateActionNormalFetchHistoryStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

type CorporateActionNormalFetchHistoryMap = Record<
  string,
  CorporateActionNormalLastFetchRecord
>;

function resolveCorporateActionNormalFetchHistoryStorage(
  storage?: CorporateActionNormalFetchHistoryStorage,
): CorporateActionNormalFetchHistoryStorage | null {
  if (storage) {
    return storage;
  }

  if (typeof window === 'undefined') {
    return null;
  }

  return window.localStorage;
}

function isCorporateActionNormalFetchScope(
  value: unknown,
): value is CorporateActionNormalFetchExchangeSelection {
  return value === 'BOTH' || value === 'NSE' || value === 'BSE';
}

function isCorporateActionNormalLastFetchRecord(
  value: unknown,
): value is CorporateActionNormalLastFetchRecord {
  if (!value || typeof value !== 'object') {
    return false;
  }

  const candidate = value as Partial<CorporateActionNormalLastFetchRecord>;
  if (!isCorporateActionNormalFetchScope(candidate.scope)) {
    return false;
  }
  if (typeof candidate.completedAtIso !== 'string' || !candidate.completedAtIso.trim()) {
    return false;
  }

  return Number.isFinite(new Date(candidate.completedAtIso).getTime());
}

function readCorporateActionNormalFetchHistoryMap(
  storage: CorporateActionNormalFetchHistoryStorage,
): CorporateActionNormalFetchHistoryMap {
  try {
    const raw = storage.getItem(NORMAL_FETCH_HISTORY_KEY);
    if (!raw) {
      return {};
    }

    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return {};
    }

    const next: CorporateActionNormalFetchHistoryMap = {};
    for (const [databasePath, value] of Object.entries(parsed)) {
      if (isCorporateActionNormalLastFetchRecord(value)) {
        next[databasePath] = value;
      }
    }
    return next;
  } catch {
    return {};
  }
}

export function readCorporateActionNormalLastFetch(
  databasePath: string | null,
  storage?: CorporateActionNormalFetchHistoryStorage,
): CorporateActionNormalLastFetchRecord | null {
  if (!databasePath) {
    return null;
  }

  const targetStorage = resolveCorporateActionNormalFetchHistoryStorage(storage);
  if (!targetStorage) {
    return null;
  }

  const record = readCorporateActionNormalFetchHistoryMap(targetStorage)[databasePath];
  return isCorporateActionNormalLastFetchRecord(record) ? record : null;
}

export function writeCorporateActionNormalLastFetch(
  databasePath: string,
  record: CorporateActionNormalLastFetchRecord,
  storage?: CorporateActionNormalFetchHistoryStorage,
): void {
  if (!databasePath || !isCorporateActionNormalLastFetchRecord(record)) {
    return;
  }

  const targetStorage = resolveCorporateActionNormalFetchHistoryStorage(storage);
  if (!targetStorage) {
    return;
  }

  try {
    const history = readCorporateActionNormalFetchHistoryMap(targetStorage);
    targetStorage.setItem(
      NORMAL_FETCH_HISTORY_KEY,
      JSON.stringify({
        ...history,
        [databasePath]: record,
      }),
    );
  } catch {
    return;
  }
}

export function formatCorporateActionNormalFetchScope(
  scope: CorporateActionNormalFetchExchangeSelection,
): string {
  if (scope === 'NSE') {
    return 'NSE';
  }
  if (scope === 'BSE') {
    return 'BSE';
  }
  return 'NSE + BSE';
}

function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

export function formatCorporateActionNormalLastFetch(
  record: CorporateActionNormalLastFetchRecord | null,
): string {
  if (!record) {
    return 'Never for this database.';
  }

  const sourceDate = new Date(record.completedAtIso);
  if (!Number.isFinite(sourceDate.getTime())) {
    return 'Never for this database.';
  }

  const istDate = new Date(sourceDate.getTime() + IST_OFFSET_MINUTES * 60 * 1000);
  const dateText =
    pad2(istDate.getUTCDate()) + '-' +
    pad2(istDate.getUTCMonth() + 1) + '-' +
    istDate.getUTCFullYear();
  const timeText = pad2(istDate.getUTCHours()) + ':' + pad2(istDate.getUTCMinutes());

  return formatCorporateActionNormalFetchScope(record.scope) +
    ' \u00b7 ' + dateText + ' ' + timeText + ' IST';
}
