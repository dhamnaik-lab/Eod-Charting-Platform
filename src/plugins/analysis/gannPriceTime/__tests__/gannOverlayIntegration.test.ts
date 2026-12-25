import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { GANN_PRICE_TIME_FEATURE_ID, isGannPriceTimeEnabled } from '@/plugins/analysis/gannPriceTime/gannPlugin';
import { setPluginEnabled } from '@/plugins/registry';

const source = (relativePath: string): string =>
  readFileSync(resolve(process.cwd(), relativePath), 'utf8');

describe('Gann overlay lifecycle integration', () => {
  it('keeps the automatic Gann analysis overlay disabled until explicitly enabled', () => {
    expect(isGannPriceTimeEnabled(null)).toBe(false);
    expect(isGannPriceTimeEnabled(undefined)).toBe(false);
    expect(isGannPriceTimeEnabled({})).toBe(false);
    expect(isGannPriceTimeEnabled({ 'dnn-trend-prediction': true })).toBe(false);
  });

  it('keeps the choice that a profile saved while Gann was still a plugin', () => {
    expect(isGannPriceTimeEnabled({ 'gann-price-time': true })).toBe(true);
    expect(isGannPriceTimeEnabled({ 'gann-price-time': false })).toBe(false);

    const enabled = setPluginEnabled({}, GANN_PRICE_TIME_FEATURE_ID, true);
    expect(isGannPriceTimeEnabled(enabled)).toBe(true);
    expect(isGannPriceTimeEnabled(setPluginEnabled(enabled, GANN_PRICE_TIME_FEATURE_ID, false))).toBe(false);
  });

  it('binds ChartCanvas to the saved setting and to the switch that is off by default', () => {
    const chartCanvas = source('src/components/ChartCanvas.tsx');

    expect(chartCanvas).toContain('subscribeAppSettingsChanges');
    expect(chartCanvas).toContain('isGannPriceTimeEnabled(settings.pluginEnabled)');
    expect(chartCanvas).toContain('gannPluginEnabled');
    expect(chartCanvas).toContain('}, [bars, gannPluginEnabled]);');
    // For an id that is no plugin, isPluginEnabled answers "on".
    expect(chartCanvas).not.toContain('isPluginEnabled(');
  });

  it('publishes successful application-setting saves to live consumers', () => {
    const settingsService = source('src/features/app/appSettingsService.ts');

    expect(settingsService).toContain('export function subscribeAppSettingsChanges');
    expect(settingsService).toContain('notifyAppSettingsChanges(settings);');
  });

  it('invalidates and clips the engine-owned Gann overlay to the price plot', () => {
    const chartEngine = source('src/engine/ChartEngine.ts');
    const setterStart = chartEngine.indexOf('setGannOverlayCallback(');
    const setterEnd = chartEngine.indexOf('setSyncedCrosshairBarIndex', setterStart);
    const setterBlock = chartEngine.slice(setterStart, setterEnd);
    expect(setterBlock).toContain('this.markDirty();');

    const renderStart = chartEngine.indexOf('if (this.gannOverlayCallback) {');
    const renderEnd = chartEngine.indexOf('this.overlayCtx.restore();', renderStart);
    const renderBlock = chartEngine.slice(renderStart, renderEnd);
    expect(renderBlock).toContain('this.overlayCtx.clip();');
    expect(renderBlock).toContain('layout.chartWidth');
    expect(renderBlock).toContain('renderState.pricePane.plotHeight');
    expect(renderBlock).not.toContain('rect.width');
    expect(renderBlock).not.toContain('rect.height');
  });
});
