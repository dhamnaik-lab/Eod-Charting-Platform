import { useEffect } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { useChartStore } from '@/store/chartStore';
import { useMarketMoversStore } from './marketMoversStore';

/**
 * Subscribes to Market Movers state WITHOUT `progress`, preventing high-frequency
 * backend progress events from re-rendering the entire panel or table.
 */
export function useDailyMarketMovers() {
  const activeDatabasePath = useChartStore(
    (state) => state.snapshot?.activeDatabasePath ?? null,
  );
  const state = useMarketMoversStore(
    useShallow((store) => ({
      settings: store.settings,
      basis: store.basis,
      rawSummary: store.rawSummary,
      loadedDatabasePath: store.loadedDatabasePath,
      status: store.status,
      error: store.error,
      dirty: store.dirty,
      setSettings: store.setSettings,
      setBasis: store.setBasis,
      activateConsumer: store.activateConsumer,
      deactivateConsumer: store.deactivateConsumer,
      syncActiveDatabase: store.syncActiveDatabase,
      runScan: store.runScan,
      cancelScan: store.cancelScan,
    })),
  );

  useEffect(() => {
    state.activateConsumer();
    return () => state.deactivateConsumer();
  }, [state.activateConsumer, state.deactivateConsumer]);

  useEffect(() => {
    state.syncActiveDatabase(activeDatabasePath);
  }, [activeDatabasePath, state.syncActiveDatabase]);

  return state;
}

export function useMarketMoversProgress() {
  return useMarketMoversStore((store) => store.progress);
}
