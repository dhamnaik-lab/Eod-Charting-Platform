import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type {
  CorporateActionImportRow, CorporateActionRightsApproval, CorporateActionRightsTermsPreview, CorporateActionScanResultRow,
} from '@/types/desktop';
import { officialImportUserStatus } from '../corporateActionBulkApproval';
import { formatCorporateActionDescription, getCorporateActionNormalApprovalState } from '../corporateActionValidation';
import { pendingPresentation, summarizeCaPendingByType } from '../legacy/corporateActionAllTypeReadinessSummary';
import { prepareCorporateActionPendingImports } from '../legacy/corporateActionImportOperations';
import { deferredCorporateActionReason, isLaterCorporateAction } from '../legacy/corporateActionLater';
import { evaluateOfficialCorporateActionRowReadiness } from '../legacy/corporateActionOfficialReadiness';
import { classicDetailsEvent, groupClassicActionRows, isClassicIssue } from '../workspace/corporateActionClassicModel';
import { ClassicApprovalReview } from '../workspace/CorporateActionClassicWorkspace';
import { classicSelection } from '../workspace/corporateActionClassicModel';
import { guidedException } from '../workspace/guidedException';
import { ImportDecisionDetails } from '../workspace/importDecision';
import { RightsApprovalDetails, RightsCompletionPanel, RightsTermsForm } from '../workspace/RightsCompletionPanel';
import {
  EMPTY_RIGHTS_FORM, rightsEntryProblems, rightsFormFrom, rightsResultLines, rightsTermsInput,
} from '../workspace/rightsCompletion';

// Synthetic values only.
const approval = (changes: Partial<CorporateActionRightsApproval> = {}): CorporateActionRightsApproval => ({
  rulesVersion: 'CA_RIGHTS_APPROVAL_V1', ready: true, status: 'READY', identityBasis: 'CONSISTENT',
  explanation: 'Consistent with local records, not formally proven.', nextAction: 'Review the factor, then approve it in Approve Ready.',
  companyChecks: [{ code: 'ONE_ISIN', passed: true, detail: 'Only one ISIN is on record for this symbol.' }],
  calculation: { cumPrice: 100, cumPriceDate: '2025-01-09', issuePrice: 60, newShares: 3, heldShares: 10,
    terp: 90.7692307, priceFactor: 0.907692307, formula: '(10 × 100 + 3 × 60) ÷ (10 + 3) = 90.7692; price factor 0.907692' },
  exDateOpen: 92, exBarDate: '2025-01-10', priceDifferencePercent: 1.36, agreesWithExDatePrice: true, ...changes,
});
const held = (status: CorporateActionRightsApproval['status'], explanation = 'Why it waits.') =>
  approval({ ready: false, status, identityBasis: 'UNCONFIRMED', explanation, nextAction: 'What to do.' });

const row = (changes: Partial<CorporateActionImportRow> = {}): CorporateActionImportRow => ({
  id: 7, exchange: 'NSE', source: 'NSE_API', sourceFile: null, symbol: 'FIXCO', isin: 'INE000A01011', bseScripCode: null,
  companyName: 'FIXCO LIMITED', purposeRaw: 'Rights 3:10 @ Premium Rs 50/-', exDate: '2025-01-10', recordDate: null,
  actionType: 'RIGHTS', ratioNum: 3, ratioDen: 10, oldFaceValue: null, newFaceValue: null, cashAmount: 60, factor: null,
  priceFactor: null, parseStatus: 'PARSED', reviewStatus: 'PENDING', message: null, approvedCorporateActionId: null,
  importedAt: '2025-01-11', approvedAt: null, evidenceCount: 2, evidenceSources: ['NSE_API'], latestEvidenceCapturedAt: null,
  latestEvidenceSourceLocator: null, latestEvidenceNote: null, ...changes,
});
const scan: CorporateActionScanResultRow = {
  id: 1, scanRunId: 1, corporateActionImportId: 7, corporateActionId: null, symbol: 'FIXCO', exchange: 'NSE', scanStatus: 'REVIEW',
  prevTradeDate: '2025-01-09', exTradeDate: '2025-01-10', prevClose: 100, exOpen: 92, exClose: 91, expectedFactor: null,
  actualOpenFactor: null, actualCloseFactor: null, confidence: null, message: null, scannedAt: '2025-02-01',
};
const known: CorporateActionRightsTermsPreview['known'] = {
  newShares: 3, heldShares: 10, premium: 50, faceValue: 10, faceValueSource: 'list.csv (2026-12-01)', issuePrice: 60, priceSupported: true,
};
const preview = (changes: Partial<CorporateActionRightsTermsPreview> = {}): CorporateActionRightsTermsPreview => ({
  importId: 7, known, issuePrice: 60, typed: [], needsDocument: false, needsRatioConfirmation: false, needsCompanyConfirmation: false,
  problems: [], approval: approval(), ...changes,
});
const saved = { evidenceId: 41, savedAt: '2026-12-24T10:00:00Z', terms: {
  newShares: 3, heldShares: 10, premium: 50, faceValue: 10, faceValueSource: null, issuePrice: 60, typed: ['FACE_VALUE'],
  document: { name: 'Letter of offer', date: '2025-01-02' }, ratioReason: null, company: null,
} };
const TODAY = '2026-12-24';

