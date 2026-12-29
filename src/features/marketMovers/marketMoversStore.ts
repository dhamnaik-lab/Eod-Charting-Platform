import { create } from 'zustand';
import { getDesktopApi } from '@/platform/desktop';
import type {
  AppSnapshot,
  MarketMoversBasis,
  MarketMoversProgressEvent,
  MarketMoversSummaryResult,
  SymbolExchangeFilter,
} from '@/platform';
import type {
  MarketMoversFilterSettings,
  MarketMoversProgress,
  MarketMoversStatus,
  MarketMoversUniverseScope,
} from './marketMoversTypes';

const SETTINGS_KEY = 'eod-chart.market-movers.settings.v3';
const EXCHANGE_IDENTIFIER_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,31}$/;

const DEFAULT_SETTINGS: MarketMoversFilterSettings = {
  exchange: 'all',
  universeScope: 'all-equity',
  series: null,
  resultCount: 10,
  minPrice: 10,
  maxPrice: null,
  minVolume: 10_000,
  minTurnover: 0,
  hideExtremeMoves: false,
  searchQuery: '',
};

interface StoredPreferences {
  settings: MarketMoversFilterSettings;
  basis: MarketMoversBasis;
}

function sanitizeExchange(raw: unknown): SymbolExchangeFilter {
  if (typeof raw !== 'string') return 'all';
  const trimmed = raw.trim();
  if (!trimmed || trimmed.toLowerCase() === 'all') return 'all';
  if (!EXCHANGE_IDENTIFIER_PATTERN.test(trimmed)) return 'all';
  return trimmed.toUpperCase().replace(/-/g, '_');
}

function sanitizeUniverseScope(raw: unknown): MarketMoversUniverseScope {
  if (raw === 'indices') return 'indices';
  if (typeof raw === 'string' && raw.startsWith('watchlist:') && raw.length > 'watchlist:'.length) {
    return raw as MarketMoversUniverseScope;
  }
  return 'all-equity';
}

function sanitizeBasis(raw: unknown): MarketMoversBasis {
  return raw === 'raw' ? 'raw' : 'adjusted';
}

function sanitizeSeries(raw: unknown): string[] | null {
  if (!Array.isArray(raw)) return null;
  const cleaned = raw
    .filter((item): item is string => typeof item === 'string')
    .map((item) => item.trim().toUpperCase())
    .filter(Boolean);
  return cleaned.length > 0 ? Array.from(new Set(cleaned)) : null;
}

function sanitizeSettings(
  raw: Partial<MarketMoversFilterSettings> | null | undefined,
): MarketMoversFilterSettings {
  const resultCount = raw?.resultCount;
  const maxPrice =
    raw?.maxPrice !== null &&
    raw?.maxPrice !== undefined &&
    Number.isFinite(Number(raw.maxPrice)) &&
    Number(raw.maxPrice) >= 0
      ? Number(raw.maxPrice)
      : null;
  return {
    exchange: sanitizeExchange(raw?.exchange),
    universeScope: sanitizeUniverseScope(raw?.universeScope),
    series: sanitizeSeries(raw?.series),
    resultCount: resultCount === 5 || resultCount === 20 ? resultCount : 10,
    minPrice:
      Number.isFinite(Number(raw?.minPrice)) && Number(raw?.minPrice) >= 0
        ? Number(raw?.minPrice)
        : DEFAULT_SETTINGS.minPrice,
    maxPrice,
    minVolume:
      Number.isFinite(Number(raw?.minVolume)) && Number(raw?.minVolume) >= 0
        ? Math.floor(Number(raw?.minVolume))
        : DEFAULT_SETTINGS.minVolume,
    minTurnover:
      Number.isFinite(Number(raw?.minTurnover)) && Number(raw?.minTurnover) >= 0
        ? Number(raw?.minTurnover)
        : 0,
    hideExtremeMoves: raw?.hideExtremeMoves === true,
    searchQuery: typeof raw?.searchQuery === 'string' ? raw.searchQuery : '',
  };
}

