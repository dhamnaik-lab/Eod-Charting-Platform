import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { CorporateActionImportRow } from '@/platform';
import { pendingPresentation, summarizeCaPendingByType } from '../legacy/corporateActionAllTypeReadinessSummary';
import { ClassicApprovalReview } from '../workspace/CorporateActionClassicWorkspace';
import { classicSelection, groupClassicActionRows } from '../workspace/corporateActionClassicModel';
import { decisionEvidence, DemergerVerificationDetails, RightsVerificationDetails, EventDateIdentityDetails, DividendEvaluationDetails, EventPriceWindowDetails, historyDecisionLabel, ImportDecisionDetails } from '../workspace/importDecision';
import { confirmationForReview } from '../workflow/approvalConfirmation';
import { applyReviewedCorporateActionBatches } from '../legacy/corporateActionImportOperations';

function split(): CorporateActionImportRow {
  return {
    id: 7, actionType: 'SPLIT', symbol: 'ABC', exchange: 'NSE', exDate: '2026-04-01',
    purposeRaw: 'Stock split', source: 'NSE', evidenceSources: ['NSE'], factor: 5,
    sourceFile: null, isin: 'INE000000001', bseScripCode: null, companyName: null,
    recordDate: null, ratioNum: 5, ratioDen: 1, oldFaceValue: 5, newFaceValue: 1,
    cashAmount: null, priceFactor: null, message: null, importedAt: '2026-03-30', approvedAt: null,
    evidenceCount: 1, latestEvidenceCapturedAt: null, latestEvidenceSourceLocator: null, latestEvidenceNote: null,
    parseStatus: 'PARSED', reviewStatus: 'PENDING', approvedCorporateActionId: null,
    decision: {
      databaseId: 'db-1', eventKey: 'source-v1:abc', componentId: '7:SPLIT', sourceImportId: 7,
      ledgerActionId: null, evidenceId: 12, scanId: 34, scanStatus: 'MATCHED', closesObserved: true,
      policyVersion: 'CA_IMPORT_V1', financialEligibility: 'NOT_ASSESSED', outcome: 'RECHECK',
      primaryReason: 'VALIDATION_REQUIRED', secondaryBlockers: [], nextAction: 'Run validation.',
      retryTrigger: 'Validation completed', owner: 'App', indicativeShareFactor: 5, indicativePriceFactor: 0.2,
      reviewFingerprint: 'a'.repeat(64), confirmedAt: null, approvalEffect: null,
      approvalRoute: null, actor: null, confirmationReceiptId: null,
    },
  };
}

