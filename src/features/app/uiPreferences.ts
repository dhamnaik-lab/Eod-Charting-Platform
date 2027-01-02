/**
 * Smooth UI Phase 2 C1/C2: small renderer UI preferences persisted as a merged app setting in
 * `pluginConfigurations['eod.ui']` (the Rust settings model keeps unknown plugin bags but drops
 * unknown top-level fields). Writes re-read the latest settings and merge only these keys, the
 * same pattern as `applyAndPersistThemeSelection`.
 */
import { useSyncExternalStore } from 'react';
import {
  getPluginScopedConfiguration,
  readAppSettings,
  setPluginScopedConfiguration,
  subscribeAppSettingsChanges,
  writeAppSettings,
} from '@/features/app/appSettingsService';
import {
  DEFAULT_WATCHLIST_DENSITY,
  normalizeWatchlistDensity,
  type WatchlistDensity,
} from '@/features/watchlists/watchlistRowVisuals';
import {
  DEFAULT_TILE_PRESET,
  normalizeTilePresetBeforeTabs,
  type ChartTilePreset,
} from '@/features/charts/chartLayoutPresets';
import { DEFAULT_UI_DENSITY, normalizeUiDensity, type UiDensity } from '@/features/app/uiDensity';
import {
  normalizeOnboardingCompletedSteps,
  sameOnboardingSteps,
  type OnboardingStepId,
} from '@/features/app/whatsNew';

export const UI_PREFERENCES_PLUGIN_ID = 'eod.ui';

export interface UiPreferences {
  watchlistDensity: WatchlistDensity;
  /** C2: floating crosshair data panel. Off by default; the legend stays the default readout. */
  crosshairDataPanel: boolean;
  /** D1: fixed tile arrangement layered over Auto-Tile; `auto` keeps the automatic grid. */
  tilePreset: ChartTilePreset;
  /** D2: app-wide density (font size, control and row heights); the watchlist density stays relative to it. */
  uiDensity: UiDensity;
  /** D3: first-run checklist hidden by the user. */
  onboardingDismissed: boolean;
  /** D3: checklist steps already completed (known ids only). */
  onboardingCompletedSteps: OnboardingStepId[];
  /** D3: What's new release id the user last closed; empty means never seen. */
  whatsNewLastSeenVersion: string;
  /**
   * The app-wide "Sync crosshairs across charts" of before UX-27. Each tab has its own crosshair
   * link now; this is read only for a tab saved without links, which takes it once.
   */
  crosshairSync: boolean;
  /** The app-wide "Link symbol across grid" of before UX-27. Read as `crosshairSync` is. */
  symbolLink: boolean;
  /** Charts draw bars narrower than one pixel merged. Off by default: charts draw every bar. */
  barCompression: boolean;
  /** Intraday charts of an index show the volume of its nearest future. On by default: an index has none of its own. */
  indexFuturesVolume: boolean;
  /** Trial: six indicator formulas run in Rust. Off by default; the switch is in the Command Palette only. */
  rustIndicators: boolean;
}

export const DEFAULT_UI_PREFERENCES: Readonly<UiPreferences> = {
  watchlistDensity: DEFAULT_WATCHLIST_DENSITY,
  crosshairDataPanel: false,
  tilePreset: DEFAULT_TILE_PRESET,
  uiDensity: DEFAULT_UI_DENSITY,
  onboardingDismissed: false,
  onboardingCompletedSteps: [],
  whatsNewLastSeenVersion: '',
  crosshairSync: false,
  symbolLink: false,
  barCompression: false,
  indexFuturesVolume: true,
  rustIndicators: false,
};

