import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  PATTERN_SCAN_RULESET_VERSION,
  buildPatternScanBasisKey,
  buildPatternScanRulesetHash,
  cacheErrorsOfRun,
  evaluatePatternScanCacheEligibility,
  formatPatternScanCacheStatus,
  mergeCachedAndFreshResults,
  planCachedPatternScan,
  storeScannedPatternResults,
  type PatternScanCacheBridge,
  type PatternScanCacheRunInput,
} from '@/features/scanner/patternScanCache';
import type { EodAlertRule } from '@/features/alerts/eodAlerts';
import type { ScannerResult, ScannerRunTarget } from '@/features/scanner/types';
import type { PatternScanCacheScope } from '@/platform/patternScanCacheBridge';

/**
 * Detection rules are pinned here. If this hash changes, pattern detection output changed:
 * bump `PATTERN_SCAN_RULESET_VERSION` so existing cache entries are not reused, then update
 * both values below. The version is also bumped by hand for scoring or lifecycle changes
 * that leave the fixtures unchanged (version 2: QS-1 quality-scoring rewrite; version 3: MED01 /
 * MED02 medium Double/Triple and MW01 medium wedge passes, which added detections that the
 * parity fixtures do not cover; version 4: SCN-3 base lengths, covered by their own fixture).
 */
const PINNED_RULESET = {
  version: 5,
  fixtureHash: '3a0cbc956197fffd9a6006a5e15898b29b22ba5323b9c801e6de0b7e40912f4b',
};

const RULESET_FIXTURES = [
  'nativeChartPatterns50ParityFixtures.v1.json',
  'nativeChartPatternsAcp07Batch1ParityFixtures.v1.json',
  'nativeCandlestickParityFixtures.v1.json',
  'nativeCoreMetadataParityFixtures.v1.json',
  'commonGapParityFixtures.v1.json',
  'breakawayGapParityFixtures.v1.json',
  'runawayGapParityFixtures.v1.json',
  'exhaustionGapParityFixtures.v1.json',
  'chartPatternLengthParityFixtures.v1.json',
];

function fixtureHash(): string {
  const hash = createHash('sha256');
  for (const name of RULESET_FIXTURES) {
    const text = readFileSync(resolve(process.cwd(), 'src/features/scanner/fixtures', name), 'utf8');
    hash.update(name);
    hash.update('\0');
    // Line endings differ between checkouts; the content must not.
    hash.update(text.replace(/\r\n/g, '\n'));
    hash.update('\0');
  }
  return hash.digest('hex');
}

const DATABASE_A = 'E:\\Data\\DB-A';
const DATABASE_B = 'E:\\Data\\DB-B';

const baseInput: PatternScanCacheRunInput = {
  databasePath: DATABASE_A,
  scannerIds: ['chart_flat_base', 'chart_cup_handle', 'nr7'],
  selectedChartPatternIds: ['chart_flat_base', 'chart_cup_handle'],
  includeDeveloping: true,
  lookbackBars: 260,
  evaluateHistory: false,
  toDate: null,
  priceBasis: 'adjusted',
  includeDividendAdjustments: false,
  includeRightsAdjustments: true,
  nativeBackend: true,
  alertRules: [],
};

const targets: ScannerRunTarget[] = [
  { exchange: 'NSE', symbol: 'M&M' },
  { exchange: 'NSE', symbol: 'INFY' },
  { exchange: 'NSE', symbol: 'NIFTY 50' },
];

function result(symbol: string, scannerId = 'chart_flat_base', date = '2026-12-15'): ScannerResult {
  return {
    symbol,
    exchange: 'NSE',
    scannerId,
    scannerName: scannerId === 'nr7' ? 'NR7' : 'Flat Base',
    categoryId: 'chart',
    categoryName: 'Chart',
    date,
    matched: true,
    reasons: [],
    values: {},
    warnings: [],
    source: 'eod_data',
    generatedAt: '2026-12-15T00:00:00.000Z',
  } as unknown as ScannerResult;
}

function fingerprintOf(seed: string): string {
  return createHash('sha256').update(seed).digest('hex');
}

/**
 * In-memory stand-in for the Rust store with the same hit rule: a row is returned only when
 * the database, basis, ruleset and the symbol's current fingerprint all match.
 */
