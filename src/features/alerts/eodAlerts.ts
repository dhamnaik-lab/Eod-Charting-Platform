import type { InstrumentKey } from '@/platform';
import type { ChartDrawing, ChartIndicator } from '@/engine/types';
import type { EodBar, ScannerResult } from '@/features/scanner/types';
import type { ChartPatternLifecycleStage } from '@/features/chartPatterns/types';
import type { PatternStageTransition } from '@/features/chartPatterns/stageTransitions';
import {
  buildIndicatorAlertSeriesBundle,
  getDefaultIndicatorAlertPresetForIndicator,
  getDefaultIndicatorAlertPresetDefinition,
  getIndicatorAlertLatestPair,
  getIndicatorAlertSeriesPair,
  type IndicatorAlertSeriesOperator,
  type IndicatorAlertSeriesKey,
  type IndicatorAlertSeriesRequest,
} from '@/features/alerts/indicatorAlertContracts';

export type EodAlertScope = 'current-chart' | 'any-scanned-symbol';
export type EodAlertConditionType = 'price' | 'scanner_match' | 'indicator' | 'drawing' | 'pattern_stage';
/** ACP-10: chart-pattern lifecycle transitions an alert rule can watch. */
export type EodAlertPatternTransition =
  | 'developing_to_near_breakout'
  | 'near_breakout_to_breakout'
  | 'confirmed_to_retest'
  | 'confirmed_to_target_reached'
  | 'confirmed_to_failed';
export type EodAlertPriceField = 'open' | 'high' | 'low' | 'close' | 'volume' | 'changePercent';
export type EodAlertOperator = 'above' | 'below' | 'crosses_above' | 'crosses_below';
export type EodAlertFrequency = 'once' | 'once_per_symbol_date' | 'every_scan' | 'once_until_reset';
export type EodAlertIndicatorOperator = IndicatorAlertSeriesOperator;
export type EodAlertDrawingKind = 'hline' | 'trendline' | 'ray';
export type EodAlertDrawingOperator = 'crosses' | 'crosses_above' | 'crosses_below';
export type EodAlertDrawingStatus = 'linked' | 'missing';

export interface EodAlertRule {
  id: string;
  enabled: boolean;
  locked: boolean;
  name: string;
  scope: EodAlertScope;
  conditionType: EodAlertConditionType;
  frequency: EodAlertFrequency;
  exchange?: string | null;
  symbol?: string | null;
  priceField?: EodAlertPriceField;
  operator?: EodAlertOperator;
  value?: number | null;
  scannerId?: string | null;
  scannerName?: string | null;
  /** Set for `pattern_stage` rules; `scannerId` then optionally limits the rule to one pattern. */
  patternTransition?: EodAlertPatternTransition | null;
  indicatorId?: string | null;
  indicatorKind?: string | null;
  indicatorLabel?: string | null;
  indicatorPresetId?: string | null;
  indicatorLeft?: IndicatorAlertSeriesKey | null;
  indicatorRight?: IndicatorAlertSeriesKey | null;
  indicatorOperator?: EodAlertIndicatorOperator | null;
  indicatorValue?: number | null;
  drawingId?: string | null;
  drawingKind?: EodAlertDrawingKind | null;
  drawingLabel?: string | null;
  drawingOperator?: EodAlertDrawingOperator | null;
  drawingPrice?: number | null;
  drawingStartIndex?: number | null;
  drawingStartDate?: string | null;
  drawingStartPrice?: number | null;
  drawingEndIndex?: number | null;
  drawingEndDate?: string | null;
  drawingEndPrice?: number | null;
  /** The sloped line was drawn on a log chart, where it goes by equal percentages and not by equal prices. */
  drawingLogScale?: true;
  drawingStatus?: EodAlertDrawingStatus | null;
  drawingMissingAt?: string | null;
  message?: string | null;
  lastTriggeredKey?: string | null;
  lastTriggeredAt?: string | null;
  triggeredKeys?: string[];
  createdAt: string;
  updatedAt: string;
}

export interface EodAlertTrigger {
  id: string;
  ruleId: string;
  ruleName: string;
  exchange: string;
  symbol: string;
  date: string;
  condition: string;
  triggerValue?: number | string | null;
  message: string;
  scannerId?: string | null;
  scannerName?: string | null;
  generatedAt: string;
}

export interface EodAlertHistoryEvent {
  id: string;
  ruleId: string;
  ruleName: string;
  exchange: string;
  symbol: string;
  date: string;
  condition: string;
  triggerValue?: number | string | null;
  message: string;
  scannerId?: string | null;
  scannerName?: string | null;
  triggeredAt: string;
  scannedAt: string;
}

export interface EodAlertEvaluationContext {
  exchange: string;
  symbol: string;
  bars: EodBar[];
}

const PRICE_FIELDS: EodAlertPriceField[] = ['open', 'high', 'low', 'close', 'volume', 'changePercent'];
const OPERATORS: EodAlertOperator[] = ['above', 'below', 'crosses_above', 'crosses_below'];
const INDICATOR_OPERATORS: EodAlertIndicatorOperator[] = ['above', 'below', 'crosses_above', 'crosses_below'];
const MAX_ALERT_HISTORY_EVENTS = 500;
/** Older trigger keys kept for a rule, on top of those that a repeated scan still needs. */
const MAX_OLDER_TRIGGERED_KEYS = 500;
/** Guards a damaged settings file only; well above one key for every symbol on three dates. */
const MAX_LOADED_TRIGGERED_KEYS = 20_000;

export function normalizeEodAlertRules(value: unknown): EodAlertRule[] {
  if (!Array.isArray(value)) {
    return [];
  }

  return value
    .map(normalizeEodAlertRule)
    .filter((rule): rule is EodAlertRule => Boolean(rule));
}

export function normalizeEodAlertHistoryEvents(value: unknown): EodAlertHistoryEvent[] {
  if (!Array.isArray(value)) {
    return [];
  }

  return value
    .map(normalizeEodAlertHistoryEvent)
    .filter((event): event is EodAlertHistoryEvent => Boolean(event))
    .sort((left, right) => right.scannedAt.localeCompare(left.scannedAt))
    .slice(0, MAX_ALERT_HISTORY_EVENTS);
}

export function createPriceAlertRule(instrument: InstrumentKey | null, currentClose?: number | null): EodAlertRule {
  const now = new Date().toISOString();
  const symbolLabel = instrument ? `${instrument.exchange}:${instrument.symbol}` : 'Current chart';
  return {
    id: createAlertId(),
    enabled: true,
    locked: true,
    name: `${symbolLabel} close above`,
    scope: 'current-chart',
    conditionType: 'price',
    frequency: 'once_per_symbol_date',
    exchange: instrument?.exchange ?? null,
    symbol: instrument?.symbol ?? null,
    priceField: 'close',
    operator: 'above',
    value: Number.isFinite(currentClose) ? Number(currentClose) : null,
    message: '',
    createdAt: now,
    updatedAt: now,
  };
}

