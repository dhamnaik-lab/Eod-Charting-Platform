import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { CorporateActionImportRow } from '@/platform';
import { GuidedExceptionPanel, officialEvidenceText, runGuidedAction } from '../workspace/GuidedExceptionPanel';
import { GUIDED_ACTION_LABELS, guidedEventCounts, guidedException } from '../workspace/guidedException';
import { ImportDecisionDetails } from '../workspace/importDecision';
import { dividendHold } from '../legacy/corporateActionDividendHold';
import {
  COMBINED_UPDATE_SHORTCUT_ENABLED, reconcileLostResponse, summarizeDailyUpdate, type DailyUpdateInput,
} from '../workflow/dailyUpdateSummary';

// FIXTURE rows. Symbols follow the plan's examples; dates, prices and ids are invented.
function row(overrides: Partial<CorporateActionImportRow> = {}): CorporateActionImportRow {
  return {
    id: 7, exchange: 'BSE', source: 'BSE_API', sourceFile: null, symbol: 'AVENIQUE', isin: 'INE000A01011', bseScripCode: null,
    companyName: 'FIXTURE LIMITED', purposeRaw: 'Bonus 1:1', exDate: '2026-12-11', recordDate: null, actionType: 'BONUS',
    ratioNum: 1, ratioDen: 1, oldFaceValue: null, newFaceValue: null, cashAmount: null, factor: 2, priceFactor: 0.5,
    parseStatus: 'PARSED', reviewStatus: 'PENDING', message: null, approvedCorporateActionId: null,
    importedAt: '2026-12-01T00:00:00Z', approvedAt: null, evidenceCount: 1, evidenceSources: ['BSE_API'],
    latestEvidenceCapturedAt: '2026-12-02 10:00:00', latestEvidenceSourceLocator: null, latestEvidenceNote: null,
    ...overrides,
  };
}

const window = (status: string, extra: object = {}) => ({
  ruleVersion: 'CA_EVENT_PRICE_WINDOW_V1', identityRuleVersion: 'CA_EVENT_DATE_IDENTITY_V2', status,
  primaryReason: 'X', secondaryBlockers: [], determinationReason: 'No quotation of the verified security exists on or shortly after the effective date.',
  responsibleParty: 'Data operator', nextAction: 'Update EOD data.', retryTrigger: 'x', missingEvidence: [], effectiveDate: '2026-12-11',
  verifiedRoutes: [], routesExamined: [],
  previous: { route: 'AVENIQUE', date: '2026-12-10', open: 90, close: 92, volume: 1, source: 'EOD_BINARY', reference: 'r' },
  ex: null, observedPriceDivisor: null, expectedPriceDivisor: 2, routeFingerprint: 'f', financialEligibility: 'NOT_ASSESSED', ...extra,
}) as NonNullable<CorporateActionImportRow['eventPriceWindow']>;

