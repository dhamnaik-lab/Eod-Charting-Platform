/**
 * AUD-E-05: a scan reads bars and writes alert history for one database. If the
 * active database changes while it runs, the scan must stop and its output must
 * be thrown away, otherwise targets from one database mix with bars (and alert
 * history) from another. The guard is a small flag fed by the chart store.
 */
export interface ScanDatabaseStore {
  getState: () => { snapshot?: { activeDatabasePath?: string | null } | null };
  subscribe: (
    listener: (state: { snapshot?: { activeDatabasePath?: string | null } | null }) => void,
  ) => () => void;
}

export interface ScanDatabaseGuard {
  /** True once the active database differs from the one the scan started on. */
  readonly changed: boolean;
  /** Stop listening. Safe to call more than once. */
  dispose: () => void;
}

export function createScanDatabaseGuard(
  scanDatabasePath: string,
  store: ScanDatabaseStore,
): ScanDatabaseGuard {
  let changed = store.getState().snapshot?.activeDatabasePath !== scanDatabasePath;
  let unsubscribe: (() => void) | null = store.subscribe((state) => {
    if (state.snapshot?.activeDatabasePath !== scanDatabasePath) changed = true;
  });
  return {
    get changed() {
      return changed;
    },
    dispose() {
      unsubscribe?.();
      unsubscribe = null;
    },
  };
}