export function createScannerMatchAlertRule(result: ScannerResult): EodAlertRule {
  const now = new Date().toISOString();
  return {
    id: createAlertId(),
    enabled: true,
    locked: true,
    name: `${result.scannerName} match`,
    scope: 'any-scanned-symbol',
    conditionType: 'scanner_match',
    frequency: 'once_per_symbol_date',
    scannerId: result.scannerId,
    scannerName: result.scannerName,
    message: '',
    createdAt: now,
    updatedAt: now,
  };
}

const POST_BREAKOUT_STAGES: readonly ChartPatternLifecycleStage[] = ['breakout', 'confirmed', 'retest'];

interface PatternTransitionDefinition {
  label: string;
  from: readonly ChartPatternLifecycleStage[];
  to: readonly ChartPatternLifecycleStage[];
}

const PATTERN_TRANSITIONS: Record<EodAlertPatternTransition, PatternTransitionDefinition> = {
  developing_to_near_breakout: {
    label: 'Developing -> Near Breakout',
    from: ['developing'],
    to: ['near-breakout'],
  },
  near_breakout_to_breakout: {
    label: 'Near Breakout -> Breakout',
    from: ['near-breakout'],
    to: ['breakout', 'confirmed'],
  },
  confirmed_to_retest: {
    label: 'Confirmed -> Retest',
    from: ['breakout', 'confirmed'],
    to: ['retest'],
  },
  confirmed_to_target_reached: {
    label: 'Confirmed -> Target Reached',
    from: POST_BREAKOUT_STAGES,
    to: ['target-reached'],
  },
  confirmed_to_failed: {
    label: 'Confirmed -> Failed',
    from: POST_BREAKOUT_STAGES,
    to: ['failed'],
  },
};

export const EOD_ALERT_PATTERN_TRANSITIONS = Object.keys(PATTERN_TRANSITIONS) as EodAlertPatternTransition[];

export function formatPatternTransitionLabel(transition: EodAlertPatternTransition): string {
  return PATTERN_TRANSITIONS[transition].label;
}

export function isEodAlertPatternTransition(value: unknown): value is EodAlertPatternTransition {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(PATTERN_TRANSITIONS, value);
}

/**
 * ACP-10: alert on a chart-pattern lifecycle transition for any scanned symbol. Pass a
 * scanner to limit the rule to one pattern.
 */
export function createPatternStageAlertRule(
  transition: EodAlertPatternTransition,
  scanner?: { scannerId: string; scannerName: string } | null,
): EodAlertRule {
  const now = new Date().toISOString();
  const label = formatPatternTransitionLabel(transition);
  return {
    id: createAlertId(),
    enabled: true,
    locked: true,
    name: scanner ? `${scanner.scannerName}: ${label}` : `Pattern stage: ${label}`,
    scope: 'any-scanned-symbol',
    conditionType: 'pattern_stage',
    frequency: 'once_per_symbol_date',
    patternTransition: transition,
    scannerId: scanner?.scannerId ?? null,
    scannerName: scanner?.scannerName ?? null,
    message: '',
    createdAt: now,
    updatedAt: now,
  };
}

export function createIndicatorAlertRule(
  instrument: InstrumentKey | null,
  indicator?: ChartIndicator | null,
): EodAlertRule | null {
  const now = new Date().toISOString();
  const symbolLabel = instrument ? `${instrument.exchange}:${instrument.symbol}` : 'Any scanned symbol';
  const preset = indicator
    ? getDefaultIndicatorAlertPresetForIndicator(indicator)
    : getDefaultIndicatorAlertPresetDefinition();
  if (!preset) {
    return null;
  }
  const rule: EodAlertRule = {
    id: createAlertId(),
    enabled: true,
    locked: true,
    name: `${symbolLabel} ${preset.label}`,
    scope: instrument ? 'current-chart' : 'any-scanned-symbol',
    conditionType: 'indicator',
    frequency: 'once_per_symbol_date',
    exchange: instrument?.exchange ?? null,
    symbol: instrument?.symbol ?? null,
    indicatorId: indicator?.id ?? null,
    indicatorKind: indicator?.kind ?? null,
    indicatorLabel: indicator ? formatIndicatorRuleSourceLabel(indicator) : null,
    indicatorPresetId: preset.id,
    indicatorLeft: preset.left,
    indicatorRight: preset.right,
    indicatorOperator: preset.operator,
    indicatorValue: preset.value,
    message: '',
    createdAt: now,
    updatedAt: now,
  };
  return {
    ...rule,
    name: `${symbolLabel} ${formatIndicatorAlertCondition(rule)}`,
  };
}

export function createDrawingAlertRule(
  instrument: InstrumentKey,
  drawing: ChartDrawing,
  bars: EodBar[],
  isLogScale = false,
): EodAlertRule | null {
  if (!isSupportedDrawingAlertDrawing(drawing)) {
    return null;
  }
  const geometryPatch = buildDrawingAlertGeometryPatch(drawing, bars, isLogScale);
  if (!geometryPatch) {
    return null;
  }

  const now = new Date().toISOString();
  const drawingLabel = formatDrawingAlertLabel(drawing);
  const baseRule = {
    id: createAlertId(),
    enabled: true,
    locked: true,
    name: `${instrument.exchange}:${instrument.symbol} ${drawingLabel} cross`,
    scope: 'current-chart' as const,
    conditionType: 'drawing' as const,
    frequency: 'once_per_symbol_date' as const,
    exchange: instrument.exchange,
    symbol: instrument.symbol,
    drawingId: drawing.id,
    drawingKind: drawing.kind,
    drawingLabel,
    drawingOperator: 'crosses' as const,
    drawingStatus: 'linked' as const,
    drawingMissingAt: null,
    message: '',
    createdAt: now,
    updatedAt: now,
  };

  if (drawing.kind === 'hline') {
    return {
      ...baseRule,
      ...geometryPatch,
    };
  }

  return {
    ...baseRule,
    ...geometryPatch,
  };
}

export function buildDrawingAlertGeometryPatch(
  drawing: ChartDrawing,
  bars: EodBar[],
  isLogScale = false,
): Partial<EodAlertRule> | null {
  if (!isSupportedDrawingAlertDrawing(drawing)) {
    return null;
  }
  if (drawing.kind === 'hline') {
    return {
      drawingKind: drawing.kind,
      drawingLabel: formatDrawingAlertLabel(drawing),
      drawingPrice: drawing.price,
      drawingStatus: 'linked',
      drawingMissingAt: null,
    };
  }
  const [start, end] = placeLineEndsOnBars(drawing, bars, isLogScale);
  return {
    drawingKind: drawing.kind,
    drawingLabel: formatDrawingAlertLabel(drawing),
    drawingStartIndex: start.index,
    drawingStartDate: bars[start.index]?.date ?? null,
    drawingStartPrice: start.price,
    drawingEndIndex: end.index,
    drawingEndDate: bars[end.index]?.date ?? null,
    drawingEndPrice: end.price,
    // Left out for a regular scale, as in the rules from before there was a choice.
    drawingLogScale: isLogScale ? true : undefined,
    drawingStatus: 'linked',
    drawingMissingAt: null,
  };
}

