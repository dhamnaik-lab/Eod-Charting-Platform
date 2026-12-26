import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createBlankChartTab } from '@/features/charts/chartTabWorkspaceService';
import { createWorkspaceAutosaveQueue } from '@/features/workspace/workspaceAutosaveQueue';
import { stringifyWorkspaceState } from '@/features/workspace/workspacePersistence';
import {
  WORKSPACE_BEFORE_GROUPS_SETTING_KEY,
  WORKSPACE_SETTING_KEY,
  createWorkspaceLayoutWriter,
  keepWorkspaceLayoutFromBeforeGroups,
} from '@/features/workspace/workspaceService';

// UX-25, part 3: the stored layout is copied before the first save in the new form.

/** Two databases with their own settings. A write that names another database than the open one is refused. */
const desktop = vi.hoisted(() => {
  const state = {
    open: 'db-A',
    settings: { 'db-A': new Map<string, string>(), 'db-B': new Map<string, string>() } as Record<string, Map<string, string>>,
    writes: [] as Array<{ database: string; key: string; value: string; expectedDatabasePath?: string }>,
    reads: [] as string[],
    failCopies: 0,
  };
  const api = {
    getSetting: async (key: string) => {
      state.reads.push(key);
      return state.settings[state.open]!.get(key) ?? null;
    },
    setSetting: async (input: { key: string; value: string; expectedDatabasePath?: string }) => {
      if (input.expectedDatabasePath && input.expectedDatabasePath !== state.open) throw new Error('WORKSPACE_DATABASE_CHANGED');
      if (input.key.endsWith('.before-groups') && state.failCopies > 0) {
        state.failCopies -= 1;
        throw new Error('disk is full');
      }
      state.settings[state.open]!.set(input.key, input.value);
      state.writes.push({ database: state.open, ...input });
      return { success: true };
    },
  };
  return { state, api };
});
vi.mock('@/platform', () => ({ getDesktopApi: () => desktop.api, requireDesktopApi: () => desktop.api }));

const source = (path: string) => readFileSync(resolve(process.cwd(), path), 'utf8').replace(/\r\n/g, '\n');

const workspace = { chartTabs: [{ ...createBlankChartTab(1), id: 'a' }, { ...createBlankChartTab(2), id: 'b' }], activeChartTabId: 'a' };
const OLD = stringifyWorkspaceState({ ...workspace, workspaceLayoutMode: 'tile' });
const NEW = stringifyWorkspaceState({ ...workspace, workspaceLayoutMode: 'tile', chartGroupsGrid: '2x1' });
const NEWER = stringifyWorkspaceState({ ...workspace, workspaceLayoutMode: 'tile', chartGroupsGrid: '2x2' });

const keysWritten = () => desktop.state.writes.map((write) => `${write.database}:${write.key}`);

/** The save queue of the store, with the writer that the store gives it. */
function saving(databasePath: () => string | null) {
  const failures: unknown[] = [];
  const writer = createWorkspaceLayoutWriter();
  const queue = createWorkspaceAutosaveQueue({
    write: (signature) => {
      const path = databasePath();
      return path ? writer.write(signature, path) : Promise.reject(new Error('no database'));
    },
    onFailure: (error) => failures.push(error),
    onRecovered: () => undefined,
    retryDelayMs: 1000,
  });
  return { queue, writer, failures };
}

beforeEach(() => {
  desktop.state.open = 'db-A';
  desktop.state.settings = { 'db-A': new Map(), 'db-B': new Map() };
  desktop.state.writes = [];
  desktop.state.reads = [];
  desktop.state.failCopies = 0;
});
afterEach(() => vi.useRealTimers());

