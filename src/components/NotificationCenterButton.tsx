import { LineIcon } from '@/components/common/LineIcon';
import { useEffect, useRef, useState } from 'react';
import {
  NOTIFICATION_HISTORY_LIMIT,
  NOTIFICATION_SOURCE_LABELS,
  filterNotificationsBySource,
  formatUnreadBadge,
} from '@/features/app/notificationCenter';
import { useChartStore } from '@/store/chartStore';
import type { NotificationSource, ToastMessage } from '@/store/chartStoreTypes';

type SourceFilter = NotificationSource | 'all';

const SOURCE_FILTERS: SourceFilter[] = ['all', 'bhavcopy', 'corporate-actions', 'import', 'system'];
const EMPTY_HISTORY: ToastMessage[] = [];

/** Status-bar bell with unread badge; opens the in-memory notification history (last 100). */
export function NotificationCenterButton({ defaultOpen = false }: { defaultOpen?: boolean } = {}) {
  const history = useChartStore((state) => state.notificationHistory) ?? EMPTY_HISTORY;
  const unreadCount = useChartStore((state) => state.notificationUnreadCount) ?? 0;
  const markNotificationsRead = useChartStore((state) => state.markNotificationsRead);
  const clearNotificationHistory = useChartStore((state) => state.clearNotificationHistory);
  const [open, setOpen] = useState(defaultOpen);
  const [filter, setFilter] = useState<SourceFilter>('all');
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const badge = unreadCount > 0 ? formatUnreadBadge(unreadCount) : null;

  useEffect(() => {
    if (open) markNotificationsRead?.();
  }, [open, unreadCount, markNotificationsRead]);

  useEffect(() => {
    if (!open) return undefined;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        setOpen(false);
        buttonRef.current?.focus();
      }
    };
    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (target && (popoverRef.current?.contains(target) || buttonRef.current?.contains(target))) return;
      setOpen(false);
    };
    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('pointerdown', handlePointerDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('pointerdown', handlePointerDown);
    };
  }, [open]);

  const visible = filterNotificationsBySource(history, filter);
  const ariaLabel = unreadCount > 0 ? `Notifications, ${unreadCount} unread` : 'Notifications';

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        className="eod-status-item eod-notification-bell"
        style={bellStyle}
        aria-label={ariaLabel}
        aria-haspopup="dialog"
        aria-expanded={open}
        title={ariaLabel}
        onClick={() => setOpen((value) => !value)}
      >
        <LineIcon name="bell" size={13} />
        {badge ? <span style={badgeStyle} data-testid="notification-unread-badge">{badge}</span> : null}
      </button>
      {open ? (
        <div ref={popoverRef} role="dialog" aria-label="Notification history" style={popoverStyle}>
          <div style={headerStyle}>
            <span style={{ fontWeight: 600, color: 'var(--text)' }}>Notifications</span>
            <span style={{ color: 'var(--text-mute)', fontSize: 10 }}>last {NOTIFICATION_HISTORY_LIMIT}, this session</span>
            <button
              type="button"
              style={{ ...smallButtonStyle, marginLeft: 'auto' }}
              onClick={() => clearNotificationHistory?.()}
              disabled={history.length === 0}
            >
              Clear
            </button>
          </div>
          <div style={filterRowStyle} role="group" aria-label="Filter notifications by source">
            {SOURCE_FILTERS.map((value) => (
              <button
                key={value}
                type="button"
                aria-pressed={filter === value}
                style={filter === value ? activeFilterStyle : smallButtonStyle}
                onClick={() => setFilter(value)}
              >
                {value === 'all' ? 'All' : NOTIFICATION_SOURCE_LABELS[value]}
              </button>
            ))}
          </div>
          <ul style={listStyle}>
            {visible.length === 0 ? (
              <li style={emptyStyle}>No notifications yet.</li>
            ) : (
              visible.map((item) => (
                <li key={item.id} style={{ ...itemStyle, borderLeftColor: notificationAccent(item.type) }}>
                  <div style={itemMetaStyle}>
                    <span>{NOTIFICATION_SOURCE_LABELS[item.source ?? 'system']}</span>
                    {item.timestamp ? <span>{formatNotificationTime(item.timestamp)}</span> : null}
                  </div>
                  {item.title ? <div style={{ fontWeight: 600, color: 'var(--text)' }}>{item.title}</div> : null}
                  <div style={{ color: 'var(--text-dim)', whiteSpace: 'normal' }}>{item.message}</div>
                </li>
              ))
            )}
          </ul>
        </div>
      ) : null}
    </>
  );
}