describe('stored import decisions in the normal workflow', () => {
  it('freezes evidence per click and refuses missing, mixed or out-of-scope rows', () => {
    const row = split();
    const at = '2026-12-18T06:00:00.000Z';
    const send = confirmationForReview([row], 'direct', at);
    row.decision!.reviewFingerprint = 'b'.repeat(64);
    expect(send([7])).toEqual({mode: 'direct', confirmedAt: at, items: [{importId: 7, fingerprint: 'a'.repeat(64)}]});
    expect(() => send([8])).toThrow();
    expect(() => send([7,7])).toThrow();
    expect(() => confirmationForReview([{...row,decision:null}], 'selected', at)).toThrow();
    const other = {...row,id:8,decision:{...row.decision!,databaseId:'other',sourceImportId:8,componentId:'8:SPLIT'}};
    expect(() => confirmationForReview([row,other], 'all-ready', at)).toThrow();
  });

  it('sends only the confirmed IDs and the original click time on each batch', async () => {
    const at = '2026-12-18T06:00:00.000Z';
    const rows = Array.from({length:101}, (_,i) => {
      const row = split();
      row.id = i+1;
      row.decision = {...row.decision!,sourceImportId:row.id,componentId:`${row.id}:SPLIT`};
      return row;
    });
    const batches: number[][] = [];
    await applyReviewedCorporateActionBatches({
      rows, expectedDatabasePath:'fixture', confirmationForBatch:confirmationForReview(rows,'all-ready',at),
      api: {
        getCorporateActionImportsByIds: async ({importIds}) => rows.filter(row=>importIds.includes(row.id)),
        approveCorporateActionImports: async ({importIds,confirmation}) => {
          expect(confirmation?.mode).toBe('all-ready');
          expect(confirmation?.confirmedAt).toBe(at);
          expect(confirmation?.items.map(item=>item.importId)).toEqual(importIds);
          batches.push(importIds);
          return {requested:importIds.length,approved:0,alreadyApproved:0,linkedExisting:0,
            failed:importIds.length,results:[],errors:importIds.map(importId=>({importId,message:'blocked'})),message:'blocked'};
        },
      }, onReconcile:()=>{}, refresh:async()=>{}, reload:async()=>{},
    });
    expect(batches.map(batch=>batch.length)).toEqual([100,1]);
  });

  it('shows the attributed route and link outcome without inventing an actor', () => {
    const row = split();
    row.reviewStatus = 'APPROVED';
    row.approvedCorporateActionId = 42;
    row.decision = {...row.decision!, ledgerActionId:42, outcome:'LINKED', approvalRoute:'Selected Ready',
      confirmationReceiptId:'abc123',confirmedAt:'2026-12-18T06:00:00.000Z',approvalEffect:'LINKED_EXISTING'};
    expect(decisionEvidence(row)).toContain('Linked to existing adjustment');
    expect(decisionEvidence(row)).toContain('Actor unknown · approval route Selected Ready · confirmation receipt abc123');
  });

  it('uses one presentation for a deferred dividend and totals even with both closes', () => {
    const row = split();
    row.actionType = 'DIVIDEND';
    row.decision = { ...row.decision!, componentId: '7:DIVIDEND', outcome: 'DEFERRED',
      primaryReason: 'B1_DEFERRED', secondaryBlockers: ['ISIN_MISMATCH'], owner: 'Policy owner',
      nextAction: 'Leave pending.', retryTrigger: 'Policy review', indicativeShareFactor: null, indicativePriceFactor: null };
    expect(pendingPresentation(row)).toBe('later');
    expect(summarizeCaPendingByType([row, row], new Set([7])).totals).toEqual({
      pending: 1, later: 1, informational: 0, ready: 0, blocked: 0,
    });
    const details = renderToStaticMarkup(<ImportDecisionDetails row={row} ready={false} />);
    for (const text of ['This dividend stays on hold', 'Conflicting ISIN', 'Policy owner', 'Leave pending.',
      'Policy review', 'both closes observed', 'does not establish financial eligibility']) expect(details).toContain(text);
  });

  it('does not promote a matched scan and carries the same evidence into exact review', () => {
    const row = split();
    expect(summarizeCaPendingByType([row], new Set()).totals.ready).toBe(0);
    const groups = (ready: boolean) => groupClassicActionRows([{ record: row, ready,
      category: ready ? 'ready' : 'review', terms: '1 to 5', status: ready ? 'Ready' : 'Checking' }]);
    expect(classicSelection(groups(false), [7], null)).toBeNull();
    const review = classicSelection(groups(true), [7], null)!;
    const preview = renderToStaticMarkup(<ClassicApprovalReview database="example" review={review} evidence={decisionEvidence} />);
    const details = renderToStaticMarkup(<ImportDecisionDetails row={row} ready />);
    for (const text of ['source-v1:abc', 'db-1', '7:SPLIT', 'CA_IMPORT_V1', 'evidence #12', 'scan #34']) {
      expect(preview).toContain(text);
      expect(details).toContain(text);
    }
    expect(details).toContain('volume × 5');
    expect(details).not.toContain('Run validation.');
  });

  it('shows the price factor of a dividend and how it is calculated before approval', () => {
    // EVEREADY, 4 August 2026, as checked in the application on 25 December 2026.
    const row = split();
    Object.assign(row, { actionType: 'DIVIDEND', factor: null, priceFactor: null });
    const review = classicSelection(groupClassicActionRows([{ record: row, ready: true,
      category: 'ready', terms: 'Dividend - Rs 2.50 Per Share', status: 'Ready' }]), [7], null)!;
    const basis = { cashAmount: 2.5, previousClose: 355.65, previousTradeDate: '2026-08-03', computedFactor: 355.65 / 353.15 };
    const html = (dividendBasis?: (id: number) => typeof basis | null) => renderToStaticMarkup(
      <ClassicApprovalReview database="example" review={review} evidence={() => ''} dividendBasis={dividendBasis} />);
    const shown = html(id => id === 7 ? basis : null);
    expect(shown).toContain('Price factor 0.992971 · volume unchanged');
    expect(shown).toContain('(355.65 − 2.5) ÷ 355.65 · close of 2026-08-03');
    // Without the values of the check nothing is made up.
    for (const missing of [html(() => null), html()]) {
      expect(missing).toContain('Price factor unknown · volume unchanged');
      expect(missing).not.toContain('÷');
    }
  });

  it('keeps historical attribution unknown and ignores stale or absent records', () => {
    const row = split();
    row.reviewStatus = 'APPROVED';
    row.approvedCorporateActionId = 42;
    expect(decisionEvidence(row)).toBe('');
    row.decision = { ...row.decision!, ledgerActionId: 42, outcome: 'LINKED', primaryReason: 'RECORDED_LINK' };
    expect(decisionEvidence(row)).toContain('Actor unknown · approval route unknown · confirmation receipt unknown');
    expect(historyDecisionLabel(row)).toBe('Approved');
    row.decision = { ...row.decision, outcome: 'REVIEW', primaryReason: 'MISSING_LEDGER_ACTION' };
    expect(historyDecisionLabel(row)).toContain('missing from history');
    row.id = 8;
    expect(decisionEvidence(row)).toBe('');
    delete row.decision;
    expect(renderToStaticMarkup(<ImportDecisionDetails row={row} ready={false} />)).toBe('');
  });
});