interface LinePoint {
  index: number;
  price: number;
}

/**
 * The price of a straight line at a bar. On a log chart the logarithm of the price goes evenly. A price of
 * zero or below has none, and is counted on a regular scale. `bar_alerts.rs` counts the same.
 */
function linePriceAt(start: LinePoint, end: LinePoint, index: number, isLogScale: boolean): number {
  const part = index - start.index;
  const length = end.index - start.index;
  if (isLogScale && start.price > 0 && end.price > 0) {
    // Exactly the price of the point, often a close: the way there and back through the logarithm can miss it by a hair.
    if (part === 0 || start.price === end.price) return start.price;
    if (part === length) return end.price;
    const from = Math.log(start.price);
    return Math.exp(from + ((Math.log(end.price) - from) / length) * part);
  }
  return start.price + ((end.price - start.price) / length) * part;
}

/**
 * The rule of a line whose chart went to a log scale, or back. The points keep the dates and prices the alert
 * has; its bars and prices can be others than those of the chart now. Only a point that stands in for an end
 * outside of its bars gets the price that the same line has there on the new scale. Null when nothing changes.
 */
export function buildDrawingAlertScalePatch(
  rule: EodAlertRule,
  drawing: { startIndex: number; endIndex: number } | null,
  bars: ReadonlyArray<{ date: string }>,
  isLogScale: boolean,
): Partial<EodAlertRule> | null {
  const wasLogScale = rule.drawingLogScale === true;
  if (wasLogScale === isLogScale) return null;
  const scale = { drawingLogScale: isLogScale ? (true as const) : undefined };
  const startPrice = normalizeOptionalNumber(rule.drawingStartPrice);
  const endPrice = normalizeOptionalNumber(rule.drawingEndPrice);
  if (!drawing || drawing.startIndex === drawing.endIndex || startPrice === null || endPrice === null) return scale;

  const placeOf = (index: number, date: string | null | undefined): number => {
    if (!date || bars[index]?.date === date) return index;
    const after = bars.findIndex((bar) => bar.date > date);
    return after < 0 ? bars.length - 1 : after > 0 ? after - 1 : index;
  };
  const from = { index: placeOf(drawing.startIndex, rule.drawingStartDate), price: startPrice };
  const to = { index: placeOf(drawing.endIndex, rule.drawingEndDate), price: endPrice };
  if (from.index === to.index || (from.index === drawing.startIndex && to.index === drawing.endIndex)) return scale;
  const end = (index: number) => ({ index, price: linePriceAt(from, to, index, wasLogScale) });
  const [start, last] = [end(drawing.startIndex), end(drawing.endIndex)];
  return {
    ...scale,
    drawingStartPrice: linePriceAt(start, last, from.index, isLogScale),
    drawingEndPrice: linePriceAt(start, last, to.index, isLogScale),
  };
}

/**
 * An end drawn past the last bar has no date to find it by later, so the alert keeps the point
 * where the same line meets the last bar. The line itself does not change. When that point is the
 * other end, the ends stay as drawn.
 */
function placeLineEndsOnBars(
  drawing: { startIndex: number; startPrice: number; endIndex: number; endPrice: number },
  bars: EodBar[],
  isLogScale: boolean,
): [start: LinePoint, end: LinePoint] {
  const start = { index: drawing.startIndex, price: drawing.startPrice };
  const end = { index: drawing.endIndex, price: drawing.endPrice };
  const lastIndex = bars.length - 1;
  if (start.index === end.index) return [start, end];
  const onLastBar = { index: lastIndex, price: linePriceAt(start, end, lastIndex, isLogScale) };
  if (end.index > lastIndex && start.index < lastIndex) return [start, onLastBar];
  if (start.index > lastIndex && end.index < lastIndex) return [onLastBar, end];
  const isOnBars = (index: number) => index >= 0 && index <= lastIndex;
  // Neither end has a date: one goes to the last bar, and the other keeps its distance from it.
  return isOnBars(start.index) || isOnBars(end.index) ? [start, end] : [onLastBar, end];
}

export function createEodAlertHistoryEvents(
  triggers: EodAlertTrigger[],
  scannedAt = new Date().toISOString(),
): EodAlertHistoryEvent[] {
  return triggers.map((trigger) => ({
    id: `${trigger.id}:${scannedAt}`,
    ruleId: trigger.ruleId,
    ruleName: trigger.ruleName,
    exchange: trigger.exchange,
    symbol: trigger.symbol,
    date: trigger.date,
    condition: trigger.condition,
    triggerValue: trigger.triggerValue ?? null,
    message: trigger.message,
    scannerId: trigger.scannerId ?? null,
    scannerName: trigger.scannerName ?? null,
    triggeredAt: trigger.generatedAt,
    scannedAt,
  }));
}

export function appendEodAlertHistoryEvents(
  history: EodAlertHistoryEvent[],
  events: EodAlertHistoryEvent[],
): EodAlertHistoryEvent[] {
  if (events.length === 0) {
    return history.slice(0, MAX_ALERT_HISTORY_EVENTS);
  }

  const byId = new Map<string, EodAlertHistoryEvent>();
  [...history, ...events].forEach((event) => byId.set(event.id, event));
  return Array.from(byId.values())
    .sort((left, right) => right.scannedAt.localeCompare(left.scannedAt))
    .slice(0, MAX_ALERT_HISTORY_EVENTS);
}

export function evaluatePriceEodAlertRules(
  rules: EodAlertRule[],
  context: EodAlertEvaluationContext,
): EodAlertTrigger[] {
  const latest = context.bars.at(-1);
  const previous = context.bars.at(-2);
  if (!latest) {
    return [];
  }

  return rules
    .filter((rule) => isPriceRuleForContext(rule, context))
    .map((rule) => evaluatePriceRule(rule, context, latest, previous))
    .filter((trigger): trigger is EodAlertTrigger => Boolean(trigger));
}

export function evaluateIndicatorEodAlertRules(
  rules: EodAlertRule[],
  context: EodAlertEvaluationContext,
): EodAlertTrigger[] {
  const latest = context.bars.at(-1);
  if (!latest) {
    return [];
  }

  const indicatorRules = rules.filter((rule) => isIndicatorRuleForContext(rule, context));
  if (indicatorRules.length === 0) {
    return [];
  }

  const seriesRequests = getIndicatorSeriesRequests(indicatorRules);
  const bundle = buildIndicatorAlertSeriesBundle(context.bars, seriesRequests);
  return indicatorRules
    .map((rule) => evaluateIndicatorRule(rule, context, latest.date, bundle))
    .filter((trigger): trigger is EodAlertTrigger => Boolean(trigger));
}

