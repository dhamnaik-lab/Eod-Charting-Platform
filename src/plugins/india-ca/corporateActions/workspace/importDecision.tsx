import type { CorporateActionImportRow } from '@/platform';
import { savedImportDecision } from '../legacy/corporateActionAllTypeReadinessSummary';

const reasons: Record<string, string> = {
  B1_DEFERRED: 'Dividend verification deferred by policy',
  SCHEME_BASIS: 'Demerger basis needs verification',
  RIGHTS_TERMS: 'Rights terms need verification',
  INACTIVE_TARGET: 'Inactive symbol without a verified target',
  ISIN_MISMATCH: 'Conflicting ISIN',
  IDENTITY: 'Event identity unresolved',
  EX_DATE: 'Ex-date missing',
  COMPONENT_TERMS: 'Security or component terms need review',
  CLASSIFICATION: 'Classification needs review',
  PRICE_WINDOW: 'Saved price window incomplete',
  SCAN_REVIEW: 'Saved price check needs review',
  CLOSED_NOTICE: 'Closed informational notice',
  NOTICE_ONLY: 'Informational notice',
  RECORDED_LINK: 'Recorded adjustment link',
  LINK_STATUS_CONFLICT: 'Approval status and adjustment link disagree',
  MISSING_LEDGER_ACTION: 'Linked adjustment missing from history',
  VALIDATION_REQUIRED: 'Current validation required',
};
const label = (code: string) => reasons[code] ?? code;

export function historyDecisionLabel(row: CorporateActionImportRow) {
  const d = savedImportDecision(row);
  return d?.outcome === 'REVIEW' ? label(d.primaryReason) : 'Approved';
}

export function decisionEvidence(row: CorporateActionImportRow): string {
  const d = savedImportDecision(row);
  if (!d) return '';
  const scan = d.scanId == null ? 'No saved scan' :
    `Saved scan #${d.scanId} (${d.scanStatus ?? 'unknown'}) · ${d.closesObserved ? 'both closes observed' : 'price window incomplete'}`;
  return [
    `${scan}. This observation does not establish financial eligibility.`,
    `Source #${d.sourceImportId} · component ${d.componentId} · latest evidence ${d.evidenceId == null ? 'unavailable' : '#' + d.evidenceId}`,
    `Database ${d.databaseId} · ${d.policyVersion} · event ${d.eventKey}`,
    d.confirmedAt && d.confirmationReceiptId
      ? `Confirmed ${d.confirmedAt} · ${d.approvalEffect === 'CREATED' ? 'New adjustment' : 'Linked to existing adjustment'}`
      : null,
    d.ledgerActionId != null || row.reviewStatus === 'APPROVED'
      ? `Actor ${d.actor ?? 'unknown'} · approval route ${d.approvalRoute ?? 'unknown'} · confirmation receipt ${d.confirmationReceiptId ?? 'unknown'}`
      : null,
  ].filter(Boolean).join('\n');
}

export function ImportDecisionDetails({ row, ready }: { row: CorporateActionImportRow; ready: boolean }) {
  const d = savedImportDecision(row);
  if (!d) return null;
  return <div style={{ overflowWrap: 'anywhere' }}>
    {ready ? <p>Review the terms and indicative adjustment before confirming. The app rechecks eligibility.</p>
      : <>
        <strong>{label(d.primaryReason)}</strong>
        {d.secondaryBlockers.length > 0 && <p>Also recorded · {d.secondaryBlockers.map(label).join(' · ')}</p>}
        <p>{d.nextAction}</p>
        <dl>
          {d.owner !== 'None' && <><dt>Responsible party</dt><dd>{d.owner}</dd></>}
          <dt>When to review again</dt><dd>{d.retryTrigger}</dd>
        </dl>
      </>}
    {(d.indicativeShareFactor != null || d.indicativePriceFactor != null) &&
      <p>Indicative component impact · earlier prices × {d.indicativePriceFactor ?? 'unknown'}
        {d.indicativeShareFactor != null && <> · volume × {d.indicativeShareFactor}</>}</p>}
    <div style={{ whiteSpace: 'pre-wrap' }}>{decisionEvidence(row)}</div>
  </div>;
}
