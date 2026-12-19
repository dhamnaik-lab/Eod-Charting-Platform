import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Server rendering reads a Zustand store's initial state, so this file reads the live
// window state instead, to render a window that is open and minimized.
vi.mock('@/store/windowStore', async (importOriginal) => {
  const original = await importOriginal<typeof import('@/store/windowStore')>();
  const liveHook = Object.assign(
    (selector: (state: ReturnType<typeof original.useWindowStore.getState>) => unknown) =>
      selector(original.useWindowStore.getState()),
    original.useWindowStore,
  );
  return { ...original, useWindowStore: liveHook };
});

const { FloatingWindow } = await import('@/components/FloatingWindow');
const { useWindowStore } = await import('@/store/windowStore');

// Review item 1 (17 December 2026): minimizing a window must not throw away unsaved edits.
const ID = 'review-1-window';

beforeEach(() => {
  vi.stubGlobal('window', { innerWidth: 1920, innerHeight: 1080 });
  const store = useWindowStore.getState();
  store.registerWindow({ id: ID, title: 'Review 1', bounds: { x: 10, y: 10, width: 400, height: 300 }, minWidth: 200, minHeight: 150 });
  store.openWindow(ID);
  store.minimizeWindow(ID);
});

afterEach(() => {
  useWindowStore.getState().unregisterWindow(ID);
  vi.unstubAllGlobals();
});

describe('Review item 1: a minimized window keeps its contents', () => {
  it('keeps the contents mounted but hidden when preserveChildrenWhenMinimized is set', () => {
    const html = renderToStaticMarkup(
      <FloatingWindow id={ID} preserveChildrenWhenMinimized>
        <input defaultValue="unsaved edit" />
      </FloatingWindow>,
    );
    expect(html).toContain('unsaved edit');
    expect(html).toContain('display:none');
  });

  // 19 December 2026: the owner minimized File > Import Data and found the
  // time zone and the duplicate rule of its part gone after the restore. Keeping
  // the contents is the rule for every window, with or without the flag.
  it('keeps the contents of a minimized window that passes no flag', () => {
    const html = renderToStaticMarkup(
      <FloatingWindow id={ID}>
        <input defaultValue="unsaved edit" />
      </FloatingWindow>,
    );
    expect(html).toContain('unsaved edit');
    expect(html).toContain('display:none');
  });

  it('throws the contents away only when a window asks for it', () => {
    const html = renderToStaticMarkup(
      <FloatingWindow id={ID} preserveChildrenWhenMinimized={false}>
        <input defaultValue="unsaved edit" />
      </FloatingWindow>,
    );
    expect(html).toBe('');
  });

  it('shows the contents again, not hidden, after the restore', () => {
    useWindowStore.getState().unminimizeWindow(ID);
    const html = renderToStaticMarkup(
      <FloatingWindow id={ID}>
        <input defaultValue="unsaved edit" />
      </FloatingWindow>,
    );
    expect(html).toContain('unsaved edit');
    expect(html).not.toContain('display:none');
  });

  it('still renders nothing for a closed window, so a closed window starts fresh', () => {
    useWindowStore.getState().closeWindow(ID);
    const html = renderToStaticMarkup(
      <FloatingWindow id={ID}>
        <input defaultValue="unsaved edit" />
      </FloatingWindow>,
    );
    expect(html).toBe('');
  });
});

describe('every floating window of the app keeps its contents while minimized', () => {
  const files: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) {
        if (name !== '__tests__' && name !== 'node_modules') walk(path);
      } else if (name.endsWith('.tsx')) files.push(path);
    }
  };
  walk(join(process.cwd(), 'src'));
  const hosts = files.filter((path) => /<FloatingWindow\b/.test(readFileSync(path, 'utf8')));

  it('finds the windows of the app', () => {
    expect(hosts.length).toBeGreaterThanOrEqual(29);
    expect(hosts.some((path) => path.endsWith('ImportDataDialog.tsx'))).toBe(true);
    expect(hosts.some((path) => path.endsWith('ScannerWindow.tsx'))).toBe(true);
  });

  it('has no window that asks for its contents to be thrown away', () => {
    for (const path of hosts) {
      expect(readFileSync(path, 'utf8'), path).not.toMatch(/preserveChildrenWhenMinimized=\{\s*false\s*\}/);
    }
  });
});