function readStoredPreferences(): StoredPreferences {
  if (typeof window === 'undefined') {
    return { settings: DEFAULT_SETTINGS, basis: 'adjusted' };
  }
  try {
    const raw = window.localStorage.getItem(SETTINGS_KEY);
    if (!raw) return { settings: DEFAULT_SETTINGS, basis: 'adjusted' };
    const parsed = JSON.parse(raw) as Partial<StoredPreferences & MarketMoversFilterSettings>;
    if (parsed && typeof parsed === 'object' && 'settings' in parsed) {
      return {
        settings: sanitizeSettings(parsed.settings),
        basis: sanitizeBasis(parsed.basis),
      };
    }
    return {
      settings: sanitizeSettings(parsed),
      basis: 'adjusted',
    };
  } catch {
    return { settings: DEFAULT_SETTINGS, basis: 'adjusted' };
  }
}

function writeStoredPreferences(settings: MarketMoversFilterSettings, basis: MarketMoversBasis): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(SETTINGS_KEY, JSON.stringify({ settings, basis }));
  } catch {
    // Ignore storage quota or privacy-mode errors.
  }
}

function statusForSummary(summary: MarketMoversSummaryResult): MarketMoversStatus {
  if (
    summary.asOfDate &&
    summary.latestDatabaseDate &&
    summary.asOfDate < summary.latestDatabaseDate
  ) {
    return 'stale';
  }
  return summary.rows.length > 0 ? 'ready' : 'empty';
}

export interface RunMarketMoversScanOptions {
  basis?: MarketMoversBasis;
  forceRefresh?: boolean;
}

interface MarketMoversState {
  settings: MarketMoversFilterSettings;
  basis: MarketMoversBasis;
  rawSummary: MarketMoversSummaryResult | null;
  loadedDatabasePath: string | null;
  status: MarketMoversStatus;
  error: string | null;
  progress: MarketMoversProgress | null;
  databaseRevision: string;
  databaseChangeGeneration: number;
  consumerCount: number;
  initialized: boolean;
  dirty: boolean;
  activeRequestId: number;
  activeBackendRequestId: string | null;
  inFlightBasis: MarketMoversBasis | null;
  inFlightPromise: Promise<MarketMoversSummaryResult | null> | null;

  setSettings: (
    updater:
      | Partial<MarketMoversFilterSettings>
      | ((previous: MarketMoversFilterSettings) => MarketMoversFilterSettings),
  ) => void;
  setBasis: (nextBasis: MarketMoversBasis) => Promise<void>;
  initialize: () => void;
  activateConsumer: () => void;
  deactivateConsumer: () => void;
  syncActiveDatabase: (nextPath: string | null) => void;
  hydrateFromCache: (databasePath: string) => Promise<void>;
  refresh: () => Promise<void>;
  runScan: (options?: RunMarketMoversScanOptions) => Promise<void>;
  cancelScan: () => Promise<void>;
}

let databaseUnlisten: (() => void) | null = null;
let progressUnlisten: (() => void) | null = null;
let nextBackendRequestNumber = 1;

function createBackendRequestId(): string {
  const requestNumber = nextBackendRequestNumber;
  nextBackendRequestNumber += 1;
  return `market-movers-${Date.now()}-${requestNumber}`;
}

const initialPrefs = readStoredPreferences();

