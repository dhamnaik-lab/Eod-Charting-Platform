// The indicators that signal rules compare: how they are named, and what a rule
// remembers of them.
//
// A rule holds only the id of an indicator of a chart. When that indicator is
// removed, or its chart is closed, the id says nothing any more. So each saved
// rule also holds what the indicator was. A chart draws only the indicators it
// has; the scan of intraday bars can go on with the remembered one.

import type {
  ChartIndicator,
  ChartSignalRule,
  IndicatorSource,
  OverlayIndicator,
  SignalIndicatorMemory,
  SignalTarget,
} from '@/engine/types';
import { getIndicatorCatalogItemByKind, getIndicatorDisplayLabel } from '@/indicators/catalog';

export const SIGNAL_SOURCE_NAMES: Readonly<Record<IndicatorSource, string>> = {
  close: 'Close', open: 'Open', high: 'High', low: 'Low', hl2: 'HL2', hlc3: 'HLC3', ohlc4: 'OHLC4',
};

function withSource(name: string, source: IndicatorSource | undefined): string {
  return source && source !== 'close' ? `${name} of ${SIGNAL_SOURCE_NAMES[source]}` : name;
}

/** `EMA 9`, `RSI 14 of High`, `MACD (12, 26, 9)`: what the user knows an indicator by. */
export function signalIndicatorName(indicator: OverlayIndicator): string {
  const name = getIndicatorDisplayLabel(indicator).replace(/ \(([^(),]+)\)$/, ' $1');
  if (indicator.sourceIndicatorId) return `${name} of another indicator`;
  return withSource(name, 'source' in indicator ? indicator.source : undefined);
}

export function rememberedIndicatorName({ kind, period, source }: SignalIndicatorMemory): string {
  const name = getIndicatorCatalogItemByKind(kind as ChartIndicator['kind'])?.shortLabel ?? kind;
  return withSource(period === undefined ? name : `${name} ${period}`, source);
}

/** The names of a chart's indicators, by id. Two that are the same get a number. */
export function signalIndicatorNames(indicators: readonly OverlayIndicator[]): Map<string, string> {
  const seen = new Map<string, number>();
  return new Map(indicators.map((indicator) => {
    const name = signalIndicatorName(indicator);
    const count = (seen.get(name) ?? 0) + 1;
    seen.set(name, count);
    return [indicator.id, count === 1 ? name : `${name} (${count})`];
  }));
}

/** The indicators of every open chart, those of the active one first: a copied chart has the same ids. */
export function openChartIndicators(charts: {
  chartTabs: ReadonlyArray<{ id: string; indicators: OverlayIndicator[] }>;
  activeChartTabId: string;
}): OverlayIndicator[] {
  const isActive = (tab: { id: string }) => tab.id === charts.activeChartTabId;
  return [...charts.chartTabs.filter(isActive), ...charts.chartTabs.filter((tab) => !isActive(tab))]
    .flatMap((tab) => tab.indicators);
}

/** Null when these fields are not all there is to the indicator: it would come back as another one. */
function memoryOf(indicator: OverlayIndicator): SignalIndicatorMemory | null {
  if (indicator.offset || indicator.timeframe || indicator.sourceIndicatorId) return null;
  return {
    kind: indicator.kind,
    ...('period' in indicator && typeof indicator.period === 'number' ? { period: indicator.period } : {}),
    ...('source' in indicator && indicator.source ? { source: indicator.source } : {}),
  };
}

function rememberIn(target: SignalTarget, indicators: readonly OverlayIndicator[]): SignalTarget {
  const current = target.indicatorId ? indicators.find((indicator) => indicator.id === target.indicatorId) : undefined;
  // An indicator that is on no open chart stays remembered as it was.
  if (!current) return target;
  const { indicator: _before, ...rest } = target;
  const memory = memoryOf(current);
  return memory ? { ...rest, indicator: memory } : rest;
}

/** The rules, each with what its indicators are now on the open charts. */
export function rememberSignalIndicators(
  rules: readonly ChartSignalRule[],
  indicators: readonly OverlayIndicator[],
): ChartSignalRule[] {
  return rules.map((rule) => ({
    ...rule,
    seriesA: rememberIn(rule.seriesA, indicators),
    seriesB: rememberIn(rule.seriesB, indicators),
  }));
}

/** What was saved of an indicator, or null when it does not say what the indicator was. */
export function normalizeSignalIndicatorMemory(value: unknown): SignalIndicatorMemory | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const { kind, period, source } = value as Record<string, unknown>;
  if (typeof kind !== 'string' || !kind) return null;
  if (period !== undefined && (typeof period !== 'number' || !Number.isFinite(period))) return null;
  if (source !== undefined && !(typeof source === 'string' && Object.hasOwn(SIGNAL_SOURCE_NAMES, source))) return null;
  return {
    kind,
    ...(period === undefined ? {} : { period }),
    ...(source === undefined ? {} : { source: source as IndicatorSource }),
  };
}
