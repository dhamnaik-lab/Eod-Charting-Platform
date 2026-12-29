// The windows of the page Settings > Brokers: approving a plugin, logging in,
// and the question before something is deleted.

import { useEffect, useRef, useState, type CSSProperties, type FormEvent, type ReactNode } from 'react';
import { errorStyle, fieldStyle, hintStyle, inputStyle } from '@/components/intradaySectionStyles';
import { dialogPrimaryButtonStyle, dialogSecondaryButtonStyle } from '@/components/common/DialogShell';
import { useDialogFocus } from '@/features/app/useDialogFocus';
import type { BrokerLoginField, BrokerReview } from '@/platform';
import {
  FIRST_LOGIN_VIEW,
  startBrokerLoginFlow,
  type BrokerLoginApi,
  type BrokerLoginFlow,
  type BrokerLoginView,
} from './brokerLoginFlow';
import { doneText, fingerprintText, offersText } from './brokerTexts';

interface BrokerWindowProps {
  title: string;
  onClose: () => void;
  children: ReactNode;
}

// A click beside the window does not close it: typed text would be lost.
function BrokerWindow({ title, onClose, children }: BrokerWindowProps) {
  const ref = useRef<HTMLDivElement>(null);
  useDialogFocus(ref, onClose);
  return (
    <div style={backdropStyle}>
      <div ref={ref} role="dialog" aria-modal="true" aria-label={title} tabIndex={-1} style={windowStyle}>
        <div style={titleStyle}>{title}</div>
        {children}
      </div>
    </div>
  );
}

export interface BrokerApprovalDialogProps {
  review: BrokerReview;
  busy: boolean;
  onApprove: () => void;
  onClose: () => void;
}

export function BrokerApprovalDialog({ review, busy, onApprove, onClose }: BrokerApprovalDialogProps) {
  const { manifest, replaces } = review;
  const rows: Array<[string, ReactNode]> = [
    ['Name', manifest.name],
    ['Version', manifest.version],
    ['Publisher, as the plugin says', manifest.publisher],
    ['Offers', offersText(manifest.offers)],
    ['Files', review.files],
    ['Fingerprint (SHA-256)', <code key="fingerprint" style={fingerprintStyle}>{fingerprintText(review.fingerprint)}</code>],
  ];
  return (
    <BrokerWindow title="Approve this broker plugin?" onClose={onClose}>
      <dl style={listStyle}>
        {rows.map(([label, value]) => (
          <div key={label} style={listRowStyle}>
            <dt style={termStyle}>{label}</dt>
            <dd style={valueStyle}>{value}</dd>
          </div>
        ))}
      </dl>
      {replaces ? (
        <div style={noticeStyle}>
          {replaces.sameFiles
            ? 'These are the files you approved before.'
            : `It takes the place of ${replaces.manifest
              ? `${replaces.manifest.name} ${replaces.manifest.version} by ${replaces.manifest.publisher}`
              : 'the installed broker with the same id'}.`}
          {!replaces.sameFiles && replaces.login !== 'nothing'
            ? ' It also gets the login that is kept for that broker. If you do not want this, cancel and choose Forget login first.'
            : ''}
        </div>
      ) : null}
      <div style={noticeStyle}>
        <strong>A plugin is a program. It runs with the same rights on this PC as you have.</strong>{' '}
        Your approval says which program runs, not that it is safe. Add only plugins that you made or trust.
      </div>
      <div style={actionsStyle}>
        <button type="button" style={dialogSecondaryButtonStyle} onClick={onClose}>Cancel</button>
        <button type="button" style={dialogPrimaryButtonStyle} disabled={busy} onClick={onApprove}>
          Approve and add
        </button>
      </div>
    </BrokerWindow>
  );
}

export interface BrokerQuestionDialogProps {
  title: string;
  text: string;
  confirmLabel: string;
  busy: boolean;
  onConfirm: () => void;
  onClose: () => void;
}

export function BrokerQuestionDialog({ title, text, confirmLabel, busy, onConfirm, onClose }: BrokerQuestionDialogProps) {
  return (
    <BrokerWindow title={title} onClose={onClose}>
      <div style={hintStyle}>{text}</div>
      <div style={actionsStyle}>
        <button type="button" style={dialogSecondaryButtonStyle} onClick={onClose}>Cancel</button>
        <button type="button" style={dangerButtonStyle} disabled={busy} onClick={onConfirm}>{confirmLabel}</button>
      </div>
    </BrokerWindow>
  );
}

export interface BrokerLoginDialogProps {
  api: BrokerLoginApi;
  brokerId: string;
  brokerName: string;
  /** The login is over and its program has ended. */
  onClosed: () => void;
}

export function BrokerLoginDialog({ api, brokerId, brokerName, onClosed }: BrokerLoginDialogProps) {
  const [view, setView] = useState<BrokerLoginView>(FIRST_LOGIN_VIEW);
  const flow = useRef<BrokerLoginFlow | null>(null);

  useEffect(() => {
    const started = startBrokerLoginFlow(api, brokerId, setView);
    flow.current = started;
    // Also when Settings is closed during a login.
    return () => void started.close().catch(() => undefined);
  }, [api, brokerId]);

  const close = () => {
    const ending = flow.current?.close() ?? Promise.resolve();
    void ending.catch(() => undefined).then(onClosed);
  };

  return (
    <BrokerWindow title={`Log in to ${brokerName}`} onClose={close}>
      <BrokerLoginContent view={view} onAnswer={(values) => flow.current?.answer(values)} onClose={close} />
    </BrokerWindow>
  );
}

