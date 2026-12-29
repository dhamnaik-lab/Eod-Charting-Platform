// The Intraday settings the charts go by (IEOD-01, phase I6).
//
// The settings belong to the open database, and an exchange name can carry
// its own copy (design section 5.1). The backend stores them and uses them
// when it builds bars. The charts need the same settings to write a bar's
// time, find where a day or a session begins and group daily bars into weeks,
// so they are held here once per open database and read without waiting.
//
// The chart clock (design D2) is a view setting of this app, not of a
// database. It is kept in the app's own storage. It is for local databases:
// the charts of a database with a broker show the time zone of that database.

import type { DesktopApi, IntradaySettingsResult } from '@/platform';
import {
  isValidMarketUtcOffset,
  isValidPcUtcOffset,
  neutralIntradaySettings,
  type ChartClock,
  type IntradaySettings,
  type Weekday,
} from '@/features/intraday/intradaySettings';
import { intradaySettingsFromValues } from '@/features/intraday/intradaySettingsValues';

export const INTRADAY_CHART_CLOCK_KEY = 'eod-chart.intraday-chart-clock.v1';

export const DEFAULT_CHART_CLOCK: ChartClock = { kind: 'pcLocal' };

interface ViewSettingsState {
  database: IntradaySettings;
  exchanges: Map<string, IntradaySettings>;
  /** The PC's offset the backend uses for "local time", or null before the first answer. */
  pcUtcOffsetMinutes: number | null;
}

type Listener = () => void;

function emptyState(): ViewSettingsState {
  return { database: neutralIntradaySettings(0), exchanges: new Map(), pcUtcOffsetMinutes: null };
}

let state: ViewSettingsState = emptyState();
/** Counts loads, so that an answer for a database that was closed meanwhile is dropped. */
let loadGeneration = 0;
let pendingLoad: Promise<void> | null = null;
const listeners = new Set<Listener>();

function notify(): void {
  for (const listener of [...listeners]) {
    try {
      listener();
    } catch {
      // One listener failing does not keep the others from hearing it.
    }
  }
}

function exchangeKey(exchange: string | null | undefined): string {
  return typeof exchange === 'string' ? exchange.trim().toUpperCase() : '';
}

function fingerprint(value: ViewSettingsState): string {
  return JSON.stringify([
    value.database,
    [...value.exchanges.entries()].sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0)),
    value.pcUtcOffsetMinutes,
  ]);
}

/** Registers a listener for a change of the settings or of the chart clock. The returned function removes it. */
export function onIntradayViewSettingsChanged(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

const builtDailyFilesListeners = new Set<Listener>();

/** Registers a listener for "daily files built from intraday data changed". The returned function removes it. */
export function onBuiltDailyFilesChanged(listener: Listener): () => void {
  builtDailyFilesListeners.add(listener);
  return () => {
    builtDailyFilesListeners.delete(listener);
  };
}

/** Called when daily files were built or removed, or when a setting chooses other daily bars, so open daily charts read again. */
export function notifyBuiltDailyFilesChanged(): void {
  for (const listener of [...builtDailyFilesListeners]) {
    try {
      listener();
    } catch {
      // One listener failing does not keep the others from hearing it.
    }
  }
}

/** The Intraday settings in force for a symbol of this exchange name. */
export function intradaySettingsForExchange(exchange: string | null | undefined): IntradaySettings {
  return state.exchanges.get(exchangeKey(exchange)) ?? state.database;
}

/** "First day of week" for a symbol of this exchange name. Monday unless the settings say otherwise. */
export function weekStartsOnForExchange(exchange: string | null | undefined): Weekday {
  return intradaySettingsForExchange(exchange).firstDayOfWeek;
}

/** The PC's offset from UTC in minutes: what the backend reported, or this PC's offset now. */
export function pcUtcOffsetMinutesNow(): number {
  if (state.pcUtcOffsetMinutes !== null) return state.pcUtcOffsetMinutes;
  const minutes = -new Date().getTimezoneOffset();
  return isValidPcUtcOffset(minutes) ? minutes : 0;
}

/** Back to the neutral settings, for a database that was closed. Listeners are told only when something changed. */
export function resetIntradayViewSettings(): void {
  loadGeneration += 1;
  const before = fingerprint(state);
  state = emptyState();
  if (fingerprint(state) !== before) notify();
}

function settingsOf(result: IntradaySettingsResult): IntradaySettings {
  return intradaySettingsFromValues(result.settings);
}

/**
 * Reads the database's settings and each exchange name's own copy. Listeners
 * are told only when what was read differs from what was held. A failed read
 * keeps what was held: the charts then go on with the settings they had.
 */
export function loadIntradayViewSettings(
  api: Pick<DesktopApi, 'getIntradaySettings'> | null,
): Promise<void> {
  if (!api) return Promise.resolve();
  const load = readIntradayViewSettings(api);
  pendingLoad = load;
  return load.finally(() => {
    if (pendingLoad === load) pendingLoad = null;
  });
}

/**
 * After the settings were saved: the charts go by them at once. Daily charts always read
 * again, also when no daily file was built. "Daily charts read" builds nothing: it only
 * chooses between a symbol's own daily bars and the built ones, and the chart would keep
 * the bars it held until the app was started again.
 */
export async function applySavedIntradaySettings(
  api: Pick<DesktopApi, 'getIntradaySettings'>,
): Promise<void> {
  await loadIntradayViewSettings(api);
  notifyBuiltDailyFilesChanged();
}

/** Resolves when the read that is under way has ended; at once when none is. Never rejects. */
export function whenIntradayViewSettingsRead(): Promise<void> {
  return pendingLoad ?? Promise.resolve();
}

/** "First day of week" of the database and of every exchange name with its own settings, as one text. */
export function weekStartsFingerprint(): string {
  return JSON.stringify([
    state.database.firstDayOfWeek,
    [...state.exchanges.entries()]
      .map(([name, settings]) => [name, settings.firstDayOfWeek])
      .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0)),
  ]);
}

