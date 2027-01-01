import { decodeBinaryEodBars, decodeRawEodData } from './binaryEodDecoder';
import { decodeIntradayHistory } from './intradayHistoryDecoder';
import { ChartDataRequestSupersededError } from './chartRequestErrors';
import { SYMBOL_DRAWINGS_SETTING_KEY, WORKSPACE_BEFORE_GROUPS_SETTING_KEY, WORKSPACE_SETTING_KEY } from './workspaceSettingKey';
import type {
  AdjustedEodRefreshEvent,
  IdentityApplyProgress,
  AppSnapshot,
  DesktopApi,
  DownloadResult,
  EodDataInput,
  EodDataResult,
  IntradayCoverage,
  IntradayCoverageInput,
  IntradaySettingsInput,
  IntradaySettingsResult,
  IntradaySettingsValues,
  SaveIntradaySettingsInput,
  SaveIntradaySettingsResult,
  IntradayPriceStepInput,
  IntradayPriceStepResult,
  SaveIntradayPriceStepInput,
  IntradayMaintenanceInput,
  IntradaySpikeFilterResult,
  SaveIntradaySpikeFilterInput,
  IntradayBarRebuildResult,
  IntradayStoredDataInput,
  IntradayStoredData,
  BrokerLogOut,
  BrokerLoginAnswer,
  BrokerOverview,
  BrokerReview,
  AddBrokerSymbolsInput,
  AddedBrokerSymbols,
  DecideBrokerSymbolInput,
  FoundBrokerSymbols,
  LiveSymbolPrice,
  SearchBrokerSymbolsInput,
  LiveDayBar,
  SymbolDeletePreview,
  SymbolManagerOverview,
  DataSourceOverview,
  SetDataSourceInput,
  SetSavingHoursInput,
  LiveFeedInput,
  LiveFeedOverview,
  LiveFeedStatus,
  PastPricesStatus,
  SaveWaitingTicksResult,
  StartLiveReplayInput,
  IntradayScanInput,
  IntradayScanProgress,
  IntradayScanReport,
  LiveScanEnd,
  LiveScanUpdate,
  StopIntradayScanResult,
  DeleteIntradayDataInput,
  DeleteIntradayDataResult,
  IntradayHistoryInput,
  IntradayCsvImportInput,
  IntradayCsvImportProgress,
  IntradayCsvImportResult,
  IntradayCsvPreviewInput,
  IntradayCsvPreviewResult,
  ImportInspectInput,
  ImportInspectResult,
  DailyMarketSnapshotInput,
  DailyMarketSnapshotResult,
  DailyMarketSnapshotProgressEvent,
  DnnResearchDatasetExportProgressEvent,
  CancelDailyMarketSnapshotInput,
  CancelDailyMarketSnapshotResult,
  MarketMoversSummaryInput,
  MarketMoversSummaryResult,
  MarketMoversProgressEvent,
  CancelMarketMoversSummaryInput,
  CancelMarketMoversSummaryResult,
  InstrumentSummary,
  QuoteDeleteProgressEvent,
  QuoteExportProgressEvent,
  Watchlist,
} from './types';

interface TauriEvent<T> {
  payload: T;
}

interface ProgressEventPayload {
  progress?: number;
  message?: string;
}

let tauriDesktopApi: DesktopApi | null = null;
const MAX_EOD_IPC_CACHE_ENTRIES = 48;
const eodIpcCache = new Map<string, EodDataResult>();
const eodInFlightRequests = new Map<string, Promise<EodDataResult>>();
const eodRequestRevisions = new Map<string, number>();
let eodCacheGeneration = 0;

export function invalidateTauriEodDataCache(): void {
  eodCacheGeneration += 1;
  eodIpcCache.clear();
  eodInFlightRequests.clear();
  eodRequestRevisions.clear();
}

function buildEodCacheKey(input: EodDataInput): string {
  return [
    input.databasePath ?? '',
    (input.exchange ?? '').trim().toUpperCase(),
    (input.symbol ?? '').trim().toUpperCase(),
    input.from ?? '',
    input.to ?? '',
    input.adjusted === true ? '1' : '0',
    input.includeDividendAdjustments === true ? '1' : '0',
    input.includeRightsAdjustments === true ? '1' : '0',
    input.resolveIdentity !== false ? '1' : '0',
    input.binaryTransport ?? '',
    input.historyPage ? JSON.stringify([input.historyPage.version, input.historyPage.limit, input.historyPage.before]) : '',
  ].join('|');
}

/** Scanner phases 7 and 10: the fields the stored scan and the live scan share. */
function intradayScanRulesForBridge(input: IntradayScanInput): IntradayScanInput {
  const { version, timeFrame, rules, ownRules, openingRangeMinutes, volumeFactorPercent, volumeAverageBars } = input;
  return {
    version,
    timeFrame,
    rules,
    ...(ownRules?.length
      ? { ownRules: ownRules.map(({ id, label, conditionType, seriesA, seriesB }) => ({ id, label, conditionType, seriesA, seriesB })) }
      : {}),
    openingRangeMinutes,
    volumeFactorPercent,
    volumeAverageBars,
  };
}

/** IEOD-01 I6: the fields of the Intraday settings contract, and no other. */
function intradaySettingsValuesForBridge(values: IntradaySettingsValues): IntradaySettingsValues {
  return {
    filtering: values.filtering,
    filterWeekends: values.filterWeekends,
    daySessionStart: values.daySessionStart,
    daySessionEnd: values.daySessionEnd,
    nightSessionStart: values.nightSessionStart,
    nightSessionEnd: values.nightSessionEnd,
    dailyBarsUse: values.dailyBarsUse,
    firstDayOfWeek: values.firstDayOfWeek,
    marketTimeZone: values.marketTimeZone,
    dailyChartsRead: values.dailyChartsRead,
    barTimeShows: values.barTimeShows,
  };
}

