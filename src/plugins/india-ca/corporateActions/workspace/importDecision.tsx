import type { ReactNode } from 'react';
import type { CorporateActionImportRow } from '@/platform';
import { savedImportDecision } from '../legacy/corporateActionAllTypeReadinessSummary';
import { GuidedExceptionPanel, type GuidedHandlers } from './GuidedExceptionPanel';
import { RightsApprovalDetails, RightsCompletionPanel } from './RightsCompletionPanel';
import { isOpenRightsNotice } from './rightsCompletion';
import { isNseDividendToCheck, type DividendHold } from '../legacy/corporateActionDividendHold';

const reasons: Record<string, string> = {
  B1_DEFERRED: 'This dividend stays on hold',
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
  IDENTITY_VERIFIED: 'Event-date identity verified',
  IDENTITY_AMBIGUOUS: 'More than one security could own this event',
  IDENTITY_CONFLICT: 'Official identity records conflict',
  IDENTITY_TRANSITION_UNVERIFIED: 'Symbol or ISIN change lacks dated official proof',
  SECURITY_CLASS_MISMATCH: 'Ordinary and partly paid identifiers are mixed',
  SETTLEMENT_SERIES_MISMATCH: 'Evidence belongs to a different settlement series',
  SYMBOL_RENAME_PROOF: 'Dated symbol-change proof needed',
  ISIN_CHANGE_PROOF: 'Dated ISIN-change proof needed',
  LEGACY_NUMERIC_CODE: 'Legacy numeric security code',
  REUSED_SYMBOL: 'Symbol reused by a different security',
  OVERLAPPING_OWNERSHIP: 'Overlapping ownership records',
  PARTLY_PAID_VS_ORDINARY: 'Ordinary versus partly paid shares',
  MULTIPLE_SETTLEMENT_SERIES: 'Ordinary and T+0 series share the ISIN',
  MULTIPLE_CANDIDATE_OWNERS: 'Several candidate owners',
  CURRENT_IDENTITY_ONLY: 'Only current identity is on file',
  NO_RECORD_COVERS_DATE: 'No dated record covers the effective date',
  PROVENANCE_INCOMPLETE: 'Official record lacks source digest or row reference',
  TRANSITION_CHAIN_AMBIGUOUS: 'Rename history branches or repeats',
  ISIN_INCOMPLETE: 'ISIN incomplete',
  PRICE_ROUTE_VERIFIED: 'Price history verified for this security',
  PRICE_ROUTE_INCORRECT: 'Default price history is not proven for these dates',
  PRICE_WINDOW_EARLIER: 'Waiting for a quotation before the effective date',
  PRICE_WINDOW_LATER: 'Waiting for the next quotation',
  TRADING_SUSPENDED: 'Trading was suspended around the effective date',
  QUOTATION_CONFLICT: 'Two price histories disagree on the same date',
  MIXED_TERMS: 'Notice mixes several components',
  OTHER_INSTRUMENT_BARS_EXCLUDED: 'Bars of another instrument were left out',
  QUOTATION_GAP_EXCEEDS_LIMIT: 'Nearest quotation is more than 7 days away',
};
const label = (code: string) => reasons[code] ?? code;

const identityText = (i: NonNullable<CorporateActionImportRow['eventDateIdentity']>['claimed']) =>
  [i.exchange, i.officialCode, i.symbol, i.isin, i.securityClass, i.settlementSeries].filter(Boolean).join(' · ');

const dividendLabels: Record<string, string> = {
  ORDINARY_CANDIDATE: 'Meets the measured conditions',
  PREVIOUSLY_REPRESENTED: 'Already represented by a saved adjustment',
  REPEATED_NOTICE: 'Repeat of a notice already counted',
  CONFLICTING_AMOUNTS: 'Notices state different amounts',
  UNSUPPORTED: 'Not handled by the simple cash route',
  NEEDS_EVIDENCE: 'Evidence needed',
};
const dividendClasses: Record<string, string> = {
  ORDINARY: 'Dividend', INTERIM: 'Interim dividend', FINAL: 'Final dividend', SPECIAL: 'Special dividend',
  COMBINED: 'Several stated components', INCLUSIVE_TOTAL: 'Total that includes another component',
  PERCENTAGE: 'Percentage of face value', PER_UNIT: 'Per-unit distribution', NON_EQUITY: 'Non-equity security',
  UNPARSED: 'Amount not stated',
};

