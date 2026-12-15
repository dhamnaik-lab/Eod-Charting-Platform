import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  EOD_ALERT_PATTERN_TRANSITIONS,
  applyEodAlertTriggersToRules,
  createPatternStageAlertRule,
  evaluatePatternStageEodAlertRules,
  formatAlertCondition,
  hasEnabledPatternStageAlertRule,
  normalizeEodAlertRules,
  type EodAlertRule,
} from '@/features/alerts/eodAlerts';
import { detectDevelopingChartPatterns } from '@/features/chartPatterns/developingPatterns';
import { evaluatePatternLifecycle } from '@/features/chartPatterns/lifecycle';
import {
  detectPatternStageTransitions,
  type PatternStageTransition,
} from '@/features/chartPatterns/stageTransitions';
import type { ChartPatternLifecycleStage } from '@/features/chartPatterns/types';
import { canPrecheckNativeAlertRules, classifyNativeAlertRules } from '@/features/scanner/nativeScannerRun';
import { evaluatePatternScanCacheEligibility } from '@/features/scanner/patternScanCache';
import type { EodBar, ScannerResult } from '@/features/scanner/types';

type Ohlc = [open: number, high: number, low: number, close: number];

function makeBars(rows: Ohlc[]): EodBar[] {
  return rows.map(([open, high, low, close], index) => ({
    symbol: 'ACP10',
    date: new Date(Date.UTC(2025, 0, 1 + index)).toISOString().slice(0, 10),
    open,
    high,
    low,
    close,
    volume: 100_000,
  }));
}

// 25 quiet bars under the 110 breakout level, then the breakout bar at index 25.
const PREFIX: Ohlc[] = Array.from({ length: 25 }, (_, i) => {
  const close = 104 + (i % 3);
  return [close - 0.5, close + 1.5, close - 2, close] as Ohlc;
});
const BREAKOUT_BAR: Ohlc = [108, 113, 107.5, 112];
const BREAKOUT_INDEX = 25;

/** Breakout, two follow-through bars, confirmation, a held retest of 110, then the 120 target. */
const TARGET_PATH: Ohlc[] = [
  ...PREFIX,
  BREAKOUT_BAR,
  [112, 114, 111.5, 113],
  [113, 115, 112.5, 114],
  [114, 116, 113, 115],
  [115, 115.5, 110.2, 112.5],
  [113, 121, 112.5, 120.5],
  [120, 122, 119, 121],
];

function confirmedBreakout(
  bars: EodBar[],
  scannerId = 'chart_ascending_triangle',
  breakoutIndex = BREAKOUT_INDEX,
): ScannerResult {
  const date = bars[breakoutIndex]!.date;
  return {
    symbol: 'ACP10',
    exchange: 'NSE',
    scannerId,
    scannerName: scannerId === 'chart_ascending_triangle' ? 'Ascending Triangle' : 'Cup & Handle',
    categoryId: 'chart_patterns_structure',
    categoryName: 'Chart Patterns - Structures',
    date,
    matched: true,
    direction: 'bullish',
    score: 82,
    generatedAt: '2025-02-01T00:00:00.000Z',
    chartPattern: {
      family: 'continuation',
      confidence: 76,
      patternSpanBars: 25,
      patternStartDate: bars[0]!.date,
      patternEndDate: date,
      breakoutLevel: 110,
      resistanceLevel: 110,
      supportLevel: 100,
      targetPrice: 120,
      stopLossPrice: 100,
    },
  } as unknown as ScannerResult;
}

/** What a scan on `bars.slice(0, count)` would report as stage changes on its last bar. */
function transitionsAsOf(allBars: EodBar[], count: number): PatternStageTransition[] {
  const bars = allBars.slice(0, count);
  const enriched = evaluatePatternLifecycle(confirmedBreakout(allBars), bars);
  return detectPatternStageTransitions({
    target: { exchange: 'NSE', symbol: 'ACP10' },
    bars,
    results: [enriched],
  });
}

function stages(transitions: PatternStageTransition[]): string[] {
  return transitions.map((transition) => `${transition.fromStage}>${transition.toStage}`);
}

function transition(
  fromStage: ChartPatternLifecycleStage,
  toStage: ChartPatternLifecycleStage,
  overrides: Partial<PatternStageTransition> = {},
): PatternStageTransition {
  return {
    exchange: 'NSE',
    symbol: 'INFY',
    scannerId: 'chart_ascending_triangle',
    scannerName: 'Ascending Triangle',
    date: '2026-12-15',
    patternDate: '2026-12-10',
    fromStage,
    toStage,
    ...overrides,
  };
}

