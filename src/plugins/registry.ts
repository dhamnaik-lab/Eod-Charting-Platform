import type { PluginEnabledMap, RegisteredPlugin } from '@/plugins/types';
import { chartPatternScannerDefinitions } from '@/features/chartPatterns/definitions';
import { candlestickScannerDefinitions } from '@/plugins/scanner/candlestickScanners';
import { coreOhlcvScannerDefinitions } from '@/plugins/scanner/coreOhlcvScanners';
import { dailyMarketScannerDefinitions } from '@/plugins/scanner/dailyMarketScanners';
import { signalScannerDefinitions } from '@/plugins/scanner/signalScanners';
import { CORE_EOD_SCANNER_FEATURE_ID } from '@/plugins/scanner/scannerPlugin';
import { dnnTrendPlugin } from '@/plugins/forecast/dnnTrend/dnnTrendPlugin';
import { GANN_PRICE_TIME_FEATURE_ID } from '@/plugins/analysis/gannPriceTime/gannPlugin';
import { indiaCaPlugin } from '@/plugins/india-ca/plugin';
import { indiaBhavcopyPlugin } from '@/plugins/india-bhavcopy/plugin';
import { pluginHost } from '@/plugins/hostRuntime';

export {
  BUILT_IN_INDIA_EXCHANGE_PROFILES,
  DEFAULT_GENERIC_EXCHANGE_PROFILE,
  formatNumberForExchange,
  formatTimeForExchange,
  formatVolumeWithScheme,
  normalizeExchangeCode,
  resolveExchangeProfile,
} from '@/plugins/exchangeProfiles';

export const PLUGIN_HOST_VERSION = '0.1.0';
export const EXTERNAL_PLUGIN_EXECUTION_OWNER = 'typescript-metadata-only' as const;
export const EXTERNAL_PLUGIN_SUPPORT_LABEL = 'External packages: metadata-only import/reload. Execution disabled pending isolation.';

export const BUILT_IN_PLUGINS: RegisteredPlugin[] = [
  dnnTrendPlugin,
  indiaBhavcopyPlugin,
  indiaCaPlugin,
];

/** The Scanner and Gann are built into the app, not plugins. No outside package may take their ids. */
export const RESERVED_INTERNAL_PLUGIN_IDS: ReadonlySet<string> = new Set([
  ...BUILT_IN_PLUGINS.map((plugin) => plugin.manifest.id),
  CORE_EOD_SCANNER_FEATURE_ID,
  GANN_PRICE_TIME_FEATURE_ID,
]);

pluginHost.addReservedScannerIds([
  ...dailyMarketScannerDefinitions.map((definition) => definition.id),
  ...coreOhlcvScannerDefinitions.map((definition) => definition.id),
  ...chartPatternScannerDefinitions.map((definition) => definition.id),
  ...candlestickScannerDefinitions.map((definition) => definition.id),
  ...signalScannerDefinitions.map((definition) => definition.id),
]);

for (const plugin of BUILT_IN_PLUGINS) {
  pluginHost.register(plugin);
}

export { pluginHost };

export function listBuiltInPlugins(): RegisteredPlugin[] {
  return pluginHost.listPlugins();
}

export function getBuiltInPlugin(pluginId: string): RegisteredPlugin | null {
  return pluginHost.getPlugin(pluginId);
}

export function isPluginEnabled(pluginId: string, enabledMap: PluginEnabledMap | null | undefined): boolean {
  const override = enabledMap?.[pluginId];
  if (typeof override === 'boolean') return override;
  return getBuiltInPlugin(pluginId)?.defaultEnabled ?? true;
}

export function setPluginEnabled(
  enabledMap: PluginEnabledMap,
  pluginId: string,
  enabled: boolean,
): PluginEnabledMap {
  return {
    ...enabledMap,
    [pluginId]: enabled,
  };
}