/** CA-04 dividend evaluation. Review only: it approves nothing and does not decide what is Ready. */
export function DividendEvaluationDetails({ row }: { row: CorporateActionImportRow }) {
  const e = row.dividendEvaluation;
  if (!e) return null;
  const failed = e.checks.filter(c => !c.passed);
  return <section aria-label="Dividend evaluation" style={{ overflowWrap: 'anywhere' }}>
    <strong>Dividend review · {dividendLabels[e.label] ?? e.label}</strong>
    <p>{e.policyReason}</p>
    <p>{dividendClasses[e.class] ?? e.class}
      {e.perShareCash != null ? <> · {e.perShareCash} per share</> : <> · per-share cash not established</>}
      {' · '}{e.exchange} route {e.routeEnabled ? 'enabled' : 'not enabled'}</p>
    {e.explanation && <p>{e.explanation}</p>}
    {e.sameDayPaymentIds.length > 0 && <p>Separate same-day payments · imports {e.sameDayPaymentIds.join(', ')}</p>}
    {e.repeatedNoticeOf != null && <p>Counted notice · import {e.repeatedNoticeOf}</p>}
    {e.conflictingWith.length > 0 && <p>Conflicting notices · imports {e.conflictingWith.join(', ')}</p>}
    {failed.length > 0 && e.label !== 'PREVIOUSLY_REPRESENTED' && <ul>
      {failed.map(c => <li key={c.code}>{c.detail}</li>)}
    </ul>}
    <p>{e.nextAction}</p>
    <div style={{ whiteSpace: 'pre-wrap' }}>{`${e.rulesVersion} · ${e.route} · basis ${e.basisFingerprint}`}</div>
  </section>;
}

const issuePriceBasis: Record<string, string> = {
  NOTICE_ISSUE_PRICE: 'issue price stated in the notice',
  NOTICE_FACE_VALUE_PLUS_PREMIUM: 'face value plus premium, both stated in the notice',
  NSE_FACE_VALUE_PLUS_PREMIUM: 'premium in the notice plus the face value NSE sent with it by the ex-date',
  OFFICIAL_OFFER_TERMS: 'official offer terms',
  OWNER_CONFIRMED_TERMS: 'terms you saved',
  NOT_ESTABLISHED: 'not established',
};

const faceValueSource: Record<string, string> = {
  NSE_NOTICE: 'sent by NSE with this notice',
  LATER_SPLIT: 'face value before the next saved split',
  EARLIER_SPLIT: 'face value after the last saved split',
  SECURITIES_LIST: 'official securities list, current value',
};

type RightsProposal = NonNullable<NonNullable<CorporateActionImportRow['rightsVerification']>['proposal']>;

/** Terms the application found by itself. Review only: nothing here is saved or used. */
function RightsProposalDetails({ proposal: p }: { proposal: RightsProposal }) {
  const difference = p.priceDifferencePercent;
  return <div role="group" aria-label="Proposed rights terms">
    <strong>Proposed by the application · not saved</strong>
    <dl>
      <dt>Face value</dt>
      <dd>{p.faceValues.map((f, index) => <div key={index}>
        {`Rs ${f.value} · ${faceValueSource[f.source] ?? f.source} · ${f.reference}${f.evidenceDate ? ` · ${f.evidenceDate}` : ''}`}
      </div>)}</dd>
      <dt>Proposed full issue price</dt>
      <dd>{p.issuePrice != null ? `Rs ${p.issuePrice} · face value plus premium` : 'None. The sources disagree.'}</dd>
    </dl>
    {p.calculation && <p>{`Price after rights · ${p.calculation.formula}${p.calculation.cumPriceDate ? ` · close of ${p.calculation.cumPriceDate}` : ''}${p.priorCloseVerified ? '' : ' (local bar, not verified)'}`}</p>}
    {difference != null && p.exDateOpen != null && <p>{p.agreesWithExDatePrice
      ? `The ex-date opened at ${p.exDateOpen}, ${Math.abs(difference).toFixed(1)}% from the calculated price. This supports the proposal but does not prove it.`
      : `The ex-date opened at ${p.exDateOpen}, ${Math.abs(difference).toFixed(1)}% from the calculated price. This does not confirm the proposal.`}</p>}
    {p.issuePrice != null && difference == null && <p>The proposal could not be compared with the ex-date price.</p>}
  </div>;
}

