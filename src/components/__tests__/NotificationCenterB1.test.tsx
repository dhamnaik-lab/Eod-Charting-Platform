import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

// Smooth UI Phase 2 B1: status-bar bell, notification history and routing locks.

const storeState = vi.hoisted(() => ({
  notificationHistory: [
    { id: 'n1', message: 'Bhavcopy finished', type: 'success', title: 'Bhavcopy', source: 'bhavcopy', timestamp: 0 },
    { id: 'n2', message: 'Approve failed', type: 'error', source: 'corporate-actions', timestamp: 0 },
  ],
  notificationUnreadCount: 2,
  markNotificationsRead: () => undefined,
  clearNotificationHistory: () => undefined,
}));

vi.mock('@/store/chartStore', () => ({
  useChartStore: (selector: (state: typeof storeState) => unknown) => selector(storeState),
}));

import { NotificationCenterButton } from '../NotificationCenterButton';

const read = (relativePath: string) => readFileSync(resolve(process.cwd(), relativePath), 'utf8');

describe('NotificationCenterButton', () => {
  it('renders the bell with an unread badge and accessible label', () => {
    const html = renderToStaticMarkup(<NotificationCenterButton />);
    expect(html).toContain('aria-label="Notifications, 2 unread"');
    expect(html).toContain('data-testid="notification-unread-badge"');
    expect(html).toContain('aria-expanded="false"');
  });

  it('renders the history popover with source filters when open', () => {
    const html = renderToStaticMarkup(<NotificationCenterButton defaultOpen />);
    expect(html).toContain('role="dialog"');
    expect(html).toContain('aria-label="Notification history"');
    expect(html).toContain('Bhavcopy finished');
    expect(html).toContain('Approve failed');
    expect(html).toContain('Corporate Actions');
    expect(html).toContain('aria-pressed="true"');
  });
});

describe('toast routing locks', () => {
  it('keeps a single toast container', () => {
    expect(read('src/RootApp.tsx').match(/<ToastContainer\b/g)).toHaveLength(1);
  });

  it('pauses auto-dismiss on hover and keeps errors', () => {
    const source = read('src/components/ToastContainer.tsx');
    expect(source).toContain('onMouseEnter={() => setHovered(true)}');
    expect(source).toContain('getToastAutoDismissMs(toast.type)');
    expect(source).toContain('toasts.slice(-MAX_VISIBLE_TOASTS)');
  });

  it('mounts the bell in the status bar', () => {
    expect(read('src/components/StatusBar.tsx')).toContain('<NotificationCenterButton />');
  });

  it('routes Bhavcopy, Import and Corporate Actions results to notifications', () => {
    expect(read('src/plugins/india-bhavcopy/components/BhavcopyDownloadWindow.tsx')).toContain("source: 'bhavcopy'");
    expect(read('src/components/ImportDataDialog.tsx')).toContain("source: 'import'");
    expect(read('src/components/ImportIntradayCsvDialog.tsx')).toContain("source: 'import'");
    const ca = read('src/plugins/india-ca/components/CorporateActionHostDialog.tsx');
    expect(ca).toContain("source: 'corporate-actions'");
    for (const title of ["'Fetch from Officials'", "'Load & Validate'", "'Approve Ready'"]) {
      expect(ca).toContain(title);
    }
  });
});
