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

  it('still renders nothing for a minimized window without the flag', () => {
    const html = renderToStaticMarkup(
      <FloatingWindow id={ID}>
        <input defaultValue="unsaved edit" />
      </FloatingWindow>,
    );
    expect(html).toBe('');
  });
});