describe('CA-07B guided exceptions', () => {
  it('missing ex-date bar: names the security, the date needed and the latest bar', () => {
    const g = guidedException(row({ eventPriceWindow: window('MISSING_LATER_QUOTATION') }));
    expect(g.situation).toBe('MISSING_QUOTATION');
    expect(g.title).toBe('AVENIQUE needs a quotation on or after 11 December 2026. The most recent available bar is 10 December 2026.');
    expect(g.actions[0]).toBe('CHECK_PRICE_COVERAGE');
    expect(g.affectedDate).toBe('11 December 2026');
    expect(g.source).toContain('BSE · BSE_API · 1 evidence record · captured 2026-12-02 10:00:00');
  });

  it('waiting for price data: names the missing side and the nearest bars while identity is unverified', () => {
    const decision = { policyVersion: 'CA_IMPORT_V1', sourceImportId: 7, componentId: '7:BONUS', ledgerActionId: null,
      primaryReason: 'PRICE_WINDOW', scanId: 9, scanStatus: 'NO_PRICE_DATA' } as NonNullable<CorporateActionImportRow['decision']>;
    const identity = (status: string) => ({ status, determinationReason: 'Identity reason.', nextAction: 'Identity step.', evidenceExamined: [] }) as unknown as
      NonNullable<CorporateActionImportRow['eventDateIdentity']>;
    const at = (latestBefore: string | null, earliestAfter: string | null, needsEarlier: boolean, needsLater: boolean, status = 'MISSING_EVIDENCE') =>
      guidedException(row({ decision, eventDateIdentity: identity(status), eventPriceWindow: window('MISSING_IDENTIFICATION_EVIDENCE', {
        previous: null, observedCoverage: { latestBefore, earliestAfter, needsEarlier, needsLater } }) }));

    const later = at('2026-12-10', null, false, true);
    expect(later.situation).toBe('MISSING_QUOTATION');
    expect(later.title).toBe('AVENIQUE needs a quotation on or after 11 December 2026. The latest bar before it is 10 December 2026.');
    expect(later.blocker).toContain('identity on that date also still needs official evidence');
    expect(later.nextStep).toBe('Update EOD data, then check again.');
    expect(at('2022-04-04', '2026-12-11', true, false).title)
      .toBe('AVENIQUE needs a quotation just before 11 December 2026. The latest bar before it is 4 April 2022. The first bar on or after it is 11 December 2026.');
    expect(at(null, null, true, true).title)
      .toBe('AVENIQUE needs quotations just before and on or after 11 December 2026. No local bar was found.');
    // Bars on both sides, or a contradicted identity, keep the identity explanation.
    expect(at('2026-12-10', '2026-12-11', false, false).situation).toBe('IDENTITY');
    expect(at('2026-12-10', null, false, true, 'CONFLICTING').situation).toBe('IDENTITY');
    // Before the exact read, the row still says which date it waits for.
    const unread = guidedException(row({ decision }));
    expect(unread.title).toBe('AVENIQUE is waiting for price data around 11 December 2026.');
    expect(unread.actions[0]).toBe('RETRY_VERIFICATION');
  });

  it('identity conflict: two price histories offer the disputed dates', () => {
    const g = guidedException(row({ symbol: 'TIL', eventPriceWindow: window('CONFLICTING_QUOTATION_EVIDENCE') }));
    expect(g.situation).toBe('MIXED_HISTORY');
    expect(g.title).toContain('Two price histories appear for TIL');
    expect(g.actions[0]).toBe('VIEW_DISPUTED_DATES');
    // Bars that are only unproven are not a second price history.
    const unproven = guidedException(row({ eventPriceWindow: window('INCORRECT_PRICE_ROUTE') }));
    expect(unproven.title).toBe('The price history of AVENIQUE is not proven for every date around 11 December 2026.');
    expect(unproven.actions).not.toContain('VIEW_DISPUTED_DATES');
  });

  it('missing rights terms: a premium is not the full issue price', () => {
    const verification: NonNullable<CorporateActionImportRow['rightsVerification']> = {
      rulesVersion: 'CA_RIGHTS_TERMS_V2', status: 'PREMIUM_ONLY', primaryReason: 'RIGHTS_PREMIUM_ONLY',
      explanation: 'The notice gives a premium. The full issue price still needs verification.',
      nextAction: 'View official terms and confirm the full issue price (face value plus premium).', blockers: ['PREMIUM_ONLY'],
      sourceTerms: { newShares: 1, heldShares: 1, ratioDirectionExplicit: false, statedPremium: 30, statedFaceValue: null,
        statedIssuePrice: null, establishedIssuePrice: null, issuePriceBasis: 'NOT_ESTABLISHED', partlyPaidWording: false, otherComponents: [] },
      terp: null, termsSupportApproval: false, financialEligibility: 'NOT_ASSESSED', fingerprint: 'f',
    };
    const g = guidedException(row({ actionType: 'RIGHTS', rightsVerification: verification }));
    expect(g.title).toBe('The notice gives a premium. The full issue price still needs verification.');
    expect(g.actions[0]).toBe('VIEW_OFFICIAL_EVIDENCE');
    const proposed = row({ actionType: 'RIGHTS' });
    proposed.rightsVerification = { ...verification, proposal: { faceValues: [], issuePrice: 40, calculation: null,
      priorCloseVerified: false, exDateOpen: null, priceDifferencePercent: null, agreesWithExDatePrice: null } };
    expect(guidedException(proposed).title).toMatch(/proposes a full issue price of Rs 40 for .+ It is not saved\./);
    expect(guidedException(proposed).situation).toBe('RIGHTS_TERMS');
  });

  it('existing approval: a failed refresh offers a retry and never a second approval', () => {
    const approved = row({ approvedCorporateActionId: 55, reviewStatus: 'APPROVED' });
    const fine = guidedException(approved);
    expect(fine.situation).toBe('SAVED_ADJUSTMENT');
    expect(fine.blocker).toBeNull();
    expect(fine.actions).toContain('OPEN_HISTORY');
    const failed = guidedException(approved, { coverage: { state: 'PENDING_REFRESH', reason: 'simulated write failure' } });
    expect(failed.title).toBe('This event already has a saved adjustment. The chart refresh failed.');
    expect(failed.actions).toEqual(['RETRY_REFRESH', 'OPEN_HISTORY']);
    expect(failed.nextStep).toContain('not approved again');
  });

  it('policy hold: a BSE dividend says that it stays on hold and why', () => {
    const dividend = row({ actionType: 'DIVIDEND', decision: {
      policyVersion: 'CA_IMPORT_V1', reviewFingerprint: 'r', databaseId: 'd', eventKey: 'k', sourceImportId: 7,
      componentId: '7:DIVIDEND', ledgerActionId: null, evidenceId: 1, scanId: 22, scanStatus: 'MATCHED', closesObserved: true,
      financialEligibility: 'NOT_ASSESSED', outcome: 'DEFERRED', primaryReason: 'B1_DEFERRED', secondaryBlockers: [],
      owner: 'Policy owner', nextAction: 'Leave the dividend pending.', retryTrigger: 'Dividend verification enabled',
      indicativeShareFactor: null, indicativePriceFactor: null, actor: null, approvalRoute: null, confirmationReceiptId: null,
      confirmedAt: null, approvalEffect: null,
    } });
    const g = guidedException(dividend);
    expect(g.situation).toBe('DIVIDEND_POLICY');
    expect(g.title).toBe('This dividend stays on hold.');
    expect(g.blocker).toBe('BSE dividends cannot be approved yet.');
    expect(g.lastCheck).toContain('Saved price check #22 (matched)');
  });

  it('an NSE dividend shows the answer of the approval rules, not of the stricter checks', () => {
    const dividend = row({ actionType: 'DIVIDEND', exchange: 'NSE', source: 'NSE_API', purposeRaw: 'Dividend - Rs 2 Per Share',
      eventPriceWindow: window('INCORRECT_PRICE_ROUTE') });
    const open = guidedException(dividend);
    expect(open.title).toBe('This dividend of AVENIQUE has not been checked yet.');
    expect(open.nextStep).toContain('Run Load & Validate.');
    const refused = guidedException(dividend, { dividendHold: dividendHold('No current machine-proven identity satisfies Dividend R1.') });
    expect(refused.title).toBe('This dividend of AVENIQUE cannot be approved now.');
    expect(refused.blocker).toBe('The company on the ex-date is not proven');
    const waiting = guidedException(dividend, { dividendHold: dividendHold('Waiting for EOD Data: cum-date and ex-date trading bars are not both available.') });
    expect(waiting.blocker).toBe('Waiting for EOD data');
    expect(waiting.actions[0]).toBe('CHECK_PRICE_COVERAGE');
    expect(guidedException(dividend, { ready: true }).situation).toBe('READY');
    expect(guidedException({ ...dividend, instrumentIsActive: false }).title).toBe('AVENIQUE is delisted or inactive.');
  });

  it('every row gets exactly one presentation with a next step, and a ready row asks for review', () => {
    const waiting = guidedException(row());
    expect(waiting.situation).toBe('OTHER_HOLD');
    expect(waiting.nextStep.length).toBeGreaterThan(0);
    expect(waiting.actions).toContain('RETRY_VERIFICATION');
    const ready = guidedException(row(), { ready: true });
    expect(ready.situation).toBe('READY');
    expect(ready.blocker).toBeNull();
    expect(ready.nextStep).toContain('The app rechecks eligibility when you approve.');
    expect(Object.values(GUIDED_ACTION_LABELS)).toEqual(['Check price coverage', 'View disputed dates',
      'View official evidence', 'Retry verification', 'Retry refresh', 'Open history']);
    expect(guidedEventCounts([{ id: 1, actionType: 'SPLIT' }, { id: 2, actionType: 'BONUS' }, { id: 3, actionType: 'BONUS' }]))
      .toBe('2 components · 3 official notices');
  });

  it('renders the explanation, and buttons only when handlers are given', () => {
    const subject = row({ eventPriceWindow: window('MISSING_LATER_QUOTATION') });
    const plain = renderToStaticMarkup(<GuidedExceptionPanel row={subject} />);
    for (const text of ['Affected date', 'What stops it', 'Next step', 'Last check', 'needs a quotation on or after']) expect(plain).toContain(text);
    expect(plain).not.toContain('<button');
    const withSteps = renderToStaticMarkup(<GuidedExceptionPanel row={subject} handlers={{ api: {}, expectedDatabasePath: 'db' }} />);
    expect(withSteps).toContain('>Check price coverage</button>');
    expect(withSteps).toContain('>Retry verification</button>');
    expect(withSteps).not.toMatch(/Approve/);
    // Details without the guided prop are unchanged for other callers.
    expect(renderToStaticMarkup(<ImportDecisionDetails row={row()} ready={false} />)).toBe('');
    expect(renderToStaticMarkup(<ImportDecisionDetails row={row()} ready={false} guided={{ api: {}, expectedDatabasePath: 'db' }} />))
      .toContain('What this action needs');
  });
});

