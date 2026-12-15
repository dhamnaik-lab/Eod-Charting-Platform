import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  RUST_SCANNER_CONTRACT_VERSION,
  evaluateRustScannerContractRequestV1,
  type RustScannerEvaluationRequestV1,
} from '@/features/scanner/rustScannerContract';
import { chartPatternScannerDefinitions } from '@/features/chartPatterns';
import { minimumBarsForExpression } from '@/features/scanner/nativeScanAst';
import type { EodBar, ScannerRunTarget } from '@/plugins/scanner/types';
import type {
  ChartPattern50ParityBundleV1,
  ChartPattern50ParityScenarioV1,
  PatternCoverageManifestEntryV1,
} from './nativeChartPatterns50FixtureGenerator';

const CURRENT_DIR = dirname(fileURLToPath(import.meta.url));
const OUTPUT_PATH = resolve(CURRENT_DIR, '../fixtures/nativeChartPatternsAcp07Batch1ParityFixtures.v1.json');

export const FIXED_GENERATED_AT_ACP07_BATCH1 = '2026-12-15T00:00:00.000Z';

export const ACP07_BATCH1_PATTERN_IDS = [
  'chart_flat_base',
  'chart_tight_consolidation',
  'chart_failed_breakout',
  'chart_failed_breakdown',
] as const;

export type Acp07Batch1PatternId = (typeof ACP07_BATCH1_PATTERN_IDS)[number];
export type Acp07Batch1Variant = 'confirmed' | 'developing' | 'negative';

type Ohlc = [open: number, high: number, low: number, close: number];

function toBars(symbol: string, rows: Ohlc[]): EodBar[] {
  const start = Date.UTC(2026, 0, 1);
  return rows.map(([open, high, low, close], index) => ({
    symbol,
    date: new Date(start + index * 86_400_000).toISOString().slice(0, 10),
    open: Number(open.toFixed(2)),
    high: Number(high.toFixed(2)),
    low: Number(low.toFixed(2)),
    close: Number(close.toFixed(2)),
    volume: 100_000,
  }));
}

function pickLast(variant: Acp07Batch1Variant, rows: Record<Acp07Batch1Variant, Ohlc>): Ohlc {
  return rows[variant];
}

/**
 * 66 bars: 20-bar advance 80 -> 100 (+25%), then a 45-bar flat base between 96.1 and 100.6
 * (~4.5% deep), then the latest bar.
 */
export function makeFlatBaseBars(variant: Acp07Batch1Variant = 'confirmed'): EodBar[] {
  const rows: Ohlc[] = [];
  for (let i = 0; i < 20; i += 1) {
    const close = 80 + i;
    rows.push([close - 0.6, close + 0.5, close - 0.9, close]);
  }
  rows.push([99.2, 100.6, 98.9, 100]);
  const wobble = [1, 0, -1, 0];
  for (let i = 21; i < 65; i += 1) {
    const close = 98 + wobble[i % 4]!;
    const high = i === 35 || i === 50 ? 100.4 : close + 0.8;
    rows.push([close - 0.3, high, close - 0.9, close]);
  }
  rows.push(pickLast(variant, {
    confirmed: [99.5, 103, 99.3, 102.4],
    developing: [98.6, 99.4, 98.2, 99],
    negative: [99.5, 100.5, 99.3, 100.2],
  }));
  return toBars('FLATB', rows);
}

/**
 * 45 bars: 32-bar advance (2 points per bar, true range 4), then a 12-bar tight range around
 * 111.5-112 whose true range halves from 2 to 1, then the latest bar.
 */
export function makeTightConsolidationBars(variant: Acp07Batch1Variant = 'confirmed'): EodBar[] {
  const rows: Ohlc[] = [];
  for (let i = 0; i < 32; i += 1) {
    const close = 49 + 2 * i;
    rows.push([close - 1, close + 2, close - 2, close]);
  }
  for (let i = 0; i < 12; i += 1) {
    const firstHalf = i < 6;
    const close = i % 2 === 1 ? 112 : firstHalf ? 111.5 : 111.8;
    const halfRange = firstHalf ? 1 : 0.5;
    rows.push([close - 0.2, close + halfRange, close - halfRange, close]);
  }
  rows.push(pickLast(variant, {
    confirmed: [112.1, 114.6, 112, 114.2],
    developing: [112, 112.9, 111.8, 112.6],
    negative: [112.1, 113, 112, 112.9],
  }));
  return toBars('TIGHT', rows);
}

const RANGE_WOBBLE = [1, 0.5, -0.5, -1, -0.5, 0.5];

/**
 * 30 bars: 27-bar range 95.8-100 with three resistance touches, a breakout close at 101.6,
 * one holding bar, then the latest bar.
 */
export function makeFailedBreakoutBars(variant: Acp07Batch1Variant = 'confirmed'): EodBar[] {
  const rows: Ohlc[] = [];
  for (let i = 0; i < 27; i += 1) {
    const close = 97.5 + RANGE_WOBBLE[i % 6]!;
    const high = i === 10 || i === 18 || i === 24 ? 100 : close + 0.7;
    rows.push([close - 0.2, high, close - 0.7, close]);
  }
  rows.push([99.2, 102.2, 99, 101.6]);
  rows.push([101.5, 102.6, 100.4, 100.8]);
  rows.push(pickLast(variant, {
    confirmed: [100.6, 100.9, 97.6, 98],
    developing: [100.9, 101.2, 100.1, 100.5],
    negative: [100.6, 100.9, 99.1, 99.4],
  }));
  return toBars('FBOUT', rows);
}

