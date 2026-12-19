import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { useWindowStore } from '@/store/windowStore';
import { CORPORATE_ACTION_WINDOW_ID } from '../workspace/CorporateActionManagedWindow';

describe('Task 6A manual checkpoint corrections', () => {
  it('uses the managed window without forcing maximization on open', () => {
    const managed = readFileSync(
      resolve(
        process.cwd(),
        'src/plugins/india-ca/corporateActions/workspace/CorporateActionManagedWindow.tsx',
      ),
      'utf8',
    );

    expect(CORPORATE_ACTION_WINDOW_ID).toBe('corporate-actions');
    expect(managed).toContain('<FloatingWindow');
    expect(managed).toContain('preserveChildrenWhenMinimized');
    expect(managed).toContain('openWindow(id)');
    expect(managed).not.toContain('maximizeWindow(id)');
  });

  it('preserves managed window state across minimize and restore with opt-in child preservation', () => {
    const id = 'task6a-preserve-minimized-test';
    const store = useWindowStore.getState();

    store.registerWindow({
      id,
      title: 'Task 6A test',
      bounds: { x: 10, y: 10, width: 640, height: 480 },
      minWidth: 320,
      minHeight: 240,
    });
    store.openWindow(id);
    store.minimizeWindow(id);

    try {
      expect(useWindowStore.getState().windows[id]?.isMinimized).toBe(true);

      const source = readFileSync(
        resolve(process.cwd(), 'src/components/FloatingWindow.tsx'),
        'utf8',
      );

      expect(source).toContain('preserveChildrenWhenMinimized?: boolean;');
      // 19 December 2026: keeping the contents is the rule for every window, not an opt-in.
      expect(source).toContain('preserveChildrenWhenMinimized = true');
      expect(source).toContain(
        'windowState.isMinimized && !preserveChildrenWhenMinimized',
      );
      expect(source).toContain(
        "display: windowState.isMinimized ? 'none' : 'flex'",
      );

      useWindowStore.getState().restoreWindow(id);
      expect(useWindowStore.getState().windows[id]?.isMinimized).toBe(false);
    } finally {
      useWindowStore.getState().unregisterWindow(id);
    }
  });

});
