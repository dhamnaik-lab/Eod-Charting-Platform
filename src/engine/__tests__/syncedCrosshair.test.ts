import { afterEach, describe, expect, it } from 'vitest';
import {
  getUiPreferences,
  readUiPreferencesFromConfigurations,
  resetUiPreferencesForTests,
  setUiPreferences,
  UI_PREFERENCES_PLUGIN_ID,
} from '@/features/app/uiPreferences';
import { useUiStore } from '@/store/uiStore';

describe('Synced Crosshair & Symbol Linking', () => {
  afterEach(() => {
    resetUiPreferencesForTests();
    useUiStore.setState({ syncedCrosshair: null });
  });

  it('holds where the crosshair stands and on which chart', () => {
    const crosshair = { tabId: 'five-minutes', dayNumber: 20_731, momentMs: 1_791_179_100_000 };
    useUiStore.getState().setSyncedCrosshair(crosshair);
    expect(useUiStore.getState().syncedCrosshair).toEqual(crosshair);
  });

  it('switches crosshair sync and symbol link apart from each other', async () => {
    expect(getUiPreferences()).toMatchObject({ crosshairSync: false, symbolLink: false });
    await setUiPreferences({ crosshairSync: true });
    expect(getUiPreferences()).toMatchObject({ crosshairSync: true, symbolLink: false });
    await setUiPreferences({ symbolLink: true });
    await setUiPreferences({ crosshairSync: false });
    expect(getUiPreferences()).toMatchObject({ crosshairSync: false, symbolLink: true });
  });

  it('reads both switches from the saved settings, and takes anything but true as off', () => {
    const read = (bag: object) => readUiPreferencesFromConfigurations({ [UI_PREFERENCES_PLUGIN_ID]: bag });
    expect(read({ crosshairSync: true, symbolLink: true })).toMatchObject({ crosshairSync: true, symbolLink: true });
    expect(read({ crosshairSync: 'yes', symbolLink: 1 })).toMatchObject({ crosshairSync: false, symbolLink: false });
    expect(read({})).toMatchObject({ crosshairSync: false, symbolLink: false });
  });
});
