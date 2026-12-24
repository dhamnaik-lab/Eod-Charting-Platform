// CA-07B: the guided explanation for one action, with its contextual steps.
// Every step here reads, refreshes derived files or navigates. None approves.
import { useState } from 'react';
import type { AdjustedEodCoverage, CorporateActionImportRow, DesktopApi } from '@/platform';
import { describeAdjustedCoverage, formatAdjustedRefreshSummary } from '@/components/adjustedEodCoverage';
import {
  GUIDED_ACTION_LABELS, guidedException, type GuidedAction, type GuidedContext,
} from './guidedException';
import type { RightsCompletionApi } from './RightsCompletionPanel';
import type { RightsDrafts } from './rightsCompletion';

export type GuidedApi = RightsCompletionApi & Partial<Pick<DesktopApi,
  'getAdjustedEodCoverage' | 'previewCorporateActionMixedHistory' | 'getCorporateActionImportsByIds' | 'retryAdjustedEodRefresh'>>;

export interface GuidedHandlers {
  api: GuidedApi | null | undefined;
  expectedDatabasePath: string;
  busy?: boolean;
  onOpenHistory?: () => void;
  /** Called with the freshly read row after "Retry verification". */
  onRowRefreshed?: (row: CorporateActionImportRow) => void;
  /** Called after the owner completed, undid, set aside or reopened a rights notice. */
  onRightsChanged?: (row: CorporateActionImportRow, message: string) => Promise<void> | void;
  /** Unsaved entries of the rights form. */
  rightsDrafts?: RightsDrafts;
}

/** Plain text for the evidence already held for a notice. Nothing is fetched. */
export function officialEvidenceText(row: CorporateActionImportRow): string {
  const lines = [
    `Official purpose: ${row.purposeRaw}`,
    `Source: ${row.source}${row.sourceFile ? ` · ${row.sourceFile}` : ''}`,
    row.evidenceCount > 0
      ? `Retained evidence: ${row.evidenceCount} record${row.evidenceCount === 1 ? '' : 's'} from ${row.evidenceSources.join(', ') || 'unknown source'}`
      : 'Retained evidence: none',
  ];
  if (row.latestEvidenceCapturedAt) lines.push(`Latest capture: ${row.latestEvidenceCapturedAt}`);
  if (row.latestEvidenceSourceLocator) lines.push(`Where it was captured: ${row.latestEvidenceSourceLocator}`);
  if (row.latestEvidenceNote) lines.push(`Note: ${row.latestEvidenceNote}`);
  const proofs = row.eventDateIdentity?.evidenceExamined.filter(e => e.role === 'PROOF' || e.role === 'TRANSITION') ?? [];
  for (const proof of proofs) lines.push(`Identity proof: ${proof.source} · ${proof.rowLocator} · ${proof.evidenceDate}`);
  const demerger = row.demergerVerification?.evidenceSource;
  if (demerger) lines.push(`Demerger evidence: ${demerger}`);
  return lines.join('\n');
}

/** One side of the ex-date without a verified quotation. `undefined`: this read did not report the local bars. */
function unverifiedBarText(side: 'before' | 'on or after', nearestBar: string | null | undefined): string {
  if (nearestBar) return `Nearest local bar ${side} the ex-date: ${nearestBar} (not a verified price).`;
  return nearestBar === null
    ? `No local bar ${side} the ex-date was found.`
    : `No verified quotation ${side} the ex-date was found.`;
}

