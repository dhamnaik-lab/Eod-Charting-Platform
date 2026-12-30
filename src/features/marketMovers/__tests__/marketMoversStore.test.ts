import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as desktop from '@/platform/desktop';
import type {
  AppSnapshot,
  DesktopApi,
  MarketMoversBasis,
  MarketMoversProgressEvent,
  MarketMoversSummaryResult,
} from '@/platform';
import {
  resetMarketMoversStoreRuntimeForTests,
  useMarketMoversStore,
} from '../marketMoversStore';

function summaryResult(
  overrides: Partial<MarketMoversSummaryResult> = {},
): MarketMoversSummaryResult {
  return {
    requestId: 'request-1',
    cacheHit: false,
    durationMs: 18,
    databaseIdentity: 'db-a',
    databaseRevision: 'rev-1',
    basis: 'adjusted',
    asOfDate: '2026-08-03',
    latestDatabaseDate: '2026-08-03',
    commonDateSymbolCount: 1,
    commonDateCoveragePercent: 100,
    coverageWarning: null,
    incompleteUniverseWarning: null,
    targetSymbolCount: 1,
    fetchedSymbolCount: 1,
    failedSymbolCount: 0,
    insufficientHistoryCount: 0,
    staleSymbolCount: 0,
    invalidMetricsCount: 0,
    breadth: { advances: 1, declines: 0, unchanged: 0 },
    rows: [
      {
        symbol: 'ABC',
        exchange: 'NASDAQ',
        name: 'ABC Corp',
        series: 'COMMON',
        isIndex: false,
        tradingDate: '2026-08-03',
        close: 105,
        previousClose: 100,
        absoluteChange: 5,
        changePercent: 5,
        volume: 2_000,
        turnover: 210_000,
        averageVolume20: 1_000,
        volumeRatio20: 2.0,
        change5dPercent: 3,
        change20dPercent: 8,
        high52w: null,
        low52w: null,
        is52wHigh: false,
        is52wLow: false,
        isBuiltDaily: false,
      },
    ],
    fetchFailureMessages: [],
    ...overrides,
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((nextResolve) => {
    resolve = nextResolve;
  });
  return { promise, resolve };
}

function resetStore(): void {
  useMarketMoversStore.setState({
    settings: {
      exchange: 'all',
      universeScope: 'all-equity',
      series: null,
      resultCount: 10,
      minPrice: 10,
      maxPrice: null,
      minVolume: 100,
      minTurnover: 0,
      hideExtremeMoves: false,
      searchQuery: '',
    },
    basis: 'adjusted',
    rawSummary: null,
    loadedDatabasePath: 'E:/db-a',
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
  });
}

describe('marketMoversStore', () => {
  beforeEach(() => {
    resetMarketMoversStoreRuntimeForTests();
    resetStore();
    vi.restoreAllMocks();
  });

  it('does not scan automatically when consumer opens Market Movers', () => {
    const getMarketMoversSummary = vi.fn();
    vi.spyOn(desktop, 'getDesktopApi').mockReturnValue({
      getMarketMoversSummary,
      onDatabaseChanged: vi.fn().mockReturnValue(() => {}),
      onMarketMoversProgress: vi.fn().mockReturnValue(() => {}),
    } as unknown as DesktopApi);

    useMarketMoversStore.getState().activateConsumer();

    expect(getMarketMoversSummary).not.toHaveBeenCalled();
    expect(useMarketMoversStore.getState().status).toBe('idle');
    expect(useMarketMoversStore.getState().dirty).toBe(false);
  });

  it('shares one backend request across concurrent scans with the same basis', async () => {
    const getMarketMoversSummary = vi
      .fn()
      .mockImplementation(async (input: { requestId?: string; basis: MarketMoversBasis }) =>
        summaryResult({ requestId: input.requestId ?? 'req', basis: input.basis }),
      );
    vi.spyOn(desktop, 'getDesktopApi').mockReturnValue({
      getMarketMoversSummary,
      onDatabaseChanged: vi.fn().mockReturnValue(() => {}),
      onMarketMoversProgress: vi.fn().mockReturnValue(() => {}),
    } as unknown as DesktopApi);

    await Promise.all([
      useMarketMoversStore.getState().runScan(),
      useMarketMoversStore.getState().runScan(),
    ]);

    expect(getMarketMoversSummary).toHaveBeenCalledTimes(1);
    expect(useMarketMoversStore.getState().status).toBe('ready');
    expect(useMarketMoversStore.getState().rawSummary?.rows).toHaveLength(1);
  });

  it('never marks dirty or triggers IPC when client filter settings change', () => {
    const getMarketMoversSummary = vi.fn();
    vi.spyOn(desktop, 'getDesktopApi').mockReturnValue({
      getMarketMoversSummary,
      onDatabaseChanged: vi.fn().mockReturnValue(() => {}),
      onMarketMoversProgress: vi.fn().mockReturnValue(() => {}),
    } as unknown as DesktopApi);

    useMarketMoversStore.setState({ dirty: false, rawSummary: summaryResult(), status: 'ready' });
    useMarketMoversStore.getState().setSettings({
      exchange: 'NASDAQ',
      minPrice: 50,
      minVolume: 50_000,
      minTurnover: 1_000_000,
      hideExtremeMoves: true,
      searchQuery: 'AB',
    });

    expect(getMarketMoversSummary).not.toHaveBeenCalled();
    expect(useMarketMoversStore.getState().dirty).toBe(false);
    expect(useMarketMoversStore.getState().settings.hideExtremeMoves).toBe(true);
    expect(useMarketMoversStore.getState().settings.exchange).toBe('NASDAQ');
  });

  it('sanitizes exchange identifiers cleanly', () => {
    useMarketMoversStore.getState().setSettings({ exchange: 'nyse-arca' });
    expect(useMarketMoversStore.getState().settings.exchange).toBe('NYSE_ARCA');
    useMarketMoversStore.getState().setSettings({ exchange: '   ' });
    expect(useMarketMoversStore.getState().settings.exchange).toBe('all');
    useMarketMoversStore.getState().setSettings({ exchange: 'bad exchange!' });
    expect(useMarketMoversStore.getState().settings.exchange).toBe('all');
  });

  it('resets state and runs cacheOnly hydration on database switch, and marks dirty on same-DB mutation', async () => {
    const databaseChangedCallbacks: Array<(snapshot: AppSnapshot) => void> = [];
    const getMarketMoversSummary = vi.fn().mockResolvedValue(
      summaryResult({ cacheHit: true, databaseIdentity: 'db-b' }),
    );
    const cancelMarketMoversSummary = vi.fn().mockResolvedValue({ cancelled: true });

    vi.spyOn(desktop, 'getDesktopApi').mockReturnValue({
      getMarketMoversSummary,
      cancelMarketMoversSummary,
      onDatabaseChanged: vi.fn((callback: (snapshot: AppSnapshot) => void) => {
        databaseChangedCallbacks.push(callback);
        return () => {};
      }),
      onMarketMoversProgress: vi.fn().mockReturnValue(() => {}),
    } as unknown as DesktopApi);

    useMarketMoversStore.getState().initialize();
    useMarketMoversStore.setState({
      loadedDatabasePath: 'E:/db-a',
      rawSummary: summaryResult({ databaseIdentity: 'db-a' }),
      status: 'ready',
      dirty: false,
    });

    // Same DB mutation keeps rawSummary visible and marks dirty.
    databaseChangedCallbacks[0]!({ activeDatabasePath: 'E:/db-a' } as AppSnapshot);
    expect(useMarketMoversStore.getState().rawSummary).not.toBeNull();
    expect(useMarketMoversStore.getState().dirty).toBe(true);
    expect(useMarketMoversStore.getState().databaseChangeGeneration).toBe(1);
    expect(getMarketMoversSummary).not.toHaveBeenCalled();

    // Switching to another DB clears rawSummary immediately and fires cacheOnly lookup.
    databaseChangedCallbacks[0]!({ activeDatabasePath: 'E:/db-b' } as AppSnapshot);
    expect(useMarketMoversStore.getState().loadedDatabasePath).toBe('E:/db-b');
    expect(getMarketMoversSummary).toHaveBeenCalledWith({
      expectedDatabasePath: 'E:/db-b',
      basis: 'adjusted',
      cacheOnly: true,
    });

    await Promise.resolve();
    await Promise.resolve();
    expect(useMarketMoversStore.getState().rawSummary?.databaseIdentity).toBe('db-b');
    expect(useMarketMoversStore.getState().status).toBe('ready');
    expect(useMarketMoversStore.getState().dirty).toBe(false);
  });

  it('cancels previous scan when basis changes during an active scan', async () => {
    const first = deferred<MarketMoversSummaryResult>();
    const second = deferred<MarketMoversSummaryResult>();
    let callCount = 0;
    const getMarketMoversSummary = vi.fn(() => {
      callCount += 1;
      return callCount === 1 ? first.promise : second.promise;
    });
    const cancelMarketMoversSummary = vi.fn().mockResolvedValue({ cancelled: true });

    vi.spyOn(desktop, 'getDesktopApi').mockReturnValue({
      getMarketMoversSummary,
      cancelMarketMoversSummary,
      onDatabaseChanged: vi.fn().mockReturnValue(() => {}),
      onMarketMoversProgress: vi.fn().mockReturnValue(() => {}),
    } as unknown as DesktopApi);

    const p1 = useMarketMoversStore.getState().runScan({ basis: 'adjusted' });
    const firstId = useMarketMoversStore.getState().activeBackendRequestId!;
    const p2 = useMarketMoversStore.getState().setBasis('raw');

    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    expect(cancelMarketMoversSummary).toHaveBeenCalledWith({ requestId: firstId });
    expect(getMarketMoversSummary).toHaveBeenCalledTimes(2);
    expect(getMarketMoversSummary).toHaveBeenLastCalledWith(
      expect.objectContaining({ basis: 'raw', cacheOnly: false }),
    );

    second.resolve(summaryResult({ basis: 'raw' }));
    first.resolve(summaryResult({ basis: 'adjusted' }));
    await Promise.all([p1, p2]);

    expect(useMarketMoversStore.getState().basis).toBe('raw');
    expect(useMarketMoversStore.getState().rawSummary?.basis).toBe('raw');
  });

  it('accepts progress events only for the active requestId', async () => {
    const pending = deferred<MarketMoversSummaryResult>();
    const progressCallbacks: Array<(event: MarketMoversProgressEvent) => void> = [];
    vi.spyOn(desktop, 'getDesktopApi').mockReturnValue({
      getMarketMoversSummary: vi.fn(() => pending.promise),
      onDatabaseChanged: vi.fn().mockReturnValue(() => {}),
      onMarketMoversProgress: vi.fn((cb: (event: MarketMoversProgressEvent) => void) => {
        progressCallbacks.push(cb);
        return () => {};
      }),
    } as unknown as DesktopApi);

    useMarketMoversStore.getState().initialize();
    const scanPromise = useMarketMoversStore.getState().runScan();
    const activeId = useMarketMoversStore.getState().activeBackendRequestId!;

    progressCallbacks[0]!({
      requestId: 'stale-id',
      processedSymbolCount: 99,
      targetSymbolCount: 100,
      fetchedSymbolCount: 99,
      failedSymbolCount: 0,
      currentSymbol: 'OLD',
      currentExchange: 'NASDAQ',
      cancelled: false,
    });
    expect(useMarketMoversStore.getState().progress?.scanned).toBe(0);

    progressCallbacks[0]!({
      requestId: activeId,
      processedSymbolCount: 50,
      targetSymbolCount: 100,
      fetchedSymbolCount: 48,
      failedSymbolCount: 2,
      currentSymbol: 'AAPL',
      currentExchange: 'NASDAQ',
      cancelled: false,
    });
    expect(useMarketMoversStore.getState().progress).toMatchObject({
      scanned: 50,
      total: 100,
      fetched: 48,
      failed: 2,
      currentSymbol: 'AAPL',
    });

    pending.resolve(summaryResult({ requestId: activeId }));
    await scanPromise;
    expect(useMarketMoversStore.getState().progress).toBeNull();
  });
});
