import { getDesktopApi, requireDesktopApi } from '@/platform';
import {
  DEFAULT_APP_THEME_ID,
  normalizeAppThemeSelection,
  type AppThemeSelectionId,
} from '@/features/app/themeService';
import {
  normalizeEodAlertHistoryEvents,
  normalizeEodAlertRules,
  type EodAlertHistoryEvent,
  type EodAlertRule,
} from '@/features/alerts/eodAlerts';
import type { PluginEnabledMap } from '@/plugins/types';
import {
  createScannerWorkspaceProfile,
  normalizeScannerWorkspaceProfile,
  type ScannerWorkspaceProfile,
} from '@/features/scanner/scannerWorkspace';

import { DEFAULT_LOOKBACK_BARS, DEFAULT_MAX_SYMBOLS } from '@/features/scanner/scannerRunConfig';

export interface AppSettings {
  theme: AppThemeSelectionId;
  defaultExchange: string;
  candleUpColor: string;
  candleDownColor: string;
  gridColor: string;
  crosshairColor: string;
  /**
   * `null` means the profile predates the flag, so legacy default values must be
   * detected heuristically. `false` means the stored colours are untouched theme
   * defaults. `true` means the user explicitly picked chart colours.
   */
  chartColorsCustomized: boolean | null;
  pluginEnabled: PluginEnabledMap;
  pluginConfigurations: Record<string, unknown>;
  eodAlertRules: EodAlertRule[];
  eodAlertHistory: EodAlertHistoryEvent[];
  scannerWorkspace: ScannerWorkspaceProfile;
  profileDirectory: string;
  defaultProfileDirectory: string;
}

type AppSettingsChangeListener = (settings: AppSettings) => void;

const appSettingsChangeListeners = new Set<AppSettingsChangeListener>();

export function subscribeAppSettingsChanges(listener: AppSettingsChangeListener): () => void {
  appSettingsChangeListeners.add(listener);
  return () => {
    appSettingsChangeListeners.delete(listener);
  };
}

function notifyAppSettingsChanges(settings: AppSettings): void {
  appSettingsChangeListeners.forEach((listener) => {
    listener(settings);
  });
}

const DEFAULT_SETTINGS: AppSettings = {
  theme: DEFAULT_APP_THEME_ID,
  defaultExchange: '',
  candleUpColor: '#26a69a',
  candleDownColor: '#ef5350',
  gridColor: '#1e2a3a',
  crosshairColor: '#5588aa',
  chartColorsCustomized: null,
  pluginEnabled: {},
  pluginConfigurations: {},
  eodAlertRules: [],
  eodAlertHistory: [],
  scannerWorkspace: createScannerWorkspaceProfile({
    exchange: '',
    universeSource: 'active-chart',
    selectedWatchlistIds: [],
    selectedScannerIds: [],
    lookbackBars: DEFAULT_LOOKBACK_BARS,
    searchMode: 'latest',
    maxSymbols: DEFAULT_MAX_SYMBOLS,
    executionMode: 'responsive',
    familyFilter: 'all',
    directionFilter: 'all',
    minScore: 0,
    recentOnly: true,
    // DS-1: a new profile opens on the one-button Daily Scan.
    activeSection: 'daily',
    resultView: 'values',
    priorityFilter: 'all',
    prioritySort: 'category',
  }),
  profileDirectory: '',
  defaultProfileDirectory: '',
};

function normalizePluginConfigurations(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return {};
  }

  return { ...(value as Record<string, unknown>) };
}

export function getPluginScopedConfiguration(
  pluginConfigurations: Record<string, unknown> | null | undefined,
  pluginId: string,
): Record<string, unknown> {
  const normalizedId = pluginId.trim();
  if (!normalizedId || !pluginConfigurations) {
    return {};
  }
  const bag = pluginConfigurations[normalizedId];
  if (!bag || typeof bag !== 'object' || Array.isArray(bag)) {
    return {};
  }
  return { ...(bag as Record<string, unknown>) };
}

export function setPluginScopedConfiguration(
  pluginConfigurations: Record<string, unknown> | null | undefined,
  pluginId: string,
  patch: Record<string, unknown>,
): Record<string, unknown> {
  const normalizedId = pluginId.trim();
  if (!normalizedId) {
    return normalizePluginConfigurations(pluginConfigurations);
  }
  const base = normalizePluginConfigurations(pluginConfigurations);
  const currentBag = getPluginScopedConfiguration(base, normalizedId);
  return {
    ...base,
    [normalizedId]: {
      ...currentBag,
      ...patch,
    },
  };
}

export async function readPluginAppConfig<T>(
  pluginId: string,
  key: string,
  fallback: T,
): Promise<T> {
  const settings = await readAppSettings();
  const bag = getPluginScopedConfiguration(settings.pluginConfigurations, pluginId);
  const normalizedKey = key.trim();
  if (!normalizedKey || !(normalizedKey in bag)) {
    return fallback;
  }
  return bag[normalizedKey] as T;
}