describe('a rights notice and the Ready list', () => {
  const ready = (r: CorporateActionImportRow) => evaluateOfficialCorporateActionRowReadiness(r, {
    officialPreparationComplete: true, officialPreparationErrors: {}, latestScanByImportId: new Map([[7, scan]]),
    dividendPreparedImportIds: new Set(), officialDividendPreparedScopeDispositionByImportId: new Map(), today: TODAY,
  });

  it('is Ready only when the backend says so', () => {
    expect(ready(row({ rightsApproval: approval() }))).toBe(true);
    expect(ready(row())).toBe(false);
    expect(ready(row({ rightsApproval: held('COMPANY_UNCONFIRMED') }))).toBe(false);
    expect(ready(row({ rightsApproval: approval(), rightsSetAside: { reason: 'No document', at: '' } }))).toBe(false);
    // An older ISIN mark is settled by the live answer; a missing match is not.
    expect(ready(row({ rightsApproval: approval(), reviewStatus: 'PENDING_ISIN_MISMATCH' }))).toBe(true);
    expect(ready(row({ rightsApproval: approval(), reviewStatus: 'UNRESOLVED' }))).toBe(false);
    expect(getCorporateActionNormalApprovalState(row({ rightsApproval: approval() }), null, TODAY)).toBe('WAITING FOR EOD DATA');
  });

  it('says in the Status column what it waits for', () => {
    const status = (r: CorporateActionImportRow) => officialImportUserStatus(r, scan, undefined, true, true);
    expect(status(row({ rightsApproval: held('COMPANY_UNCONFIRMED') }))).toBe('Waiting for you to confirm the company');
    expect(status(row({ rightsApproval: held('PRICES_MISSING') }))).toBe('Waiting for EOD Data');
    expect(status(row())).toBe('Could not check');
    expect(status(row({ rightsApproval: approval() }))).toBe('Ready to approve');
    // Deferred notices: an invitation only where the form can help.
    const incomplete = { cashAmount: null };
    expect(deferredCorporateActionReason(row(incomplete))).toContain('Open Details to complete this notice');
    for (const refused of [row({ ...incomplete, purposeRaw: 'Rights 3:7 With 6 Warrants For 50 Equity Shares' }),
      row({ ...incomplete, purposeRaw: 'Rights 9:77 Partly Paid', rightsApproval: held('NOT_SUPPORTED') })]) {
      expect(deferredCorporateActionReason(refused)).toBe('Rights: this kind of notice cannot be completed here and stays on hold');
    }
  });

  it('leaves the work list when it is set aside', () => {
    const aside = row({ rightsSetAside: { reason: 'No letter of offer', at: '2026-12-24' } });
    expect(isLaterCorporateAction(aside)).toBe(true);
    expect(pendingPresentation(aside)).toBe('setaside');
    expect(pendingPresentation({ ...aside, rightsSetAside: undefined })).toBe('ordinary');
    expect(summarizeCaPendingByType([aside], new Set([7])).totals).toMatchObject({ pending: 1, ready: 0, blocked: 0, later: 1 });
    const [event] = groupClassicActionRows([{ record: aside, ready: false, status: 'No official proof', category: 'setaside', terms: '' }]);
    expect(event.category).toBe('setaside');
    expect(isClassicIssue(event)).toBe(false);
  });

  it('shows the terms and the factor that would be approved', () => {
    expect(formatCorporateActionDescription(row())).toBe('Rights 3 new for every 10 held at Rs 60');
    expect(formatCorporateActionDescription(row({ cashAmount: null }))).toBe('Rights 3:10 @ Premium Rs 50/-');
    const record = row({ rightsApproval: approval(), rightsSavedTerms: saved });
    const events = groupClassicActionRows([{ record, ready: true, status: 'Ready', category: 'ready', terms: 'Rights' }]);
    const html = renderToStaticMarkup(<ClassicApprovalReview database="db" review={classicSelection(events, [7], null)!} evidence={() => ''} />);
    expect(html).toContain('Price factor 0.907692');
    expect(html).toContain('not formally proven');
    expect(html).toContain('Source Letter of offer (2025-01-02)');
  });

  it('is judged by an exact read even when its saved price check is reused', async () => {
    const listed = row();
    const api = {
      listCorporateActionImports: vi.fn().mockResolvedValueOnce([listed]).mockResolvedValueOnce([]),
      listCorporateActionImportResolutionHints: vi.fn(async () => ({ requested: 0, hints: [], message: '' })),
      quickResolveCorporateActionImport: vi.fn(), autoApproveCorporateActionImports: vi.fn(), getSetting: vi.fn(),
      runCorporateActionScan: vi.fn(),
      planCorporateActionValidation: vi.fn(async () => ({ rulesVersion: 'v', requested: 1, reuse: [7], recompute: [], reused: 1,
        recomputed: 0, blocked: 0, failed: 0, fullRecheck: false })),
      recordCorporateActionValidationCheckpoints: vi.fn(),
      listCorporateActionScanResults: vi.fn(async () => ({ scanRun: null, results: [scan] })),
      getCorporateActionImportsByIds: vi.fn(async () => [row({ rightsApproval: approval() })]),
    };
    const result = await prepareCorporateActionPendingImports({ api: api as never, expectedDatabasePath: 'E:/db',
      explicitApprovalOnly: true, validationReuse: 'incremental' });
    expect(api.runCorporateActionScan).not.toHaveBeenCalled();
    expect(api.getCorporateActionImportsByIds).toHaveBeenCalledExactlyOnceWith({ importIds: [7], expectedDatabasePath: 'E:/db' });
    expect(result.rows[0].rightsApproval?.ready).toBe(true);
    // A failed read blocks the notice instead of leaving an old answer.
    api.listCorporateActionImports.mockReset().mockResolvedValueOnce([listed]).mockResolvedValueOnce([]);
    api.getCorporateActionImportsByIds.mockRejectedValueOnce(new Error('read failed'));
    const failed = await prepareCorporateActionPendingImports({ api: api as never, expectedDatabasePath: 'E:/db',
      explicitApprovalOnly: true, validationReuse: 'incremental' });
    expect(failed.errors).toEqual([{ importId: 7, stage: 'validating', message: 'read failed' }]);
  });
});