describe('CA-07B guided steps read or refresh and never approve', () => {
  it('retry verification re-reads exactly this action in the reviewed database', async () => {
    const fresh = row({ eventPriceWindow: window('MISSING_LATER_QUOTATION') });
    const api = { getCorporateActionImportsByIds: vi.fn(async () => [fresh]) };
    const onRowRefreshed = vi.fn();
    const outcome = await runGuidedAction('RETRY_VERIFICATION', row(), { api, expectedDatabasePath: 'E:/db', onRowRefreshed });
    expect(api.getCorporateActionImportsByIds).toHaveBeenCalledExactlyOnceWith({ importIds: [7], expectedDatabasePath: 'E:/db' });
    expect(onRowRefreshed).toHaveBeenCalledExactlyOnceWith(fresh);
    expect(outcome.text).toContain('Checked again. AVENIQUE needs a quotation on or after 11 December 2026.');
    // Without a database context nothing is read.
    const none = await runGuidedAction('RETRY_VERIFICATION', row(), { api, expectedDatabasePath: ' ' });
    expect(none.text).toContain('not available');
    expect(api.getCorporateActionImportsByIds).toHaveBeenCalledTimes(1);
  });

  it('retry refresh targets one instrument and says no approval was repeated', async () => {
    const api = { retryAdjustedEodRefresh: vi.fn(async () => ({
      requested: 1, written: 1, fresh: 0, skippedEmpty: 0, removed: 0, blocked: 0, failed: 0, stoppedEarly: false,
      stopReason: null, issues: [], pendingRefresh: [],
    })) };
    const outcome = await runGuidedAction('RETRY_REFRESH', row(), { api, expectedDatabasePath: 'db' });
    expect(api.retryAdjustedEodRefresh).toHaveBeenCalledExactlyOnceWith([{ exchange: 'BSE', symbol: 'AVENIQUE' }]);
    expect(outcome.text).toContain('1 written');
    expect(outcome.text).toContain('No approval was repeated.');
  });

  it('price coverage and disputed dates are read-only lookups', async () => {
    const api = {
      getAdjustedEodCoverage: vi.fn(async () => ({ exchange: 'BSE', symbol: 'AVENIQUE', basisKey: 'k',
        basisLabel: 'Split + Bonus + Demerger + Rights', includesDividends: false, state: 'STALE', reason: null })),
      previewCorporateActionMixedHistory: vi.fn(async () => ({
        review: { ruleVersion: 'CA_MIXED_HISTORY_V1' as const,
          instrument: { exchange: 'BSE', officialCode: null, symbol: 'TIL', isin: null, securityClass: null, settlementSeries: 'T1' },
          routes: ['TIL', '505196'], datesCompared: 30, provenCount: 1, unresolvedCount: 1, historyComplete: false, reviewFingerprint: 'f',
          disputedDates: [
            { date: '2026-04-16', status: 'DISPUTED' as const, reason: 'NO_OFFICIAL_QUOTATION', useRoute: null, bars: [], missingEvidence: [], nextAction: '' },
            { date: '2026-04-17', status: 'PROVEN' as const, reason: 'MATCHED', useRoute: 'TIL', bars: [], missingEvidence: [], nextAction: '' },
          ] },
        currentMap: null, quarantinedDates: [], officialFilesRead: 0, message: '',
      })),
    };
    const coverage = await runGuidedAction('CHECK_PRICE_COVERAGE', row({ eventPriceWindow: window('MISSING_LATER_QUOTATION') }),
      { api, expectedDatabasePath: 'db' });
    expect(coverage.text).toContain('Last quotation before the ex-date: 2026-12-10 (close 92).');
    expect(coverage.text).toContain('No verified quotation on or after the ex-date was found.');
    expect(coverage.text).toContain('out of date and is not used');
    // Unverified identity: the answer names the same nearest bar as the title and never denies it.
    const unverified = await runGuidedAction('CHECK_PRICE_COVERAGE', row({ eventPriceWindow: window('MISSING_IDENTIFICATION_EVIDENCE', {
      previous: null, observedCoverage: { latestBefore: '2026-12-10', earliestAfter: null, needsEarlier: false, needsLater: true } }) }),
      { api, expectedDatabasePath: 'db' });
    expect(unverified.text).toContain('Nearest local bar before the ex-date: 2026-12-10 (not a verified price).');
    expect(unverified.text).toContain('No local bar on or after the ex-date was found.');
    expect(unverified.text).not.toContain('No quotation');
    const disputed = await runGuidedAction('VIEW_DISPUTED_DATES', row({ symbol: 'TIL' }), { api, expectedDatabasePath: 'db' });
    expect(api.previewCorporateActionMixedHistory).toHaveBeenCalledExactlyOnceWith({ expectedDatabasePath: 'db', exchange: 'BSE', symbol: 'TIL' });
    expect(disputed.text).toContain('2 dates differ');
    expect(disputed.text).toContain('2026-04-16 · disputed · no official quotation');
    expect(disputed.text).toContain('2026-04-17 · proven, use TIL');
    expect(disputed.text).toContain('Nothing was changed.');
  });

  it('official evidence is shown from what is already held, and history only navigates', async () => {
    const text = officialEvidenceText(row({ latestEvidenceSourceLocator: 'bse corporate actions feed' }));
    expect(text).toContain('Official purpose: Bonus 1:1');
    expect(text).toContain('Where it was captured: bse corporate actions feed');
    const onOpenHistory = vi.fn();
    await runGuidedAction('OPEN_HISTORY', row(), { api: {}, expectedDatabasePath: 'db', onOpenHistory });
    expect(onOpenHistory).toHaveBeenCalledOnce();
    // A missing backend method is reported, not thrown.
    expect((await runGuidedAction('RETRY_REFRESH', row(), { api: {}, expectedDatabasePath: 'db' })).text).toContain('not available');
  });
});