describe('UX-25 the copy of the layout from before the groups', () => {
  it('has its own settings key, which does not clear the price cache', () => {
    expect(WORKSPACE_BEFORE_GROUPS_SETTING_KEY).toBe('workspace.chartLayout.v1.before-groups');
    const bridge = source('src/platform/tauriDesktop.ts');
    const keys = bridge.slice(bridge.indexOf('const NON_PRICE_MUTATING_SETTING_KEYS = new Set(['), bridge.indexOf('async function tauriInvoke'));
    expect(keys).toContain('WORKSPACE_BEFORE_GROUPS_SETTING_KEY,');
    expect(keys).toContain('WORKSPACE_SETTING_KEY,');
  });

  it('copies a stored text without groups, with the database it belongs to', async () => {
    desktop.state.settings['db-A']!.set(WORKSPACE_SETTING_KEY, OLD);
    expect(await keepWorkspaceLayoutFromBeforeGroups('db-A')).toBe(true);
    expect(desktop.state.writes).toEqual([
      { database: 'db-A', key: WORKSPACE_BEFORE_GROUPS_SETTING_KEY, value: OLD, expectedDatabasePath: 'db-A' },
    ]);
    // The stored layout itself is not touched by the copy.
    expect(desktop.state.settings['db-A']!.get(WORKSPACE_SETTING_KEY)).toBe(OLD);
  });

  it('copies a text that cannot be read too, and nothing for a new database or a text with groups', async () => {
    desktop.state.settings['db-A']!.set(WORKSPACE_SETTING_KEY, 'not a layout {');
    expect(await keepWorkspaceLayoutFromBeforeGroups('db-A')).toBe(true);
    expect(desktop.state.settings['db-A']!.get(WORKSPACE_BEFORE_GROUPS_SETTING_KEY)).toBe('not a layout {');

    desktop.state.writes = [];
    desktop.state.settings['db-A']!.delete(WORKSPACE_SETTING_KEY);
    expect(await keepWorkspaceLayoutFromBeforeGroups('db-A')).toBe(false);
    desktop.state.settings['db-A']!.set(WORKSPACE_SETTING_KEY, NEW);
    expect(await keepWorkspaceLayoutFromBeforeGroups('db-A')).toBe(false);
    expect(desktop.state.writes).toEqual([]);
  });

  it('writes the copy before the new form, and checks only once', async () => {
    desktop.state.settings['db-A']!.set(WORKSPACE_SETTING_KEY, OLD);
    const { queue } = saving(() => 'db-A');
    queue.markRestored(NEW);

    await queue.saveNow(NEWER);
    expect(keysWritten()).toEqual([`db-A:${WORKSPACE_BEFORE_GROUPS_SETTING_KEY}`, `db-A:${WORKSPACE_SETTING_KEY}`]);
    expect(desktop.state.settings['db-A']!.get(WORKSPACE_BEFORE_GROUPS_SETTING_KEY)).toBe(OLD);
    expect(desktop.state.settings['db-A']!.get(WORKSPACE_SETTING_KEY)).toBe(NEWER);

    await queue.saveNow(NEW);
    await queue.saveNow(NEWER);
    expect(keysWritten().slice(2)).toEqual([`db-A:${WORKSPACE_SETTING_KEY}`, `db-A:${WORKSPACE_SETTING_KEY}`]);
    // One read of the stored text for the whole time the database is open.
    expect(desktop.state.reads).toEqual([WORKSPACE_SETTING_KEY]);
    // The copy is still the layout from before.
    expect(desktop.state.settings['db-A']!.get(WORKSPACE_BEFORE_GROUPS_SETTING_KEY)).toBe(OLD);
  });

  it('does not save the new form when the copy fails, reports it, and tries again', async () => {
    vi.useFakeTimers();
    desktop.state.settings['db-A']!.set(WORKSPACE_SETTING_KEY, OLD);
    desktop.state.failCopies = 1;
    const { queue, failures } = saving(() => 'db-A');
    queue.markRestored(NEW);

    queue.autosave(NEWER);
    await vi.advanceTimersByTimeAsync(10);
    expect(desktop.state.writes).toEqual([]);
    expect(desktop.state.settings['db-A']!.get(WORKSPACE_SETTING_KEY)).toBe(OLD);
    expect(failures.map(String)).toEqual(['Error: disk is full']);
    expect(queue.getPersistedSignature()).toBe(NEW);

    await vi.advanceTimersByTimeAsync(1100);
    expect(keysWritten()).toEqual([`db-A:${WORKSPACE_BEFORE_GROUPS_SETTING_KEY}`, `db-A:${WORKSPACE_SETTING_KEY}`]);
    expect(queue.getPersistedSignature()).toBe(NEWER);
  });

  it('puts neither the copy nor the save into another database that was opened in between', async () => {
    const otherLayout = stringifyWorkspaceState({ chartTabs: [{ ...createBlankChartTab(1), id: 'other' }], activeChartTabId: 'other' });
    desktop.state.settings['db-A']!.set(WORKSPACE_SETTING_KEY, OLD);
    desktop.state.settings['db-B']!.set(WORKSPACE_SETTING_KEY, otherLayout);
    const { queue } = saving(() => 'db-A');
    queue.markRestored(NEW);

    // The save still belongs to database A; database B is open by the time it is written.
    desktop.state.open = 'db-B';
    await expect(queue.saveNow(NEWER)).rejects.toThrow('WORKSPACE_DATABASE_CHANGED');
    expect(desktop.state.writes).toEqual([]);
    expect([...desktop.state.settings['db-B']!]).toEqual([[WORKSPACE_SETTING_KEY, otherLayout]]);
    expect([...desktop.state.settings['db-A']!]).toEqual([[WORKSPACE_SETTING_KEY, OLD]]);
  });

  it('checks the stored layout again after another workspace was restored', async () => {
    desktop.state.settings['db-A']!.set(WORKSPACE_SETTING_KEY, OLD);
    desktop.state.settings['db-B']!.set(WORKSPACE_SETTING_KEY, OLD);
    let path = 'db-A';
    const { queue, writer } = saving(() => path);
    queue.markRestored(NEW);
    await queue.saveNow(NEWER);

    desktop.state.open = 'db-B';
    path = 'db-B';
    writer.workspaceRestored();
    queue.markRestored(NEW);
    await queue.saveNow(NEWER);
    expect(keysWritten().slice(2)).toEqual([`db-B:${WORKSPACE_BEFORE_GROUPS_SETTING_KEY}`, `db-B:${WORKSPACE_SETTING_KEY}`]);
  });

  it('writes nothing when a database is only opened', async () => {
    desktop.state.settings['db-A']!.set(WORKSPACE_SETTING_KEY, OLD);
    const { queue } = saving(() => 'db-A');
    // At a restore, the text that a save would give is taken as the stored one.
    queue.markRestored(NEW);
    queue.autosave(NEW);
    await queue.saveNow(NEW);
    expect(desktop.state.writes).toEqual([]);
    expect(desktop.state.reads).toEqual([]);

    const store = source('src/store/chartStore.ts');
    expect(store).toContain('return layoutWriter.write(signature, workspaceDatabasePath);');
    expect(store).toContain('layoutWriter.workspaceRestored();');
    // Layouts saved by name are not written here; they change only when they are saved again.
    expect(source('src/features/workspace/workspaceService.ts')).not.toContain('saveLayout');
  });
});
