import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_UI_PREFERENCES,
  UI_PREFERENCES_PLUGIN_ID,
  getUiPreferences,
  mergeUiPreferences,
  readUiPreferencesFromConfigurations,
  resetUiPreferencesForTests,
  setUiPreferences,
  whenUiPreferencesHydrated,
} from '../uiPreferences';

describe('Smooth UI C1/C2 UI preferences', () => {
  afterEach(() => resetUiPreferencesForTests());

  it('defaults to comfortable density with the crosshair data panel off', () => {
    expect(DEFAULT_UI_PREFERENCES).toEqual({ watchlistDensity: 'comfortable', crosshairDataPanel: false, tilePreset: 'auto', uiDensity: 'normal', onboardingDismissed: false, onboardingCompletedSteps: [], whatsNewLastSeenVersion: '', crosshairSync: false, symbolLink: false, barCompression: false, indexFuturesVolume: true, rustIndicators: false });
    expect(readUiPreferencesFromConfigurations(undefined)).toEqual(DEFAULT_UI_PREFERENCES);
    expect(readUiPreferencesFromConfigurations({ [UI_PREFERENCES_PLUGIN_ID]: { crosshairDataPanel: 'yes' } }))
      .toEqual(DEFAULT_UI_PREFERENCES);
  });

  it('reads stored values from the eod.ui plugin bag', () => {
    expect(
      readUiPreferencesFromConfigurations({
        [UI_PREFERENCES_PLUGIN_ID]: { watchlistDensity: 'compact', crosshairDataPanel: true },
      }),
    ).toEqual({ watchlistDensity: 'compact', crosshairDataPanel: true, tilePreset: 'auto', uiDensity: 'normal', onboardingDismissed: false, onboardingCompletedSteps: [], whatsNewLastSeenVersion: '', crosshairSync: false, symbolLink: false, barCompression: false, indexFuturesVolume: true, rustIndicators: false });
  });

  it('merges only the patched fields and preserves other plugin configurations', () => {
    const merged = mergeUiPreferences(
      { 'other.plugin': { keep: 1 }, [UI_PREFERENCES_PLUGIN_ID]: { crosshairDataPanel: true, extra: 'x' } },
      { watchlistDensity: 'compact' },
    );
    expect(merged['other.plugin']).toEqual({ keep: 1 });
    expect(merged[UI_PREFERENCES_PLUGIN_ID]).toEqual({
      crosshairDataPanel: true,
      extra: 'x',
      watchlistDensity: 'compact',
    });
  });

  it('applies a change immediately even when persistence is unavailable (node env)', async () => {
    await setUiPreferences({ crosshairDataPanel: true });
    expect(getUiPreferences().crosshairDataPanel).toBe(true);
    expect(getUiPreferences().watchlistDensity).toBe('comfortable');
  });

  it('persists by re-reading app settings and merging (applyAndPersistThemeSelection pattern)', () => {
    const source = readFileSync(resolve(__dirname, '../uiPreferences.ts'), 'utf8');
    const setter = source.slice(source.indexOf('export async function setUiPreferences'));
    expect(setter).toContain('await readAppSettings()');
    expect(setter).toContain('...latest');
    expect(setter).toContain('mergeUiPreferences(latest.pluginConfigurations, patch)');
  });

  it('D1: normalizes the tile preset and ignores unknown values', () => {
    expect(readUiPreferencesFromConfigurations({ [UI_PREFERENCES_PLUGIN_ID]: { tilePreset: '2x2' } }).tilePreset).toBe('2x2');
    expect(readUiPreferencesFromConfigurations({ [UI_PREFERENCES_PLUGIN_ID]: { tilePreset: '3x3' } }).tilePreset).toBe('auto');
    // D2: app-wide density, normalised per field.
    expect(readUiPreferencesFromConfigurations({ [UI_PREFERENCES_PLUGIN_ID]: { uiDensity: 'large' } }).uiDensity).toBe('large');
    expect(readUiPreferencesFromConfigurations({ [UI_PREFERENCES_PLUGIN_ID]: { uiDensity: 'huge' } }).uiDensity).toBe('normal');
  });

  it('D3: normalizes onboarding and What\'s new fields', () => {
    const prefs = readUiPreferencesFromConfigurations({
      [UI_PREFERENCES_PLUGIN_ID]: {
        onboardingDismissed: true,
        onboardingCompletedSteps: ['open-symbol', 'bogus', 'choose-database', 'open-symbol'],
        whatsNewLastSeenVersion: 'release-x',
      },
    });
    expect(prefs.onboardingDismissed).toBe(true);
    expect(prefs.onboardingCompletedSteps).toEqual(['choose-database', 'open-symbol']);
    expect(prefs.whatsNewLastSeenVersion).toBe('release-x');
    const invalid = readUiPreferencesFromConfigurations({
      [UI_PREFERENCES_PLUGIN_ID]: { onboardingDismissed: 'yes', onboardingCompletedSteps: 'choose-database', whatsNewLastSeenVersion: 7 },
    });
    expect(invalid.onboardingDismissed).toBe(false);
    expect(invalid.onboardingCompletedSteps).toEqual([]);
    expect(invalid.whatsNewLastSeenVersion).toBe('');
  });

  it('D3: exposes a hydration promise that resolves even outside the desktop shell', async () => {
    await expect(whenUiPreferencesHydrated()).resolves.toBeUndefined();
  });
});
