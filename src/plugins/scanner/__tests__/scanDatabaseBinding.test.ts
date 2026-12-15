import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { createScanDatabaseGuard, type ScanDatabaseStore } from '@/plugins/scanner/scanDatabaseGuard';
import { runCoreEodScannerBatch } from '@/plugins/scanner/scannerRunner';
import type { EodDataResult } from '@/platform';

// AUD-E-05: the TypeScript scan and the alert scan stop and discard their output
// when the active database changes, and read bars for the database they started on.
function fakeStore(initial: string | null) {
  let path = initial;
  const listeners = new Set<(state: { snapshot?: { activeDatabasePath?: string | null } | null }) => void>();
  const store: ScanDatabaseStore = {
    getState: () => ({ snapshot: path === null ? null : { activeDatabasePath: path } }),
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  return {
    store,
    listenerCount: () => listeners.size,
    switchTo: (next: string | null) => {
      path = next;
      for (const listener of [...listeners]) listener(store.getState());
    },
  };
}

const emptyBars = (symbol: string) =>
  ({ requestedSymbol: symbol, instrument: { symbol, exchange: 'NSE' }, bars: [] }) as unknown as EodDataResult;

describe('scan database guard', () => {
  it('stays unchanged while the same database is active', () => {
    const fake = fakeStore('db-a');
    const guard = createScanDatabaseGuard('db-a', fake.store);
    fake.switchTo('db-a');
    expect(guard.changed).toBe(false);
    guard.dispose();
  });

  it('reports a change once the database switches, even if it switches back', () => {
    const fake = fakeStore('db-a');
    const guard = createScanDatabaseGuard('db-a', fake.store);
    fake.switchTo('db-b');
    expect(guard.changed).toBe(true);
    fake.switchTo('db-a');
    expect(guard.changed).toBe(true);
    guard.dispose();
  });

  it('is already changed when the database differs at the start, and when it closes', () => {
    expect(createScanDatabaseGuard('db-a', fakeStore('db-b').store).changed).toBe(true);
    const fake = fakeStore('db-a');
    const guard = createScanDatabaseGuard('db-a', fake.store);
    fake.switchTo(null);
    expect(guard.changed).toBe(true);
  });

  it('stops listening after dispose, twice without error', () => {
    const fake = fakeStore('db-a');
    const guard = createScanDatabaseGuard('db-a', fake.store);
    expect(fake.listenerCount()).toBe(1);
    guard.dispose();
    guard.dispose();
    expect(fake.listenerCount()).toBe(0);
  });
});

describe('scanner run with a database guard', () => {
  const targets = [
    { symbol: 'AAA', exchange: 'NSE' },
    { symbol: 'BBB', exchange: 'NSE' },
    { symbol: 'CCC', exchange: 'NSE' },
  ];

  it('sends the starting database path with every bar read', async () => {
    const getEodData = vi.fn(async ({ symbol }: { symbol: string }) => emptyBars(symbol));
    await runCoreEodScannerBatch({ getEodData }, {
      targets, scannerIds: [], lookbackBars: 120, databasePath: 'db-a',
    });
    expect(getEodData).toHaveBeenCalledTimes(3);
    for (const call of getEodData.mock.calls) {
      expect(call[0]).toMatchObject({ databasePath: 'db-a' });
    }
  });

  it('stops reading symbols after the database changes mid-run', async () => {
    const fake = fakeStore('db-a');
    const guard = createScanDatabaseGuard('db-a', fake.store);
    const getEodData = vi.fn(async ({ symbol }: { symbol: string }) => {
      if (symbol === 'AAA') fake.switchTo('db-b');
      return emptyBars(symbol);
    });
    const output = await runCoreEodScannerBatch({ getEodData }, {
      targets, scannerIds: [], lookbackBars: 120, databasePath: 'db-a',
      shouldCancel: () => guard.changed,
    });
    expect(output.cancelled).toBe(true);
    expect(getEodData).toHaveBeenCalledTimes(1);
    expect(guard.changed).toBe(true);
    guard.dispose();
  });
});

describe('ScannerWindow scan paths', () => {
  const source = readFileSync('src/components/ScannerWindow.tsx', 'utf8');
  const section = (start: string, end: string) => {
    const from = source.indexOf(start);
    const to = source.indexOf(end, from + start.length);
    expect(from).toBeGreaterThan(-1);
    expect(to).toBeGreaterThan(from);
    return source.slice(from, to);
  };

  it('guards the default scan and keeps alert history out of a switched database', () => {
    const run = section('const handleRun = async', 'const handleRunAlertScan = async');
    expect(run).toContain('createScanDatabaseGuard(scanDatabasePath, useChartStore)');
    // Scan request, TypeScript runner, enrichment, and the ACP-10 scan cache check.
    expect(run.match(/databasePath: scanDatabasePath/g)?.length).toBe(4);
    expect(run.match(/cancelRequestedRef\.current \|\| databaseGuard\.changed/g)?.length).toBe(2);
    expect(run).toContain('databaseGuard.dispose()');
    // The second check sits between the settings re-read and the settings write.
    const reread = run.indexOf('const latestSettings = await readAppSettings()');
    const check = run.indexOf('databaseGuard.changed', reread);
    const write = run.indexOf('await writeAppSettings', reread);
    expect(reread).toBeGreaterThan(-1);
    expect(check).toBeGreaterThan(reread);
    expect(check).toBeLessThan(write);
  });

  it('guards the alert scan and keeps its history out of a switched database', () => {
    const alert = section('const handleRunAlertScan = async', 'const handleShowOnChart = async');
    expect(alert).toContain('createScanDatabaseGuard(scanDatabasePath, useChartStore)');
    expect(alert).toContain('databasePath: scanDatabasePath');
    expect(alert).toContain('cancelRequestedRef.current || databaseGuard.changed');
    expect(alert).toContain('databaseGuard.dispose()');
    const afterRun = alert.indexOf('await runCoreEodScannerBatch');
    const firstCheck = alert.indexOf('databaseGuard.changed', afterRun + 200);
    const reread = alert.indexOf('const latestSettings = await readAppSettings()');
    const secondCheck = alert.indexOf('databaseGuard.changed', reread);
    const write = alert.indexOf('await writeAppSettings', reread);
    expect(firstCheck).toBeGreaterThan(afterRun);
    expect(secondCheck).toBeGreaterThan(reread);
    expect(secondCheck).toBeLessThan(write);
  });
});
