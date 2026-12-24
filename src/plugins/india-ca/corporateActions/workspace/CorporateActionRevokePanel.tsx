import { useEffect, useRef, useState, type CSSProperties } from 'react';
import type { CorporateActionRevocationPreview, CorporateActionRevocationResult, DesktopApi } from '@/platform/types';

/**
 * AUD-B-07: revoke one approved corporate action. The preview is read-only; the
 * revoke needs the typed word and a reason, and the backend refuses if the row
 * or its links changed after the preview. Raw prices never change.
 */
export const REVOKE_CONFIRM_TEXT = 'REVOKE';
export const REVOKE_REASON_MAX_CHARS = 500;
const REVOKE_RETURN_TEXT = 'Choose Load & Validate to see it in the list again.';

/** The ledger stores the divisor. A rights approval was confirmed as "earlier prices × …". */
export const revokeFactorText = ({ actionType, factor }: Pick<CorporateActionRevocationPreview, 'actionType' | 'factor'>) =>
  actionType === 'RIGHTS' && factor > 0 ? `earlier prices × ${(1 / factor).toFixed(6)}` : `factor ${factor}`;

type Api = Pick<DesktopApi, 'previewCorporateActionRevocation' | 'revokeCorporateActionApproval'>;

interface Props {
  api: Api;
  databasePath: string;
  corporateActionId: number;
  importId: number;
  onDone: (message: string) => void;
  onCancel: () => void;
}

const panelStyle: CSSProperties = {
  border: '1px solid var(--border-color, #888)',
  borderRadius: 6,
  padding: 12,
  margin: '10px 0',
  background: 'var(--bg-secondary, transparent)',
  color: 'inherit',
};

/** The message after a revoke. The notice returns to the list only with the next Load & Validate. */
export const revokedMessage = ({ message, revokedImportIds }: Pick<CorporateActionRevocationResult, 'message' | 'revokedImportIds'>) =>
  revokedImportIds.length > 0 ? `${message} ${REVOKE_RETURN_TEXT}` : message;

/** What will be revoked and what follows, shown before the owner confirms. */
export function RevokeSummary({ preview }: { preview: CorporateActionRevocationPreview }) {
  const linked = preview.linkedImportIds;
  return (
    <>
      <p style={{ margin: '4px 0' }}>
        {preview.exchange}:{preview.symbol} · {preview.actionType} · ex-date {preview.effectiveDate} · {revokeFactorText(preview)}
        {preview.source ? ` · ${preview.source}` : ''}
      </p>
      <p style={{ margin: '4px 0' }}>
        {linked.length} linked import{linked.length === 1 ? '' : 's'} ({linked.join(', ') || 'none'}) will return to review.
        {linked.length > 0 ? ` ${REVOKE_RETURN_TEXT}` : ''} Adjusted prices before the ex-date will no longer use this factor. Raw prices do not change.
        A full copy of the action is kept. To undo, approve the import again.
      </p>
    </>
  );
}

export function canSubmitRevoke(confirmText: string, reason: string, hasPreview: boolean, busy: boolean): boolean {
  const trimmed = reason.trim();
  return hasPreview && !busy && confirmText.trim() === REVOKE_CONFIRM_TEXT &&
    trimmed.length > 0 && trimmed.length <= REVOKE_REASON_MAX_CHARS;
}

export function CorporateActionRevokePanel({ api, databasePath, corporateActionId, importId, onDone, onCancel }: Props) {
  const [preview, setPreview] = useState<CorporateActionRevocationPreview | null>(null);
  const [status, setStatus] = useState('Reading the approved action (no changes)...');
  const [reason, setReason] = useState('');
  const [confirmText, setConfirmText] = useState('');
  const [busy, setBusy] = useState(true);
  const live = useRef(true);

  useEffect(() => {
    live.current = true;
    setPreview(null);
    setBusy(true);
    setStatus('Reading the approved action (no changes)...');
    api.previewCorporateActionRevocation({ corporateActionId, expectedDatabasePath: databasePath })
      .then((result) => {
        if (!live.current) return;
        setPreview(result);
        setStatus('');
      })
      .catch((error: unknown) => {
        if (live.current) setStatus(error instanceof Error ? error.message : String(error));
      })
      .finally(() => {
        if (live.current) setBusy(false);
      });
    return () => {
      live.current = false;
    };
  }, [api, databasePath, corporateActionId]);

  const submit = async () => {
    if (!preview || !canSubmitRevoke(confirmText, reason, true, busy)) return;
    setBusy(true);
    setStatus('Revoking...');
    try {
      const result = await api.revokeCorporateActionApproval({
        corporateActionId: preview.corporateActionId,
        expectedDatabasePath: databasePath,
        expectedRowJson: preview.rowJson,
        expectedLinkedImportIds: preview.linkedImportIds,
        reason: reason.trim(),
        confirmation: confirmText.trim(),
      });
      if (live.current) onDone(revokedMessage(result));
    } catch (error) {
      if (live.current) {
        setStatus(error instanceof Error ? error.message : String(error));
        setBusy(false);
      }
    }
  };

  return (
    <section style={panelStyle} aria-label="Revoke approved corporate action" data-testid="corporate-action-revoke-panel">
      <h4 style={{ margin: '0 0 8px' }}>Revoke approval (import {importId})</h4>
      {preview ? (
        <>
          <RevokeSummary preview={preview} />
          <label style={{ display: 'block', margin: '8px 0 4px' }}>
            Reason (required)
            <input
              type="text"
              value={reason}
              maxLength={REVOKE_REASON_MAX_CHARS}
              disabled={busy}
              onChange={(event) => setReason(event.target.value)}
              style={{ display: 'block', width: '100%', marginTop: 4 }}
            />
          </label>
          <label style={{ display: 'block', margin: '8px 0 4px' }}>
            Type {REVOKE_CONFIRM_TEXT} to confirm
            <input
              type="text"
              value={confirmText}
              disabled={busy}
              onChange={(event) => setConfirmText(event.target.value)}
              style={{ display: 'block', width: 200, marginTop: 4 }}
            />
          </label>
        </>
      ) : null}
      {status ? <p role="status" style={{ margin: '6px 0' }}>{status}</p> : null}
      <div style={{ display: 'flex', gap: 10, marginTop: 8 }}>
        <button
          type="button"
          disabled={!canSubmitRevoke(confirmText, reason, preview !== null, busy)}
          onClick={() => void submit()}
        >
          Revoke approval
        </button>
        <button type="button" disabled={status === 'Revoking...'} onClick={onCancel}>
          Cancel
        </button>
      </div>
    </section>
  );
}