function rule(patch: Partial<EodAlertRule>): EodAlertRule {
  return { ...createPatternStageAlertRule('near_breakout_to_breakout'), id: 'stage-rule', ...patch };
}

describe('ACP-10 pattern stage transitions (causal, latest bar only)', () => {
  const bars = makeBars(TARGET_PATH);

  it('reports each post-breakout stage change on exactly the bar it happens', () => {
    expect(stages(transitionsAsOf(bars, 26))).toEqual([]); // breakout bar itself: no earlier stage
    expect(stages(transitionsAsOf(bars, 27))).toEqual([]); // still "breakout"
    expect(stages(transitionsAsOf(bars, 28))).toEqual([]);
    expect(stages(transitionsAsOf(bars, 29))).toEqual(['breakout>confirmed']);
    expect(stages(transitionsAsOf(bars, 30))).toEqual(['confirmed>retest']);
    expect(stages(transitionsAsOf(bars, 31))).toEqual(['retest>target-reached']);
    expect(stages(transitionsAsOf(bars, 32))).toEqual([]); // outcome already happened
  });

  it('stamps the transition with the latest bar date and keeps the pattern date separate', () => {
    const [atRetest] = transitionsAsOf(bars, 30);
    expect(atRetest).toMatchObject({
      exchange: 'NSE',
      symbol: 'ACP10',
      scannerId: 'chart_ascending_triangle',
      date: bars[29]!.date,
      patternDate: bars[BREAKOUT_INDEX]!.date,
    });
  });

  it('does not depend on bars after the evaluation bar', () => {
    const truncated = transitionsAsOf(bars, 30);
    const wildFuture = makeBars([...TARGET_PATH.slice(0, 30), [50, 300, 10, 20], [20, 400, 5, 390]]);
    expect(transitionsAsOf(wildFuture, 30)).toEqual(truncated);
  });

  it('reports a failure on the bar that closes through the stop', () => {
    const failed = makeBars([...PREFIX, BREAKOUT_BAR, [111, 112, 98, 99], [99, 100, 97, 98]]);
    expect(stages(transitionsAsOf(failed, 27))).toEqual(['breakout>failed']);
    expect(stages(transitionsAsOf(failed, 28))).toEqual([]);
  });

  it('ignores results without a lifecycle or with a lifecycle from another date', () => {
    const noLifecycle = confirmedBreakout(bars);
    const staleLifecycle = evaluatePatternLifecycle(confirmedBreakout(bars), bars.slice(0, 29));
    expect(
      detectPatternStageTransitions({
        target: { exchange: 'NSE', symbol: 'ACP10' },
        bars: bars.slice(0, 30),
        results: [noLifecycle, staleLifecycle],
      }),
    ).toEqual([]);
    expect(
      detectPatternStageTransitions({ target: { exchange: 'NSE', symbol: 'ACP10' }, bars: bars.slice(0, 1), results: [] }),
    ).toEqual([]);
  });
});

describe('ACP-10 pre-breakout stage transitions', () => {
  // Flat resistance at 110 with rising lows; the last rows decide the stage.
  const TRIANGLE: Ohlc[] = [
    [100, 104, 98, 102], [102, 110, 101, 108], [107, 108, 99, 100], [100, 101, 94, 96],
    [97, 104, 96, 103], [103, 110, 102, 109], [108, 109, 102, 103], [103, 104, 99, 101],
    [101, 107, 100, 106], [106, 110, 105, 109], [108, 109, 105, 106], [106, 107, 104, 105],
    [105, 108, 105, 107], [107, 109, 106, 108], [108, 109.5, 106.5, 107.5], [107, 109, 106, 107],
    [107, 108.5, 106, 107.5], [107, 109, 106, 108], [107.5, 109, 106.5, 108],
  ];
  const target = { exchange: 'NSE', symbol: 'ACP10' };
  const developingOn = (bars: EodBar[]) =>
    detectDevelopingChartPatterns({ target, bars, scannerIds: ['chart_ascending_triangle'] });

  it('reports developing -> near-breakout and near-breakout -> breakout from bars alone', () => {
    const farBar: Ohlc = [104.5, 105.4, 104.2, 105];
    const nearBar: Ohlc = [108.5, 109.4, 108.2, 109];
    const developingBars = makeBars([...TRIANGLE, farBar]);
    const nearBars = makeBars([...TRIANGLE, farBar, nearBar]);
    const stageOf = (bars: EodBar[]) => developingOn(bars)[0]?.chartPattern?.lifecycle?.stage;
    expect(stageOf(developingBars)).toBe('developing');
    expect(stageOf(nearBars)).toBe('near-breakout');

    const nearTransitions = detectPatternStageTransitions({ target, bars: nearBars, results: developingOn(nearBars) });
    expect(stages(nearTransitions)).toEqual(['developing>near-breakout']);
    expect(nearTransitions[0]!.date).toBe(nearBars[nearBars.length - 1]!.date);

    // The next bar closes above 110: a breakout confirmed today, near-breakout yesterday.
    const breakoutBars = makeBars([...TRIANGLE, farBar, nearBar, [109.2, 113, 109, 112.4]]);
    const confirmedToday = evaluatePatternLifecycle(
      confirmedBreakout(breakoutBars, 'chart_ascending_triangle', breakoutBars.length - 1),
      breakoutBars,
    );
    expect(confirmedToday.chartPattern?.lifecycle?.stage).toBe('breakout');
    expect(
      stages(detectPatternStageTransitions({ target, bars: breakoutBars, results: [confirmedToday] })),
    ).toEqual(['near-breakout>breakout']);
  });
});

