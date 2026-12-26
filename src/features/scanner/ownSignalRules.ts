// The user's own signal rules, as the scan of intraday bars takes them (scanner
// roadmap, part 7c).
//
// They are the rules of the Signals window. A rule compares prices, numbers and
// indicators of a chart; the scan calculates EMA, SMA and RSI itself. So each
// rule is written out here, with the period and the price of its indicators, or
// with the reason why it cannot be scanned. The backend judges it in
// `intraday_scan_own_signals.rs`.

import type { ChartSignalRule, OverlayIndicator, SignalIndicatorMemory, SignalTarget } from '@/engine/types';
import type { IntradayRuleInfo } from '@/features/scanner/intradayScan';
import { rememberedIndicatorName, SIGNAL_SOURCE_NAMES, signalIndicatorName } from '@/features/signals/signalIndicators';
import { NATIVE_CUSTOM_SIGNAL_LIMITS } from '@/platform/nativeScanContract';
import type { IntradayOwnRule, IntradayOwnRuleSide } from '@/platform';

/** What the id of an own rule starts with, in the settings, the request, the matches and the alerts. */
export const OWN_RULE_PREFIX = 'own:';
/** The most own rules of one scan, as in the backend. */
export const MAX_OWN_RULES = NATIVE_CUSTOM_SIGNAL_LIMITS.maxRules;

/** What the backend calculates, and up to which period. */
const CALCULATED: ReadonlyMap<string, { kind: 'ema' | 'sma' | 'rsi'; maxPeriod: number }> = new Map([
  ['EMA', { kind: 'ema', maxPeriod: 200 }],
  ['SMA', { kind: 'sma', maxPeriod: 200 }],
  ['RSI', { kind: 'rsi', maxPeriod: 100 }],
]);

/** One own rule: what the backend is told, or why it cannot be scanned. */
export type OwnIntradayRule = IntradayRuleInfo &
  ({ definition: IntradayOwnRule; refusal: null } | { definition: null; refusal: string });

export function isOwnIntradayRule(ruleId: unknown): ruleId is string {
  return typeof ruleId === 'string' && ruleId.startsWith(OWN_RULE_PREFIX) && ruleId.length > OWN_RULE_PREFIX.length;
}

type Side = { side: IntradayOwnRuleSide; name: string } | { refusal: string };

/** What the reasons name when nothing else is told. The Backtester takes the same rules. */
const INTRADAY_SCAN = 'A scan of intraday bars';

function indicatorSide(
  who: string,
  name: string,
  { kind, period, source = 'close' }: SignalIndicatorMemory,
  plotKey: string | undefined,
): Side {
  const calculated = CALCULATED.get(kind);
  if (!calculated) return { refusal: `It uses ${name}. ${who} calculates only EMA, SMA and RSI.` };
  if (period === undefined || !Number.isInteger(period) || period < 1 || period > calculated.maxPeriod) {
    return { refusal: `It uses ${name}. ${who} calculates ${kind} 1 to ${calculated.maxPeriod}.` };
  }
  // The chart draws nothing for such a rule either.
  if (plotKey && plotKey !== calculated.kind) return { refusal: `It uses a line that ${name} does not have.` };
  return { side: { kind: calculated.kind, period, source }, name };
}

function sideOf(target: SignalTarget, indicators: readonly OverlayIndicator[], who: string): Side {
  // In this order, as the chart reads it (`engine/Signals.ts`).
  if (typeof target.staticValue === 'number') {
    return { side: { kind: 'constant', value: target.staticValue }, name: String(target.staticValue) };
  }
  if (!target.indicatorId) {
    const source = target.source ?? 'close';
    return { side: { kind: 'ohlc', source }, name: SIGNAL_SOURCE_NAMES[source] };
  }
  const current = indicators.find((indicator) => indicator.id === target.indicatorId);
  if (!current) {
    return target.indicator
      ? indicatorSide(who, rememberedIndicatorName(target.indicator), target.indicator, target.plotKey)
      : { refusal: 'Its indicator is on no open chart. Open a chart that has it, or change the rule in the Signals window.' };
  }
  const name = signalIndicatorName(current);
  if (CALCULATED.has(current.kind)) {
    if (current.sourceIndicatorId) return { refusal: `It uses ${name}. ${who} calculates from prices only.` };
    if (current.timeframe) return { refusal: `It uses ${name} with a time frame of its own.` };
    if (current.offset) return { refusal: `It uses ${name} moved by ${current.offset} bars.` };
  }
  const { kind } = current;
  const period = 'period' in current ? current.period : undefined;
  const source = 'source' in current ? current.source : undefined;
  return indicatorSide(who, name, { kind, period, source }, target.plotKey);
}

const bytesOf = (text: string) => new TextEncoder().encode(text).length;

/**
 * The rules of the Signals window for a scan, in their order. `indicators` are those of the open
 * charts, and `who` is what the reasons name.
 */
export function ownIntradayRules(
  rules: readonly ChartSignalRule[],
  indicators: readonly OverlayIndicator[],
  who = INTRADAY_SCAN,
): OwnIntradayRule[] {
  return rules.map((rule): OwnIntradayRule => {
    const id = `${OWN_RULE_PREFIX}${rule.id}`;
    const first = sideOf(rule.seriesA, indicators, who);
    const second = sideOf(rule.seriesB, indicators, who);
    if ('refusal' in first || 'refusal' in second) {
      const refusal = 'refusal' in first ? first.refusal : 'refusal' in second ? second.refusal : '';
      return { id, label: rule.label.trim() || 'Signal rule', hint: refusal, definition: null, refusal };
    }
    const isUp = rule.conditionType === 'crosses_above' || rule.conditionType === 'greater_than';
    const does = `${first.name} goes ${isUp ? 'above' : 'below'} ${second.name}`;
    const label = rule.label.trim() || does;
    if (bytesOf(label) > NATIVE_CUSTOM_SIGNAL_LIMITS.maxLabelBytes || bytesOf(rule.id) > NATIVE_CUSTOM_SIGNAL_LIMITS.maxRuleIdBytes) {
      const refusal = 'Its name is too long. Give it a shorter one in the Signals window.';
      return { id, label, hint: refusal, definition: null, refusal };
    }
    return {
      id,
      label,
      hint: `${does}. It matches on the bar on which that happens.`,
      definition: { id, label, conditionType: rule.conditionType, seriesA: first.side, seriesB: second.side },
      refusal: null,
    };
  });
}