describe('CA-02A event-date identity details', () => {
  const identity = (isin: string | null) => ({
    exchange: 'BSE', officialCode: '505196', symbol: 'TIL', isin, securityClass: null,
    settlementSeries: 'ROLLING', validFrom: null, validTo: null,
  });
  const base = {
    ruleVersion: 'CA_EVENT_DATE_IDENTITY_V2' as const, secondaryBlockers: [], missingEvidence: [],
    evidenceExamined: [], effectiveDate: '2026-04-20', claimed: identity('INE806C01018'), resolved: null,
    candidates: [], inputFingerprint: 'f'.repeat(64), priceAvailability: 'NOT_ASSESSED' as const,
    financialEligibility: 'NOT_ASSESSED' as const, responsibleParty: 'Identity reviewer',
    nextAction: 'Compare the candidate securities.', retryTrigger: 'Dated official evidence identifies one security',
  };

  it('stays silent without a result and keeps identity apart from price and approval', () => {
    const row = split();
    expect(renderToStaticMarkup(<EventDateIdentityDetails row={row} />)).toBe('');
    row.eventDateIdentity = {
      ...base, status: 'VERIFIED', primaryReason: 'IDENTITY_VERIFIED', resolved: identity('INE806C01018'),
      determinationReason: 'Dated official evidence identifies one security.',
      evidenceExamined: [{
        evidenceId: 'corporate_action_import_evidence:9', role: 'PROOF', authority: 'OFFICIAL_EXCHANGE',
        source: 'BSE_API', sourceId: 'https://api.bseindia.com/x', reference: 'ref', sha256: 'c'.repeat(64),
        evidenceDate: '2026-04-10', rowLocator: 'id:9', validFrom: '2026-04-20', validTo: '2026-04-21',
      }],
    };
    const html = renderToStaticMarkup(<ImportDecisionDetails row={row} ready={false} />);
    expect(html).toContain('Event-date identity verified');
    expect(html).toContain('505196');
    expect(html).toContain('c'.repeat(64));
    expect(html).toContain('Price availability and approval eligibility are checked separately.');
    expect(row.decision!.financialEligibility).toBe('NOT_ASSESSED');
  });

  it('explains an unresolved identity with blockers, missing evidence, owner and retry', () => {
    const row = split();
    row.eventDateIdentity = {
      ...base, status: 'AMBIGUOUS', primaryReason: 'IDENTITY_AMBIGUOUS',
      secondaryBlockers: ['LEGACY_NUMERIC_CODE', 'CURRENT_IDENTITY_ONLY'],
      missingEvidence: ['Dated official record that identifies one owner on the effective date'],
      determinationReason: 'More than one security could own the notice identifiers.',
      candidates: [identity(null), { ...identity(null), symbol: 'TILPP', officialCode: '890237' }],
    };
    const html = renderToStaticMarkup(<EventDateIdentityDetails row={row} />);
    for (const text of ['More than one security could own this event', 'Legacy numeric security code',
      'Only current identity is on file', 'Dated official record that identifies one owner',
      'Candidates only, not owners', 'TILPP', 'Identity reviewer', 'Dated official evidence identifies one security']) {
      expect(html).toContain(text);
    }
    expect(html).not.toContain('Verified security');
  });
});

