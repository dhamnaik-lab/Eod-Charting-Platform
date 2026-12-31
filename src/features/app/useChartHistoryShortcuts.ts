import { useEffect } from 'react';
import { useChartStore } from '@/store/chartStore';
import { isEditableKeyboardTarget } from './editableKeyboardTarget';

type ShortcutKeys = Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey'>;

/** Ctrl+Z takes back; Ctrl+Y and Ctrl+Shift+Z bring back. */
export function chartHistoryCommandForKeys(event: ShortcutKeys): 'undo' | 'redo' | null {
  if (!(event.ctrlKey || event.metaKey) || event.altKey) return null;
  const key = event.key.toLowerCase();
  if (key === 'z') return event.shiftKey ? 'redo' : 'undo';
  return key === 'y' && !event.shiftKey ? 'redo' : null;
}

/**
 * Whether the keys belong to something else: a text that is being typed, a separate window such as
 * the Scanner, or a dialog that covers the app. A window with `data-chart-keys` only works on the chart.
 */
export function keysBelongElsewhere(target: EventTarget | null): boolean {
  if (isEditableKeyboardTarget(target)) return true;
  if (document.querySelector('[aria-modal="true"]')) return true;
  return target instanceof HTMLElement && target.closest('[data-chart-keys]') === null && target.closest('[role="dialog"]') !== null;
}

/** Undo and redo from the keyboard, in the whole main window. */
export function useChartHistoryShortcuts(): void {
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      const command = chartHistoryCommandForKeys(event);
      if (!command || event.defaultPrevented || keysBelongElsewhere(event.target)) return;
      event.preventDefault();
      const { undoChartChange, redoChartChange } = useChartStore.getState();
      if (command === 'undo') undoChartChange();
      else redoChartChange();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);
}