export function evaluateDrawingEodAlertRules(
  rules: EodAlertRule[],
  context: EodAlertEvaluationContext,
): EodAlertTrigger[] {
  const latestIndex = context.bars.length - 1;
  const previousIndex = context.bars.length - 2;
  const latest = context.bars[latestIndex];
  const previous = context.bars[previousIndex];
  if (!latest || !previous) {
    return [];
  }

  return rules
    .filter((rule) => isDrawingRuleForContext(rule, context))
    .map((rule) => evaluateDrawingRule(rule, context, latestIndex, previousIndex))
    .filter((trigger): trigger is EodAlertTrigger => Boolean(trigger));
}

/**
 * WP-05 Phase 5B: hydrates a verified read-only native bar-alert hit using the
 * authoritative TypeScript suppression, trigger key, and `en-IN` formatting rules.
 */
export function hydrateNativeBarAlertHit(
  rule: EodAlertRule,
  hit: { exchange: string; symbol: string; date: string; triggerValue: number },
  generatedAt = new Date().toISOString(),
): EodAlertTrigger | null {
  if (!rule.enabled || (rule.conditionType === 'drawing' && rule.drawingStatus === 'missing')) {
    return null;
  }
  const key = buildAlertTriggerKey(rule.id, hit.exchange, hit.symbol, hit.date);
  if (shouldSuppressTrigger(rule, key)) {
    return null;
  }
  return {
    id: key,
    ruleId: rule.id,
    ruleName: formatAlertRuleName(rule),
    exchange: hit.exchange,
    symbol: hit.symbol,
    date: hit.date,
    condition: formatAlertCondition(rule),
    triggerValue: hit.triggerValue,
    message: formatAlertMessage(rule, `${rule.name} triggered on ${hit.exchange}:${hit.symbol}`),
    generatedAt,
  };
}

export function evaluateScannerMatchEodAlertRules(
  rules: EodAlertRule[],
  results: ScannerResult[],
): EodAlertTrigger[] {
  return results.flatMap((result) =>
    rules
      .filter((rule) => isScannerMatchRuleForResult(rule, result))
      .map((rule) => {
        const key = buildAlertTriggerKey(rule.id, result.exchange, result.symbol, result.date);
        if (shouldSuppressTrigger(rule, key)) {
          return null;
        }
        const trigger: EodAlertTrigger = {
          id: key,
          ruleId: rule.id,
          ruleName: formatAlertRuleName(rule),
          exchange: result.exchange,
          symbol: result.symbol,
          date: result.date,
          condition: `${result.scannerName} match`,
          triggerValue: result.score ?? null,
          message: formatAlertMessage(rule, `${result.scannerName} matched ${result.exchange}:${result.symbol}`),
          scannerId: result.scannerId,
          scannerName: result.scannerName,
          generatedAt: new Date().toISOString(),
        };
        return trigger;
      })
      .filter((trigger): trigger is EodAlertTrigger => Boolean(trigger)),
  );
}

/**
 * ACP-10: evaluates `pattern_stage` rules against transitions detected on the latest
 * completed bar. Suppression uses the same `ruleId:exchange:symbol:date` key as every other
 * rule type, so `once_per_symbol_date` yields at most one trigger per rule, symbol and bar.
 */
export function evaluatePatternStageEodAlertRules(
  rules: readonly EodAlertRule[],
  transitions: readonly PatternStageTransition[],
): EodAlertTrigger[] {
  const triggers: EodAlertTrigger[] = [];
  const emittedKeys = new Set<string>();
  for (const transition of transitions) {
    for (const rule of rules) {
      if (!isPatternStageRuleForTransition(rule, transition)) continue;
      const key = buildAlertTriggerKey(rule.id, transition.exchange, transition.symbol, transition.date);
      if (emittedKeys.has(key) || shouldSuppressTrigger(rule, key)) continue;
      emittedKeys.add(key);
      const condition = `${transition.scannerName}: ${formatPatternStageLabel(transition.fromStage)} -> ${formatPatternStageLabel(transition.toStage)}`;
      triggers.push({
        id: key,
        ruleId: rule.id,
        ruleName: formatAlertRuleName(rule),
        exchange: transition.exchange,
        symbol: transition.symbol,
        date: transition.date,
        condition,
        triggerValue: formatPatternStageLabel(transition.toStage),
        message: formatAlertMessage(rule, `${condition} on ${transition.exchange}:${transition.symbol}`),
        scannerId: transition.scannerId,
        scannerName: transition.scannerName,
        generatedAt: new Date().toISOString(),
      });
    }
  }
  return triggers;
}

/** True when at least one enabled rule watches pattern stage transitions. */
export function hasEnabledPatternStageAlertRule(rules: readonly EodAlertRule[]): boolean {
  return rules.some(
    (rule) => rule.enabled && rule.conditionType === 'pattern_stage' && isEodAlertPatternTransition(rule.patternTransition),
  );
}

export function applyEodAlertTriggersToRules(
  rules: EodAlertRule[],
  triggers: EodAlertTrigger[],
): EodAlertRule[] {
  if (triggers.length === 0) {
    return rules;
  }

  const triggersByRule = new Map<string, EodAlertTrigger[]>();
  triggers.forEach((trigger) => {
    const ruleTriggers = triggersByRule.get(trigger.ruleId) ?? [];
    ruleTriggers.push(trigger);
    triggersByRule.set(trigger.ruleId, ruleTriggers);
  });

  return rules.map((rule) => {
    const ruleTriggers = triggersByRule.get(rule.id);
    if (!ruleTriggers?.length) {
      return rule;
    }
    const trigger = ruleTriggers.at(-1)!;
    const triggeredKeys = appendRuleTriggeredKeys(
      rule.triggeredKeys ?? [],
      ruleTriggers.map((candidate) => candidate.id),
    );
    return {
      ...rule,
      enabled: rule.frequency === 'once' ? false : rule.enabled,
      lastTriggeredKey: trigger.id,
      lastTriggeredAt: trigger.generatedAt,
      triggeredKeys,
      updatedAt: trigger.generatedAt,
    };
  });
}

export function resetEodAlertRuleTriggerState(rule: EodAlertRule): EodAlertRule {
  return {
    ...rule,
    lastTriggeredKey: null,
    lastTriggeredAt: null,
    triggeredKeys: [],
    updatedAt: new Date().toISOString(),
  };
}

