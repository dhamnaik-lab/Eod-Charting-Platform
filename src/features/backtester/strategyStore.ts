// Backtester: the saved strategies. They are kept with the app's settings, and Rust keeps that
// map as it is.

import { getPluginScopedConfiguration, readAppSettings, setPluginScopedConfiguration, updateAppSettings } from '@/features/app/appSettingsService';
import { SIGNAL_SOURCE_NAMES } from '@/features/signals/signalIndicators';
import type { BacktestCostModel, BacktestTradeSide, IntradayOwnRule, IntradayOwnRuleSide } from '@/platform';
import type { BacktestCostPreset, BacktestStrategy, StrategySource } from './strategyRequest';

export const BACKTESTER_PLUGIN_ID = 'eod.backtester';
const STRATEGIES_VERSION = 1;

/** The saved strategies, in the order they were first saved. One that cannot be read is left out. */
export async function readStrategies(): Promise<BacktestStrategy[]> {
  const settings = await readAppSettings();
  return normalizeStrategies(savedList(settings.pluginConfigurations));
}

/** Saves a strategy, in the place of the one with its id. Answers with all of them. */
export function saveStrategy(strategy: BacktestStrategy): Promise<BacktestStrategy[]> {
  if (!strategy.name.trim()) return Promise.reject(new Error('Give the strategy a name.'));
  const [saved] = normalizeStrategies([{ ...strategy, name: strategy.name.trim() }]);
  if (!saved) return Promise.reject(new Error('Correct the fields that are not a number first.'));
  return changeList((list) => {
    if (normalizeStrategies(list).some(({ id, name }) => id !== saved.id && name === saved.name)) {
      throw new Error(`There is already a strategy named "${saved.name}".`);
    }
    return list.some((item) => idOf(item) === saved.id)
      ? list.map((item) => (idOf(item) === saved.id ? saved : item))
      : [...list, saved];
  });
}

export function deleteStrategy(id: string): Promise<BacktestStrategy[]> {
  return changeList((list) => list.filter((item) => idOf(item) !== id));
}

/** The list as it is saved, also with strategies that cannot be read, so that saving keeps them. */
function savedList(configurations: Record<string, unknown>): unknown[] {
  const { version, strategies } = getPluginScopedConfiguration(configurations, BACKTESTER_PLUGIN_ID);
  if (typeof version === 'number' && version > STRATEGIES_VERSION) {
    throw new Error('The strategies were saved by a newer version of the app. Nothing is changed.');
  }
  return Array.isArray(strategies) ? strategies : [];
}

