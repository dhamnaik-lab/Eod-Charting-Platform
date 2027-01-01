import type { ComponentType, LazyExoticComponent } from 'react';
import type { InvokePluginCommandOptions, SymbolSeriesFilter } from '@/platform/types';

export type PluginType = 'indicator' | 'scanner' | 'forecast' | 'data-import' | 'ui-window';

export type PluginStatus = 'bundled' | 'external' | 'planned' | 'disabled' | 'error';

export type PluginPermission = 'data:read' | 'chart:draw' | 'ui:panel' | 'scanner:register' | 'indicator:register';

export interface PluginManifest {
  id: string;
  name: string;
  version: string;
  minHostVersion?: string;
  entry?: string;
  type: PluginType;
  status: PluginStatus;
  description: string;
  capabilities: string[];
  permissions?: PluginPermission[];
}

export interface PluginDisposable {
  dispose(): void;
}

export type PluginLogLevel = 'debug' | 'info' | 'warn' | 'error';

export interface PluginLogEntry {
  timestamp: number;
  level: PluginLogLevel;
  message: string;
  data?: unknown;
}

export interface PluginInstrument {
  exchange: string;
  symbol: string;
}

export interface PluginBar {
  date: string;
  timestamp?: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export interface PluginCoordinateMapper {
  timeToX(barIndex: number): number;
  priceToY(price: number): number;
}

export interface PluginChartOverlayRegistration {
  id: string;
  name: string;
  render: (
    ctx: CanvasRenderingContext2D,
    bars: readonly PluginBar[],
    mapper: PluginCoordinateMapper,
    width: number,
    height: number,
  ) => void;
}

export interface PluginIndicatorRegistration {
  id: string;
  name: string;
  shortLabel?: string;
  placement: 'overlay' | 'pane';
  inputs?: Record<string, { type: 'number' | 'string' | 'boolean'; default: number | string | boolean }>;
  plots: Array<{ key: string; label: string; type: 'line' | 'histogram'; color: string }>;
  calculate: (
    bars: readonly PluginBar[],
    inputs: Record<string, number | string | boolean>,
  ) => Record<string, Array<number | null>>;
}

export interface PluginScannerRegistration {
  id: string;
  name: string;
  categoryName?: string;
  priority?: 1 | 2 | 3;
  description?: string;
  evaluate: (bars: readonly PluginBar[], instrument: PluginInstrument) => {
    matched: boolean;
    direction?: 'bullish' | 'bearish' | 'neutral';
    score?: number;
    reasons?: string[];
    values?: Record<string, number | string | boolean | null>;
  } | null;
}

export interface PluginImportReviewProps {
  disabled: boolean;
  onBusyChange: (busy: boolean) => void;
}

interface PluginPanelBase {
  id: string;
  title: string;
  description?: string;
}

export type PluginPanelRegistration = PluginPanelBase & (
  | { location: 'settings' | 'sidebar' }
  | {
      location: 'import-review';
      component: ComponentType<PluginImportReviewProps> | LazyExoticComponent<ComponentType<PluginImportReviewProps>>;
    }
);

export interface PluginWindowComponentProps {
  windowId: string;
  payload?: unknown;
  onClose: () => void;
}

export interface PluginWindowRegistration {
  id: string;
  title: string;
  icon?: string;
  component:
    | ComponentType<PluginWindowComponentProps>
    | LazyExoticComponent<ComponentType<PluginWindowComponentProps>>;
}

export type PluginMenuParent = 'File' | 'Database' | 'Watchlist' | 'Tools';

export interface PluginMenuContribution {
  parentMenu: PluginMenuParent;
  id: string;
  label: string;
  commandEvent?: string;
  onTrigger: (payload?: unknown) => void;
}

export interface PluginSettingsTabComponentProps {
  pluginId: string;
}

export interface PluginSettingsTabRegistration {
  id: string;
  label: string;
  description?: string;
  component: ComponentType<PluginSettingsTabComponentProps>;
}

export interface CommandPaletteContribution {
  id: string;
  name: string;
  category: string;
  icon?: string;
  description?: string;
  action: () => void;
}

export type VolumeUnitScheme = 'metric' | 'indian';

/** Every rule of a market about the futures of its indices stands here, and none in the code of the charts. */
export interface IndexFuturesSource {
  /** The exchange that has the futures. */
  exchange: string;
  /** Only these symbols of the exchange name are indices. Left out when all of them are. */
  onlySymbols?: readonly string[];
  /** The underlying of the futures where it has another name than the index, such as `{ SPX: 'ES' }`. */
  underlyings?: Readonly<Record<string, string>>;
  /**
   * The most days between two last days of its contracts, such as 35 for monthly ones. A contract further away is not
   * the nearest one, but one whose forerunner is missing. Left out, the nearest one that is there counts.
   */
  mostDaysAhead?: number;
}

export interface ExchangeProfileContribution {
  exchange: string;
  label: string;
  currencySymbol?: string;
  numberLocale?: string;
  volumeUnitScheme?: VolumeUnitScheme;
  timezone?: string;
  timezoneLabel?: string;
  defaultSeriesFilters?: string[];
  excludedSearchSymbolSuffixes?: readonly string[];
  defaultScannerSeriesFilter?: SymbolSeriesFilter;
  suppressPrevCloseFallback?: boolean;
  /** For an exchange name with indices: where their futures are. A chart of an index shows their volume. */
  indexFutures?: IndexFuturesSource;
  corporateActionEventTypes?: readonly string[];
  /** The decimals of its prices. Left out, a label takes them from the size of its number. */
  priceDecimals?: number;
  /** The index that stands for this market, such as in the market filter of a backtest. */
  benchmark?: { exchange: string; symbol: string };
  /** What a daily backtest says to a short position here, where none may be held overnight. */
  dailyShortRefusal?: string;
  settlementCloseNote?: (
    symbol: string,
    bar: PluginBar,
    formatPriceFn?: (value: number) => string,
  ) => string | null;
}

export interface WatchlistSourceProviderMember {
  symbol?: string;
  isin?: string;
  name?: string;
}

export interface WatchlistSourceProviderGroup {
  id: string;
  name: string;
  exchange: string;
  officialSourceUrl?: string;
  memberCount: number;
  members?: WatchlistSourceProviderMember[];
}

export interface WatchlistSourceProvider {
  id: string;
  label: string;
  watchlistPrefix: string;
  exchange: string;
  refreshMode?: 'live' | 'snapshot';
  groups: WatchlistSourceProviderGroup[];
  loadGroups?: (groupIds?: string[]) => Promise<WatchlistSourceProviderGroup[]>;
}

export type PluginConfigScope = 'app' | 'database';

export interface PluginContext {
  pluginId: string;
  manifest: PluginManifest;
  activeInstrument: PluginInstrument | null;
  bars: readonly PluginBar[];
  getBars: () => readonly PluginBar[];
  log: (level: PluginLogLevel, message: string, data?: unknown) => void;
  getLogs?: () => readonly PluginLogEntry[];
  registerChartOverlay: (overlay: PluginChartOverlayRegistration) => PluginDisposable;
  registerIndicator: (indicator: PluginIndicatorRegistration) => PluginDisposable;
  registerScanner: (scanner: PluginScannerRegistration) => PluginDisposable;
  registerPanel: (panel: PluginPanelRegistration) => PluginDisposable;
  registerCleanup: (cleanup: () => void) => PluginDisposable;
}

export interface PluginContextV2 extends PluginContext {
  registerWindow: (win: PluginWindowRegistration) => PluginDisposable;
  registerMenuContribution: (item: PluginMenuContribution) => PluginDisposable;
  registerSettingsTab: (tab: PluginSettingsTabRegistration) => PluginDisposable;
  registerCommandPaletteItems: (items: CommandPaletteContribution[]) => PluginDisposable;
  registerExchangeProfile: (profile: ExchangeProfileContribution) => PluginDisposable;
  registerWatchlistProvider: (provider: WatchlistSourceProvider) => PluginDisposable;
  getConfig: <T>(scope: PluginConfigScope, key: string, fallback: T) => Promise<T>;
  setConfig: <T>(scope: PluginConfigScope, key: string, value: T) => Promise<void>;
  invokeBackend: <TRes = unknown>(
    action: string,
    payload?: unknown,
    opts?: InvokePluginCommandOptions,
  ) => Promise<TRes>;
  onBackendEvent: <TPayload = unknown>(
    eventName: string,
    handler: (payload: TPayload) => void,
  ) => PluginDisposable;
}

export interface EodPlugin {
  onload(ctx: PluginContextV2): Promise<void> | void;
  onunload?(): Promise<void> | void;
}

export interface ChartPluginLifecycle {
  init?(context: PluginContextV2): Promise<void> | void;
  destroy?(): Promise<void> | void;
  onBarsUpdated?(bars: readonly PluginBar[]): Promise<void> | void;
  onInstrumentChanged?(instrument: PluginInstrument | null): Promise<void> | void;
}

export type PluginRuntimeState = 'unloaded' | 'initializing' | 'active' | 'error' | 'destroyed';

export interface PluginRuntimeInfo {
  pluginId: string;
  state: PluginRuntimeState;
  enabled: boolean;
  lastError: string | null;
  initializedAt: number | null;
}

export interface RegisteredPlugin {
  manifest: PluginManifest;
  externalLoadingSupported: boolean;
  defaultEnabled: boolean;
  lifecycle?: ChartPluginLifecycle;
  instance?: EodPlugin;
}

export type PluginEnabledMap = Record<string, boolean>;