export function formatAlertCondition(rule: EodAlertRule): string {
  if (rule.conditionType === 'scanner_match') {
    return rule.scannerName ? `Scanner match: ${rule.scannerName}` : 'Scanner match';
  }
  if (rule.conditionType === 'indicator') {
    return formatIndicatorAlertCondition(rule);
  }
  if (rule.conditionType === 'drawing') {
    return formatDrawingAlertCondition(rule);
  }
  if (rule.conditionType === 'pattern_stage') {
    const label = isEodAlertPatternTransition(rule.patternTransition)
      ? formatPatternTransitionLabel(rule.patternTransition)
      : 'transition not set';
    return rule.scannerName ? `Pattern stage: ${rule.scannerName} ${label}` : `Pattern stage: ${label}`;
  }

  const field = rule.priceField ?? 'close';
  const operator = formatAlertOperator(rule.operator ?? 'above');
  const value = rule.value ?? '';
  return `${formatPriceField(field)} ${operator} ${value}`;
}

export function formatAlertRuleName(rule: EodAlertRule): string {
  if (rule.conditionType === 'drawing') {
    const symbol = rule.exchange && rule.symbol ? `${rule.exchange}:${rule.symbol}` : 'Chart';
    return `${symbol} ${formatDrawingAlertRuleLabel(rule)} cross`;
  }
  return rule.name;
}

export function formatIndicatorAlertCondition(rule: EodAlertRule): string {
  const left = formatIndicatorSeriesKey(rule.indicatorLeft ?? null);
  const operator = formatAlertOperator(rule.indicatorOperator ?? 'crosses_above');
  if (rule.indicatorRight) {
    return `${left} ${operator} ${formatIndicatorSeriesKey(rule.indicatorRight)}`;
  }
  return `${left} ${operator} ${rule.indicatorValue ?? ''}`;
}

export function formatDrawingAlertCondition(rule: EodAlertRule): string {
  const drawing = formatDrawingAlertRuleLabel(rule);
  const operator = formatDrawingAlertOperator(rule.drawingOperator ?? 'crosses');
  if (rule.drawingStatus === 'missing') {
    return `Missing drawing: ${drawing}`;
  }
  return `Close ${operator} ${drawing}`;
}

export function formatIndicatorSeriesKey(key: IndicatorAlertSeriesKey | null): string {
  if (!key) {
    return 'Indicator';
  }
  const parts = key.split('.');
  if (key === 'price.close') {
    return 'Close';
  }
  if (parts[0] === 'ema') {
    return `EMA ${parts[1]}`;
  }
  if (parts[0] === 'rsi') {
    return `RSI ${parts[1]}`;
  }
  if (parts[0] === 'macd') {
    return `MACD ${parts[1]}/${parts[2]}/${parts[3]}`;
  }
  if (parts[0] === 'macdSignal') {
    return `MACD Signal ${parts[1]}/${parts[2]}/${parts[3]}`;
  }
  return key;
}

function formatIndicatorRuleSourceLabel(indicator: ChartIndicator): string {
  if ('period' in indicator && typeof indicator.period === 'number') {
    return `${indicator.kind} ${indicator.period}`;
  }
  if (
    'fastPeriod' in indicator &&
    typeof indicator.fastPeriod === 'number' &&
    'slowPeriod' in indicator &&
    typeof indicator.slowPeriod === 'number'
  ) {
    if ('signalPeriod' in indicator && typeof indicator.signalPeriod === 'number') {
      return `${indicator.kind} ${indicator.fastPeriod}/${indicator.slowPeriod}/${indicator.signalPeriod}`;
    }
    return `${indicator.kind} ${indicator.fastPeriod}/${indicator.slowPeriod}`;
  }
  return indicator.kind;
}

export function formatAlertFrequency(frequency: EodAlertFrequency, scope?: EodAlertRule['scope']): string {
  // A rule on any symbol reports every match of the first scan that finds one, then stops.
  const anySymbol = scope === 'any-scanned-symbol';
  switch (frequency) {
    case 'once':
      return anySymbol ? 'One scan, all its matches' : 'Once';
    case 'once_per_symbol_date':
      return 'Once per symbol/date';
    case 'every_scan':
      return 'Every scan';
    case 'once_until_reset':
      return anySymbol ? 'One scan, all its matches, until reset' : 'Once until reset';
  }
}

function normalizeEodAlertHistoryEvent(value: unknown): EodAlertHistoryEvent | null {
  if (!value || typeof value !== 'object') {
    return null;
  }

  const record = value as Partial<EodAlertHistoryEvent>;
  if (!record.id || typeof record.id !== 'string') {
    return null;
  }
  if (!record.ruleId || typeof record.ruleId !== 'string') {
    return null;
  }
  if (!record.exchange || typeof record.exchange !== 'string') {
    return null;
  }
  if (!record.symbol || typeof record.symbol !== 'string') {
    return null;
  }
  if (!record.date || typeof record.date !== 'string') {
    return null;
  }

  const now = new Date().toISOString();
  return {
    id: record.id,
    ruleId: record.ruleId,
    ruleName: typeof record.ruleName === 'string' && record.ruleName.trim() ? record.ruleName.trim() : 'EOD Alert',
    exchange: record.exchange,
    symbol: record.symbol,
    date: record.date,
    condition: typeof record.condition === 'string' ? record.condition : '',
    triggerValue:
      typeof record.triggerValue === 'number' || typeof record.triggerValue === 'string'
        ? record.triggerValue
        : null,
    message: typeof record.message === 'string' ? record.message : '',
    scannerId: normalizeOptionalText(record.scannerId),
    scannerName: normalizeOptionalText(record.scannerName),
    triggeredAt: typeof record.triggeredAt === 'string' ? record.triggeredAt : now,
    scannedAt: typeof record.scannedAt === 'string' ? record.scannedAt : now,
  };
}

