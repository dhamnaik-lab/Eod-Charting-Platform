import { useEffect, useRef, useState } from 'react';
import { runAppCommand } from '@/features/app/appCommandDispatch';
import {
  MAX_VISIBLE_TOASTS,
  NOTIFICATION_SOURCE_LABELS,
  getToastAutoDismissMs,
} from '@/features/app/notificationCenter';
import { useChartStore } from '@/store/chartStore';
import type { ToastMessage } from '@/store/chartStoreTypes';

/** The single app toast stack (bottom-right, max 3 visible). */
export function ToastContainer() {
  const toasts = useChartStore((state) => state.toasts);
  const removeToast = useChartStore((state) => state.removeToast);

  if (toasts.length === 0) return null;

  return (
    <div style={containerStyle} className="eod-toast-stack" data-max-visible={MAX_VISIBLE_TOASTS}>
      {toasts.slice(-MAX_VISIBLE_TOASTS).map((toast) => (
        <ToastItem key={toast.id} toast={toast} onDismiss={() => removeToast(toast.id)} />
      ))}
    </div>
  );
}

export function ToastItem({ toast, onDismiss }: { toast: ToastMessage; onDismiss: () => void }) {
  const isError = toast.type === 'error';
  const isWarning = toast.type === 'warning';
  const isSuccess = toast.type === 'success';
  const [hovered, setHovered] = useState(false);
  const remainingMsRef = useRef<number | null>(getToastAutoDismissMs(toast.type));
  const onDismissRef = useRef(onDismiss);
  onDismissRef.current = onDismiss;

  // Hover pauses auto-dismiss; errors (null) stay until dismissed.
  useEffect(() => {
    const remaining = remainingMsRef.current;
    if (hovered || remaining === null) return undefined;
    const startedAt = Date.now();
    const timer = setTimeout(() => onDismissRef.current(), remaining);
    return () => {
      clearTimeout(timer);
      remainingMsRef.current = Math.max(1000, remaining - (Date.now() - startedAt));
    };
  }, [hovered]);

  let accentColor = 'var(--accent)';
  if (isError) accentColor = 'var(--red)';
  if (isWarning) accentColor = 'var(--yellow-text)';
  if (isSuccess) accentColor = 'var(--green)';

  const sourceLabel = toast.source && toast.source !== 'system' ? NOTIFICATION_SOURCE_LABELS[toast.source] : null;
  const action = toast.action;

  return (
    <div
      role={isError || isWarning ? 'alert' : 'status'}
      aria-live={isError || isWarning ? 'assertive' : 'polite'}
      aria-atomic="true"
      className="eod-toast"
      style={{
        ...toastStyle,
        borderLeft: `3px solid ${accentColor}`,
      }}
      onClick={onDismiss}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onFocus={() => setHovered(true)}
      onBlur={() => setHovered(false)}
    >
      <div style={toastContentStyle}>
        {sourceLabel ? <div style={sourceStyle}>{sourceLabel}</div> : null}
        {toast.title ? <div style={titleStyle}>{toast.title}</div> : null}
        <div style={messageStyle}>{toast.message}</div>
        {action ? (
          <button
            type="button"
            style={actionButtonStyle}
            onClick={(event) => {
              event.stopPropagation();
              runAppCommand(action.commandId, action.payload);
              onDismiss();
            }}
          >
            {action.label}
          </button>
        ) : null}
      </div>
      <button
        type="button"
        style={dismissButtonStyle}
        aria-label={`Dismiss ${toast.type} notification`}
        title="Dismiss notification"
        onClick={(event) => {
          event.stopPropagation();
          onDismiss();
        }}
      >
        ×
      </button>
    </div>
  );
}

const containerStyle: React.CSSProperties = {
  position: 'fixed',
  bottom: 32,
  right: 24,
  display: 'flex',
  flexDirection: 'column',
  gap: 12,
  zIndex: 9999,
  pointerEvents: 'none', // let clicks pass through when clicking between toasts
};

const toastStyle: React.CSSProperties = {
  background: 'var(--bg2)',
  border: '1px solid var(--border)',
  borderRadius: 12,
  padding: '12px 16px',
  minWidth: 320,
  maxWidth: 520,
  boxShadow: 'var(--shadow-lg)',
  backdropFilter: 'blur(20px)',
  color: 'var(--text)',
  pointerEvents: 'auto', // make toast itself clickable
  display: 'flex',
  alignItems: 'flex-start',
  gap: 12,
  cursor: 'pointer',
  transition: 'transform 0.2s cubic-bezier(0.175, 0.885, 0.32, 1.275), opacity 0.2s ease',
};

const toastContentStyle: React.CSSProperties = {
  flex: 1,
  minWidth: 0,
};

const dismissButtonStyle: React.CSSProperties = {
  width: 24,
  height: 24,
  flexShrink: 0,
  borderRadius: 4,
  color: 'var(--text-dim)',
  fontSize: 18,
  lineHeight: 1,
};

const sourceStyle: React.CSSProperties = {
  fontSize: '0.7rem',
  fontWeight: 600,
  letterSpacing: '0.04em',
  textTransform: 'uppercase',
  color: 'var(--text-dim)',
  marginBottom: 2,
};

const titleStyle: React.CSSProperties = {
  fontSize: '0.95rem',
  fontWeight: 600,
  marginBottom: 4,
};

const messageStyle: React.CSSProperties = {
  fontSize: '0.85rem',
  color: 'var(--text-dim)',
  lineHeight: 1.4,
};

const actionButtonStyle: React.CSSProperties = {
  marginTop: 8,
  padding: '3px 10px',
  fontSize: '0.8rem',
  border: '1px solid var(--border)',
  borderRadius: 4,
  background: 'var(--control-bg)',
  color: 'var(--text)',
};