export const useMarketMoversStore = create<MarketMoversState>((set, get) => ({
  settings: initialPrefs.settings,
  basis: initialPrefs.basis,
  rawSummary: null,
  loadedDatabasePath: null,
  status: 'idle',
  error: null,
  progress: null,
  databaseRevision: 'unknown',
  databaseChangeGeneration: 0,
  consumerCount: 0,
  initialized: false,
  dirty: false,
  activeRequestId: 0,
  activeBackendRequestId: null,
  inFlightBasis: null,
  inFlightPromise: null,

  setSettings: (updater) => {
    const current = get().settings;
    const next = sanitizeSettings(
      typeof updater === 'function' ? updater(current) : { ...current, ...updater },
    );
    writeStoredPreferences(next, get().basis);
    // Client filters are 100% synchronous in memory: never set dirty and never trigger IPC.
    set({ settings: next });
  },

  setBasis: async (nextBasis) => {
    const normalized = sanitizeBasis(nextBasis);
    const previous = get().basis;
    if (normalized === previous) return;
    writeStoredPreferences(get().settings, normalized);
    set({ basis: normalized });
    const shouldRescan = get().rawSummary !== null || get().status === 'loading';
    if (shouldRescan) {
      await get().runScan({ basis: normalized });
    } else if (get().loadedDatabasePath) {
      await get().hydrateFromCache(get().loadedDatabasePath!);
    }
  },

  initialize: () => {
    if (get().initialized) return;
    set({ initialized: true });
    const api = getDesktopApi();
    if (!api) return;

    if (!databaseUnlisten && typeof api.onDatabaseChanged === 'function') {
      databaseUnlisten = api.onDatabaseChanged((snapshot: AppSnapshot) => {
        const nextPath = snapshot?.activeDatabasePath ?? null;
        const currentLoaded = get().loadedDatabasePath;
        if (nextPath !== currentLoaded) {
          get().syncActiveDatabase(nextPath);
          return;
        }
        // Same database mutated: keep existing results visible and flag dirty.
        const nextGeneration = get().databaseChangeGeneration + 1;
        set({
          databaseChangeGeneration: nextGeneration,
          dirty: true,
        });
        if (get().status === 'loading') {
          void get().cancelScan();
        }
      });
    }

    if (!progressUnlisten && typeof api.onMarketMoversProgress === 'function') {
      progressUnlisten = api.onMarketMoversProgress((event: MarketMoversProgressEvent) => {
        if (event.requestId !== get().activeBackendRequestId) return;
        set({
          progress: {
            scanned: event.processedSymbolCount,
            total: event.targetSymbolCount,
            fetched: event.fetchedSymbolCount,
            failed: event.failedSymbolCount,
            currentSymbol: event.currentSymbol,
          },
        });
      });
    }
  },

  activateConsumer: () => {
    get().initialize();
    set({ consumerCount: get().consumerCount + 1 });
  },

  deactivateConsumer: () => {
    set({ consumerCount: Math.max(0, get().consumerCount - 1) });
  },

  syncActiveDatabase: (nextPath) => {
    get().initialize();
    const currentLoaded = get().loadedDatabasePath;
    if (nextPath === currentLoaded) return;

    const prevBackendId = get().activeBackendRequestId;
    set({
      loadedDatabasePath: nextPath,
      rawSummary: null,
      status: 'idle',
      error: null,
      progress: null,
      dirty: false,
      databaseRevision: 'unknown',
      activeRequestId: get().activeRequestId + 1,
      activeBackendRequestId: null,
      inFlightBasis: null,
      inFlightPromise: null,
    });

    if (prevBackendId) {
      const api = getDesktopApi();
      if (api && typeof api.cancelMarketMoversSummary === 'function') {
        void api.cancelMarketMoversSummary({ requestId: prevBackendId }).catch(() => {});
      }
    }

    if (nextPath) {
      void get().hydrateFromCache(nextPath);
    }
  },

  hydrateFromCache: async (databasePath) => {
    const api = getDesktopApi();
    if (!api || typeof api.getMarketMoversSummary !== 'function') return;
    if (get().status === 'loading') return;

    const requestId = get().activeRequestId + 1;
    const basis = get().basis;
    set({ activeRequestId: requestId });

    try {
      const result = await api.getMarketMoversSummary({
        expectedDatabasePath: databasePath,
        basis,
        cacheOnly: true,
      });
      if (
        get().activeRequestId !== requestId ||
        get().loadedDatabasePath !== databasePath ||
        get().basis !== basis
      ) {
        return;
      }
      if (result.cacheHit) {
        set({
          rawSummary: result,
          databaseRevision: result.databaseRevision,
          status: statusForSummary(result),
          error: null,
          dirty: false,
        });
      }
    } catch {
      // Cache-only hydration is strictly best-effort and never shows an error banner.
    }
  },

  refresh: async () => {
    await get().runScan({ forceRefresh: false });
  },

  runScan: async (options) => {
    get().initialize();
    const api = getDesktopApi();
    if (!api || typeof api.getMarketMoversSummary !== 'function') {
      set({ status: 'error', error: 'Desktop API is unavailable.' });
      return;
    }

    const nextBasis = sanitizeBasis(options?.basis ?? get().basis);
    const forceRefresh = options?.forceRefresh === true;

    if (get().inFlightPromise) {
      if (get().inFlightBasis !== nextBasis || forceRefresh) {
        await get().cancelScan();
      } else {
        await get().inFlightPromise;
        return;
      }
    }

    const requestId = get().activeRequestId + 1;
    const backendRequestId = createBackendRequestId();
    const requestDatabasePath = get().loadedDatabasePath;

    set({
      basis: nextBasis,
      activeRequestId: requestId,
      activeBackendRequestId: backendRequestId,
      inFlightBasis: nextBasis,
      status: 'loading',
      error: null,
      progress: { scanned: 0, total: 0, fetched: 0, failed: 0, currentSymbol: null },
    });

    const promise = (async (): Promise<MarketMoversSummaryResult | null> => {
      const result = await api.getMarketMoversSummary({
        requestId: backendRequestId,
        expectedDatabasePath: requestDatabasePath ?? undefined,
        basis: nextBasis,
        forceRefresh,
        cacheOnly: false,
      });
      if (get().activeRequestId !== requestId) return null;
      return result;
    })();

    set({ inFlightPromise: promise });
    try {
      const summary = await promise;
      if (get().activeRequestId !== requestId || !summary) return;
      if (get().loadedDatabasePath !== requestDatabasePath) return;
      set({
        rawSummary: summary,
        databaseRevision: summary.databaseRevision,
        status: statusForSummary(summary),
        error: null,
        progress: null,
        dirty: false,
        activeBackendRequestId: null,
        inFlightBasis: null,
        inFlightPromise: null,
      });
    } catch (error) {
      if (get().activeRequestId !== requestId) return;
      const previous = get().rawSummary;
      set({
        status: previous ? statusForSummary(previous) : 'error',
        error: error instanceof Error ? error.message : 'Failed to load market movers.',
        progress: null,
        activeBackendRequestId: null,
        inFlightBasis: null,
        inFlightPromise: null,
      });
    }
  },

  cancelScan: async () => {
    const backendRequestId = get().activeBackendRequestId;
    const previous = get().rawSummary;
    set({
      activeRequestId: get().activeRequestId + 1,
      activeBackendRequestId: null,
      inFlightBasis: null,
      inFlightPromise: null,
      progress: null,
      status: previous ? statusForSummary(previous) : 'idle',
      error: null,
    });

    if (!backendRequestId) return;
    const api = getDesktopApi();
    if (!api || typeof api.cancelMarketMoversSummary !== 'function') return;
    try {
      await api.cancelMarketMoversSummary({ requestId: backendRequestId });
    } catch {
      // Local request is already invalidated; backend cancellation is best effort.
    }
  },
}));

export function resetMarketMoversStoreRuntimeForTests(): void {
  databaseUnlisten?.();
  progressUnlisten?.();
  databaseUnlisten = null;
  progressUnlisten = null;
  nextBackendRequestNumber = 1;
}