function hasTauriInternals(): boolean {
  if (typeof window === 'undefined') {
    return false;
  }

  return Boolean((window as Window & { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__);
}

export async function getTauriCore() {
  return import('@tauri-apps/api/core');
}

export async function getTauriEvent() {
  return import('@tauri-apps/api/event');
}

/**
 * NS-04: event bridge for the opt-in native scanner (`src/platform/nativeScannerBridge.ts`).
 * Kept as a narrow named export so `invoke`/`listen` for the native scanner stay inside
 * the approved platform boundary.
 */
export async function getNativeTauriEvent() {
  return import('@tauri-apps/api/event');
}

const MUTATING_EOD_COMMANDS = new Set(["create_database_interactive","open_database_interactive","activate_database_path","close_database","delete_database","upsert_quote","batch_mutate_quotes","delete_quote","delete_quote_range","delete_quote_date","merge_symbols","apply_corporate_action","apply_nse_historical_identity_archive","apply_nse_current_universe_sync","apply_bse_current_universe_sync","approve_corporate_action_import","approve_corporate_action_import_with_isin_mismatch","approve_corporate_action_import_with_price_validation_exception","approve_corporate_action_imports","auto_approve_corporate_action_imports","approve_recommended_corporate_action_isin_mismatches","revoke_corporate_action_approval","import_csv","undo_manual_import_recovery","download_bhavcopy","download_bhavcopy_batch","run_tracked_bhavcopy_batch","set_setting"]);
MUTATING_EOD_COMMANDS.add('apply_nifty_history');
// IEOD-01: these can write, rebuild or remove the daily bars built from
// intraday data, or change which daily bars a chart reads. `get_eod_data`
// answers from them for a symbol with no daily file of its own, so a daily
// answer held from before one of them is out of date.
for (const command of [
  'import_intraday_csv',
  'save_intraday_settings',
  'save_intraday_spike_filter',
  'rebuild_intraday_bars',
  'delete_intraday_data',
  'save_waiting_live_ticks',
]) {
  MUTATING_EOD_COMMANDS.add(command);
}

// Explicit allowlist: these persisted settings cannot change market-data bars.
const NON_PRICE_MUTATING_SETTING_KEYS = new Set([
  'default_price_mode',
  WORKSPACE_SETTING_KEY,
  // UX-25: the copy of the old layout is written beside a workspace save; it must not clear the price cache.
  WORKSPACE_BEFORE_GROUPS_SETTING_KEY,
  // H-21: saved after each drawing; it must not clear the price cache.
  SYMBOL_DRAWINGS_SETTING_KEY,
]);

async function tauriInvoke<T>(command: string, payload?: Record<string, unknown>): Promise<T> {
  const { invoke } = await getTauriCore();
  const result = await invoke<T>(command, payload);
  // Successful workspace autosaves and default price-mode preference writes are
  // metadata-only. They must not supersede in-flight EOD price reads.
  const settingKey = command === 'set_setting'
    ? (payload?.input as { key?: string } | undefined)?.key
    : undefined;
  const savesNonPriceSetting = typeof settingKey === 'string'
    && NON_PRICE_MUTATING_SETTING_KEYS.has(settingKey);
  if (MUTATING_EOD_COMMANDS.has(command) && !savesNonPriceSetting) {
    invalidateTauriEodDataCache();
  }
  return result;
}

async function requestEodData(input: Omit<EodDataInput, 'databasePath' | 'forceReload'>): Promise<EodDataResult> {
  const { binaryTransport, ...backendInput } = input;
  const result = binaryTransport === 'raw'
    ? decodeRawEodData(await tauriInvoke<ArrayBuffer>('get_eod_data_raw', { input: backendInput }))
    : await tauriInvoke<EodDataResult & { barCount?: number; barsB64?: string }>(
      'get_eod_data_binary', { input: backendInput },
    ).then((raw) => {
      if (typeof raw.barsB64 !== 'string' && !Array.isArray(raw.bars)) {
        throw new Error('Missing chart data payload.');
      }
      return {
        requestedSymbol: raw.requestedSymbol,
        requestedExchange: raw.requestedExchange,
        adjusted: raw.adjusted,
        includeDividendAdjustments: raw.includeDividendAdjustments,
        includeRightsAdjustments: raw.includeRightsAdjustments,
        instrument: raw.instrument,
        bars: typeof raw.barsB64 === 'string'
          ? decodeBinaryEodBars(raw.barsB64, raw.barCount ?? 0, input.historyPage !== undefined)
          : raw.bars,
        events: raw.events ?? [],
        ...(raw.builtDaily ? { builtDaily: raw.builtDaily } : {}),
        ...(raw.historyPage !== undefined ? { historyPage: raw.historyPage } : {}),
      };
    });
  const page = input.historyPage;
  if (page) {
    const first = result.bars[0]?.date;
    const last = result.bars.at(-1)?.date;
    const next = result.historyPage?.nextBefore;
    if (result.historyPage?.version !== page.version || result.bars.length > page.limit
      || (last !== undefined && page.before !== undefined && last >= page.before)
      || (next !== null && (first === undefined || next !== first || result.bars.length !== page.limit))) {
      throw new Error('Missing or invalid chart history page.');
    }
  }
  return result;
}

function parseEventPayload<T>(event: TauriEvent<T> | T | unknown): T {
  if (event && typeof event === 'object' && 'payload' in event) {
    return (event as TauriEvent<T>).payload;
  }

  return event as T;
}

/** Hears one event of the backend. The returned function stops it, also while listening is still being set up. */
function listenToBackend<T>(name: string, callback: (payload: T) => void): () => void {
  let unlisten: (() => void) | null = null;
  let disposed = false;
  void getTauriEvent()
    .then(({ listen }) => listen<TauriEvent<T> | T>(name, (event) => callback(parseEventPayload<T>(event))))
    .then((nextUnlisten) => {
      if (disposed) nextUnlisten();
      else unlisten = nextUnlisten;
    })
    .catch(() => {
      // Leave an inert unsubscribe when listener setup fails.
    });
  return () => {
    disposed = true;
    unlisten?.();
    unlisten = null;
  };
}

export function getTauriDesktopApi(): DesktopApi | null {
  if (!hasTauriInternals()) {
    return null;
  }

  if (tauriDesktopApi) {
    return tauriDesktopApi;
  }

  tauriDesktopApi = {
    getPriceStorageMode: async () => {
      return tauriInvoke<'hybrid' | 'binary'>('get_price_storage_mode');
    },
    getAppSnapshot: async (options) => {
      return tauriInvoke<AppSnapshot>('get_app_snapshot', { input: options ?? null });
    },
    getDbStats: async () => {
      return tauriInvoke('get_db_stats');
    },
    getAppProfileSettings: async () => {
      return tauriInvoke('get_app_profile_settings');
    },
    saveAppProfileSettings: async (input) => {
      return tauriInvoke<{ success: boolean }>('save_app_profile_settings', { input });
    },
    pickAppProfileDirectory: async () => {
      return tauriInvoke<string | null>('pick_app_profile_directory');
    },
    pickPluginDataFile: async (input) => {
      return tauriInvoke<string | null>('pick_plugin_data_file', { input });
    },
    pickPluginOutputDirectory: async (input) => {
      return tauriInvoke<string | null>('pick_plugin_output_directory', { input });
    },
    readPluginTextFile: async (input) => {
      return tauriInvoke('read_plugin_text_file', { input });
    },
    listExternalPlugins: async () => {
      return tauriInvoke('list_external_plugins');
    },
    readExternalPluginModule: async (input) => {
      return tauriInvoke('read_external_plugin_module', { input });
    },
    installExternalPluginPackage: async () => {
      return tauriInvoke('install_external_plugin_package');
    },
    uninstallExternalPlugin: async (input) => {
      return tauriInvoke('uninstall_external_plugin', { input });
    },
    exportDnnResearchDataset: async (input) => {
      return tauriInvoke('export_dnn_research_dataset', { input });
    },
    saveTextExport: async (input) => {
      return tauriInvoke('save_text_export', { input });
    },
    saveChartImage: async (input) => {
      return tauriInvoke('save_chart_image', { input });
    },
    createDatabaseInteractive: async (requestedMode) => {
      return tauriInvoke<AppSnapshot>('create_database_interactive', { requestedMode: requestedMode ?? null });
    },
    openDatabaseInteractive: async () => {
      return tauriInvoke<AppSnapshot>('open_database_interactive');
    },
    activateDatabasePath: async (filePath: string) => {
      return tauriInvoke<AppSnapshot>('activate_database_path', { input: { filePath } });
    },
    closeDatabase: async () => {
      return tauriInvoke<AppSnapshot>('close_database');
    },
    removeRecentDatabase: async (filePath: string) => {
      return tauriInvoke<AppSnapshot>('remove_recent_database', { input: { filePath } });
    },
    deleteDatabase: async (filePath: string) => {
      return tauriInvoke<AppSnapshot>('delete_database', { input: { filePath } });
    },
    listExchanges: async () => {
      return tauriInvoke<string[]>('list_exchanges');
    },
    searchSymbols: async (input) => {
      return tauriInvoke<InstrumentSummary[]>('search_symbols', { input });
    },
    listSymbols: async (input) => {
      return tauriInvoke<InstrumentSummary[]>('list_symbols', { input: input ?? null });
    },
    listRecentlyTradedSymbols: async (input) => {
      return tauriInvoke('list_recently_traded_symbols', { input });
    },
    listBuiltDailySymbols: async (input) => tauriInvoke('list_built_daily_symbols', { input }),
    getEodData: async (input: EodDataInput) => {
      const key = buildEodCacheKey(input);
      const { databasePath: _databasePath, forceReload, ...backendInput } = input;
      if (forceReload) {
        eodRequestRevisions.set(key, (eodRequestRevisions.get(key) ?? 0) + 1);
        eodIpcCache.delete(key);
        eodInFlightRequests.delete(key);
      }
      const generation = eodCacheGeneration;
      const revision = eodRequestRevisions.get(key) ?? 0;
      const cached = forceReload ? undefined : eodIpcCache.get(key);
      if (cached) {
        eodIpcCache.delete(key);
        eodIpcCache.set(key, cached);
        return cached;
      }
      const inFlight = forceReload ? undefined : eodInFlightRequests.get(key);
      if (inFlight) {
        return inFlight;
      }
      const requestPromise = requestEodData(backendInput)
        .then((result) => {
          if (generation !== eodCacheGeneration || revision !== (eodRequestRevisions.get(key) ?? 0)) {
            throw new ChartDataRequestSupersededError();
          }
          if (eodIpcCache.size >= MAX_EOD_IPC_CACHE_ENTRIES) {
            const oldestKey = eodIpcCache.keys().next().value;
            if (oldestKey !== undefined) {
              eodIpcCache.delete(oldestKey);
            }
          }
          eodIpcCache.set(key, result);
          return result;
        })
        .finally(() => {
          if (eodInFlightRequests.get(key) === requestPromise) {
            eodInFlightRequests.delete(key);
          }
        });
      eodInFlightRequests.set(key, requestPromise);
      return requestPromise;
    },
    getIntradayHistory: async (input: IntradayHistoryInput) => {
      // IEOD-01 I5: a read of one bounded page. The backend refuses a field it
      // does not know, so only the fields of the contract are sent.
      const { version, symbol, exchange, timeFrame, fromUs, toUs, limit, before, renko } = input;
      if (!Number.isSafeInteger(fromUs) || !Number.isSafeInteger(toUs)) {
        throw new Error('Intraday history times must be whole microseconds.');
      }
      const backendInput = {
        version, symbol, exchange, timeFrame, fromUs, toUs, limit,
        ...(before !== undefined ? { before } : {}),
        ...(renko !== undefined ? { renko } : {}),
      };
      return decodeIntradayHistory(
        await tauriInvoke<ArrayBuffer>('get_intraday_history_raw', { input: backendInput }),
      );
    },
    getLiveDayBar: async (input) => tauriInvoke<LiveDayBar | null>('get_live_day_bar', { input }),
    getLiveChartBars: async (input) => {
      const bytes = await tauriInvoke<ArrayBuffer>('get_live_chart_bars_raw', { input });
      return bytes instanceof ArrayBuffer && bytes.byteLength === 0 ? null : decodeIntradayHistory(bytes);
    },
    getIntradayCoverage: async (input: IntradayCoverageInput) => {
      // IEOD-01 I6: only the fields of the contract are sent.
      const { version, symbol, exchange } = input;
      return tauriInvoke<IntradayCoverage>('get_intraday_coverage', {
        input: { version, symbol, exchange },
      });
    },
    getIntradaySettings: async (input: IntradaySettingsInput) => {
      // IEOD-01 I6: only the fields of the contract are sent. A read writes nothing.
      return tauriInvoke<IntradaySettingsResult>('get_intraday_settings', {
        input: { version: input.version, exchange: input.exchange ?? null },
      });
    },
    getIntradayPriceStep: async (input: IntradayPriceStepInput) => {
      // IEOD-01 I8: only the fields of the contract are sent. A read writes nothing.
      const { version, exchange, symbol } = input;
      return tauriInvoke<IntradayPriceStepResult>('get_intraday_price_step', {
        input: { version, exchange, symbol },
      });
    },
    saveIntradayPriceStep: async (input: SaveIntradayPriceStepInput) => {
      // IEOD-01 I8: the step crosses as text, so it stays exact. Null removes it.
      const { version, exchange, symbol } = input;
      return tauriInvoke<IntradayPriceStepResult>('save_intraday_price_step', {
        input: { version, exchange, symbol, priceStep: input.priceStep ?? null },
      });
    },
    // IEOD-01 maintenance: only the fields of each contract are sent, since
    // the backend refuses a field it does not know.
    getIntradaySpikeFilter: async (input: IntradayMaintenanceInput) =>
      tauriInvoke<IntradaySpikeFilterResult>('get_intraday_spike_filter', { input: { version: input.version } }),
    saveIntradaySpikeFilter: async (input: SaveIntradaySpikeFilterInput) =>
      tauriInvoke<IntradayBarRebuildResult>('save_intraday_spike_filter', {
        input: { version: input.version, setting: input.setting },
      }),
    rebuildIntradayBars: async (input: IntradayMaintenanceInput) =>
      tauriInvoke<IntradayBarRebuildResult>('rebuild_intraday_bars', { input: { version: input.version } }),
    getIntradayStoredData: async (input: IntradayStoredDataInput) =>
      tauriInvoke<IntradayStoredData>('get_intraday_stored_data', {
        input: { version: input.version, exchange: input.exchange, symbol: input.symbol },
      }),
    deleteIntradayData: async (input: DeleteIntradayDataInput) =>
      // A delete cannot be undone: the symbol typed again goes with the request.
      tauriInvoke<DeleteIntradayDataResult>('delete_intraday_data', {
        input: {
          version: input.version,
          exchange: input.exchange,
          symbol: input.symbol,
          confirmSymbol: input.confirmSymbol,
        },
      }),
    // Phase 9: the live feed. Only the fields of each contract are sent.
    getLiveFeed: async (input: LiveFeedInput) =>
      tauriInvoke<LiveFeedOverview>('get_live_feed', { input: { version: input.version } }),
    startLiveReplay: async (input: StartLiveReplayInput) => {
      const { version, exchange, symbols, day, speed, saveAsExchange } = input;
      return tauriInvoke<LiveFeedOverview>('start_live_replay', {
        input: { version, exchange, symbols, day, speed, saveAsExchange },
      });
    },
    stopLiveFeed: async (input: LiveFeedInput) =>
      tauriInvoke<LiveFeedOverview>('stop_live_feed', { input: { version: input.version } }),
    saveWaitingLiveTicks: async (input: LiveFeedInput) =>
      tauriInvoke<SaveWaitingTicksResult>('save_waiting_live_ticks', { input: { version: input.version } }),
    // Broker section, step 3.
    getBrokers: async () => tauriInvoke<BrokerOverview>('get_brokers'),
    pickBrokerFolder: async () => tauriInvoke<BrokerReview | null>('pick_broker_folder'),
    approveBroker: async (fingerprint: string) => tauriInvoke<void>('approve_broker', { input: { fingerprint } }),
    removeBroker: async (id: string) => tauriInvoke<void>('remove_broker', { input: { id } }),
    startBrokerLogin: async (id: string) => tauriInvoke<BrokerLoginAnswer>('start_broker_login', { input: { id } }),
    answerBrokerLogin: async (login: number, values: Record<string, string>) =>
      tauriInvoke<BrokerLoginAnswer>('answer_broker_login', { input: { login, values } }),
    waitForBrokerBrowser: async (login: number) =>
      tauriInvoke<BrokerLoginAnswer>('wait_for_broker_browser', { input: { login } }),
    endBrokerLogin: async (login: number | null) => tauriInvoke<void>('end_broker_login', { input: { login } }),
    logOutBroker: async (id: string) => tauriInvoke<BrokerLogOut>('log_out_broker', { input: { id } }),
    forgetBrokerLogin: async (id: string) => tauriInvoke<void>('forget_broker_login', { input: { id } }),
    // Broker section, step 4.
    getDataSource: async () => tauriInvoke<DataSourceOverview>('get_data_source'),
    setDataSource: async (input: SetDataSourceInput) => tauriInvoke<DataSourceOverview>('set_data_source', { input }),
    connectDataSource: async (databasePath: string) =>
      tauriInvoke<LiveFeedOverview>('connect_data_source', { input: { databasePath } }),
    renewLiveSymbols: async (databasePath: string, linksChanged: boolean) =>
      tauriInvoke<boolean>('renew_live_symbols', { input: { databasePath, linksChanged } }),
    loadPastPrices: async (input) => tauriInvoke<boolean>('load_past_prices', { input }),
    saveAllPricesToday: async (databasePath: string) =>
      tauriInvoke<void>('save_all_prices_today', { input: { databasePath } }),
    setSavingHours: async (input: SetSavingHoursInput) => tauriInvoke<DataSourceOverview>('set_saving_hours', { input }),
    setDatabaseTimeZone: async (databasePath: string, utcOffsetMinutes: number) =>
      tauriInvoke<string | null>('set_database_time_zone', { input: { databasePath, utcOffsetMinutes } }),
    getSymbolManager: async () => tauriInvoke<SymbolManagerOverview>('get_symbol_manager'),
    loadBrokerSymbols: async (databasePath: string) =>
      tauriInvoke<SymbolManagerOverview>('load_broker_symbols', { input: { databasePath } }),
    searchBrokerSymbols: async (input: SearchBrokerSymbolsInput) =>
      tauriInvoke<FoundBrokerSymbols>('search_broker_symbols', { input }),
    addBrokerSymbols: async (input: AddBrokerSymbolsInput) =>
      tauriInvoke<AddedBrokerSymbols>('add_broker_symbols', { input }),
    decideBrokerSymbol: async (input: DecideBrokerSymbolInput) =>
      tauriInvoke<SymbolManagerOverview>('decide_broker_symbol', { input }),
    getSymbolDeletePreview: async (input) =>
      tauriInvoke<SymbolDeletePreview>('get_symbol_delete_preview', { input }),
    deleteDatabaseSymbol: async (input) => tauriInvoke<void>('delete_database_symbol', { input }),
    getLiveSymbolPrices: async () => tauriInvoke<LiveSymbolPrice[]>('get_live_symbol_prices'),
    disconnectBroker: async () => tauriInvoke<void>('disconnect_broker'),
    // Scanner phases 7 and 10. Only the fields of the contract are sent.
    runIntradayScan: async (input: IntradayScanInput) =>
      tauriInvoke<IntradayScanReport>('run_intraday_scan', {
        input: {
          ...intradayScanRulesForBridge(input),
          ...(input.targets ? { targets: input.targets.map(({ exchange, symbol }) => ({ exchange, symbol })) } : {}),
          ...(input.withinBars === undefined ? {} : { withinBars: input.withinBars }),
        },
      }),
    cancelIntradayScan: async () => tauriInvoke<StopIntradayScanResult>('cancel_intraday_scan'),
    // A live scan covers the feed's symbols and the whole day, so neither is sent.
    startLiveScan: async (input: IntradayScanInput) =>
      tauriInvoke<void>('start_live_scan', { input: intradayScanRulesForBridge(input) }),
    stopLiveScan: async () => tauriInvoke<StopIntradayScanResult>('stop_live_scan'),
    saveIntradaySettings: async (input: SaveIntradaySettingsInput) => {
      // IEOD-01 I6: the backend refuses a field it does not know.
      return tauriInvoke<SaveIntradaySettingsResult>('save_intraday_settings', {
        input: {
          version: input.version,
          exchange: input.exchange ?? null,
          settings: input.settings ? intradaySettingsValuesForBridge(input.settings) : null,
        },
      });
    },
    previewIntradayCsv: async (input: IntradayCsvPreviewInput) => {
      // IEOD-01 import dialog. The backend refuses a field it does not know,
      // so only the fields of the contract are sent. A preview writes nothing.
      const { version, kind, filePath, symbol, fileUtcOffsetMinutes, sizeDecimals } = input;
      return tauriInvoke<IntradayCsvPreviewResult>('preview_intraday_csv', {
        input: {
          version, kind, filePath, fileUtcOffsetMinutes, sizeDecimals,
          ...(symbol !== undefined ? { symbol } : {}),
        },
      });
    },
    importIntradayCsv: async (input: IntradayCsvImportInput) => {
      const {
        version, kind, filePath, exchange, symbol, fileUtcOffsetMinutes, sizeDecimals,
        sameTime, sparseMinutesConfirmed,
      } = input;
      return tauriInvoke<IntradayCsvImportResult>('import_intraday_csv', {
        input: {
          version, kind, filePath, exchange, fileUtcOffsetMinutes, sizeDecimals,
          ...(symbol !== undefined ? { symbol } : {}),
          ...(sameTime !== undefined ? { sameTime } : {}),
          ...(sparseMinutesConfirmed !== undefined ? { sparseMinutesConfirmed } : {}),
        },
      });
    },
    cancelIntradayCsvImport: async () => {
      return tauriInvoke<{ cancelled: boolean }>('cancel_intraday_csv_import');
    },
    inspectImportFiles: async (input: ImportInspectInput) => {
      // One import screen, phase N1. Only the fields of the contract are sent.
      // The backend reads the start of each file and writes nothing.
      const { version, filePaths } = input;
      return tauriInvoke<ImportInspectResult>('inspect_import_files', {
        input: { version, filePaths: [...filePaths] },
      });
    },
    getLatestCloses: async (input) => {
      return tauriInvoke('get_latest_closes', { input });
    },
    getDailyMarketSnapshot: async (input: DailyMarketSnapshotInput) => {
      return tauriInvoke<DailyMarketSnapshotResult>('get_daily_market_snapshot', { input });
    },
    cancelDailyMarketSnapshot: async (input: CancelDailyMarketSnapshotInput) => {
      return tauriInvoke<CancelDailyMarketSnapshotResult>('cancel_daily_market_snapshot', { input });
    },
    getMarketMoversSummary: async (input: MarketMoversSummaryInput) => {
      return tauriInvoke<MarketMoversSummaryResult>('get_market_movers_summary', { input });
    },
    cancelMarketMoversSummary: async (input: CancelMarketMoversSummaryInput) => {
      return tauriInvoke<CancelMarketMoversSummaryResult>('cancel_market_movers_summary', { input });
    },
    clearMarketMoversCache: async () => {
      await tauriInvoke<void>('clear_market_movers_cache');
    },
    listQuoteEditorSymbols: async (input) => {
      return tauriInvoke('list_quote_editor_symbols', { input });
    },
    listQuotes: async (input) => {
      return tauriInvoke('list_quotes', { input });
    },
    listQuotesRange: async (input) => {
      return tauriInvoke('list_quotes_range', { input });
    },
    listIntradayQuotesRange: async (input) => {
      return tauriInvoke('list_intraday_quotes_range', { input });
    },
    listQuotesByDate: async (input) => {
      return tauriInvoke('list_quotes_by_date', { input });
    },
    upsertQuote: async (input) => {
      return tauriInvoke('upsert_quote', { input });
    },
    batchMutateQuotes: async (input) => {
      return tauriInvoke('batch_mutate_quotes', { input });
    },
    batchMutateIntradayQuotes: async (input) => {
      return tauriInvoke('batch_mutate_intraday_quotes', { input });
    },
    exportQuotes: async (input) => {
      return tauriInvoke('export_quotes', { input });
    },
    cancelQuoteExport: async (jobId) => {
      return tauriInvoke('cancel_quote_export', { jobId });
    },
    pickQuoteExportTarget: async (input) => {
      return tauriInvoke('pick_quote_export_target', { input });
    },
    scanQuoteAnomalies: async (input) => {
      return tauriInvoke('scan_quote_anomalies', { input });
    },
    deleteQuote: async (input) => {
      return tauriInvoke('delete_quote', { input });
    },
    deleteQuoteRange: async (input) => {
      return tauriInvoke('delete_quote_range', { input });
    },
    deleteQuoteDate: async (input) => {
      return tauriInvoke('delete_quote_date', { input });
    },
    mergeSymbols: async (input) => {
      return tauriInvoke('merge_symbols', { input });
    },
    applyCorporateAction: async (input) => {
      return tauriInvoke('apply_corporate_action', { input });
    },
    previewNseHistoricalIdentityArchive: async (input) => {
      return tauriInvoke('preview_nse_historical_identity_archive', { input });
    },
    applyNseHistoricalIdentityArchive: async (input, onProgress) => {
      const operationId = crypto.randomUUID();
      let unlisten: (() => void) | undefined;
      try {
        if (onProgress) {
          const { listen } = await getTauriEvent();
          unlisten = await listen<{ operationId: string; progress: IdentityApplyProgress }>('identity:historical-progress', event => {
            if (event.payload.operationId === operationId) onProgress(event.payload.progress);
          });
        }
        return await tauriInvoke('apply_nse_historical_identity_archive', { input, operationId, expectedDatabasePath: input.expectedDatabasePath });
      } finally { try { unlisten?.(); } catch { /* Do not mask a committed Apply. */ } }
    },
    listNseHistoricalIdentityApplyHistory: async () => tauriInvoke('list_nse_historical_identity_apply_history'),
    getNseHistoricalIdentityApplyReport: async (runId) => tauriInvoke('get_nse_historical_identity_apply_report', { runId }),
    downloadNseDelistedWorkbook: async () => {
      return tauriInvoke('download_nse_delisted_workbook');
    },
    downloadNseCurrentUniverseMaster: async () => {
      return tauriInvoke('download_nse_current_universe_master');
    },
    previewNseCurrentUniverseSync: async (input) => {
      return tauriInvoke('preview_nse_current_universe_sync', { input });
    },
    applyNseCurrentUniverseSync: async (input, onProgress) => {
      const operationId = crypto.randomUUID();
      let unlisten: (() => void) | undefined;
      try {
        if (onProgress) {
          const { listen } = await getTauriEvent();
          unlisten = await listen<{ operationId: string; progress: IdentityApplyProgress }>('identity:apply-progress', event => {
            if (event.payload.operationId === operationId) onProgress(event.payload.progress);
          });
        }
        return await tauriInvoke('apply_nse_current_universe_sync', { input, operationId, expectedDatabasePath: input.expectedDatabasePath });
      } finally {
        // Listener cleanup must not turn a committed result into an apply error.
        try { unlisten?.(); } catch { /* Best-effort event cleanup. */ }
      }
    },
    listNseIdentityApplyHistory: async () => tauriInvoke('list_nse_identity_apply_history'),
    downloadBseCurrentUniverseMaster: async () => {
      return tauriInvoke('download_bse_current_universe_master');
    },
    previewBseCurrentUniverseSync: async (input) => {
      return tauriInvoke('preview_bse_current_universe_sync', { input });
    },
    applyBseCurrentUniverseSync: async (input, onProgress) => {
      const operationId = crypto.randomUUID();
      let unlisten: (() => void) | undefined;
      try {
        if (onProgress) {
          const { listen } = await getTauriEvent();
          unlisten = await listen<{ operationId: string; progress: IdentityApplyProgress }>('identity:apply-progress', event => {
            if (event.payload.operationId === operationId) onProgress(event.payload.progress);
          });
        }
        return await tauriInvoke('apply_bse_current_universe_sync', { input, operationId });
      } finally { try { unlisten?.(); } catch { /* Preserve a committed result. */ } }
    },
    listBseIdentityApplyHistory: async () => tauriInvoke('list_bse_identity_apply_history'),
    refreshBseNameHistory: async () => tauriInvoke('refresh_bse_name_history'),
    previewBseNameHistory: async input => tauriInvoke('preview_bse_name_history', { input }),
    applyBseNameHistory: async (input, onProgress) => {
      const operationId = crypto.randomUUID();
      let unlisten: (() => void) | undefined;
      try {
        if (onProgress) {
          const { listen } = await getTauriEvent();
          unlisten = await listen<{ operationId: string; progress: IdentityApplyProgress }>('identity:apply-progress', event => {
            if (event.payload.operationId === operationId) onProgress(event.payload.progress);
          });
        }
        return await tauriInvoke('apply_bse_name_history', { input, operationId });
      } finally { try { unlisten?.(); } catch { /* Preserve the committed result. */ } }
    },
    listBseNameHistoryRuns: async () => tauriInvoke('list_bse_name_history_runs'),
    getBseNameHistoryReport: async runId => tauriInvoke('get_bse_name_history_report', { runId }),
    assessIdentityOfficialSourceHealth: async () => {
      return tauriInvoke('assess_identity_official_source_health');
    },
    getOfficialSourceConfigurationAuthority: async () => {
      return tauriInvoke('get_official_source_configuration_authority');
    },
    saveOfficialSourceUrlsReviewed: async (input) => {
      return tauriInvoke('save_official_source_urls_reviewed', { input });
    },
    findOfficialSourceReplacementCandidates: async (input) => {
      return tauriInvoke('find_official_source_replacement_candidates', { input });
    },
    recordOfficialSourceCandidateDecision: async (input) => {
      return tauriInvoke('record_official_source_candidate_decision', { input });
    },
    promoteOfficialSourceCandidateReviewed: async (input) => {
      return tauriInvoke('promote_official_source_candidate_reviewed', { input });
    },
    createOfficialSourceRollbackReview: async (input) => {
      return tauriInvoke('create_official_source_rollback_review', { input });
    },
    applyOfficialSourceRollbackReviewed: async (input) => {
      return tauriInvoke('apply_official_source_rollback_reviewed', { input });
    },
    retryOfficialSourcePostHealth: async (input) => {
      return tauriInvoke('retry_official_source_post_health', { input });
    },
    listOfficialSourceHistory: async (input) => {
      return tauriInvoke('list_official_source_history', { input });
    },
    importCorporateActionsCsv: async (input) => {
      return tauriInvoke('import_corporate_actions_csv', { input });
    },
    fetchOfficialCorporateActions: async (input) => {
      return tauriInvoke('fetch_official_corporate_actions', { input });
    },
    readCorporateActionFetchCoverage: async (input) => {
      return tauriInvoke('read_corporate_action_fetch_coverage', { input });
    },
    cancelOfficialCorporateActionFetch: async () => {
      return tauriInvoke('cancel_official_corporate_action_fetch');
    },
    backfillHistoricalCapitalActionsForSymbol: async (input) => {
      return tauriInvoke('backfill_historical_capital_actions_for_symbol', { input });
    },
    backfillHistoricalCapitalActionsBatch: async (input) => {
      return tauriInvoke('backfill_historical_capital_actions_batch', { input });
    },
    listHistoricalCapitalActionBackfillRuns: async (input) => {
      return tauriInvoke('list_historical_capital_action_backfill_runs', { input: input ?? null });
    },
    listHistoricalCapitalActionSparseCandidates: async (input) => {
      return tauriInvoke('list_historical_capital_action_sparse_candidates', { input: input ?? null });
    },
    listHistoricalCapitalActionAliasCandidates: async (input) => {
      return tauriInvoke('list_historical_capital_action_alias_candidates', { input: input ?? null });
    },
    listHistoricalCapitalActionMajorLiquidCandidates: async (input) => {
      return tauriInvoke('list_historical_capital_action_major_liquid_candidates', { input: input ?? null });
    },
    listCorporateActionImports: async (input) => {
      return tauriInvoke('list_corporate_action_imports', { input: input ?? null });
    },
    getCorporateActionImportsByIds: async (input) => {
      return tauriInvoke('get_corporate_action_imports_by_ids', { input });
    },
    planCorporateActionValidation: async (input) => {
      return tauriInvoke('plan_corporate_action_validation', { input });
    },
    recordCorporateActionValidationCheckpoints: async (input) => {
      return tauriInvoke('record_corporate_action_validation_checkpoints', { input: { ...input, fullRecheck: false } });
    },
    previewCorporateActionOfficialTerms: async (input) => {
      return tauriInvoke('preview_corporate_action_official_terms', { input });
    },
    previewCorporateActionRightsTerms: async (input) => {
      return tauriInvoke('preview_corporate_action_rights_terms', { input });
    },
    saveCorporateActionRightsTerms: async (input) => {
      return tauriInvoke('save_corporate_action_rights_terms', { input });
    },
    undoCorporateActionRightsTerms: async (input) => {
      return tauriInvoke('undo_corporate_action_rights_terms', { input });
    },
    setCorporateActionRightsAside: async (input) => {
      return tauriInvoke('set_corporate_action_rights_aside', { input });
    },
    previewCorporateActionMixedHistory: async (input) => {
      return tauriInvoke('preview_corporate_action_mixed_history', { input });
    },
    applyCorporateActionMixedHistoryMap: async (input) => {
      return tauriInvoke('apply_corporate_action_mixed_history_map', { input });
    },
    removeCorporateActionMixedHistoryMap: async (input) => {
      return tauriInvoke('remove_corporate_action_mixed_history_map', { input });
    },
    refreshCorporateActionImportClassifications: async (input) => {
      return tauriInvoke('refresh_corporate_action_import_classifications', { input });
    },
    syncCorporateActionInformationalClosures: async (input) => {
      return tauriInvoke('sync_corporate_action_informational_closures', { input });
    },
    reopenCorporateActionInformationalClosure: async (input) => {
      return tauriInvoke('reopen_corporate_action_informational_closure', { input });
    },
    listCorporateActionEventIdentities: async (input) => {
      return tauriInvoke('list_corporate_action_event_identities', { input });
    },
    previewSplitBonusReconciliation: async (input) => {
      return tauriInvoke('preview_split_bonus_reconciliation', { input });
    },
    previewCorporateActionHistory: async (expectedDatabasePath) => {
      return tauriInvoke('preview_corporate_action_history', { expectedDatabasePath });
    },
    previewCorporateActionRepairs: async (input) => {
      return tauriInvoke('preview_corporate_action_repairs', { input });
    },
    approveCorporateActionImport: async (input) => {
      return tauriInvoke('approve_corporate_action_import', { input });
    },
    approveCorporateActionImportWithIsinMismatch: async (input) => {
      return tauriInvoke('approve_corporate_action_import_with_isin_mismatch', { input });
    },
    approveCorporateActionImportWithPriceValidationException: async (input) => {
      return tauriInvoke('approve_corporate_action_import_with_price_validation_exception', { input });
    },
    approveCorporateActionImports: async (input) => {
      return tauriInvoke('approve_corporate_action_imports', { input });
    },
    previewCorporateActionRevocation: async (input) => {
      return tauriInvoke('preview_corporate_action_revocation', { input });
    },
    revokeCorporateActionApproval: async (input) => {
      return tauriInvoke('revoke_corporate_action_approval', { input });
    },
    autoApproveCorporateActionImports: async (input) => {
      return tauriInvoke('auto_approve_corporate_action_imports', { input });
    },
    evaluateSimpleCashDividendPreparedScope: async (input) => {
      return tauriInvoke('evaluate_simple_cash_dividend_prepared_scope', { input });
    },
    executeSimpleCashDividendWriteStage: async (input) => {
      return tauriInvoke('execute_simple_cash_dividend_write_stage', { input });
    },
    saveCorporateActionValidationReport: async (input) => {
      return tauriInvoke('save_corporate_action_validation_report', { input });
    },
    listCorporateActionActivityRuns: async (input) => {
      return tauriInvoke('list_corporate_action_activity_runs', { input: input ?? null });
    },
    listCorporateActionValidationReportItems: async (input) => {
      return tauriInvoke('list_corporate_action_validation_report_items', { input });
    },
    approveRecommendedCorporateActionIsinMismatches: async (input) => {
      return tauriInvoke('approve_recommended_corporate_action_isin_mismatches', { input });
    },
    recheckCorporateActionImports: async (input) => {
      return tauriInvoke('recheck_corporate_action_imports', { input });
    },
    listCorporateActionImportResolutionHints: async (input) => {
      return tauriInvoke('list_corporate_action_import_resolution_hints', { input });
    },
    listCorporateActionImportResolutionSuggestions: async (input) => {
      return tauriInvoke('list_corporate_action_import_resolution_suggestions', { input });
    },
    quickResolveCorporateActionImport: async (input) => {
      return tauriInvoke('quick_resolve_corporate_action_import', { input });
    },
    resolveCorporateActionImport: async (input) => {
      return tauriInvoke('resolve_corporate_action_import', { input });
    },
    runCorporateActionScan: async (input) => {
      return tauriInvoke('run_corporate_action_scan', { input: input ?? null });
    },
    listCorporateActionScanResults: async (input) => {
      return tauriInvoke('list_corporate_action_scan_results', { input: input ?? null });
    },
    getWatchlists: async () => {
      return tauriInvoke<Watchlist[]>('get_watchlists');
    },
    createWatchlist: async (input) => {
      return tauriInvoke<Watchlist>('create_watchlist', { input });
    },
    renameWatchlist: async (input) => {
      return tauriInvoke<Watchlist>('rename_watchlist', { input });
    },
    deleteWatchlist: async (input) => {
      return tauriInvoke<{ success: boolean }>('delete_watchlist', { input });
    },
    addToWatchlist: async (input) => {
      return tauriInvoke<{ success: boolean }>('add_to_watchlist', { input });
    },
    removeFromWatchlist: async (input) => {
      return tauriInvoke<{ success: boolean }>('remove_from_watchlist', { input });
    },
    applyOfficialWatchlistUpdate: async (input) => {
      return tauriInvoke<{ success: boolean }>('apply_official_watchlist_update', { input });
    },
    replaceSourceLinkedWatchlist: async (input) => {
      return tauriInvoke<{ success: boolean }>('replace_source_linked_watchlist', { input });
    },
    fetchOfficialWatchlistSource: async (input) => {
      return tauriInvoke<string>('fetch_official_watchlist_source', { input });
    },
    pickCsvFiles: async () => {
      return tauriInvoke<string[]>('pick_csv_files');
    },
    previewCsv: async (filePath: string) => {
      return tauriInvoke('preview_csv', { filePath });
    },
    importCsv: async (input) => {
      return tauriInvoke('import_csv', { input });
    },
    previewNiftyHistory: async (input) => tauriInvoke('preview_nifty_history', { input }),
    applyNiftyHistory: async (input) => tauriInvoke('apply_nifty_history', { input }),
    getLatestManualImportRecovery: async () => {
      return tauriInvoke('get_latest_manual_import_recovery');
    },
    listManualImportRecoveryHistory: async () => {
      return tauriInvoke('list_manual_import_recovery_history');
    },
    undoManualImportRecovery: async (input) => {
      return tauriInvoke('undo_manual_import_recovery', { input });
    },
    downloadBhavcopy: async (date?: string) => {
      return tauriInvoke('download_bhavcopy', date ? { date } : undefined);
    },
    downloadBhavcopyBatch: async (config) => {
      return tauriInvoke('download_bhavcopy_batch', { config });
    },
    runTrackedBhavcopyBatch: async (config, runId, onStarted) => {
      const { Channel } = await getTauriCore();
      const started = new Channel<null>(onStarted);
      return tauriInvoke('run_tracked_bhavcopy_batch', { config, runId, started });
    },
    cancelBhavcopyBatch: async (runId) => {
      return tauriInvoke('cancel_bhavcopy_batch', { runId });
    },
    downloadBsePriceHistory: async (input) => {
      return tauriInvoke('download_bse_price_history', { input });
    },
    cancelBsePriceHistoryDownload: async () => {
      return tauriInvoke('cancel_bse_price_history_download');
    },
    getBhavcopySettings: async () => {
      return tauriInvoke('get_bhavcopy_settings');
    },
    saveBhavcopySettings: async (settings) => {
      return tauriInvoke('save_bhavcopy_settings', { settings });
    },
    getBhavcopyDefaultTemplates: async () => {
      return tauriInvoke('get_bhavcopy_default_templates');
    },
    listMarketHolidays: async () => {
      return tauriInvoke('list_market_holidays');
    },
    listOfficialExchangeHolidaySnapshots: async (year: number) => {
      return tauriInvoke('list_official_exchange_holiday_snapshots', { year });
    },
    listOfficialExchangeHolidays: async (year: number) => {
      return tauriInvoke('list_official_exchange_holidays', { year });
    },
    getHolidayCalendarView: async (year: number) => {
      return tauriInvoke('get_holiday_calendar_view', { year });
    },
    previewOfficialHolidayCsv: async (csvText: string) => {
      return tauriInvoke('preview_official_holiday_csv', { csvText });
    },
    applyOfficialHolidayCsv: async (csvText: string, sha256: string) => {
      return tauriInvoke('apply_official_holiday_csv', { csvText, sha256 });
    },
    listHolidaySourceRegistry: async (year?: number) => {
      return tauriInvoke('list_holiday_source_registry', { year: year ?? null });
    },
    upsertHolidaySourceUrl: async (input) => {
      return tauriInvoke('upsert_holiday_source_url', {
        exchange: input.exchange,
        year: input.year,
        url: input.url,
        requiredFragments: input.requiredFragments ?? null,
        operatorNote: input.operatorNote ?? null,
      });
    },
    previewOfficialExchangeHolidays: async (year: number) => {
      return tauriInvoke('preview_official_exchange_holidays', { year });
    },
    applyOfficialExchangeHolidays: async (token: string, exchanges: string[]) => {
      return tauriInvoke('apply_official_exchange_holidays', { token, exchanges });
    },
    addMarketHoliday: async (date: string, name: string) => {
      return tauriInvoke('add_market_holiday', { date, name });
    },
    deleteMarketHoliday: async (id: number) => {
      return tauriInvoke('delete_market_holiday', { id });
    },
    getSavedLayouts: async () => {
      return tauriInvoke<Array<{ name: string; timestamp: string }>>('get_saved_layouts');
    },
    saveLayout: async (name: string, layoutData: string) => {
      return tauriInvoke<{ success: boolean }>('save_layout', { input: { name, layoutData } });
    },
    loadLayout: async (name: string) => {
      return tauriInvoke<string | null>('load_layout', { input: { name } });
    },
    deleteLayout: async (name: string) => {
      return tauriInvoke<{ success: boolean }>('delete_layout', { input: { name } });
    },
    getSetting: async (key: string) => {
      return tauriInvoke<string | null>('get_setting', { input: { key } });
    },
    setSetting: async (input) => {
      return tauriInvoke<{ success: boolean }>('set_setting', { input });
    },
    validateBinaryParity: async (input) => {
      return tauriInvoke('validate_binary_parity', input as unknown as Record<string, unknown>);
    },
    previewLegacyDuplicateDateRepair: async () => {
      return tauriInvoke('preview_legacy_duplicate_date_repair');
    },
    applyLegacyDuplicateDateRepair: async (input) => {
      return tauriInvoke('apply_legacy_duplicate_date_repair', { input });
    },
    getAdjustedEodStatus: async () => {
      return tauriInvoke('get_adjusted_eod_status');
    },
    syncAdjustedEodStore: async () => {
      return tauriInvoke('sync_adjusted_eod_store');
    },
    rebuildAdjustedEodStore: async () => {
      return tauriInvoke('rebuild_adjusted_eod_store');
    },
    retryAdjustedEodRefresh: async (targets) => {
      return tauriInvoke('retry_adjusted_eod_refresh', { targets: targets ?? null });
    },
    getAdjustedEodCoverage: async (exchange, symbol) => {
      return tauriInvoke('get_adjusted_eod_coverage', { exchange, symbol });
    },
    onMenuCommand: (callback) => {
      let unlisten: (() => void) | null = null;
      let disposed = false;

      void getTauriEvent()
        .then(({ listen }) =>
          listen<TauriEvent<{ command: string; payload?: unknown }> | { command: string; payload?: unknown }>(
            'menu:command',
            (event) => {
              const payload = parseEventPayload<{ command: string; payload?: unknown }>(event);
              callback(payload.command, payload.payload);
            },
          ),
        )
        .then((nextUnlisten) => {
          if (disposed) {
            nextUnlisten();
            return;
          }
          unlisten = nextUnlisten;
        })
        .catch(() => {
          // Leave an inert unsubscribe when listener setup fails.
        });

      return () => {
        disposed = true;
        if (unlisten) {
          unlisten();
          unlisten = null;
        }
      };
    },
    onImportProgress: (callback) => {
      let unlisten: (() => void) | null = null;
      let disposed = false;

      void getTauriEvent()
        .then(({ listen }) =>
          listen<TauriEvent<ProgressEventPayload> | ProgressEventPayload>('import:progress', (event) => {
            const payload = parseEventPayload<ProgressEventPayload>(event);
            callback(payload.progress ?? 0, payload.message ?? '');
          }),
        )
        .then((nextUnlisten) => {
          if (disposed) {
            nextUnlisten();
            return;
          }
          unlisten = nextUnlisten;
        })
        .catch(() => {
          // Leave an inert unsubscribe when listener setup fails.
        });

      return () => {
        disposed = true;
        if (unlisten) {
          unlisten();
          unlisten = null;
        }
      };
    },
    onQuoteDeleteProgress: (callback) => {
      let unlisten: (() => void) | null = null;
      let disposed = false;

      void getTauriEvent()
        .then(({ listen }) =>
          listen<TauriEvent<QuoteDeleteProgressEvent> | QuoteDeleteProgressEvent>(
            'quote-delete:progress',
            (event) => {
              callback(parseEventPayload<QuoteDeleteProgressEvent>(event));
            },
          ),
        )
        .then((nextUnlisten) => {
          if (disposed) {
            nextUnlisten();
            return;
          }
          unlisten = nextUnlisten;
        })
        .catch(() => {
          // Leave an inert unsubscribe when listener setup fails.
        });

      return () => {
        disposed = true;
        if (unlisten) {
          unlisten();
          unlisten = null;
        }
      };
    },
    onCorporateActionProgress: (callback) => {
      let unlisten: (() => void) | null = null;
      let disposed = false;

      void getTauriEvent()
        .then(({ listen }) =>
          listen<TauriEvent<ProgressEventPayload> | ProgressEventPayload>(
            'corporate-actions:progress',
            (event) => {
              const payload = parseEventPayload<ProgressEventPayload>(event);
              callback(payload.progress ?? 0, payload.message ?? '');
            },
          ),
        )
        .then((nextUnlisten) => {
          if (disposed) {
            nextUnlisten();
            return;
          }
          unlisten = nextUnlisten;
        })
        .catch(() => {
          // Leave an inert unsubscribe when listener setup fails.
        });

      return () => {
        disposed = true;
        if (unlisten) {
          unlisten();
          unlisten = null;
        }
      };
    },
    onDownloadProgress: (callback) => {
      let unlisten: (() => void) | null = null;
      let disposed = false;

      void getTauriEvent()
        .then(({ listen }) =>
          listen<TauriEvent<ProgressEventPayload> | ProgressEventPayload>(
            'bhavcopy:progress',
            (event) => {
              const payload = parseEventPayload<ProgressEventPayload>(event);
              callback(payload.progress ?? 0, payload.message ?? '');
            },
          ),
        )
        .then((nextUnlisten) => {
          if (disposed) {
            nextUnlisten();
            return;
          }
          unlisten = nextUnlisten;
        })
        .catch(() => {
          // Leave an inert unsubscribe when listener setup fails.
        });

      return () => {
        disposed = true;
        if (unlisten) {
          unlisten();
          unlisten = null;
        }
      };
    },
    onDownloadResult: (callback) => {
      let unlisten: (() => void) | null = null;
      let disposed = false;

      void getTauriEvent()
        .then(({ listen }) =>
          listen<TauriEvent<unknown> | unknown>('bhavcopy:result', (event) => {
            const payload = parseEventPayload<unknown>(event);
            callback(payload as DownloadResult);
          }),
        )
        .then((nextUnlisten) => {
          if (disposed) {
            nextUnlisten();
            return;
          }
          unlisten = nextUnlisten;
        })
        .catch(() => {
          // Leave an inert unsubscribe when listener setup fails.
        });

      return () => {
        disposed = true;
        if (unlisten) {
          unlisten();
          unlisten = null;
        }
      };
    },
    onIntradayImportProgress: (callback) => {
      let unlisten: (() => void) | null = null;
      let disposed = false;

      void getTauriEvent()
        .then(({ listen }) =>
          listen<TauriEvent<IntradayCsvImportProgress> | IntradayCsvImportProgress>(
            'intraday-import:progress',
            (event) => {
              callback(parseEventPayload<IntradayCsvImportProgress>(event));
            },
          ),
        )
        .then((nextUnlisten) => {
          if (disposed) {
            nextUnlisten();
            return;
          }
          unlisten = nextUnlisten;
        })
        .catch(() => {
          // Leave an inert unsubscribe when listener setup fails.
        });

      return () => {
        disposed = true;
        if (unlisten) {
          unlisten();
          unlisten = null;
        }
      };
    },
    onDailyMarketSnapshotProgress: (callback) => {
      let unlisten: (() => void) | null = null;
      let disposed = false;

      void getTauriEvent()
        .then(({ listen }) =>
          listen<TauriEvent<DailyMarketSnapshotProgressEvent> | DailyMarketSnapshotProgressEvent>(
            'daily-market-snapshot:progress',
            (event) => {
              callback(parseEventPayload<DailyMarketSnapshotProgressEvent>(event));
            },
          ),
        )
        .then((nextUnlisten) => {
          if (disposed) {
            nextUnlisten();
            return;
          }
          unlisten = nextUnlisten;
        })
        .catch(() => {
          // Leave an inert unsubscribe when listener setup fails.
        });

      return () => {
        disposed = true;
        if (unlisten) {
          unlisten();
          unlisten = null;
        }
      };
    },
    onMarketMoversProgress: (callback) => {
      let unlisten: (() => void) | null = null;
      let disposed = false;

      void getTauriEvent()
        .then(({ listen }) =>
          listen<TauriEvent<MarketMoversProgressEvent> | MarketMoversProgressEvent>(
            'market-movers:progress',
            (event) => {
              callback(parseEventPayload<MarketMoversProgressEvent>(event));
            },
          ),
        )
        .then((nextUnlisten) => {
          if (disposed) {
            nextUnlisten();
            return;
          }
          unlisten = nextUnlisten;
        })
        .catch(() => {
          // Leave an inert unsubscribe when listener setup fails.
        });

      return () => {
        disposed = true;
        if (unlisten) {
          unlisten();
          unlisten = null;
        }
      };
    },
    onDnnResearchExportProgress: (callback) => {
      let unlisten: (() => void) | null = null;
      let disposed = false;

      void getTauriEvent()
        .then(({ listen }) =>
          listen<TauriEvent<DnnResearchDatasetExportProgressEvent> | DnnResearchDatasetExportProgressEvent>(
            'dnn-research-export:progress',
            (event) => {
              callback(parseEventPayload<DnnResearchDatasetExportProgressEvent>(event));
            },
          ),
        )
        .then((nextUnlisten) => {
          if (disposed) {
            nextUnlisten();
            return;
          }
          unlisten = nextUnlisten;
        })
        .catch(() => {
          // Leave an inert unsubscribe when listener setup fails.
        });

      return () => {
        disposed = true;
        if (unlisten) {
          unlisten();
          unlisten = null;
        }
      };
    },
    onQuoteExportProgress: (callback) => {
      let unlisten: (() => void) | null = null;
      let disposed = false;

      void getTauriEvent()
        .then(({ listen }) =>
          listen<TauriEvent<QuoteExportProgressEvent> | QuoteExportProgressEvent>(
            'quote-export:progress',
            (event) => {
              callback(parseEventPayload<QuoteExportProgressEvent>(event));
            },
          ),
        )
        .then((nextUnlisten) => {
          if (disposed) {
            nextUnlisten();
            return;
          }
          unlisten = nextUnlisten;
        })
        .catch(() => {
          // Leave an inert unsubscribe when listener setup fails.
        });

      return () => {
        disposed = true;
        if (unlisten) {
          unlisten();
          unlisten = null;
        }
      };
    },
    onLiveFeedStatus: (callback) => {
      let unlisten: (() => void) | null = null;
      let disposed = false;
      let saves = 0;

      void getTauriEvent()
        .then(({ listen }) =>
          listen<TauriEvent<LiveFeedStatus> | LiveFeedStatus>('live-feed:status', (event) => {
            const status = parseEventPayload<LiveFeedStatus>(event);
            // A save can build daily bars again, as an import does. A new
            // feed counts its saves from zero.
            if (status.saves > 0 && status.saves !== saves) invalidateTauriEodDataCache();
            saves = status.saves;
            callback(status);
          }),
        )
        .then((nextUnlisten) => {
          if (disposed) {
            nextUnlisten();
            return;
          }
          unlisten = nextUnlisten;
        })
        .catch(() => {
          // Leave an inert unsubscribe when listener setup fails.
        });

      return () => {
        disposed = true;
        if (unlisten) {
          unlisten();
          unlisten = null;
        }
      };
    },
    onPastPrices: (callback) => listenToBackend<PastPricesStatus>('past-prices:status', (status) => {
      // The daily bars of such a symbol are other ones now, as after an import.
      if (status.changed.length > 0) invalidateTauriEodDataCache();
      callback(status);
    }),
    onIntradayScanProgress: (callback) => listenToBackend<IntradayScanProgress>('intraday-scan:progress', callback),
    onLiveScanUpdate: (callback) => listenToBackend<LiveScanUpdate>('live-scan:update', callback),
    onLiveScanEnd: (callback) => listenToBackend<LiveScanEnd>('live-scan:end', callback),
    onAdjustedEodRefresh: (callback) => {
      let unlisten: (() => void) | null = null;
      let disposed = false;

      void getTauriEvent()
        .then(({ listen }) =>
          listen<TauriEvent<AdjustedEodRefreshEvent> | AdjustedEodRefreshEvent>(
            'adjusted-eod:refresh',
            (event) => callback(parseEventPayload<AdjustedEodRefreshEvent>(event)),
          ),
        )
        .then((nextUnlisten) => {
          if (disposed) {
            nextUnlisten();
            return;
          }
          unlisten = nextUnlisten;
        })
        .catch(() => {
          // Leave an inert unsubscribe when listener setup fails.
        });

      return () => {
        disposed = true;
        if (unlisten) {
          unlisten();
          unlisten = null;
        }
      };
    },
    onDatabaseChanged: (callback) => {
      let unlisten: (() => void) | null = null;
      let disposed = false;

      void getTauriEvent()
        .then(({ listen }) =>
          listen<TauriEvent<unknown> | unknown>('db:changed', (event) => {
            invalidateTauriEodDataCache();
            const payload = parseEventPayload<unknown>(event);
            callback(payload as AppSnapshot);
          }),
        )
        .then((nextUnlisten) => {
          if (disposed) {
            nextUnlisten();
            return;
          }
          unlisten = nextUnlisten;
        })
        .catch(() => {
          // Leave an inert unsubscribe when listener setup fails.
        });

      return () => {
        disposed = true;
        if (unlisten) {
          unlisten();
          unlisten = null;
        }
      };
    },
  };

  return tauriDesktopApi;
}
