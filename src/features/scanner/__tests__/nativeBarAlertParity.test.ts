import { describe, expect, it } from 'vitest';
import fixture from '@/features/scanner/fixtures/nativeBarAlertParityFixtures.v1.json';
import {
  evaluateDrawingEodAlertRules,
  evaluateIndicatorEodAlertRules,
  evaluatePriceEodAlertRules,
  hydrateNativeBarAlertHit,
  type EodAlertRule,
} from '@/features/alerts/eodAlerts';
import type { IndicatorAlertSeriesKey } from '@/features/alerts/indicatorAlertContracts';
import type { NativeBarAlertConditionV1 } from '@/features/scanner/nativeScanContract';
import { compileNativeBarAlertRule } from '@/features/scanner/nativeScannerRun';
import type { EodBar } from '@/plugins/scanner/types';

type FixtureCase = typeof fixture.cases[number];
type FixtureRule = FixtureCase['rules'][number];

function toEodAlertRule(rule: FixtureRule): EodAlertRule {
  const condition = rule.condition as NativeBarAlertConditionV1;
  const base: EodAlertRule = {
    id: rule.id,
    enabled: true,
    locked: true,
    name: `Alert ${rule.id}`,
    scope: rule.scope as EodAlertRule['scope'],
    conditionType: condition.kind,
    frequency: 'once_per_symbol_date',
    exchange: rule.exchange,
    symbol: rule.symbol,
    message: '',
    createdAt: '2025-01-01T00:00:00.000Z',
    updatedAt: '2025-01-01T00:00:00.000Z',
  };
  if (condition.kind === 'price') {
    return {
      ...base,
      priceField: condition.field,
      operator: condition.operator,
      value: condition.value,
    };
  }
  if (condition.kind === 'indicator') {
    return {
      ...base,
      indicatorLeft: condition.left as IndicatorAlertSeriesKey,
      indicatorRight: condition.right as IndicatorAlertSeriesKey | null,
      indicatorOperator: condition.operator,
      indicatorValue: condition.value,
    };
  }
  return {
    ...base,
    drawingKind: condition.drawingKind,
    drawingOperator: condition.operator,
    drawingPrice: condition.price,
    drawingStartIndex: condition.startIndex,
    drawingStartDate: condition.startDate,
    drawingStartPrice: condition.startPrice,
    drawingEndIndex: condition.endIndex,
    drawingEndDate: condition.endDate,
    drawingEndPrice: condition.endPrice,
    ...(condition.logScale ? { drawingLogScale: true as const } : {}),
    drawingStatus: 'linked',
  };
}

it('sends the scale of a sloped line to the engine, and nothing new for a regular one', () => {
  const { rules } = fixture.cases.find(({ id }) => id === 'drawing_log_scale_lines')!;
  expect(rules.some((rule) => 'logScale' in rule.condition)).toBe(true);
  expect(rules.map((rule) => compileNativeBarAlertRule(toEodAlertRule(rule))?.condition)).toEqual(rules.map((rule) => rule.condition));
});

describe('WP-05 Phase 5B TypeScript bar-alert parity fixture', () => {
  it.each(fixture.cases)('matches authoritative TypeScript evaluators for $id', (testCase) => {
    const slicedBars: EodBar[] = (
      testCase.lookbackBars !== null && testCase.bars.length > testCase.lookbackBars
        ? testCase.bars.slice(-testCase.lookbackBars)
        : testCase.bars
    ).map((bar) => ({ ...bar, symbol: testCase.symbol }));

    const rules = testCase.rules.map(toEodAlertRule);
    const context = {
      exchange: testCase.exchange,
      symbol: testCase.symbol,
      bars: slicedBars,
    };

    const tsTriggers = slicedBars.length < 2
      ? []
      : [
          ...evaluatePriceEodAlertRules(rules, context),
          ...evaluateIndicatorEodAlertRules(rules, context),
          ...evaluateDrawingEodAlertRules(rules, context),
        ];

    const rulesById = new Map(rules.map((r) => [r.id, r]));
    const hydratedFromFixture = testCase.expectedHits
      .map((hit) => hydrateNativeBarAlertHit(rulesById.get(hit.ruleId)!, hit, '2025-01-01T00:00:00.000Z'))
      .filter((t): t is NonNullable<typeof t> => Boolean(t));

    expect(tsTriggers.map((t) => t.ruleId)).toEqual(testCase.expectedHits.map((h) => h.ruleId));
    expect(hydratedFromFixture.map((t) => t.id)).toEqual(tsTriggers.map((t) => t.id));
    tsTriggers.forEach((tsTrigger, index) => {
      const hydrated = hydratedFromFixture[index]!;
      expect(hydrated.ruleName).toBe(tsTrigger.ruleName);
      expect(hydrated.condition).toBe(tsTrigger.condition);
      expect(hydrated.message).toBe(tsTrigger.message);
      expect(hydrated.date).toBe(tsTrigger.date);
      expect(Math.abs(Number(hydrated.triggerValue) - Number(tsTrigger.triggerValue))).toBeLessThanOrEqual(1e-9);
    });
  });
});