function createFakeStore() {
  const rows = new Map<string, { fingerprint: string; results: unknown[] }>();
  const dataVersion = new Map<string, number>();
  const unresolved = new Set<string>();
  let available = true;
  const rowKey = (scope: PatternScanCacheScope, exchange: string, symbol: string) =>
    [scope.databasePath, scope.basisKey, scope.rulesetHash, exchange.toUpperCase(), symbol.toUpperCase()].join('|');
  const currentFingerprint = (scope: PatternScanCacheScope, symbol: string): string | null => {
    if (unresolved.has(symbol)) return null;
    const actions = scope.includeCorporateActions ? 'with-actions' : 'raw';
    return fingerprintOf(`${scope.databasePath}|${symbol}|${dataVersion.get(symbol) ?? 0}|${actions}`);
  };
  const bridge: PatternScanCacheBridge = {
    lookup: async (scope, lookupTargets) => {
      if (!available) {
        return {
          available: false,
          entries: lookupTargets.map((target) => ({ ...target, fingerprint: null, results: null, lastBarDate: null, storedAtUtc: null })),
          hits: 0,
          misses: lookupTargets.length,
        };
      }
      let hits = 0;
      const entries = lookupTargets.map((target) => {
        const fingerprint = currentFingerprint(scope, target.symbol);
        const row = rows.get(rowKey(scope, target.exchange, target.symbol));
        const hit = Boolean(fingerprint && row && row.fingerprint === fingerprint);
        if (hit) hits += 1;
        return {
          ...target,
          fingerprint,
          results: hit ? structuredClone(row!.results) : null,
          lastBarDate: null,
          storedAtUtc: hit ? '2026-12-15 00:00:00' : null,
        };
      });
      return { available: true, entries, hits, misses: lookupTargets.length - hits };
    },
    store: async (scope, entries) => {
      for (const entry of entries) {
        rows.set(rowKey(scope, entry.exchange, entry.symbol), {
          fingerprint: entry.fingerprint,
          results: structuredClone([...entry.results]),
        });
      }
      return { stored: entries.length, skippedOversized: 0, rulesetsEvicted: 0 };
    },
  };
  return {
    bridge,
    rows,
    /** A new bar, quote edit or corporate action for `symbol`. */
    changeData: (symbol: string) => dataVersion.set(symbol, (dataVersion.get(symbol) ?? 0) + 1),
    setUnresolved: (symbol: string) => unresolved.add(symbol),
    setAvailable: (value: boolean) => {
      available = value;
    },
    corrupt: (symbol: string, results: unknown[]) => {
      for (const [key, row] of rows) {
        if (key.endsWith(`|${symbol.toUpperCase()}`)) rows.set(key, { ...row, results });
      }
    },
  };
}

/** One full scan: plan, "scan" the misses with `scanSymbol`, store, merge. */
async function runScan(
  store: ReturnType<typeof createFakeStore>,
  input: PatternScanCacheRunInput,
  scanSymbol: (symbol: string) => ScannerResult[],
  errors: string[] = [],
) {
  const plan = await planCachedPatternScan(input, targets, store.bridge);
  const fresh = plan.missTargets.flatMap((target) => scanSymbol(target.symbol));
  const outcome = await storeScannedPatternResults(plan, fresh, errors, store.bridge);
  return {
    plan,
    outcome,
    scanned: plan.missTargets.map((target) => target.symbol),
    results: mergeCachedAndFreshResults(plan.cachedResults, fresh),
  };
}

const scanInfyOnly = (symbol: string) => (symbol === 'INFY' ? [result('INFY')] : []);

