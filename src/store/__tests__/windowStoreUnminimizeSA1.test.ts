import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useWindowStore } from '../windowStore';

const ID = 'sa1-window';
const BOUNDS = { x: 40, y: 30, width: 700, height: 500 };

function register() {
  vi.stubGlobal('window', { innerWidth: 1920, innerHeight: 1080 });
  useWindowStore.getState().registerWindow({ id: ID, title: ID, bounds: BOUNDS, minWidth: 300, minHeight: 200 });
  useWindowStore.getState().openWindow(ID);
}

afterEach(() => {
  useWindowStore.getState().unregisterWindow(ID);
  vi.unstubAllGlobals();
});

describe('SA-1 Fix 8: un-minimize keeps a maximized window maximized', () => {
  it('maximize -> minimize -> unminimize stays maximized with its saved bounds', () => {
    register();
    const store = useWindowStore.getState();
    store.maximizeWindow(ID);
    store.minimizeWindow(ID);
    expect(useWindowStore.getState().windows[ID]).toMatchObject({ isMinimized: true, isMaximized: true });

    useWindowStore.getState().unminimizeWindow(ID);
    const win = useWindowStore.getState().windows[ID]!;
    expect(win.isMinimized).toBe(false);
    expect(win.isMaximized).toBe(true);
    expect(win.previousBounds).toEqual(BOUNDS);
  });

  it('unminimize leaves a normal window at its bounds', () => {
    register();
    useWindowStore.getState().moveWindow(ID, 120, 90);
    useWindowStore.getState().minimizeWindow(ID);
    useWindowStore.getState().unminimizeWindow(ID);
    const win = useWindowStore.getState().windows[ID]!;
    expect(win).toMatchObject({ isMinimized: false, isMaximized: false });
    expect(win.bounds).toEqual({ ...BOUNDS, x: 120, y: 90 });
  });

  it('the title-bar Restore still un-maximizes and returns the previous bounds', () => {
    register();
    useWindowStore.getState().maximizeWindow(ID);
    useWindowStore.getState().restoreWindow(ID);
    const win = useWindowStore.getState().windows[ID]!;
    expect(win.isMaximized).toBe(false);
    expect(win.bounds).toEqual(BOUNDS);
  });

  it('tray and sidebar use unminimizeWindow, not restoreWindow', () => {
    for (const file of ['src/components/WindowTray.tsx', 'src/components/Sidebar.tsx']) {
      const source = readFileSync(resolve(process.cwd(), file), 'utf8');
      expect(source, file).toContain('unminimizeWindow(w.id);');
      expect(source, file).not.toContain('restoreWindow(w.id);');
    }
  });
});
