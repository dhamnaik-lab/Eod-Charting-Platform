export interface CorporateActionPendingReviewSessionSnapshot {
  databasePath: string | null;
  generation: number;
  complete: boolean;
}

let cachedCorporateActionPendingReview: CorporateActionPendingReviewSessionSnapshot | null = null;

export function getCachedCorporateActionPendingReview<T extends CorporateActionPendingReviewSessionSnapshot>(
  databasePath: string | null,
): T | null {
  if (!cachedCorporateActionPendingReview) {
    return null;
  }
  if (!cachedCorporateActionPendingReview.complete) {
    return null;
  }
  if (cachedCorporateActionPendingReview.databasePath !== databasePath) {
    return null;
  }
  return cachedCorporateActionPendingReview as T;
}

export function setCachedCorporateActionPendingReview<T extends CorporateActionPendingReviewSessionSnapshot>(
  snapshot: T,
): void {
  if (!snapshot.complete) {
    cachedCorporateActionPendingReview = null;
    return;
  }
  cachedCorporateActionPendingReview = snapshot;
}

/**
 * Clears the cached Pending Review snapshot. With no database path the cache is
 * cleared unconditionally; with a path it is cleared only when the cache belongs
 * to that database (an entry for another database is left untouched).
 */
export function clearCachedCorporateActionPendingReview(databasePath?: string | null): void {
  if (databasePath !== undefined && databasePath !== null) {
    if (!cachedCorporateActionPendingReview || cachedCorporateActionPendingReview.databasePath !== databasePath) {
      return;
    }
  }
  cachedCorporateActionPendingReview = null;
}

/**
 * Retains the cached Pending Review snapshot when it belongs to the active
 * database, and clears it when the active database changed (database switch).
 */
export function retainCachedCorporateActionPendingReviewForDatabase(databasePath: string | null): void {
  if (cachedCorporateActionPendingReview && cachedCorporateActionPendingReview.databasePath === databasePath) {
    return;
  }
  cachedCorporateActionPendingReview = null;
}
