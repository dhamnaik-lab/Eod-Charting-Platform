import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  loadWatchlistImportService,
  registerWatchlistImportService,
  type WatchlistImportService,
} from '@/features/watchlists/watchlistImportService';

const serviceOf = (name: string): WatchlistImportService => ({
  runImport: async () => ({
    createdWatchlists: [],
    replacedWatchlists: [],
    skippedExistingWatchlists: [],
    removedDuplicateWatchlists: [],
    unresolvedMembers: [],
    selectWatchlistId: null,
  }),
  runUpdate: async () => ({
    watchlistName: name,
    sourceKey: null,
    added: 0,
    removed: 0,
    unchanged: 0,
    unresolvedCount: 0,
  }),
});

function sourceFiles(directory: string): string[] {
  return readdirSync(directory).flatMap((name) => {
    const path = join(directory, name);
    if (statSync(path).isDirectory()) return name === '__tests__' ? [] : sourceFiles(path);
    return /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : [];
  });
}

describe('watchlist import service', () => {
  it('refuses with a reason while no plugin offers it', async () => {
    await expect(loadWatchlistImportService()).rejects.toThrow(
      'The plugin for imported watchlists is not running. Check Settings > Plugins.',
    );
  });

  it('is loaded on first use and goes away with its plugin', async () => {
    let loads = 0;
    const service = serviceOf('first');
    const unregister = registerWatchlistImportService(async () => {
      loads += 1;
      return service;
    });
    expect(loads).toBe(0);
    expect(await loadWatchlistImportService()).toBe(service);
    expect(loads).toBe(1);
    unregister();
    await expect(loadWatchlistImportService()).rejects.toThrow('is not running');
  });

  it('keeps the service of a newer start when an older one ends late', async () => {
    const newer = serviceOf('newer');
    const endOlder = registerWatchlistImportService(async () => serviceOf('older'));
    const endNewer = registerWatchlistImportService(async () => newer);
    endOlder();
    expect(await loadWatchlistImportService()).toBe(newer);
    endNewer();
    await expect(loadWatchlistImportService()).rejects.toThrow('is not running');
  });
});

describe('the core does not depend on the India plugins', () => {
  it('imports them nowhere outside src/plugins', () => {
    const root = resolve(process.cwd(), 'src');
    const offenders = sourceFiles(root)
      .filter((path) => !relative(root, path).startsWith('plugins'))
      .filter((path) => /['"][^'"]*plugins\/india-/.test(readFileSync(path, 'utf8')))
      .map((path) => relative(root, path));
    expect(offenders).toEqual([]);
  });
});