describe('ACP-10 pattern scan cache: eligibility and keys', () => {
  it('pins the ruleset version to the parity fixtures', () => {
    expect(PATTERN_SCAN_RULESET_VERSION).toBe(PINNED_RULESET.version);
    expect(
      fixtureHash(),
      'Detection fixtures changed: bump PATTERN_SCAN_RULESET_VERSION and update PINNED_RULESET.',
    ).toBe(PINNED_RULESET.fixtureHash);
  });

  it('is eligible only for built-in scanners on the latest bars with no enabled alert rules', () => {
    expect(evaluatePatternScanCacheEligibility(baseInput)).toEqual({ eligible: true });
    const bypass = (patch: Partial<PatternScanCacheRunInput>) =>
      evaluatePatternScanCacheEligibility({ ...baseInput, ...patch });
    expect(bypass({ databasePath: null }).eligible).toBe(false);
    expect(bypass({ scannerIds: [] }).eligible).toBe(false);
    expect(bypass({ toDate: '2026-12-01' })).toEqual({ eligible: false, reason: 'a To Date is set' });
    expect(bypass({ scannerIds: ['chart_flat_base', 'signal_active_custom_rules'] }).eligible).toBe(false);
    expect(bypass({ scannerIds: ['plugin.vendor.scanner'] }).eligible).toBe(false);
    expect(bypass({ scannerIds: ['top_gainers'] }).eligible).toBe(false);
    const enabledRule = { id: 'r1', enabled: true } as EodAlertRule;
    const disabledRule = { id: 'r2', enabled: false } as EodAlertRule;
    expect(bypass({ alertRules: [enabledRule] })).toEqual({ eligible: false, reason: 'alert rules are enabled' });
    expect(bypass({ alertRules: [disabledRule] }).eligible).toBe(true);
    expect(bypass({ evaluateHistory: true }).eligible).toBe(true);
  });

  it('separates price bases and hashes every setting that changes the results', async () => {
    expect(buildPatternScanBasisKey({ priceBasis: 'raw' })).toBe('raw');
    expect(buildPatternScanBasisKey(baseInput)).toBe('adjusted:d0:r1');
    expect(buildPatternScanBasisKey({ ...baseInput, includeDividendAdjustments: true })).toBe('adjusted:d1:r1');

    const base = await buildPatternScanRulesetHash(baseInput);
    expect(base).toMatch(/^[0-9a-f]{64}$/);
    // Selection order and duplicates do not matter.
    expect(
      await buildPatternScanRulesetHash({
        ...baseInput,
        scannerIds: ['nr7', 'chart_cup_handle', 'chart_flat_base', 'nr7'],
        selectedChartPatternIds: ['chart_cup_handle', 'chart_flat_base'],
      }),
    ).toBe(base);
    // The database, basis and alert rules are not part of the ruleset hash.
    expect(await buildPatternScanRulesetHash({ ...baseInput, databasePath: DATABASE_B, priceBasis: 'raw' })).toBe(base);

    const variants: Array<Partial<PatternScanCacheRunInput>> = [
      { scannerIds: ['chart_flat_base', 'chart_cup_handle'] },
      { selectedChartPatternIds: ['chart_flat_base'] },
      { includeDeveloping: false },
      { lookbackBars: 520 },
      { lookbackBars: null },
      { evaluateHistory: true },
      { nativeBackend: false },
    ];
    const hashes = await Promise.all(variants.map((patch) => buildPatternScanRulesetHash({ ...baseInput, ...patch })));
    expect(new Set([base, ...hashes]).size).toBe(variants.length + 1);
  });
});

