import { describe, expect, it } from 'vitest';
import {
  MAX_VISIBLE_TOASTS,
  NOTIFICATION_HISTORY_LIMIT,
  addNotification,
  capVisibleToasts,
  clearNotificationHistory,
  createNotification,
  dismissToast,
  filterNotificationsBySource,
  formatUnreadBadge,
  getToastAutoDismissMs,
  markAllNotificationsRead,
  summarizeImportOutcomes,
  type NotificationCenterState,
} from '../notificationCenter';
import type { ToastType } from '@/store/chartStoreTypes';

// Smooth UI Phase 2 B1: toast stack and notification-centre reducers.

const empty: NotificationCenterState = { toasts: [], notificationHistory: [], notificationUnreadCount: 0 };
const toast = (id: string, type: ToastType = 'info', source?: 'bhavcopy' | 'import') =>
  createNotification(id, `message ${id}`, type, undefined, source ? { source } : undefined, 1000);

describe('notification centre reducers', () => {
  it('creates notifications with a source (default system) and timestamp', () => {
    expect(toast('a')).toMatchObject({ id: 'a', type: 'info', source: 'system', timestamp: 1000 });
    expect(toast('b', 'success', 'bhavcopy').source).toBe('bhavcopy');
  });

  it('adds to the stack, the newest-first history and the unread count', () => {
    const state = addNotification(addNotification(empty, toast('a')), toast('b'));
    expect(state.toasts.map((t) => t.id)).toEqual(['a', 'b']);
    expect(state.notificationHistory.map((t) => t.id)).toEqual(['b', 'a']);
    expect(state.notificationUnreadCount).toBe(2);
  });

  it('shows at most 3 toasts and drops the oldest non-error first', () => {
    expect(MAX_VISIBLE_TOASTS).toBe(3);
    const capped = capVisibleToasts([toast('e1', 'error'), toast('i1'), toast('i2'), toast('i3')]);
    expect(capped.map((t) => t.id)).toEqual(['e1', 'i2', 'i3']);
    const allErrors = capVisibleToasts(['1', '2', '3', '4'].map((id) => toast(id, 'error')));
    expect(allErrors.map((t) => t.id)).toEqual(['2', '3', '4']);
  });

  it('dismiss removes the toast but keeps the history entry', () => {
    const state = dismissToast(addNotification(empty, toast('a')), 'a');
    expect(state.toasts).toEqual([]);
    expect(state.notificationHistory.map((t) => t.id)).toEqual(['a']);
  });

  it('caps history at the last 100', () => {
    expect(NOTIFICATION_HISTORY_LIMIT).toBe(100);
    let state = empty;
    for (let index = 0; index < 120; index += 1) state = addNotification(state, toast(String(index)));
    expect(state.notificationHistory).toHaveLength(100);
    expect(state.notificationHistory[0].id).toBe('119');
    expect(state.notificationHistory[99].id).toBe('20');
    expect(state.notificationUnreadCount).toBe(100);
  });

  it('marks read and clears history', () => {
    const state = addNotification(empty, toast('a'));
    expect(markAllNotificationsRead(state).notificationUnreadCount).toBe(0);
    expect(markAllNotificationsRead(empty)).toBe(empty);
    const cleared = clearNotificationHistory(state);
    expect(cleared.notificationHistory).toEqual([]);
    expect(cleared.notificationUnreadCount).toBe(0);
    expect(cleared.toasts).toHaveLength(1);
  });

  it('filters history by source', () => {
    const history = [toast('a', 'info', 'bhavcopy'), toast('b', 'info', 'import'), toast('c')];
    expect(filterNotificationsBySource(history, 'all')).toHaveLength(3);
    expect(filterNotificationsBySource(history, 'import').map((t) => t.id)).toEqual(['b']);
    expect(filterNotificationsBySource(history, 'system').map((t) => t.id)).toEqual(['c']);
  });

  it('keeps errors until dismissed and auto-dismisses the rest', () => {
    expect(getToastAutoDismissMs('error')).toBeNull();
    expect(getToastAutoDismissMs('warning')).toBeGreaterThan(0);
    expect(getToastAutoDismissMs('info')).toBeGreaterThan(0);
  });

  it('formats the unread badge', () => {
    expect(formatUnreadBadge(5)).toBe('5');
    expect(formatUnreadBadge(100)).toBe('99+');
  });

  it('summarizes an import run as one toast', () => {
    expect(summarizeImportOutcomes([])).toBeNull();
    expect(summarizeImportOutcomes([{ status: 'notStarted' }])).toBeNull();
    expect(summarizeImportOutcomes([{ status: 'imported' }, { status: 'imported' }]))
      .toEqual({ type: 'success', title: 'Import complete', message: '2 of 2 files imported.' });
    expect(summarizeImportOutcomes([{ status: 'imported' }, { status: 'failed' }])?.type).toBe('warning');
    expect(summarizeImportOutcomes([{ status: 'failed' }])).toEqual({ type: 'error', title: 'Import failed', message: '0 of 1 file imported.' });
    expect(summarizeImportOutcomes([{ status: 'cancelled' }])?.title).toBe('Import cancelled');
  });
});