describe('CA-02B event price window details', () => {
  it('explains a waiting window in plain words and never implies eligibility', () => {
    const row = split();
    expect(renderToStaticMarkup(<EventPriceWindowDetails row={row} />)).toBe('');
    row.eventPriceWindow = {
      ruleVersion: 'CA_EVENT_PRICE_WINDOW_V1', identityRuleVersion: 'CA_EVENT_DATE_IDENTITY_V2',
      status: 'MISSING_LATER_QUOTATION', primaryReason: 'PRICE_WINDOW_LATER',
      secondaryBlockers: ['OTHER_INSTRUMENT_BARS_EXCLUDED'],
      determinationReason: 'No quotation of the verified security exists on or shortly after the effective date.',
      responsibleParty: 'Data operator', nextAction: 'Update EOD data.',
      retryTrigger: 'Quotation on or after the effective date available',
      missingEvidence: ['Quotation of the verified security on or within 7 days after 2026-12-11'],
      effectiveDate: '2026-12-11', verifiedRoutes: ['AVENIQUE'],
      routesExamined: [
        { route: 'AVENIQUE', ownership: 'OWNED', bars: 1, firstDate: '2026-12-10', lastDate: '2026-12-10' },
        { route: 'OTHER', ownership: 'NOT_OWNED', bars: 2, firstDate: '2026-12-10', lastDate: '2026-12-11' },
      ],
      previous: { route: 'AVENIQUE', date: '2026-12-10', open: 90, close: 92, volume: 10, source: 'EOD_BINARY', reference: 'eod_data/BSE/AVENIQUE.eod' },
      ex: null, observedPriceDivisor: null, expectedPriceDivisor: 2, routeFingerprint: 'e'.repeat(64),
      financialEligibility: 'NOT_ASSESSED',
    };
    const html = renderToStaticMarkup(<ImportDecisionDetails row={row} ready={false} />);
    for (const text of ['Waiting for the next quotation', 'Previous quotation · AVENIQUE · 2026-12-10',
      'Bars of another instrument were left out', 'within 7 days after 2026-12-11', 'Data operator',
      'AVENIQUE (this security)', 'OTHER (another security or unproven)', 'Approval eligibility is checked separately.']) {
      expect(html).toContain(text);
    }
    expect(html).not.toContain('Ex-date quotation');
  });
});