describe('Details after a save', () => {
  const events = (first: 'later' | 'ready') => groupClassicActionRows([
    { record: row(), ready: first === 'ready', status: '', category: first, terms: '' },
    { record: row({ id: 8, symbol: 'OTHER' }), ready: false, status: '', category: 'later', terms: '' }]);
  const shown = (first: 'later' | 'ready', chosen: number | null) => {
    const all = events(first);
    return classicDetailsEvent(all.filter(event => event.category === 'later'), all, chosen, true)?.key;
  };

  it('stays on the notice that moved to Ready', () => {
    expect(shown('later', null)).toBe(7);
    expect(shown('ready', 7)).toBe(7);
  });

  it('chooses the notice shown first as soon as the owner works in Details', () => {
    // Without a choice, the save would show the next notice in the list, or none.
    expect(shown('ready', null)).toBe(8);
    const workspace = readFileSync('src/plugins/india-ca/corporateActions/workspace/CorporateActionClassicWorkspace.tsx', 'utf8');
    expect(workspace).toContain('const details = focused ? <div onClickCapture={() => setFocusedId(focused.key)}>');
  });
});

describe('Complete this notice', () => {
  it('starts with what is known, or with the saved terms', () => {
    expect(rightsFormFrom(known)).toMatchObject({ newShares: '3', heldShares: '10', premium: '50', faceValue: '10', issuePrice: '' });
    expect(rightsFormFrom({ ...known, faceValue: null })).toMatchObject({ faceValue: '', issuePrice: '60' });
    expect(rightsFormFrom({ ...known, newShares: null, heldShares: null, premium: null, faceValue: null, issuePrice: null }))
      .toEqual(EMPTY_RIGHTS_FORM);
    expect(rightsFormFrom(known, saved)).toMatchObject({ documentName: 'Letter of offer', documentDate: '2025-01-02' });
  });

  it('sends numbers and refuses text that only looks like one', () => {
    const form = { ...EMPTY_RIGHTS_FORM, newShares: ' 3 ', heldShares: '10', issuePrice: '48.25', documentName: ' NSE circular ' };
    const decision = { reviewFingerprint: 'abc' } as CorporateActionImportRow['decision'];
    expect(rightsTermsInput(row({ decision }), form, 'E:/db')).toMatchObject({ importId: 7, newShares: 3, heldShares: 10,
      issuePrice: 48.25, premium: null, documentName: 'NSE circular', documentDate: null, reviewFingerprint: 'abc' });
    expect(rightsEntryProblems(form)).toEqual([]);
    expect(rightsEntryProblems({ ...form, issuePrice: '1,250', premium: 'Rs 10' })).toHaveLength(2);
    expect(rightsTermsInput(row(), { ...form, issuePrice: '1,250' }, 'E:/db').issuePrice).toBeNull();
  });

  it('shows the result before saving', () => {
    expect(rightsResultLines(approval())).toEqual([
      'Price before the ex-date: Rs 100 (close of 2025-01-09)',
      'Calculated price after rights: Rs 90.77',
      'Factor: earlier prices × 0.907692',
      'The ex-date opened at Rs 92 (2025-01-10), 1.4% above the calculated price. This agrees.',
    ]);
    expect(rightsResultLines(approval({ calculation: null }))[0]).toContain('No calculated price');
  });

  const form = (p: CorporateActionRightsTermsPreview | null, checking = false, entryProblems: string[] = []) =>
    renderToStaticMarkup(<RightsTermsForm form={rightsFormFrom(known)} preview={p} entryProblems={entryProblems} checking={checking}
      busy={false} onChange={() => undefined} onSave={() => undefined} onClose={() => undefined} />);
  const saveDisabled = (html: string) => /<button type="submit" disabled="">/.test(html);

  it('allows Save only for checked entries without problems', () => {
    expect(saveDisabled(form(preview()))).toBe(false);
    expect(saveDisabled(form(null))).toBe(true);
    expect(saveDisabled(form(preview(), true))).toBe(true);
    expect(saveDisabled(form(preview({ problems: ['Enter where you found it.'] })))).toBe(true);
    expect(saveDisabled(form(preview(), false, ['Premium must be a number.']))).toBe(true);
    expect(form(preview())).toContain('Saving does not approve anything.');
  });

  it('asks for the document, the ratio and the company only when needed', () => {
    const plain = form(preview());
    expect(plain).not.toContain('(required)');
    expect(plain).not.toContain('I confirm this');
    const asked = form(preview({ needsDocument: true, needsRatioConfirmation: true, needsCompanyConfirmation: true,
      approval: approval({ ...held('COMPANY_UNCONFIRMED'), companyChecks: [{ code: 'ONE_ISIN', passed: false, detail: 'More than one ISIN.' }] }) }));
    expect(asked).toContain('Document name or link (required)');
    expect(asked).toContain('3 new shares for every 10 held');
    expect(asked).toContain('More than one ISIN.');
    expect(asked).toContain('I confirm this company because');
  });

  const panel = (r: CorporateActionImportRow) => renderToStaticMarkup(<RightsCompletionPanel row={r} expectedDatabasePath="E:/db"
    api={{ previewCorporateActionRightsTerms: vi.fn(), saveCorporateActionRightsTerms: vi.fn(), getCorporateActionImportsByIds: vi.fn() }} />);

  it('offers the steps that fit the notice', () => {
    const open = panel(row({ cashAmount: null }));
    expect(open).toContain('Complete this notice</button>');
    expect(open).toContain('No official proof available</button>');
    expect(open).not.toContain('Undo last save');
    const withTerms = panel(row({ rightsSavedTerms: saved }));
    expect(withTerms).toContain('Undo last save');
    expect(withTerms).toContain('3 new for every 10 held at Rs 60 · Letter of offer (2025-01-02)');
    const mixed = panel(row({ rightsApproval: held('NOT_SUPPORTED') }));
    expect(mixed).not.toContain('Complete this notice</button>');
    expect(mixed).toContain('No official proof available</button>');
    const aside = panel(row({ rightsSetAside: { reason: 'No letter of offer', at: '' } }));
    expect(aside).toContain('No letter of offer');
    expect(aside).toContain('Reopen</button>');
    expect(aside).not.toContain('Complete this notice</button>');
  });

  it('appears in Details for an open rights notice only', () => {
    const details = (r: CorporateActionImportRow) => renderToStaticMarkup(
      <ImportDecisionDetails row={r} ready={false} guided={{ api: {}, expectedDatabasePath: 'E:/db' }} />);
    expect(details(row())).toContain('aria-label="Complete this rights notice"');
    expect(details(row({ actionType: 'SPLIT' }))).not.toContain('Complete this rights notice');
    expect(details(row({ approvedCorporateActionId: 3, reviewStatus: 'APPROVED' }))).not.toContain('Complete this rights notice');
    // Without the write handlers (reports, older builds) there is no form.
    expect(renderToStaticMarkup(<ImportDecisionDetails row={row()} ready={false} />)).not.toContain('Complete this rights notice');
  });

  it('explains the hold in one sentence', () => {
    expect(guidedException(row({ rightsApproval: held('COMPANY_UNCONFIRMED', 'The symbol changed.') }))).toMatchObject({
      situation: 'RIGHTS_COMPANY', title: 'Confirm that this notice belongs to FIXCO.', blocker: 'The symbol changed.' });
    expect(guidedException(row({ rightsApproval: held('PRICES_MISSING') })).actions[0]).toBe('CHECK_PRICE_COVERAGE');
    expect(guidedException(row({ rightsApproval: approval() })).blocker).toBeNull();
    expect(guidedException(row({ rightsSetAside: { reason: 'No letter of offer', at: '' } })).situation).toBe('SET_ASIDE');
    const html = renderToStaticMarkup(<RightsApprovalDetails row={row({ rightsApproval: held('COMPANY_UNCONFIRMED') })} />);
    expect(html).toContain('On hold · Company not confirmed');
  });
});