describe('ACP-10 pattern stage alert rules', () => {
  it('matches each preset to its stage change and nothing else', () => {
    const cases: Array<[EodAlertRule['patternTransition'], PatternStageTransition, PatternStageTransition]> = [
      ['developing_to_near_breakout', transition('developing', 'near-breakout'), transition('near-breakout', 'breakout')],
      ['near_breakout_to_breakout', transition('near-breakout', 'breakout'), transition('developing', 'breakout')],
      ['near_breakout_to_breakout', transition('near-breakout', 'confirmed'), transition('breakout', 'confirmed')],
      ['confirmed_to_retest', transition('confirmed', 'retest'), transition('retest', 'target-reached')],
      ['confirmed_to_retest', transition('breakout', 'retest'), transition('confirmed', 'failed')],
      ['confirmed_to_target_reached', transition('retest', 'target-reached'), transition('confirmed', 'failed')],
      ['confirmed_to_target_reached', transition('breakout', 'target-reached'), transition('confirmed', 'retest')],
      ['confirmed_to_failed', transition('confirmed', 'failed'), transition('confirmed', 'expired')],
      ['confirmed_to_failed', transition('retest', 'failed'), transition('developing', 'near-breakout')],
    ];
    for (const [patternTransition, matching, other] of cases) {
      const stageRule = rule({ patternTransition });
      expect(evaluatePatternStageEodAlertRules([stageRule], [matching]), `${patternTransition} match`).toHaveLength(1);
      expect(evaluatePatternStageEodAlertRules([stageRule], [other]), `${patternTransition} other`).toHaveLength(0);
    }
    expect(EOD_ALERT_PATTERN_TRANSITIONS).toHaveLength(5);
  });

  it('builds a trigger dated on the transition bar with the pattern and stages in the condition', () => {
    const [trigger] = evaluatePatternStageEodAlertRules(
      [rule({ patternTransition: 'confirmed_to_retest' })],
      [transition('confirmed', 'retest')],
    );
    expect(trigger).toMatchObject({
      id: 'stage-rule:NSE:INFY:2026-12-15',
      ruleId: 'stage-rule',
      exchange: 'NSE',
      symbol: 'INFY',
      date: '2026-12-15',
      condition: 'Ascending Triangle: Confirmed -> Retest',
      triggerValue: 'Retest',
      scannerId: 'chart_ascending_triangle',
    });
  });

  it('fires once per symbol and date, then is suppressed by the existing trigger key', () => {
    const stageRule = rule({ patternTransition: 'confirmed_to_failed' });
    const twoPatternsSameBar = [
      transition('confirmed', 'failed'),
      transition('retest', 'failed', { scannerId: 'chart_cup_handle', scannerName: 'Cup & Handle' }),
      transition('confirmed', 'failed', { symbol: 'TCS' }),
    ];
    const first = evaluatePatternStageEodAlertRules([stageRule], twoPatternsSameBar);
    expect(first.map((trigger) => trigger.symbol)).toEqual(['INFY', 'TCS']);

    const [afterFirstScan] = applyEodAlertTriggersToRules([stageRule], first);
    expect(evaluatePatternStageEodAlertRules([afterFirstScan!], twoPatternsSameBar)).toEqual([]);

    // A later bar is a new key and fires again.
    const nextDay = [transition('confirmed', 'failed', { date: '2026-12-16' })];
    expect(evaluatePatternStageEodAlertRules([afterFirstScan!], nextDay)).toHaveLength(1);
  });

  it('honours the scanner filter, current-chart scope, disabled rules and invalid transitions', () => {
    const retest = transition('confirmed', 'retest');
    const base = { patternTransition: 'confirmed_to_retest' as const };
    expect(evaluatePatternStageEodAlertRules([rule({ ...base, scannerId: 'chart_cup_handle' })], [retest])).toEqual([]);
    expect(evaluatePatternStageEodAlertRules([rule({ ...base, scannerId: 'chart_ascending_triangle' })], [retest])).toHaveLength(1);
    const chartScoped = { ...base, scope: 'current-chart' as const, exchange: 'NSE' };
    expect(evaluatePatternStageEodAlertRules([rule({ ...chartScoped, symbol: 'TCS' })], [retest])).toEqual([]);
    expect(evaluatePatternStageEodAlertRules([rule({ ...chartScoped, symbol: 'INFY' })], [retest])).toHaveLength(1);
    expect(evaluatePatternStageEodAlertRules([rule({ ...base, enabled: false })], [retest])).toEqual([]);
    expect(evaluatePatternStageEodAlertRules([rule({ patternTransition: null })], [retest])).toEqual([]);
    expect(evaluatePatternStageEodAlertRules([rule({ ...base, conditionType: 'scanner_match' })], [retest])).toEqual([]);

    expect(hasEnabledPatternStageAlertRule([rule(base)])).toBe(true);
    expect(hasEnabledPatternStageAlertRule([rule({ ...base, enabled: false })])).toBe(false);
    expect(hasEnabledPatternStageAlertRule([rule({ patternTransition: null })])).toBe(false);
  });

  it('survives a settings round trip and never degrades into a price rule', () => {
    const created = createPatternStageAlertRule('confirmed_to_target_reached', {
      scannerId: 'chart_flat_base',
      scannerName: 'Flat Base',
    });
    expect(created).toMatchObject({
      conditionType: 'pattern_stage',
      scope: 'any-scanned-symbol',
      frequency: 'once_per_symbol_date',
      name: 'Flat Base: Confirmed -> Target Reached',
    });
    const [restored] = normalizeEodAlertRules(JSON.parse(JSON.stringify([created])));
    expect(restored).toMatchObject({
      conditionType: 'pattern_stage',
      patternTransition: 'confirmed_to_target_reached',
      scannerId: 'chart_flat_base',
    });
    expect(formatAlertCondition(restored!)).toBe('Pattern stage: Flat Base Confirmed -> Target Reached');

    const [unknownTransition] = normalizeEodAlertRules([{ ...created, patternTransition: 'made_up' }]);
    expect(unknownTransition).toMatchObject({ conditionType: 'pattern_stage', patternTransition: null });
    expect(formatAlertCondition(unknownTransition!)).toContain('transition not set');
  });

  it('never forces a TypeScript fallback, and still bypasses the scan cache', () => {
    const stageRule = rule({ patternTransition: 'confirmed_to_retest' });
    const classified = classifyNativeAlertRules([stageRule], [{ exchange: 'NSE', symbol: 'INFY' }], false, 260);
    expect(classified.unsupportedRules).toEqual([]);
    expect(classified.barAlertRules).toEqual([]);
    expect(classified.scannerMatchRules).toEqual([]);
    expect(canPrecheckNativeAlertRules([stageRule], false)).toBe(true);

    expect(
      evaluatePatternScanCacheEligibility({
        databasePath: 'E:\\Data\\DB',
        scannerIds: ['chart_ascending_triangle'],
        selectedChartPatternIds: ['chart_ascending_triangle'],
        includeDeveloping: true,
        lookbackBars: 260,
        evaluateHistory: false,
        toDate: null,
        priceBasis: 'raw',
        nativeBackend: true,
        alertRules: [stageRule],
      }),
    ).toEqual({ eligible: false, reason: 'alert rules are enabled' });
  });
});

describe('ACP-10 pattern stage alerts: ScannerWindow wiring', () => {
  it('evaluates stage rules from the enriched results and saves them with the other triggers', () => {
    const source = readFileSync(resolve(process.cwd(), 'src/components/ScannerWindow.tsx'), 'utf8');
    const run = source.slice(source.indexOf('const handleRun = async () => {'), source.indexOf('const handleRunAlertScan'));
    expect(run).toContain('const collectStageTransitions = hasEnabledPatternStageAlertRule(settings.eodAlertRules);');
    expect(run).toContain('collectStageTransitions,');
    const evaluate = run.indexOf('stageAlertTriggers = evaluatePatternStageEodAlertRules(');
    const write = run.indexOf('await writeAppSettings');
    expect(evaluate).toBeGreaterThan(-1);
    expect(write).toBeGreaterThan(evaluate);
    expect(run).toContain('applyEodAlertTriggersToRules(latestSettings.eodAlertRules, allAlertTriggers)');
    expect(run).toContain('createEodAlertHistoryEvents(allAlertTriggers, scannedAt)');
    expect(source).toContain('data-testid="scanner-pattern-stage-alert"');
  });
});