describe('CA-04 dividend evaluation details', () => {
  // FIXTURE evaluation. The amounts and import numbers are invented.
  const evaluation = (): NonNullable<ReturnType<typeof split>['dividendEvaluation']> => ({
    rulesVersion: 'CA_DIVIDEND_ELIGIBILITY_V1', exchange: 'NSE', route: 'NSE_SIMPLE_CASH_V1', routeEnabled: false,
    policyKey: 'B1_DIVIDEND_DEFERRAL',
    policyReason: 'Dividend approval is deferred under the B1 policy. This evaluation is for review only.',
    class: 'INTERIM', label: 'NEEDS_EVIDENCE', primaryReason: 'FRESH_PRICE_BASIS',
    explanation: 'The price window around the ex-date is not verified.',
    nextAction: 'Supply or refresh the missing evidence, then check again.',
    components: [{ kind: 'INTERIM', amount: 3, percentage: null }], perShareCash: 3,
    checks: [
      { code: 'EXACT_IDENTITY', passed: true, detail: 'The security on the ex-date is verified from dated official evidence.' },
      { code: 'FRESH_PRICE_BASIS', passed: false, detail: 'The price window around the ex-date is not verified.' },
    ],
    sameDayPaymentIds: [11], repeatedNoticeOf: null, conflictingWith: [],
    wouldMeetRouteConditions: false, eligibleNow: false, basisFingerprint: 'b'.repeat(64),
    basis: {
      rulesVersion: 'CA_DIVIDEND_ELIGIBILITY_V1', policyKey: 'B1_DIVIDEND_DEFERRAL', route: 'NSE_SIMPLE_CASH_V1',
      databaseId: 'd', importId: 10, componentIds: [10, 11], perShareCash: '3.0000', exDate: '2026-08-10',
      identityFingerprint: 'i', priceRouteFingerprint: 'r', previousClose: null, sourceRevision: 's',
    },
  });

  it('is absent without an evaluation and explains a hold in plain words', () => {
    const row = split();
    expect(renderToStaticMarkup(<DividendEvaluationDetails row={row} />)).toBe('');
    row.dividendEvaluation = evaluation();
    const html = renderToStaticMarkup(<ImportDecisionDetails row={row} ready={false} />);
    for (const text of ['Dividend review · Evidence needed', 'deferred under the B1 policy', 'Interim dividend',
      '3 per share', 'NSE route not enabled', 'Separate same-day payments · imports 11',
      'The price window around the ex-date is not verified.', 'CA_DIVIDEND_ELIGIBILITY_V1']) {
      expect(html).toContain(text);
    }
    expect(html).not.toContain('verified from dated official evidence');
  });

  it('says a candidate meets the conditions and a saved adjustment needs nothing more', () => {
    const row = split();
    row.dividendEvaluation = { ...evaluation(), label: 'ORDINARY_CANDIDATE', wouldMeetRouteConditions: true, checks: [] };
    let html = renderToStaticMarkup(<DividendEvaluationDetails row={row} />);
    expect(html).toContain('Meets the measured conditions');
    expect(html).not.toMatch(/Ready|eligible now|Approve/i);
    row.dividendEvaluation = { ...evaluation(), label: 'PREVIOUSLY_REPRESENTED', explanation: 'A saved adjustment already represents this dividend. Nothing more is needed for it.' };
    html = renderToStaticMarkup(<DividendEvaluationDetails row={row} />);
    expect(html).toContain('Already represented by a saved adjustment');
    expect(html).not.toContain('<li>');
  });
});

