import { useEffect } from 'react';
import { NO_CLOSED_CHART_TAB_MESSAGE } from '@/features/charts/closedChartTabs';
import { useChartStore } from '@/store/chartStore';
import { keysBelongElsewhere } from './useChartHistoryShortcuts';

type ShortcutKeys = Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey'>;

/** UX-21: Ctrl+Shift+T. */
export function isReopenClosedTabKeys(event: ShortcutKeys): boolean {
  return (event.ctrlKey || event.metaKey) && event.shiftKey && !event.altKey && event.key.toLowerCase() === 't';
}

/** Brings back the tabs closed last, and says so when there are none. */
export function reopenClosedTab(): void {
  const store = useChartStore.getState();
  if (!store.reopenClosedChartTab()) store.addToast(NO_CLOSED_CHART_TAB_MESSAGE, 'info', 'Chart tabs');
}

/** Ctrl+Shift+T in the whole main window. Nothing happens while text is typed or a dialog is open. */
export function useReopenClosedTabShortcut(): void {
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (!isReopenClosedTabKeys(event) || event.defaultPrevented || keysBelongElsewhere(event.target)) return;
      event.preventDefault();
      reopenClosedTab();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);
}
