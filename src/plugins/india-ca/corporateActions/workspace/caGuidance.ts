import type { CorporateActionOfficialFetchResult } from '@/types/desktop';
import { groupClassicActionRows, type ClassicActionRow } from './corporateActionClassicModel';

type FetchCounts = Pick<CorporateActionOfficialFetchResult,
  'requestedDays' | 'cachedDays' | 'fetchedDays' | 'rowsError' | 'rowsUnresolved' | 'errors'>;

export function describeCollection(result: FetchCounts): string {
  const { requestedDays, cachedDays, fetchedDays, rowsError, rowsUnresolved, errors } = result;
  const incomplete = rowsError > 0 || cachedDays + fetchedDays < requestedDays;
  const outcome = incomplete ? 'Incomplete — retry this range' : errors.length ? 'Check warnings' : 'Collected';
  return `${outcome} · ${cachedDays} cached + ${fetchedDays} fetched / ${requestedDays} days · ${rowsUnresolved} unresolved · ${rowsError} row errors${errors.length ? ` · ${errors[0]}` : ''}`;
}

export function queueHint(hasDatabase: boolean, validated: boolean, loaded: number, deferred: number) {
  if (!hasDatabase) return 'Open a database first, then return to Actions.';
  if (!validated) return 'Fetch Data for the chosen dates, then Load & Validate all outstanding dates across exchanges.';
  if (!loaded) return 'No pending records loaded. Check source coverage and History & Reports.';
  if (deferred) return 'Check Deferred types separately from Issues. Pending dividends are deferred, not verified by this run.';
  return 'Inspect Details for evidence. For missing prices, load the required EOD history and validate again.';
}

// Snapshot only the reviewed components; presentation grouping never expands the write scope.
export function reviewedEvents(rows: readonly ClassicActionRow[], ids: readonly number[]) {
  const selected = new Set(ids);
  return groupClassicActionRows(rows.filter(row => selected.has(row.record.id)));
}
