import { afterEach, describe, expect, it, vi } from 'vitest';

async function loadWorkspace(panel: string | null, width: string | null = null) {
  vi.resetModules();
  const storage = new Map<string, string>();
  const key = 'eod-chart.sidebar.panel.v1';
  if (panel !== null) storage.set(key, panel);
  if (width !== null) storage.set('eod-chart.sidebar.width.v1', width);
  vi.stubGlobal('window', {
    localStorage: {
      getItem: (name: string) => storage.get(name) ?? null,
      setItem: (name: string, value: string) => storage.set(name, value),
    },
  });
  const { useWorkspaceStore } = await import('../workspaceStore');
  return { store: useWorkspaceStore, storage, key };
}

afterEach(() => vi.unstubAllGlobals());

describe('sidebar panel selection', () => {
  it('restores a supported panel and persists the next selection', async () => {
    const { store, storage, key } = await loadWorkspace('watchlist');
    expect(store.getState().sidebarPanel).toBe('watchlist');
    store.getState().setSidebarPanel('market-movers');
    expect(storage.get(key)).toBe('market-movers');
  });

  it.each([null, 'unknown'])('defaults to Symbols for stored panel %s', async (panel) => {
    const { store } = await loadWorkspace(panel);
    expect(store.getState().sidebarPanel).toBe('symbols');
  });
});

describe('sidebar width', () => {
  it.each([null, '', ' ', 'wide'])('uses the default, not the minimum, for stored width %j', async (width) => {
    const { store } = await loadWorkspace(null, width);
    expect(store.getState().sidebarWidth).toBe(280);
  });

  it.each([['285', 285], ['200', 200], ['120', 200], ['900', 320]])('keeps and clamps stored width %s', async (width, expected) => {
    const { store } = await loadWorkspace(null, width);
    expect(store.getState().sidebarWidth).toBe(expected);
  });

  it('shows the full watchlist row at the default width', async () => {
    const { store } = await loadWorkspace(null);
    const { getWatchlistTrailingMode } = await import('@/features/watchlists/watchlistRowVisuals');
    expect(getWatchlistTrailingMode(store.getState().sidebarWidth)).toBe('full');
  });
});