async function readIntradayViewSettings(api: Pick<DesktopApi, 'getIntradaySettings'>): Promise<void> {
  loadGeneration += 1;
  const generation = loadGeneration;
  try {
    const database = await api.getIntradaySettings({ version: 1, exchange: null });
    const exchanges = new Map<string, IntradaySettings>();
    for (const name of database.exchangesWithOwnSettings ?? []) {
      const own = await api.getIntradaySettings({ version: 1, exchange: name });
      if (own.source === 'exchange') exchanges.set(exchangeKey(name), settingsOf(own));
    }
    if (generation !== loadGeneration) return;
    const pc = database.pcUtcOffsetMinutes;
    const next: ViewSettingsState = {
      database: settingsOf(database),
      exchanges,
      pcUtcOffsetMinutes: typeof pc === 'number' && isValidPcUtcOffset(pc) ? pc : null,
    };
    const changed = fingerprint(next) !== fingerprint(state);
    state = next;
    if (changed) notify();
  } catch {
    // Kept as it was.
  }
}

interface ClockStorage {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
}

let showDatabaseZone = false;

/** Whether the charts show the time zone of the open database: with a broker, once a zone was chosen. */
export function setChartsShowDatabaseZone(value: boolean): void {
  if (value === showDatabaseZone) return;
  showDatabaseZone = value;
  notify();
}

/** The clock that the charts of the open database show. */
export function chartClockInUse(storage?: ClockStorage | null): ChartClock {
  return showDatabaseZone
    ? { kind: 'offset', minutes: state.database.marketUtcOffsetMinutes }
    : readChartClock(storage);
}

function browserStorage(): ClockStorage | null {
  try {
    return typeof window !== 'undefined' && window.localStorage ? window.localStorage : null;
  } catch {
    return null;
  }
}

/** A stored chart clock made safe: anything that is not one of the four choices is the PC's local time. */
export function normalizeChartClock(value: unknown): ChartClock {
  if (typeof value !== 'object' || value === null) return DEFAULT_CHART_CLOCK;
  const record = value as { kind?: unknown; minutes?: unknown };
  switch (record.kind) {
    case 'market':
      return { kind: 'market' };
    case 'utc':
      return { kind: 'utc' };
    case 'offset':
      return typeof record.minutes === 'number' && isValidMarketUtcOffset(record.minutes)
        ? { kind: 'offset', minutes: record.minutes }
        : DEFAULT_CHART_CLOCK;
    default:
      return DEFAULT_CHART_CLOCK;
  }
}

export function readChartClock(storage?: ClockStorage | null): ChartClock {
  const store = storage === undefined ? browserStorage() : storage;
  if (!store) return DEFAULT_CHART_CLOCK;
  try {
    const raw = store.getItem(INTRADAY_CHART_CLOCK_KEY);
    return raw === null ? DEFAULT_CHART_CLOCK : normalizeChartClock(JSON.parse(raw));
  } catch {
    return DEFAULT_CHART_CLOCK;
  }
}

/** Stores the chart clock and tells the listeners when it changed. */
export function writeChartClock(clock: ChartClock, storage?: ClockStorage | null): ChartClock {
  const store = storage === undefined ? browserStorage() : storage;
  const next = normalizeChartClock(clock);
  const changed = JSON.stringify(readChartClock(store)) !== JSON.stringify(next);
  try {
    store?.setItem(INTRADAY_CHART_CLOCK_KEY, JSON.stringify(next));
  } catch {
    // Nothing was stored, so the clock stays as it was.
    return readChartClock(store);
  }
  if (store && changed) notify();
  return next;
}