/**
 * Rights terms. Shows the source terms and the theoretical ex-rights calculation. Approves nothing.
 * Once the notice is judged, RightsApprovalDetails gives the answer and this check shows the terms only:
 * its own hold reasons do not decide.
 */
export function RightsVerificationDetails({ row }: { row: CorporateActionImportRow }) {
  const r = row.rightsVerification;
  if (!r) return null;
  const t = r.sourceTerms;
  const judged = row.rightsApproval != null;
  return <section aria-label="Rights terms" style={{ overflowWrap: 'anywhere' }}>
    <strong>Rights terms{judged ? '' : r.status === 'TERMS_VERIFIED' ? ' · Terms verified' : ' · On hold'}</strong>
    {(!judged || r.proposal) && <p>{r.explanation}</p>}
    <dl>
      <dt>Ratio</dt>
      <dd>{t.newShares != null && t.heldShares != null
        ? `${t.newShares} new for every ${t.heldShares} held${t.ratioDirectionExplicit || row.rightsSavedTerms ? '' : ' (read from a:b)'}`
        : 'Not stated'}</dd>
      <dt>Premium in the notice</dt><dd>{t.statedPremium ?? 'Not stated'}</dd>
      <dt>Face value in the notice</dt><dd>{t.statedFaceValue ?? 'Not stated'}</dd>
      <dt>Full issue price</dt>
      <dd>{t.establishedIssuePrice != null ? `${t.establishedIssuePrice} · ${issuePriceBasis[t.issuePriceBasis]}` : 'Not established'}</dd>
    </dl>
    {r.proposal && <RightsProposalDetails proposal={r.proposal} />}
    {!judged && <>
      {r.terp
        ? <p>Theoretical ex-rights price · {r.terp.formula}{r.terp.cumPriceDate ? ` · close of ${r.terp.cumPriceDate}` : ''}</p>
        : !r.proposal?.calculation && <p>No theoretical ex-rights price is shown until the ratio, the full issue price and the prior close are all known.</p>}
      {r.blockers.length > 1 && <p>Also on hold for · {rightsBlockers(r.blockers.slice(1))}</p>}
      <p>{r.nextAction}</p>
    </>}
    {row.actionType !== 'RIGHTS' && <div style={{ whiteSpace: 'pre-wrap' }}>{`${r.rulesVersion} · ${r.fingerprint}`}</div>}
  </section>;
}

const rightsBlockers = (codes: readonly string[]) => codes.map(code => code.toLowerCase().replace(/_/g, ' ')).join(' · ');

/** Rule names and fingerprints of the two rights checks. */
function RightsProof({ row }: { row: CorporateActionImportRow }) {
  const r = row.rightsVerification;
  return <>
    {r && <p>Terms check · {r.blockers.length > 0 ? `open points: ${rightsBlockers(r.blockers)}` : 'no open points'} · {r.rulesVersion} · {r.fingerprint}</p>}
    {row.rightsApproval && <p>Approval check · {row.rightsApproval.rulesVersion}</p>}
  </>;
}

/** CA-05 demerger evidence. The saved value is shown beside any proposed value and is never changed here. */
export function DemergerVerificationDetails({ row }: { row: CorporateActionImportRow }) {
  const d = row.demergerVerification;
  if (!d) return null;
  return <section aria-label="Demerger evidence" style={{ overflowWrap: 'anywhere' }}>
    <strong>Demerger evidence · {d.status === 'EVIDENCE_COMPLETE' ? 'Evidence complete' : 'On hold'}</strong>
    <p>{d.explanation}</p>
    <dl>
      <dt>Saved value</dt>
      <dd>{d.savedPriceFactor != null ? `earlier prices × ${d.savedPriceFactor.toFixed(6)} (kept as saved)` : 'No saved adjustment'}</dd>
      <dt>Proposed value</dt>
      <dd>{d.proposedPriceFactor != null ? `earlier prices × ${d.proposedPriceFactor.toFixed(6)}` : 'None proposed'}</dd>
      <dt>Source</dt><dd>{d.evidenceSource ?? 'No event-specific official evidence on file'}</dd>
      {d.expectedImpactPercent != null && <><dt>Expected effect on earlier prices</dt><dd>{d.expectedImpactPercent.toFixed(2)}%</dd></>}
    </dl>
    {d.calculation && <p>{d.calculation}</p>}
    {d.resultingEntities.length > 0 && <p>Resulting companies · {d.resultingEntities.map(e => `${e.name} ${e.allocationPercent ?? '?'}%`).join(' · ')}</p>}
    {d.differsFromSaved && <p>The evidence supports a different value from the saved one. The saved adjustment is unchanged; any correction is a separate owner decision.</p>}
    <p>{d.nextAction}</p>
    <div style={{ whiteSpace: 'pre-wrap' }}>{`${d.rulesVersion} · ${d.fingerprint}`}</div>
  </section>;
}

