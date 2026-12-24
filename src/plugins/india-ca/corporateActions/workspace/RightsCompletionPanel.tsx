// Rights self-service: "Complete this notice" in Details. The owner fills in
// what the application could not find, sees the result, and saves it. Nothing
// here approves: approval stays in Approve Ready.
import { useEffect, useRef, useState } from 'react';
import type { DesktopApi } from '@/platform';
import type { CorporateActionImportRow, CorporateActionRightsTermsPreview } from '@/types/desktop';
import {
  openedRightsForm, rightsCanBeCompleted, rightsEntryProblems, rightsIdentityText, rightsPriceIsWrong,
  rightsResultLines, rightsTermsInput, type RightsDrafts, type RightsForm,
} from './rightsCompletion';

export type RightsCompletionApi = Partial<Pick<DesktopApi,
  'getCorporateActionImportsByIds' | 'previewCorporateActionRightsTerms' | 'saveCorporateActionRightsTerms'
  | 'undoCorporateActionRightsTerms' | 'setCorporateActionRightsAside'>>;

const PREVIEW_DELAY_MS = 350;

export function RightsTermsForm({ form, preview, entryProblems, checking, busy, onChange, onSave, onClose }: {
  form: RightsForm;
  preview: CorporateActionRightsTermsPreview | null;
  entryProblems: readonly string[];
  /** The result shown is for older entries. */
  checking: boolean;
  busy: boolean;
  onChange: (key: keyof RightsForm, value: string) => void;
  onSave: () => void;
  onClose: () => void;
}) {
  const field = (key: keyof RightsForm, label: string, options: { type?: string; hint?: string; placeholder?: string } = {}) =>
    <label className="ca-rights-field">
      <span>{label}</span>
      <input type={options.type ?? 'text'} inputMode={options.type ? undefined : 'text'} value={form[key]} disabled={busy}
        placeholder={options.placeholder} onChange={event => onChange(key, event.target.value)} />
      {options.hint && <small>{options.hint}</small>}
    </label>;
  const known = preview?.known;
  const problems = [...entryProblems, ...(preview?.problems ?? [])];
  const openChecks = preview?.approval?.companyChecks.filter(check => !check.passed) ?? [];
  const canSave = !busy && !checking && preview != null && problems.length === 0;
  return <form className="ca-rights-form" aria-label="Complete this notice"
    onSubmit={event => { event.preventDefault(); if (canSave) onSave(); }}>
    <div className="ca-rights-ratio">
      {field('newShares', 'New shares')}
      <span>for every</span>
      {field('heldShares', 'Shares held')}
    </div>
    {field('premium', 'Premium (Rs)', { hint: known?.premium != null ? 'From the notice' : undefined })}
    {field('faceValue', 'Face value on the ex-date (Rs)', {
      hint: known?.faceValue != null ? `Rs ${known.faceValue} from ${known.faceValueSource ?? 'the notice'}` : 'Not found by the application',
    })}
    {field('issuePrice', 'Full issue price (Rs)', {
      placeholder: preview?.issuePrice != null ? String(preview.issuePrice) : undefined,
      hint: 'Leave empty to use face value plus premium',
    })}
    {field('documentName', `Document name or link${preview?.needsDocument ? ' (required)' : ''}`)}
    {field('documentDate', `Document date${preview?.needsDocument ? ' (required)' : ''}`, { type: 'date' })}
    {preview?.needsRatioConfirmation && <>
      <p>Check the direction: {form.newShares} new shares for every {form.heldShares} held.</p>
      {field('ratioReason', 'I confirm this ratio because')}
    </>}
    {preview?.needsCompanyConfirmation && <>
      <p>The application is not sure that this notice belongs to this company:</p>
      <ul>{openChecks.map(check => <li key={check.code}>{check.detail}</li>)}</ul>
      {field('companyReason', 'I confirm this company because')}
    </>}
    {preview?.approval && (rightsPriceIsWrong(problems)
      ? <p>The result appears when the issue price is correct.</p>
      : <div role="group" aria-label="Result of these terms">
        <strong>Result of these terms</strong>
        {rightsResultLines(preview.approval).map(line => <p key={line}>{line}</p>)}
        {problems.length === 0 && <p>{preview.approval.ready
          ? 'After saving, the notice can go to Ready.'
          : `After saving, the notice stays on hold: ${preview.approval.explanation}`}</p>}
      </div>)}
    {problems.length > 0 && <ul aria-label="Still needed">{problems.map(problem => <li key={problem}>{problem}</li>)}</ul>}
    <div className="ca-guided-actions">
      <button type="submit" disabled={!canSave}>{checking ? 'Checking…' : 'Save terms'}</button>
      <button type="button" disabled={busy} onClick={onClose}>Close</button>
    </div>
    <p>Saving does not approve anything.</p>
  </form>;
}