describe('CA-05 rights and demerger details', () => {
  // FIXTURE values. The premium-only wording mirrors the audit note for import 32772.
  it('holds a premium-only rights notice and shows no calculation', () => {
    const row = split();
    expect(renderToStaticMarkup(<RightsVerificationDetails row={row} />)).toBe('');
    row.rightsVerification = {
      rulesVersion: 'CA_RIGHTS_TERMS_V2', status: 'PREMIUM_ONLY', primaryReason: 'RIGHTS_PREMIUM_ONLY',
      explanation: 'The notice gives a premium. The full issue price still needs verification.',
      nextAction: 'View official terms and confirm the full issue price (face value plus premium).',
      blockers: ['PREMIUM_ONLY', 'MIXED_TERMS'],
      sourceTerms: {
        newShares: 1, heldShares: 1, ratioDirectionExplicit: false, statedPremium: 30, statedFaceValue: null,
        statedIssuePrice: null, establishedIssuePrice: null, issuePriceBasis: 'NOT_ESTABLISHED',
        partlyPaidWording: false, otherComponents: ['DIVIDEND'],
      },
      terp: null, termsSupportApproval: false, financialEligibility: 'NOT_ASSESSED', fingerprint: 'f'.repeat(64),
    };
    const html = renderToStaticMarkup(<ImportDecisionDetails row={row} ready={false} />);
    for (const text of ['Rights terms · On hold', 'The full issue price still needs verification.',
      '1 new for every 1 held (read from a:b)', 'Not established', 'No theoretical ex-rights price is shown',
      'Also on hold for · mixed terms', 'View official terms']) {
      expect(html).toContain(text);
    }
  });

  it('shows proposed terms with their source and says they are not saved', () => {
    const row = split();
    const verification = (proposal: NonNullable<CorporateActionImportRow['rightsVerification']>['proposal']) => {
      row.rightsVerification = {
        rulesVersion: 'CA_RIGHTS_TERMS_V2', status: 'PREMIUM_ONLY', primaryReason: 'RIGHTS_PREMIUM_ONLY',
        explanation: 'The notice does not state the full issue price.', nextAction: 'Review the proposed terms.',
        blockers: ['PREMIUM_ONLY'],
        sourceTerms: {
          newShares: 1, heldShares: 4, ratioDirectionExplicit: false, statedPremium: 70, statedFaceValue: null,
          statedIssuePrice: null, establishedIssuePrice: null, issuePriceBasis: 'NOT_ESTABLISHED',
          partlyPaidWording: false, otherComponents: [],
        },
        terp: null, proposal, termsSupportApproval: false, financialEligibility: 'NOT_ASSESSED', fingerprint: 'f'.repeat(64),
      };
      return renderToStaticMarkup(<RightsVerificationDetails row={row} />);
    };
    const calculation = { cumPrice: 100, cumPriceDate: '2026-03-20', issuePrice: 80, newShares: 1, heldShares: 4, terp: 96,
      priceFactor: 0.96, formula: '(4 × 100 + 1 × 80) ÷ (4 + 1) = 96.0000; price factor 0.960000' };
    const list = { value: 10, source: 'SECURITIES_LIST' as const, reference: 'list.csv', evidenceDate: '2026-11-03' };
    const html = verification({ faceValues: [list], issuePrice: 80, calculation, priorCloseVerified: false,
      exDateOpen: 97, priceDifferencePercent: 1.04, agreesWithExDatePrice: true });
    for (const text of ['Rights terms · On hold', 'Proposed by the application · not saved', 'Not established',
      'Rs 10 · official securities list, current value · list.csv · 2026-11-03', 'Rs 80 · face value plus premium',
      'close of 2026-03-20 (local bar, not verified)', '1.0% from the calculated price', 'does not prove it']) {
      expect(html).toContain(text);
    }
    expect(html).not.toContain('No theoretical ex-rights price is shown');
    expect(verification({ faceValues: [list], issuePrice: 80, calculation, priorCloseVerified: false,
      exDateOpen: 60, priceDifferencePercent: -37.5, agreesWithExDatePrice: false })).toContain('does not confirm the proposal');
    const conflict = verification({ faceValues: [list, { ...list, value: 2 }], issuePrice: null, calculation: null,
      priorCloseVerified: false, exDateOpen: null, priceDifferencePercent: null, agreesWithExDatePrice: null });
    expect(conflict).toContain('None. The sources disagree.');
    expect(conflict).toContain('Rs 2 ·');
  });

  it('shows the theoretical ex-rights calculation when terms are verified', () => {
    const row = split();
    row.rightsVerification = {
      rulesVersion: 'CA_RIGHTS_TERMS_V2', status: 'TERMS_VERIFIED', primaryReason: 'RIGHTS_TERMS_VERIFIED',
      explanation: 'The ratio and the full issue price are established, and the theoretical ex-rights price can be reproduced.',
      nextAction: 'Review the calculation. Approval stays an explicit owner action.', blockers: [],
      sourceTerms: {
        newShares: 1, heldShares: 4, ratioDirectionExplicit: true, statedPremium: null, statedFaceValue: null,
        statedIssuePrice: 80, establishedIssuePrice: 80, issuePriceBasis: 'NOTICE_ISSUE_PRICE',
        partlyPaidWording: false, otherComponents: [],
      },
      terp: { cumPrice: 100, cumPriceDate: '2026-03-20', issuePrice: 80, newShares: 1, heldShares: 4, terp: 96,
        priceFactor: 0.96, formula: '(4 × 100 + 1 × 80) ÷ (4 + 1) = 96.0000; price factor 0.960000' },
      termsSupportApproval: true, financialEligibility: 'NOT_ASSESSED', fingerprint: 'f'.repeat(64),
    };
    const html = renderToStaticMarkup(<RightsVerificationDetails row={row} />);
    expect(html).toContain('Rights terms · Terms verified');
    expect(html).toContain('= 96.0000; price factor 0.960000 · close of 2026-03-20');
    expect(html).toContain('80 · issue price stated in the notice');
  });

  it('keeps a saved demerger value beside the proposed one', () => {
    const row = split();
    expect(renderToStaticMarkup(<DemergerVerificationDetails row={row} />)).toBe('');
    row.demergerVerification = {
      rulesVersion: 'CA_DEMERGER_EVIDENCE_V1', status: 'EVIDENCE_COMPLETE', primaryReason: 'DEMERGER_EVIDENCE_COMPLETE',
      explanation: 'Official evidence gives the cost split, so the factor can be reproduced.',
      nextAction: 'Review the old and proposed values. Approval or correction stays an explicit owner action.',
      blockers: [], savedPriceFactor: 0.8, proposedPriceFactor: 0.625,
      calculation: 'Cost retained 62.5% of 100% → earlier prices × 0.625000', expectedImpactPercent: -37.5,
      differsFromSaved: true, historicalFactorPreserved: true, evidenceSource: 'FIXTURE notice',
      resultingEntities: [{ name: 'NEWCO A', allocationPercent: 37.5 }], separatePolicy: null,
      evidenceSupportsApproval: true, financialEligibility: 'NOT_ASSESSED', fingerprint: 'e'.repeat(64),
    };
    const html = renderToStaticMarkup(<DemergerVerificationDetails row={row} />);
    for (const text of ['earlier prices × 0.800000 (kept as saved)', 'earlier prices × 0.625000', '-37.50%',
      'NEWCO A 37.5%', 'The saved adjustment is unchanged']) {
      expect(html).toContain(text);
    }
    row.demergerVerification = { ...row.demergerVerification, status: 'PRICE_GAP_ONLY', proposedPriceFactor: null,
      calculation: null, expectedImpactPercent: null, differsFromSaved: false, evidenceSource: null, resultingEntities: [],
      explanation: 'Only a price gap around the ex-date is known. A price gap cannot supply the cost split.' };
    const held = renderToStaticMarkup(<DemergerVerificationDetails row={row} />);
    expect(held).toContain('Demerger evidence · On hold');
    expect(held).toContain('None proposed');
  });
});
