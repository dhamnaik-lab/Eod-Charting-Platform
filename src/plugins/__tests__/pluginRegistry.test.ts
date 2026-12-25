import { describe, expect, it } from 'vitest';
import { DNN_TREND_PLUGIN_ID } from '@/plugins/forecast/dnnTrend/dnnTrendPlugin';
import { GANN_PRICE_TIME_FEATURE_ID } from '@/plugins/analysis/gannPriceTime/gannPlugin';
import { CORE_EOD_SCANNER_FEATURE_ID } from '@/plugins/scanner/scannerPlugin';
import {
  getBuiltInPlugin,
  isPluginEnabled,
  listBuiltInPlugins,
  RESERVED_INTERNAL_PLUGIN_IDS,
  setPluginEnabled,
} from '@/plugins/registry';

describe('plugin registry', () => {
  it('lists the bundled plugins, without the Scanner and Gann', () => {
    const pluginIds = listBuiltInPlugins().map((plugin) => plugin.manifest.id);
    expect(pluginIds).toEqual([DNN_TREND_PLUGIN_ID, 'india-bhavcopy', 'india-ca']);
  });

  it('keeps the ids of the built-in Scanner and Gann from outside packages', () => {
    for (const id of [CORE_EOD_SCANNER_FEATURE_ID, GANN_PRICE_TIME_FEATURE_ID]) {
      expect(getBuiltInPlugin(id)).toBeNull();
      expect(RESERVED_INTERNAL_PLUGIN_IDS.has(id)).toBe(true);
    }
    // The strings are also written in plugin_data.rs and in saved profiles.
    expect(CORE_EOD_SCANNER_FEATURE_ID).toBe('core-eod-scanner');
    expect(GANN_PRICE_TIME_FEATURE_ID).toBe('gann-price-time');
  });

  it('keeps the DNN trend adapter disabled until explicitly enabled', () => {
    expect(getBuiltInPlugin(DNN_TREND_PLUGIN_ID)?.defaultEnabled).toBe(false);
    expect(getBuiltInPlugin(DNN_TREND_PLUGIN_ID)?.manifest.status).toBe('bundled');
    expect(isPluginEnabled(DNN_TREND_PLUGIN_ID, {})).toBe(false);

    const enabled = setPluginEnabled({}, DNN_TREND_PLUGIN_ID, true);
    expect(isPluginEnabled(DNN_TREND_PLUGIN_ID, enabled)).toBe(true);
  });

  it('retains the historical enabled default for unknown plugin ids', () => {
    expect(isPluginEnabled('unknown-plugin', {})).toBe(true);
  });
});
