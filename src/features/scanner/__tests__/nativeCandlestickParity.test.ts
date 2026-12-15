import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  listBuiltInScannerDefinitions,
  getBuiltInScannerIdSet,
  isExternalPluginScannerId,
} from '@/features/scanner/catalog';
import {
  NATIVE_SCAN_LIMITS,
  NATIVE_SUPPORTED_CANDLESTICK_PATTERN_IDS,
  NATIVE_SUPPORTED_PATTERN_IDS,
  createNativeScannerCapabilitiesV1,
} from '@/features/scanner/nativeScanContract';
import { compileNativeScannerExpression } from '@/features/scanner/nativeScanAst';
import {
  candlestickScannerDefinitions,
  evaluateCandlestickScannerDefinitions,
  isCandlestickScannerId,
} from '@/plugins/scanner/candlestickScanners';
import {
  canRunNatively,
  compileNativeScannerRules,
  runNativeOrTypeScriptScannerBatch,
} from '@/plugins/scanner/nativeScannerRun';
import { runCoreEodScannerBatch } from '@/plugins/scanner/scannerRunner';
import type { ScannerRunOutput } from '@/plugins/scanner/types';
import {
  buildCandlestickParityFixtureBundle,
  type CandlestickParityFixtureBundleV1,
} from './nativeCandlestickFixtureBuilder';

const FIXTURE_PATH = path.resolve(
  __dirname,
  '../fixtures/nativeCandlestickParityFixtures.v1.json',
);

describe('Native Candlestick Patterns (all 44 TradingView patterns)', () => {
  it('registers all 44 candlestick patterns as reserved built-ins and compiles AST rules cleanly', () => {
    expect(candlestickScannerDefinitions).toHaveLength(44);
    expect(NATIVE_SUPPORTED_CANDLESTICK_PATTERN_IDS).toHaveLength(44);
    expect(NATIVE_SUPPORTED_PATTERN_IDS).toHaveLength(105);
    expect(NATIVE_SCAN_LIMITS.maxRules).toBe(120);

    const builtInIds = getBuiltInScannerIdSet();
    const builtInList = listBuiltInScannerDefinitions();
    for (const id of NATIVE_SUPPORTED_CANDLESTICK_PATTERN_IDS) {
      expect(isCandlestickScannerId(id)).toBe(true);
      expect(builtInIds.has(id), id).toBe(true);
      expect(isExternalPluginScannerId(id), id).toBe(false);
      expect(builtInList.some((def) => def.id === id), id).toBe(true);
      const expr = compileNativeScannerExpression(`pattern('${id}')`, { allowPattern: true });
      expect(expr.ok, id).toBe(true);
      expect(expr.expression).toEqual({ kind: 'pattern', id });
    }

    const all44 = [...NATIVE_SUPPORTED_CANDLESTICK_PATTERN_IDS];
    expect(canRunNatively(all44, undefined, false, 250)).toBe(true);
    expect(canRunNatively(all44, undefined, true, null)).toBe(true);
    const compiled = compileNativeScannerRules(all44);
    expect(compiled.rules).toHaveLength(44);
    expect(compiled.unsupportedScannerIds).toEqual([]);
    expect(compiled.compileErrors).toEqual([]);
  });

  it('covers all 44 candlestick patterns in the shared TS/Rust parity fixture bundle', () => {
    const liveBundle = buildCandlestickParityFixtureBundle();
    const missing = NATIVE_SUPPORTED_CANDLESTICK_PATTERN_IDS.filter(
      (id) => !liveBundle.coveredPatternIds.includes(id),
    );
    expect(missing).toEqual([]);
    expect(liveBundle.coveredPatternIds).toHaveLength(44);

    if (process.env.UPDATE_CANDLESTICK_FIXTURES === '1') {
      fs.writeFileSync(FIXTURE_PATH, `${JSON.stringify(liveBundle, null, 2)}\n`, 'utf8');
    }

    const committed = JSON.parse(
      fs.readFileSync(FIXTURE_PATH, 'utf8'),
    ) as CandlestickParityFixtureBundleV1;
    expect(liveBundle).toEqual(committed);

    // Also verify the historical scenario groups 3 consecutive Doji candles into 1 run.
    const hist = committed.scenarios.find((s) => s.id === 'historical_grouped_consecutive_doji');
    expect(hist).toBeDefined();
    const dojiGroup = hist!.expectedMatches.find((m) => m.scannerId === 'candle_doji');
    expect(dojiGroup?.history?.matchCount).toBe(3);
  });

  it('falls back cleanly to TypeScript when an older executable omits candle_* from supportedPatternIds', async () => {
    const tsResult: ScannerRunOutput = {
      results: [],
      alertTriggers: [],
      errors: [],
      scannedSymbols: 1,
      cancelled: false,
    };
    const runTypeScript = vi.fn(async () => tsResult);
    const start = vi.fn();

    const outcome = await runNativeOrTypeScriptScannerBatch(
      {
        targets: [{ exchange: 'NSE', symbol: 'TCS' }],
        scannerIds: ['candle_doji', 'candle_hammer_bullish'],
        lookbackBars: 250,
        evaluateHistory: false,
        alertRules: [],
      },
      {
        runTypeScript,
        start,
        readCapabilities: async () => ({
          ...createNativeScannerCapabilitiesV1(4),
          // Older binary advertising only the original 54 chart_* patterns.
          supportedPatternIds: NATIVE_SUPPORTED_PATTERN_IDS.filter((id) =>
            id.startsWith('chart_'),
          ),
        }),
      },
    );

    expect(outcome.backend).toBe('typescript-fallback');
    expect(outcome.fallbackReason).toContain('candlestick pattern');
    expect(runTypeScript).toHaveBeenCalledTimes(1);
    expect(start).not.toHaveBeenCalled();
  });

  it('evaluates candlestick patterns identically through runCoreEodScannerBatch fallback path', async () => {
    const liveBundle = buildCandlestickParityFixtureBundle();
    const hammerScenario = liveBundle.scenarios.find(
      (s) => s.id === 'hammer_and_long_lower_shadow_bullish',
    )!;
    const output = await runCoreEodScannerBatch(
      {
        getEodData: async () => ({
          instrument: { exchange: 'NSE', symbol: 'HAMMER' },
          requestedSymbol: 'HAMMER',
          requestedExchange: 'NSE',
          bars: hammerScenario.bars.map((bar) => ({
            ...bar,
            prevClose: null,
            openInterest: 0,
          })),
          events: [],
          adjusted: false,
          includeDividendAdjustments: false,
          includeRightsAdjustments: false,
        }),
      },
      {
        targets: [{ exchange: 'NSE', symbol: 'HAMMER' }],
        scannerIds: ['candle_hammer_bullish', 'candle_long_lower_shadow_bullish'],
        lookbackBars: 250,
      },
    );

    expect(output.errors).toEqual([]);
    expect(output.results.map((r) => r.scannerId).sort()).toEqual([
      'candle_hammer_bullish',
      'candle_long_lower_shadow_bullish',
    ]);
    const direct = evaluateCandlestickScannerDefinitions(
      {
        exchange: 'NSE',
        symbol: 'HAMMER',
        bars: hammerScenario.bars.map((b) => ({ ...b, symbol: 'HAMMER' })),
      },
      ['candle_hammer_bullish', 'candle_long_lower_shadow_bullish'],
      { generatedAt: 'fixed' },
    );
    expect(direct.latestResults).toHaveLength(2);
  });
});