/** Mirror of `makeFailedBreakoutBars`: 27-bar range 95-99.2, breakdown close at 93.4, reclaim. */
export function makeFailedBreakdownBars(variant: Acp07Batch1Variant = 'confirmed'): EodBar[] {
  const rows: Ohlc[] = [];
  for (let i = 0; i < 27; i += 1) {
    const close = 97.5 + RANGE_WOBBLE[i % 6]!;
    const low = i === 10 || i === 18 || i === 24 ? 95 : close - 0.7;
    rows.push([close + 0.2, close + 0.7, low, close]);
  }
  rows.push([95.8, 96, 92.8, 93.4]);
  rows.push([93.5, 94.6, 92.4, 94.2]);
  rows.push(pickLast(variant, {
    confirmed: [94.4, 97.4, 94.1, 97],
    developing: [94.1, 94.9, 93.8, 94.5],
    negative: [94.4, 95.9, 94.1, 95.6],
  }));
  return toBars('FBDWN', rows);
}

export const ACP07_BATCH1_BAR_BUILDERS: Record<Acp07Batch1PatternId, (variant?: Acp07Batch1Variant) => EodBar[]> = {
  chart_flat_base: makeFlatBaseBars,
  chart_tight_consolidation: makeTightConsolidationBars,
  chart_failed_breakout: makeFailedBreakoutBars,
  chart_failed_breakdown: makeFailedBreakdownBars,
};

async function buildScenario(
  id: string,
  patternId: string,
  category: ChartPattern50ParityScenarioV1['category'],
  description: string,
  target: ScannerRunTarget,
  bars: EodBar[],
): Promise<ChartPattern50ParityScenarioV1> {
  const request: RustScannerEvaluationRequestV1 = {
    contractVersion: RUST_SCANNER_CONTRACT_VERSION,
    requestId: `req-acp07b1-${id}`,
    target,
    bars,
    scannerIds: [patternId],
    lookbackBars: null,
    evaluateHistory: false,
    executionMode: 'fast',
    generatedAt: FIXED_GENERATED_AT_ACP07_BATCH1,
  };
  const response = await evaluateRustScannerContractRequestV1(request);
  return { id, patternId, category, description, request, response };
}

/**
 * Shared TypeScript -> Rust parity bundle for the four ACP-07 Batch 1 patterns. Same shape as
 * the NS-R3 bundle so the Rust harness can replay it field by field (values, reasons, geometry).
 */
export async function generateAcp07Batch1Fixtures(): Promise<ChartPattern50ParityBundleV1> {
  const defsById = new Map(chartPatternScannerDefinitions.map((d) => [d.id, d]));
  const manifest: PatternCoverageManifestEntryV1[] = [];
  const scenarios: ChartPattern50ParityScenarioV1[] = [];

  for (const patternId of ACP07_BATCH1_PATTERN_IDS) {
    const def = defsById.get(patternId);
    if (!def) throw new Error(`Missing chart pattern definition for ${patternId}`);
    const minBars = minimumBarsForExpression({ kind: 'pattern', id: patternId });
    const build = ACP07_BATCH1_BAR_BUILDERS[patternId];
    const positiveBars = build('confirmed');
    const target: ScannerRunTarget = { exchange: 'NSE', symbol: positiveBars[0]!.symbol };
    const positiveId = `${patternId}_positive`;
    const negativeId = `${patternId}_negative`;
    const boundaryId = `${patternId}_boundary_below_min_${minBars - 1}`;

    manifest.push({
      patternId,
      scannerName: def.name,
      categoryId: def.categoryId,
      family: def.chartPattern?.family ?? 'continuation',
      minBars,
      status: 'migrated_nsr3',
      positiveCaseId: positiveId,
      negativeCaseId: negativeId,
      boundaryCaseId: boundaryId,
      geometryVerified: true,
    });

    const positive = await buildScenario(
      positiveId, patternId, 'positive',
      `Positive match + full metadata/geometry parity for ${def.name} (${patternId}).`,
      target, positiveBars,
    );
    if (positive.response.latestResults.length !== 1) {
      throw new Error(`Expected positive match for ${patternId}, got ${positive.response.latestResults.length}`);
    }
    scenarios.push(positive);

    const negative = await buildScenario(
      negativeId, patternId, 'negative',
      `Near-miss negative scenario for ${def.name} (${patternId}).`,
      target, build('negative'),
    );
    if (negative.response.latestResults.length !== 0) {
      throw new Error(`Expected negative non-match for ${patternId}, got ${negative.response.latestResults.length}`);
    }
    scenarios.push(negative);

    const truncated = positiveBars.slice(-(minBars - 1));
    const boundary = await buildScenario(
      boundaryId, patternId, 'boundary',
      `Warm-up boundary (${truncated.length} bars < min ${minBars}) suppresses ${patternId}.`,
      target, truncated,
    );
    if (boundary.response.latestResults.length !== 0) {
      throw new Error(`Expected boundary non-match for ${patternId}, got ${boundary.response.latestResults.length}`);
    }
    scenarios.push(boundary);
  }

  return {
    contractVersion: RUST_SCANNER_CONTRACT_VERSION,
    fixedGeneratedAt: FIXED_GENERATED_AT_ACP07_BATCH1,
    totalPatternCount: manifest.length,
    migratedPatternCount: manifest.length,
    manifest,
    scenarios,
  };
}

export async function writeAcp07Batch1Fixtures(): Promise<ChartPattern50ParityBundleV1> {
  const bundle = await generateAcp07Batch1Fixtures();
  mkdirSync(dirname(OUTPUT_PATH), { recursive: true });
  writeFileSync(OUTPUT_PATH, `${JSON.stringify(bundle, null, 2)}\n`, 'utf8');
  return bundle;
}