function normalizeEodAlertRule(value: unknown): EodAlertRule | null {
  if (!value || typeof value !== 'object') {
    return null;
  }

  const record = value as Partial<EodAlertRule>;
  if (!record.id || typeof record.id !== 'string') {
    return null;
  }

  const conditionType =
    record.conditionType === 'scanner_match'
      ? 'scanner_match'
      : record.conditionType === 'indicator'
        ? 'indicator'
        : record.conditionType === 'drawing'
          ? 'drawing'
          : record.conditionType === 'pattern_stage'
            ? 'pattern_stage'
            : 'price';
  const now = new Date().toISOString();
  return {
    id: record.id,
    enabled: record.enabled !== false,
    locked: record.locked !== false,
    name: typeof record.name === 'string' && record.name.trim() ? record.name.trim() : 'EOD Alert',
    scope: record.scope === 'any-scanned-symbol' ? 'any-scanned-symbol' : 'current-chart',
    conditionType,
    frequency: isFrequency(record.frequency) ? record.frequency : 'once_per_symbol_date',
    exchange: normalizeOptionalText(record.exchange),
    symbol: normalizeOptionalText(record.symbol),
    priceField: isPriceField(record.priceField) ? record.priceField : 'close',
    operator: isOperator(record.operator) ? record.operator : 'above',
    value: typeof record.value === 'number' && Number.isFinite(record.value) ? record.value : null,
    scannerId: normalizeOptionalText(record.scannerId),
    scannerName: normalizeOptionalText(record.scannerName),
    ...(conditionType === 'pattern_stage'
      ? { patternTransition: isEodAlertPatternTransition(record.patternTransition) ? record.patternTransition : null }
      : {}),
    indicatorId: normalizeOptionalText(record.indicatorId),
    indicatorKind: normalizeOptionalText(record.indicatorKind),
    indicatorLabel: normalizeOptionalText(record.indicatorLabel),
    indicatorPresetId: normalizeOptionalText(record.indicatorPresetId),
    indicatorLeft: normalizeIndicatorSeriesKey(record.indicatorLeft),
    indicatorRight: normalizeIndicatorSeriesKey(record.indicatorRight),
    indicatorOperator: isIndicatorOperator(record.indicatorOperator) ? record.indicatorOperator : 'crosses_above',
    indicatorValue: typeof record.indicatorValue === 'number' && Number.isFinite(record.indicatorValue) ? record.indicatorValue : null,
    drawingId: normalizeOptionalText(record.drawingId),
    drawingKind: isDrawingKind(record.drawingKind) ? record.drawingKind : null,
    drawingLabel: normalizeOptionalText(record.drawingLabel),
    drawingOperator: isDrawingOperator(record.drawingOperator) ? record.drawingOperator : 'crosses',
    drawingPrice: normalizeOptionalNumber(record.drawingPrice),
    drawingStartIndex: normalizeOptionalNumber(record.drawingStartIndex),
    drawingStartDate: normalizeOptionalText(record.drawingStartDate),
    drawingStartPrice: normalizeOptionalNumber(record.drawingStartPrice),
    drawingEndIndex: normalizeOptionalNumber(record.drawingEndIndex),
    drawingEndDate: normalizeOptionalText(record.drawingEndDate),
    drawingEndPrice: normalizeOptionalNumber(record.drawingEndPrice),
    ...(record.drawingLogScale === true ? { drawingLogScale: true as const } : {}),
    drawingStatus: isDrawingStatus(record.drawingStatus) ? record.drawingStatus : null,
    drawingMissingAt: normalizeOptionalText(record.drawingMissingAt),
    message: normalizeOptionalText(record.message),
    lastTriggeredKey: normalizeOptionalText(record.lastTriggeredKey),
    lastTriggeredAt: normalizeOptionalText(record.lastTriggeredAt),
    triggeredKeys: normalizeTriggeredKeys(record.triggeredKeys),
    createdAt: typeof record.createdAt === 'string' ? record.createdAt : now,
    updatedAt: typeof record.updatedAt === 'string' ? record.updatedAt : now,
  };
}

function evaluateIndicatorRule(
  rule: EodAlertRule,
  context: EodAlertEvaluationContext,
  date: string,
  bundle: ReturnType<typeof buildIndicatorAlertSeriesBundle>,
): EodAlertTrigger | null {
  const leftKey = rule.indicatorLeft;
  if (!leftKey) {
    return null;
  }

  const rightKey = rule.indicatorRight ?? null;
  const threshold = rightKey ? null : rule.indicatorValue;
  const pair = rightKey
    ? getIndicatorAlertSeriesPair(bundle, leftKey, rightKey)
    : getIndicatorAlertSeriesPair(bundle, leftKey, 'price.close');
  if (!pair) {
    return null;
  }

  const latestPair = getIndicatorAlertLatestPair(pair.left, pair.right);
  if (!latestPair) {
    return null;
  }

  const rightLatest = rightKey ? latestPair.rightLatest : threshold;
  const rightPrevious = rightKey ? latestPair.rightPrevious : threshold;
  if (
    typeof rightLatest !== 'number' ||
    typeof rightPrevious !== 'number' ||
    !Number.isFinite(rightLatest) ||
    !Number.isFinite(rightPrevious)
  ) {
    return null;
  }

  const matched = evaluateOperator(
    rule.indicatorOperator ?? 'crosses_above',
    latestPair.leftLatest,
    rightLatest,
    latestPair.leftPrevious,
    rightPrevious,
  );
  if (!matched) {
    return null;
  }

  const key = buildAlertTriggerKey(rule.id, context.exchange, context.symbol, date);
  if (shouldSuppressTrigger(rule, key)) {
    return null;
  }

  return {
    id: key,
    ruleId: rule.id,
    ruleName: formatAlertRuleName(rule),
    exchange: context.exchange,
    symbol: context.symbol,
    date,
    condition: formatAlertCondition(rule),
    triggerValue: latestPair.leftLatest,
    message: formatAlertMessage(rule, `${rule.name} triggered on ${context.exchange}:${context.symbol}`),
    generatedAt: new Date().toISOString(),
  };
}

function evaluateDrawingRule(
  rule: EodAlertRule,
  context: EodAlertEvaluationContext,
  latestIndex: number,
  previousIndex: number,
): EodAlertTrigger | null {
  const latest = context.bars[latestIndex];
  const previous = context.bars[previousIndex];
  if (!latest || !previous) {
    return null;
  }

  const latestLine = getDrawingAlertLineValue(rule, context.bars, latestIndex);
  const previousLine = getDrawingAlertLineValue(rule, context.bars, previousIndex);
  if (
    typeof latestLine !== 'number' ||
    typeof previousLine !== 'number' ||
    !Number.isFinite(latestLine) ||
    !Number.isFinite(previousLine)
  ) {
    return null;
  }

  const operator = rule.drawingOperator ?? 'crosses';
  const crossesAbove = previous.close <= previousLine && latest.close > latestLine;
  const crossesBelow = previous.close >= previousLine && latest.close < latestLine;
  const matched =
    operator === 'crosses_above'
      ? crossesAbove
      : operator === 'crosses_below'
        ? crossesBelow
        : crossesAbove || crossesBelow;
  if (!matched) {
    return null;
  }

  const key = buildAlertTriggerKey(rule.id, context.exchange, context.symbol, latest.date);
  if (shouldSuppressTrigger(rule, key)) {
    return null;
  }

  return {
    id: key,
    ruleId: rule.id,
    ruleName: formatAlertRuleName(rule),
    exchange: context.exchange,
    symbol: context.symbol,
    date: latest.date,
    condition: formatAlertCondition(rule),
    triggerValue: latest.close,
    message: formatAlertMessage(rule, `${rule.name} triggered on ${context.exchange}:${context.symbol}`),
    generatedAt: new Date().toISOString(),
  };
}

