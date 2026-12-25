import type { Watchlist } from '@/platform';

/**
 * Watchlists that come from a source outside the app, such as an exchange.
 *
 * The app keeps the watchlists. A plugin knows the sources: it registers a
 * service here while it runs. So the core names no source, no exchange and no
 * plugin, and works without any of them.
 */

export interface ImportedWatchlistEntry {
  id: number;
  name: string;
  groupName: string;
}

export interface ImportedWatchlistCountedEntry extends ImportedWatchlistEntry {
  importedCount: number;
}

export interface ImportedWatchlistUnresolvedEntry {
  groupName: string;
  symbol?: string;
  isin?: string;
  name?: string;
}

export interface WatchlistImportResult {
  createdWatchlists: ImportedWatchlistCountedEntry[];
  replacedWatchlists: ImportedWatchlistCountedEntry[];
  skippedExistingWatchlists: ImportedWatchlistEntry[];
  removedDuplicateWatchlists: ImportedWatchlistEntry[];
  unresolvedMembers: ImportedWatchlistUnresolvedEntry[];
  /** id to select after import — first created, then first replaced, then first skipped */
  selectWatchlistId: number | null;
}

export interface WatchlistUpdateResult {
  watchlistName: string;
  sourceKey: string | null | undefined;
  added: number;
  removed: number;
  unchanged: number;
  unresolvedCount: number;
}

export interface WatchlistImportService {
  runImport(
    existingWatchlists: Watchlist[],
    sourceId: string,
    groupIds: string[],
    databaseIdentity: string,
  ): Promise<WatchlistImportResult>;
  runUpdate(watchlist: Watchlist, databaseIdentity: string): Promise<WatchlistUpdateResult>;
}

type WatchlistImportServiceLoader = () => Promise<WatchlistImportService>;

let currentLoader: WatchlistImportServiceLoader | null = null;

/** Called by a plugin when it starts. The answer takes the service away again. */
export function registerWatchlistImportService(loader: WatchlistImportServiceLoader): () => void {
  currentLoader = loader;
  return () => {
    // A plugin that stops late must not take away the service of a newer one.
    if (currentLoader === loader) currentLoader = null;
  };
}

/** Loads the service on first use, so that its code is not read when the app starts. */
export async function loadWatchlistImportService(): Promise<WatchlistImportService> {
  if (!currentLoader) {
    throw new Error('The plugin for imported watchlists is not running. Check Settings > Plugins.');
  }
  return currentLoader();
}
