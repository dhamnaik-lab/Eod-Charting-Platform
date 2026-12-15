import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { listBuiltInScannerDefinitions } from '@/features/scanner/catalog';
import {
  READY_MADE_PATTERN_SCREENS,
  extractResultVolumeRatio,
  filterPatternScannerExtras,
  findActiveReadyMadeScreenId,
  resolveReadyMadeScreenScannerIds,
  resolveRecencyCutoffDate,
} from '@/features/scanner/patternScannerPresets';
import {
  matchesLifecycleStageFilter,
  summarizeLifecycleStageCounts,
  type ResultLifecycleStageFilter,
} from '@/features/scanner/scannerChartPatternEnrichment';
import type { ChartPatternLifecycleStage, ChartPatternScale } from '@/features/chartPatterns/types';
import type { ScannerResult } from '@/features/scanner/types';

function makePatternResult(
  id: string,
  date: string,
  options: {
    stage?: ChartPatternLifecycleStage;
    scale?: ChartPatternScale;
    breakoutDistancePct?: number;
    qualityScore?: number;
    values?: ScannerResult['values'];
  } = {},
): ScannerResult {
  return {
    symbol: 'RELIANCE',
    exchange: 'NSE',
    scannerId: id,
    scannerName: id,
    categoryId: 'chart_patterns',
    categoryName: 'Chart Patterns',
    date,
    matched: true,
    direction: 'bullish',
    score: options.qualityScore ?? 75,
    reasons: ['Matched'],
    values: options.values ?? {},
    generatedAt: '2026-12-15T00:00:00.000Z',
    chartPattern: {
      family: 'continuation',
      confidence: 75,
      qualityScore: options.qualityScore ?? 75,
      patternScale: options.scale ?? 'medium',
      patternStartDate: '2026-10-01',
      patternEndDate: date,
      ...(options.stage
        ? {
            lifecycle: {
              stage: options.stage,
              asOfDate: date,
              ...(typeof options.breakoutDistancePct === 'number'
                ? { breakoutDistancePct: options.breakoutDistancePct }
                : {}),
            },
          }
        : {}),
    },
  };
}

