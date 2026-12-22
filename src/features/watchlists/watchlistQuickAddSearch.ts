import type { InstrumentSummary } from '@/platform';

export const WATCHLIST_QUICK_ADD_LIMIT = 6;
export const WATCHLIST_QUICK_ADD_DELAY_MS = 150;

/**
 * Debounced symbol lookup for the watchlist "Add symbol" box. It searches the database itself, so it does not
 * depend on the Symbols panel having been opened, or on that panel's search text and exchange filter.
 * Returns a cancel function; a cancelled lookup never reports, so a slow answer cannot replace a newer one.
 */
export function startWatchlistQuickAddSearch(
  query: string,
  search: (query: string) => Promise<InstrumentSummary[]>,
  onMatches: (matches: InstrumentSummary[]) => void,
): () => void {
  const term = query.trim();
  if (!term) {
    onMatches([]);
    return () => undefined;
  }
  let cancelled = false;
  const timer = setTimeout(() => {
    search(term).then(
      (matches) => {
        if (!cancelled) onMatches(matches.slice(0, WATCHLIST_QUICK_ADD_LIMIT));
      },
      () => {
        if (!cancelled) onMatches([]);
      },
    );
  }, WATCHLIST_QUICK_ADD_DELAY_MS);
  return () => {
    cancelled = true;
    clearTimeout(timer);
  };
}
