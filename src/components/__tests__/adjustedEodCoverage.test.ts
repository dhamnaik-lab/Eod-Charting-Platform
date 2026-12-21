import { describe, expect, it } from 'vitest';
import {
  describeAdjustedCoverage,
  describeIncompleteAdjustedStore,
  formatAdjustedRefreshSummary,
  formatAdjustedSyncSummary,
} from '../adjustedEodCoverage';
import type { AdjustedEodCoverage, AdjustedEodStatus, AdjustedEodSyncReport } from '../../types/desktop';

// FIXTURE values only. None of these counts is an expected production total.
const report: AdjustedEodSyncReport = {
  basisKey: 'split_bonus_demerger_rights_v1',
  basisLabel: 'Split + Bonus + Demerger + Rights',
  mode: 'incremental',
  outputFolder: 'x',
  symbolsInspected: 5,
  symbolsWritten: 2,
  symbolsUpToDate: 1,
  symbolsSkippedEmpty: 1,
  orphansRemoved: 0,
  recordsWritten: 10,
  totalBytes: 1,
  durationMs: 7,
  errors: [],
  symbolsBlocked: 1,
  symbolsFailed: 0,
  symbolsStale: 1,
  symbolsMissing: 0,
  symbolsNotProcessed: 0,
  stoppedEarly: false,
  stopReason: null,
  orphanRemovalSuppressed: false,
  issues: [],
};

const status: AdjustedEodStatus = {
  basisKey: 'split_bonus_demerger_rights_v1',
  basisLabel: 'Split + Bonus + Demerger + Rights',
  storeExists: true,
  outputFolder: 'x',
  totalInstruments: 5,
  syncedCount: 5,
  staleCount: 0,
  missingCount: 0,
  orphanCount: 0,
  totalBytes: 1,
  lastSyncedAtUtc: null,
};

const coverage = (state: string, reason: string | null = null): AdjustedEodCoverage => ({
  exchange: 'BSE',
  symbol: 'TIL',
  basisKey: 'split_bonus_demerger_rights_v1',
  basisLabel: 'Split + Bonus + Demerger + Rights',
  includesDividends: false,
  state,
  reason,
});

describe('adjusted coverage wording (CA-03C)', () => {
  it('lists every per-instrument count in the sync summary', () => {
    const text = formatAdjustedSyncSummary(report, false);
    for (const part of ['5 total', '1 fresh', '2 newly written', '1 skipped empty', '1 blocked', '1 stale', '0 missing', '0 failed']) {
      expect(text).toContain(part);
    }
    expect(text).toContain('0 orphans removed');
  });

  it('says when a run stopped early and kept leftover files', () => {
    const text = formatAdjustedSyncSummary(
      { ...report, stoppedEarly: true, stopReason: 'No space left on device', symbolsNotProcessed: 3, orphanRemovalSuppressed: true },
      true,
    );
    expect(text).toContain('Stopped early with 3 not processed: No space left on device.');
    expect(text).toContain('Leftover files were kept');
    expect(text).not.toContain('orphans removed');
  });

  it('reads an older backend report without the new counts', () => {
    const { symbolsBlocked, symbolsFailed, symbolsStale, symbolsMissing, ...older } = report;
    void symbolsBlocked; void symbolsFailed; void symbolsStale; void symbolsMissing;
    expect(formatAdjustedSyncSummary(older, false)).toContain('0 blocked, 0 stale, 0 missing, 0 failed');
  });

  it('stays silent for a complete store and discloses an incomplete one', () => {
    expect(describeIncompleteAdjustedStore(status)).toBeNull();
    const text = describeIncompleteAdjustedStore({
      ...status,
      staleCount: 1,
      lastSyncIssues: {
        recordedAtUtc: 't', mode: 'incremental', stoppedEarly: false, stopReason: null,
        blockedCount: 1, failedCount: 0, notProcessedCount: 0, issues: [],
      },
      pendingRefresh: [{ exchange: 'BSE', symbol: 'TIL', reason: 'r', recordedAtUtc: 't' }],
    });
    expect(text).toContain('1 stale');
    expect(text).toContain('1 blocked at the last sync');
    expect(text).toContain('1 waiting for a refresh retry');
    expect(text).toContain('do not use an out-of-date adjusted file');
  });

  it('discloses each non-fresh instrument state and never a fresh one', () => {
    expect(describeAdjustedCoverage(coverage('FRESH'))).toBeNull();
    expect(describeAdjustedCoverage(coverage('STALE'))).toContain('out of date and is not used');
    expect(describeAdjustedCoverage(coverage('BLOCKED', 'conflicting quotations'))).toContain('Reason: conflicting quotations');
    expect(describeAdjustedCoverage(coverage('PENDING_REFRESH', 'x'))).toContain('waits for a retry');
    expect(describeAdjustedCoverage(coverage('MISSING'))).toContain('dividends not included');
  });

  it('summarizes a refresh retry', () => {
    const text = formatAdjustedRefreshSummary({
      requested: 2, written: 1, fresh: 0, skippedEmpty: 0, removed: 0, blocked: 0, failed: 1,
      stoppedEarly: false, stopReason: null, issues: [],
      pendingRefresh: [{ exchange: 'BSE', symbol: 'TIL', reason: 'r', recordedAtUtc: 't' }],
    });
    expect(text).toContain('1 written');
    expect(text).toContain('1 still waiting for a retry');
  });
});
