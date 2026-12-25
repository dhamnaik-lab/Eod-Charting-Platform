import type { ChartSignalRule, OverlayIndicator, SignalTarget } from '@/engine/types';
import {
  getPluginScopedConfiguration,
  readAppSettings,
  setPluginScopedConfiguration,
  updateAppSettings,
} from '@/features/app/appSettingsService';
import { normalizeSignalIndicatorMemory, rememberSignalIndicators } from '@/features/signals/signalIndicators';
import { useUiStore } from '@/store/uiStore';

/** Where the custom signal rules are kept in the profile (Rust keeps this map as it is). */
export const SIGNAL_RULES_PLUGIN_ID = 'eod.signals';

const CONDITIONS = new Set<unknown>(['crosses_above', 'crosses_below', 'greater_than', 'less_than']);
const SHAPES = new Set<unknown>(['arrow_up', 'arrow_down', 'circle', 'square', 'cross']);
const POSITIONS = new Set<unknown>(['above_bar', 'below_bar', 'on_series']);
const SOURCES = new Set<unknown>(['open', 'high', 'low', 'close', 'hl2', 'hlc3', 'ohlc4']);

let savedOrChanged = false;

/** Puts the saved rules back at startup. Rules saved in this session before the read ends win. */
export async function restoreSignalRules(): Promise<void> {
  const settings = await readAppSettings();
  const bag = getPluginScopedConfiguration(settings.pluginConfigurations, SIGNAL_RULES_PLUGIN_ID);
  const rules = normalizeSignalRules(bag.rules);
  if (!savedOrChanged && rules.length > 0) useUiStore.getState().setSignalRules(rules);
}

/**
 * Uses the rules at once, then saves them. Rejects when they could not be saved.
 * `indicators` are those of the open charts: each rule remembers what its own are.
 */
export async function saveSignalRules(chosen: ChartSignalRule[], indicators: readonly OverlayIndicator[] = []): Promise<void> {
  const rules = rememberSignalIndicators(chosen, indicators);
  savedOrChanged = true;
  useUiStore.getState().setSignalRules(rules);
  await updateAppSettings((latest) => ({
    ...latest,
    pluginConfigurations: setPluginScopedConfiguration(latest.pluginConfigurations, SIGNAL_RULES_PLUGIN_ID, {
      version: 1,
      rules,
    }),
  }));
}

/** Drops anything that is not a complete rule instead of guessing what it meant. */
export function normalizeSignalRules(value: unknown): ChartSignalRule[] {
  if (!Array.isArray(value)) return [];
  const ids = new Set<string>();
  return value.flatMap((item): ChartSignalRule[] => {
    const rule = item as Partial<ChartSignalRule> | null;
    if (!rule || typeof rule !== 'object' || typeof rule.id !== 'string' || !rule.id.trim() || ids.has(rule.id)) return [];
    if (typeof rule.label !== 'string' || !CONDITIONS.has(rule.conditionType)) return [];
    if (!isSignalTarget(rule.seriesA) || !isSignalTarget(rule.seriesB)) return [];
    ids.add(rule.id);
    return [{
      id: rule.id,
      label: rule.label,
      enabled: rule.enabled === true,
      conditionType: rule.conditionType!,
      seriesA: withSafeMemory(rule.seriesA),
      seriesB: withSafeMemory(rule.seriesB),
      ...(SHAPES.has(rule.shape) ? { shape: rule.shape } : {}),
      ...(typeof rule.color === 'string' ? { color: rule.color } : {}),
      ...(POSITIONS.has(rule.position) ? { position: rule.position } : {}),
      ...(typeof rule.text === 'string' ? { text: rule.text } : {}),
    }];
  });
}

function isSignalTarget(value: unknown): value is SignalTarget {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const target = value as SignalTarget;
  return (
    (target.staticValue === undefined || (typeof target.staticValue === 'number' && Number.isFinite(target.staticValue))) &&
    (target.indicatorId === undefined || typeof target.indicatorId === 'string') &&
    (target.plotKey === undefined || typeof target.plotKey === 'string') &&
    (target.source === undefined || SOURCES.has(target.source))
  );
}

/** A rule is not lost over what it remembers of an indicator: only that goes when it is not valid. */
function withSafeMemory({ indicator, ...target }: SignalTarget): SignalTarget {
  const memory = normalizeSignalIndicatorMemory(indicator);
  return memory ? { ...target, indicator: memory } : target;
}

/** Test-only reset of the startup guard. */
export function resetSignalRulesForTests(): void {
  savedOrChanged = false;
}