export async function writePluginAppConfig<T>(
  pluginId: string,
  key: string,
  value: T,
): Promise<void> {
  const normalizedKey = key.trim();
  if (!normalizedKey) {
    throw new Error('Plugin configuration key cannot be empty.');
  }
  const settings = await readAppSettings();
  await writeAppSettings({
    ...settings,
    pluginConfigurations: setPluginScopedConfiguration(
      settings.pluginConfigurations,
      pluginId,
      { [normalizedKey]: value },
    ),
  });
}

/**
 * The exchanges of the open database, and the one that a window starts with: the default exchange
 * of the settings, or else the first one that a plugin offers and this database has. A database
 * without prices gets those that the plugins offer.
 */
export async function readExchangeChoices() {
  const api = getDesktopApi();
  const [venues, capabilities, profile] = await Promise.all([
    api?.listExchanges?.().catch(() => []) ?? [],
    api?.getRuntimeCapabilities?.().catch(() => null),
    api?.getAppProfileSettings?.().catch(() => null),
  ]);
  const normalized = (name: string) => name.trim().toUpperCase().replace(/-/g, '_');
  const held = Array.from(new Set(venues.map(normalized).filter(Boolean)));
  const offered = capabilities?.offeredExchanges ?? [];
  const exchanges = held.length ? held : offered;
  return {
    exchanges,
    defaultExchange: normalized(profile?.defaultExchange ?? '')
      || offered.find((name) => exchanges.includes(name))
      || '',
  };
}

export function scannerExchange(workspace: string, preference: string, fallback: string): string {
  return workspace.trim() || preference.trim() || fallback;
}

export async function readAppSettings(): Promise<AppSettings> {
  const api = getDesktopApi();
  if (!api) {
    return DEFAULT_SETTINGS;
  }

  const payload = await api.getAppProfileSettings();

  return {
    theme: normalizeAppThemeSelection(payload.theme),
    defaultExchange: payload.defaultExchange ?? DEFAULT_SETTINGS.defaultExchange,
    candleUpColor: payload.candleUpColor ?? DEFAULT_SETTINGS.candleUpColor,
    candleDownColor: payload.candleDownColor ?? DEFAULT_SETTINGS.candleDownColor,
    gridColor: payload.gridColor ?? DEFAULT_SETTINGS.gridColor,
    crosshairColor: payload.crosshairColor ?? DEFAULT_SETTINGS.crosshairColor,
    chartColorsCustomized:
      typeof payload.chartColorsCustomized === 'boolean'
        ? payload.chartColorsCustomized
        : DEFAULT_SETTINGS.chartColorsCustomized,
    pluginEnabled: payload.pluginEnabled ?? DEFAULT_SETTINGS.pluginEnabled,
    pluginConfigurations: normalizePluginConfigurations(payload.pluginConfigurations),
    eodAlertRules: normalizeEodAlertRules(payload.eodAlertRules),
    eodAlertHistory: normalizeEodAlertHistoryEvents(payload.eodAlertHistory),
    scannerWorkspace: normalizeScannerWorkspaceProfile(payload.scannerWorkspace, {
      ...DEFAULT_SETTINGS.scannerWorkspace.current,
      exchange: payload.defaultExchange ?? '',
    }),
    profileDirectory: payload.profileDirectory ?? DEFAULT_SETTINGS.profileDirectory,
    defaultProfileDirectory:
      payload.defaultProfileDirectory ?? DEFAULT_SETTINGS.defaultProfileDirectory,
  };
}

export async function writeAppSettings(settings: AppSettings): Promise<void> {
  const api = requireDesktopApi();
  await api.saveAppProfileSettings({
    theme: settings.theme,
    defaultExchange: settings.defaultExchange,
    candleUpColor: settings.candleUpColor,
    candleDownColor: settings.candleDownColor,
    gridColor: settings.gridColor,
    crosshairColor: settings.crosshairColor,
    chartColorsCustomized: settings.chartColorsCustomized,
    pluginEnabled: settings.pluginEnabled,
    pluginConfigurations: settings.pluginConfigurations,
    eodAlertRules: settings.eodAlertRules,
    eodAlertHistory: settings.eodAlertHistory,
    scannerWorkspace: settings.scannerWorkspace,
    profileDirectory: settings.profileDirectory || settings.defaultProfileDirectory,
  });
  notifyAppSettingsChanges(settings);
}

let settingsUpdateQueue: Promise<unknown> = Promise.resolve();

/**
 * Changes settings on top of what is saved now, one update at a time. Windows that stay open
 * must save through this (never by writing back a copy they loaded earlier), so that alerts,
 * trigger history and other settings saved in the meantime are kept.
 */
export function updateAppSettings(change: (latest: AppSettings) => AppSettings): Promise<AppSettings> {
  const update = settingsUpdateQueue.then(async () => {
    const latest = await readAppSettings();
    const next = change(latest);
    if (next !== latest) {
      await writeAppSettings(next);
    }
    return next;
  });
  settingsUpdateQueue = update.catch(() => undefined);
  return update;
}

export async function browseAppProfileDirectory(): Promise<string | null> {
  return requireDesktopApi().pickAppProfileDirectory();
}
