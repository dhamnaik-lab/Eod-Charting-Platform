import { getDesktopApi, requireDesktopApi } from '@/platform/desktop';
import { invokePluginCommand, onPluginEvent } from '@/platform/pluginClient';
import type {
  CommandPaletteContribution,
  ExchangeProfileContribution,
  PluginBar,
  PluginChartOverlayRegistration,
  PluginConfigScope,
  PluginContextV2,
  PluginCoordinateMapper,
  PluginDisposable,
  PluginEnabledMap,
  PluginIndicatorRegistration,
  PluginInstrument,
  PluginLogEntry,
  PluginLogLevel,
  PluginMenuContribution,
  PluginMenuParent,
  PluginPanelRegistration,
  PluginRuntimeInfo,
  PluginScannerRegistration,
  PluginSettingsTabRegistration,
  PluginWindowRegistration,
  RegisteredPlugin,
  WatchlistSourceProvider,
} from './types';

const MAX_LOG_ENTRIES_PER_PLUGIN = 200;

export interface RegisteredPluginWindowEntry {
  pluginId: string;
  registration: PluginWindowRegistration;
}

export interface RegisteredPluginSettingsTabEntry {
  pluginId: string;
  registration: PluginSettingsTabRegistration;
}

function normalizeExchangeKey(exchange: string): string {
  return exchange.trim().toUpperCase().replace(/-/g, '_');
}

