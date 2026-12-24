import type { CorporateActionImportRow } from '@/platform';
import type { FetchAttempt } from '../workflow/corporateActionNormalFetchHistory';
import { corporateActionSearchRank, normalizeCorporateActionSearch } from './corporateActionQuickSearch';

export const CLASSIC_ACTION_TYPES = ['SPLIT', 'BONUS', 'DIVIDEND', 'RIGHTS', 'DEMERGER', 'OTHER'] as const;
export const CLASSIC_DEFAULT_SORT = { column: 'date', descending: true } as const;

export type ClassicStatus = 'ready' | 'later' | 'setaside' | 'waiting' | 'review' | 'informational' | 'checking' | 'approved' | 'processed';
export type ClassicStatusFilter = ClassicStatus | 'all' | 'issues';

// Only actionable blocked/pending events are issues. Informational and
// already-processed records remain available through their own filters.
export function isClassicIssue(event: Pick<ClassicActionEvent, 'category'>): boolean {
  return event.category === 'waiting' || event.category === 'review' || event.category === 'checking';
}
export interface ClassicActionRow {
  record: CorporateActionImportRow;
  ready: boolean;
  status: string;
  category: ClassicStatus;
  terms: string;
}
export interface ClassicActionEvent {
  key: number;
  incomplete?: boolean;
  rows: ClassicActionRow[];
  action: string;
  terms: string;
  status: string;
  category: ClassicStatus;
  ready: boolean;
}

export function classicIdentityLabel(row: CorporateActionImportRow): string {
  if (row.symbol && row.verifiedAdjustmentTarget) return `${row.symbol} → ${row.verifiedAdjustmentTarget}`;
  return row.symbol ?? row.isin ?? (row.exchange === 'BSE' && row.bseScripCode
    ? `BSE ${row.bseScripCode} (unmatched)` : 'Unmatched');
}

// Presentation grouping only. Financial authority always remains with the
// parent's existing per-import readiness gate and exact-ID confirmation.
export function groupClassicActionRows(input: readonly ClassicActionRow[]): ClassicActionEvent[] {
  const rows = [...new Map(input.map(row => [row.record.id, row])).values()];
  const possible = new Map<string, ClassicActionRow[]>();
  for (const row of rows) {
    const r = row.record;
    if (!r.symbol || !r.isin || !r.exDate || r.evidenceCount < 1 || r.parseStatus !== 'PARSED'
      || !['SPLIT', 'BONUS'].includes(r.actionType)
      || !/\bBONUS\b/i.test(r.purposeRaw) || !/\b(SPLIT|SUB[ -]?DIVISION)\b/i.test(r.purposeRaw)) continue;
    const key = JSON.stringify([r.exchange, r.symbol, r.isin, r.exDate, r.recordDate, r.source, r.sourceFile, r.purposeRaw]);
    const bucket = possible.get(key);
    if (bucket) bucket.push(row);
    else possible.set(key, [row]);
  }
  const companions = new Map<number, ClassicActionRow[]>();
  for (const group of possible.values()) {
    if (group.length !== 2 || new Set(group.map(row => row.record.actionType)).size !== 2) continue;
    const sorted = [...group].sort((a, b) => a.record.id - b.record.id);
    for (const row of sorted) companions.set(row.record.id, sorted);
  }
  const seen = new Set<number>();
  const rank: Record<ClassicStatus, number> = { review: 0, checking: 1, waiting: 2, later: 0, setaside: 3, informational: 3, approved: 4, processed: 4, ready: 5 };
  return rows.flatMap(row => {
    if (seen.has(row.record.id)) return [];
    const group = companions.get(row.record.id) ?? [row];
    group.forEach(item => seen.add(item.record.id));
    const ready = group.every(item => item.ready && item.category !== 'later');
    const representative = [...group].sort((a, b) => rank[a.category] - rank[b.category])[0];
    const partiallyApproved = group.some(item => item.category === 'approved') && group.some(item => item.category !== 'approved');
    return [{ key: group[0].record.id, rows: group, ready,
      action: group.length === 2 ? 'Split + Bonus' : row.record.actionType.charAt(0) + row.record.actionType.slice(1).toLowerCase(),
      terms: group.map(item => item.terms).join(' / '),
      category: partiallyApproved ? 'review' as const : group.some(item => item.category === 'later') ? 'later' as const : ready ? 'ready' as const : representative.category,
      status: partiallyApproved ? 'Partially approved' : group.some(item => item.category === 'later') ? group.find(item => item.category === 'later')!.status : ready ? 'Ready' : representative.status }];
  });
}

// Group the complete queue first. Filtering can hide a component but cannot
// turn its companion into a standalone approval or add a hidden ID.
export function filterClassicComponents(events: readonly ClassicActionEvent[], visible: ReadonlySet<number>): ClassicActionEvent[] {
  return events.flatMap(event => {
    const rows = event.rows.filter(item => visible.has(item.record.id));
    if (!rows.length) return [];
    if (rows.length === event.rows.length) return [event];
    return [{ ...event, rows, incomplete: true, ready: false, category: 'review' as const, action: rows[0].record.actionType,
      terms: rows[0].terms, status: 'Split/bonus companion hidden. Show all to review both.' }];
  });
}