async function changeList(change: (list: unknown[]) => unknown[]): Promise<BacktestStrategy[]> {
  const settings = await updateAppSettings((latest) => ({
    ...latest,
    pluginConfigurations: setPluginScopedConfiguration(latest.pluginConfigurations, BACKTESTER_PLUGIN_ID, {
      version: STRATEGIES_VERSION,
      strategies: change(savedList(latest.pluginConfigurations)),
    }),
  }));
  return normalizeStrategies(savedList(settings.pluginConfigurations));
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const isCostPreset = (value: unknown): value is BacktestCostPreset =>
  value === 'flat' || value === 'nseDelivery' || value === 'nseIntraday' || value === 'custom';
const isTradeSide = (value: unknown): value is BacktestTradeSide =>
  value === 'long' || value === 'short' || value === 'both';
function isCostModel(value: unknown): value is BacktestCostModel {
  if (!isRecord(value)) return false;
  if (value.kind === 'flat') return typeof value.costPctPerSide === 'number' && Number.isFinite(value.costPctPerSide);
  if (value.kind !== 'itemized') return false;
  const nums = [
    value.brokeragePct, value.brokerageFlatPerOrder, value.sttBuyPct, value.sttSellPct,
    value.exchangeTxnPct, value.sebiPct, value.stampBuyPct, value.gstPct,
    value.dpChargePerSell, value.slippagePctPerSide,
  ];
  const capOk = value.brokerageCapPerOrder === undefined
    || (typeof value.brokerageCapPerOrder === 'number' && Number.isFinite(value.brokerageCapPerOrder));
  return capOk && nums.every((n) => typeof n === 'number' && Number.isFinite(n));
}
const idOf = (item: unknown): unknown => (isRecord(item) ? item.id : undefined);

/** Drops what is not a complete strategy instead of guessing what it meant. */
export function normalizeStrategies(value: unknown): BacktestStrategy[] {
  if (!Array.isArray(value)) return [];
  const ids = new Set<string>();
  return value.flatMap((item): BacktestStrategy[] => {
    if (!isRecord(item)) return [];
    const { id, name } = item;
    if (typeof id !== 'string' || !id || ids.has(id) || typeof name !== 'string' || !name.trim()) return [];
    const entry = sourceOf(item.entry, false);
    const exit = item.exit === null ? null : sourceOf(item.exit, true);
    if (!entry || exit === undefined) return [];
    const shortEntry = item.shortEntry === undefined || item.shortEntry === null
      ? null
      : sourceOf(item.shortEntry, false);
    const shortExit = item.shortExit === undefined || item.shortExit === null
      ? null
      : sourceOf(item.shortExit, true);
    if (shortEntry === undefined || shortExit === undefined) return [];
    if (item.side !== undefined && !isTradeSide(item.side)) return [];
    if (item.allowDailyCashShort !== undefined && typeof item.allowDailyCashShort !== 'boolean') return [];
    const numbers = [item.stopLossPct, item.targetPct, item.maxHoldingBars, item.costPctPerSide, item.tradeAmount];
    if (!numbers.every((number) => number === null || (typeof number === 'number' && Number.isFinite(number)))) return [];
    if (item.includeDividends !== undefined && typeof item.includeDividends !== 'boolean') return [];
    const [stopLossPct, targetPct, maxHoldingBars, costPctPerSide, tradeAmount] = numbers as Array<number | null>;
    const optionalNumbers = [
      item.trailingStopPct,
      item.atrPeriod,
      item.atrStopMult,
      item.atrTargetMult,
      item.atrTrailingMult,
      item.breakevenTriggerPct,
      item.breakevenOffsetPct,
    ];
    if (!optionalNumbers.every((value) => value === undefined || value === null || (typeof value === 'number' && Number.isFinite(value)))) return [];
    const [
      trailingStopPct,
      atrPeriod,
      atrStopMult,
      atrTargetMult,
      atrTrailingMult,
      breakevenTriggerPct,
      breakevenOffsetPct,
    ] = optionalNumbers as Array<number | null | undefined>;
    ids.add(id);
    return [{
      id, name, entry, exit,
      stopLossPct: stopLossPct!, targetPct: targetPct!, maxHoldingBars: maxHoldingBars!, costPctPerSide: costPctPerSide!, tradeAmount: tradeAmount!,
      includeDividends: item.includeDividends === true,
      trailingStopPct: trailingStopPct ?? null,
      atrPeriod: atrPeriod ?? null,
      atrStopMult: atrStopMult ?? null,
      atrTargetMult: atrTargetMult ?? null,
      atrTrailingMult: atrTrailingMult ?? null,
      breakevenTriggerPct: breakevenTriggerPct ?? null,
      breakevenOffsetPct: breakevenOffsetPct ?? null,
      costPreset: isCostPreset(item.costPreset) ? item.costPreset : 'flat',
      costModel: isCostModel(item.costModel) ? item.costModel : null,
      slippagePctPerSide: item.slippagePctPerSide === undefined || item.slippagePctPerSide === null
        ? null
        : (typeof item.slippagePctPerSide === 'number' && Number.isFinite(item.slippagePctPerSide) ? item.slippagePctPerSide : null),
      side: isTradeSide(item.side) ? item.side : 'long',
      shortEntry,
      shortExit,
      allowDailyCashShort: item.allowDailyCashShort === true,
    }];
  });
}

function sourceOf(value: unknown, isExit: boolean): StrategySource | undefined {
  if (!isRecord(value)) return undefined;
  if (value.kind === 'pattern') {
    return !isExit && typeof value.id === 'string' ? { kind: 'pattern', id: value.id } : undefined;
  }
  if (value.kind === 'formula') {
    const { formula, condition } = value;
    return typeof formula === 'string' && typeof condition === 'string' ? { kind: 'formula', formula, condition } : undefined;
  }
  if (value.kind !== 'signalRule' || typeof value.ruleId !== 'string') return undefined;
  if (value.rule === null) return { kind: 'signalRule', ruleId: value.ruleId, rule: null };
  const rule = ruleOf(value.rule);
  return rule ? { kind: 'signalRule', ruleId: value.ruleId, rule } : undefined;
}

const CONDITIONS = new Set<unknown>(['crosses_above', 'crosses_below', 'greater_than', 'less_than']);

function ruleOf(value: unknown): IntradayOwnRule | undefined {
  if (!isRecord(value)) return undefined;
  const { id, label, conditionType } = value;
  const [seriesA, seriesB] = [sideOf(value.seriesA), sideOf(value.seriesB)];
  if (typeof id !== 'string' || typeof label !== 'string' || !CONDITIONS.has(conditionType) || !seriesA || !seriesB) return undefined;
  return { id, label, conditionType: conditionType as IntradayOwnRule['conditionType'], seriesA, seriesB };
}

function sideOf(value: unknown): IntradayOwnRuleSide | undefined {
  if (!isRecord(value)) return undefined;
  const { kind, source, period } = value;
  if (kind === 'constant') return typeof value.value === 'number' && Number.isFinite(value.value) ? { kind, value: value.value } : undefined;
  if (typeof source !== 'string' || !Object.hasOwn(SIGNAL_SOURCE_NAMES, source)) return undefined;
  const price = source as keyof typeof SIGNAL_SOURCE_NAMES;
  if (kind === 'ohlc') return { kind, source: price };
  if (kind !== 'ema' && kind !== 'sma' && kind !== 'rsi') return undefined;
  return typeof period === 'number' && Number.isInteger(period) ? { kind, period, source: price } : undefined;
}