describe('rights completion wiring', () => {
  const read = (path: string) => readFileSync(path, 'utf8');
  const commands = ['preview_corporate_action_rights_terms', 'save_corporate_action_rights_terms',
    'undo_corporate_action_rights_terms', 'set_corporate_action_rights_aside'];

  it('reaches every backend command through the platform bridge', () => {
    const bridge = read('src/platform/tauriDesktop.ts');
    const registered = read('src-tauri-shell/src/india_plugins/legacy_ca_commands.rs');
    for (const command of commands) {
      expect(bridge).toContain(`tauriInvoke('${command}', { input })`);
      expect(registered).toContain(`corporate_action_imports_rights_completion::${command},`);
    }
  });

  it('takes the price-store permit before any write and keeps approval out', () => {
    const rust = read('src-tauri-shell/src/database/corporate_action_imports/rights_completion.rs');
    const write = rust.slice(rust.indexOf('fn write_and_read_back('), rust.indexOf('pub async fn preview_corporate_action_rights_terms('));
    expect(write.indexOf('try_acquire_corporate_action_manual_operation()')).toBeGreaterThan(-1);
    expect(write.indexOf('resolve_reviewed_corporate_action_database(')).toBeGreaterThan(write.indexOf('try_acquire_corporate_action_manual_operation()'));
    expect(write).toContain('run_connection_transaction(');
    expect(rust).not.toContain('mark_import_approved');
    expect(rust).not.toContain('approve_corporate_action_import');
    const host = read('src/plugins/india-ca/components/CorporateActionHostDialog.tsx');
    expect(host).toContain('onRightsChanged: recheckRightsNotice');
  });
});