describe('ACP-10 pattern scan cache: incremental invalidation', () => {
  it('scans everything once, then serves an unchanged universe entirely from the cache', async () => {
    const store = createFakeStore();
    const first = await runScan(store, baseInput, scanInfyOnly);
    expect(first.plan.active).toBe(true);
    expect(first.scanned).toEqual(['M&M', 'INFY', 'NIFTY 50']);
    expect(first.outcome.stored).toBe(3);

    const second = await runScan(store, baseInput, () => {
      throw new Error('an unchanged universe must not be rescanned');
    });
    expect(second.scanned).toEqual([]);
    expect(second.plan.hitTargets).toHaveLength(3);
    expect(second.results).toEqual(first.results);
    expect(formatPatternScanCacheStatus(second.plan)).toContain('3 symbols reused, 0 rescanned');
  });

  it('rescans only the symbol whose data changed after a Bhavcopy or quote edit', async () => {
    const store = createFakeStore();
    await runScan(store, baseInput, scanInfyOnly);
    store.changeData('M&M');

    const next = await runScan(store, baseInput, (symbol) => [result(symbol, 'chart_cup_handle')]);
    expect(next.scanned).toEqual(['M&M']);
    expect(next.results.map((item) => `${item.symbol}:${item.scannerId}`).sort()).toEqual([
      'INFY:chart_flat_base',
      'M&M:chart_cup_handle',
    ]);

    // The refreshed symbol is cached again under its new fingerprint.
    const after = await runScan(store, baseInput, () => {
      throw new Error('nothing changed');
    });
    expect(after.scanned).toEqual([]);
    expect(after.results).toHaveLength(2);
  });

  it('never reuses results across a database switch, a price-basis change or a ruleset change', async () => {
    const store = createFakeStore();
    await runScan(store, baseInput, scanInfyOnly);

    for (const patch of [
      { databasePath: DATABASE_B },
      { priceBasis: 'raw' as const },
      { includeDividendAdjustments: true },
      { lookbackBars: 520 },
      { includeDeveloping: false },
      { scannerIds: ['chart_flat_base'], selectedChartPatternIds: ['chart_flat_base'] },
    ] satisfies Array<Partial<PatternScanCacheRunInput>>) {
      const plan = await planCachedPatternScan({ ...baseInput, ...patch }, targets, store.bridge);
      expect(plan.active, JSON.stringify(patch)).toBe(true);
      expect(plan.hitTargets, JSON.stringify(patch)).toHaveLength(0);
      expect(plan.cachedResults, JSON.stringify(patch)).toHaveLength(0);
    }

    // The original context is still intact.
    expect((await planCachedPatternScan(baseInput, targets, store.bridge)).hitTargets).toHaveLength(3);
  });

  it('scans every target and stores nothing when the cache is bypassed or unavailable', async () => {
    const store = createFakeStore();
    store.setAvailable(false);
    const unavailable = await runScan(store, baseInput, scanInfyOnly);
    expect(unavailable.plan.active).toBe(false);
    expect(unavailable.scanned).toEqual(['M&M', 'INFY', 'NIFTY 50']);
    expect(unavailable.outcome.stored).toBe(0);
    expect(store.rows.size).toBe(0);

    store.setAvailable(true);
    const bypassed = await runScan(store, { ...baseInput, toDate: '2026-12-01' }, scanInfyOnly);
    expect(bypassed.plan.active).toBe(false);
    expect(bypassed.plan.bypassReason).toBe('a To Date is set');
    expect(bypassed.scanned).toHaveLength(3);
    expect(store.rows.size).toBe(0);
    expect(formatPatternScanCacheStatus(bypassed.plan)).toBe('Scan cache not used: a To Date is set.');

    const duplicates = await planCachedPatternScan(baseInput, [...targets, { exchange: 'nse', symbol: 'infy' }], store.bridge);
    expect(duplicates.active).toBe(false);
    expect(duplicates.missTargets).toHaveLength(4);
  });

  it('treats a cached list that is not this symbol\'s scanner results as a miss', async () => {
    const store = createFakeStore();
    await runScan(store, baseInput, scanInfyOnly);
    store.corrupt('INFY', [result('TCS')]);
    store.corrupt('M&M', [{ unexpected: true }]);
    const plan = await planCachedPatternScan(baseInput, targets, store.bridge);
    expect(plan.missTargets.map((target) => target.symbol)).toEqual(['M&M', 'INFY']);
    expect(plan.cachedResults).toEqual([]);
  });
});