function buildDatabasePluginSettingKey(pluginId: string, key: string): string {
  const normalizedKey = key.trim();
  if (!normalizedKey) {
    throw new Error(`Plugin "${pluginId}" attempted to access an empty config key.`);
  }
  return `plugin.${pluginId}.${normalizedKey}`;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

export class PluginHost {
  private plugins = new Map<string, RegisteredPlugin>();
  private runtimeInfos = new Map<string, PluginRuntimeInfo>();
  private logs = new Map<string, PluginLogEntry[]>();
  private pluginDisposables = new Map<string, Set<() => void>>();
  private chartOverlays = new Map<string, { pluginId: string; registration: PluginChartOverlayRegistration }>();
  private indicators = new Map<string, { pluginId: string; registration: PluginIndicatorRegistration }>();
  private scanners = new Map<string, { pluginId: string; registration: PluginScannerRegistration }>();
  private panels = new Map<string, { pluginId: string; registration: PluginPanelRegistration }>();
  private windows = new Map<string, RegisteredPluginWindowEntry>();
  private menuContributions = new Map<string, { pluginId: string; registration: PluginMenuContribution }>();
  private settingsTabs = new Map<string, RegisteredPluginSettingsTabEntry>();
  private commandPaletteItems = new Map<string, { pluginId: string; registration: CommandPaletteContribution }>();
  private exchangeProfiles = new Map<
    string,
    { pluginId: string; exchangeKey: string; registration: ExchangeProfileContribution }
  >();
  private watchlistProviders = new Map<string, { pluginId: string; registration: WatchlistSourceProvider }>();
  private reservedScannerIds = new Set<string>();
  private listeners = new Set<() => void>();
  private currentInstrument: PluginInstrument | null = null;
  private currentBars: readonly PluginBar[] = [];

  constructor(initialPlugins: RegisteredPlugin[] = []) {
    for (const plugin of initialPlugins) {
      this.register(plugin);
    }
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private notifyListeners(): void {
    for (const listener of this.listeners) {
      try {
        listener();
      } catch {
        // Ignore listener errors
      }
    }
  }

  register(plugin: RegisteredPlugin): void {
    const id = plugin.manifest.id;
    this.plugins.set(id, plugin);
    if (!this.runtimeInfos.has(id)) {
      this.runtimeInfos.set(id, {
        pluginId: id,
        state: 'unloaded',
        enabled: plugin.defaultEnabled,
        lastError: null,
        initializedAt: null,
      });
    }
    if (!this.logs.has(id)) {
      this.logs.set(id, []);
    }
    this.notifyListeners();
  }

  async unregister(pluginId: string): Promise<void> {
    const info = this.runtimeInfos.get(pluginId);
    if (info && info.state === 'active') {
      await this.stopPlugin(pluginId);
    }
    this.runPluginDisposables(pluginId);
    this.plugins.delete(pluginId);
    this.runtimeInfos.delete(pluginId);
    this.logs.delete(pluginId);
    this.notifyListeners();
  }

  private addPluginDisposable(pluginId: string, cleanup: () => void): PluginDisposable {
    let set = this.pluginDisposables.get(pluginId);
    if (!set) {
      set = new Set();
      this.pluginDisposables.set(pluginId, set);
    }
    let disposed = false;
    const wrapped = () => {
      if (disposed) return;
      disposed = true;
      set?.delete(wrapped);
      try {
        cleanup();
      } finally {
        this.notifyListeners();
      }
    };
    set.add(wrapped);
    return { dispose: wrapped };
  }

  private runPluginDisposables(pluginId: string): void {
    const set = this.pluginDisposables.get(pluginId);
    if (!set) return;
    for (const cleanup of Array.from(set)) {
      try {
        cleanup();
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        this.appendLog(pluginId, 'error', `Cleanup disposable failed: ${msg}`);
      }
    }
    set.clear();
  }

  addReservedScannerIds(ids: Iterable<string>): void {
    for (const id of ids) {
      if (typeof id === 'string' && id.trim().length > 0) {
        this.reservedScannerIds.add(id.trim());
      }
    }
  }

  isReservedScannerId(scannerId: string): boolean {
    return this.reservedScannerIds.has(scannerId.trim());
  }

  setPluginError(pluginId: string, errorMessage: string): void {
    const info = this.runtimeInfos.get(pluginId);
    if (!info) return;
    info.state = 'error';
    info.enabled = false;
    info.lastError = errorMessage;
    this.runtimeInfos.set(pluginId, info);
    this.appendLog(pluginId, 'error', errorMessage);
    this.notifyListeners();
  }

  getPlugin(pluginId: string): RegisteredPlugin | null {
    return this.plugins.get(pluginId) ?? null;
  }

  listPlugins(): RegisteredPlugin[] {
    return Array.from(this.plugins.values());
  }

  listChartOverlays(): PluginChartOverlayRegistration[] {
    return Array.from(this.chartOverlays.values())
      .filter((entry) => this.isPluginActive(entry.pluginId))
      .map((entry) => entry.registration);
  }

  listRegisteredIndicators(): PluginIndicatorRegistration[] {
    return Array.from(this.indicators.values())
      .filter((entry) => this.isPluginActive(entry.pluginId))
      .map((entry) => entry.registration);
  }

  listRegisteredScanners(): PluginScannerRegistration[] {
    return Array.from(this.scanners.values())
      .filter((entry) => this.isPluginActive(entry.pluginId))
      .map((entry) => entry.registration);
  }

  listRegisteredPanels(): PluginPanelRegistration[] {
    return Array.from(this.panels.values())
      .filter((entry) => this.isPluginActive(entry.pluginId))
      .map((entry) => entry.registration);
  }

  listRegisteredWindows(): RegisteredPluginWindowEntry[] {
    return Array.from(this.windows.values()).filter((entry) =>
      this.isPluginActive(entry.pluginId),
    );
  }

  getRegisteredWindow(windowId: string): RegisteredPluginWindowEntry | null {
    const targetId = windowId.trim();
    if (!targetId) return null;
    for (const entry of this.windows.values()) {
      if (this.isPluginActive(entry.pluginId) && entry.registration.id === targetId) {
        return entry;
      }
    }
    return null;
  }

  listMenuContributions(parentMenu?: PluginMenuParent): PluginMenuContribution[] {
    return Array.from(this.menuContributions.values())
      .filter(
        (entry) =>
          this.isPluginActive(entry.pluginId) &&
          (!parentMenu || entry.registration.parentMenu === parentMenu),
      )
      .map((entry) => entry.registration);
  }

  dispatchMenuCommand(commandOrId: string, payload?: unknown): boolean {
    const target = commandOrId.trim();
    if (!target) return false;
    for (const entry of this.menuContributions.values()) {
      if (!this.isPluginActive(entry.pluginId)) continue;
      const matchesEvent =
        typeof entry.registration.commandEvent === 'string' &&
        entry.registration.commandEvent === target;
      const matchesId = entry.registration.id === target;
      if (!matchesEvent && !matchesId) continue;
      try {
        entry.registration.onTrigger(payload);
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        this.appendLog(entry.pluginId, 'error', `Menu contribution "${target}" failed: ${msg}`);
      }
      return true;
    }
    return false;
  }

  listSettingsTabs(): RegisteredPluginSettingsTabEntry[] {
    return Array.from(this.settingsTabs.values()).filter((entry) =>
      this.isPluginActive(entry.pluginId),
    );
  }

  getSettingsTab(tabId: string): RegisteredPluginSettingsTabEntry | null {
    const targetId = tabId.trim();
    if (!targetId) return null;
    for (const entry of this.settingsTabs.values()) {
      if (this.isPluginActive(entry.pluginId) && entry.registration.id === targetId) {
        return entry;
      }
    }
    return null;
  }

  listCommandPaletteItems(): CommandPaletteContribution[] {
    return Array.from(this.commandPaletteItems.values())
      .filter((entry) => this.isPluginActive(entry.pluginId))
      .map((entry) => entry.registration);
  }

  listExchangeProfiles(): ExchangeProfileContribution[] {
    const deduped = new Map<string, ExchangeProfileContribution>();
    for (const entry of this.exchangeProfiles.values()) {
      if (!this.isPluginActive(entry.pluginId)) continue;
      deduped.set(entry.exchangeKey, entry.registration);
    }
    return Array.from(deduped.values());
  }

  getExchangeProfile(exchange: string): ExchangeProfileContribution | null {
    const key = normalizeExchangeKey(exchange);
    if (!key) return null;
    let matched: ExchangeProfileContribution | null = null;
    for (const entry of this.exchangeProfiles.values()) {
      if (this.isPluginActive(entry.pluginId) && entry.exchangeKey === key) {
        matched = entry.registration;
      }
    }
    return matched;
  }

  listWatchlistProviders(): WatchlistSourceProvider[] {
    return Array.from(this.watchlistProviders.values())
      .filter((entry) => this.isPluginActive(entry.pluginId))
      .map((entry) => entry.registration);
  }

  getWatchlistProvider(providerId: string): WatchlistSourceProvider | null {
    const targetId = providerId.trim();
    if (!targetId) return null;
    for (const entry of this.watchlistProviders.values()) {
      if (this.isPluginActive(entry.pluginId) && entry.registration.id === targetId) {
        return entry.registration;
      }
    }
    return null;
  }

  renderChartOverlays(
    ctx: CanvasRenderingContext2D,
    bars: readonly PluginBar[],
    mapper: PluginCoordinateMapper,
    width: number,
    height: number,
  ): void {
    for (const [key, entry] of this.chartOverlays.entries()) {
      if (!this.isPluginActive(entry.pluginId)) continue;
      ctx.save();
      try {
        entry.registration.render(ctx, bars, mapper, width, height);
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        this.appendLog(entry.pluginId, 'error', `Overlay "${key}" render error: ${msg}`);
      } finally {
        ctx.restore();
      }
    }
  }

  async syncEnabledPlugins(enabledMap: PluginEnabledMap | null | undefined): Promise<void> {
    for (const [pluginId, plugin] of this.plugins.entries()) {
      const shouldEnable = typeof enabledMap?.[pluginId] === 'boolean'
        ? Boolean(enabledMap[pluginId])
        : plugin.defaultEnabled;
      const active = this.isPluginActive(pluginId);
      if (shouldEnable && !active) {
        await this.startPlugin(pluginId);
      } else if (!shouldEnable && active) {
        await this.stopPlugin(pluginId);
      }
    }
  }

  getRuntimeInfo(pluginId: string): PluginRuntimeInfo | null {
    return this.runtimeInfos.get(pluginId) ?? null;
  }

  listRuntimeInfos(): PluginRuntimeInfo[] {
    return Array.from(this.runtimeInfos.values());
  }

  getPluginLogs(pluginId: string): readonly PluginLogEntry[] {
    return this.logs.get(pluginId) ?? [];
  }

  clearPluginLogs(pluginId: string): void {
    this.logs.set(pluginId, []);
  }

  isPluginActive(pluginId: string): boolean {
    return this.runtimeInfos.get(pluginId)?.state === 'active';
  }

  private appendLog(pluginId: string, level: PluginLogLevel, message: string, data?: unknown): void {
    const entries = this.logs.get(pluginId) ?? [];
    entries.push({ timestamp: Date.now(), level, message, data });
    if (entries.length > MAX_LOG_ENTRIES_PER_PLUGIN) {
      entries.shift();
    }
    this.logs.set(pluginId, entries);
  }

  private async readPluginConfigValue<T>(
    pluginId: string,
    scope: PluginConfigScope,
    key: string,
    fallback: T,
  ): Promise<T> {
    const normalizedKey = key.trim();
    if (!normalizedKey) {
      throw new Error(`Plugin "${pluginId}" attempted to read an empty config key.`);
    }
    const api = getDesktopApi();
    if (!api) {
      return fallback;
    }

    if (scope === 'database') {
      const raw = await api.getSetting(buildDatabasePluginSettingKey(pluginId, normalizedKey));
      if (raw === null || raw === undefined) {
        return fallback;
      }
      try {
        return JSON.parse(raw) as T;
      } catch {
        return raw as unknown as T;
      }
    }

    const payload = await api.getAppProfileSettings();
    const configs = isPlainRecord(payload.pluginConfigurations)
      ? payload.pluginConfigurations
      : {};
    const scopedBag = isPlainRecord(configs[pluginId]) ? configs[pluginId] : null;
    if (!scopedBag || !(normalizedKey in scopedBag)) {
      return fallback;
    }
    return scopedBag[normalizedKey] as T;
  }

  private async writePluginConfigValue<T>(
    pluginId: string,
    scope: PluginConfigScope,
    key: string,
    value: T,
  ): Promise<void> {
    const normalizedKey = key.trim();
    if (!normalizedKey) {
      throw new Error(`Plugin "${pluginId}" attempted to write an empty config key.`);
    }
    const api = requireDesktopApi();

    if (scope === 'database') {
      await api.setSetting({
        key: buildDatabasePluginSettingKey(pluginId, normalizedKey),
        value: JSON.stringify(value),
      });
      return;
    }

    const payload = await api.getAppProfileSettings();
    const existingConfigs = isPlainRecord(payload.pluginConfigurations)
      ? payload.pluginConfigurations
      : {};
    const existingBag = isPlainRecord(existingConfigs[pluginId])
      ? existingConfigs[pluginId]
      : {};
    await api.saveAppProfileSettings({
      theme: payload.theme ?? 'dark',
      defaultExchange: payload.defaultExchange ?? '',
      candleUpColor: payload.candleUpColor ?? '#26a69a',
      candleDownColor: payload.candleDownColor ?? '#ef5350',
      gridColor: payload.gridColor ?? '#1e2a3a',
      crosshairColor: payload.crosshairColor ?? '#5588aa',
      chartColorsCustomized:
        typeof payload.chartColorsCustomized === 'boolean'
          ? payload.chartColorsCustomized
          : null,
      pluginEnabled: payload.pluginEnabled ?? {},
      pluginConfigurations: {
        ...existingConfigs,
        [pluginId]: {
          ...existingBag,
          [normalizedKey]: value,
        },
      },
      eodAlertRules: payload.eodAlertRules ?? [],
      eodAlertHistory: payload.eodAlertHistory ?? [],
      scannerWorkspace: payload.scannerWorkspace,
      profileDirectory: payload.profileDirectory || payload.defaultProfileDirectory || '',
    });
  }

  createContext(pluginId: string): PluginContextV2 {
    const plugin = this.plugins.get(pluginId);
    if (!plugin) {
      throw new Error(`Plugin not registered: ${pluginId}`);
    }

    return {
      pluginId,
      manifest: plugin.manifest,
      activeInstrument: this.currentInstrument,
      bars: this.currentBars,
      getBars: () => this.currentBars,
      log: (level, message, data) => this.appendLog(pluginId, level, message, data),
      getLogs: () => this.getPluginLogs(pluginId),
      registerChartOverlay: (overlay) => {
        const key = `${pluginId}:${overlay.id}`;
        this.chartOverlays.set(key, { pluginId, registration: overlay });
        this.notifyListeners();
        return this.addPluginDisposable(pluginId, () => {
          this.chartOverlays.delete(key);
        });
      },
      registerIndicator: (indicator) => {
        const key = `${pluginId}:${indicator.id}`;
        this.indicators.set(key, { pluginId, registration: indicator });
        this.notifyListeners();
        return this.addPluginDisposable(pluginId, () => {
          this.indicators.delete(key);
        });
      },
      registerScanner: (scanner) => {
        const scannerId = typeof scanner.id === 'string' ? scanner.id.trim() : '';
        if (!scannerId) {
          throw new Error(`Plugin "${pluginId}" attempted to register a scanner with an empty ID.`);
        }
        if (this.reservedScannerIds.has(scannerId)) {
          throw new Error(`External scanner ID "${scannerId}" conflicts with a reserved built-in scanner.`);
        }
        if (
          plugin.manifest.status !== 'bundled' &&
          Array.isArray(plugin.manifest.permissions) &&
          plugin.manifest.permissions.length > 0 &&
          !plugin.manifest.permissions.includes('scanner:register')
        ) {
          throw new Error(`Plugin "${pluginId}" lacks the "scanner:register" permission.`);
        }
        const key = `${pluginId}:${scannerId}`;
        this.scanners.set(key, { pluginId, registration: { ...scanner, id: scannerId } });
        this.notifyListeners();
        return this.addPluginDisposable(pluginId, () => {
          this.scanners.delete(key);
        });
      },
      registerPanel: (panel) => {
        const key = `${pluginId}:${panel.id}`;
        this.panels.set(key, { pluginId, registration: panel });
        this.notifyListeners();
        return this.addPluginDisposable(pluginId, () => {
          this.panels.delete(key);
        });
      },
      registerWindow: (win) => {
        const windowId = typeof win.id === 'string' ? win.id.trim() : '';
        if (!windowId) {
          throw new Error(`Plugin "${pluginId}" attempted to register a window with an empty ID.`);
        }
        const key = `${pluginId}:${windowId}`;
        this.windows.set(key, { pluginId, registration: { ...win, id: windowId } });
        this.notifyListeners();
        return this.addPluginDisposable(pluginId, () => {
          this.windows.delete(key);
        });
      },
      registerMenuContribution: (item) => {
        const menuId = typeof item.id === 'string' ? item.id.trim() : '';
        if (!menuId) {
          throw new Error(`Plugin "${pluginId}" attempted to register a menu contribution with an empty ID.`);
        }
        const key = `${pluginId}:${menuId}`;
        this.menuContributions.set(key, {
          pluginId,
          registration: {
            ...item,
            id: menuId,
            commandEvent: item.commandEvent?.trim() || undefined,
          },
        });
        this.notifyListeners();
        return this.addPluginDisposable(pluginId, () => {
          this.menuContributions.delete(key);
        });
      },
      registerSettingsTab: (tab) => {
        const tabId = typeof tab.id === 'string' ? tab.id.trim() : '';
        if (!tabId) {
          throw new Error(`Plugin "${pluginId}" attempted to register a settings tab with an empty ID.`);
        }
        const key = `${pluginId}:${tabId}`;
        this.settingsTabs.set(key, { pluginId, registration: { ...tab, id: tabId } });
        this.notifyListeners();
        return this.addPluginDisposable(pluginId, () => {
          this.settingsTabs.delete(key);
        });
      },
      registerCommandPaletteItems: (items) => {
        const keys: string[] = [];
        for (const item of items) {
          const itemId = typeof item.id === 'string' ? item.id.trim() : '';
          if (!itemId) {
            throw new Error(`Plugin "${pluginId}" attempted to register a command palette item with an empty ID.`);
          }
          const key = `${pluginId}:${itemId}`;
          this.commandPaletteItems.set(key, {
            pluginId,
            registration: { ...item, id: itemId },
          });
          keys.push(key);
        }
        this.notifyListeners();
        return this.addPluginDisposable(pluginId, () => {
          for (const key of keys) {
            this.commandPaletteItems.delete(key);
          }
        });
      },
      registerExchangeProfile: (profile) => {
        const exchangeKey = normalizeExchangeKey(profile.exchange);
        if (!exchangeKey) {
          throw new Error(`Plugin "${pluginId}" attempted to register an exchange profile with an empty exchange.`);
        }
        const key = `${pluginId}:${exchangeKey}`;
        this.exchangeProfiles.set(key, {
          pluginId,
          exchangeKey,
          registration: {
            ...profile,
            exchange: exchangeKey,
          },
        });
        this.notifyListeners();
        return this.addPluginDisposable(pluginId, () => {
          this.exchangeProfiles.delete(key);
        });
      },
      registerWatchlistProvider: (provider) => {
        const providerId = typeof provider.id === 'string' ? provider.id.trim() : '';
        if (!providerId) {
          throw new Error(`Plugin "${pluginId}" attempted to register a watchlist provider with an empty ID.`);
        }
        const key = `${pluginId}:${providerId}`;
        this.watchlistProviders.set(key, {
          pluginId,
          registration: { ...provider, id: providerId },
        });
        this.notifyListeners();
        return this.addPluginDisposable(pluginId, () => {
          this.watchlistProviders.delete(key);
        });
      },
      getConfig: (scope, key, fallback) =>
        this.readPluginConfigValue(pluginId, scope, key, fallback),
      setConfig: (scope, key, value) =>
        this.writePluginConfigValue(pluginId, scope, key, value),
      invokeBackend: (action, payload, opts) =>
        invokePluginCommand(pluginId, action, payload, opts),
      onBackendEvent: (eventName, handler) => {
        const unsubscribe = onPluginEvent(pluginId, eventName, handler);
        return this.addPluginDisposable(pluginId, unsubscribe);
      },
      registerCleanup: (cleanup) => this.addPluginDisposable(pluginId, cleanup),
    };
  }

  private readonly unavailableBackends = new Set<string>();

  markBackendUnavailable(pluginId: string): void {
    const info = this.runtimeInfos.get(pluginId);
    if (!info) return;
    this.unavailableBackends.add(pluginId);
    info.state = 'error';
    info.lastError = 'Backend provider degraded. Restart after recovery.';
    this.runPluginDisposables(pluginId);
    this.notifyListeners();
  }

  async startPlugin(pluginId: string): Promise<boolean> {
    if (this.unavailableBackends.has(pluginId)) return false;
    const plugin = this.plugins.get(pluginId);
    if (!plugin) return false;
    if (
      (plugin.manifest.status === 'external' || plugin.manifest.status === 'error') &&
      !plugin.instance &&
      !plugin.lifecycle
    ) {
      const info = this.runtimeInfos.get(pluginId);
      if (info) {
        info.enabled = false;
        if (plugin.manifest.status === 'external' || !info.lastError) {
          info.lastError = 'External execution is unavailable until an isolated runtime is approved.';
        }
        this.runtimeInfos.set(pluginId, info);
      }
      this.notifyListeners();
      return false;
    }
    if (this.isPluginActive(pluginId)) return true;

    const info = this.runtimeInfos.get(pluginId) ?? {
      pluginId,
      state: 'unloaded',
      enabled: true,
      lastError: null,
      initializedAt: null,
    };

    info.state = 'initializing';
    info.lastError = null;
    this.runtimeInfos.set(pluginId, info);

    try {
      const context = this.createContext(pluginId);
      if (plugin.instance?.onload) {
        await plugin.instance.onload(context);
      }
      if (plugin.lifecycle?.init) {
        await plugin.lifecycle.init(context);
      }
      if (this.unavailableBackends.has(pluginId)) {
        this.markBackendUnavailable(pluginId);
        return false;
      }
      info.state = 'active';
      info.initializedAt = Date.now();
      info.enabled = true;
      this.runtimeInfos.set(pluginId, info);
      this.appendLog(pluginId, 'info', `Plugin "${plugin.manifest.name}" initialized successfully.`);
      this.notifyListeners();
      return true;
    } catch (error) {
      this.runPluginDisposables(pluginId);
      const errorMessage = error instanceof Error ? error.message : String(error);
      info.state = 'error';
      info.lastError = errorMessage;
      this.runtimeInfos.set(pluginId, info);
      this.appendLog(pluginId, 'error', `Failed to initialize plugin "${plugin.manifest.name}": ${errorMessage}`);
      this.notifyListeners();
      return false;
    }
  }

  async stopPlugin(pluginId: string): Promise<void> {
    const plugin = this.plugins.get(pluginId);
    const info = this.runtimeInfos.get(pluginId);
    if (!plugin || !info || info.state !== 'active') return;

    try {
      if (plugin.instance?.onunload) {
        await plugin.instance.onunload();
      }
      if (plugin.lifecycle?.destroy) {
        await plugin.lifecycle.destroy();
      }
      this.runPluginDisposables(pluginId);
      info.state = 'destroyed';
      info.enabled = false;
      this.runtimeInfos.set(pluginId, info);
      this.appendLog(pluginId, 'info', `Plugin "${plugin.manifest.name}" stopped.`);
    } catch (error) {
      this.runPluginDisposables(pluginId);
      const errorMessage = error instanceof Error ? error.message : String(error);
      info.state = 'error';
      info.lastError = errorMessage;
      this.runtimeInfos.set(pluginId, info);
      this.appendLog(pluginId, 'error', `Error while stopping plugin "${plugin.manifest.name}": ${errorMessage}`);
    } finally {
      this.notifyListeners();
    }
  }

  async notifyBarsUpdated(bars: readonly PluginBar[]): Promise<void> {
    this.currentBars = bars;
    const promises: Promise<void>[] = [];

    for (const [pluginId, plugin] of this.plugins.entries()) {
      const info = this.runtimeInfos.get(pluginId);
      if (info?.state === 'active' && plugin.lifecycle?.onBarsUpdated) {
        promises.push(
          Promise.resolve()
            .then(() => plugin.lifecycle?.onBarsUpdated?.(bars))
            .catch((error) => {
              const msg = error instanceof Error ? error.message : String(error);
              this.appendLog(pluginId, 'error', `onBarsUpdated failed: ${msg}`);
            }),
        );
      }
    }

    await Promise.all(promises);
  }

  async notifyInstrumentChanged(instrument: PluginInstrument | null): Promise<void> {
    this.currentInstrument = instrument;
    const promises: Promise<void>[] = [];

    for (const [pluginId, plugin] of this.plugins.entries()) {
      const info = this.runtimeInfos.get(pluginId);
      if (info?.state === 'active' && plugin.lifecycle?.onInstrumentChanged) {
        promises.push(
          Promise.resolve()
            .then(() => plugin.lifecycle?.onInstrumentChanged?.(instrument))
            .catch((error) => {
              const msg = error instanceof Error ? error.message : String(error);
              this.appendLog(pluginId, 'error', `onInstrumentChanged failed: ${msg}`);
            }),
        );
      }
    }

    await Promise.all(promises);
  }

  async shutdown(): Promise<void> {
    const activePluginIds = Array.from(this.runtimeInfos.entries())
      .filter(([_, info]) => info.state === 'active')
      .map(([id]) => id);

    for (const id of activePluginIds) {
      await this.stopPlugin(id);
    }
  }
}
