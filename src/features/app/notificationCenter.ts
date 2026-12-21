import type {
  NotificationSource,
  ToastMessage,
  ToastOptions,
  ToastType,
} from '@/store/chartStoreTypes';

/** Smooth UI Phase 2 B1: pure toast + notification-centre reducers (in-memory only). */
export const MAX_VISIBLE_TOASTS = 3;
export const NOTIFICATION_HISTORY_LIMIT = 100;
export const TOAST_AUTO_DISMISS_MS = 5000;

export interface NotificationCenterState {
  toasts: ToastMessage[];
  notificationHistory: ToastMessage[];
  notificationUnreadCount: number;
}

export const NOTIFICATION_SOURCE_LABELS: Record<NotificationSource, string> = {
  bhavcopy: 'Bhavcopy',
  'corporate-actions': 'Corporate Actions',
  import: 'Import',
  system: 'System',
};

export function createNotification(
  id: string,
  message: string,
  type: ToastType = 'info',
  title?: string,
  options?: ToastOptions,
  timestamp: number = Date.now(),
): ToastMessage {
  return {
    id,
    message,
    type,
    ...(title ? { title } : {}),
    source: options?.source ?? 'system',
    timestamp,
    ...(options?.action ? { action: options.action } : {}),
  };
}

/** Keep at most `limit` live toasts; drop the oldest non-error first so errors stay until dismissed. */
export function capVisibleToasts(toasts: readonly ToastMessage[], limit: number = MAX_VISIBLE_TOASTS): ToastMessage[] {
  const next = [...toasts];
  while (next.length > limit) {
    const dropIndex = next.findIndex((toast) => toast.type !== 'error');
    next.splice(dropIndex === -1 ? 0 : dropIndex, 1);
  }
  return next;
}

export function addNotification(state: NotificationCenterState, toast: ToastMessage): NotificationCenterState {
  return {
    toasts: capVisibleToasts([...state.toasts, toast]),
    notificationHistory: [toast, ...state.notificationHistory].slice(0, NOTIFICATION_HISTORY_LIMIT),
    notificationUnreadCount: Math.min(state.notificationUnreadCount + 1, NOTIFICATION_HISTORY_LIMIT),
  };
}

/** Dismissing a toast removes it from the stack only; history keeps it. */
export function dismissToast(state: NotificationCenterState, id: string): NotificationCenterState {
  const toasts = state.toasts.filter((toast) => toast.id !== id);
  return toasts.length === state.toasts.length ? state : { ...state, toasts };
}

export function markAllNotificationsRead(state: NotificationCenterState): NotificationCenterState {
  return state.notificationUnreadCount === 0 ? state : { ...state, notificationUnreadCount: 0 };
}

export function clearNotificationHistory(state: NotificationCenterState): NotificationCenterState {
  return { ...state, notificationHistory: [], notificationUnreadCount: 0 };
}

export function filterNotificationsBySource(
  history: readonly ToastMessage[],
  source: NotificationSource | 'all',
): ToastMessage[] {
  return source === 'all' ? [...history] : history.filter((entry) => (entry.source ?? 'system') === source);
}

/** Errors persist until dismissed; everything else auto-dismisses. */
export function getToastAutoDismissMs(type: ToastType): number | null {
  return type === 'error' ? null : TOAST_AUTO_DISMISS_MS;
}

export function formatUnreadBadge(count: number): string {
  return count > 99 ? '99+' : String(count);
}

export interface ImportToastSummary {
  type: ToastType;
  title: string;
  message: string;
}

/**
 * One toast for a finished import run: success when every started file was
 * imported, a warning when all were cancelled or some failed, an error when none was.
 */
export function summarizeImportOutcomes(
  outcomes: readonly { status: string }[],
): ImportToastSummary | null {
  const started = outcomes.filter((outcome) => outcome.status !== 'notStarted');
  if (started.length === 0) return null;
  const imported = started.filter((outcome) => outcome.status === 'imported').length;
  const total = started.length;
  const message = `${imported} of ${total} ${total === 1 ? 'file' : 'files'} imported.`;
  if (imported === total) return { type: 'success', title: 'Import complete', message };
  if (started.every((outcome) => outcome.status === 'cancelled')) {
    return { type: 'warning', title: 'Import cancelled', message };
  }
  if (imported === 0) return { type: 'error', title: 'Import failed', message };
  return { type: 'warning', title: 'Import partly complete', message };
}