describe('ACP-10 pattern scan cache: what gets stored', () => {
  it('does not store a symbol named in an error, and stores nothing for an unattributable error', async () => {
    const store = createFakeStore();
    const named = await runScan(store, baseInput, scanInfyOnly, ['NSE:M&M: Scan failed.']);
    expect(named.outcome.stored).toBe(2);
    expect((await planCachedPatternScan(baseInput, targets, store.bridge)).missTargets.map((t) => t.symbol)).toEqual(['M&M']);

    const other = createFakeStore();
    const unnamed = await runScan(other, baseInput, scanInfyOnly, ['Native backend reported failed targets.']);
    expect(unnamed.outcome).toEqual({ stored: 0, skippedReason: 'the scan reported an error that names no symbol' });
    expect(other.rows.size).toBe(0);
    expect(formatPatternScanCacheStatus(unnamed.plan, unnamed.outcome)).toContain('not saved');
  });

  it('stores nothing when a result belongs to a symbol that was not scanned', async () => {
    const store = createFakeStore();
    const run = await runScan(store, baseInput, (symbol) => (symbol === 'INFY' ? [result('INFOSYS')] : []));
    expect(run.outcome).toEqual({ stored: 0, skippedReason: 'a result does not belong to a scanned symbol' });
    expect(store.rows.size).toBe(0);
  });

  it('never stores a target without a fingerprint, and stores empty lists as cached no-matches', async () => {
    const store = createFakeStore();
    store.setUnresolved('NIFTY 50');
    const first = await runScan(store, baseInput, scanInfyOnly);
    expect(first.outcome.stored).toBe(2);

    const second = await runScan(store, baseInput, scanInfyOnly);
    expect(second.scanned).toEqual(['NIFTY 50']);
    expect(second.plan.hitTargets.map((target) => target.symbol)).toEqual(['M&M', 'INFY']);
    expect(second.results).toHaveLength(1);
  });

  it('merges reused and fresh results in the scanner\'s order', () => {
    const merged = mergeCachedAndFreshResults(
      [result('INFY', 'nr7', '2026-12-14'), result('M&M', 'chart_flat_base', '2026-12-15')],
      [result('TCS', 'nr7', '2026-12-15')],
    );
    expect(merged.map((item) => `${item.date}:${item.scannerName}:${item.symbol}`)).toEqual([
      '2026-12-15:Flat Base:M&M',
      '2026-12-15:NR7:TCS',
      '2026-12-14:NR7:INFY',
    ]);
  });
});

describe('pattern scan cache: a symbol that could not be read', () => {
  it('leaves out only that symbol and never stores it as no match', async () => {
    const store = createFakeStore();
    const errors = ['NSE:M&M: the raw file is damaged'];
    const output = {
      nativeCounts: { skipped: 0, failed: 1 },
      unreadTargets: [{ exchange: 'NSE', symbol: 'M&M', reason: errors[0]! }],
    };
    const first = await runScan(store, baseInput, scanInfyOnly, [...cacheErrorsOfRun(output, errors)]);
    expect(first.outcome).toEqual({ stored: 2 });
    const second = await runScan(store, baseInput, scanInfyOnly);
    expect(second.scanned).toEqual(['M&M']);
  });

  it('stores nothing when a failed symbol has no line of its own', () => {
    expect(cacheErrorsOfRun({}, ['a'])).toEqual(['a']);
    expect(cacheErrorsOfRun({ nativeCounts: { skipped: 3, failed: 0 } }, [])).toEqual([]);
    expect(cacheErrorsOfRun({ nativeCounts: { skipped: 1, failed: 1 }, unreadTargets: [{}] }, ['a'])).toEqual([
      'a',
      'Native backend reported failed targets.',
    ]);
  });
});

describe('ACP-10 pattern scan cache: ScannerWindow wiring', () => {
  it('consults the cache before scanning and only scans the misses', () => {
    const source = readFileSync(resolve(process.cwd(), 'src/components/ScannerWindow.tsx'), 'utf8');
    const handleRun = source.slice(source.indexOf('const handleRun = async'), source.indexOf('const handleRunAlertScan'));
    const plan = handleRun.indexOf('await planCachedPatternScan(');
    const scan = handleRun.indexOf('await runNativeOrTypeScriptScannerBatch(');
    const store = handleRun.indexOf('await storeScannedPatternResults(');
    expect(plan).toBeGreaterThan(-1);
    expect(scan).toBeGreaterThan(plan);
    expect(store).toBeGreaterThan(scan);
    expect(handleRun).toContain('const scanTargets = cachePlan?.active ? cachePlan.missTargets : targets;');
    expect(handleRun.match(/targets: scanTargets,/g)).toHaveLength(3);
    // A database switch after the cache check discards the run before anything is shown.
    expect(handleRun.slice(plan, scan)).toContain('if (databaseGuard.changed) {');
    expect(source).toContain('const [scanCacheEnabled, setScanCacheEnabled] = useState(true);');
    expect(source).toContain('data-testid="scanner-scan-cache-clear"');
  });
});