export function notificationAccent(type: ToastMessage['type']): string {
  if (type === 'error') return 'var(--red)';
  if (type === 'warning') return 'var(--yellow-text)';
  if (type === 'success') return 'var(--green)';
  return 'var(--accent)';
}

function formatNotificationTime(timestamp: number): string {
  const date = new Date(timestamp);
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}:${String(date.getSeconds()).padStart(2, '0')}`;
}

const bellStyle: React.CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 3,
  padding: '1px 6px',
  borderRadius: 3,
  border: '1px solid transparent',
  background: 'transparent',
  color: 'var(--text-dim)',
  lineHeight: '18px',
  fontSize: 11,
  cursor: 'pointer',
};

const badgeStyle: React.CSSProperties = {
  minWidth: 14,
  padding: '0 4px',
  borderRadius: 7,
  background: 'var(--accent)',
  color: 'var(--accent-contrast, var(--bg))',
  fontSize: 9.5,
  fontWeight: 700,
  lineHeight: '14px',
  textAlign: 'center',
};

const popoverStyle: React.CSSProperties = {
  position: 'fixed',
  right: 8,
  bottom: 28,
  width: 360,
  maxHeight: 420,
  display: 'flex',
  flexDirection: 'column',
  background: 'var(--bg2)',
  border: '1px solid var(--border)',
  borderRadius: 8,
  boxShadow: 'var(--shadow-lg)',
  color: 'var(--text-dim)',
  fontSize: 11,
  whiteSpace: 'normal',
  zIndex: 10000,
};

const headerStyle: React.CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 8,
  padding: '8px 10px',
  borderBottom: '1px solid var(--border)',
};

const filterRowStyle: React.CSSProperties = {
  display: 'flex',
  flexWrap: 'wrap',
  gap: 4,
  padding: '6px 10px',
  borderBottom: '1px solid var(--border)',
};

const smallButtonStyle: React.CSSProperties = {
  padding: '1px 8px',
  borderRadius: 4,
  border: '1px solid var(--border)',
  background: 'var(--control-bg)',
  color: 'var(--text)',
  fontSize: 10.5,
  cursor: 'pointer',
};

const activeFilterStyle: React.CSSProperties = {
  ...smallButtonStyle,
  borderColor: 'var(--accent)',
  background: 'var(--accent-soft)',
  color: 'var(--accent-text)',
};

const listStyle: React.CSSProperties = {
  listStyle: 'none',
  margin: 0,
  padding: 6,
  overflowY: 'auto',
  display: 'flex',
  flexDirection: 'column',
  gap: 4,
};

const itemStyle: React.CSSProperties = {
  padding: '6px 8px',
  borderRadius: 4,
  border: '1px solid var(--border)',
  borderLeftWidth: 3,
  borderLeftStyle: 'solid',
  background: 'var(--bg)',
};

const itemMetaStyle: React.CSSProperties = {
  display: 'flex',
  justifyContent: 'space-between',
  color: 'var(--text-mute)',
  fontSize: 10,
  marginBottom: 2,
};

const emptyStyle: React.CSSProperties = {
  padding: '16px 8px',
  textAlign: 'center',
  color: 'var(--text-mute)',
};