function evaluatePriceRule(
  rule: EodAlertRule,
  context: EodAlertEvaluationContext,
  latest: EodBar,
  previous?: EodBar,
): EodAlertTrigger | null {
  if (rule.value === null || rule.value === undefined || !Number.isFinite(rule.value)) {
    return null;
  }

  const field = rule.priceField ?? 'close';
  const latestValue = getPriceFieldValue(field, latest, previous);
  const previousValue = previous ? getPriceFieldValue(field, previous, undefined) : null;
  if (latestValue === null) {
    return null;
  }

  const matched = evaluateOperator(rule.operator ?? 'above', latestValue, rule.value, previousValue);
  if (!matched) {
    return null;
  }

  const key = buildAlertTriggerKey(rule.id, context.exchange, context.symbol, latest.date);
  if (shouldSuppressTrigger(rule, key)) {
    return null;
  }

  return {
    id: key,
    ruleId: rule.id,
    ruleName: formatAlertRuleName(rule),
    exchange: context.exchange,
    symbol: context.symbol,
    date: latest.date,
    condition: formatAlertCondition(rule),
    triggerValue: latestValue,
    message: formatAlertMessage(rule, `${rule.name} triggered on ${context.exchange}:${context.symbol}`),
    generatedAt: new Date().toISOString(),
  };
}

export function getDrawingAlertLineValue(
  rule: EodAlertRule,
  bars: EodBar[],
  barIndex: number,
): number | null {
  if (rule.drawingKind === 'hline') {
    return normalizeOptionalNumber(rule.drawingPrice);
  }
  if (rule.drawingKind !== 'trendline' && rule.drawingKind !== 'ray') {
    return null;
  }

  const startPrice = normalizeOptionalNumber(rule.drawingStartPrice);
  const endPrice = normalizeOptionalNumber(rule.drawingEndPrice);
  if (startPrice === null || endPrice === null) {
    return null;
  }

  const anchors = resolveDrawingAnchorIndexes(bars, rule);
  if (!anchors || anchors.startIndex === anchors.endIndex) {
    return null;
  }

  return linePriceAt(
    { index: anchors.startIndex, price: startPrice },
    { index: anchors.endIndex, price: endPrice },
    barIndex,
    rule.drawingLogScale === true,
  );
}

function isPriceRuleForContext(rule: EodAlertRule, context: EodAlertEvaluationContext): boolean {
  if (!rule.enabled || rule.conditionType !== 'price') {
    return false;
  }
  if (rule.scope === 'any-scanned-symbol') {
    return true;
  }
  return matchesInstrument(rule, context.exchange, context.symbol);
}

function isIndicatorRuleForContext(rule: EodAlertRule, context: EodAlertEvaluationContext): boolean {
  if (!rule.enabled || rule.conditionType !== 'indicator') {
    return false;
  }
  if (rule.scope === 'any-scanned-symbol') {
    return true;
  }
  return matchesInstrument(rule, context.exchange, context.symbol);
}

function isDrawingRuleForContext(rule: EodAlertRule, context: EodAlertEvaluationContext): boolean {
  if (!rule.enabled || rule.conditionType !== 'drawing') {
    return false;
  }
  if (rule.drawingStatus === 'missing') {
    return false;
  }
  if (rule.scope === 'any-scanned-symbol') {
    return true;
  }
  return matchesInstrument(rule, context.exchange, context.symbol);
}

function isScannerMatchRuleForResult(rule: EodAlertRule, result: ScannerResult): boolean {
  if (!rule.enabled || rule.conditionType !== 'scanner_match') {
    return false;
  }
  if (rule.scannerId && rule.scannerId !== result.scannerId) {
    return false;
  }
  if (rule.scope === 'current-chart' && !matchesInstrument(rule, result.exchange, result.symbol)) {
    return false;
  }
  return true;
}

function isPatternStageRuleForTransition(rule: EodAlertRule, transition: PatternStageTransition): boolean {
  if (!rule.enabled || rule.conditionType !== 'pattern_stage') {
    return false;
  }
  if (!isEodAlertPatternTransition(rule.patternTransition)) {
    return false;
  }
  const definition = PATTERN_TRANSITIONS[rule.patternTransition];
  if (!definition.from.includes(transition.fromStage) || !definition.to.includes(transition.toStage)) {
    return false;
  }
  if (rule.scannerId && rule.scannerId !== transition.scannerId) {
    return false;
  }
  if (rule.scope === 'current-chart' && !matchesInstrument(rule, transition.exchange, transition.symbol)) {
    return false;
  }
  return true;
}

function formatPatternStageLabel(stage: ChartPatternLifecycleStage): string {
  return stage
    .split('-')
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
}

function shouldSuppressTrigger(rule: EodAlertRule, key: string): boolean {
  if (rule.frequency === 'every_scan') {
    return false;
  }
  if (rule.frequency === 'once' || rule.frequency === 'once_until_reset') {
    return Boolean(rule.lastTriggeredAt || rule.lastTriggeredKey || rule.triggeredKeys?.length);
  }
  return rule.lastTriggeredKey === key || Boolean(rule.triggeredKeys?.includes(key));
}

function appendRuleTriggeredKeys(current: string[], keys: string[]): string[] {
  const added = new Set(keys);
  const next = Array.from(new Set([...current, ...keys]));
  // A rule on any symbol can match more than 500 of them on one date. All keys of the scan just
  // saved and of the two latest dates stay, or the same scan would repeat those alerts.
  const dateOf = (key: string) => key.slice(key.lastIndexOf(':') + 1);
  const latestDates = new Set([...new Set(next.map(dateOf))].sort().slice(-2));
  const isNeeded = (key: string) => added.has(key) || latestDates.has(dateOf(key));
  let excess = next.filter((key) => !isNeeded(key)).length - MAX_OLDER_TRIGGERED_KEYS;
  return next.filter((key) => {
    if (excess <= 0 || isNeeded(key)) return true;
    excess -= 1;
    return false;
  });
}

function matchesInstrument(rule: EodAlertRule, exchange: string, symbol: string): boolean {
  return (
    normalizeCompareText(rule.exchange) === normalizeCompareText(exchange) &&
    normalizeCompareText(rule.symbol) === normalizeCompareText(symbol)
  );
}

function getPriceFieldValue(field: EodAlertPriceField, bar: EodBar, previous?: EodBar): number | null {
  if (field === 'changePercent') {
    if (!previous || previous.close === 0) {
      return null;
    }
    return ((bar.close - previous.close) / previous.close) * 100;
  }
  return bar[field];
}

function evaluateOperator(
  operator: EodAlertOperator,
  current: number,
  target: number,
  previous: number | null,
  previousTarget = target,
): boolean {
  if (operator === 'above') {
    return current > target;
  }
  if (operator === 'below') {
    return current < target;
  }
  if (operator === 'crosses_above') {
    return previous !== null && previous <= previousTarget && current > target;
  }
  return previous !== null && previous >= previousTarget && current < target;
}

function buildAlertTriggerKey(ruleId: string, exchange: string, symbol: string, date: string): string {
  return `${ruleId}:${exchange}:${symbol}:${date}`;
}