describe('CA-07C daily update and recovery', () => {
  const base: DailyUpdateInput = {
    quotation: { state: 'DONE', detail: '21 December 2026' },
    officialSources: [{ exchange: 'NSE', state: 'DONE' }, { exchange: 'BSE', state: 'FAILED', detail: 'source unavailable' }],
    validation: { state: 'DONE', total: 40, reused: 38, checkedAgain: 2, couldNotCheck: 0 },
    adjustedFiles: { state: 'DONE', written: 2, fresh: 1800, blocked: 1, failed: 0 },
    fetchRange: { from: '2026-09-22', to: '2026-12-21' },
    outstandingEvents: 120, readyEvents: 0, olderReadyEvents: 0, otherExchangeReadyEvents: 0,
  };

  it('with nothing eligible it ends with a clear summary and no confirmation', () => {
    const summary = summarizeDailyUpdate(base);
    expect(summary.needsConfirmation).toBe(false);
    expect(summary.beforeConfirmation).toEqual([]);
    expect(summary.headline).toBe('Update finished with gaps. Nothing is ready to approve and nothing was approved.');
    expect(summary.lines).toEqual([
      'Quotations: done · 21 December 2026',
      'Official source NSE: done',
      'Official source BSE: failed · source unavailable',
      'Validation: done · 40 checked in all, 38 reused, 2 checked again, 0 could not be checked',
      'Adjusted files: done · 2 written, 1800 already current, 1 blocked, 0 failed',
      'Fetch range 2026-09-22 to 2026-12-21. The whole outstanding queue holds 120 events, including dates outside that range.',
    ]);
    const clean = summarizeDailyUpdate({ ...base, officialSources: [{ exchange: 'NSE', state: 'DONE' }] });
    expect(clean.headline).toBe('Update finished. Nothing is ready to approve and nothing was approved.');
  });

  it('with eligible events it shows older and other-exchange events before any confirmation', () => {
    const summary = summarizeDailyUpdate({ ...base, readyEvents: 3, olderReadyEvents: 1, otherExchangeReadyEvents: 2 });
    expect(summary.needsConfirmation).toBe(true);
    expect(summary.headline).toBe('3 events are ready for your review. Nothing was approved.');
    expect(summary.beforeConfirmation).toEqual(['1 ready event is older than the fetch range.', '2 ready events are on another exchange.']);
  });

  it('keeps the combined shortcut switched off', () => {
    expect(COMBINED_UPDATE_SHORTCUT_ENABLED).toBe(false);
  });

  it('after a lost reply it accounts for the exact ids in the original database first', () => {
    const sent = { sentImportIds: [1, 2, 3], reviewedDatabasePath: 'E:\\TA\\db', activeDatabasePath: 'e:/ta/db' };
    const all = reconcileLostResponse({ ...sent, freshRows: [1, 2, 3].map(id => ({ id, approvedCorporateActionId: 100 + id })) });
    expect(all.state).toBe('ALL_SAVED');
    expect(all.message).toContain('Do not approve them again');
    const part = reconcileLostResponse({ ...sent, freshRows: [
      { id: 1, approvedCorporateActionId: 101 }, { id: 2, approvedCorporateActionId: null }, { id: 3, approvedCorporateActionId: null }] });
    expect(part).toMatchObject({ state: 'PARTLY_SAVED', savedIds: [1], notSavedIds: [2, 3], mayOfferFurtherApproval: true });
    const none = reconcileLostResponse({ ...sent, freshRows: [1, 2, 3].map(id => ({ id, approvedCorporateActionId: null })) });
    expect(none.state).toBe('NONE_SAVED');
    // A missing id, an unreadable read or another database never offers approval.
    expect(reconcileLostResponse({ ...sent, freshRows: [{ id: 1, approvedCorporateActionId: 101 }] }))
      .toMatchObject({ state: 'CANNOT_RECONCILE', missingIds: [2, 3], mayOfferFurtherApproval: false });
    expect(reconcileLostResponse({ ...sent, freshRows: null }).mayOfferFurtherApproval).toBe(false);
    expect(reconcileLostResponse({ ...sent, activeDatabasePath: 'E:/other', freshRows: [] }))
      .toMatchObject({ state: 'DATABASE_CHANGED', mayOfferFurtherApproval: false });
    expect(reconcileLostResponse({ ...sent, activeDatabasePath: null, freshRows: [] }).state).toBe('DATABASE_CHANGED');
  });
});
