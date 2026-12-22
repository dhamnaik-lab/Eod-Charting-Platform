// CA-03C: plain-language wording for adjusted-store coverage. Pure functions,
// so the same sentences are used wherever coverage is disclosed.
import type {
  AdjustedEodCoverage,
  AdjustedEodRefreshReport,
  AdjustedEodStatus,
  AdjustedEodSyncReport,
} from '../types/desktop';

export function formatAdjustedSyncSummary(report: AdjustedEodSyncReport, rebuild: boolean): string {
  const parts = [
    `${report.symbolsInspected} total`,
    `${report.symbolsUpToDate} fresh`,
    `${report.symbolsWritten} newly written`,
    `${report.symbolsSkippedEmpty} skipped empty`,
    `${report.symbolsBlocked ?? 0} blocked`,
    `${report.symbolsStale ?? 0} stale`,
    `${report.symbolsMissing ?? 0} missing`,
    `${report.symbolsFailed ?? 0} failed`,
  ];
  let text = `${rebuild ? 'Rebuild' : 'Sync'} finished in ${report.durationMs}ms: ${parts.join(', ')}.`;
  if (report.stoppedEarly) {
    text += ` Stopped early with ${report.symbolsNotProcessed ?? 0} not processed: ${report.stopReason ?? 'shared storage problem'}.`;
  }
  text += report.orphanRemovalSuppressed
    ? ' Leftover files were kept because the run was incomplete.'
    : ` ${report.orphansRemoved} orphans removed.`;
  return text;
}

export function formatAdjustedRefreshSummary(report: AdjustedEodRefreshReport): string {
  let text =
    `Refresh retried for ${report.requested}: ${report.written} written, ${report.fresh} already fresh, ` +
    `${report.skippedEmpty} empty, ${report.blocked} blocked, ${report.failed} failed.`;
  if (report.stoppedEarly) {
    text += ` Stopped early: ${report.stopReason ?? 'shared storage problem'}.`;
  }
  if (report.pendingRefresh.length > 0) {
    text += ` ${report.pendingRefresh.length} still waiting for a retry.`;
  }
  return text;
}

/** One sentence when the adjusted store is incomplete, or null when it is complete. */
export function describeIncompleteAdjustedStore(status: AdjustedEodStatus): string | null {
  const issues = status.lastSyncIssues;
  const pending = status.pendingRefresh?.length ?? 0;
  const parts: string[] = [];
  if (status.staleCount > 0) parts.push(`${status.staleCount} stale`);
  if (status.missingCount > 0) parts.push(`${status.missingCount} missing`);
  if (issues && issues.blockedCount > 0) parts.push(`${issues.blockedCount} blocked at the last sync`);
  if (issues && issues.failedCount > 0) parts.push(`${issues.failedCount} failed at the last sync`);
  if (issues?.stoppedEarly) parts.push(`last sync stopped early (${issues.stopReason ?? 'shared storage problem'})`);
  if (pending > 0) parts.push(`${pending} waiting for a refresh retry`);
  if (parts.length === 0) return null;
  return `Adjusted coverage is incomplete: ${parts.join(', ')}. Charts and scans do not use an out-of-date adjusted file.`;
}

/** Disclosure for one instrument, or null when its adjusted file is fresh. */
export function describeAdjustedCoverage(coverage: AdjustedEodCoverage): string | null {
  const name = `${coverage.exchange}:${coverage.symbol}`;
  const basis = `${coverage.basisLabel}${coverage.includesDividends ? '' : ', dividends not included'}`;
  const because = coverage.reason ? ` Reason: ${coverage.reason}` : '';
  switch (coverage.state) {
    case 'FRESH':
      return null;
    case 'STALE':
      return `The stored adjusted file for ${name} is out of date and is not used (${basis}).`;
    case 'MISSING':
      return `No stored adjusted file exists for ${name} (${basis}).`;
    case 'BLOCKED':
      return `Adjusted prices for ${name} are blocked until the instrument is reviewed (${basis}).${because}`;
    case 'FAILED':
      return `The last adjusted synchronization failed for ${name} (${basis}).${because}`;
    case 'PENDING_REFRESH':
      return `An adjusted refresh for ${name} failed and waits for a retry (${basis}).${because}`;
    case 'NOT_INITIALIZED':
      return 'The adjusted store has not been created for this database.';
    case 'UNKNOWN_INSTRUMENT':
      return `${name} is not a known instrument in this database.`;
    default:
      return `Adjusted coverage for ${name} is ${coverage.state} (${basis}).${because}`;
  }
}