/** CA-02B price-window resolution. Explains the window; never grants eligibility. */
export function EventPriceWindowDetails({ row }: { row: CorporateActionImportRow }) {
  const w = row.eventPriceWindow;
  if (!w) return null;
  const barText = (name: string, b: NonNullable<typeof w.previous>) =>
    `${name} · ${b.route} · ${b.date} · open ${b.open} · close ${b.close}`;
  return <section aria-label="Event price window" style={{ overflowWrap: 'anywhere' }}>
    <strong>Price window · {label(w.primaryReason)}</strong>
    <p>{w.determinationReason} Approval eligibility is checked separately.</p>
    {w.previous && <p>{barText('Previous quotation', w.previous)}</p>}
    {w.ex && <p>{barText('Ex-date quotation', w.ex)}</p>}
    {w.status !== 'VERIFIED_PRICE_ROUTE' && <>
      {w.secondaryBlockers.length > 0 && <p>Also recorded · {w.secondaryBlockers.map(label).join(' · ')}</p>}
      {w.missingEvidence.length > 0 && <p>Missing evidence · {w.missingEvidence.join(' · ')}</p>}
      <p>{w.nextAction}</p>
      <dl>
        <dt>Responsible party</dt><dd>{w.responsibleParty}</dd>
        <dt>When to review again</dt><dd>{w.retryTrigger}</dd>
      </dl>
    </>}
    <div style={{ whiteSpace: 'pre-wrap' }}>{[
      w.routesExamined.length > 0
        ? `Price histories examined · ${w.routesExamined.map(r => `${r.route} (${r.ownership === 'OWNED' ? 'this security' : r.ownership === 'MIXED' ? 'partly this security' : 'another security or unproven'})`).join(' · ')}`
        : 'No local price history examined',
      `${w.ruleVersion} · route ${w.routeFingerprint}`,
    ].join('\n')}</div>
  </section>;
}

/** CA-02A identity verification. Shown apart from price and approval information. */
export function EventDateIdentityDetails({ row }: { row: CorporateActionImportRow }) {
  const v = row.eventDateIdentity;
  if (!v) return null;
  const proof = v.evidenceExamined.filter(e => e.role === 'PROOF' || e.role === 'TRANSITION');
  return <section aria-label="Event-date identity" style={{ overflowWrap: 'anywhere' }}>
    <strong>Identity on {v.effectiveDate ?? 'unknown date'} · {label(v.primaryReason)}</strong>
    <p>{v.determinationReason} Price availability and approval eligibility are checked separately.</p>
    {v.resolved && <p>Verified security · {identityText(v.resolved)}</p>}
    {v.status !== 'VERIFIED' && <>
      {v.secondaryBlockers.length > 0 && <p>Also recorded · {v.secondaryBlockers.map(label).join(' · ')}</p>}
      {v.missingEvidence.length > 0 && <p>Missing evidence · {v.missingEvidence.join(' · ')}</p>}
      {v.candidates.length > 0 && <p>{row.actionType === 'RIGHTS'
        ? `Possible matches, not confirmed · ${[...new Set(v.candidates.map(identityText))].join(' | ')}`
        : `Candidates only, not owners · ${v.candidates.map(identityText).join(' | ')}`}</p>}
      <p>{v.nextAction}</p>
      <dl>
        <dt>Responsible party</dt><dd>{v.responsibleParty}</dd>
        <dt>When to review again</dt><dd>{v.retryTrigger}</dd>
      </dl>
    </>}
    <div style={{ whiteSpace: 'pre-wrap' }}>{[
      ...proof.map(e => `${e.role === 'PROOF' ? 'Proof' : 'Dated change'} · ${e.source} · ${e.rowLocator} · ${e.evidenceDate} · SHA-256 ${e.sha256}`),
      `Evidence examined ${v.evidenceExamined.length} · ${v.ruleVersion} · input ${v.inputFingerprint}`,
    ].join('\n')}</div>
  </section>;
}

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