/** Run one guided step and return the text to show. Exported for tests. */
export async function runGuidedAction(
  action: GuidedAction, row: CorporateActionImportRow, handlers: GuidedHandlers,
): Promise<{ text: string; coverage?: AdjustedEodCoverage }> {
  const { api, expectedDatabasePath } = handlers;
  const symbol = row.symbol ?? row.bseScripCode ?? '';
  const unavailable = { text: 'This step is not available in this build. Rebuild the desktop app.' };
  switch (action) {
    case 'VIEW_OFFICIAL_EVIDENCE':
      return { text: officialEvidenceText(row) };
    case 'OPEN_HISTORY':
      handlers.onOpenHistory?.();
      return { text: handlers.onOpenHistory ? 'Opening history.' : 'History is not available from this view.' };
    case 'CHECK_PRICE_COVERAGE': {
      if (!api?.getAdjustedEodCoverage || !symbol) return unavailable;
      const coverage = await api.getAdjustedEodCoverage(row.exchange, symbol);
      const window = row.eventPriceWindow;
      const near = window?.observedCoverage;
      const bars = window ? [
        window.previous
          ? `Last quotation before the ex-date: ${window.previous.date} (close ${window.previous.close}).`
          : unverifiedBarText('before', near?.latestBefore),
        window.ex
          ? `First quotation on or after the ex-date: ${window.ex.date} (open ${window.ex.open}).`
          : unverifiedBarText('on or after', near?.earliestAfter),
      ] : ['Retry verification to read the quotations around the ex-date.'];
      return {
        coverage,
        text: [...bars, describeAdjustedCoverage(coverage) ?? `The stored adjusted file for ${coverage.exchange}:${coverage.symbol} is current.`].join('\n'),
      };
    }
    case 'VIEW_DISPUTED_DATES': {
      if (!api?.previewCorporateActionMixedHistory || !symbol) return unavailable;
      const result = await api.previewCorporateActionMixedHistory({ expectedDatabasePath, exchange: row.exchange, symbol });
      const dates = result.review.disputedDates;
      if (dates.length === 0) {
        return { text: `No date differs between the price histories of ${row.exchange}:${symbol} (${result.review.datesCompared} dates compared).` };
      }
      return {
        text: [
          `${dates.length} date${dates.length === 1 ? '' : 's'} differ between the price histories of ${row.exchange}:${symbol}. `
            + `${result.review.unresolvedCount} still need official evidence.`,
          ...dates.slice(0, 40).map(date => `${date.date} · ${date.status === 'PROVEN' ? `proven, use ${date.useRoute}` : `disputed · ${date.reason.toLowerCase().replace(/_/g, ' ')}`}`),
          ...(dates.length > 40 ? [`…and ${dates.length - 40} more.`] : []),
          'Nothing was changed. A mapping is saved only from the mixed-history review.',
        ].join('\n'),
      };
    }
    case 'RETRY_VERIFICATION': {
      if (!api?.getCorporateActionImportsByIds || !expectedDatabasePath.trim()) return unavailable;
      const rows = await api.getCorporateActionImportsByIds({ importIds: [row.id], expectedDatabasePath });
      const fresh = rows.find(candidate => candidate.id === row.id);
      if (!fresh) return { text: 'This action could not be read again. Run Load & Validate.' };
      handlers.onRowRefreshed?.(fresh);
      return { text: `Checked again. ${guidedException(fresh).title}` };
    }
    case 'RETRY_REFRESH': {
      if (!api?.retryAdjustedEodRefresh || !symbol) return unavailable;
      const report = await api.retryAdjustedEodRefresh([{ exchange: row.exchange, symbol }]);
      return { text: `${formatAdjustedRefreshSummary(report)} No approval was repeated.` };
    }
  }
}

export function GuidedExceptionPanel({ row, context, handlers }: {
  row: CorporateActionImportRow; context?: GuidedContext; handlers?: GuidedHandlers;
}) {
  const [coverage, setCoverage] = useState<AdjustedEodCoverage | null>(null);
  const [result, setResult] = useState('');
  const [running, setRunning] = useState<GuidedAction | null>(null);
  const guided = guidedException(row, { ...context, coverage: context?.coverage ?? coverage });
  const run = async (action: GuidedAction) => {
    if (!handlers || running) return;
    setRunning(action);
    setResult('');
    try {
      const outcome = await runGuidedAction(action, row, handlers);
      if (outcome.coverage) setCoverage(outcome.coverage);
      setResult(outcome.text);
    } catch (error) {
      setResult(error instanceof Error ? error.message : String(error));
    } finally {
      setRunning(null);
    }
  };
  return <section aria-label="What this action needs" style={{ overflowWrap: 'anywhere' }}>
    <strong>{guided.title}</strong>
    <dl>
      {guided.affectedDate && <><dt>Affected date</dt><dd>{guided.affectedDate}</dd></>}
      <dt>Source</dt><dd>{guided.source}</dd>
      {guided.blocker && <><dt>What stops it</dt><dd>{guided.blocker}</dd></>}
      <dt>Next step</dt><dd>{guided.nextStep}</dd>
      <dt>Last check</dt><dd>{guided.lastCheck}</dd>
    </dl>
    {handlers && <div className="ca-guided-actions" style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
      {guided.actions.map(action => <button key={action} type="button"
        disabled={handlers.busy === true || running != null} onClick={() => void run(action)}>
        {running === action ? `${GUIDED_ACTION_LABELS[action]}…` : GUIDED_ACTION_LABELS[action]}
      </button>)}
    </div>}
    {result && <div role="status" aria-live="polite" style={{ whiteSpace: 'pre-wrap' }}>{result}</div>}
  </section>;
}