describe('ACP-06B1: Pattern Scanner stage summary, expanded filters & ready-made screens', () => {
  it('registers only valid built-in scanner IDs across all Ready-Made Screens', () => {
    const builtInIds = new Set(listBuiltInScannerDefinitions().map((def) => def.id));
    expect(READY_MADE_PATTERN_SCREENS.length).toBeGreaterThanOrEqual(6);

    for (const screen of READY_MADE_PATTERN_SCREENS) {
      expect(screen.scannerIds.length).toBeGreaterThan(0);
      for (const scannerId of screen.scannerIds) {
        expect(builtInIds.has(scannerId), `Unknown scanner ID "${scannerId}" in screen "${screen.id}"`).toBe(true);
      }

      const resolved = resolveReadyMadeScreenScannerIds(screen.id, builtInIds);
      expect(resolved).toEqual(screen.scannerIds);
      expect(findActiveReadyMadeScreenId(resolved, builtInIds)).toBe(screen.id);
    }

    expect(findActiveReadyMadeScreenId(['chart_ascending_triangle'], builtInIds)).toBeNull();
    expect(resolveReadyMadeScreenScannerIds('nonexistent', builtInIds)).toEqual([]);
  });

  it('summarizes lifecycle stages accurately and ignores non-chart-pattern results', () => {
    const stages: ChartPatternLifecycleStage[] = [
      'developing',
      'developing',
      'near-breakout',
      'breakout',
      'confirmed',
      'retest',
      'target-reached',
      'failed',
      'expired',
    ];
    const patternResults = stages.map((stage, idx) =>
      makePatternResult(`chart_${idx}`, '2026-12-14', { stage }),
    );
    const coreRow: ScannerResult = {
      symbol: 'TCS',
      exchange: 'NSE',
      scannerId: 'volume_surge',
      scannerName: 'Volume Surge',
      categoryId: 'daily_market',
      categoryName: 'Daily Market',
      date: '2026-12-14',
      matched: true,
      direction: 'bullish',
      score: 80,
      generatedAt: '2026-12-15T00:00:00.000Z',
    };

    const counts = summarizeLifecycleStageCounts([...patternResults, coreRow]);
    expect(counts).toEqual({
      total: 9,
      forming: 2,
      nearBreakout: 1,
      freshBreakout: 2,
      retest: 1,
      targetReached: 1,
      failedExpired: 2,
    });
  });

  it('supports both legacy and granular lifecycle stage filters', () => {
    const stages: ChartPatternLifecycleStage[] = [
      'developing',
      'near-breakout',
      'breakout',
      'confirmed',
      'retest',
      'target-reached',
      'failed',
      'expired',
    ];
    const items = stages.map((stage) => makePatternResult(`chart_${stage}`, '2026-12-14', { stage }));
    const matchingIds = (filter: ResultLifecycleStageFilter) =>
      items.filter((item) => matchesLifecycleStageFilter(item, filter)).map((item) => item.scannerId);

    expect(matchingIds('forming')).toEqual(['chart_developing']);
    expect(matchingIds('near-breakout')).toEqual(['chart_near-breakout']);
    expect(matchingIds('developing')).toEqual(['chart_developing', 'chart_near-breakout']);
    expect(matchingIds('fresh-breakout')).toEqual(['chart_breakout', 'chart_confirmed']);
    expect(matchingIds('retest')).toEqual(['chart_retest']);
    expect(matchingIds('active')).toEqual(['chart_breakout', 'chart_confirmed', 'chart_retest']);
    expect(matchingIds('target-reached')).toEqual(['chart_target-reached']);
    expect(matchingIds('failed')).toEqual(['chart_failed']);
    expect(matchingIds('failed-expired')).toEqual(['chart_failed', 'chart_expired']);
  });

  it('filters by pattern scale, max breakout distance, and volume ratio while keeping zero-volume indices when disabled', () => {
    const tightVcp = makePatternResult('chart_vcp_volatility_contraction', '2026-12-14', {
      stage: 'near-breakout',
      scale: 'medium',
      breakoutDistancePct: 1.4,
      values: { vol_ratio: 1.8 },
    });
    const wideBase = makePatternResult('chart_cup_handle', '2026-12-14', {
      stage: 'developing',
      scale: 'large',
      breakoutDistancePct: 6.2,
      values: { volume_ratio: 0.9 },
    });
    const zeroVolIndex = makePatternResult('chart_double_bottom', '2026-12-14', {
      stage: 'confirmed',
      scale: 'major',
      values: {},
    });
    const all = [tightVcp, wideBase, zeroVolIndex];

    expect(extractResultVolumeRatio(tightVcp)).toBe(1.8);
    expect(extractResultVolumeRatio(wideBase)).toBe(0.9);
    expect(extractResultVolumeRatio(zeroVolIndex)).toBeNull();

    // Disabled extra filters preserve all rows including zero-volume index
    expect(
      filterPatternScannerExtras(all, {
        scaleFilter: 'all',
        maxBreakoutDistancePct: null,
        minVolumeRatio: null,
        recencyFilter: 'all',
      }),
    ).toHaveLength(3);

    // Scale filter
    expect(
      filterPatternScannerExtras(all, {
        scaleFilter: 'large',
        maxBreakoutDistancePct: null,
        minVolumeRatio: null,
        recencyFilter: 'all',
      }).map((r) => r.scannerId),
    ).toEqual(['chart_cup_handle']);

    // Max breakout distance (%)
    expect(
      filterPatternScannerExtras(all, {
        scaleFilter: 'all',
        maxBreakoutDistancePct: 2.5,
        minVolumeRatio: null,
        recencyFilter: 'all',
      }).map((r) => r.scannerId),
    ).toEqual(['chart_vcp_volatility_contraction']);

    // Min volume ratio
    expect(
      filterPatternScannerExtras(all, {
        scaleFilter: 'all',
        maxBreakoutDistancePct: null,
        minVolumeRatio: 1.5,
        recencyFilter: 'all',
      }).map((r) => r.scannerId),
    ).toEqual(['chart_vcp_volatility_contraction']);
  });

  it('computes deterministic causal UTC recency cutoffs across all period presets', () => {
    const items = [
      makePatternResult('r_latest', '2026-12-14'),
      makePatternResult('r_5d', '2026-12-08'),
      makePatternResult('r_10d', '2026-12-02'),
      makePatternResult('r_20d', '2026-11-20'),
      makePatternResult('r_3m', '2026-10-01'),
      makePatternResult('r_1y', '2026-03-15'),
      makePatternResult('r_old', '2024-06-01'),
    ];

    expect(resolveRecencyCutoffDate(items, 'all')).toBeNull();
    expect(resolveRecencyCutoffDate(items, 'latest')).toBe('2026-12-14');
    expect(resolveRecencyCutoffDate(items, '5d')).toBe('2026-12-07');
    expect(resolveRecencyCutoffDate(items, '10d')).toBe('2026-11-30');
    expect(resolveRecencyCutoffDate(items, '20d')).toBe('2026-11-14');
    expect(resolveRecencyCutoffDate(items, '3m')).toBe('2026-09-14');
    expect(resolveRecencyCutoffDate(items, '1y')).toBe('2025-12-14');

    const byPeriod = (recencyFilter: 'all' | 'latest' | '5d' | '10d' | '20d' | '3m' | '1y') =>
      filterPatternScannerExtras(items, {
        scaleFilter: 'all',
        maxBreakoutDistancePct: null,
        minVolumeRatio: null,
        recencyFilter,
      }).map((r) => r.scannerId);

    expect(byPeriod('latest')).toEqual(['r_latest']);
    expect(byPeriod('5d')).toEqual(['r_latest', 'r_5d']);
    expect(byPeriod('10d')).toEqual(['r_latest', 'r_5d', 'r_10d']);
    expect(byPeriod('20d')).toEqual(['r_latest', 'r_5d', 'r_10d', 'r_20d']);
    expect(byPeriod('3m')).toEqual(['r_latest', 'r_5d', 'r_10d', 'r_20d', 'r_3m']);
    expect(byPeriod('1y')).toEqual(['r_latest', 'r_5d', 'r_10d', 'r_20d', 'r_3m', 'r_1y']);
    expect(byPeriod('all')).toHaveLength(7);
  });

  it('wires Ready-Made Screens, Stage Summary Strip, and expanded filter controls in ScannerWindow.tsx', () => {
    const source = fs.readFileSync(
      path.resolve(process.cwd(), 'src/components/ScannerWindow.tsx'),
      'utf8',
    );
    expect(source).toContain('scanner-ready-made-screens');
    expect(source).toContain('scanner-stage-summary-strip');
    expect(source).toContain('scanner-scale-filter');
    expect(source).toContain('scanner-max-distance-input');
    expect(source).toContain('scanner-min-volume-ratio-input');
    expect(source).toContain('scanner-recency-filter');
    expect(source).toContain('scanner-reset-filters-button');
  });
});