function formatAlertMessage(rule: EodAlertRule, fallback: string): string {
  return rule.message?.trim() || fallback;
}

function formatPriceField(field: EodAlertPriceField): string {
  if (field === 'changePercent') {
    return 'Change %';
  }
  return field.charAt(0).toUpperCase() + field.slice(1);
}

function formatAlertOperator(operator: EodAlertOperator): string {
  switch (operator) {
    case 'above':
      return 'above';
    case 'below':
      return 'below';
    case 'crosses_above':
      return 'crosses above';
    case 'crosses_below':
      return 'crosses below';
  }
}

function formatDrawingAlertOperator(operator: EodAlertDrawingOperator): string {
  if (operator === 'crosses_above') {
    return 'crosses above';
  }
  if (operator === 'crosses_below') {
    return 'crosses below';
  }
  return 'crosses';
}

function formatDrawingKind(kind: EodAlertDrawingKind | null): string {
  if (kind === 'hline') {
    return 'horizontal line';
  }
  if (kind === 'trendline') {
    return 'trendline';
  }
  if (kind === 'ray') {
    return 'ray';
  }
  return 'drawing';
}

function formatDrawingAlertLabel(drawing: ChartDrawing): string {
  if (drawing.kind === 'hline') {
    return `horizontal line ${formatAlertNumber(drawing.price)}`;
  }
  if (drawing.kind === 'ray') {
    return 'ray';
  }
  return 'trendline';
}

function formatDrawingAlertRuleLabel(rule: EodAlertRule): string {
  if (rule.drawingKind === 'hline') {
    const price = normalizeOptionalNumber(rule.drawingPrice);
    if (price !== null) {
      return `horizontal line ${formatAlertNumber(price)}`;
    }
  }
  return rule.drawingLabel ?? formatDrawingKind(rule.drawingKind ?? null);
}

export function isSupportedDrawingAlertDrawing(drawing: ChartDrawing): drawing is Extract<ChartDrawing, { kind: EodAlertDrawingKind }> {
  return drawing.kind === 'hline' || drawing.kind === 'trendline' || drawing.kind === 'ray';
}

/**
 * Places both ends of a sloped line in `bars`. A stored index belongs to the chart the line
 * was drawn on, so it is a position in `bars` only for older rules that saved no date:
 * - a dated end must be one of `bars`; otherwise the line has no value here;
 * - when only one end has a date (the other was drawn past the last bar), the other end keeps
 *   its distance in bars from the dated one.
 * `bar_alerts.rs` resolves the same rules the same way.
 */
function resolveDrawingAnchorIndexes(
  bars: EodBar[],
  rule: EodAlertRule,
): { startIndex: number; endIndex: number } | null {
  const storedStart = normalizeOptionalNumber(rule.drawingStartIndex);
  const storedEnd = normalizeOptionalNumber(rule.drawingEndIndex);
  const startDate = normalizeOptionalText(rule.drawingStartDate);
  const endDate = normalizeOptionalText(rule.drawingEndDate);
  if (!startDate && !endDate) {
    return storedStart === null || storedEnd === null
      ? null
      : { startIndex: storedStart, endIndex: storedEnd };
  }

  const startIndex = startDate ? bars.findIndex((bar) => bar.date === startDate) : null;
  const endIndex = endDate ? bars.findIndex((bar) => bar.date === endDate) : null;
  if (startIndex === -1 || endIndex === -1) {
    return null;
  }
  if (startIndex !== null && endIndex !== null) {
    return { startIndex, endIndex };
  }
  if (storedStart === null || storedEnd === null) {
    return null;
  }
  return startIndex !== null
    ? { startIndex, endIndex: startIndex + (storedEnd - storedStart) }
    : { startIndex: endIndex! - (storedEnd - storedStart), endIndex: endIndex! };
}

function formatAlertNumber(value: number): string {
  return value.toLocaleString('en-IN', {
    minimumFractionDigits: Number.isInteger(value) ? 0 : 2,
    maximumFractionDigits: 2,
  });
}

function isPriceField(value: unknown): value is EodAlertPriceField {
  return typeof value === 'string' && PRICE_FIELDS.includes(value as EodAlertPriceField);
}

function isOperator(value: unknown): value is EodAlertOperator {
  return typeof value === 'string' && OPERATORS.includes(value as EodAlertOperator);
}

function isIndicatorOperator(value: unknown): value is EodAlertIndicatorOperator {
  return typeof value === 'string' && INDICATOR_OPERATORS.includes(value as EodAlertIndicatorOperator);
}

function isDrawingKind(value: unknown): value is EodAlertDrawingKind {
  return value === 'hline' || value === 'trendline' || value === 'ray';
}

function isDrawingOperator(value: unknown): value is EodAlertDrawingOperator {
  return value === 'crosses' || value === 'crosses_above' || value === 'crosses_below';
}

function isDrawingStatus(value: unknown): value is EodAlertDrawingStatus {
  return value === 'linked' || value === 'missing';
}

function isFrequency(value: unknown): value is EodAlertFrequency {
  return (
    value === 'once' ||
    value === 'once_per_symbol_date' ||
    value === 'every_scan' ||
    value === 'once_until_reset'
  );
}

function normalizeTriggeredKeys(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value
    .filter((key): key is string => typeof key === 'string' && key.trim().length > 0)
    .slice(-MAX_LOADED_TRIGGERED_KEYS);
}

function normalizeIndicatorSeriesKey(value: unknown): IndicatorAlertSeriesKey | null {
  if (typeof value !== 'string') {
    return null;
  }
  if (value === 'price.close') {
    return value;
  }
  const parts = value.split('.');
  if ((parts[0] === 'ema' || parts[0] === 'rsi') && isPositiveIntText(parts[1])) {
    return value as IndicatorAlertSeriesKey;
  }
  if (
    (parts[0] === 'macd' || parts[0] === 'macdSignal') &&
    isPositiveIntText(parts[1]) &&
    isPositiveIntText(parts[2]) &&
    isPositiveIntText(parts[3])
  ) {
    return value as IndicatorAlertSeriesKey;
  }
  return null;
}

function getIndicatorSeriesRequests(rules: EodAlertRule[]): IndicatorAlertSeriesRequest[] {
  const keys = new Set<IndicatorAlertSeriesKey>(['price.close']);
  rules.forEach((rule) => {
    if (rule.indicatorLeft) {
      keys.add(rule.indicatorLeft);
    }
    if (rule.indicatorRight) {
      keys.add(rule.indicatorRight);
    }
  });
  return Array.from(keys).map((key) => ({ key }));
}

function isPositiveIntText(value: string | undefined): boolean {
  if (!value) {
    return false;
  }
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0;
}

function normalizeOptionalText(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function normalizeOptionalNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function normalizeCompareText(value: unknown): string {
  return typeof value === 'string' ? value.trim().toUpperCase() : '';
}

function createAlertId(): string {
  return `alert-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}