function SavedTerms({ row }: { row: CorporateActionImportRow }) {
  const saved = row.rightsSavedTerms;
  if (!saved) return null;
  const { terms } = saved;
  return <div role="group" aria-label="Terms you saved">
    <strong>Terms you saved</strong>
    <p>{terms.newShares} new for every {terms.heldShares} held at Rs {terms.issuePrice}
      {terms.document && ` · ${terms.document.name} (${terms.document.date})`}</p>
    {terms.ratioReason && <p>Ratio confirmed: {terms.ratioReason}</p>}
    {terms.company && <p>Company confirmed: {terms.company.reason}</p>}
  </div>;
}

export function RightsCompletionPanel({ row, api, expectedDatabasePath, busy = false, drafts, onRowRefreshed, onChanged }: {
  row: CorporateActionImportRow;
  api: RightsCompletionApi | null | undefined;
  expectedDatabasePath: string;
  busy?: boolean;
  /** Where unsaved entries are kept while this panel is rebuilt. */
  drafts?: RightsDrafts;
  onRowRefreshed?: (row: CorporateActionImportRow) => void;
  /** After a save, undo, set-aside or reopen: check this one notice again. */
  onChanged?: (row: CorporateActionImportRow, message: string) => Promise<void> | void;
}) {
  const draftKey = `${expectedDatabasePath}:${row.id}`;
  const [form, setForm] = useState<RightsForm | null>(() => drafts?.get(draftKey)?.form ?? null);
  const [preview, setPreview] = useState<CorporateActionRightsTermsPreview | null>(null);
  const [checking, setChecking] = useState(false);
  const [asideReason, setAsideReason] = useState<string | null>(() => drafts?.get(draftKey)?.asideReason ?? null);
  const [running, setRunning] = useState(false);
  const [message, setMessage] = useState('');
  const latest = useRef(0);
  const live = useRef(true);
  const messageRef = useRef<HTMLDivElement>(null);
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);
  useEffect(() => {
    if (form || asideReason) drafts?.set(draftKey, { form, asideReason });
    else drafts?.delete(draftKey);
  }, [drafts, draftKey, form, asideReason]);
  // The form closes on Save, so the confirmation can end up outside the visible part of Details.
  useEffect(() => { if (message) messageRef.current?.scrollIntoView({ block: 'nearest' }); }, [message]);

  const say = (error: unknown) => setMessage(error instanceof Error ? error.message : String(error));
  const available = Boolean(api?.previewCorporateActionRightsTerms && api.saveCorporateActionRightsTerms
    && api.getCorporateActionImportsByIds && expectedDatabasePath.trim());

  // Check the entries a moment after the last change; only the newest answer counts.
  useEffect(() => {
    if (!form || !api?.previewCorporateActionRightsTerms) return;
    const request = ++latest.current;
    setChecking(true);
    const timer = window.setTimeout(() => {
      api.previewCorporateActionRightsTerms!(rightsTermsInput(row, form, expectedDatabasePath))
        .then(result => { if (live.current && latest.current === request) { setPreview(result); setChecking(false); } })
        .catch(error => { if (live.current && latest.current === request) { setPreview(null); setChecking(false); say(error); } });
    }, PREVIEW_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [form, api, expectedDatabasePath, row]);

  const run = async (work: () => Promise<void>) => {
    if (running) return;
    setRunning(true);
    setMessage('');
    try { await work(); } catch (error) { if (live.current) say(error); } finally { if (live.current) setRunning(false); }
  };
  const open = () => run(async () => {
    // Read the notice again, so the form starts from what is stored now.
    const [fresh] = await api!.getCorporateActionImportsByIds!({ importIds: [row.id], expectedDatabasePath });
    if (!fresh) throw new Error('This notice could not be read. Run Load & Validate.');
    if (!rightsCanBeCompleted(fresh)) {
      // A list read does not know this yet: say why instead of asking for terms in vain.
      onRowRefreshed?.(fresh);
      setMessage([fresh.rightsApproval?.explanation, fresh.rightsApproval?.nextAction].filter(Boolean).join(' '));
      return;
    }
    const opened = await openedRightsForm(input => api!.previewCorporateActionRightsTerms!(input), fresh, expectedDatabasePath);
    if (!live.current) return;
    onRowRefreshed?.(fresh);
    setPreview(opened.preview);
    setForm(opened.form);
  });
  const finish = async (updated: CorporateActionImportRow, done: string) => {
    setForm(null);
    setPreview(null);
    setAsideReason(null);
    onRowRefreshed?.(updated);
    const text = [done, updated.rightsApproval?.explanation, updated.rightsApproval?.nextAction].filter(Boolean).join(' ');
    setMessage(text);
    try {
      await onChanged?.(updated, text);
    } catch (error) {
      // The change itself is stored; only the new price check is missing.
      if (live.current) setMessage(`${text} The price check did not finish, so run Load & Validate. ${error instanceof Error ? error.message : String(error)}`);
    }
  };
  const save = () => run(async () => {
    if (!form) return;
    await finish(await api!.saveCorporateActionRightsTerms!(rightsTermsInput(row, form, expectedDatabasePath)), 'Terms saved, not approved.');
  });
  const undo = () => run(async () => {
    const evidenceId = row.rightsSavedTerms?.evidenceId;
    if (evidenceId == null || !api?.undoCorporateActionRightsTerms) return;
    await finish(await api.undoCorporateActionRightsTerms({ expectedDatabasePath, importId: row.id, evidenceId }), 'The last saved terms were taken back.');
  });
  const setAside = (value: boolean) => run(async () => {
    if (!api?.setCorporateActionRightsAside) return;
    await finish(await api.setCorporateActionRightsAside({
      expectedDatabasePath, importId: row.id, setAside: value, reason: value ? asideReason?.trim() || null : null,
    }), value ? 'Set aside. Find it again under No proof.' : 'Reopened.');
  });

  const locked = busy || running;
  const aside = row.rightsSetAside;
  return <section aria-label="Complete this rights notice" className="ca-rights-completion">
    {aside && <p>Set aside, no official proof available: {aside.reason}</p>}
    {!form && <SavedTerms row={row} />}
    {!available ? <p>Completing a notice is not available in this build. Rebuild the desktop app.</p>
      : form ? <RightsTermsForm form={form} preview={preview} entryProblems={rightsEntryProblems(form)} checking={checking} busy={locked}
        onChange={(key, value) => setForm(old => old && { ...old, [key]: value })} onSave={() => void save()} onClose={() => { latest.current += 1; setForm(null); }} />
      : aside ? <button type="button" disabled={locked} onClick={() => void setAside(false)}>Reopen</button>
      : <div className="ca-guided-actions">
        {rightsCanBeCompleted(row) && <button type="button" disabled={locked} onClick={() => void open()}>
          {row.rightsSavedTerms ? 'Change the saved terms' : 'Complete this notice'}</button>}
        {row.rightsSavedTerms && <button type="button" disabled={locked} onClick={() => void undo()}>Undo last save</button>}
        {asideReason == null && <button type="button" disabled={locked} onClick={() => setAsideReason('')}>No official proof available</button>}
      </div>}
    {!form && !aside && asideReason != null && <div className="ca-rights-form">
      <label className="ca-rights-field"><span>Why is there no official proof?</span>
        <input type="text" value={asideReason} disabled={locked} onChange={event => setAsideReason(event.target.value)} />
        <small>At least 10 characters. The notice leaves the work list and can be reopened.</small></label>
      <div className="ca-guided-actions">
        <button type="button" disabled={locked || asideReason.trim().length < 10} onClick={() => void setAside(true)}>Set aside</button>
        <button type="button" disabled={locked} onClick={() => setAsideReason(null)}>Cancel</button>
      </div>
    </div>}
    {message && <div ref={messageRef} role="status" aria-live="polite">{message}</div>}
  </section>;
}

/** Where the notice stands, on an exact read. Explains; approves nothing. */
export function RightsApprovalDetails({ row }: { row: CorporateActionImportRow }) {
  const approval = row.rightsApproval;
  if (!approval) return null;
  return <section aria-label="Rights approval check" style={{ overflowWrap: 'anywhere' }}>
    <strong>{approval.ready ? 'Can be approved' : 'On hold'} · {rightsIdentityText[approval.identityBasis]}</strong>
    <p>{approval.explanation}</p>
    {approval.calculation && rightsResultLines(approval).map(line => <p key={line}>{line}</p>)}
    <ul>{approval.companyChecks.map(check => <li key={check.code}>{check.passed ? 'Yes' : 'Open'} · {check.detail}</li>)}</ul>
    <p>{approval.nextAction}</p>
  </section>;
}
