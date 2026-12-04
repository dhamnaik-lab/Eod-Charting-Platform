import { useId, useRef, useState, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import { useDialogFocus } from '@/features/app/useDialogFocus';
import { getDesktopShellApi } from '@/platform/shell';

export type AppCloseMode = 'now' | 'whenDone';

// Same framed dialog buttons as the sheet dialogs in SheetTabs.tsx.
const buttonStyle: CSSProperties = {
  minWidth: 88,
  height: 34,
  padding: '0 14px',
  border: '1px solid var(--border)',
  borderRadius: 'var(--control-radius)',
  background: 'var(--bg3)',
  color: 'var(--text)',
  cursor: 'pointer',
};
const primaryButtonStyle: CSSProperties = {
  ...buttonStyle,
  borderColor: 'var(--accent)',
  background: 'var(--accent-soft)',
};
const dangerButtonStyle: CSSProperties = {
  ...buttonStyle,
  borderColor: 'var(--red)',
  color: 'var(--red-text)',
  background: 'transparent',
};

export const CLOSE_BLOCKED_BY_SAVE_MESSAGE =
  'EOD Chart is still saving prices (a download, import, quote change or approval). ' +
  'Closing now can leave that work for recovery to finish at the next start.';

/** AUD-H-03: send the owner's choice to the desktop shell. */
export async function requestAppClose(mode: AppCloseMode): Promise<void> {
  const shell = getDesktopShellApi();
  if (!shell?.confirmAppClose) {
    throw new Error('Desktop close control is unavailable.');
  }
  await shell.confirmAppClose(mode);
}

export function CloseBlockedBySaveDialog({ onClose }: { onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const title = useId();
  const description = useId();
  const [waiting, setWaiting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useDialogFocus(ref, onClose);

  const choose = (mode: AppCloseMode) => {
    setError(null);
    if (mode === 'whenDone') setWaiting(true);
    requestAppClose(mode).catch((reason: unknown) => {
      setWaiting(false);
      setError(reason instanceof Error ? reason.message : String(reason));
    });
  };

  return createPortal(
    <div style={{ position: 'fixed', inset: 0, zIndex: 1500, display: 'grid', placeItems: 'center', background: 'rgba(0,0,0,.45)' }}>
      <div
        ref={ref}
        role="alertdialog"
        aria-modal="true"
        aria-labelledby={title}
        aria-describedby={description}
        tabIndex={-1}
        style={{ background: 'var(--bg2)', color: 'var(--text)', border: '1px solid var(--border)', borderRadius: 8, padding: 20, width: 'min(520px, calc(100vw - 32px))' }}
      >
        <h2 id={title} style={{ marginTop: 0, fontSize: 16 }}>Prices are being saved</h2>
        <p id={description}>
          {waiting ? 'EOD Chart will close as soon as the save finishes.' : CLOSE_BLOCKED_BY_SAVE_MESSAGE}
        </p>
        {error ? <p role="alert">{error}</p> : null}
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10, flexWrap: 'wrap' }}>
          <button type="button" style={buttonStyle} onClick={onClose} disabled={waiting}>Keep EOD Chart open</button>
          <button type="button" style={primaryButtonStyle} onClick={() => choose('whenDone')} disabled={waiting}>Close when the save finishes</button>
          <button type="button" style={dangerButtonStyle} onClick={() => choose('now')}>Close now</button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