export interface BrokerLoginContentProps {
  view: BrokerLoginView;
  onAnswer: (values: Record<string, string>) => void;
  onClose: () => void;
}

/** What the login window shows at a time. */
export function BrokerLoginContent({ view, onAnswer, onClose }: BrokerLoginContentProps) {
  // Only until it is sent, and never outside this window.
  const [typed, setTyped] = useState<Record<string, string>>({});
  // Before the first answer, a problem only says why a new login is needed. The user did nothing wrong.
  const [answered, setAnswered] = useState(false);
  const { step, busy } = view;
  const fields: BrokerLoginField[] = step?.kind === 'form' || step?.kind === 'question' ? step.fields : [];
  const asks = step?.kind === 'form' || step?.kind === 'question';

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (busy || !asks) return;
    setAnswered(true);
    onAnswer(Object.fromEntries(fields.map((field) => [field.name, typed[field.name] ?? ''])));
    const secret = new Set(fields.filter((field) => field.secret).map((field) => field.name));
    setTyped(Object.fromEntries(Object.entries(typed).filter(([name]) => !secret.has(name))));
  };

  return (
    <form onSubmit={submit} autoComplete="off" style={formStyle}>
      {step?.kind === 'form' && step.help ? <div style={hintStyle}>{step.help}</div> : null}
      {step?.kind === 'question' ? <div style={hintStyle}>The broker asks for one thing more.</div> : null}
      {asks ? (
        <div key={step.kind} style={formStyle}>
          {fields.map((field, place) => (
            <label key={field.name} style={fieldStyle}>
              <span>{field.label}</span>
              <input
                type={field.secret ? 'password' : 'text'}
                autoComplete={field.secret ? 'new-password' : 'off'}
                spellCheck={false}
                autoFocus={place === 0}
                value={typed[field.name] ?? ''}
                readOnly={busy}
                onChange={(event) => setTyped({ ...typed, [field.name]: event.target.value })}
                style={inputStyle}
              />
            </label>
          ))}
        </div>
      ) : null}
      {step?.kind === 'browser' ? (
        <div role="status">
          Your browser shows the login page of <strong>{step.host}</strong>. Log in there. This window goes on by itself.
        </div>
      ) : null}
      {step?.kind === 'done' ? <div role="status">{doneText(step)}</div> : null}
      {step?.kind === 'done' && step.problem ? <div style={errorStyle} role="alert">{step.problem}</div> : null}
      {step?.kind === 'form' && step.problem && !busy ? (
        answered
          ? <div style={errorStyle} role="alert">{step.problem}</div>
          : <div role="status">{step.problem}</div>
      ) : null}
      {view.over ? <div style={errorStyle} role="alert">{view.over}</div> : null}
      {view.notes.map((note, place) => <div key={place} style={hintStyle}>The broker says: {note}</div>)}
      {busy && step?.kind !== 'browser' ? <div style={hintStyle} role="status">Waiting for the broker…</div> : null}
      <div style={actionsStyle}>
        <button type="button" style={dialogSecondaryButtonStyle} onClick={onClose}>
          {step?.kind === 'done' || view.over ? 'Close' : 'Cancel'}
        </button>
        {asks ? (
          <button type="submit" style={dialogPrimaryButtonStyle} disabled={busy}>
            {step.kind === 'question' ? 'Continue' : fields.length === 0 ? 'Try again' : 'Log in'}
          </button>
        ) : null}
      </div>
    </form>
  );
}

const backdropStyle: CSSProperties = {
  position: 'fixed',
  inset: 0,
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  background: 'rgba(0, 0, 0, 0.35)',
  zIndex: 1300,
};

const windowStyle: CSSProperties = {
  width: 460,
  maxWidth: 'calc(100vw - 32px)',
  maxHeight: 'calc(100vh - 32px)',
  overflowY: 'auto',
  display: 'flex',
  flexDirection: 'column',
  gap: 14,
  padding: 18,
  border: '1px solid var(--border)',
  borderRadius: 'var(--panel-radius)',
  background: 'var(--bg2)',
  color: 'var(--text)',
  fontSize: 12,
  lineHeight: 1.5,
  boxShadow: 'var(--shadow-lg)',
};

const titleStyle: CSSProperties = { fontSize: 16, fontWeight: 700 };
const formStyle: CSSProperties = { display: 'flex', flexDirection: 'column', gap: 12 };
const listStyle: CSSProperties = { display: 'grid', gap: 6, margin: 0 };
const listRowStyle: CSSProperties = { display: 'grid', gridTemplateColumns: '150px minmax(0, 1fr)', gap: 10 };
const termStyle: CSSProperties = { color: 'var(--text-dim)' };
const valueStyle: CSSProperties = { margin: 0, overflowWrap: 'anywhere' };
const fingerprintStyle: CSSProperties = { fontFamily: 'monospace', userSelect: 'text' };

const noticeStyle: CSSProperties = {
  padding: 10,
  border: '1px solid var(--border2)',
  borderRadius: 4,
  background: 'var(--bg3)',
};

const actionsStyle: CSSProperties = { display: 'flex', justifyContent: 'flex-end', gap: 10 };
const dangerButtonStyle: CSSProperties = { ...dialogSecondaryButtonStyle, color: 'var(--red-text)' };
