import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { dispatchMenuCommand, type MenuRouterChartHandle } from '@/features/app/menuCommandRouter';
import { isReopenClosedTabKeys } from '@/features/app/useReopenClosedTabShortcut';

// UX-21: Reopen closed tab from the keyboard, the command palette, a message and the menus.

const source = (path: string) => readFileSync(resolve(process.cwd(), path), 'utf8');
const keys = (key: string, over: Partial<Record<'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey', boolean>> = {}) => ({
  key, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...over,
});

describe('UX-21 Reopen closed tab', () => {
  it('is Ctrl+Shift+T, and nothing else', () => {
    expect(isReopenClosedTabKeys(keys('T', { ctrlKey: true, shiftKey: true }))).toBe(true);
    expect(isReopenClosedTabKeys(keys('t', { metaKey: true, shiftKey: true }))).toBe(true);
    expect(isReopenClosedTabKeys(keys('t', { ctrlKey: true }))).toBe(false);
    expect(isReopenClosedTabKeys(keys('T', { shiftKey: true }))).toBe(false);
    expect(isReopenClosedTabKeys(keys('T', { ctrlKey: true, shiftKey: true, altKey: true }))).toBe(false);
    expect(isReopenClosedTabKeys(keys('Z', { ctrlKey: true, shiftKey: true }))).toBe(false);
  });

  it('does nothing while text is typed or a dialog is open, by the rule of Undo and Redo', () => {
    const shortcut = source('src/features/app/useReopenClosedTabShortcut.ts');
    expect(shortcut).toContain('event.defaultPrevented || keysBelongElsewhere(event.target)');
    const history = source('src/features/app/useChartHistoryShortcuts.ts');
    expect(history).toContain('export function keysBelongElsewhere(');
    expect(history).toContain('event.defaultPrevented || keysBelongElsewhere(event.target)');
    expect(source('src/RootApp.tsx')).toContain('useReopenClosedTabShortcut();');
  });

  it('brings back the tabs of the message whose Undo was pressed, and says when there is nothing', () => {
    const reopenClosedChartTab = vi.fn((_entryId?: string) => true);
    const addToast = vi.fn();
    const handle = { reopenClosedChartTab, addToast } as unknown as MenuRouterChartHandle;

    dispatchMenuCommand('menu:reopenClosedTab', 'entry-7', handle);
    expect(reopenClosedChartTab).toHaveBeenLastCalledWith('entry-7');
    dispatchMenuCommand('menu:reopenClosedTab', undefined, handle);
    expect(reopenClosedChartTab).toHaveBeenLastCalledWith(undefined);
    expect(addToast).not.toHaveBeenCalled();

    reopenClosedChartTab.mockReturnValue(false);
    dispatchMenuCommand('menu:reopenClosedTab', undefined, handle);
    expect(addToast).toHaveBeenCalledWith('There is no closed tab to reopen.', 'info', 'Chart tabs');
  });

  it('is offered by the message, the command palette and the right-click menu of a tab', () => {
    expect(source('src/store/chartStore.ts'))
      .toContain("action: { label: 'Undo', commandId: 'menu:reopenClosedTab', payload: entry.id },");
    expect(source('src/components/CommandPalette.tsx')).toContain("name: 'Reopen Closed Tab'");
    const tabs = source('src/components/ChartTabs.tsx');
    expect(tabs).toContain('Reopen closed tab');
    expect(tabs).toContain('disabled={!canReopenClosedTab}');
  });
});
