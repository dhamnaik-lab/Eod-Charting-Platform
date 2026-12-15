import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  clearPatternScanCache,
  lookupPatternScanCache,
  storePatternScanCache,
  type PatternScanCacheScope,
} from '@/platform/patternScanCacheBridge';

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock('@/platform/tauriDesktop', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/platform/tauriDesktop')>(),
  getTauriCore: async () => ({ invoke }),
}));

const FP_A = 'a'.repeat(64);
const FP_B = 'b'.repeat(64);

const scope: PatternScanCacheScope = {
  databasePath: 'E:\\Data\\EOD DATABASE',
  basisKey: 'adjusted:d0:r1',
  rulesetHash: 'rules-1',
  includeCorporateActions: true,
};

const targets = [
  { exchange: 'NSE', symbol: 'M&M' },
  { exchange: 'NSE', symbol: 'NIFTY 50' },
  { exchange: 'BSE', symbol: '500325' },
];

afterEach(() => {
  vi.clearAllMocks();
});

describe('ACP-10 pattern scan cache bridge', () => {
  it('sends the guarded scope and pairs hits, cached no-matches and misses in request order', async () => {
    invoke.mockResolvedValueOnce({
      entries: [
        { exchange: 'NSE', symbol: 'M&M', fingerprint: FP_A, resultsJson: '[{"scannerId":"chart_flat_base"}]', lastBarDate: '2026-12-15', storedAtUtc: '2026-12-15 13:00:00' },
        { exchange: 'NSE', symbol: 'NIFTY 50', fingerprint: FP_B, resultsJson: '[]', lastBarDate: null, storedAtUtc: '2026-12-15 13:00:00' },
        { exchange: 'BSE', symbol: '500325', fingerprint: FP_A, resultsJson: null, lastBarDate: null, storedAtUtc: null },
      ],
      hits: 2,
      misses: 1,
    });

    const result = await lookupPatternScanCache(scope, targets);

    expect(invoke).toHaveBeenCalledWith('pattern_scan_cache_lookup', {
      input: {
        expectedDatabasePath: scope.databasePath,
        basisKey: 'adjusted:d0:r1',
        rulesetHash: 'rules-1',
        includeCorporateActions: true,
        targets,
      },
    });
    expect(result.available).toBe(true);
    expect(result.hits).toBe(2);
    expect(result.misses).toBe(1);
    expect(result.entries[0]).toMatchObject({ fingerprint: FP_A, results: [{ scannerId: 'chart_flat_base' }], lastBarDate: '2026-12-15' });
    expect(result.entries[1]).toMatchObject({ fingerprint: FP_B, results: [] });
    expect(result.entries[2]).toMatchObject({ fingerprint: FP_A, results: null, storedAtUtc: null });
  });

  it('treats an unresolved fingerprint or an unparseable cached list as a miss', async () => {
    invoke.mockResolvedValueOnce({
      entries: [
        { exchange: 'NSE', symbol: 'M&M', fingerprint: null, resultsJson: '[1]' },
        { exchange: 'NSE', symbol: 'NIFTY 50', fingerprint: FP_A, resultsJson: 'not json' },
        { exchange: 'BSE', symbol: '500325', fingerprint: FP_A, resultsJson: '{"not":"an array"}' },
      ],
    });
    const result = await lookupPatternScanCache(scope, targets);
    expect(result.available).toBe(true);
    expect(result.hits).toBe(0);
    expect(result.entries.map((entry) => entry.results)).toEqual([null, null, null]);
    expect(result.entries[0]!.fingerprint).toBeNull();
  });

  it('fails closed to all misses on transport errors and on replies that cannot be paired', async () => {
    invoke.mockRejectedValueOnce(new Error('The active database changed'));
    const failed = await lookupPatternScanCache(scope, targets);
    expect(failed.available).toBe(false);
    expect(failed.hits).toBe(0);
    expect(failed.entries.every((entry) => entry.fingerprint === null && entry.results === null)).toBe(true);

    invoke.mockResolvedValueOnce({ entries: [{ exchange: 'NSE', symbol: 'M&M', fingerprint: FP_A, resultsJson: '[1]' }] });
    expect((await lookupPatternScanCache(scope, targets)).available).toBe(false);

    invoke.mockResolvedValueOnce({
      entries: [
        { exchange: 'NSE', symbol: 'NIFTY 50', fingerprint: FP_A, resultsJson: '[1]' },
        { exchange: 'NSE', symbol: 'M&M', fingerprint: FP_A, resultsJson: '[1]' },
        { exchange: 'BSE', symbol: '500325', fingerprint: FP_A, resultsJson: '[1]' },
      ],
    });
    const reordered = await lookupPatternScanCache(scope, targets);
    expect(reordered.available).toBe(false);
    expect(reordered.hits).toBe(0);
  });

  it('never invokes with an invalid scope or an empty target list', async () => {
    expect((await lookupPatternScanCache({ ...scope, rulesetHash: 'rules/1' }, targets)).available).toBe(false);
    expect((await lookupPatternScanCache({ ...scope, basisKey: 'raw basis' }, targets)).available).toBe(false);
    expect((await lookupPatternScanCache({ ...scope, databasePath: '  ' }, targets)).available).toBe(false);
    expect((await lookupPatternScanCache(scope, [])).entries).toEqual([]);
    expect(await storePatternScanCache({ ...scope, rulesetHash: '' }, [])).toBeNull();
    expect(await clearPatternScanCache('')).toBeNull();
    expect(invoke).not.toHaveBeenCalled();
  });

  it('stores only entries that carry a valid fingerprint and never throws', async () => {
    invoke.mockResolvedValueOnce({ stored: 1, skippedOversized: 0, rulesetsEvicted: 0 });
    const stored = await storePatternScanCache(scope, [
      { exchange: 'NSE', symbol: 'M&M', fingerprint: FP_A, results: [{ scannerId: 'chart_flat_base' }], lastBarDate: '2026-12-15' },
      { exchange: 'NSE', symbol: 'NIFTY 50', fingerprint: 'unknown', results: [] },
    ]);
    expect(stored).toEqual({ stored: 1, skippedOversized: 0, rulesetsEvicted: 0 });
    expect(invoke).toHaveBeenCalledWith('pattern_scan_cache_store', {
      input: {
        expectedDatabasePath: scope.databasePath,
        basisKey: scope.basisKey,
        rulesetHash: scope.rulesetHash,
        entries: [
          { exchange: 'NSE', symbol: 'M&M', fingerprint: FP_A, resultsJson: '[{"scannerId":"chart_flat_base"}]', lastBarDate: '2026-12-15' },
        ],
      },
    });

    invoke.mockClear();
    expect(await storePatternScanCache(scope, [{ exchange: 'NSE', symbol: 'X', fingerprint: 'bad', results: [] }]))
      .toEqual({ stored: 0, skippedOversized: 0, rulesetsEvicted: 0 });
    expect(invoke).not.toHaveBeenCalled();

    invoke.mockRejectedValueOnce(new Error('disk full'));
    expect(await storePatternScanCache(scope, [{ exchange: 'NSE', symbol: 'X', fingerprint: FP_A, results: [] }])).toBeNull();
  });

  it('clears through the guarded command and reports failure as null', async () => {
    invoke.mockResolvedValueOnce({ removed: 7 });
    expect(await clearPatternScanCache(scope.databasePath)).toBe(7);
    expect(invoke).toHaveBeenCalledWith('pattern_scan_cache_clear', {
      input: { expectedDatabasePath: scope.databasePath },
    });
    invoke.mockRejectedValueOnce(new Error('no database'));
    expect(await clearPatternScanCache(scope.databasePath)).toBeNull();
  });
});