/** Reads the UI preferences from a plugin-configurations map, falling back per field. */
export function readUiPreferencesFromConfigurations(
  pluginConfigurations: Record<string, unknown> | null | undefined,
): UiPreferences {
  const bag = getPluginScopedConfiguration(pluginConfigurations, UI_PREFERENCES_PLUGIN_ID);
  return {
    watchlistDensity: normalizeWatchlistDensity(bag.watchlistDensity),
    crosshairDataPanel: bag.crosshairDataPanel === true,
    // The grid chosen before the tabs: one of the five grids of that time.
    tilePreset: normalizeTilePresetBeforeTabs(bag.tilePreset),
    uiDensity: normalizeUiDensity(bag.uiDensity),
    onboardingDismissed: bag.onboardingDismissed === true,
    onboardingCompletedSteps: normalizeOnboardingCompletedSteps(bag.onboardingCompletedSteps),
    whatsNewLastSeenVersion: typeof bag.whatsNewLastSeenVersion === 'string' ? bag.whatsNewLastSeenVersion : '',
    crosshairSync: bag.crosshairSync === true,
    symbolLink: bag.symbolLink === true,
    barCompression: bag.barCompression === true,
    indexFuturesVolume: bag.indexFuturesVolume !== false,
    rustIndicators: bag.rustIndicators === true,
  };
}

/** Returns new plugin configurations with only the given UI preference fields merged in. */
export function mergeUiPreferences(
  pluginConfigurations: Record<string, unknown> | null | undefined,
  patch: Partial<UiPreferences>,
): Record<string, unknown> {
  return setPluginScopedConfiguration(pluginConfigurations, UI_PREFERENCES_PLUGIN_ID, { ...patch });
}

let snapshot: UiPreferences = { ...DEFAULT_UI_PREFERENCES };
const listeners = new Set<() => void>();
let hydration: Promise<void> | null = null;
let unsubscribeSettings: (() => void) | null = null;

function publish(next: UiPreferences): void {
  if (
    next.watchlistDensity === snapshot.watchlistDensity &&
    next.crosshairDataPanel === snapshot.crosshairDataPanel &&
    next.tilePreset === snapshot.tilePreset &&
    next.uiDensity === snapshot.uiDensity &&
    next.onboardingDismissed === snapshot.onboardingDismissed &&
    sameOnboardingSteps(next.onboardingCompletedSteps, snapshot.onboardingCompletedSteps) &&
    next.whatsNewLastSeenVersion === snapshot.whatsNewLastSeenVersion &&
    next.crosshairSync === snapshot.crosshairSync &&
    next.symbolLink === snapshot.symbolLink &&
    next.barCompression === snapshot.barCompression &&
    next.indexFuturesVolume === snapshot.indexFuturesVolume &&
    next.rustIndicators === snapshot.rustIndicators
  ) {
    return;
  }
  snapshot = next;
  listeners.forEach((listener) => listener());
}

function ensureHydrated(): void {
  if (!unsubscribeSettings) {
    unsubscribeSettings = subscribeAppSettingsChanges((settings) => {
      publish(readUiPreferencesFromConfigurations(settings.pluginConfigurations));
    });
  }
  if (!hydration) {
    hydration = readAppSettings()
      .then((settings) => publish(readUiPreferencesFromConfigurations(settings.pluginConfigurations)))
      .catch(() => undefined);
  }
}

/** D3: resolves once the persisted preferences were read (or the read failed), so startup gates never act on defaults. */
export function whenUiPreferencesHydrated(): Promise<void> {
  ensureHydrated();
  return hydration ?? Promise.resolve();
}

export function getUiPreferences(): UiPreferences {
  return snapshot;
}

export function subscribeUiPreferences(listener: () => void): () => void {
  ensureHydrated();
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Applies the patch immediately, then persists only those fields onto the latest settings. */
export async function setUiPreferences(patch: Partial<UiPreferences>): Promise<void> {
  publish({ ...snapshot, ...patch });
  try {
    const latest = await readAppSettings();
    await writeAppSettings({
      ...latest,
      pluginConfigurations: mergeUiPreferences(latest.pluginConfigurations, patch),
    });
  } catch {
    // Outside the desktop shell the change stays session-only.
  }
}

export function useUiPreference<K extends keyof UiPreferences>(key: K): UiPreferences[K] {
  return useSyncExternalStore(
    subscribeUiPreferences,
    () => snapshot[key],
    () => DEFAULT_UI_PREFERENCES[key],
  );
}

/** Test-only reset of the module snapshot. */
export function resetUiPreferencesForTests(): void {
  snapshot = { ...DEFAULT_UI_PREFERENCES };
  listeners.clear();
  hydration = null;
  unsubscribeSettings?.();
  unsubscribeSettings = null;
}
