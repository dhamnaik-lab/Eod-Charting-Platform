import type { CorporateActionImportRow } from '@/platform';

export const APPROVAL_HISTORY_PAGE_SIZE = 200;
export const approvalStates = ['Confirmed','Approved in history','Failed','Not attempted','Unknown','Pending in history'] as const;
export type ApprovalState = typeof approvalStates[number];
export type RecordOutcome = (ids: number[], state: ApprovalState) => void;
export interface ApprovalReport {
  databasePath: string;
  at: string;
  outcomes: Record<number, ApprovalState>;
  message: string;
}

export function approvedInHistory(row: CorporateActionImportRow) {
  return row.reviewStatus === 'APPROVED' && Number.isSafeInteger(row.approvedCorporateActionId) &&
    (row.approvedCorporateActionId ?? 0) > 0;
}

export function beginApprovalReport(databasePath: string, ids: number[], previous: ApprovalReport | null): ApprovalReport {
  const outcomes: ApprovalReport['outcomes'] = {};
  if (previous?.databasePath === databasePath) {
    for (const id of outcomeIds(previous,'Unknown')) outcomes[id] = 'Unknown';
  }
  for (const id of ids) {
    if (outcomes[id]) throw new Error('Duplicate or unresolved approval ID. Check history first.');
    outcomes[id] = 'Not attempted';
  }
  return {databasePath,at:new Date().toISOString(),outcomes,
    message:'Approval in progress or interrupted. Check history before retrying.'};
}

export function outcomeIds(report: ApprovalReport, state: ApprovalState): number[] {
  return Object.entries(report.outcomes).filter(([,value]) => value === state).map(([id]) => Number(id));
}

// One diagnostic snapshot per database. Never retain consent, drafts or grants.
const reportKey = (path: string) => 'eod-chart.ca.last-approval.v1:' + path;
export function saveApprovalReport(report: ApprovalReport, storage?: Pick<Storage,'setItem'>) {
  try {
    (storage ?? window.localStorage).setItem(reportKey(report.databasePath),JSON.stringify(report));
    return true;
  } catch { return false; }
}

export function readApprovalReport(path: string | null, storage?: Pick<Storage,'getItem'>): ApprovalReport | null {
  if (!path) return null;
  try {
    const report: ApprovalReport = JSON.parse((storage ?? window.localStorage).getItem(reportKey(path)) ?? 'null');
    if (!report || report.databasePath !== path || typeof report.message !== 'string' ||
        typeof report.at !== 'string' || !Number.isFinite(Date.parse(report.at)) ||
        !report.outcomes || typeof report.outcomes !== 'object' || Array.isArray(report.outcomes) ||
        Object.entries(report.outcomes).some(([key,state]) => !/^[1-9]\d*$/.test(key) ||
          !Number.isSafeInteger(Number(key)) || !approvalStates.includes(state))) return null;
    return report;
  } catch { return null; }
}

export function reconcileUnknown(report: ApprovalReport, rows: CorporateActionImportRow[]): ApprovalReport {
  const outcomes = {...report.outcomes};
  for (const row of rows) {
    if (outcomes[row.id] !== 'Unknown') continue;
    if (approvedInHistory(row)) outcomes[row.id] = 'Approved in history';
    else if (row.reviewStatus === 'PENDING' && row.approvedCorporateActionId == null) outcomes[row.id] = 'Pending in history';
  }
  return {...report,outcomes};
}

export async function refreshDividendCharts(rows: CorporateActionImportRow[], current: () => boolean,
  refresh: () => Promise<void>, reload: (symbol:string,exchange:string) => Promise<void>) {
  if (!rows.length || !current()) return;
  const failures: string[] = [];
  try { await refresh(); } catch { failures.push('snapshot'); }
  const seen = new Set<string>();
  for (const row of rows) {
    const symbol = row.verifiedAdjustmentTarget || row.symbol;
    if (!current()) return;
    if (!symbol || !row.exchange) { failures.push('missing instrument'); continue; }
    const key = JSON.stringify([row.exchange,symbol]);
    if (seen.has(key)) continue;
    seen.add(key);
    try { await reload(symbol,row.exchange); } catch { failures.push(row.exchange + ':' + symbol); }
  }
  if (failures.length) throw new Error('Dividend refresh failed (' + failures.join(', ') +
    '). Check history and reopen the chart. Do not repeat approval to refresh.');
}

/** Offset advances by fetched rows, not deduplicated display rows. No write authority. */
export function appendApprovalHistoryPage<T extends {id: number}>(
  previous: {rows: T[]; offset: number} | null, page: readonly T[],
): {rows: T[]; offset: number; hasMore: boolean} {
  const rows = [...(previous?.rows ?? [])];
  const seen = new Set(rows.map(row => row.id));
  for (const row of page) {
    if (!seen.has(row.id)) { rows.push(row); seen.add(row.id); }
  }
  return {rows, offset:(previous?.offset ?? 0)+page.length, hasMore:page.length===APPROVAL_HISTORY_PAGE_SIZE};
}

/** Only the backend transaction owner may issue this after SQLite ROLLBACK succeeds. */
export function describeDividendDispatchFailure(error: string): string {
  const marker = 'CA_DIVIDEND_ROLLBACK_CONFIRMED: ';
  if (error.startsWith(marker)) {
    return `Dividend batch rollback confirmed. No approvals from this batch were saved. ${error.slice(marker.length)} Earlier batches may have committed; check Recent approved actions. Load & Validate before another approval.`;
  }
  return `Dividend approval result uncertain after dispatch: ${error}. Do not retry; check Approved and reload.`;
}

export function formatApprovalTime(value: string | null | undefined): string {
  if (!value) return 'Not recorded';
  // Legacy SQLite timestamps without a zone are UTC, not local time.
  const iso = value.replace(' ', 'T');
  const normalized = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(iso) ? iso : `${iso}Z`;
  const date = new Date(normalized);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' }) + ' IST';
}