export function classicTotals(events: readonly ClassicActionEvent[]): string {
  const count = events.reduce((sum,event) => sum + event.rows.length, 0);
  return `${events.length} event${events.length === 1 ? '' : 's'} · ${count} action${count === 1 ? '' : 's'}`;
}

export function classicSelection(all: readonly ClassicActionEvent[], ids: readonly number[], attempt: FetchAttempt | null) {
  const wanted = new Set(ids);
  const selected = all.filter(event => event.rows.some(item => wanted.has(item.record.id)));
  if (!ids.length || wanted.size !== ids.length || classicVisibleReadyIds(selected).length !== ids.length ||
      selected.some(event => !event.ready || event.rows.some(item => !wanted.has(item.record.id)))) return null;
  const events = selected.map(event => {
    const { exchange, exDate } = event.rows[0].record;
    const outside = !attempt ? null : attempt.scope !== 'BOTH' && exchange !== attempt.scope ? true
      : exDate ? exDate < attempt.fromDate || exDate > attempt.toDate : null;
    return { ...event, outside, rows: event.rows.map(item => ({ ...item,
      record: { ...item.record, evidenceSources: [...(item.record.evidenceSources ?? [])] } })) };
  });
  const rows = events.flatMap(event => event.rows.map(item => item.record));
  const dates = rows.flatMap(row => row.exDate ? [row.exDate] : []).sort();
  return { events, attempt, exchanges: [...new Set(rows.map(row => row.exchange))].join(', '),
    types: [...new Set(rows.map(row => row.actionType))].join(', '),
    dates: dates.length ? `${dates[0]} to ${dates.at(-1)}${dates.length < rows.length ? ' + undated' : ''}` : 'Unknown' };
}

export function classicEmptyMessage(input: { hasDatabase: boolean; busy: boolean; validated: boolean;
  attempted: boolean; filtered: boolean; events: readonly ClassicActionEvent[] }): string {
  if (!input.hasDatabase) return 'Open a database to collect and review corporate actions.';
  if (input.busy) return 'Checking corporate actions…';
  if (input.events.length && input.filtered) return 'No matching events. Show all to inspect the loaded queue.';
  if (!input.validated) return input.attempted || input.events.length
    ? 'Pending queue not validated. Choose Load & Validate for all dates and exchanges.'
    : 'No fetch recorded here. Fetch from Officials or Load & Validate saved pending actions.';
  if (!input.events.length) return 'No pending records returned by Load & Validate. Check fetch results or approved history.';
  if (input.events.every(event => event.category === 'later')) return 'All events are deferred. Open Deferred for policy and terms.';
  if (input.events.every(event => event.category === 'processed' || event.category === 'approved'))
    return 'Already processed. Check Details and approved history.';
  if (input.events.every(event => event.category === 'informational')) return 'Informational only. Show all to inspect announcements.';
  return 'No Ready events. Choose an outcome above for details and next steps.';
}

/** The event Details shows: the chosen one, even after it left the shown status, otherwise the first in the list. */
export function classicDetailsEvent(visible: readonly ClassicActionEvent[], events: readonly ClassicActionEvent[],
  chosenKey: number | null, detailsOpen: boolean): ClassicActionEvent | undefined {
  return visible.find(event => event.key === chosenKey)
    ?? (detailsOpen ? events.find(event => event.key === chosenKey) : undefined) ?? visible[0];
}

export function classicVisibleReadyIds(events: readonly ClassicActionEvent[]): number[] {
  return events.filter(event => event.ready).flatMap(event => event.rows.map(row => row.record.id));
}

export function classicVisibleEvents(events: readonly ClassicActionEvent[], status: ClassicStatusFilter,
  sort: { column: 'exchange' | 'symbol' | 'company' | 'action' | 'date' | 'terms' | 'status'; descending: boolean },
  search = '', exchange: 'all' | 'NSE' | 'BSE' = 'all'): ClassicActionEvent[] {
  const value = (event: ClassicActionEvent): string => {
    const r = event.rows[0].record;
    return ({ exchange: r.exchange, symbol: classicIdentityLabel(r), company: r.companyName ?? '', action: event.action,
      date: r.exDate ?? '', terms: event.terms, status: event.status })[sort.column];
  };
  const query = normalizeCorporateActionSearch(search);
  const ranked = events.filter(event => (status === 'issues' ? isClassicIssue(event) : status === 'all' || event.category === status)
    && (exchange === 'all' || event.rows.every(row => row.record.exchange === exchange))).flatMap(event => {
    const ranks = event.rows.map(row => corporateActionSearchRank(row.record, query)).filter(rank => rank != null);
    return ranks.length ? [{ event, rank: Math.min(...ranks) }] : [];
  });
  return ranked.sort((a, b) => a.rank - b.rank ||
    (value(a.event).localeCompare(value(b.event), undefined, { numeric: true }) || a.event.key - b.event.key) * (sort.descending ? -1 : 1))
    .map(item => item.event);
}
