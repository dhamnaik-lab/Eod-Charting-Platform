import React, { type ReactNode } from 'react';

// A3 (Smooth UI Phase 2): shared dialog layout rendered *inside* FloatingWindow.
// FloatingWindow keeps ownership of the window frame, title bar, drag, resize,
// minimise and close; DialogShell only standardises the content area: optional
// header, scrollable body and a sticky footer using the --dialog-* tokens.

export interface DialogShellProps {
  title?: ReactNode;
  subtitle?: ReactNode;
  /** Renders a header close button. FloatingWindow already has one, so omit it there. */
  onClose?: () => void;
  closeLabel?: string;
  footer?: ReactNode;
  /** When false the body does not scroll; the dialog manages its own scroll regions. */
  scroll?: boolean;
  bodyStyle?: React.CSSProperties;
  className?: string;
  children?: ReactNode;
}

export function DialogShell({
  title,
  subtitle,
  onClose,
  closeLabel,
  footer,
  scroll = true,
  bodyStyle,
  className,
  children,
}: DialogShellProps) {
  const hasHeader = title != null || subtitle != null || onClose != null;
  return (
    <div data-dialog-shell="root" className={className} style={dialogShellRootStyle}>
      {hasHeader ? (
        <div data-dialog-shell="header" style={dialogShellHeaderStyle}>
          <div style={{ minWidth: 0, flex: 1 }}>
            {title != null ? <div style={dialogShellTitleStyle}>{title}</div> : null}
            {subtitle != null ? <div style={dialogShellSubtitleStyle}>{subtitle}</div> : null}
          </div>
          {onClose ? (
            <button
              type="button"
              style={dialogShellCloseStyle}
              onClick={onClose}
              title="Close"
              aria-label={closeLabel ?? 'Close dialog'}
            >
              ✕
            </button>
          ) : null}
        </div>
      ) : null}
      <div
        data-dialog-shell="body"
        style={{ ...dialogShellBodyStyle, overflow: scroll ? 'auto' : 'hidden', ...bodyStyle }}
      >
        {children}
      </div>
      {footer != null ? (
        <div data-dialog-shell="footer" style={dialogShellFooterStyle}>
          {footer}
        </div>
      ) : null}
    </div>
  );
}

export interface DialogFooterProps {
  /** Destructive actions sit on the far left, separated from the confirm/cancel pair. */
  destructive?: ReactNode;
  /** Status text or progress; fills the space between destructive and secondary. */
  status?: ReactNode;
  /** Secondary actions (Cancel, Close, Reset) sit left of the primary action. */
  secondary?: ReactNode;
  /** Primary action (Save, Import, Start) is always the right-most group. */
  primary?: ReactNode;
}

/** Button order rule: [destructive] · status/spacer · [secondary] [primary]. */
export function DialogFooter({ destructive, status, secondary, primary }: DialogFooterProps) {
  return (
    <div data-dialog-footer="row" style={dialogFooterRowStyle}>
      {destructive != null ? (
        <div data-dialog-footer="destructive" style={dialogFooterDestructiveStyle}>
          {destructive}
        </div>
      ) : null}
      <div data-dialog-footer="status" style={dialogFooterStatusStyle}>
        {status}
      </div>
      {secondary != null ? (
        <div data-dialog-footer="secondary" style={dialogFooterGroupStyle}>
          {secondary}
        </div>
      ) : null}
      {primary != null ? (
        <div data-dialog-footer="primary" style={dialogFooterGroupStyle}>
          {primary}
        </div>
      ) : null}
    </div>
  );
}

export const dialogShellRootStyle: React.CSSProperties = {
  flex: 1,
  minHeight: 0,
  minWidth: 0,
  display: 'flex',
  flexDirection: 'column',
  background: 'var(--bg)',
  color: 'var(--text)',
  borderRadius: '0 0 var(--dialog-radius) var(--dialog-radius)',
};

const dialogButtonBaseStyle: React.CSSProperties = {
  borderRadius: 'var(--control-radius)',
  padding: '7px 16px',
  fontSize: 12,
  fontWeight: 600,
  cursor: 'pointer',
  whiteSpace: 'nowrap',
};

export const dialogPrimaryButtonStyle: React.CSSProperties = {
  ...dialogButtonBaseStyle,
  background: 'var(--control-bg-hover)',
  color: 'var(--text)',
  border: '1px solid var(--accent)',
};

export const dialogSecondaryButtonStyle: React.CSSProperties = {
  ...dialogButtonBaseStyle,
  background: 'var(--bg3)',
  color: 'var(--text)',
  border: '1px solid var(--border2)',
};

export const dialogDestructiveButtonStyle: React.CSSProperties = {
  ...dialogButtonBaseStyle,
  background: 'var(--bg3)',
  color: 'var(--red-text, var(--red))',
  border: '1px solid var(--red)',
};

const dialogShellHeaderStyle: React.CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 'var(--dialog-gap)',
  padding: '10px var(--dialog-pad)',
  background: 'var(--bg2)',
  borderBottom: '1px solid var(--border)',
  flexShrink: 0,
};

const dialogShellTitleStyle: React.CSSProperties = {
  fontSize: 13,
  fontWeight: 700,
  color: 'var(--text)',
  whiteSpace: 'nowrap',
  overflow: 'hidden',
  textOverflow: 'ellipsis',
};

const dialogShellSubtitleStyle: React.CSSProperties = {
  marginTop: 2,
  fontSize: 11,
  color: 'var(--text-dim)',
};

const dialogShellCloseStyle: React.CSSProperties = {
  width: 24,
  height: 24,
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  borderRadius: 'var(--control-radius)',
  border: '1px solid var(--border2)',
  background: 'var(--bg3)',
  color: 'var(--text-dim)',
  cursor: 'pointer',
  flexShrink: 0,
};

const dialogShellBodyStyle: React.CSSProperties = {
  flex: 1,
  minHeight: 0,
  minWidth: 0,
  display: 'flex',
  flexDirection: 'column',
  position: 'relative',
  overscrollBehavior: 'contain',
};

const dialogShellFooterStyle: React.CSSProperties = {
  position: 'sticky',
  bottom: 0,
  flexShrink: 0,
  padding: '12px var(--dialog-pad)',
  background: 'var(--bg2)',
  borderTop: '1px solid var(--border)',
};

const dialogFooterRowStyle: React.CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 'var(--dialog-gap)',
  minWidth: 0,
};

const dialogFooterGroupStyle: React.CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 8,
  flexShrink: 0,
};

const dialogFooterDestructiveStyle: React.CSSProperties = {
  ...dialogFooterGroupStyle,
  paddingRight: 'var(--dialog-gap)',
  borderRight: '1px solid var(--border)',
};

const dialogFooterStatusStyle: React.CSSProperties = {
  flex: 1,
  minWidth: 0,
  fontSize: 12,
  color: 'var(--text-dim)',
  overflow: 'hidden',
  textOverflow: 'ellipsis',
};