export function ImportDecisionDetails({ row, ready, guided, technical, dividendHold }: {
  row: CorporateActionImportRow; ready: boolean;
  /** Why the last check refused this dividend. */
  dividendHold?: DividendHold | null;
  /** More proof for the closed Technical details of a rights notice. */
  technical?: ReactNode;
  /** CA-07: when given, Details opens with the guided explanation and its steps. */
  guided?: GuidedHandlers;
}) {
  const d = savedImportDecision(row);
  const guide = guided && <>
    <GuidedExceptionPanel row={row} context={{ ready, dividendHold }} handlers={guided} />
    {isOpenRightsNotice(row) && <RightsCompletionPanel row={row} api={guided.api} expectedDatabasePath={guided.expectedDatabasePath}
      busy={guided.busy} drafts={guided.rightsDrafts} onRowRefreshed={guided.onRowRefreshed} onChanged={guided.onRightsChanged} />}
  </>;
  if (!d) return guide ?? null;
  const hold = <>
    <strong>{label(d.primaryReason)}</strong>
    {d.secondaryBlockers.length > 0 && <p>Also recorded · {d.secondaryBlockers.map(label).join(' · ')}</p>}
    <p>{d.nextAction}</p>
    <dl>
      {d.owner !== 'None' && <><dt>Responsible party</dt><dd>{d.owner}</dd></>}
      <dt>When to review again</dt><dd>{d.retryTrigger}</dd>
    </dl>
  </>;
  const review = <p>Review the terms and indicative adjustment before confirming. The app rechecks eligibility.</p>;
  if (row.actionType === 'RIGHTS') {
    // The approval check gives the answer. The other checks do not decide, so they are proof only.
    const answered = isOpenRightsNotice(row) && (guide != null || row.rightsApproval != null);
    return <div style={{ overflowWrap: 'anywhere' }}>
      {guide}
      {ready ? review : !answered && hold}
      <RightsVerificationDetails row={row} />
      <RightsApprovalDetails row={row} />
      <details className="ca-technical-details">
        <summary>Technical details</summary>
        <p>Proof behind the answer above. You do not need it to decide.</p>
        {!ready && answered && hold}
        {d.indicativePriceFactor != null && <p>{isOpenRightsNotice(row)
          // On an open notice this stored factor comes from the price gap, which approval never uses.
          ? 'Old estimate from price movement, not used' : 'Indicative component impact'} · earlier prices × {d.indicativePriceFactor}</p>}
        {technical}
        <div style={{ whiteSpace: 'pre-wrap' }}>{decisionEvidence(row)}</div>
        <RightsProof row={row} />
        <EventDateIdentityDetails row={row} />
        <EventPriceWindowDetails row={row} />
      </details>
    </div>;
  }
  if (isNseDividendToCheck(row)) {
    // The approval rules give the answer. The stricter checks do not decide, so they are proof only.
    return <div style={{ overflowWrap: 'anywhere' }}>
      {guide}
      {ready ? review : dividendHold ? !guide && <><strong>{dividendHold.label}</strong><p>{dividendHold.nextStep}</p></> : !guide && hold}
      <details className="ca-technical-details">
        <summary>Technical details</summary>
        <p>Stricter checks for review. They do not decide whether this dividend is Ready.</p>
        <div style={{ whiteSpace: 'pre-wrap' }}>{decisionEvidence(row)}</div>
        <EventDateIdentityDetails row={row} />
        <EventPriceWindowDetails row={row} />
        <DividendEvaluationDetails row={row} />
      </details>
    </div>;
  }
  return <div style={{ overflowWrap: 'anywhere' }}>
    {guide}
    {ready ? review : hold}
    {(d.indicativeShareFactor != null || d.indicativePriceFactor != null) &&
      <p>Indicative component impact · earlier prices × {d.indicativePriceFactor ?? 'unknown'}
        {d.indicativeShareFactor != null && <> · volume × {d.indicativeShareFactor}</>}</p>}
    <div style={{ whiteSpace: 'pre-wrap' }}>{decisionEvidence(row)}</div>
    <EventDateIdentityDetails row={row} />
    <EventPriceWindowDetails row={row} />
    <DividendEvaluationDetails row={row} />
    <RightsVerificationDetails row={row} />
    <RightsApprovalDetails row={row} />
    <DemergerVerificationDetails row={row} />
  </div>;
}
