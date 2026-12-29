import React, { useEffect, useMemo, useRef, useState } from 'react';
import { getLoadedScannerPriceBasis, resolveScannerOverlayPriceBasis } from '@/features/scanner/scannerChartPriceBasis';
import type { NativePriceBasis } from '@/features/scanner/nativeScanContract';
import { FloatingWindow } from '@/components/FloatingWindow';
import {
  DEFAULT_PATTERN_CARD_PAGE_SIZE,
  PatternCardPagination,
  PatternChartCardGrid,
  type PatternCardPageSize,
} from '@/components/PatternChartCardGrid';
import { PATTERN_QUICK_VIEW_WINDOW_ID, PatternQuickViewWindow } from '@/components/PatternQuickViewWindow';
import {
  ScannerWatchlistMenu,
  getEditableLocalWatchlists,
  isInstrumentInWatchlist,
} from '@/components/ScannerWatchlistMenu';
import {
  readAppSettings,
  readExchangeChoices,
  scannerExchange,
  subscribeAppSettingsChanges,
  updateAppSettings,
  writeAppSettings,
} from '@/features/app/appSettingsService';
import { findSavedPatternSet, SAVED_PATTERN_SET_ID_PREFIX, type SavedPatternSet } from '@/features/scanner/patternSets';
import {
  applyEodAlertTriggersToRules,
  appendEodAlertHistoryEvents,
  createEodAlertHistoryEvents,
  createPatternStageAlertRule,
  createScannerMatchAlertRule,
  EOD_ALERT_PATTERN_TRANSITIONS,
  evaluatePatternStageEodAlertRules,
  formatAlertCondition,
  formatAlertFrequency,
  formatAlertRuleName,
  formatPatternTransitionLabel,
  hasEnabledPatternStageAlertRule,
  type EodAlertHistoryEvent,
  type EodAlertPatternTransition,
  type EodAlertRule,
  type EodAlertTrigger,
} from '@/features/alerts/eodAlerts';
import {
  describeUncheckedAlert,
  findRulesOnUnreadSymbols,
  formatAlertScanCoverage,
  mergeAlertScanOutputs,
  noteAlertsOnUnreadSymbols,
  planAlertScan,
  selectCheckedAlertRules,
  type AlertScanPass,
} from '@/features/alerts/alertScanPlan';
import { getIndicatorCatalogItemByKind } from '@/indicators/catalog';
import { checkLineAlertsBeyondLookback } from '@/features/alerts/lineAlertHistory';
import {
  describeSkippedAlertDays,
  recordCheckedAlerts,
  type AlertCheckScope,
} from '@/features/alerts/alertCheckLog';
import {
  BUILT_DAILY_TITLE,
  describeScanData,
  describeSymbolCut,
  readBuiltDailySymbols,
  readScanSessions,
  type ExchangeSessions,
} from '@/features/scanner/scanSessions';
import { rankDailyMarketResults } from '@/plugins/scanner/dailyMarketScanners';
import { getActiveChartTab, useChartStore } from '@/store/chartStore';
import { timeframeToShowDailyResult } from '@/features/charts/intradayChartToolRules';
import { useUiStore } from '@/store/uiStore';
import { raiseOpenWindow, useWindowStore } from '@/store/windowStore';
import { getDesktopApi, type InstrumentKey, type Watchlist } from '@/platform';
import type { BuiltDailySymbol } from '@/types/desktop';
import { prepareScannerFormula } from '@/modules/formulaEngine/customFormulaEngine';
import { listApplicationScannerDefinitions } from '@/features/scanner/catalog';
import {
  DEFAULT_LOOKBACK_BARS,
  DEFAULT_MAX_SYMBOLS,
  DEFAULT_SCANNER_SEARCH_MODE,
  MIN_LOOKBACK_BARS,
  estimateHistoricalEndpointsForLookback,
  getLookbackPresetValue,
  isHistoricalSearchMode,
  parseLookbackBars,
  parseLookbackDraft,
  parseLookbackPresetSelection,
  parsePositiveInteger,
  resolveScannerSearchMode,
  resolveScannerTargets,
  type ScannerLookbackBars,
  type ScannerLookbackPresetValue,
  type ScannerSearchMode,
} from '@/features/scanner/scannerRunConfig';
import {
  CUSTOM_FORMULA_SCANNER_ID,
  FORMULA_LOOKBACK_MAX,
  FORMULA_TARGET_LIMIT,
  formulaScannerMarketDate,
  runCoreEodScannerBatch,
  runCustomFormulaScannerBatch,
  type FormulaScannerRunRequest,
} from '@/features/scanner/scannerRunner';
import { createScanDatabaseGuard } from '@/features/scanner/scanDatabaseGuard';
import {
  DAILY_SCAN_LOOKBACK_BARS,
  DAILY_SCAN_PATTERN_SET_OPTIONS,
  DAILY_SCAN_QUALITY_OPTIONS,
  DEFAULT_DAILY_SCAN_PATTERN_SET,
  DEFAULT_DAILY_SCAN_QUALITY,
  DEFAULT_PATTERN_CARD_SIZE,
  PATTERN_CARD_MIN_WIDTH,
  capDailyScanTargets,
  filterDailyScanResults,
  formatDailyScanSummary,
  formatDailyWholeExchangeLabel,
  listDailyScanUniverse,
  normalizeDailyScanPatternSet,
  normalizeDailyScanQuality,
  resolveDailyScanSelection,
  sortResultsForCards,
  type PatternCardSize,
} from '@/features/scanner/dailyScan';
import {
  cacheErrorsOfRun,
  formatPatternScanCacheStatus,
  mergeCachedAndFreshResults,
  planCachedPatternScan,
  storeScannedPatternResults,
} from '@/features/scanner/patternScanCache';
import { clearPatternScanCache } from '@/platform/patternScanCacheBridge';
import {
  BACKTEST_RUNNING_MESSAGE,
  canPrecheckNativeAlertRules,
  canRunAlertScanNatively,
  canRunNatively,
  describeNativeCapability,
  describeNativeUnsupportedScanners,
  formatAlertScanCompletionStatus,
  formatNativeScannerStatus,
  formatScannerCompletionStatus,
  formatTypeScriptFallbackProgress,
  runNativeOrTypeScriptScannerBatch,
} from '@/features/scanner/nativeScannerRun';
import { formatScoringCancelledStatus, patternStageAlertsWereChecked } from '@/features/scanner/scanCancel';
import {
  areScannerWorkspaceConfigsEqual,
  deleteScannerWorkspace,
  duplicateScannerWorkspace,
  renameScannerWorkspace,
  saveScannerWorkspace,
  syncCurrentScannerWorkspace,
  type ScannerWorkspaceConfig,
  type ScannerWorkspaceProfile,
  type ScannerWorkspaceSection,
} from '@/features/scanner/scannerWorkspace';
import {
  buildScannerPatternMapEntries,
  DEFAULT_SCANNER_PATTERN_MAP_FILTERS,
  getScannerPatternMapResultKey,
} from '@/features/scanner/scannerPatternMap';
import {
  enrichScannerChartPatternResults,
  formatBreakoutDistance,
  formatLifecycleStageBadgeText,
  formatPatternScaleLabel,
  matchesLifecycleStageFilter,
  summarizeLifecycleStageCounts,
  type ResultLifecycleStageFilter,
} from '@/features/scanner/scannerChartPatternEnrichment';
import {
  READY_MADE_PATTERN_SCREENS,
  filterPatternScannerExtras,
  findActiveReadyMadeScreenId,
  resolveReadyMadeScreenScannerIds,
  type ReadyMadePatternScreen,
  type ResultRecencyFilter,
  type ResultScaleFilter,
} from '@/features/scanner/patternScannerPresets';
import {
  SHARED_BAR_CACHE_MAX_ENTRIES,
  mergeBoundedBarCache,
  paginatePatternResults,
} from '@/features/scanner/miniChartCardGeometry';
import type { ChartPatternLifecycleStage } from '@/features/chartPatterns/types';
import { isNativeCustomSignalSelection } from '@/features/scanner/nativeCustomSignals';
import { LineIcon } from '@/components/common/LineIcon';
import { DEFAULT_INTRADAY_SCAN_SETTINGS, normalizeIntradayScanSettings, type IntradayScanSettings } from '@/features/scanner/intradayScan';
import { useIntradayScanStore } from '@/features/scanner/intradayScanStore';
import { formatDuration, formatScanTimes, type ScanTimes } from '@/features/scanner/scanTimes';
import {
  RESULT_SORT_COLUMNS,
  describeResultSort,
  sortScannerResults,
  toggleResultSort,
  type ResultSort,
  type ResultSortColumn,
} from '@/features/scanner/resultSort';
import {
  buildResultsCsv,
  downloadCsvFile,
  formatScanRunSummary,
  resultsCsvFileName,
  scanDataDates,
  type ScanRunInfo,
} from '@/features/scanner/resultsCsv';
import { describeCalculatedPrices, groupScanWarnings } from '@/features/scanner/scanWarnings';
import { readNativeScannerCapabilities } from '@/platform/nativeScannerBridge';
import { isBacktestRunning } from '@/platform/backtesterBridge';
import { ACTIVE_CUSTOM_SIGNAL_SCANNER_ID, selectScannableSignalRules } from '@/plugins/scanner/signalScanners';
import {
  DEFAULT_OUTCOME_FORWARD_HORIZONS,
  computePatternOutcomeStats,
  formatOutcomePct,
  getInstrumentBarsKey,
} from '@/features/chartPatterns/outcomeStats';
import {
  scannerBarsFromEodData,
  type EodBar,
  type ScannerDefinition,
  type ScannerResult,
  type ScannerRunRequest,
} from '@/features/scanner/types';
import { MarketMoversFullView } from '@/features/marketMovers/MarketMoversFullView';
import { DismissibleDetails } from '@/components/DismissibleDetails';
import { ScannerIntradaySection } from '@/components/ScannerIntradaySection';
import { ScannerRefreshNotice } from '@/components/ScannerRefreshNotice';
import { ScannerWarningsSection } from '@/components/ScannerWarningsSection';

const SCANNER_WINDOW_ID = 'scanner-window';
/** The rule behind Win %, shown beside the number (lifecycle.ts decides the outcome). */
const WIN_RATE_RULE =
  'A loss needs a close beyond the stop, or the stop and the target on the same day. A day that only touches the stop is not a loss, so a real stop order would have lost more often. Stocks that are no longer listed are not in the numbers.';

type UniverseSource = 'active-chart' | 'symbol-list' | 'watchlists';
type ResultFamilyFilter = 'all' | 'core' | 'gap' | 'reversal' | 'continuation' | 'neutral-bilateral';
type ResultDirectionFilter = 'all' | 'bullish' | 'bearish' | 'neutral';
type ResultViewPreset = 'compact' | 'pattern-detail' | 'values' | 'debug';
type ResultsLayoutMode = 'table' | 'cards';

/** DS-1: what a Daily Scan asks the standard scan pipeline to run. */
interface DailyScanRunSettings {
  scannerIds: string[];
  chartPatternIds: string[];
  /** Quality floor applied to what the dashboard shows. */
  quality: string;
}
type AlertReviewTab = 'latest' | 'history';
type ScannerExecutionMode = 'responsive' | 'fast';
type FormulaScannerInputs = Pick<FormulaScannerRunRequest, 'formula' | 'formulaName' | 'predicate' | 'toDate' | 'lookbackBars'> & {
  universeSource: 'active-chart' | 'watchlists';
  exchange: string;
  selectedWatchlists: Watchlist[];
};
type FormulaScannerDraft = Omit<FormulaScannerInputs, 'selectedWatchlists' | 'lookbackBars'> & {
  predicates: readonly string[];
  validationError: string;
  selectedWatchlistIds: number[];
  lookbackBars: string;
};

interface ScannerGroup {
  label: string;
  definitions: ScannerDefinition[];
}

interface ScannerWorkloadEstimate {
  targetCount: number;
  sampleSymbol: string;
  sampleBarCount: number;
  estimatedHistoricalEndpoints: number;
}

export function ScannerWindow() {
  const isOpen = useUiStore((state) => state.scannerWindowOpen);
  const openRequestCount = useUiStore((state) => state.scannerOpenRequestCount);
  const onClose = useUiStore((state) => state.closeScannerWindow);
  const snapshot = useChartStore((state) => state.snapshot);
  const activeDatabasePath = snapshot?.activeDatabasePath;
  const chartTabs = useChartStore((state) => state.chartTabs);
  const activeChartTabId = useChartStore((state) => state.activeChartTabId);
  const selectedWatchlistId = useChartStore((state) => state.selectedWatchlistId);
  const loadInstrument = useChartStore((state) => state.loadInstrument);
  const scrollToViewportStart = useChartStore((state) => state.scrollToViewportStart);
  const addToWatchlist = useChartStore((state) => state.addToWatchlist);
  const addToast = useChartStore((state) => state.addToast);
  const showScannerChartOverlay = useUiStore((state) => state.showScannerChartOverlay);
  const scannerPatternMap = useUiStore((state) => state.scannerPatternMap);
  const showScannerPatternMap = useUiStore((state) => state.showScannerPatternMap);
  const clearScannerPatternMap = useUiStore((state) => state.clearScannerPatternMap);
  const selectScannerPatternMapEntry = useUiStore((state) => state.selectScannerPatternMapEntry);
  const setScannerPatternMapVisibleGeometry = useUiStore((state) => state.setScannerPatternMapVisibleGeometry);

  const registerWindow = useWindowStore((state) => state.registerWindow);
  const openWindow = useWindowStore((state) => state.openWindow);
  const focusWindow = useWindowStore((state) => state.focusWindow);
  const closeWindow = useWindowStore((state) => state.closeWindow);

  const [availableExchanges, setAvailableExchanges] = useState<string[]>([]);
  const [exchange, setExchange] = useState('');
  const [universeSource, setUniverseSource] = useState<UniverseSource>('active-chart');
  const [selectedScannerIds, setSelectedScannerIds] = useState<string[]>([]);
  const [selectedWatchlistIds, setSelectedWatchlistIds] = useState<number[]>([]);
  const [lookbackBars, setLookbackBars] = useState<ScannerLookbackBars>(DEFAULT_LOOKBACK_BARS);
  const [lookbackInput, setLookbackInput] = useState(String(DEFAULT_LOOKBACK_BARS));
  const [lookbackPreset, setLookbackPreset] = useState<ScannerLookbackPresetValue>(
    getLookbackPresetValue(DEFAULT_LOOKBACK_BARS),
  );
  const [searchMode, setSearchMode] = useState<ScannerSearchMode>(DEFAULT_SCANNER_SEARCH_MODE);
  const [executionMode, setExecutionMode] = useState<ScannerExecutionMode>('responsive');
  // WP-08 (NS-R8): native (Rust) scanning is enabled by default for eligible bounded runs.
  // Users can still uncheck this to force TypeScript, and ineligible runs fall back whole-run.
  const [nativeScannerEnabled, setNativeScannerEnabled] = useState(true);
  const [priceBasis, setPriceBasis] = useState<NativePriceBasis>('adjusted');
  const [resultPriceBasis, setResultPriceBasis] = useState<NativePriceBasis>('adjusted');
  const [builtDailySymbols, setBuiltDailySymbols] = useState<readonly BuiltDailySymbol[]>([]);
  const builtDailyKeys = useMemo(
    () => new Set(builtDailySymbols.map((item) => `${item.exchange}:${item.symbol}`)),
    [builtDailySymbols],
  );
  const [maxSymbols, setMaxSymbols] = useState(DEFAULT_MAX_SYMBOLS);
  const [toDate, setToDate] = useState('');
  const [results, setResults] = useState<ScannerResult[]>([]);
  const [alertTriggers, setAlertTriggers] = useState<EodAlertTrigger[]>([]);
  const [alertHistory, setAlertHistory] = useState<EodAlertHistoryEvent[]>([]);
  const [configuredAlertRules, setConfiguredAlertRules] = useState<EodAlertRule[]>([]);
  const [errors, setErrors] = useState<string[]>([]);
  const [status, setStatus] = useState('');
  const [running, setRunning] = useState(false);
  const [familyFilter, setFamilyFilter] = useState<ResultFamilyFilter>('all');
  const [directionFilter, setDirectionFilter] = useState<ResultDirectionFilter>('all');
  const [lifecycleStageFilter, setLifecycleStageFilter] = useState<ResultLifecycleStageFilter>('all');
  const [includeDevelopingPatterns, setIncludeDevelopingPatterns] = useState(true);
  const [minScore, setMinScore] = useState(0);
  const [recentOnly, setRecentOnly] = useState(true);
  const [scaleFilter, setScaleFilter] = useState<ResultScaleFilter>('all');
  const [maxBreakoutDistanceInput, setMaxBreakoutDistanceInput] = useState('');
  const [minVolumeRatioInput, setMinVolumeRatioInput] = useState('');
  const [recencyFilter, setRecencyFilter] = useState<ResultRecencyFilter>('1y');
  const groupedWarnings = useMemo(() => groupScanWarnings(errors), [errors]);
  const [activeSection, setActiveSection] = useState<ScannerWorkspaceSection>('run');
  const [formulaMode, setFormulaMode] = useState(false);
  const [formulaDraft, setFormulaDraft] = useState<FormulaScannerDraft>({
    formula: '',
    formulaName: '',
    predicates: [],
    predicate: '',
    validationError: '',
    universeSource: 'active-chart',
    exchange: '',
    selectedWatchlistIds: [],
    lookbackBars: String(DEFAULT_LOOKBACK_BARS),
    toDate: '',
  });
  const [formulaResults, setFormulaResults] = useState(false);
  const [resultView, setResultView] = useState<ResultViewPreset>('values');
  const [resultsLayout, setResultsLayout] = useState<ResultsLayoutMode>('table');
  const [cardPage, setCardPage] = useState(1);
  const [cardPageSize, setCardPageSize] = useState<PatternCardPageSize>(DEFAULT_PATTERN_CARD_PAGE_SIZE);
  // LA-1: Chart Cards size (minimum card width); not persisted.
  const [cardSize, setCardSize] = useState<PatternCardSize>(DEFAULT_PATTERN_CARD_SIZE);
  // Slice B: the card whose quick view is open (result key), if any.
  const [quickViewKey, setQuickViewKey] = useState<string | null>(null);
  const [cardLoadingKeys, setCardLoadingKeys] = useState<Set<string>>(() => new Set());
  const cardBarsHydrationIdRef = useRef(0);
  const resultsTableView = formulaResults ? 'values' : resultView;
  const [activeAlertReviewTab, setActiveAlertReviewTab] = useState<AlertReviewTab>('latest');
  // The priority choices have no controls any more (S-08: almost every scanner was "High").
  // A saved workspace keeps its values, so it does not count as changed.
  const [priorityFilter, setPriorityFilter] = useState<ScannerWorkspaceConfig['priorityFilter']>('all');
  const [prioritySort, setPrioritySort] = useState<ScannerWorkspaceConfig['prioritySort']>('category');
  // The order of the Results list; `null` is the order each layout always had. Not saved.
  const [resultSort, setResultSort] = useState<ResultSort | null>(null);
  // What the scan behind the shown results was, for the summary line and the export.
  const [runInfo, setRunInfo] = useState<ScanRunInfo | null>(null);
  const [patternStatsExpanded, setPatternStatsExpanded] = useState(false);
  // SA-1: the Pattern Map controls open below the Results toolbar only when toggled.
  const [patternMapPanelOpen, setPatternMapPanelOpen] = useState(false);
  // ACP-10: reuse cached results for symbols whose data has not changed since the last scan.
  const [scanCacheEnabled, setScanCacheEnabled] = useState(true);
  // DS-1: Daily Scan pattern set (saved with the workspace) and the last run's summary.
  const [dailyPatternSet, setDailyPatternSet] = useState<string>(DEFAULT_DAILY_SCAN_PATTERN_SET);
  // P2: the profile's saved pattern sets, offered by the Daily Scan's Patterns list.
  const [savedPatternSets, setSavedPatternSets] = useState<SavedPatternSet[]>([]);
  const savedPatternSetsRef = useRef<SavedPatternSet[]>([]);
  const [dailyQuality, setDailyQuality] = useState<string>(DEFAULT_DAILY_SCAN_QUALITY);
  // Part 7b: the Intraday section's choices are saved here; its results live in intradayScanStore.
  const [intradaySettings, setIntradaySettings] = useState<IntradayScanSettings>(DEFAULT_INTRADAY_SCAN_SETTINGS);
  const liveScanRunning = useIntradayScanStore((state) => state.live.status === 'running');
  // SL-1: how many symbols a whole-exchange Daily Scan will cover, for the Scan label.
  const [dailyExchangeSymbolCount, setDailyExchangeSymbolCount] = useState<number | null>(null);
  const [dailyScanSummary, setDailyScanSummary] = useState<string | null>(null);
  /** The time of each step of the last finished scan. */
  const [scanTimes, setScanTimes] = useState('');
  const [patternStageAlertTransition, setPatternStageAlertTransition] =
    useState<EodAlertPatternTransition>('near_breakout_to_breakout');
  const [patternStatsActiveChartOnly, setPatternStatsActiveChartOnly] = useState(false);
  const [patternStatsBars, setPatternStatsBars] = useState<Map<string, EodBar[]>>(() => new Map());
  const [patternStatsLoading, setPatternStatsLoading] = useState(false);
  const patternStatsHydrationIdRef = useRef(0);
  const [workloadEstimate, setWorkloadEstimate] = useState<ScannerWorkloadEstimate | null>(null);
  const [workloadEstimateLoading, setWorkloadEstimateLoading] = useState(false);
  const [workspaceProfile, setWorkspaceProfile] = useState<ScannerWorkspaceProfile | null>(null);
  const hydrationKey = JSON.stringify([snapshot?.databaseIdentity ?? activeDatabasePath, openRequestCount]);
  const [hydratedKey, setHydratedKey] = useState<string | null>(null);
  const workspaceHydrated = isOpen && hydratedKey === hydrationKey;
  const canRunUniverse = workspaceHydrated && (universeSource === 'active-chart' || Boolean(exchange.trim()));
  const defaultVenue = useRef('');
  const [workspaceName, setWorkspaceName] = useState('');
  const showStandardUniverse = !(activeSection === 'run' && formulaMode) && !(activeSection === 'results' && formulaResults);
  const evaluateHistory = isHistoricalSearchMode(searchMode);
  const cancelRequestedRef = useRef(false);
  const activeNativeRunDatabaseRef = useRef<string | null>(null);
  const closedOnDatabaseRef = useRef<string | null>(null);
  const workspaceProfileRef = useRef<ScannerWorkspaceProfile | null>(null);
  const workspaceSaveGenerationRef = useRef(0);

  const exchangeOptions = useMemo(
    () => buildExchangeOptions(availableExchanges, exchange),
    [availableExchanges, exchange],
  );
  const activeTab = useMemo(
    () => getActiveChartTab(chartTabs, activeChartTabId),
    [chartTabs, activeChartTabId],
  );
  const signalRules = useUiStore((state) => state.signalRules);
  const activeInstrument = activeTab?.instrument ?? activeTab?.requestedInstrument ?? null;
  const watchlists = useMemo(() => snapshot?.watchlists ?? [], [snapshot?.watchlists]);
  const editableLocalWatchlists = useMemo(
    () => getEditableLocalWatchlists(watchlists),
    [watchlists],
  );
  const selectedWatchlist = watchlists.find((watchlist) => watchlist.id === selectedWatchlistId) ?? null;
  const selectedWatchlists = useMemo(
    () => watchlists.filter((watchlist) => selectedWatchlistIds.includes(watchlist.id)),
    [watchlists, selectedWatchlistIds],
  );
  const scannerDefinitions = useMemo(() => listApplicationScannerDefinitions(), []);
  const scannerGroups = useMemo(() => groupScannerDefinitions(scannerDefinitions), [scannerDefinitions]);
  const selectedScannerDefinition = useMemo(
    () =>
      selectedScannerIds.length === 1
        ? scannerDefinitions.find((definition) => definition.id === selectedScannerIds[0]) ?? null
        : null,
    [scannerDefinitions, selectedScannerIds],
  );
  const allScannerIds = useMemo(() => scannerDefinitions.map((definition) => definition.id), [scannerDefinitions]);
  const allScannerIdSet = useMemo(() => new Set(allScannerIds), [allScannerIds]);
  const selectedScannerIdSet = useMemo(() => new Set(selectedScannerIds), [selectedScannerIds]);
  const activeReadyMadeScreenId = useMemo(
    () => findActiveReadyMadeScreenId(selectedScannerIds, allScannerIdSet),
    [selectedScannerIds, allScannerIdSet],
  );
  const selectedScannerDefinitions = useMemo(
    () => scannerDefinitions.filter((definition) => selectedScannerIdSet.has(definition.id)),
    [scannerDefinitions, selectedScannerIdSet],
  );
  const selectedChartPatternIds = useMemo(
    () =>
      scannerDefinitions
        .filter((definition) => definition.chartPattern && selectedScannerIdSet.has(definition.id))
        .map((definition) => definition.id),
    [scannerDefinitions, selectedScannerIdSet],
  );
  const selectedChartPatternCount = selectedChartPatternIds.length;
  const allChartPatternIds = useMemo(
    () => scannerDefinitions.filter((definition) => definition.chartPattern).map((definition) => definition.id),
    [scannerDefinitions],
  );
  const scannerDefinitionById = useMemo(
    () => new Map(scannerDefinitions.map((definition) => [definition.id, definition])),
    [scannerDefinitions],
  );
  const displayedResults = useMemo(() => {
    if (formulaResults) return results;
    const baseFiltered = filterScannerResults(rankDailyMarketResults(results), scannerDefinitionById, {
      familyFilter,
      directionFilter,
      lifecycleStageFilter,
      minScore,
      recentOnly: false,
    });
    return filterPatternScannerExtras(baseFiltered, {
      scaleFilter,
      maxBreakoutDistancePct: parseOptionalPositiveFloat(maxBreakoutDistanceInput),
      minVolumeRatio: parseOptionalPositiveFloat(minVolumeRatioInput),
      recencyFilter,
    });
  }, [
    results,
    scannerDefinitionById,
    familyFilter,
    directionFilter,
    lifecycleStageFilter,
    minScore,
    scaleFilter,
    maxBreakoutDistanceInput,
    minVolumeRatioInput,
    recencyFilter,
    formulaResults,
  ]);
  const hasActiveResultFilters =
    familyFilter !== 'all' ||
    directionFilter !== 'all' ||
    lifecycleStageFilter !== 'all' ||
    scaleFilter !== 'all' ||
    minScore > 0 ||
    maxBreakoutDistanceInput.trim() !== '' ||
    minVolumeRatioInput.trim() !== '' ||
    recencyFilter !== 'all';
  // LA-1: shown on the Filters dropdown ("Filters (2)").
  const activeResultFilterCount = [
    familyFilter !== 'all',
    directionFilter !== 'all',
    lifecycleStageFilter !== 'all',
    scaleFilter !== 'all',
    minScore > 0,
    maxBreakoutDistanceInput.trim() !== '',
    minVolumeRatioInput.trim() !== '',
    recencyFilter !== 'all',
  ].filter(Boolean).length;
  // A chosen sort gives the table, the cards and the export one order. Without one, each
  // layout keeps its own: the table as scanned, and the cards (LA-1) best quality first.
  const tableResults = useMemo(() => sortScannerResults(displayedResults, resultSort), [displayedResults, resultSort]);
  const cardResults = useMemo(
    () => (resultSort ? tableResults : sortResultsForCards(displayedResults)),
    [displayedResults, resultSort, tableResults],
  );
  const runSummary = useMemo(
    () => (runInfo ? formatScanRunSummary(runInfo, results, displayedResults.length) : ''),
    [runInfo, results, displayedResults.length],
  );
  // The Pattern Map follows the Results filters and stage tiles: what is listed is what is
  // drawn. It has no filters of its own.
  const patternMapEntries = useMemo(
    () => buildScannerPatternMapEntries(displayedResults, scannerDefinitionById, DEFAULT_SCANNER_PATTERN_MAP_FILTERS),
    [displayedResults, scannerDefinitionById],
  );
  const historicalPatternResultCount = useMemo(
    () => results.filter((result) => Boolean(result.history && result.chartPattern)).length,
    [results],
  );
  const chartPatternResults = useMemo(
    () => results.filter((result) => Boolean(result.chartPattern)),
    [results],
  );
  const stageSummaryCounts = useMemo(
    () => summarizeLifecycleStageCounts(chartPatternResults),
    [chartPatternResults],
  );
  const statsScopedResults = useMemo(() => {
    if (!patternStatsActiveChartOnly || !activeInstrument) {
      return chartPatternResults;
    }
    return chartPatternResults.filter(
      (result) =>
        result.exchange === activeInstrument.exchange &&
        result.symbol === activeInstrument.symbol,
    );
  }, [chartPatternResults, patternStatsActiveChartOnly, activeInstrument]);
  const effectiveStatsBarsMap = useMemo(() => {
    const merged = new Map<string, readonly EodBar[]>(patternStatsBars);
    const activeTabBasis = activeTab ? getLoadedScannerPriceBasis(activeTab) : null;
    const basisMatches =
      activeTabBasis !== null &&
      (resultPriceBasis === 'adjusted'
        ? activeTabBasis.adjusted && !activeTabBasis.includeDividendAdjustments && activeTabBasis.includeRightsAdjustments
        : !activeTabBasis.adjusted);
    if (activeTab?.instrument && activeTab.rawBars.length > 0 && basisMatches) {
      const key = getInstrumentBarsKey(activeTab.instrument.exchange, activeTab.instrument.symbol);
      if (!merged.has(key)) {
        const symbol = activeTab.instrument.symbol;
        merged.set(
          key,
          activeTab.rawBars.map((bar) => ({
            symbol,
            date: bar.date,
            open: bar.open,
            high: bar.high,
            low: bar.low,
            close: bar.close,
            volume: bar.volume,
          })),
        );
      }
    }
    return merged;
  }, [patternStatsBars, activeTab, resultPriceBasis]);
  const missingStatsTargets = useMemo(() => {
    const seen = new Set<string>();
    const targets: Array<{ exchange: string; symbol: string; key: string }> = [];
    for (const result of statsScopedResults) {
      const key = getInstrumentBarsKey(result.exchange, result.symbol);
      if (seen.has(key) || effectiveStatsBarsMap.has(key)) continue;
      seen.add(key);
      targets.push({ exchange: result.exchange, symbol: result.symbol, key });
    }
    return targets;
  }, [statsScopedResults, effectiveStatsBarsMap]);
  const cardPagination = useMemo(
    () => paginatePatternResults(cardResults, cardPage, cardPageSize),
    [cardResults, cardPage, cardPageSize],
  );
  const currentCardPageItems = cardPagination.items;
  const missingCardPageTargets = useMemo(() => {
    if (resultsLayout !== 'cards' || formulaResults) return [];
    const seen = new Set<string>();
    const targets: Array<{ exchange: string; symbol: string; key: string }> = [];
    for (const result of currentCardPageItems) {
      const key = getInstrumentBarsKey(result.exchange, result.symbol);
      if (seen.has(key) || effectiveStatsBarsMap.has(key)) continue;
      seen.add(key);
      targets.push({ exchange: result.exchange, symbol: result.symbol, key });
    }
    return targets;
  }, [resultsLayout, formulaResults, currentCardPageItems, effectiveStatsBarsMap]);
  const missingCardPageTargetsKey = useMemo(
    () => missingCardPageTargets.map((target) => target.key).join('|'),
    [missingCardPageTargets],
  );
  const patternOutcomeStats = useMemo(
    () =>
      patternStatsExpanded && statsScopedResults.length > 0
        ? computePatternOutcomeStats(statsScopedResults, effectiveStatsBarsMap, {
            asOfDate: toDate || null,
          })
        : null,
    [patternStatsExpanded, statsScopedResults, effectiveStatsBarsMap, toDate],
  );
  const selectedPatternMapResultKey = useMemo(
    () => scannerPatternMap?.entries.find((entry) => entry.id === scannerPatternMap.selectedEntryId)?.resultKey ?? null,
    [scannerPatternMap],
  );
  const currentWorkspaceConfig = useMemo<ScannerWorkspaceConfig>(
    () => ({
      exchange,
      universeSource,
      selectedWatchlistIds,
      selectedScannerIds,
      lookbackBars,
      searchMode,
      maxSymbols,
      executionMode,
      familyFilter,
      directionFilter,
      minScore,
      recentOnly,
      activeSection,
      resultView,
      priorityFilter,
      prioritySort,
      dailyPatternSet,
      dailyQuality,
      intraday: intradaySettings,
    }),
    [
      activeSection,
      dailyPatternSet,
      dailyQuality,
      directionFilter,
      exchange,
      executionMode,
      familyFilter,
      intradaySettings,
      lookbackBars,
      searchMode,
      maxSymbols,
      minScore,
      recentOnly,
      resultView,
      priorityFilter,
      prioritySort,
      selectedScannerIds,
      selectedWatchlistIds,
      universeSource,
    ],
  );
  const currentWorkspaceConfigKey = useMemo(() => JSON.stringify(currentWorkspaceConfig), [currentWorkspaceConfig]);
  const activeSavedWorkspace = workspaceProfile?.workspaces.find(
    (workspace) => workspace.id === workspaceProfile.activeWorkspaceId,
  ) ?? null;
  const workspaceDirty = activeSavedWorkspace
    ? !areScannerWorkspaceConfigsEqual(currentWorkspaceConfig, activeSavedWorkspace.config)
    : false;

  const applyWorkspaceConfig = (config: ScannerWorkspaceConfig) => {
    setExchange(config.exchange.trim() || defaultVenue.current);
    setUniverseSource(config.universeSource);
    setSelectedWatchlistIds(config.selectedWatchlistIds);
    setSelectedScannerIds(config.selectedScannerIds);
    setLookbackBars(config.lookbackBars);
    setLookbackInput(config.lookbackBars === null ? '' : String(config.lookbackBars));
    setLookbackPreset(getLookbackPresetValue(config.lookbackBars));
    setSearchMode(resolveScannerSearchMode(config.searchMode, config.lookbackBars));
    setMaxSymbols(config.maxSymbols);
    setExecutionMode(config.executionMode);
    setFamilyFilter(config.familyFilter);
    setDirectionFilter(config.directionFilter);
    setMinScore(config.minScore);
    setRecentOnly(config.recentOnly);
    setRecencyFilter(config.recentOnly ? '1y' : 'all');
    setActiveSection(config.activeSection);
    setResultView(config.resultView);
    setPriorityFilter(config.priorityFilter);
    setPrioritySort(config.prioritySort);
    setDailyPatternSet(normalizeDailyScanPatternSet(config.dailyPatternSet, savedPatternSetsRef.current));
    setDailyQuality(normalizeDailyScanQuality(config.dailyQuality));
    setIntradaySettings(normalizeIntradayScanSettings(config.intraday));
    setToDate('');
  };

  const handleLookbackPresetChange = (rawPreset: string) => {
    const preset = rawPreset as ScannerLookbackPresetValue;
    const next = parseLookbackPresetSelection(
      preset,
      lookbackInput || String(lookbackBars ?? DEFAULT_LOOKBACK_BARS),
    );
    setLookbackPreset(preset);
    setLookbackBars(next);
    setLookbackInput(next === null ? '' : String(next));
  };

  const persistWorkspaceProfile = (profile: ScannerWorkspaceProfile) => {
    const generation = workspaceSaveGenerationRef.current + 1;
    workspaceSaveGenerationRef.current = generation;
    void (async () => {
      try {
        const settings = await readAppSettings();
        if (generation !== workspaceSaveGenerationRef.current) return;
        // P2: pattern sets are saved separately (toolbar settings); keep the stored ones.
        const workspace: ScannerWorkspaceProfile = { ...profile };
        delete workspace.patternSets;
        const storedSets = settings.scannerWorkspace.patternSets;
        await writeAppSettings({
          ...settings,
          scannerWorkspace: storedSets && storedSets.length > 0 ? { ...workspace, patternSets: storedSets } : workspace,
        });
      } catch {
        if (generation === workspaceSaveGenerationRef.current) {
          setStatus('Scanner workspace could not be saved.');
        }
      }
    })();
  };

  const updateWorkspaceProfile = (profile: ScannerWorkspaceProfile) => {
    workspaceProfileRef.current = profile;
    setWorkspaceProfile(profile);
    persistWorkspaceProfile(profile);
  };

  const handleWorkspaceSelection = (workspaceId: string) => {
    const profile = workspaceProfileRef.current;
    if (!profile) return;
    const workspace = profile.workspaces.find((item) => item.id === workspaceId) ?? null;
    if (!workspace) {
      const next = { ...profile, activeWorkspaceId: null };
      setWorkspaceName('');
      updateWorkspaceProfile(next);
      return;
    }
    applyWorkspaceConfig(workspace.config);
    setWorkspaceName(workspace.name);
    updateWorkspaceProfile({
      ...profile,
      current: { ...workspace.config, selectedWatchlistIds: [...workspace.config.selectedWatchlistIds], selectedScannerIds: [...workspace.config.selectedScannerIds] },
      activeWorkspaceId: workspace.id,
    });
  };

  const handleSaveWorkspace = () => {
    const profile = workspaceProfileRef.current;
    const name = workspaceName.trim() || activeSavedWorkspace?.name;
    if (!profile || !name) {
      setStatus('Enter a workspace name before saving.');
      return;
    }
    const next = saveScannerWorkspace(profile, name, currentWorkspaceConfig, new Date().toISOString());
    setWorkspaceName(next.workspaces.find((workspace) => workspace.id === next.activeWorkspaceId)?.name ?? '');
    updateWorkspaceProfile(next);
    setStatus(`Scanner workspace "${name}" saved.`);
  };

  const handleDuplicateWorkspace = () => {
    const profile = workspaceProfileRef.current;
    if (!profile) return;
    const next = duplicateScannerWorkspace(profile, profile.activeWorkspaceId, currentWorkspaceConfig, new Date().toISOString());
    setWorkspaceName(next.workspaces.find((workspace) => workspace.id === next.activeWorkspaceId)?.name ?? '');
    updateWorkspaceProfile(next);
    setStatus('Scanner workspace duplicated.');
  };

  const handleRenameWorkspace = () => {
    const profile = workspaceProfileRef.current;
    if (!profile?.activeWorkspaceId || !workspaceName.trim()) {
      setStatus('Select a saved workspace and enter a name before renaming.');
      return;
    }
    updateWorkspaceProfile(renameScannerWorkspace(profile, profile.activeWorkspaceId, workspaceName, new Date().toISOString()));
    setStatus('Scanner workspace renamed.');
  };

  const handleDeleteWorkspace = () => {
    const profile = workspaceProfileRef.current;
    if (!profile?.activeWorkspaceId) return;
    updateWorkspaceProfile(deleteScannerWorkspace(profile, profile.activeWorkspaceId));
    setWorkspaceName('');
    setStatus('Scanner workspace deleted.');
  };

  const handleResetWorkspace = () => {
    if (!activeSavedWorkspace) return;
    applyWorkspaceConfig(activeSavedWorkspace.config);
    setWorkspaceName(activeSavedWorkspace.name);
    setStatus(`Scanner workspace "${activeSavedWorkspace.name}" reset to saved settings.`);
  };

  useEffect(() => {
    registerWindow({
      id: SCANNER_WINDOW_ID,
      title: 'Scanner',
      bounds: {
        x: 180,
        y: 90,
        width: 980,
        height: 640,
      },
      minWidth: 760,
      minHeight: 460,
    });
  }, [registerWindow]);

  // SL-1: count the symbols a whole-exchange Daily Scan would cover, so the Scan option
  // shows the real number instead of the Run tab's Max symbols setting. SL-2: only symbols
  // traded in the last 10 sessions count.
  const dailyCountDatabasePath = snapshot?.activeDatabasePath ?? null;
  useEffect(() => {
    if (activeSection !== 'daily' || universeSource !== 'symbol-list' || !exchange.trim()) {
      return;
    }
    const api = getDesktopApi();
    if (!api) return;
    let cancelled = false;
    setDailyExchangeSymbolCount(null);
    listDailyScanUniverse(api, exchange)
      .then((universe) => {
        if (!cancelled) setDailyExchangeSymbolCount(universe.targets.length);
      })
      .catch(() => {
        if (!cancelled) setDailyExchangeSymbolCount(null);
      });
    return () => {
      cancelled = true;
    };
  }, [activeSection, universeSource, exchange, dailyCountDatabasePath]);

  useEffect(() => {
    if (isOpen) {
      openWindow(SCANNER_WINDOW_ID);
      focusWindow(SCANNER_WINDOW_ID);
    } else {
      closeWindow(SCANNER_WINDOW_ID);
    }
  }, [isOpen, openWindow, focusWindow, closeWindow]);

  const scannerRequestedSection = useUiStore((state) => state.scannerRequestedSection);
  const consumeScannerRequestedSection = useUiStore((state) => state.consumeScannerRequestedSection);

  useEffect(() => {
    if (isOpen && openRequestCount > 0) {
      openWindow(SCANNER_WINDOW_ID);
      focusWindow(SCANNER_WINDOW_ID);
    }
  }, [openRequestCount, isOpen, openWindow, focusWindow]);

  useEffect(() => {
    if (!isOpen || !workspaceHydrated || !scannerRequestedSection) return;
    setActiveSection(scannerRequestedSection);
    consumeScannerRequestedSection();
  }, [
    isOpen,
    workspaceHydrated,
    openRequestCount,
    scannerRequestedSection,
    consumeScannerRequestedSection,
  ]);

  useEffect(() => {
    workspaceProfileRef.current = workspaceProfile;
  }, [workspaceProfile]);

  useEffect(() => {
    patternStatsHydrationIdRef.current += 1;
    cardBarsHydrationIdRef.current += 1;
    setPatternStatsBars(new Map());
    setPatternStatsLoading(false);
    setCardLoadingKeys(new Set());
  }, [snapshot?.activeDatabasePath, resultPriceBasis]);

  useEffect(() => {
    setCardPage(1);
  }, [
    familyFilter,
    directionFilter,
    lifecycleStageFilter,
    scaleFilter,
    minScore,
    maxBreakoutDistanceInput,
    minVolumeRatioInput,
    recencyFilter,
    cardPageSize,
    results,
    resultSort,
  ]);

  // Slice B: the quick view closes when its result leaves the card list (new scan, filters,
  // database switch) or the cards are no longer shown.
  useEffect(() => {
    if (quickViewKey === null) return;
    const shown = isOpen && activeSection === 'results' && resultsLayout === 'cards' && !formulaResults;
    if (!shown || !cardResults.some((result) => scannerResultKey(result) === quickViewKey)) {
      setQuickViewKey(null);
    }
  }, [quickViewKey, isOpen, activeSection, resultsLayout, formulaResults, cardResults]);

  useEffect(() => {
    if (
      !isOpen ||
      activeSection !== 'results' ||
      formulaResults ||
      resultsLayout !== 'cards' ||
      missingCardPageTargets.length === 0
    ) {
      return;
    }
    const api = getDesktopApi();
    const scanDatabasePath = snapshot?.activeDatabasePath ?? null;
    if (!api || !scanDatabasePath) return;

    let cancelled = false;
    const requestId = cardBarsHydrationIdRef.current + 1;
    cardBarsHydrationIdRef.current = requestId;
    const databaseGuard = createScanDatabaseGuard(scanDatabasePath, useChartStore);
    const targetsToLoad = [...missingCardPageTargets];
    // SA-1: pages can hold up to 96 cards, more than the 64-entry shared bar cache. Keep every
    // card of the current page in the cache (refresh its cached entries and raise the cap to the
    // page size) so a large page does not evict its own bars and hydrate again in a loop.
    const currentPageKeys = currentCardPageItems.map((result) => getInstrumentBarsKey(result.exchange, result.symbol));
    setCardLoadingKeys(new Set(targetsToLoad.map((target) => target.key)));

    void (async () => {
      try {
        const loaded = new Map<string, EodBar[]>();
        const adjusted = resultPriceBasis === 'adjusted';
        for (const target of targetsToLoad) {
          if (cancelled || databaseGuard.changed || cardBarsHydrationIdRef.current !== requestId) {
            return;
          }
          try {
            const data = await api.getEodData({
              symbol: target.symbol,
              exchange: target.exchange,
              to: toDate || undefined,
              databasePath: scanDatabasePath,
              ...(adjusted
                ? { adjusted: true, includeDividendAdjustments: false, includeRightsAdjustments: true }
                : { adjusted: false }),
            });
            if (cancelled || databaseGuard.changed || cardBarsHydrationIdRef.current !== requestId) {
              return;
            }
            const bars = scannerBarsFromEodData(target.symbol, data, null);
            loaded.set(target.key, bars);
          } catch {
            loaded.set(target.key, []);
          }
        }
        if (!cancelled && !databaseGuard.changed && cardBarsHydrationIdRef.current === requestId && loaded.size > 0) {
          setPatternStatsBars((current) => {
            const pageEntries = new Map<string, EodBar[]>();
            for (const key of currentPageKeys) {
              const cached = current.get(key);
              if (cached) pageEntries.set(key, cached);
            }
            loaded.forEach((bars, key) => pageEntries.set(key, bars));
            return mergeBoundedBarCache(
              current,
              pageEntries,
              Math.max(SHARED_BAR_CACHE_MAX_ENTRIES, currentPageKeys.length),
            );
          });
        }
      } finally {
        databaseGuard.dispose();
        if (!cancelled && cardBarsHydrationIdRef.current === requestId) {
          setCardLoadingKeys(new Set());
        }
      }
    })();

    return () => {
      cancelled = true;
      databaseGuard.dispose();
    };
  }, [
    isOpen,
    activeSection,
    formulaResults,
    resultsLayout,
    missingCardPageTargetsKey,
    currentCardPageItems,
    snapshot?.activeDatabasePath,
    resultPriceBasis,
    toDate,
  ]);

  // A native scan is bound to one registered database selection. The default
  // TypeScript scanner is not changed by this opt-in cancellation guard.
  useEffect(() => {
    const original = activeNativeRunDatabaseRef.current;
    if (original !== null && snapshot?.activeDatabasePath !== original) {
      cancelRequestedRef.current = true;
    }
  }, [snapshot?.activeDatabasePath]);

  // Closing the window does not stop a scan: RootApp keeps this component loaded, so the scan
  // goes on and its results are here when the window is opened again.
  const setScannerKeptLoaded = useUiStore((state) => state.setScannerKeptLoaded);
  const wasRunningRef = useRef(false);
  useEffect(() => {
    if (running) {
      wasRunningRef.current = true;
      setScannerKeptLoaded(true);
      return;
    }
    if (isOpen) {
      setScannerKeptLoaded(false);
    } else if (wasRunningRef.current) {
      addToast(`${status} Open the Scanner to see it.`.trim(), 'info', 'Scanner');
    }
    wasRunningRef.current = false;
    // `status` is read once, when the scan ends.
  }, [running, isOpen, addToast, setScannerKeptLoaded]);

  useEffect(() => {
    if (!isOpen) {
      closedOnDatabaseRef.current ??= activeDatabasePath ?? null;
      setHydratedKey(null);
      return;
    }
    // Reopened after a scan went on in the background: keep the choices and the section shown.
    const keepChoices = closedOnDatabaseRef.current !== null && closedOnDatabaseRef.current === activeDatabasePath;
    closedOnDatabaseRef.current = null;

    let cancelled = false;
    void Promise.all([readAppSettings(), readExchangeChoices()])
      .then(([settings, choices]) => {
        if (!cancelled) {
          setConfiguredAlertRules(settings.eodAlertRules);
          setAlertHistory(settings.eodAlertHistory);
          workspaceProfileRef.current = settings.scannerWorkspace;
          setWorkspaceProfile(settings.scannerWorkspace);
          savedPatternSetsRef.current = settings.scannerWorkspace.patternSets ?? [];
          setSavedPatternSets(savedPatternSetsRef.current);
          setWorkspaceName(
            settings.scannerWorkspace.workspaces.find(
              (workspace) => workspace.id === settings.scannerWorkspace.activeWorkspaceId,
            )?.name ?? '',
          );
          defaultVenue.current = scannerExchange('', settings.defaultExchange, choices.defaultExchange);
          const saved = settings.scannerWorkspace.current;
          setAvailableExchanges(choices.exchanges);
          setFormulaDraft(current => ({
            ...current,
            exchange: scannerExchange(current.exchange, saved.exchange, defaultVenue.current),
          }));
          if (!keepChoices) applyWorkspaceConfig(saved);
          setHydratedKey(hydrationKey);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setConfiguredAlertRules([]);
          setAlertHistory([]);
          setHydratedKey(null);
          setStatus('Scanner settings could not be loaded. Scanning and autosave are paused.');
        }
      });

    return () => {
      cancelled = true;
      workspaceSaveGenerationRef.current += 1;
    };
  }, [isOpen, hydrationKey]);

  // P2: pattern sets saved from the chart toolbar appear here without reopening the window.
  useEffect(
    () =>
      subscribeAppSettingsChanges((settings) => {
        const sets = settings.scannerWorkspace.patternSets ?? [];
        savedPatternSetsRef.current = sets;
        setSavedPatternSets(sets);
      }),
    [],
  );

  // P2: a deleted saved set falls back to all chart patterns, and says so.
  useEffect(() => {
    if (!dailyPatternSet.startsWith(SAVED_PATTERN_SET_ID_PREFIX)) return;
    if (findSavedPatternSet(savedPatternSets, dailyPatternSet)) return;
    setDailyPatternSet(DEFAULT_DAILY_SCAN_PATTERN_SET);
    setStatus('The chosen pattern set no longer exists; the Daily Scan uses all chart patterns.');
  }, [savedPatternSets, dailyPatternSet]);

  useEffect(() => {
    setSelectedScannerIds((current) => {
      const validIds = new Set(allScannerIds);
      const filtered = current.filter((id) => validIds.has(id));
      return filtered.length > 0 ? filtered : allScannerIds;
    });
  }, [allScannerIds]);

  useEffect(() => {
    setSelectedWatchlistIds((current) => {
      if (watchlists.length === 0) return current;
      const validIds = new Set(watchlists.map((watchlist) => watchlist.id));
      const filtered = current.filter((id) => validIds.has(id));
      if (filtered.length > 0) return filtered;
      if (selectedWatchlistId !== null && validIds.has(selectedWatchlistId)) return [selectedWatchlistId];
      return [];
    });
  }, [watchlists, selectedWatchlistId]);

  useEffect(() => {
    if (!isOpen || !workspaceHydrated || !workspaceProfile) return;
    const timeoutId = window.setTimeout(() => {
      const profile = workspaceProfileRef.current;
      if (!profile) return;
      const next = syncCurrentScannerWorkspace(profile, currentWorkspaceConfig, new Date().toISOString());
      workspaceProfileRef.current = next;
      setWorkspaceProfile(next);
      persistWorkspaceProfile(next);
    }, 600);
    return () => window.clearTimeout(timeoutId);
  }, [currentWorkspaceConfig, currentWorkspaceConfigKey, isOpen, workspaceHydrated, workspaceProfile?.activeWorkspaceId]);

  useEffect(() => {
    if (!canRunUniverse || !snapshot?.activeDatabasePath || !evaluateHistory) {
      setWorkloadEstimate(null);
      setWorkloadEstimateLoading(false);
      return;
    }
    const api = getDesktopApi();
    if (!api) {
      setWorkloadEstimate(null);
      setWorkloadEstimateLoading(false);
      return;
    }

    let disposed = false;
    setWorkloadEstimateLoading(true);
    void (async () => {
      try {
        const targets = await resolveScannerTargets(api, {
          exchange,
          universeSource,
          activeInstrument,
          selectedWatchlists,
          maxSymbols,
        });
        if (targets.length === 0) {
          if (!disposed) setWorkloadEstimate(null);
          return;
        }
        const sample = targets[0];
        const sampleHistory = await api.getEodData({
          symbol: sample.symbol,
          exchange: sample.exchange,
          to: toDate || undefined,
        });
        if (!disposed) {
          const sampleBarCount = sampleHistory.bars.length;
          const boundedSampleBars = lookbackBars === null ? sampleBarCount : Math.min(sampleBarCount, lookbackBars);
          setWorkloadEstimate({
            targetCount: targets.length,
            sampleSymbol: `${sample.exchange}:${sample.symbol}`,
            sampleBarCount: boundedSampleBars,
            estimatedHistoricalEndpoints: estimateHistoricalEndpointsForLookback(
              sampleBarCount,
              lookbackBars,
              targets.length,
            ),
          });
        }
      } catch {
        if (!disposed) setWorkloadEstimate(null);
      } finally {
        if (!disposed) setWorkloadEstimateLoading(false);
      }
    })();

    return () => {
      disposed = true;
    };
  }, [
    activeInstrument,
    evaluateHistory,
    exchange,
    canRunUniverse,
    lookbackBars,
    maxSymbols,
    selectedWatchlists,
    snapshot?.activeDatabasePath,
    toDate,
    universeSource,
  ]);

  const toggleWatchlist = (watchlistId: number) => {
    setSelectedWatchlistIds((current) =>
      current.includes(watchlistId)
        ? current.filter((id) => id !== watchlistId)
        : [...current, watchlistId],
    );
  };

  const toggleScanner = (scannerId: string) => {
    setSelectedScannerIds((current) =>
      current.includes(scannerId)
        ? current.filter((id) => id !== scannerId)
        : [...current, scannerId],
    );
  };

  const toggleAllScanners = () => {
    setSelectedScannerIds((current) => (current.length === scannerDefinitions.length ? [] : allScannerIds));
  };

  const toggleAllWatchlists = () => {
    setSelectedWatchlistIds((current) =>
      current.length === watchlists.length ? [] : watchlists.map((w) => w.id),
    );
  };

  const handleSelectDailyPreset = (presetId: string) => {
    setSelectedScannerIds([presetId]);
    if (universeSource !== 'watchlists' && universeSource !== 'symbol-list') {
      setUniverseSource('watchlists');
    }
    if (selectedWatchlistIds.length === 0 && watchlists.length > 0) {
      setSelectedWatchlistIds(watchlists.map((w) => w.id));
    }
  };

  const handleSelectReadyMadeScreen = (screen: ReadyMadePatternScreen) => {
    const ids = resolveReadyMadeScreenScannerIds(screen.id, allScannerIdSet);
    if (ids.length === 0) return;
    setSelectedScannerIds(ids);
    setIncludeDevelopingPatterns(screen.includeDeveloping);
    if (screen.defaultLifecycleFilter) {
      setLifecycleStageFilter(screen.defaultLifecycleFilter);
    }
    setStatus(`Screen "${screen.label}" selected (${ids.length} scanners). Click Scan to run.`);
  };

  const handleStageTileClick = (stage: ResultLifecycleStageFilter) => {
    setLifecycleStageFilter((current) => (stage === 'all' || current === stage ? 'all' : stage));
  };

  const handleResetResultFilters = () => {
    setFamilyFilter('all');
    setDirectionFilter('all');
    setLifecycleStageFilter('all');
    setScaleFilter('all');
    setMinScore(0);
    setMaxBreakoutDistanceInput('');
    setMinVolumeRatioInput('');
    setRecencyFilter('all');
    setRecentOnly(false);
  };

  const toggleScannerGroup = (group: ScannerGroup) => {
    const groupIds = group.definitions.map((definition) => definition.id);
    const allGroupSelected = groupIds.every((id) => selectedScannerIdSet.has(id));
    setSelectedScannerIds((current) => {
      if (allGroupSelected) {
        return current.filter((id) => !groupIds.includes(id));
      }
      const next = new Set(current);
      groupIds.forEach((id) => next.add(id));
      return [...next];
    });
  };

  if (!isOpen) {
    return null;
  }

  const requestScannerCancellation = () => {
    if (!running) return;
    cancelRequestedRef.current = true;
    setStatus('Cancellation requested; stopping the active chart-pattern calculation...');
  };

  const handleRunFormula = async (inputs: FormulaScannerInputs) => {
    if (!workspaceHydrated || (inputs.universeSource !== 'active-chart' && !inputs.exchange.trim())) return;
    const api = getDesktopApi();
    if (running) return;
    if (!api || !activeDatabasePath) {
      setStatus(api ? 'Open a database before running a formula scan.' : 'Desktop API bridge is unavailable.');
      return;
    }

    const scanDatabasePath = activeDatabasePath;
    let databaseChanged = useChartStore.getState().snapshot?.activeDatabasePath !== scanDatabasePath;
    const unsubscribe = useChartStore.subscribe((state) => {
      if (state.snapshot?.activeDatabasePath !== scanDatabasePath) databaseChanged = true;
    });
    cancelRequestedRef.current = false;
    setRunning(true);
    setFormulaResults(true);
    setResultPriceBasis('adjusted');
    setResults([]);
    setRunInfo(null);
    patternStatsHydrationIdRef.current += 1;
    cardBarsHydrationIdRef.current += 1;
    setPatternStatsBars(new Map());
    setCardLoadingKeys(new Set());
    setErrors([]);
    setStatus('Preparing formula scan…');
    const scanStartedAt = Date.now();

    try {
      const targets = await resolveScannerTargets(api, {
        exchange: inputs.exchange,
        universeSource: inputs.universeSource,
        activeInstrument,
        selectedWatchlists: inputs.selectedWatchlists,
        maxSymbols: FORMULA_TARGET_LIMIT,
      });
      const output = await runCustomFormulaScannerBatch(api, {
        formula: inputs.formula,
        formulaName: inputs.formulaName,
        predicate: inputs.predicate,
        targets,
        databasePath: scanDatabasePath,
        lookbackBars: inputs.lookbackBars,
        toDate: inputs.toDate,
        shouldCancel: () => cancelRequestedRef.current || databaseChanged,
        onProgress: (progress) => {
          const elapsedMs = Date.now() - scanStartedAt;
          setStatus(formatScannerProgress({
            ...progress,
            symbol: `${progress.exchange}:${progress.symbol}`,
            elapsedMs,
            remainingMs: elapsedMs * (progress.total / progress.completed - 1),
          }));
        },
      });
      if (databaseChanged) {
        setStatus('Formula scan cancelled because the active database changed.');
        return;
      }
      setResults(output.results);
      setErrors(output.errors);
      setActiveSection('results');
      const { matched, false: falseCount, unavailable, failed } = output.counts;
      setRunInfo({
        kind: 'Formula scan',
        scannedAt: new Date(scanStartedAt).toISOString(),
        cancelled: output.cancelled,
        symbolCount: targets.length,
        skippedCount: unavailable + failed,
        dataDates: [],
        toDate: inputs.toDate || null,
        priceBasis: 'adjusted',
        symbolsLabel: describeScanSymbols(inputs.universeSource, inputs.exchange, inputs.selectedWatchlists, activeInstrument),
        lookbackLabel: `${inputs.lookbackBars.toLocaleString('en-IN')} bars, latest bar`,
        ruleNames: [inputs.formulaName ?? 'Custom formula'],
        notes: [['Formula', inputs.formula]],
      });
      const status = output.cancelled ? 'Formula scan cancelled' : 'Formula scan complete';
      setStatus(`${status}. ${matched} matched · ${falseCount} false · ${unavailable} unavailable · ${failed} failed.`);
    } catch (error) {
      setStatus(databaseChanged
        ? 'Formula scan cancelled because the active database changed.'
        : error instanceof Error ? error.message : 'Formula scan failed.');
    } finally {
      unsubscribe();
      setRunning(false);
    }
  };

  // DS-1: one run for chart patterns and every enabled alert rule. The scanners that the
  // enabled alert rules need are added to the pattern set so a separate alert scan is not needed.
  const handleDailyScan = async () => {
    if (!canRunUniverse || running) return;
    let alertScannerIds: string[] = [];
    try {
      const settings = await readAppSettings();
      alertScannerIds = getScannerIdsForAlertRules(
        settings.eodAlertRules.filter((rule) => rule.enabled),
        allScannerIds,
      );
    } catch {
      // The run below reads settings again and reports any failure there.
    }
    const selection = resolveDailyScanSelection({
      patternSet: dailyPatternSet,
      chartPatternIds: allChartPatternIds,
      availableScannerIds: allScannerIdSet,
      alertScannerIds,
      savedPatternSets,
    });
    await handleRun({
      scannerIds: selection.scannerIds,
      chartPatternIds: selection.chartPatternIds,
      quality: dailyQuality,
    });
  };

  /** Tells two scans apart by the symbols they covered, for alerts on any scanned symbol. */
  const getAlertCheckScope = (kind: 'daily' | 'run'): AlertCheckScope => ({
    exchange,
    universe:
      universeSource === 'active-chart'
        ? ''
        : universeSource === 'watchlists'
          ? `watchlists:${exchange}:${[...selectedWatchlistIds].sort((a, b) => a - b).join(',')}`
          : `${kind === 'daily' ? 'daily' : `first-${maxSymbols}`}:${exchange}`,
  });

  /** Backtester plan, section 6.8. Asked before the results of the last scan are cleared. */
  const isKeptOutByBacktest = async (): Promise<boolean> => {
    if (!(await isBacktestRunning())) return false;
    setStatus(BACKTEST_RUNNING_MESSAGE);
    setRunning(false);
    return true;
  };

  const handleRun = async (daily?: DailyScanRunSettings) => {
    if (!canRunUniverse || running) return;
    // DS-1: a Daily Scan runs this same pipeline with fixed, simple settings instead of the
    // Run tab's controls: latest bar, developing setups, adjusted prices, native backend.
    const runScannerIds = daily ? daily.scannerIds : selectedScannerIds;
    const runChartPatternIds = daily ? daily.chartPatternIds : selectedChartPatternIds;
    const runIncludeDeveloping = daily ? true : includeDevelopingPatterns;
    const runToDate = daily ? '' : toDate;
    const runNativeEnabled = daily ? true : nativeScannerEnabled;
    const runCacheEnabled = daily ? true : scanCacheEnabled;
    const api = getDesktopApi();
    if (!api) {
      setStatus('Desktop API bridge is unavailable.');
      return;
    }
    if (!snapshot?.activeDatabasePath) {
      setStatus('Open a database before running a scan.');
      return;
    }
    if (universeSource === 'watchlists' && selectedWatchlists.length === 0) {
      setStatus('Select at least one watchlist.');
      return;
    }
    if (runScannerIds.length === 0) {
      setStatus(daily ? 'The Daily Scan pattern set has no available scanners.' : 'Select at least one scanner.');
      return;
    }

    const effectiveLookbackBars: ScannerLookbackBars = daily
      ? DAILY_SCAN_LOOKBACK_BARS
      : lookbackBars === null
        ? null
        : parseLookbackBars(lookbackInput, lookbackBars);
    if (!daily && effectiveLookbackBars !== null) {
      setLookbackBars(effectiveLookbackBars);
      setLookbackInput(String(effectiveLookbackBars));
      setLookbackPreset(getLookbackPresetValue(effectiveLookbackBars));
    }
    const effectiveEvaluateHistory = daily ? false : isHistoricalSearchMode(searchMode);

    cancelRequestedRef.current = false;
    const scanDatabasePath = snapshot.activeDatabasePath;
    const scanPriceBasis: NativePriceBasis = daily ? 'adjusted' : priceBasis;
    // AUD-E-05: every scan path stops and discards its output if the database changes.
    const databaseGuard = createScanDatabaseGuard(scanDatabasePath, useChartStore);
    const nativeCustomSelection = runNativeEnabled && runScannerIds.includes(ACTIVE_CUSTOM_SIGNAL_SCANNER_ID);
    const scanSignals = runScannerIds.includes(ACTIVE_CUSTOM_SIGNAL_SCANNER_ID)
      ? selectScannableSignalRules(signalRules, findChartIndicatorName)
      : { rules: [], refused: [] };
    const scanSignalRules = nativeCustomSelection ? structuredClone(scanSignals.rules) : scanSignals.rules;
    setRunning(true);
    if (
      runNativeEnabled &&
      canRunNatively(runScannerIds, undefined, effectiveEvaluateHistory, effectiveLookbackBars) &&
      (await isKeptOutByBacktest())
    ) {
      databaseGuard.dispose();
      return;
    }
    setStatus(
      effectiveEvaluateHistory
        ? effectiveLookbackBars === null
          ? 'Preparing complete historical scanner inputs...'
          : `Preparing historical scanner inputs (${effectiveLookbackBars} bars)...`
        : 'Preparing scanner inputs...',
    );
    setErrors([]);
    setResults([]);
    patternStatsHydrationIdRef.current += 1;
    cardBarsHydrationIdRef.current += 1;
    setPatternStatsBars(new Map());
    setCardLoadingKeys(new Set());
    setFormulaResults(false);
    setResultPriceBasis(scanPriceBasis);
    setAlertTriggers([]);
    if (daily) setDailyScanSummary(null);
    setScanTimes('');
    setRunInfo(null);
    if (effectiveEvaluateHistory) {
      setRecentOnly(false);
      setRecencyFilter('all');
    }

    try {
      const settings = await readAppSettings();
      setConfiguredAlertRules(settings.eodAlertRules);
      setAlertHistory(settings.eodAlertHistory);

      const nativeEligibleSelection =
        runNativeEnabled &&
        canRunNatively(runScannerIds, undefined, effectiveEvaluateHistory, effectiveLookbackBars);
      const customSignalCapabilities = nativeCustomSelection && nativeEligibleSelection &&
        isNativeCustomSignalSelection(runScannerIds) &&
        canPrecheckNativeAlertRules(settings.eodAlertRules, effectiveEvaluateHistory)
        ? await readNativeScannerCapabilities(true)
        : undefined;

      // SL-1: a whole-exchange Daily Scan lists every symbol (not the Run tab's Max symbols)
      // and is capped only at the native target limit; the summary reports any cut.
      // SL-2: it covers only symbols traded in the last 10 sessions of their exchange.
      const dailyWholeExchange = Boolean(daily) && universeSource === 'symbol-list';
      const dailyUniverse = dailyWholeExchange ? await listDailyScanUniverse(api, exchange) : null;
      const listedTargets = dailyUniverse
        ? dailyUniverse.targets
        : await resolveScannerTargets(api, {
          exchange,
          universeSource,
          activeInstrument,
          selectedWatchlists,
          maxSymbols,
        });
      const dailyTargetCap = dailyWholeExchange ? capDailyScanTargets(listedTargets) : null;
      const targets = dailyTargetCap ? dailyTargetCap.targets : listedTargets;
      if (targets.length === 0) {
        setStatus('No symbols available for the selected universe.');
        return;
      }

      setStatus(
        effectiveEvaluateHistory
          ? effectiveLookbackBars === null
            ? `Scanning ${targets.length} symbol${targets.length === 1 ? '' : 's'} across all history (historical matches)...`
            : `Scanning ${targets.length} symbol${targets.length === 1 ? '' : 's'} across ${effectiveLookbackBars} bars (historical matches)...`
          : `Scanning ${targets.length} symbol${targets.length === 1 ? '' : 's'} (latest bar)...`,
      );
      const scannedAt = new Date().toISOString();
      const scanStartedAt = Date.now();
      // Read beside the scan: which symbols have no bar for the latest session. A scan up to a
      // chosen date is about that date, so it is not compared with the latest one.
      const sessionsRead = runToDate ? Promise.resolve(new Map<string, ExchangeSessions>()) : readScanSessions(api, targets);
      const builtDailyRead = readBuiltDailySymbols(api, targets);
      let lastProgressStatusAt = 0;
      const shouldCancel = () => cancelRequestedRef.current || databaseGuard.changed;
      // DS-1: after a Daily Scan, show the stage dashboard and chart cards with no filters.
      let qualityHiddenCount = 0;
      const describeRun = (
        sessions: ReadonlyMap<string, ExchangeSessions>,
        skippedCount: number,
        cancelled: boolean,
      ): ScanRunInfo => ({
        kind: daily ? 'Daily Scan' : 'Scan',
        scannedAt,
        cancelled,
        symbolCount: targets.length,
        skippedCount,
        dataDates: scanDataDates(sessions, targets),
        toDate: runToDate || null,
        priceBasis: scanPriceBasis,
        symbolsLabel: dailyWholeExchange
          ? `${exchange}, whole exchange`
          : describeScanSymbols(universeSource, exchange, selectedWatchlists, activeInstrument),
        lookbackLabel: `${effectiveLookbackBars === null ? 'All history' : `${effectiveLookbackBars.toLocaleString('en-IN')} bars`}, ${effectiveEvaluateHistory ? 'historical matches' : 'latest bar'}`,
        ruleNames: runScannerIds.map((id) => scannerDefinitionById.get(id)?.name ?? id),
        ...(daily
          ? {
              notes: [[
                'Daily Scan quality',
                `${DAILY_SCAN_QUALITY_OPTIONS.find((option) => option.id === daily.quality)?.label ?? daily.quality}; ${qualityHiddenCount.toLocaleString('en-IN')} lower-quality setups left out`,
              ] as const],
            }
          : {}),
      });
      const showDailyScanOutcome = (
        dailyResults: ScannerResult[],
        alertCount: number,
        cancelled: boolean,
        behindSummary: string,
      ): string => {
        // Alerts were evaluated and the cache written on the full result list; the quality
        // floor only decides what the dashboard shows.
        const shown = filterDailyScanResults(dailyResults, daily?.quality ?? 'all');
        qualityHiddenCount = shown.hiddenCount;
        setResults(shown.results);
        const outcomeSummary = formatDailyScanSummary({
          symbolCount: targets.length,
          stageCounts: summarizeLifecycleStageCounts(shown.results.filter((result) => Boolean(result.chartPattern))),
          alertCount,
          cancelled,
          hiddenCount: shown.hiddenCount,
          ...(dailyTargetCap ? { totalSymbols: dailyTargetCap.totalAvailable } : {}),
          ...(dailyUniverse
            ? { inactiveCount: dailyUniverse.inactiveCount, activeSince: dailyUniverse.activeSince }
            : {}),
        });
        const summary = [outcomeSummary, behindSummary].filter(Boolean).join(' ');
        setDailyScanSummary(summary);
        handleResetResultFilters();
        setResultsLayout('cards');
        setActiveSection('results');
        return summary;
      };
      const useNativeBackend = runNativeEnabled && (nativeEligibleSelection || nativeCustomSelection);

      // ACP-10: consult the per-database scan cache before any bars are read. Unchanged
      // symbols are served from it; only the rest are scanned below.
      const cachePlan = runCacheEnabled
        ? await planCachedPatternScan(
            {
              databasePath: scanDatabasePath,
              scannerIds: runScannerIds,
              selectedChartPatternIds: runChartPatternIds,
              includeDeveloping: runIncludeDeveloping,
              lookbackBars: effectiveLookbackBars,
              evaluateHistory: effectiveEvaluateHistory,
              toDate: runToDate || null,
              priceBasis: scanPriceBasis,
              ...(scanPriceBasis === 'adjusted'
                ? { includeDividendAdjustments: false, includeRightsAdjustments: true }
                : {}),
              nativeBackend: useNativeBackend,
              alertRules: settings.eodAlertRules,
            },
            targets,
          )
        : null;
      if (databaseGuard.changed) {
        setStatus('Scan cancelled because the active database changed. Results were discarded.');
        return;
      }
      const scanTargets = cachePlan?.active ? cachePlan.missTargets : targets;
      const cachedResults = cachePlan?.active ? cachePlan.cachedResults : [];
      if (cachePlan?.active && scanTargets.length === 0) {
        const reused = mergeCachedAndFreshResults(cachedResults, []);
        setResults(reused);
        setActiveAlertReviewTab('latest');
        setActiveSection('results');
        const builtDaily = await builtDailyRead;
        const reusedSessions = await sessionsRead;
        const behind = describeScanData(targets, reusedSessions, builtDaily, runToDate);
        if (databaseGuard.changed) {
          setResults([]);
          setStatus('Scan cancelled because the active database changed. Results were discarded.');
          return;
        }
        setBuiltDailySymbols(builtDaily);
        setErrors(behind.warnings);
        const unchangedStatus = `All ${targets.length} symbol${targets.length === 1 ? '' : 's'} unchanged since the last scan; ${reused.length} match${reused.length === 1 ? '' : 'es'} served from the scan cache (check ${cachePlan.lookupMs} ms).`;
        setStatus(daily ? `${showDailyScanOutcome(reused, 0, false, behind.summary)} ${unchangedStatus}` : [unchangedStatus, behind.summary].filter(Boolean).join(' '));
        setRunInfo(describeRun(reusedSessions, 0, false));
        return;
      }
      if (cachedResults.length > 0) setResults(cachedResults);
      const scannerRequest = {
        targets: scanTargets,
        scannerIds: runScannerIds,
        lookbackBars: effectiveLookbackBars,
        evaluateHistory: effectiveEvaluateHistory,
        executionMode,
        toDate: runToDate || null,
        priceBasis: scanPriceBasis,
        ...(scanPriceBasis === 'adjusted'
          ? { includeDividendAdjustments: false, includeRightsAdjustments: true }
          : {}),
        databasePath: scanDatabasePath,
        alertRules: settings.eodAlertRules,
        signalRules: scanSignalRules,
        shouldCancel,
      };
      if (useNativeBackend) activeNativeRunDatabaseRef.current = scanDatabasePath;
      if (runNativeEnabled && !useNativeBackend) {
        // Visible, unobtrusive fallback notice: unsupported/mixed rules stay TypeScript.
        setErrors((current) => [
          ...current,
          describeNativeUnsupportedScanners(runScannerIds, effectiveEvaluateHistory, effectiveLookbackBars) ||
            'The native backend cannot evaluate the selected scanners; using TypeScript.',
        ]);
      }
      const reportTypeScriptProgress = (
        startedAt: number,
        describe: (progress: string) => string = (progress) => progress,
      ): NonNullable<ScannerRunRequest['onProgress']> =>
        ({ completed, total, symbol, exchange: targetExchange, historyCompleted, historyTotal, resultCount }) => {
          // Keep the cancellation message until the scan has stopped.
          if (shouldCancel()) return;
          const now = Date.now();
          const endpointProgress = historyCompleted && historyTotal ? historyCompleted / historyTotal : 1;
          const overallProgress = Math.min(1, (Math.max(0, completed - 1) + endpointProgress) / total);
          const isSymbolComplete = !historyCompleted || historyCompleted === historyTotal;
          if (now - lastProgressStatusAt < 250 && !isSymbolComplete) return;
          lastProgressStatusAt = now;
          const elapsedMs = now - startedAt;
          const remainingMs = overallProgress > 0.01 ? elapsedMs * (1 - overallProgress) / overallProgress : null;
          setStatus(
            describe(formatScannerProgress({
              completed,
              total,
              symbol: `${targetExchange}:${symbol}`,
              historyCompleted,
              historyTotal,
              resultCount,
              elapsedMs,
              remainingMs,
            })),
          );
        };
      const backendStartedAt = Date.now();
      const output = useNativeBackend
        ? await runNativeOrTypeScriptScannerBatch(
            {
              ...scannerRequest,
              customSignalCapabilities,
              expectedDatabasePath: scanDatabasePath,
              getActiveDatabasePath: () =>
                useChartStore.getState().snapshot?.activeDatabasePath ?? null,
              onProgress: ({ completed, total, symbol, exchange: targetExchange, resultCount }) => {
                // Keep the cancellation message until the scan has stopped.
                if (shouldCancel()) return;
                setStatus(
                  formatScannerProgress({
                    completed,
                    total,
                    symbol: `${targetExchange}:${symbol}`,
                    resultCount,
                    elapsedMs: Date.now() - scanStartedAt,
                    remainingMs: null,
                  }),
                );
              },
              onResultChunk: (chunk) => {
                if (!cancelRequestedRef.current &&
                    useChartStore.getState().snapshot?.activeDatabasePath === scanDatabasePath) {
                  setResults((current) => [...current, ...chunk]);
                }
              },
            },
            {
              isBacktestRunning,
              runTypeScript: (reason) => {
                setStatus(formatTypeScriptFallbackProgress(reason));
                return runCoreEodScannerBatch(api, {
                  ...scannerRequest,
                  onProgress: reportTypeScriptProgress(Date.now(), (progress) =>
                    formatTypeScriptFallbackProgress(reason, progress)),
                });
              },
            },
          )
        : await runCoreEodScannerBatch(api, {
        targets: scanTargets,
        scannerIds: runScannerIds,
        lookbackBars: effectiveLookbackBars,
        evaluateHistory: effectiveEvaluateHistory,
        executionMode,
        toDate: runToDate || null,
        priceBasis: scanPriceBasis,
        ...(scanPriceBasis === 'adjusted'
          ? { includeDividendAdjustments: false, includeRightsAdjustments: true }
          : {}),
        databasePath: scanDatabasePath,
        alertRules: settings.eodAlertRules,
        signalRules: scanSignalRules,
        shouldCancel: () => cancelRequestedRef.current || databaseGuard.changed,
        onProgress: reportTypeScriptProgress(scanStartedAt),
        onResultChunk: (chunk) => {
          if (!databaseGuard.changed) setResults((current) => [...current, ...chunk]);
        },
      });

      if (useNativeBackend &&
          useChartStore.getState().snapshot?.activeDatabasePath !== scanDatabasePath) {
        cancelRequestedRef.current = true;
        setStatus('Native scan cancelled because the active database changed.');
        return;
      }
      if (databaseGuard.changed) {
        setResults([]);
        patternStatsHydrationIdRef.current += 1;
        setPatternStatsBars(new Map());
        setStatus('Scan cancelled because the active database changed. Results were discarded.');
        return;
      }

      const scoringStartedAt = Date.now();
      let finalResults = output.results;
      let finalErrors = output.errors;
      let enrichmentCancelled = false;
      // ACP-10: pattern stage alerts are evaluated from the enriched results below.
      const collectStageTransitions = hasEnabledPatternStageAlertRule(settings.eodAlertRules);
      let stageAlertTriggers: EodAlertTrigger[] = [];
      const needsChartPatternEnrichment =
        !output.cancelled &&
        (runChartPatternIds.length > 0 || output.results.some((result) => Boolean(result.chartPattern)));
      if (needsChartPatternEnrichment) {
        setStatus(
          runIncludeDeveloping && runChartPatternIds.length > 0
            ? 'Scoring chart patterns, tracking lifecycles, and checking developing setups...'
            : 'Scoring chart patterns and tracking lifecycles...',
        );
        const enrichment = await enrichScannerChartPatternResults(api, {
          results: output.results,
          targets: scanTargets,
          selectedChartPatternIds: runChartPatternIds,
          includeDeveloping: runIncludeDeveloping,
          lookbackBars: effectiveLookbackBars,
          toDate: runToDate || null,
          priceBasis: scanPriceBasis,
          ...(scanPriceBasis === 'adjusted'
            ? { includeDividendAdjustments: false, includeRightsAdjustments: true }
            : {}),
          databasePath: scanDatabasePath,
          collectStageTransitions,
          shouldCancel,
          onProgress: ({ completed, total }) => {
            if (completed % 10 === 0 || completed === total) {
              setStatus(`Scoring chart patterns and checking developing setups: ${completed} of ${total} symbols...`);
            }
          },
        });
        if (databaseGuard.changed) {
          setResults([]);
          setStatus('Scan cancelled because the active database changed. Results were discarded.');
          return;
        }
        if (!enrichment.cancelled) {
          finalResults = enrichment.results;
          if (enrichment.errors.length > 0) {
            finalErrors = [...output.errors, ...enrichment.errors];
          }
          stageAlertTriggers = evaluatePatternStageEodAlertRules(
            settings.eodAlertRules,
            enrichment.stageTransitions ?? [],
          );
        }
        enrichmentCancelled = enrichment.cancelled;
      }

      const scoringMs = Date.now() - scoringStartedAt;
      // ACP-10: save what was just scanned, then show it together with the reused results.
      let cacheStatus = cachePlan ? formatPatternScanCacheStatus(cachePlan) : '';
      if (cachePlan?.active) {
        if (!output.cancelled && !enrichmentCancelled && !cancelRequestedRef.current) {
          const storeOutcome = await storeScannedPatternResults(
            cachePlan,
            finalResults,
            cacheErrorsOfRun(output, finalErrors),
          );
          cacheStatus = formatPatternScanCacheStatus(cachePlan, storeOutcome);
        }
        if (databaseGuard.changed) {
          setResults([]);
          setStatus('Scan cancelled because the active database changed. Results were discarded.');
          return;
        }
        finalResults = mergeCachedAndFreshResults(cachedResults, finalResults);
      }

      // Lines that start before the look-back are checked on their own symbol's older bars.
      const alertsStartedAt = Date.now();
      const lineAlerts = await checkLineAlertsBeyondLookback(api, {
        ...scannerRequest,
        targets: output.cancelled ? [] : targets,
      });
      const alertsMs = Date.now() - alertsStartedAt;
      const sessions = output.cancelled ? new Map<string, ExchangeSessions>() : await sessionsRead;
      const builtDaily = await builtDailyRead;
      const behind = describeScanData(targets, sessions, output.cancelled ? [] : builtDaily, runToDate);
      const symbolCut = daily || output.cancelled ? '' : await describeSymbolCut(api, {
        universeSource,
        exchange,
        maxSymbols,
      }, targets.length);
      const checkedAlertRules = selectCheckedAlertRules(settings.eodAlertRules, {
        targets,
        scannerIds: runScannerIds,
        // UX-24: a Cancel during scoring leaves the pattern stage alerts unevaluated, so they are not recorded as checked.
        includesChartPatterns: patternStageAlertsWereChecked(runChartPatternIds.length, enrichmentCancelled),
        unreadTargets: output.unreadTargets,
        notChecked: lineAlerts.notChecked,
      });
      const alertScope = getAlertCheckScope(daily ? 'daily' : 'run');
      if (databaseGuard.changed) {
        setResults([]);
        setStatus('Scan cancelled because the active database changed. Results were discarded.');
        return;
      }
      finalErrors = [
        ...noteAlertsOnUnreadSymbols(finalErrors, checkedAlertRules, output.unreadTargets),
        ...scanSignals.refused,
        ...lineAlerts.notChecked.map(({ rule, reason }) => describeUncheckedAlert(rule, reason)),
        ...describeSkippedAlertDays(settings, checkedAlertRules, alertScope, sessions),
        ...behind.warnings,
        ...describeCalculatedPrices(output.calculatedTargets),
      ];
      const allAlertTriggers = [...output.alertTriggers, ...lineAlerts.alertTriggers, ...stageAlertTriggers];
      setResults(finalResults);
      setBuiltDailySymbols(builtDaily);
      setAlertTriggers(allAlertTriggers);
      setActiveAlertReviewTab('latest');
      setErrors(finalErrors);
      if (allAlertTriggers.length > 0) {
        // Read settings again so changes made during the scan are not overwritten.
        const latestSettings = await readAppSettings();
        if (databaseGuard.changed) {
          // Alert history from this scan must not be saved after a database switch.
          setResults([]);
          patternStatsHydrationIdRef.current += 1;
          setPatternStatsBars(new Map());
          setAlertTriggers([]);
          setStatus('Scan cancelled because the active database changed. Results were discarded.');
          return;
        }
        const nextAlertRules = applyEodAlertTriggersToRules(latestSettings.eodAlertRules, allAlertTriggers);
        const nextAlertHistory = appendEodAlertHistoryEvents(
          latestSettings.eodAlertHistory,
          createEodAlertHistoryEvents(allAlertTriggers, scannedAt),
        );
        await writeAppSettings({
          ...latestSettings,
          eodAlertRules: nextAlertRules,
          eodAlertHistory: nextAlertHistory,
        });
        setConfiguredAlertRules(nextAlertRules);
        setAlertHistory(nextAlertHistory);
      }
      if (sessions.size > 0 && checkedAlertRules.length > 0) {
        await updateAppSettings((latest) => recordCheckedAlerts(latest, checkedAlertRules, alertScope, sessions));
      }
      if (!output.cancelled && !enrichmentCancelled) {
        setScanTimes(formatScanTimes({
          totalMs: Date.now() - scanStartedAt,
          scanMs: scoringStartedAt - backendStartedAt,
          native: (output as { nativeTimes?: ScanTimes['native'] }).nativeTimes,
          scoringMs,
          alertsMs,
        }));
      }
      if (daily) {
        // The Daily Scan always lands on the stage dashboard; alerts are announced, not opened.
        const summary = showDailyScanOutcome(
          finalResults,
          allAlertTriggers.length,
          output.cancelled || enrichmentCancelled,
          behind.summary,
        );
        // Never hide that the native backend was not used: it explains a slow run.
        const backendNote =
          'backend' in output && output.backend === 'typescript-fallback'
            ? formatNativeScannerStatus(output as Parameters<typeof formatNativeScannerStatus>[0], scanTargets.length)
            : '';
        setStatus([summary, backendNote, cacheStatus].filter(Boolean).join(' '));
        if (allAlertTriggers.length > 0) {
          addToast(
            `${allAlertTriggers.length} alert${allAlertTriggers.length === 1 ? '' : 's'} triggered by the Daily Scan. Open Alerts to review.`,
            'info',
            'Alerts',
          );
        }
      } else {
        setActiveSection(allAlertTriggers.length > 0 ? 'alerts' : 'results');
        // UX-24: a Cancel during scoring is a cancelled scan too. The matches found so far stay.
        const completionStatus = enrichmentCancelled && !output.cancelled
          ? formatScoringCancelledStatus(finalResults.length)
          : formatScannerCompletionStatus(
              { ...output, results: finalResults, errors: finalErrors },
              scanTargets.length,
            );
        setStatus([completionStatus, symbolCut, behind.summary, cacheStatus].filter(Boolean).join(' '));
      }
      setRunInfo(describeRun(sessions, output.unreadTargets?.length ?? 0, output.cancelled || enrichmentCancelled));
    } catch (error) {
      setStatus(error instanceof Error ? error.message : 'Scanner run failed.');
    } finally {
      databaseGuard.dispose();
      activeNativeRunDatabaseRef.current = null;
      setRunning(false);
    }
  };

  const handleRunAlertScan = async () => {
    if (!canRunUniverse || running) return;
    const api = getDesktopApi();
    if (!api) {
      setStatus('Desktop API bridge is unavailable.');
      return;
    }
    if (!snapshot?.activeDatabasePath) {
      setStatus('Open a database before running an alert scan.');
      return;
    }
    if (universeSource === 'watchlists' && selectedWatchlists.length === 0) {
      setStatus('Select at least one watchlist for the alert scan.');
      return;
    }

    cancelRequestedRef.current = false;
    const scanDatabasePath = snapshot.activeDatabasePath;
    // AUD-E-05: stop and discard the alert scan if the database changes while it runs.
    const databaseGuard = createScanDatabaseGuard(scanDatabasePath, useChartStore);
    setRunning(true);
    // Some alerts are checked in TypeScript, which is not known yet here. They wait too.
    if (nativeScannerEnabled && lookbackBars !== null && (await isKeptOutByBacktest())) {
      databaseGuard.dispose();
      return;
    }
    setStatus('Preparing alert scan...');
    setErrors([]);
    setAlertTriggers([]);

    try {
      const settings = await readAppSettings();
      const enabledAlertRules = settings.eodAlertRules.filter((rule) => rule.enabled);
      setConfiguredAlertRules(settings.eodAlertRules);
      setAlertHistory(settings.eodAlertHistory);
      if (enabledAlertRules.length === 0) {
        setStatus('No enabled alert rules to scan.');
        return;
      }

      const universeTargets = await resolveScannerTargets(api, {
        exchange,
        universeSource,
        activeInstrument,
        selectedWatchlists,
        maxSymbols,
      });
      // An alert on one symbol is checked on that symbol whatever universe is chosen here.
      const plan = planAlertScan(enabledAlertRules, universeTargets);
      const passes = [plan.universe, plan.ownSymbols].filter((pass): pass is AlertScanPass => pass !== null);
      if (passes.length === 0) {
        setErrors(plan.notChecked.map(({ rule, reason }) => describeUncheckedAlert(rule, reason)));
        setStatus('Run alert scan has nothing to check: see the data warnings for each alert.');
        return;
      }
      const symbolCount = passes.reduce((sum, pass) => sum + pass.targets.length, 0);

      setStatus(`Running alert scan on ${symbolCount} symbol${symbolCount === 1 ? '' : 's'}...`);
      const scannedAt = new Date().toISOString();
      const shouldCancel = () => cancelRequestedRef.current || databaseGuard.changed;
      const formatAlertProgress = ({
        completed,
        total,
        symbol,
        exchange: targetExchange,
      }: {
        completed: number;
        total: number;
        symbol: string;
        exchange: string;
      }) => `Scanning alerts ${completed}/${total}: ${targetExchange}:${symbol}...`;
      const effectiveAlertLookbackBars: ScannerLookbackBars =
        lookbackBars === null ? null : parseLookbackBars(lookbackInput, lookbackBars);
      if (effectiveAlertLookbackBars !== null) {
        setLookbackBars(effectiveAlertLookbackBars);
        setLookbackInput(String(effectiveAlertLookbackBars));
        setLookbackPreset(getLookbackPresetValue(effectiveAlertLookbackBars));
      }
      const alertPriceBasis = priceBasis;
      const scannedTargets = passes.flatMap((pass) => pass.targets);
      const sessionsRead = toDate
        ? Promise.resolve(new Map<string, ExchangeSessions>())
        : readScanSessions(api, scannedTargets);
      const builtDailyRead = readBuiltDailySymbols(api, scannedTargets);
      const scanSignals = selectScannableSignalRules(signalRules, findChartIndicatorName);
      let usesCustomSignals = false;
      const runAlertPass = async (pass: AlertScanPass) => {
        const alertScannerIds = getScannerIdsForAlertRules(pass.rules, allScannerIds);
        if (alertScannerIds.includes(ACTIVE_CUSTOM_SIGNAL_SCANNER_ID)) usesCustomSignals = true;
        const alertRequest = {
          targets: pass.targets,
          scannerIds: alertScannerIds,
          lookbackBars: effectiveAlertLookbackBars,
          toDate: toDate || null,
          priceBasis: alertPriceBasis,
          ...(alertPriceBasis === 'adjusted'
            ? { includeDividendAdjustments: false, includeRightsAdjustments: true }
            : {}),
          databasePath: scanDatabasePath,
          alertRules: pass.rules,
          signalRules: scanSignals.rules,
          shouldCancel,
          onProgress: (progress: Parameters<typeof formatAlertProgress>[0]) => {
            // Keep the cancellation message until the scan has stopped.
            if (!shouldCancel()) setStatus(formatAlertProgress(progress));
          },
        };
        const useNativeAlertBackend =
          nativeScannerEnabled && canRunAlertScanNatively(alertScannerIds, pass.rules, effectiveAlertLookbackBars);
        activeNativeRunDatabaseRef.current = useNativeAlertBackend ? scanDatabasePath : null;
        const output = useNativeAlertBackend
          ? await runNativeOrTypeScriptScannerBatch(
              {
                ...alertRequest,
                evaluateHistory: false,
                expectedDatabasePath: scanDatabasePath,
                getActiveDatabasePath: () =>
                  useChartStore.getState().snapshot?.activeDatabasePath ?? null,
              },
              {
                isBacktestRunning,
                runTypeScript: (reason) => {
                  setStatus(formatTypeScriptFallbackProgress(reason));
                  return runCoreEodScannerBatch(api, {
                    ...alertRequest,
                    onProgress: (progress) => {
                      // Keep the cancellation message until the scan has stopped.
                      if (!shouldCancel()) setStatus(formatTypeScriptFallbackProgress(reason, formatAlertProgress(progress)));
                    },
                  });
                },
              },
            )
          : await runCoreEodScannerBatch(api, alertRequest);
        // Lines that start before the look-back are checked on their own symbol's older bars.
        const lineAlerts = await checkLineAlertsBeyondLookback(api, {
          ...alertRequest,
          targets: output.cancelled ? [] : pass.targets,
        });
        return {
          output: {
            ...output,
            errors: noteAlertsOnUnreadSymbols(output.errors, pass.rules, output.unreadTargets),
            alertTriggers: [...output.alertTriggers, ...lineAlerts.alertTriggers],
          },
          notChecked: [...findRulesOnUnreadSymbols(pass.rules, output.unreadTargets), ...lineAlerts.notChecked],
        };
      };

      const outputs: Array<Awaited<ReturnType<typeof runAlertPass>>['output']> = [];
      const notChecked = [...plan.notChecked];
      for (const pass of passes) {
        if (shouldCancel()) break;
        try {
          const outcome = await runAlertPass(pass);
          outputs.push(outcome.output);
          notChecked.push(...outcome.notChecked);
        } catch (error) {
          // The other pass still counts; these alerts are listed as not checked.
          const reason = error instanceof Error ? error.message : 'the scan failed';
          pass.rules.forEach((rule) => notChecked.push({ rule, reason }));
        }
      }
      const output = mergeAlertScanOutputs(outputs);
      const sessions = output.cancelled ? new Map<string, ExchangeSessions>() : await sessionsRead;
      const behind = describeScanData(scannedTargets, sessions, output.cancelled ? [] : await builtDailyRead, toDate);
      const symbolCut = plan.universe && !output.cancelled ? await describeSymbolCut(api, {
        universeSource,
        exchange,
        maxSymbols,
      }, plan.universe.targets.length) : '';
      const notCheckedRuleIds = new Set(notChecked.map(({ rule }) => rule.id));
      const checkedAlertRules = enabledAlertRules.filter((rule) => !notCheckedRuleIds.has(rule.id));
      const alertScope = getAlertCheckScope('run');

      if (databaseGuard.changed) {
        setStatus('Alert scan cancelled because the active database changed. Results were discarded.');
        return;
      }
      setAlertTriggers(output.alertTriggers);
      setActiveAlertReviewTab('latest');
      setErrors([
        ...output.errors,
        ...(usesCustomSignals ? scanSignals.refused : []),
        ...notChecked.map(({ rule, reason }) => describeUncheckedAlert(rule, reason)),
        ...describeSkippedAlertDays(settings, checkedAlertRules, alertScope, sessions),
        ...behind.warnings,
        ...describeCalculatedPrices(output.calculatedTargets),
      ]);
      if (output.alertTriggers.length > 0) {
        // Read settings again so changes made during the scan are not overwritten.
        const latestSettings = await readAppSettings();
        if (databaseGuard.changed) {
          // Alert history from this scan must not be saved after a database switch.
          setAlertTriggers([]);
          setStatus('Alert scan cancelled because the active database changed. Results were discarded.');
          return;
        }
        const nextAlertRules = applyEodAlertTriggersToRules(latestSettings.eodAlertRules, output.alertTriggers);
        const nextAlertHistory = appendEodAlertHistoryEvents(
          latestSettings.eodAlertHistory,
          createEodAlertHistoryEvents(output.alertTriggers, scannedAt),
        );
        await writeAppSettings({
          ...latestSettings,
          eodAlertRules: nextAlertRules,
          eodAlertHistory: nextAlertHistory,
        });
        setConfiguredAlertRules(nextAlertRules);
        setAlertHistory(nextAlertHistory);
      }
      if (sessions.size > 0 && checkedAlertRules.length > 0) {
        await updateAppSettings((latest) => recordCheckedAlerts(latest, checkedAlertRules, alertScope, sessions));
      }
      setActiveSection('alerts');
      const summary = formatAlertScanCompletionStatus(output, symbolCount);
      const coverage = formatAlertScanCoverage({
        enabledRuleCount: enabledAlertRules.length,
        notCheckedRuleIds,
        ownSymbolCount: plan.ownSymbols?.targets.length ?? 0,
      });
      setStatus(output.cancelled ? summary : [summary, coverage, symbolCut, behind.summary].filter(Boolean).join(' '));
    } catch (error) {
      setStatus(error instanceof Error ? error.message : 'Alert scan failed.');
    } finally {
      databaseGuard.dispose();
      activeNativeRunDatabaseRef.current = null;
      setRunning(false);
    }
  };

  // IEOD-01 I7: scanner and alert results are found on daily data. A chart on
  // an intraday time frame goes to the daily chart first, where the result's
  // date and its marks can be shown.
  const showDailyChartForResult = () => {
    const store = useChartStore.getState();
    const tab = getActiveChartTab(store.chartTabs, store.activeChartTabId);
    if (!tab) return;
    const timeframe = timeframeToShowDailyResult(tab.timeframe);
    if (timeframe !== tab.timeframe) store.setTimeframe(timeframe);
  };

  const handleShowOnChart = async (result: ScannerResult) => {
    const instrument = { exchange: result.exchange, symbol: result.symbol };
    try {
      const mapEntry = scannerPatternMap?.entries.find((entry) => entry.resultKey === getScannerPatternMapResultKey(result));
      if (mapEntry) {
        selectScannerPatternMapEntry(mapEntry.id);
      }
      setStatus(`Opening ${result.exchange}:${result.symbol} on chart...`);
      showDailyChartForResult();
      await loadInstrument(instrument, null, { preserveViewport: false });

      const loadedTab = getActiveChartTab(useChartStore.getState().chartTabs, useChartStore.getState().activeChartTabId);
      if (loadedTab?.displayBars.length) {
        const barIndex = findBarIndexOnOrAfter(loadedTab.displayBars, result.date);
        if (barIndex >= 0) {
          const span = Math.max(loadedTab.visibleBarCount || 120, 20);
          scrollToViewportStart(Math.max(0, barIndex - Math.floor(span / 2)));
        }
      }

      const lifecycleStage = result.chartPattern?.lifecycle?.stage;
      const breakoutDistancePct = result.chartPattern?.lifecycle?.breakoutDistancePct;
      const candidate = {
        id: `${result.exchange}:${result.symbol}:${result.scannerId}:${result.date}:${Date.now()}`,
        instrument,
        date: result.date,
        scannerName: result.scannerName,
        scannerId: result.scannerId,
        contextBars: result.history ? 520 : undefined,
        direction: result.direction,
        score: result.score,
        levels: getScannerChartLevels(result),
        geometry: result.chartPattern?.geometry,
        ...(result.priceBasis ? { priceBasis: result.priceBasis } : {}),
        ...(lifecycleStage ? { lifecycleStage } : {}),
        ...(typeof breakoutDistancePct === 'number' ? { breakoutDistancePct } : {}),
        // Rectangle / Range is the first direct-editable pattern slice; other patterns remain transient.
        editable: result.chartPattern?.geometry?.family === 'range',
      };
      const priceBasis = loadedTab ? getLoadedScannerPriceBasis(loadedTab) : null;
      const alignedOverlay = loadedTab?.instrument && priceBasis ? resolveScannerOverlayPriceBasis(candidate, {
        instrument: loadedTab.instrument, bars: loadedTab.rawBars, priceBasis,
        databasePath: useChartStore.getState().snapshot?.activeDatabasePath ?? null,
      }) : null;
      if (!alignedOverlay) {
        useUiStore.getState().clearScannerChartOverlay();
        setStatus('This result cannot be drawn on the loaded price series. Run the scanner again with current data.');
        return;
      }
      showScannerChartOverlay(alignedOverlay);
      setStatus(`Showing ${result.scannerName} on ${result.exchange}:${result.symbol} chart.`);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to open scanner result on chart.';
      setStatus(message);
      addToast(message, 'error', 'Scanner');
    }
  };

  /** UX-13: the chart shown stays as it is, and the result opens in a tab of its own. */
  const handleShowInNewTab = (result: ScannerResult) => {
    useChartStore.getState().createChartTab();
    void handleShowOnChart(result);
  };

  const handleShowPatternMap = () => {
    showScannerPatternMap(patternMapEntries);
    setStatus(
      patternMapEntries.length > 0
        ? `Pattern Map showing ${patternMapEntries.length} pattern episode${patternMapEntries.length === 1 ? '' : 's'}.`
        : 'No pattern episodes match the current Pattern Map filters.',
    );
  };

  const handleHydratePatternStatsBars = async () => {
    if (patternStatsLoading || missingStatsTargets.length === 0) return;
    const api = getDesktopApi();
    const scanDatabasePath = snapshot?.activeDatabasePath ?? null;
    if (!api || !scanDatabasePath) {
      setStatus('Open a database before loading historical bars for pattern statistics.');
      return;
    }

    const requestId = patternStatsHydrationIdRef.current + 1;
    patternStatsHydrationIdRef.current = requestId;
    const databaseGuard = createScanDatabaseGuard(scanDatabasePath, useChartStore);
    setPatternStatsLoading(true);

    try {
      const loaded = new Map<string, EodBar[]>();
      const adjusted = resultPriceBasis === 'adjusted';
      for (const target of missingStatsTargets) {
        if (databaseGuard.changed || patternStatsHydrationIdRef.current !== requestId) {
          return;
        }
        const data = await api.getEodData({
          symbol: target.symbol,
          exchange: target.exchange,
          to: toDate || undefined,
          databasePath: scanDatabasePath,
          ...(adjusted
            ? { adjusted: true, includeDividendAdjustments: false, includeRightsAdjustments: true }
            : { adjusted: false }),
        });
        if (databaseGuard.changed || patternStatsHydrationIdRef.current !== requestId) {
          return;
        }
        const bars = scannerBarsFromEodData(target.symbol, data, null);
        if (bars.length > 0) {
          loaded.set(target.key, bars);
        }
      }
      if (!databaseGuard.changed && patternStatsHydrationIdRef.current === requestId && loaded.size > 0) {
        setPatternStatsBars((current) =>
          mergeBoundedBarCache(current, loaded, Math.max(SHARED_BAR_CACHE_MAX_ENTRIES, current.size + loaded.size)),
        );
      }
    } catch (error) {
      if (!databaseGuard.changed && patternStatsHydrationIdRef.current === requestId) {
        setStatus(error instanceof Error ? error.message : 'Failed to load bars for pattern statistics.');
      }
    } finally {
      databaseGuard.dispose();
      if (patternStatsHydrationIdRef.current === requestId) {
        setPatternStatsLoading(false);
      }
    }
  };

  const handleShowAlertOnChart = async (trigger: EodAlertTrigger) => {
    try {
      setStatus(`Opening ${trigger.exchange}:${trigger.symbol} on chart...`);
      showDailyChartForResult();
      await loadInstrument({ exchange: trigger.exchange, symbol: trigger.symbol }, null, { preserveViewport: false });

      const loadedTab = getActiveChartTab(useChartStore.getState().chartTabs, useChartStore.getState().activeChartTabId);
      if (loadedTab?.displayBars.length) {
        const barIndex = findBarIndexOnOrAfter(loadedTab.displayBars, trigger.date);
        if (barIndex >= 0) {
          const span = Math.max(loadedTab.visibleBarCount || 120, 20);
          scrollToViewportStart(Math.max(0, barIndex - Math.floor(span / 2)));
        }
      }

      setStatus(`Showing alert ${trigger.ruleName} on ${trigger.exchange}:${trigger.symbol}.`);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to open alert result on chart.';
      setStatus(message);
      addToast(message, 'error', 'Alerts');
    }
  };

  const handleCreatePatternStageAlert = async () => {
    try {
      const settings = await readAppSettings();
      const alreadyExists = settings.eodAlertRules.some(
        (rule) =>
          rule.conditionType === 'pattern_stage' &&
          rule.patternTransition === patternStageAlertTransition &&
          !rule.scannerId,
      );
      const label = formatPatternTransitionLabel(patternStageAlertTransition);
      if (alreadyExists) {
        setStatus(`A pattern stage alert for ${label} already exists.`);
        return;
      }
      const nextAlertRules = [...settings.eodAlertRules, createPatternStageAlertRule(patternStageAlertTransition)];
      await writeAppSettings({
        ...settings,
        eodAlertRules: nextAlertRules,
      });
      setConfiguredAlertRules(nextAlertRules);
      setStatus(`Pattern stage alert created for ${label}.`);
      addToast(`Pattern stage alert created for ${label}.`, 'success', 'Alerts');
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to create pattern stage alert.';
      setStatus(message);
      addToast(message, 'error', 'Alerts');
    }
  };

  const handleCreateScannerAlert = async (result: ScannerResult) => {
    try {
      const settings = await readAppSettings();
      const alreadyExists = settings.eodAlertRules.some(
        (rule) => rule.conditionType === 'scanner_match' && rule.scannerId === result.scannerId,
      );
      if (alreadyExists) {
        setStatus(`${result.scannerName} alert already exists.`);
        return;
      }
      const nextAlertRules = [...settings.eodAlertRules, createScannerMatchAlertRule(result)];
      await writeAppSettings({
        ...settings,
        eodAlertRules: nextAlertRules,
      });
      setConfiguredAlertRules(nextAlertRules);
      setStatus(`Alert created for ${result.scannerName} matches.`);
      addToast(`Alert created for ${result.scannerName} matches.`, 'success', 'Alerts');
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to create scanner alert.';
      setStatus(message);
      addToast(message, 'error', 'Alerts');
    }
  };

  const handleAddResultToWatchlist = async (watchlistId: number, instrument: InstrumentKey) => {
    const expectedDatabasePath = snapshot?.activeDatabasePath ?? null;
    if (!expectedDatabasePath) {
      const message = 'Open a database before adding symbols to a watchlist.';
      setStatus(message);
      addToast(message, 'warning', 'Watchlist');
      return;
    }

    const targetWatchlist = editableLocalWatchlists.find((candidate) => candidate.id === watchlistId);
    if (!targetWatchlist) {
      const message = 'Select an editable local watchlist to add this symbol.';
      setStatus(message);
      addToast(message, 'warning', 'Watchlist');
      return;
    }

    if (isInstrumentInWatchlist(targetWatchlist, instrument)) {
      const message = `${instrument.exchange}:${instrument.symbol} is already in "${targetWatchlist.name}".`;
      setStatus(message);
      addToast(message, 'info', 'Watchlist');
      return;
    }

    try {
      await addToWatchlist(watchlistId, instrument);
      if (useChartStore.getState().snapshot?.activeDatabasePath !== expectedDatabasePath) {
        return;
      }
      const message = `Added ${instrument.exchange}:${instrument.symbol} to "${targetWatchlist.name}".`;
      setStatus(message);
      addToast(message, 'success', 'Watchlist');
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to add symbol to watchlist.';
      setStatus(message);
      addToast(message, 'error', 'Watchlist');
    }
  };

  // The rows as shown: the cards have their own default order.
  const exportRows = !formulaResults && resultsLayout === 'cards' ? cardResults : tableResults;
  const handleExportResults = () => {
    if (!runInfo || exportRows.length === 0) return;
    const fileName = resultsCsvFileName(new Date());
    try {
      downloadCsvFile(fileName, buildResultsCsv({
        info: runInfo,
        summary: runSummary,
        rows: exportRows,
        filters: formulaResults ? [] : describeResultFilters({
          familyFilter,
          directionFilter,
          lifecycleStageFilter,
          scaleFilter,
          minScore,
          maxBreakoutDistanceInput,
          minVolumeRatioInput,
          recencyFilter,
        }),
        sort: resultSort || formulaResults || resultsLayout === 'table'
          ? describeResultSort(resultSort)
          : 'Default order of the cards: best quality first',
        groupLabel: (result) => formatResultGroupLabel(result, scannerDefinitionById),
        builtDailyKeys,
      }));
      setStatus(`Exported ${exportRows.length.toLocaleString('en-IN')} row${exportRows.length === 1 ? '' : 's'} as ${fileName}. Look in your Downloads folder.`);
    } catch (error) {
      setStatus(`The export failed: ${error instanceof Error ? error.message : 'the file could not be made'}.`);
    }
  };
  const renderSortHeader = (column: ResultSortColumn, label: string) => (
    <th
      style={thStyle}
      aria-sort={resultSort?.column === column ? (resultSort.descending ? 'descending' : 'ascending') : 'none'}
    >
      <button
        type="button"
        style={sortHeaderButtonStyle}
        title={`Sort by ${label}`}
        onClick={() => setResultSort((current) => toggleResultSort(current, column))}
      >
        {label}
        {resultSort?.column === column ? (resultSort.descending ? ' \u25BC' : ' \u25B2') : ''}
      </button>
    </th>
  );

  const handleClearScanCache = async () => {
    const databasePath = snapshot?.activeDatabasePath;
    if (!databasePath || running) return;
    const removed = await clearPatternScanCache(databasePath);
    setStatus(
      removed === null
        ? 'The scan cache could not be cleared.'
        : `Scan cache cleared (${removed} saved symbol result${removed === 1 ? '' : 's'} removed).`,
    );
  };

  // Keep the Scanner backend cell to one line; the full capability or fallback text is in the tooltip.
  const nativeBackendFallsBack =
    nativeScannerEnabled && !canRunNatively(selectedScannerIds, undefined, evaluateHistory, lookbackBars);
  const nativeBackendFallbackDetail = nativeBackendFallsBack
    ? describeNativeUnsupportedScanners(selectedScannerIds, evaluateHistory, lookbackBars)
    : '';
  const nativeBackendHint = nativeBackendFallsBack
    ? {
        summary: nativeBackendFallbackDetail ? `TS fallback: ${nativeBackendFallbackDetail}` : 'TypeScript fallback for this selection',
        detail: nativeBackendFallbackDetail || describeNativeCapability(),
      }
    : {
        summary: nativeScannerEnabled ? 'Native ready (auto TS fallback)' : 'Native off (TypeScript backend)',
        detail: describeNativeCapability(),
      };

  const renderWarningsButton = (testId: string) =>
    groupedWarnings.attention.length > 0 ? (
      <button
        type="button"
        data-testid={testId}
        style={{ ...dailyPresetButtonStyle(false), color: 'var(--red-text)', alignSelf: 'flex-start' }}
        title="Open Warnings"
        aria-label={`Open Warnings (${groupedWarnings.attention.length})`}
        onClick={() => setActiveSection('warnings')}
      >
        ⚠ {groupedWarnings.attention.length}
      </button>
    ) : null;

  return (
    <FloatingWindow id={SCANNER_WINDOW_ID} onClose={onClose}>
      <div style={bodyStyle}>
        <aside style={navStyle}>
          <div style={navTitleStyle}>Scanner</div>
          {(['daily', 'run', 'results', 'intraday', 'alerts', 'warnings', 'library', 'market-movers'] as const).map((section) => (
            <button
              key={section}
              type="button"
              style={activeSection === section ? activeNavButtonStyle : navButtonStyle}
              onClick={() => setActiveSection(section)}
            >
              <span>{formatSectionLabel(section)}</span>
              {section === 'results' && activeSection !== 'market-movers' ? (
                <span style={navCountStyle}>{displayedResults.length}</span>
              ) : null}
              {section === 'intraday' && liveScanRunning ? <span style={navCountStyle} title="A live scan is running">●</span> : null}
              {section === 'alerts' ? <span style={navCountStyle}>{configuredAlertRules.length}</span> : null}
              {section === 'warnings' && groupedWarnings.attention.length > 0 ? (
                <span style={{ ...navCountStyle, color: 'var(--red-text)' }}>{groupedWarnings.attention.length}</span>
              ) : null}
              {section === 'library' ? <span style={navCountStyle}>{scannerDefinitions.length}</span> : null}
            </button>
          ))}
        </aside>

        {/* SA-2: tighter padding on the Results tab so the cards get the height. */}
        <div style={activeSection === 'results' ? resultsWorkspaceStyle : workspaceStyle}>
          {REFRESH_NOTICE_SECTIONS.has(activeSection) ? <ScannerRefreshNotice /> : null}
          {activeSection !== 'alerts' && activeSection !== 'intraday' ? (
            <div style={workspaceHeaderStyle}>
              <div style={metaStyle}>
                {/* LA-1: one line; the full status (backend and cache notes) is in the tooltip. */}
                <span
                  role="status"
                  style={statusLineStyle}
                  title={activeSection === 'market-movers' ? undefined : [status, scanTimes].filter(Boolean).join(' ') || undefined}
                >
                  {activeSection === 'market-movers'
                    ? 'Market Movers ranks completed daily bars and does not modify the database.'
                    : status || 'Core EOD Scanner reads completed daily bars and does not modify the database.'}
                </span>
                {activeSection === 'results' ? null : activeSection === 'market-movers' ? (
                  <span>Universe, as-of date, and scan accounting are shown in the Market Movers panel below.</span>
                ) : showStandardUniverse && universeSource === 'watchlists' && selectedWatchlists.length > 0 ? (
                  <span>Selected watchlists: {formatSelectedWatchlistLabel(selectedWatchlists)}</span>
                ) : showStandardUniverse && selectedWatchlist ? (
                  <span>Current watchlist: {selectedWatchlist.name}</span>
                ) : null}
                {scanTimes && activeSection !== 'results' && activeSection !== 'market-movers' ? (
                  <span data-testid="scanner-scan-times">{scanTimes}</span>
                ) : null}
                {activeInstrument && activeSection !== 'results' ? (
                  <span>Active chart: {activeInstrument.exchange}:{activeInstrument.symbol}</span>
                ) : null}
              </div>
            </div>
          ) : null}

          {activeSection === 'daily' ? (
            <div style={runTabScrollStyle} data-testid="scanner-daily-section">
              <div style={scannerInfoStyle}>
                <strong>Daily Scan</strong>
                <span>
                  One run for chart patterns on the latest completed bar, developing setups, and every enabled alert rule. Uses adjusted prices.
                </span>
              </div>
              <div style={dailyScanControlsStyle}>
                <label style={fieldStyle}>
                  <span style={labelStyle}>Exchange</span>
                  <select
                    style={inputStyle}
                    value={exchange}
                    onChange={(event) => setExchange(event.target.value)}
                    disabled={running}
                  >
                    {!exchange && <option value="" disabled>Select exchange...</option>}
                    {exchangeOptions.map((item) => (
                      <option key={item} value={item}>
                        {item}
                      </option>
                    ))}
                  </select>
                </label>
                <div style={fieldStyle}>
                  <span style={labelStyle}>Scan</span>
                  <select
                    style={inputStyle}
                    data-testid="scanner-daily-universe"
                    value={universeSource}
                    onChange={(event) => setUniverseSource(event.target.value as UniverseSource)}
                    disabled={running}
                  >
                    <option value="watchlists">My watchlists</option>
                    <option value="symbol-list">
                      {formatDailyWholeExchangeLabel(dailyExchangeSymbolCount)}
                    </option>
                    <option value="active-chart">Active chart only</option>
                  </select>
                </div>
                {universeSource === 'watchlists' ? (
                  <div style={fieldStyle}>
                    <span style={labelStyle}>Watchlists</span>
                    <DismissibleDetails style={multiSelectStyle}>
                      <summary style={multiSelectSummaryStyle}>{formatSelectedWatchlistLabel(selectedWatchlists)}</summary>
                      <div style={multiSelectPanelStyle}>
                        {watchlists.length === 0 ? (
                          <div style={multiSelectEmptyStyle}>No watchlists available.</div>
                        ) : (
                          <>
                            <label style={multiSelectOptionStyle}>
                              <input
                                type="checkbox"
                                checked={watchlists.length > 0 && selectedWatchlistIds.length === watchlists.length}
                                onChange={toggleAllWatchlists}
                              />
                              <span>All watchlists</span>
                              <span style={multiSelectMetaStyle}>{watchlists.length}</span>
                            </label>
                            {watchlists.map((watchlist) => (
                              <label key={watchlist.id} style={multiSelectOptionStyle}>
                                <input
                                  type="checkbox"
                                  checked={selectedWatchlistIds.includes(watchlist.id)}
                                  onChange={() => toggleWatchlist(watchlist.id)}
                                />
                                <span>{watchlist.name}</span>
                                <span style={multiSelectMetaStyle}>{watchlist.items.length}</span>
                              </label>
                            ))}
                          </>
                        )}
                      </div>
                    </DismissibleDetails>
                  </div>
                ) : null}
                <label style={fieldStyle}>
                  <span style={labelStyle}>Show</span>
                  <select
                    style={inputStyle}
                    data-testid="scanner-daily-quality"
                    value={dailyQuality}
                    onChange={(event) => setDailyQuality(normalizeDailyScanQuality(event.target.value))}
                    disabled={running}
                  >
                    {DAILY_SCAN_QUALITY_OPTIONS.map((option) => (
                      <option key={option.id} value={option.id}>
                        {option.label}
                      </option>
                    ))}
                  </select>
                </label>
                <label style={fieldStyle}>
                  <span style={labelStyle}>Patterns</span>
                  <select
                    style={inputStyle}
                    data-testid="scanner-daily-pattern-set"
                    value={dailyPatternSet}
                    onChange={(event) =>
                      setDailyPatternSet(normalizeDailyScanPatternSet(event.target.value, savedPatternSets))
                    }
                    disabled={running}
                  >
                    {DAILY_SCAN_PATTERN_SET_OPTIONS.map((option) => (
                      <option key={option.id} value={option.id} title={option.description}>
                        {option.label}
                      </option>
                    ))}
                    {savedPatternSets.length > 0 ? (
                      <optgroup label="My sets" data-testid="scanner-daily-my-pattern-sets">
                        {savedPatternSets.map((set) => (
                          <option key={set.id} value={set.id} title={`${set.scannerIds.length} chart patterns`}>
                            {set.name}
                          </option>
                        ))}
                      </optgroup>
                    ) : null}
                  </select>
                </label>
                <button
                  type="button"
                  style={{ ...primaryButtonStyle, whiteSpace: 'nowrap' }}
                  data-testid="scanner-daily-run"
                  onClick={() => void handleDailyScan()}
                  disabled={running || !canRunUniverse}
                >
                  {running ? 'Scanning...' : 'Run Daily Scan'}
                </button>
                {running ? (
                  <button type="button" style={secondaryButtonStyle} onClick={requestScannerCancellation}>
                    Cancel
                  </button>
                ) : null}
              </div>
              {universeSource === 'active-chart' ? (
                <div style={scannerInfoStyle}>
                  <span>Only the active chart will be scanned. Choose My watchlists or Whole exchange to scan many symbols.</span>
                </div>
              ) : universeSource === 'watchlists' && selectedWatchlists.length === 0 ? (
                <div style={scannerInfoStyle}>
                  <span>Select at least one watchlist to scan.</span>
                </div>
              ) : null}
              {dailyScanSummary ? (
                <div style={scannerInfoStyle} data-testid="scanner-daily-summary">
                  <strong>Last Daily Scan</strong>
                  <span>{dailyScanSummary}</span>
                  <button
                    type="button"
                    style={{ ...secondaryButtonStyle, whiteSpace: 'nowrap' }}
                    onClick={() => setActiveSection('results')}
                  >
                    View results
                  </button>
                  {alertTriggers.length > 0 ? (
                    <button
                      type="button"
                      style={{ ...secondaryButtonStyle, whiteSpace: 'nowrap' }}
                      onClick={() => setActiveSection('alerts')}
                    >
                      View alerts ({alertTriggers.length})
                    </button>
                  ) : null}
                </div>
              ) : (
                <div style={scannerInfoStyle}>
                  <span>
                    After the run you land on the stage dashboard: Forming, Near Breakout, Fresh Breakout, Retest, Target Reached and Failed, with a chart card for each setup. The Run tab keeps every advanced option.
                  </span>
                </div>
              )}
            </div>
          ) : null}

          {activeSection === 'run' ? (
            <div style={filterBarStyle} role="group" aria-label="Scanner run type">
              <button
                type="button"
                style={dailyPresetButtonStyle(!formulaMode)}
                aria-pressed={!formulaMode}
                disabled={running}
                onClick={() => setFormulaMode(false)}
              >
                Standard Scan
              </button>
              <button
                type="button"
                style={dailyPresetButtonStyle(formulaMode)}
                aria-pressed={formulaMode}
                disabled={running}
                onClick={() => setFormulaMode(true)}
              >
                Custom Formula
              </button>
            </div>
          ) : null}
          <div hidden={activeSection !== 'run' || !formulaMode} style={formulaPanelStyle}>
            <ScannerFormulaPanel
              activeInstrument={activeInstrument}
              watchlists={watchlists}
              availableExchanges={availableExchanges}
              draft={formulaDraft}
              onDraftChange={(updates) => setFormulaDraft((current) => ({ ...current, ...updates }))}
              canRun={Boolean(activeDatabasePath) && workspaceHydrated}
              running={running}
              onRun={handleRunFormula}
              onCancel={() => {
                cancelRequestedRef.current = true;
                setStatus('Cancelling formula scan…');
              }}
            />
          </div>

          {activeSection === 'run' && !formulaMode ? (
            <div style={runTabScrollStyle} data-testid="scanner-run-tab-scroll">
              <div style={scannerInfoStyle}>
                <strong>Scanner Workspace</strong>
                <div style={workspaceControlsStyle}>
                  <label style={fieldStyle}>
                    <span style={labelStyle}>Workspace</span>
                    <select
                      style={inputStyle}
                      value={workspaceProfile?.activeWorkspaceId ?? ''}
                      onChange={(event) => handleWorkspaceSelection(event.target.value)}
                      disabled={!workspaceHydrated || running}
                    >
                      <option value="">Current setup (autosaved)</option>
                      {(workspaceProfile?.workspaces ?? []).map((workspace) => (
                        <option key={workspace.id} value={workspace.id}>
                          {workspace.name}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label style={fieldStyle}>
                    <span style={labelStyle}>Workspace name</span>
                    <input
                      type="text"
                      style={inputStyle}
                      value={workspaceName}
                      placeholder="Daily Chart Patterns"
                      onChange={(event) => setWorkspaceName(event.target.value)}
                      disabled={!workspaceHydrated || running}
                    />
                  </label>
                  <button type="button" style={secondaryButtonStyle} onClick={handleSaveWorkspace} disabled={!workspaceHydrated || running}>
                    Save workspace
                  </button>
                  <button type="button" style={secondaryButtonStyle} onClick={handleDuplicateWorkspace} disabled={!workspaceHydrated || running}>
                    Duplicate
                  </button>
                  <button type="button" style={secondaryButtonStyle} onClick={handleRenameWorkspace} disabled={!activeSavedWorkspace || running}>
                    Rename
                  </button>
                  <button type="button" style={secondaryButtonStyle} onClick={handleDeleteWorkspace} disabled={!activeSavedWorkspace || running}>
                    Delete
                  </button>
                  <button
                    type="button"
                    style={secondaryButtonStyle}
                    onClick={handleResetWorkspace}
                    disabled={!activeSavedWorkspace || !workspaceDirty || running}
                  >
                    Reset to saved
                  </button>
                </div>
                <span>
                  {activeSavedWorkspace
                    ? `${activeSavedWorkspace.name}: ${workspaceDirty ? 'Unsaved changes' : 'Saved'}.`
                    : 'Current setup: autosaved.'}{' '}
                  Active scans, results, alerts, status, and To Date are never restored.
                </span>
              </div>
              <div style={dailyPresetBarContainerStyle}>
                <span style={dailyPresetLabelStyle}>Daily Presets:</span>
                <button
                  type="button"
                  style={dailyPresetButtonStyle(selectedScannerIds.includes('top_gainers') && selectedScannerIds.length === 1)}
                  onClick={() => handleSelectDailyPreset('top_gainers')}
                  title="Scan for Top Gainers in selected universe"
                >
                  <LineIcon name="up" size={12} /> Top Gainers
                </button>
                <button
                  type="button"
                  style={dailyPresetButtonStyle(selectedScannerIds.includes('top_losers') && selectedScannerIds.length === 1)}
                  onClick={() => handleSelectDailyPreset('top_losers')}
                  title="Scan for Top Losers in selected universe"
                >
                  <LineIcon name="down" size={12} /> Top Losers
                </button>
                <button
                  type="button"
                  style={dailyPresetButtonStyle(selectedScannerIds.includes('volume_surge') && selectedScannerIds.length === 1)}
                  onClick={() => handleSelectDailyPreset('volume_surge')}
                  title="Scan for Volume Surges (>= 1.5x 20D Avg)"
                >
                  <LineIcon name="bars" size={12} /> High Volume
                </button>
                <button
                  type="button"
                  style={dailyPresetButtonStyle(selectedScannerIds.includes('high_52w') && selectedScannerIds.length === 1)}
                  onClick={() => handleSelectDailyPreset('high_52w')}
                  title="Scan for 52-Week High Breakouts"
                >
                  <LineIcon name="high" size={12} /> 52W High
                </button>
                <button
                  type="button"
                  style={dailyPresetButtonStyle(selectedScannerIds.includes('low_52w') && selectedScannerIds.length === 1)}
                  onClick={() => handleSelectDailyPreset('low_52w')}
                  title="Scan for 52-Week Low Breakdowns"
                >
                  <LineIcon name="low" size={12} /> 52W Low
                </button>
              </div>
              <div style={dailyPresetBarContainerStyle} data-testid="scanner-ready-made-screens">
                <span style={dailyPresetLabelStyle}>Ready-Made Screens:</span>
                {READY_MADE_PATTERN_SCREENS.map((screen) => (
                  <button
                    key={screen.id}
                    type="button"
                    style={dailyPresetButtonStyle(activeReadyMadeScreenId === screen.id)}
                    aria-pressed={activeReadyMadeScreenId === screen.id}
                    disabled={running}
                    onClick={() => handleSelectReadyMadeScreen(screen)}
                    title={screen.description}
                  >
                    {screen.label}
                  </button>
                ))}
              </div>
              <div style={controlsStyle}>
                <label style={fieldStyle}>
                  <span style={labelStyle}>Exchange</span>
                  <select style={inputStyle} value={exchange} onChange={(event) => setExchange(event.target.value)}>
                    {!exchange && <option value="" disabled>Select exchange...</option>}
                    {exchangeOptions.map((item) => (
                      <option key={item} value={item}>
                        {item}
                      </option>
                    ))}
                  </select>
                </label>
                <div style={fieldStyle}>
                  <span style={labelStyle}>Universe</span>
                  <select
                    style={inputStyle}
                    value={universeSource}
                    onChange={(event) => setUniverseSource(event.target.value as UniverseSource)}
                  >
                    <option value="active-chart">Active Chart</option>
                    <option value="symbol-list">Symbol List</option>
                    <option value="watchlists">Watchlists</option>
                  </select>
                  {universeSource === 'watchlists' ? (
                    <DismissibleDetails style={multiSelectStyle}>
                      <summary style={multiSelectSummaryStyle}>{formatSelectedWatchlistLabel(selectedWatchlists)}</summary>
                      <div style={multiSelectPanelStyle}>
                        {watchlists.length === 0 ? (
                          <div style={multiSelectEmptyStyle}>No watchlists available.</div>
                        ) : (
                          <>
                            <label style={multiSelectOptionStyle}>
                              <input
                                type="checkbox"
                                checked={watchlists.length > 0 && selectedWatchlistIds.length === watchlists.length}
                                onChange={toggleAllWatchlists}
                              />
                              <span>All watchlists</span>
                              <span style={multiSelectMetaStyle}>{watchlists.length}</span>
                            </label>
                            {watchlists.map((watchlist) => (
                              <label key={watchlist.id} style={multiSelectOptionStyle}>
                                <input
                                  type="checkbox"
                                  checked={selectedWatchlistIds.includes(watchlist.id)}
                                  onChange={() => toggleWatchlist(watchlist.id)}
                                />
                                <span>{watchlist.name}</span>
                                <span style={multiSelectMetaStyle}>{watchlist.items.length}</span>
                              </label>
                            ))}
                          </>
                        )}
                      </div>
                    </DismissibleDetails>
                  ) : null}
                </div>
                <div style={fieldStyle}>
                  <span style={labelStyle}>Scanner</span>
                  <DismissibleDetails style={multiSelectStyle}>
                    <summary style={multiSelectSummaryStyle}>
                      {formatSelectedScannerLabel(selectedScannerIds.length, scannerDefinitions.length)}
                    </summary>
                    <div style={multiSelectPanelStyle}>
                      <label style={multiSelectOptionStyle}>
                        <input
                          type="checkbox"
                          checked={selectedScannerIds.length === scannerDefinitions.length}
                          onChange={toggleAllScanners}
                        />
                        <span>All scanners</span>
                        <span style={multiSelectMetaStyle}>{scannerDefinitions.length}</span>
                      </label>
                      {scannerGroups.map((group) => {
                        const groupIds = group.definitions.map((definition) => definition.id);
                        const groupSelectedCount = groupIds.filter((id) => selectedScannerIdSet.has(id)).length;
                        return (
                          <div key={group.label} style={multiSelectGroupStyle}>
                            <label style={multiSelectGroupHeaderStyle}>
                              <input
                                type="checkbox"
                                checked={groupSelectedCount === group.definitions.length}
                                onChange={() => toggleScannerGroup(group)}
                              />
                              <span>{group.label}</span>
                              <span style={multiSelectMetaStyle}>{groupSelectedCount}/{group.definitions.length}</span>
                            </label>
                            {group.definitions.map((definition) => (
                              <label key={definition.id} style={multiSelectNestedOptionStyle}>
                                <input
                                  type="checkbox"
                                  checked={selectedScannerIdSet.has(definition.id)}
                                  onChange={() => toggleScanner(definition.id)}
                                />
                                <span>{formatScannerOptionLabel(definition)}</span>
                              </label>
                            ))}
                          </div>
                        );
                      })}
                    </div>
                  </DismissibleDetails>
                </div>
                <label style={fieldStyle}>
                  <span style={labelStyle}>Data Lookback</span>
                  <select
                    style={inputStyle}
                    data-testid="scanner-lookback-select"
                    value={lookbackPreset}
                    disabled={running}
                    onChange={(event) => handleLookbackPresetChange(event.target.value)}
                  >
                    <option value="250">250 bars (~1 yr)</option>
                    <option value="800">800 bars (~3 yrs)</option>
                    <option value="2000">2,000 bars (~8 yrs)</option>
                    <option value="custom">Custom bars</option>
                    <option value="all">All history</option>
                  </select>
                  <input
                    type="number"
                    data-testid="scanner-lookback-input"
                    min={MIN_LOOKBACK_BARS}
                    style={inputStyle}
                    value={lookbackBars === null ? '' : lookbackInput}
                    disabled={lookbackBars === null || running}
                    onChange={(event) => {
                      const raw = event.target.value;
                      setLookbackInput(raw);
                      const parsed = parseLookbackDraft(raw);
                      if (parsed !== null) {
                        setLookbackBars(parsed);
                        setLookbackPreset(getLookbackPresetValue(parsed));
                      }
                    }}
                    onBlur={() => {
                      if (lookbackBars === null) return;
                      const committed = parseLookbackBars(lookbackInput, lookbackBars);
                      setLookbackBars(committed);
                      setLookbackInput(String(committed));
                      setLookbackPreset(getLookbackPresetValue(committed));
                    }}
                  />
                </label>
                <label style={fieldStyle}>
                  <span style={labelStyle}>Search Mode</span>
                  <select
                    style={inputStyle}
                    data-testid="scanner-search-mode-select"
                    value={searchMode}
                    disabled={running}
                    onChange={(event) =>
                      setSearchMode(event.target.value === 'historical' ? 'historical' : 'latest')
                    }
                  >
                    <option value="latest">Latest bar only</option>
                    <option value="historical">Historical matches (grouped)</option>
                  </select>
                </label>
                <label style={fieldStyle}>
                  <span style={labelStyle}>Max Symbols (symbol list only)</span>
                  <input
                    type="number"
                    min={1}
                    style={inputStyle}
                    value={maxSymbols}
                    onChange={(event) => setMaxSymbols(parsePositiveInteger(event.target.value, DEFAULT_MAX_SYMBOLS))}
                  />
                </label>
                <label style={fieldStyle}>
                  <span style={labelStyle}>Execution</span>
                  <select
                    style={inputStyle}
                    value={executionMode}
                    onChange={(event) => setExecutionMode(event.target.value as ScannerExecutionMode)}
                    disabled={running}
                  >
                    <option value="responsive">Responsive (default)</option>
                    <option value="fast">Fast (uses more CPU)</option>
                  </select>
                </label>
                <label style={fieldStyle}>
                  <span style={labelStyle}>Price Basis</span>
                  <select
                    style={inputStyle}
                    data-testid="scanner-price-basis-select"
                    value={priceBasis}
                    onChange={(event) => setPriceBasis(event.target.value as NativePriceBasis)}
                    disabled={running}
                  >
                    <option value="adjusted">Adjusted (Split+Bonus+Demerger+Rights)</option>
                    <option value="raw">Raw (Unadjusted)</option>
                  </select>
                </label>
                <label style={fieldStyle}>
                  <span style={labelStyle}>Scanner backend</span>
                  <label style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '12px' }}>
                    <input
                      type="checkbox"
                      checked={nativeScannerEnabled}
                      onChange={(event) => setNativeScannerEnabled(event.target.checked)}
                      disabled={running}
                    />
                    Use native (Rust) backend
                  </label>
                  <span
                    style={nativeBackendHintStyle}
                    data-testid="scanner-native-backend-hint"
                    title={nativeBackendHint.detail}
                  >
                    {nativeBackendHint.summary}
                  </span>
                </label>
                <div style={fieldStyle}>
                  <span style={labelStyle}>Scan cache</span>
                  <label
                    style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '12px' }}
                    title="Reuse saved results for symbols whose price data and corporate actions are unchanged since the last scan. Not used with a To Date, enabled alert rules, custom or plugin scanners."
                  >
                    <input
                      type="checkbox"
                      data-testid="scanner-scan-cache-checkbox"
                      checked={scanCacheEnabled}
                      onChange={(event) => setScanCacheEnabled(event.target.checked)}
                      disabled={running}
                    />
                    <span style={{ whiteSpace: 'nowrap' }}>Reuse unchanged</span>
                  </label>
                  <button
                    type="button"
                    style={scanCacheClearButtonStyle}
                    data-testid="scanner-scan-cache-clear"
                    title="Delete every saved scan result for this database. The next scan rescans all symbols."
                    disabled={running || !snapshot?.activeDatabasePath}
                    onClick={() => void handleClearScanCache()}
                  >
                    Clear cache
                  </button>
                </div>
                <label style={fieldStyle}>
                  <span style={labelStyle}>To Date</span>
                  <input type="date" style={inputStyle} value={toDate} onChange={(event) => setToDate(event.target.value)} />
                </label>
                {selectedChartPatternCount > 0 ? (
                  <label style={checkboxFieldStyle} title="Include latest-bar Developing and Near-Breakout chart-pattern candidates alongside confirmed matches.">
                    <input
                      type="checkbox"
                      data-testid="scanner-include-developing-checkbox"
                      checked={includeDevelopingPatterns}
                      onChange={(event) => setIncludeDevelopingPatterns(event.target.checked)}
                      disabled={running}
                    />
                    <span>Include developing patterns</span>
                  </label>
                ) : null}
                <button type="button" style={primaryButtonStyle} onClick={() => void handleRun()} disabled={running || !canRunUniverse}>
                  {running
                    ? 'Scanning...'
                    : evaluateHistory
                      ? lookbackBars === null
                        ? 'Run full history scan'
                        : 'Run historical scan'
                      : 'Scan'}
                </button>
                {running ? (
                  <button type="button" style={secondaryButtonStyle} onClick={requestScannerCancellation}>
                    Cancel
                  </button>
                ) : null}
              </div>
              {evaluateHistory ? (
                <div style={scannerInfoStyle}>
                  <strong>
                    Historical evaluation ({lookbackBars === null ? 'All history' : `Last ${lookbackBars.toLocaleString()} bars`})
                  </strong>
                  <span>Chart and candlestick patterns are evaluated at each completed historical endpoint in the selected lookback window, grouping repeated daily matches into one episode.</span>
                  <span>Core OHLCV and Daily Market scanners remain latest-bar checks.</span>
                  {workloadEstimateLoading ? <span>Calculating historical workload…</span> : null}
                  {workloadEstimate ? (
                    <span>
                      Historical scan: {workloadEstimate.targetCount} symbols × {selectedChartPatternCount} chart-pattern scanners; about{' '}
                      {workloadEstimate.estimatedHistoricalEndpoints.toLocaleString()} endpoints (sample: {workloadEstimate.sampleSymbol},{' '}
                      {workloadEstimate.sampleBarCount.toLocaleString()} bars).
                    </span>
                  ) : null}
                  <span>
                    {executionMode === 'responsive'
                      ? 'Responsive keeps Scanner and chart controls available; Cancel stops the active calculation.'
                      : 'Fast reduces worker yields and may use more CPU; Cancel still stops the active calculation.'}
                  </span>
                </div>
              ) : null}
              <div style={scannerInfoStyle}>
                {selectedScannerDefinition ? (
                  <>
                    <strong>{selectedScannerDefinition.name}</strong>
                    <span>{formatScannerMetadata(selectedScannerDefinition)}</span>
                    <span>{selectedScannerDefinition.description}</span>
                  </>
                ) : (
                  <>
                    <strong>
                      {selectedScannerIds.length === scannerDefinitions.length
                        ? 'All scanners'
                        : `${selectedScannerIds.length} scanners selected`}
                    </strong>
                    <span>{formatScannerCatalogSummary(scannerGroups)}</span>
                    <span>{formatSelectedScannerSummary(selectedScannerDefinitions)}</span>
                    <span>Runs every enabled read-only scanner against completed EOD bars.</span>
                  </>
                )}
              </div>
            </div>
          ) : null}

          {activeSection === 'results' ? (
            <div style={resultsScrollStyle} data-testid="scanner-results-scroll">
              {/* The summary of the last scan, with the order and the export at its right end. They
                  are not on the toolbar below: there they pushed its last controls to a second row. */}
              <div style={runSummaryRowStyle} data-testid="scanner-results-summary-row">
                <span style={runSummaryStyle} title={runSummary || undefined} data-testid="scanner-run-summary">{runSummary}</span>
                <select
                  style={summaryRowSelectStyle}
                  aria-label="Sort the results"
                  title="One order for the table, the cards and the export"
                  data-testid="scanner-results-sort"
                  value={resultSort?.column ?? ''}
                  onChange={(event) =>
                    setResultSort(event.target.value ? toggleResultSort(null, event.target.value as ResultSortColumn) : null)
                  }
                >
                  <option value="">Sort: default</option>
                  {RESULT_SORT_COLUMNS.map((column) => (
                    <option key={column.id} value={column.id}>Sort: {column.label}</option>
                  ))}
                </select>
                {resultSort ? (
                  <button
                    type="button"
                    style={summaryRowButtonStyle}
                    data-testid="scanner-results-sort-direction"
                    title="Turn the order around"
                    onClick={() => setResultSort({ ...resultSort, descending: !resultSort.descending })}
                  >
                    {describeResultSort(resultSort).split(', ')[1]}
                  </button>
                ) : null}
                <button
                  type="button"
                  style={summaryRowButtonStyle}
                  data-testid="scanner-results-export"
                  title="Save the shown rows, in the shown order, as a CSV file in your Downloads folder"
                  disabled={running || !runInfo || exportRows.length === 0}
                  onClick={handleExportResults}
                >
                  Export CSV
                </button>
              </div>
              {/* SA-1: everything above the cards sits on one wrapping toolbar row. Pattern Map,
                  Statistics and the data warnings open below only when their button is on. */}
              <div style={resultsToolbarStyle} data-testid="scanner-results-toolbar">
                {!formulaResults && chartPatternResults.length > 0 ? (
                  <div
                    style={stageSummaryStripStyle}
                    data-testid="scanner-stage-summary-strip"
                    role="group"
                    aria-label="Pattern lifecycle stage summary"
                  >
                    {(
                      [
                        { id: 'all', label: 'All Patterns', count: stageSummaryCounts.total },
                        { id: 'forming', label: 'Forming', count: stageSummaryCounts.forming },
                        { id: 'near-breakout', label: 'Near Breakout', count: stageSummaryCounts.nearBreakout },
                        { id: 'fresh-breakout', label: 'Fresh Breakout', count: stageSummaryCounts.freshBreakout },
                        { id: 'retest', label: 'Retest', count: stageSummaryCounts.retest },
                        { id: 'target-reached', label: 'Target Reached', count: stageSummaryCounts.targetReached },
                        { id: 'failed-expired', label: 'Failed / Expired', count: stageSummaryCounts.failedExpired },
                      ] as const
                    ).map((tile) => {
                      const active = lifecycleStageFilter === tile.id;
                      return (
                        <button
                          key={tile.id}
                          type="button"
                          data-testid={`stage-tile-${tile.id}`}
                          style={stageSummaryTileStyle(active, tile.id)}
                          aria-pressed={active}
                          onClick={() => handleStageTileClick(tile.id)}
                        >
                          <span style={stageSummaryTileLabelStyle}>{tile.label}</span>
                          <strong style={stageSummaryTileCountStyle}>{tile.count}</strong>
                        </button>
                      );
                    })}
                  </div>
                ) : null}
                {!formulaResults ? (
                  <>
                    <div
                      style={layoutToggleGroupStyle}
                      role="group"
                      aria-label="Results display layout"
                      data-testid="scanner-results-layout-toggle"
                    >
                      <button
                        type="button"
                        data-testid="scanner-layout-table-button"
                        style={dailyPresetButtonStyle(resultsLayout === 'table')}
                        aria-pressed={resultsLayout === 'table'}
                        onClick={() => setResultsLayout('table')}
                      >
                        Table View
                      </button>
                      <button
                        type="button"
                        data-testid="scanner-layout-cards-button"
                        style={dailyPresetButtonStyle(resultsLayout === 'cards')}
                        aria-pressed={resultsLayout === 'cards'}
                        onClick={() => setResultsLayout('cards')}
                      >
                        Chart Cards
                      </button>
                    </div>
                    {resultsLayout === 'cards' ? (
                      <div
                        style={layoutToggleGroupStyle}
                        role="group"
                        aria-label="Chart card size"
                        data-testid="scanner-card-size-toggle"
                      >
                        {(['small', 'medium', 'large'] as const).map((size) => (
                          <button
                            key={size}
                            type="button"
                            title={`${size[0]!.toUpperCase()}${size.slice(1)} cards`}
                            style={dailyPresetButtonStyle(cardSize === size)}
                            aria-pressed={cardSize === size}
                            onClick={() => setCardSize(size)}
                          >
                            {size === 'small' ? 'S' : size === 'medium' ? 'M' : 'L'}
                          </button>
                        ))}
                      </div>
                    ) : null}
                    {/* LA-1: the result filters live in a Filters dropdown so the cards get the space. */}
                    <DismissibleDetails style={resultFiltersDetailsStyle} data-testid="scanner-results-filters">
                      <summary style={resultFiltersSummaryStyle}>
                        Filters{activeResultFilterCount > 0 ? ` (${activeResultFilterCount})` : ''}
                      </summary>
                      <div style={resultFiltersPanelStyle}>
                    <label style={filterFieldStyle}>
                      <span style={labelStyle}>Family</span>
                      <select
                        style={filterInputStyle}
                        value={familyFilter}
                        onChange={(event) => setFamilyFilter(event.target.value as ResultFamilyFilter)}
                      >
                        <option value="all">All</option>
                        <option value="core">Core OHLCV</option>
                        <option value="gap">Gaps</option>
                        <option value="reversal">Reversals</option>
                        <option value="continuation">Continuations</option>
                        <option value="neutral-bilateral">Neutral/Bilateral</option>
                      </select>
                    </label>
                    <label style={filterFieldStyle}>
                      <span style={labelStyle}>Direction</span>
                      <select
                        style={filterInputStyle}
                        value={directionFilter}
                        onChange={(event) => setDirectionFilter(event.target.value as ResultDirectionFilter)}
                      >
                        <option value="all">All</option>
                        <option value="bullish">Bullish</option>
                        <option value="bearish">Bearish</option>
                        <option value="neutral">Neutral</option>
                      </select>
                    </label>
                    <label style={filterFieldStyle}>
                      <span style={labelStyle}>Lifecycle</span>
                      <select
                        style={filterInputStyle}
                        data-testid="scanner-lifecycle-stage-filter"
                        value={lifecycleStageFilter}
                        onChange={(event) => setLifecycleStageFilter(event.target.value as ResultLifecycleStageFilter)}
                      >
                        <option value="all">All</option>
                        <option value="developing">Developing &amp; Near Breakout</option>
                        <option value="forming">Forming (Developing)</option>
                        <option value="near-breakout">Near Breakout</option>
                        <option value="active">Active Breakout / Retest</option>
                        <option value="fresh-breakout">Fresh Breakout / Confirmed</option>
                        <option value="retest">Retest</option>
                        <option value="target-reached">Target Reached</option>
                        <option value="failed-expired">Failed / Expired</option>
                        <option value="failed">Failed only</option>
                      </select>
                    </label>
                    <label style={compactFilterFieldStyle}>
                      <span style={labelStyle}>Scale</span>
                      <select
                        style={filterInputStyle}
                        data-testid="scanner-scale-filter"
                        value={scaleFilter}
                        onChange={(event) => setScaleFilter(event.target.value as ResultScaleFilter)}
                      >
                        <option value="all">All scales</option>
                        <option value="micro">Micro</option>
                        <option value="small">Small</option>
                        <option value="medium">Medium</option>
                        <option value="large">Large</option>
                        <option value="major">Major</option>
                      </select>
                    </label>
                    {resultsLayout === 'table' ? (
                      <label style={filterFieldStyle}>
                        <span style={labelStyle}>View</span>
                        <select
                          style={filterInputStyle}
                          value={resultView}
                          onChange={(event) => setResultView(event.target.value as ResultViewPreset)}
                        >
                          <option value="compact">Compact</option>
                          <option value="pattern-detail">Pattern Detail</option>
                          <option value="values">Values</option>
                          <option value="debug">Debug</option>
                        </select>
                      </label>
                    ) : null}
                    <label style={compactFilterFieldStyle} title="Hides results with a lower score. Results without a score stay listed.">
                      <span style={labelStyle}>Min Score</span>
                      <input
                        type="number"
                        min={0}
                        max={100}
                        style={filterInputStyle}
                        value={minScore}
                        onChange={(event) => setMinScore(Math.min(100, parsePositiveInteger(event.target.value, 0, 0)))}
                      />
                    </label>
                    <label style={compactFilterFieldStyle} title="Maximum distance (%) from breakout trigger for developing / near-breakout setups">
                      <span style={labelStyle}>Max Dist %</span>
                      <input
                        type="number"
                        min={0}
                        max={100}
                        step={0.5}
                        placeholder="Any"
                        style={filterInputStyle}
                        data-testid="scanner-max-distance-input"
                        value={maxBreakoutDistanceInput}
                        onChange={(event) => setMaxBreakoutDistanceInput(event.target.value)}
                      />
                    </label>
                    <label style={compactFilterFieldStyle} title="Minimum volume ratio (e.g. 1.5 for 1.5x average volume). Leave blank to include zero-volume indices.">
                      <span style={labelStyle}>Min Vol ×</span>
                      <input
                        type="number"
                        min={0}
                        step={0.1}
                        placeholder="Any"
                        style={filterInputStyle}
                        data-testid="scanner-min-volume-ratio-input"
                        value={minVolumeRatioInput}
                        onChange={(event) => setMinVolumeRatioInput(event.target.value)}
                      />
                    </label>
                    <label style={filterFieldStyle}>
                      <span style={labelStyle}>Period</span>
                      <select
                        style={filterInputStyle}
                        data-testid="scanner-recency-filter"
                        value={recencyFilter}
                        onChange={(event) => {
                          const next = event.target.value as ResultRecencyFilter;
                          setRecencyFilter(next);
                          setRecentOnly(next !== 'all');
                        }}
                      >
                        <option value="all">All dates</option>
                        <option value="latest">Latest bar</option>
                        <option value="5d">Last 5 sessions</option>
                        <option value="10d">Last 10 sessions</option>
                        <option value="20d">Last 20 sessions</option>
                        <option value="3m">Last 3 months</option>
                        <option value="1y">Last 1 year</option>
                      </select>
                    </label>
                      </div>
                    </DismissibleDetails>
                    {hasActiveResultFilters ? (
                      <button
                        type="button"
                        style={secondaryButtonStyle}
                        data-testid="scanner-reset-filters-button"
                        onClick={handleResetResultFilters}
                      >
                        Reset filters
                      </button>
                    ) : null}
                  </>
                ) : null}
                {historicalPatternResultCount > 0 ? (
                  <button
                    type="button"
                    data-testid="scanner-pattern-map-toggle"
                    style={dailyPresetButtonStyle(patternMapPanelOpen)}
                    aria-expanded={patternMapPanelOpen}
                    title={scannerPatternMap ? 'Pattern Map is shown on the chart' : 'Pattern Map controls'}
                    onClick={() => setPatternMapPanelOpen((value) => !value)}
                  >
                    {scannerPatternMap ? 'Pattern Map \u2022' : 'Pattern Map'}
                  </button>
                ) : null}
                {chartPatternResults.length > 0 ? (
                  <button
                    type="button"
                    data-testid="scanner-statistics-toggle"
                    style={dailyPresetButtonStyle(patternStatsExpanded)}
                    aria-expanded={patternStatsExpanded}
                    title="Causal pattern outcome statistics"
                    onClick={() => setPatternStatsExpanded((value) => !value)}
                  >
                    Statistics
                  </button>
                ) : null}
                {renderWarningsButton('scanner-data-warnings-badge')}
                {!formulaResults ? (
                  <>
                    <span style={filterSummaryStyle}>
                      Showing {displayedResults.length} of {results.length} matches
                    </span>
                    <span
                      style={filterSummaryStyle}
                      title={
                        resultPriceBasis === 'adjusted'
                          ? 'Scanner results are computed on canonical adjusted prices (Split + Bonus + Demerger + Rights).'
                          : 'Scanner results are computed on raw, unadjusted prices. Splits and bonuses are not applied.'
                      }
                      data-testid="scanner-price-basis-label"
                    >
                      {resultPriceBasis === 'adjusted' ? 'Adjusted prices' : 'Raw prices'}
                    </span>
                    {displayedResults.some((result) => builtDailyKeys.has(`${result.exchange}:${result.symbol}`)) ? (
                      <span style={filterSummaryStyle} title={BUILT_DAILY_TITLE}>
                        Some symbols: built bars, unadjusted
                      </span>
                    ) : null}
                  </>
                ) : (
                  <>
                    <span style={filterSummaryStyle}>
                      Showing {displayedResults.length} of {results.length} matches
                    </span>
                    <span
                      style={filterSummaryStyle}
                      title="Formula results are computed on canonical adjusted prices (Split + Bonus + Demerger + Rights). Daily bars built from intraday data or given by a broker are not adjusted by the app."
                      data-testid="scanner-price-basis-label"
                    >
                      Adjusted prices
                    </span>
                  </>
                )}
                {/* SA-2: the card pagination lives on the toolbar; the grid has no top bar. */}
                {!formulaResults && resultsLayout === 'cards' && cardResults.length > 0 ? (
                  <div style={resultsToolbarPaginationStyle}>
                    <PatternCardPagination
                      paged={cardPagination}
                      position="toolbar"
                      onPageChange={setCardPage}
                      onPageSizeChange={setCardPageSize}
                    />
                  </div>
                ) : null}
              </div>

              {(patternMapPanelOpen && historicalPatternResultCount > 0) ||
              (patternStatsExpanded && chartPatternResults.length > 0) ? (
              <div style={resultsToolsRowStyle}>
              {patternMapPanelOpen && historicalPatternResultCount > 0 ? (
                <div style={compactToolInfoStyle} data-testid="scanner-historical-pattern-map">
                  <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8, width: '100%' }}>
                    <strong>Pattern Map</strong>
                    <span
                      style={{ whiteSpace: 'nowrap' }}
                      title="Pattern episodes the map will draw (they follow the Results filters above) / all pattern episodes in this scan"
                    >
                      {patternMapEntries.length} / {historicalPatternResultCount}
                    </span>
                    <button
                      type="button"
                      style={{ ...primaryButtonStyle, whiteSpace: 'nowrap' }}
                      onClick={handleShowPatternMap}
                    >
                      {scannerPatternMap ? 'Update Pattern Map' : 'Show Pattern Map'}
                    </button>
                    {scannerPatternMap ? (
                      <button
                        type="button"
                        style={{ ...secondaryButtonStyle, whiteSpace: 'nowrap' }}
                        onClick={clearScannerPatternMap}
                      >
                        Hide Pattern Map
                      </button>
                    ) : null}
                    {scannerPatternMap ? (
                      <button
                        type="button"
                        style={{ ...secondaryButtonStyle, whiteSpace: 'nowrap' }}
                        onClick={() => setScannerPatternMapVisibleGeometry(!scannerPatternMap.showVisibleGeometry)}
                      >
                        {scannerPatternMap.showVisibleGeometry ? 'Hide visible geometry' : 'Show visible geometry'}
                      </button>
                    ) : null}
                  </div>
                </div>
              ) : null}

              {patternStatsExpanded && chartPatternResults.length > 0 ? (
                <div
                  style={patternStatsExpanded ? { ...compactToolInfoStyle, flexBasis: '100%' } : compactToolInfoStyle}
                  data-testid="scanner-pattern-outcome-stats"
                >
                  <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8, width: '100%' }}>
                    <strong>Statistics (causal)</strong>
                    <button
                      type="button"
                      style={secondaryButtonStyle}
                      onClick={() => setPatternStatsExpanded((value) => !value)}
                    >
                      {patternStatsExpanded ? 'Hide Pattern Statistics' : 'Show Pattern Statistics'}
                    </button>
                    {patternStatsExpanded ? (
                      <>
                        <label style={checkboxFieldStyle}>
                          <input
                            type="checkbox"
                            checked={patternStatsActiveChartOnly}
                            disabled={!activeInstrument}
                            onChange={(event) => setPatternStatsActiveChartOnly(event.target.checked)}
                          />
                          <span>
                            Active chart only
                            {activeInstrument ? ` (${activeInstrument.exchange}:${activeInstrument.symbol})` : ''}
                          </span>
                        </label>
                        {missingStatsTargets.length > 0 ? (
                          <button
                            type="button"
                            style={primaryButtonStyle}
                            disabled={patternStatsLoading || !snapshot?.activeDatabasePath}
                            onClick={() => void handleHydratePatternStatsBars()}
                          >
                            {patternStatsLoading
                              ? `Loading bars (${missingStatsTargets.length})...`
                              : `Compute Forward Returns & MFE/MAE (${missingStatsTargets.length} symbol${missingStatsTargets.length === 1 ? '' : 's'})`}
                          </button>
                        ) : (
                          <span style={{ color: 'var(--text-dim)', fontSize: 11 }}>
                            All symbol bars loaded ({resultPriceBasis === 'adjusted' ? 'Adjusted' : 'Raw'}).
                          </span>
                        )}
                      </>
                    ) : null}
                  </div>
                  {patternStatsExpanded ? (
                    patternOutcomeStats && patternOutcomeStats.rows.length > 0 ? (
                      <div style={{ width: '100%', overflowX: 'auto' }}>
                        <table style={statsTableStyle}>
                          <thead>
                            <tr>
                              <th style={statsThStyle}>Pattern</th>
                              <th style={statsThNumStyle}>Total</th>
                              <th style={statsThNumStyle}>Win</th>
                              <th style={statsThNumStyle}>Loss</th>
                              <th style={statsThNumStyle}>Exp</th>
                              <th style={statsThNumStyle}>Open</th>
                              <th style={statsThNumStyle} title={WIN_RATE_RULE}>Win %</th>
                              <th style={statsThNumStyle}>Avg Bars</th>
                              {DEFAULT_OUTCOME_FORWARD_HORIZONS.map((h) => (
                                <th key={h} style={statsThNumStyle}>{`${h}d`}</th>
                              ))}
                              <th style={statsThNumStyle}>MFE</th>
                              <th style={statsThNumStyle}>MAE</th>
                            </tr>
                          </thead>
                          <tbody>
                            {patternOutcomeStats.rows.map((row) => (
                              <tr key={row.scannerId}>
                                <td style={statsTdStyle}>{row.scannerName}</td>
                                <td style={statsTdNumStyle}>{row.totalEpisodes}</td>
                                <td style={statsTdNumStyle}>{row.targetReachedCount}</td>
                                <td style={statsTdNumStyle}>{row.failedCount}</td>
                                <td style={statsTdNumStyle}>{row.expiredCount}</td>
                                <td style={statsTdNumStyle}>{row.unresolvedCount}</td>
                                <td style={statsTdNumStyle}>{formatOutcomePct(row.winRatePct, false, 1)}</td>
                                <td style={statsTdNumStyle}>
                                  {row.avgBarsToOutcome !== null ? row.avgBarsToOutcome.toFixed(1) : '—'}
                                </td>
                                {DEFAULT_OUTCOME_FORWARD_HORIZONS.map((h) => {
                                  const fwd = row.forwardReturns[h];
                                  return (
                                    <td
                                      key={h}
                                      style={statsTdNumStyle}
                                      title={fwd ? `${fwd.count} complete ${h}-bar window(s)` : undefined}
                                    >
                                      {formatOutcomePct(fwd?.meanPct ?? null, true, 1)}
                                    </td>
                                  );
                                })}
                                <td
                                  style={statsTdNumStyle}
                                  title={`${row.excursionCount} episode(s) with >= 1 post-breakout bar`}
                                >
                                  {formatOutcomePct(row.avgMfePct, true, 1)}
                                </td>
                                <td style={statsTdNumStyle}>{formatOutcomePct(row.avgMaePct, true, 1)}</td>
                              </tr>
                            ))}
                            <tr style={{ fontWeight: 700, borderTop: '2px solid var(--border)' }}>
                              <td style={statsTdStyle}>Total</td>
                              <td style={statsTdNumStyle}>{patternOutcomeStats.totals.totalEpisodes}</td>
                              <td style={statsTdNumStyle}>{patternOutcomeStats.totals.targetReachedCount}</td>
                              <td style={statsTdNumStyle}>{patternOutcomeStats.totals.failedCount}</td>
                              <td style={statsTdNumStyle}>{patternOutcomeStats.totals.expiredCount}</td>
                              <td style={statsTdNumStyle}>{patternOutcomeStats.totals.unresolvedCount}</td>
                              <td style={statsTdNumStyle}>
                                {formatOutcomePct(patternOutcomeStats.totals.winRatePct, false, 1)}
                              </td>
                              <td style={statsTdNumStyle}>
                                {patternOutcomeStats.totals.avgBarsToOutcome !== null
                                  ? patternOutcomeStats.totals.avgBarsToOutcome.toFixed(1)
                                  : '—'}
                              </td>
                              {DEFAULT_OUTCOME_FORWARD_HORIZONS.map((h) => {
                                const fwd = patternOutcomeStats.totals.forwardReturns[h];
                                return (
                                  <td key={h} style={statsTdNumStyle}>
                                    {formatOutcomePct(fwd?.meanPct ?? null, true, 1)}
                                  </td>
                                );
                              })}
                              <td style={statsTdNumStyle}>
                                {formatOutcomePct(patternOutcomeStats.totals.avgMfePct, true, 1)}
                              </td>
                              <td style={statsTdNumStyle}>
                                {formatOutcomePct(patternOutcomeStats.totals.avgMaePct, true, 1)}
                              </td>
                            </tr>
                          </tbody>
                        </table>
                        {(patternOutcomeStats.volumeBreakdowns.length > 0 ||
                          patternOutcomeStats.regimeBreakdowns.length > 0) ? (
                          <div
                            style={{
                              display: 'grid',
                              gridTemplateColumns: 'repeat(auto-fit, minmax(340px, 1fr))',
                              gap: 10,
                              marginTop: 10,
                            }}
                          >
                            {patternOutcomeStats.volumeBreakdowns.length > 0 ? (
                              <table style={statsTableStyle} data-testid="scanner-pattern-volume-breakdowns">
                                <thead>
                                  <tr>
                                    <th style={statsThStyle}>Volume Confirmation</th>
                                    <th style={statsThNumStyle}>Total</th>
                                    <th style={statsThNumStyle}>Win</th>
                                    <th style={statsThNumStyle}>Loss</th>
                                    <th style={statsThNumStyle} title={WIN_RATE_RULE}>Win %</th>
                                    <th style={statsThNumStyle}>5d</th>
                                    <th style={statsThNumStyle}>20d</th>
                                    <th style={statsThNumStyle}>MFE</th>
                                    <th style={statsThNumStyle}>MAE</th>
                                  </tr>
                                </thead>
                                <tbody>
                                  {patternOutcomeStats.volumeBreakdowns.map((item) => (
                                    <tr key={item.bucket}>
                                      <td style={statsTdStyle}>{item.label}</td>
                                      <td style={statsTdNumStyle}>{item.totalEpisodes}</td>
                                      <td style={statsTdNumStyle}>{item.targetReachedCount}</td>
                                      <td style={statsTdNumStyle}>{item.failedCount}</td>
                                      <td style={statsTdNumStyle}>{formatOutcomePct(item.winRatePct, false, 1)}</td>
                                      <td style={statsTdNumStyle}>{formatOutcomePct(item.forwardReturns[5]?.meanPct ?? null, true, 1)}</td>
                                      <td style={statsTdNumStyle}>{formatOutcomePct(item.forwardReturns[20]?.meanPct ?? null, true, 1)}</td>
                                      <td style={statsTdNumStyle}>{formatOutcomePct(item.avgMfePct, true, 1)}</td>
                                      <td style={statsTdNumStyle}>{formatOutcomePct(item.avgMaePct, true, 1)}</td>
                                    </tr>
                                  ))}
                                </tbody>
                              </table>
                            ) : null}
                            {patternOutcomeStats.regimeBreakdowns.length > 0 ? (
                              <table style={statsTableStyle} data-testid="scanner-pattern-regime-breakdowns">
                                <thead>
                                  <tr>
                                    <th style={statsThStyle}>Market Regime (50-SMA)</th>
                                    <th style={statsThNumStyle}>Total</th>
                                    <th style={statsThNumStyle}>Win</th>
                                    <th style={statsThNumStyle}>Loss</th>
                                    <th style={statsThNumStyle} title={WIN_RATE_RULE}>Win %</th>
                                    <th style={statsThNumStyle}>5d</th>
                                    <th style={statsThNumStyle}>20d</th>
                                    <th style={statsThNumStyle}>MFE</th>
                                    <th style={statsThNumStyle}>MAE</th>
                                  </tr>
                                </thead>
                                <tbody>
                                  {patternOutcomeStats.regimeBreakdowns.map((item) => (
                                    <tr key={item.regime}>
                                      <td style={statsTdStyle}>{item.label}</td>
                                      <td style={statsTdNumStyle}>{item.totalEpisodes}</td>
                                      <td style={statsTdNumStyle}>{item.targetReachedCount}</td>
                                      <td style={statsTdNumStyle}>{item.failedCount}</td>
                                      <td style={statsTdNumStyle}>{formatOutcomePct(item.winRatePct, false, 1)}</td>
                                      <td style={statsTdNumStyle}>{formatOutcomePct(item.forwardReturns[5]?.meanPct ?? null, true, 1)}</td>
                                      <td style={statsTdNumStyle}>{formatOutcomePct(item.forwardReturns[20]?.meanPct ?? null, true, 1)}</td>
                                      <td style={statsTdNumStyle}>{formatOutcomePct(item.avgMfePct, true, 1)}</td>
                                      <td style={statsTdNumStyle}>{formatOutcomePct(item.avgMaePct, true, 1)}</td>
                                    </tr>
                                  ))}
                                </tbody>
                              </table>
                            ) : null}
                          </div>
                        ) : null}
                        <div style={{ marginTop: 6, fontSize: 11, color: 'var(--text-dim)' }}>
                          Win % = Win / (Win + Loss) over resolved trades only; Expired and Open (active/developing/un-evaluated) episodes are tracked separately and incomplete forward windows are excluded. {WIN_RATE_RULE}
                        </div>
                      </div>
                    ) : (
                      <span>No chart pattern matches in the selected scope.</span>
                    )
                  ) : null}
                </div>
              ) : null}
              </div>
              ) : null}

              {!formulaResults && resultsLayout === 'cards' ? (
                <div style={resultsCardsAreaStyle}>
                <PatternChartCardGrid
                  results={cardResults}
                  cardMinWidth={PATTERN_CARD_MIN_WIDTH[cardSize]}
                  showTopPagination={false}
                  totalUnfilteredCount={results.length}
                  barsMap={effectiveStatsBarsMap}
                  loadingKeys={cardLoadingKeys}
                  page={cardPage}
                  pageSize={cardPageSize}
                  selectedResultKey={selectedPatternMapResultKey}
                  editableWatchlists={editableLocalWatchlists}
                  watchlistActionDisabled={!snapshot?.activeDatabasePath}
                  getResultKey={scannerResultKey}
                  onPageChange={setCardPage}
                  onPageSizeChange={setCardPageSize}
                  onOpenChart={(result) => void handleShowOnChart(result)}
                  onCreateAlert={(result) => void handleCreateScannerAlert(result)}
                  onAddToWatchlist={(watchlistId, instrument) =>
                    void handleAddResultToWatchlist(watchlistId, instrument)
                  }
                  onQuickView={(result) => {
                    setQuickViewKey(scannerResultKey(result));
                    // Review item 4: an open quick view comes in front of the Scanner with the new card.
                    raiseOpenWindow(PATTERN_QUICK_VIEW_WINDOW_ID);
                  }}
                />
                {quickViewKey !== null ? (
                  <PatternQuickViewWindow
                    results={cardResults}
                    resultKey={quickViewKey}
                    getResultKey={scannerResultKey}
                    pageSize={cardPageSize}
                    barsMap={effectiveStatsBarsMap}
                    loadingKeys={cardLoadingKeys}
                    editableWatchlists={editableLocalWatchlists}
                    watchlistActionDisabled={!snapshot?.activeDatabasePath}
                    onNavigate={(step) => {
                      setQuickViewKey(step.key);
                      setCardPage(step.page);
                    }}
                    onClose={() => setQuickViewKey(null)}
                    onOpenChart={(result) => void handleShowOnChart(result)}
                    onCreateAlert={(result) => void handleCreateScannerAlert(result)}
                    onAddToWatchlist={(watchlistId, instrument) =>
                      void handleAddResultToWatchlist(watchlistId, instrument)
                    }
                  />
                ) : null}
                </div>
              ) : (
                <div style={{ ...tableWrapStyle, minHeight: 260 }}>
                  <table style={tableStyle}>
                    <thead>
                      <tr>
                        {renderSortHeader('symbol', 'Symbol')}
                        {renderSortHeader('scanner', 'Scanner')}
                        {renderSortHeader('direction', 'Direction')}
                        {renderSortHeader('score', 'Score')}
                        {renderSortHeader('date', 'Date')}
                        {resultsTableView === 'compact' ? null : <th style={thStyle}>Reasons</th>}
                        {resultsTableView === 'pattern-detail' ? <th style={thStyle}>Pattern Detail</th> : null}
                        {resultsTableView === 'values' || resultsTableView === 'debug' ? <th style={thStyle}>Values</th> : null}
                        {resultsTableView === 'debug' ? (
                          <>
                            <th style={thStyle}>Scanner Id</th>
                            <th style={thStyle}>Source</th>
                            <th style={thStyle}>Generated</th>
                          </>
                        ) : null}
                        <th style={thStyle}>Chart</th>
                      </tr>
                    </thead>
                    <tbody>
                      {displayedResults.length === 0 ? (
                        <tr>
                          <td style={emptyCellStyle} colSpan={getResultViewColumnCount(resultsTableView)}>
                            {results.length === 0 ? 'No scanner matches yet.' : 'No matches for the current filters.'}
                          </td>
                        </tr>
                      ) : (
                        tableResults.map((result) => (
                          <tr
                            key={scannerResultKey(result)}
                            style={selectedPatternMapResultKey === scannerResultKey(result) ? patternMapSelectedRowStyle : undefined}
                          >
                            <td style={tdStyle}>
                              {result.exchange}:{result.symbol}
                              {builtDailyKeys.has(`${result.exchange}:${result.symbol}`) ? (
                                <div style={filterSummaryStyle} title={BUILT_DAILY_TITLE}>Built bars</div>
                              ) : null}
                            </td>
                            <td style={tdStyle}>
                              <div>{result.scannerName}</div>
                              <div style={cellMetaStyle}>
                                {formatResultGroupLabel(result, scannerDefinitionById)}
                              </div>
                            </td>
                            <td style={tdStyle}>{result.direction ?? '-'}</td>
                            <td style={tdStyle}>{result.score ?? '-'}</td>
                            <td style={tdStyle}>
                              <div>{result.date}</div>
                              {result.history ? (
                                <div style={cellMetaStyle}>
                                  {result.history.matchCount} match{result.history.matchCount === 1 ? '' : 'es'} through {result.history.lastMatchedDate}
                                </div>
                              ) : null}
                            </td>
                            {resultsTableView === 'compact' ? null : <td style={tdStyle}>{result.reasons?.join('; ') ?? ''}</td>}
                            {resultsTableView === 'pattern-detail' ? (
                              <td style={tdStyle}>
                                {result.chartPattern ? (
                                  <div style={patternDetailCellStyle}>
                                    <div style={patternDetailHeaderStyle}>
                                      {result.chartPattern.lifecycle ? (
                                        <span
                                          style={lifecycleStageBadgeStyle(result.chartPattern.lifecycle.stage)}
                                          data-testid="pattern-lifecycle-badge"
                                        >
                                          {formatLifecycleStageBadgeText(result.chartPattern.lifecycle.stage)}
                                        </span>
                                      ) : null}
                                      {formatBreakoutDistance(result.chartPattern.lifecycle) ? (
                                        <span style={patternDetailMetaChipStyle} data-testid="pattern-breakout-distance">
                                          Dist: {formatBreakoutDistance(result.chartPattern.lifecycle)}
                                        </span>
                                      ) : null}
                                      {result.chartPattern.patternScale ? (
                                        <span style={patternDetailMetaChipStyle} data-testid="pattern-scale-chip">
                                          {formatPatternScaleLabel(result.chartPattern.patternScale)}
                                          {typeof result.chartPattern.patternSpanBars === 'number'
                                            ? ` (${result.chartPattern.patternSpanBars}b)`
                                            : ''}
                                        </span>
                                      ) : null}
                                      {typeof result.chartPattern.qualityScore === 'number' ? (
                                        <span style={patternDetailMetaChipStyle} data-testid="pattern-quality-score">
                                          Quality: {result.chartPattern.qualityScore}/100
                                        </span>
                                      ) : null}
                                    </div>
                                    <div style={cellMetaStyle}>{formatPatternDetails(result)}</div>
                                  </div>
                                ) : (
                                  formatPatternDetails(result)
                                )}
                              </td>
                            ) : null}
                            {resultsTableView === 'values' || resultsTableView === 'debug' ? (
                              <td style={tdStyle}>{formatValues(result.values)}</td>
                            ) : null}
                            {resultsTableView === 'debug' ? (
                              <>
                                <td style={tdStyle}>{result.scannerId}</td>
                                <td style={tdStyle}>{result.source ?? '-'}</td>
                                <td style={tdStyle}>{formatGeneratedAt(result.generatedAt)}</td>
                              </>
                            ) : null}
                            <td style={tdStyle}>
                              <div style={rowActionsStyle}>
                                <button
                                  type="button"
                                  style={linkButtonStyle}
                                  title="Show on the chart. Ctrl+click opens a new tab."
                                  onClick={(event) => {
                                    if (event.ctrlKey || event.metaKey) handleShowInNewTab(result);
                                    else void handleShowOnChart(result);
                                  }}
                                >
                                  Show
                                </button>
                                <button
                                  type="button"
                                  style={linkButtonStyle}
                                  title="Show in a new chart tab"
                                  onClick={() => handleShowInNewTab(result)}
                                >
                                  New tab
                                </button>
                                <ScannerWatchlistMenu
                                  instrument={{ exchange: result.exchange, symbol: result.symbol }}
                                  editableWatchlists={editableLocalWatchlists}
                                  disabled={!snapshot?.activeDatabasePath}
                                  compact
                                  onAddToWatchlist={(watchlistId, instrument) =>
                                    void handleAddResultToWatchlist(watchlistId, instrument)
                                  }
                                />
                                {result.scannerId !== CUSTOM_FORMULA_SCANNER_ID ? (
                                  <button
                                    type="button"
                                    style={linkButtonStyle}
                                    onClick={() => void handleCreateScannerAlert(result)}
                                  >
                                    Alert
                                  </button>
                                ) : null}
                              </div>
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          ) : null}

          {activeSection === 'alerts' ? (
            <div style={alertSectionStackStyle}>
              <div style={alertRunPanelStyle}>
                <div style={controlsStyle}>
                  <label style={fieldStyle}>
                    <span style={labelStyle}>Exchange</span>
                    <select style={inputStyle} value={exchange} onChange={(event) => setExchange(event.target.value)}>
                      {!exchange && <option value="" disabled>Select exchange...</option>}
                      {exchangeOptions.map((item) => (
                        <option key={item} value={item}>
                          {item}
                        </option>
                      ))}
                    </select>
                  </label>
                  <div style={fieldStyle}>
                    <span style={labelStyle}>Universe</span>
                    <select
                      style={inputStyle}
                      value={universeSource}
                      onChange={(event) => setUniverseSource(event.target.value as UniverseSource)}
                    >
                      <option value="active-chart">Active Chart</option>
                      <option value="symbol-list">Symbol List</option>
                      <option value="watchlists">Watchlists</option>
                    </select>
                    {universeSource === 'watchlists' ? (
                      <DismissibleDetails style={multiSelectStyle}>
                        <summary style={multiSelectSummaryStyle}>{formatSelectedWatchlistLabel(selectedWatchlists)}</summary>
                        <div style={multiSelectPanelStyle}>
                          {watchlists.length === 0 ? (
                            <div style={multiSelectEmptyStyle}>No watchlists available.</div>
                          ) : (
                            watchlists.map((watchlist) => (
                              <label key={watchlist.id} style={multiSelectOptionStyle}>
                                <input
                                  type="checkbox"
                                  checked={selectedWatchlistIds.includes(watchlist.id)}
                                  onChange={() => toggleWatchlist(watchlist.id)}
                                />
                                <span>{watchlist.name}</span>
                                <span style={multiSelectMetaStyle}>{watchlist.items.length}</span>
                              </label>
                            ))
                          )}
                        </div>
                      </DismissibleDetails>
                    ) : null}
                  </div>
                  <label style={fieldStyle}>
                    <span style={labelStyle}>Data Lookback</span>
                    <select
                      style={inputStyle}
                      value={lookbackPreset}
                      disabled={running}
                      onChange={(event) => handleLookbackPresetChange(event.target.value)}
                    >
                      <option value="250">250 bars (~1 yr)</option>
                      <option value="800">800 bars (~3 yrs)</option>
                      <option value="2000">2,000 bars (~8 yrs)</option>
                      <option value="custom">Custom bars</option>
                      <option value="all">All history</option>
                    </select>
                    <input
                      type="number"
                      min={MIN_LOOKBACK_BARS}
                      style={inputStyle}
                      value={lookbackBars === null ? '' : lookbackInput}
                      disabled={lookbackBars === null || running}
                      onChange={(event) => {
                        const raw = event.target.value;
                        setLookbackInput(raw);
                        const parsed = parseLookbackDraft(raw);
                        if (parsed !== null) {
                          setLookbackBars(parsed);
                          setLookbackPreset(getLookbackPresetValue(parsed));
                        }
                      }}
                      onBlur={() => {
                        if (lookbackBars === null) return;
                        const committed = parseLookbackBars(lookbackInput, lookbackBars);
                        setLookbackBars(committed);
                        setLookbackInput(String(committed));
                        setLookbackPreset(getLookbackPresetValue(committed));
                      }}
                    />
                  </label>
                  <label style={fieldStyle}>
                    <span style={labelStyle}>Max symbols (symbol list only)</span>
                    <input
                      type="number"
                      min={1}
                      style={inputStyle}
                      value={maxSymbols}
                      onChange={(event) => setMaxSymbols(parsePositiveInteger(event.target.value, DEFAULT_MAX_SYMBOLS))}
                    />
                  </label>
                  <label style={fieldStyle}>
                    <span style={labelStyle}>To date</span>
                    <input
                      type="date"
                      style={inputStyle}
                      value={toDate}
                      onChange={(event) => setToDate(event.target.value)}
                    />
                  </label>
                  <label style={fieldStyle}>
                    <span style={labelStyle}>Price Basis</span>
                    <select
                      style={inputStyle}
                      value={priceBasis}
                      onChange={(event) => setPriceBasis(event.target.value as NativePriceBasis)}
                      disabled={running}
                    >
                      <option value="adjusted">Adjusted (Split+Bonus+Demerger+Rights)</option>
                      <option value="raw">Raw (Unadjusted)</option>
                    </select>
                  </label>
                  <button type="button" style={primaryButtonStyle} onClick={() => void handleRunAlertScan()} disabled={running || !canRunUniverse}>
                    {running ? 'Scanning...' : 'Run alert scan'}
                  </button>
                  {running ? (
                    <button type="button" style={secondaryButtonStyle} onClick={requestScannerCancellation}>
                      Cancel
                    </button>
                  ) : null}
                </div>
                {status ? (
                  <div role="status" style={alertStatusStyle} data-testid="scanner-alert-status">
                    {status}
                  </div>
                ) : null}
                {renderWarningsButton('scanner-alert-warnings')}
              </div>

              <div style={scannerInfoStyle} data-testid="scanner-pattern-stage-alert">
                <strong>Pattern stage alert</strong>
                <select
                  style={{ ...inputStyle, width: 'auto' }}
                  aria-label="Pattern stage transition"
                  value={patternStageAlertTransition}
                  onChange={(event) => setPatternStageAlertTransition(event.target.value as EodAlertPatternTransition)}
                >
                  {EOD_ALERT_PATTERN_TRANSITIONS.map((transition) => (
                    <option key={transition} value={transition}>
                      {formatPatternTransitionLabel(transition)}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  style={{ ...secondaryButtonStyle, whiteSpace: 'nowrap' }}
                  onClick={() => void handleCreatePatternStageAlert()}
                  disabled={running}
                >
                  Add alert
                </button>
                <span>
                  Fires when a chart pattern changes stage on the latest completed bar. Checked by the Daily Scan, or by a normal scan on the Run tab that includes chart patterns. Retest, Target Reached and Failed need Search Mode “Historical matches” on the Run tab, because latest-bar scans do not follow a pattern after its breakout. Run alert scan does not check it.
                </span>
              </div>

              <div style={scannerSectionHeaderStyle}>
                Configured rules ({configuredAlertRules.length})
              </div>
              <div style={tableWrapStyle}>
                <table style={tableStyle}>
                  <thead>
                    <tr>
                      <th style={thStyle}>Rule</th>
                      <th style={thStyle}>Scope</th>
                      <th style={thStyle}>Condition</th>
                      <th style={thStyle}>Frequency</th>
                      <th style={thStyle}>Status</th>
                      <th style={thStyle}>Last Triggered</th>
                    </tr>
                  </thead>
                  <tbody>
                    {configuredAlertRules.length === 0 ? (
                      <tr>
                        <td style={emptyCellStyle} colSpan={6}>
                          No alert rules configured. Add alerts from chart context or scanner results.
                        </td>
                      </tr>
                    ) : (
                      configuredAlertRules.map((rule) => (
                        <tr key={rule.id}>
                          <td style={tdStyle}>{formatAlertRuleName(rule)}</td>
                          <td style={tdStyle}>{formatAlertRuleScope(rule)}</td>
                          <td style={tdStyle}>{formatAlertCondition(rule)}</td>
                          <td style={tdStyle}>{formatAlertFrequency(rule.frequency, rule.scope)}</td>
                          <td style={tdStyle}>{rule.enabled ? 'Enabled' : 'Disabled'}</td>
                          <td style={tdStyle}>{rule.lastTriggeredAt ? formatGeneratedAt(rule.lastTriggeredAt) : '-'}</td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>

              <div style={alertReviewHeaderStyle}>
                <div style={alertReviewTabsStyle}>
                  <button
                    type="button"
                    style={alertReviewTabStyle(activeAlertReviewTab === 'latest')}
                    onClick={() => setActiveAlertReviewTab('latest')}
                  >
                    Latest scan matches ({alertTriggers.length})
                  </button>
                  <button
                    type="button"
                    style={alertReviewTabStyle(activeAlertReviewTab === 'history')}
                    onClick={() => setActiveAlertReviewTab('history')}
                  >
                    Alert history ({alertHistory.length})
                  </button>
                </div>
              </div>
              {activeAlertReviewTab === 'latest' ? (
                <div style={tableWrapStyle}>
                  <table style={tableStyle}>
                    <thead>
                      <tr>
                        <th style={thStyle}>Symbol</th>
                        <th style={thStyle}>Rule</th>
                        <th style={thStyle}>Condition</th>
                        <th style={thStyle}>Value</th>
                        <th style={thStyle}>Date</th>
                        <th style={thStyle}>Message</th>
                        <th style={thStyle}>Chart</th>
                      </tr>
                    </thead>
                    <tbody>
                      {alertTriggers.length === 0 ? (
                        <tr>
                          <td style={emptyCellStyle} colSpan={7}>
                            No alert matches from the latest scan.
                          </td>
                        </tr>
                      ) : (
                        alertTriggers.map((trigger) => (
                          <tr key={trigger.id}>
                            <td style={tdStyle}>{trigger.exchange}:{trigger.symbol}</td>
                            <td style={tdStyle}>{trigger.ruleName}</td>
                            <td style={tdStyle}>{trigger.condition}</td>
                            <td style={tdStyle}>{trigger.triggerValue ?? '-'}</td>
                            <td style={tdStyle}>{trigger.date}</td>
                            <td style={tdStyle}>{trigger.message}</td>
                            <td style={tdStyle}>
                              <button
                                type="button"
                                style={linkButtonStyle}
                                onClick={() => void handleShowAlertOnChart(trigger)}
                              >
                                Show
                              </button>
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              ) : (
                <div style={tableWrapStyle}>
                  <table style={tableStyle}>
                    <thead>
                      <tr>
                        <th style={thStyle}>Scan Time</th>
                        <th style={thStyle}>Symbol</th>
                        <th style={thStyle}>Date</th>
                        <th style={thStyle}>Rule</th>
                        <th style={thStyle}>Value</th>
                        <th style={thStyle}>Message</th>
                      </tr>
                    </thead>
                    <tbody>
                      {alertHistory.length === 0 ? (
                        <tr>
                          <td style={emptyCellStyle} colSpan={6}>
                            No persisted alert history yet.
                          </td>
                        </tr>
                      ) : (
                        alertHistory.slice(0, 100).map((event) => (
                          <tr key={event.id}>
                            <td style={tdStyle}>{formatGeneratedAt(event.scannedAt)}</td>
                            <td style={tdStyle}>{event.exchange}:{event.symbol}</td>
                            <td style={tdStyle}>{event.date}</td>
                            <td style={tdStyle}>{event.ruleName}</td>
                            <td style={tdStyle}>{event.triggerValue ?? '-'}</td>
                            <td style={tdStyle}>{event.message}</td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          ) : null}

          {activeSection === 'intraday' ? (
            <ScannerIntradaySection settings={intradaySettings} onSettingsChange={setIntradaySettings} />
          ) : null}

          {activeSection === 'warnings' ? (
            <ScannerWarningsSection
              warnings={groupedWarnings}
              onCopyAll={() => {
                navigator.clipboard.writeText(errors.join('\n')).then(
                  () => addToast('Data warnings copied.', 'success', 'Scanner'),
                  () => addToast('The data warnings could not be copied.', 'error', 'Scanner'),
                );
              }}
            />
          ) : null}

          {activeSection === 'library' ? (
            <div style={libraryStyle}>
              <div style={filterBarStyle}>
                <span style={filterSummaryStyle}>{formatSelectedScannerSummary(selectedScannerDefinitions)}</span>
              </div>
              <table style={libraryTableStyle}>
                <tbody>
                  {scannerGroups.map((group) => (
                    <React.Fragment key={group.label}>
                      <tr>
                        <td style={libraryGroupCellStyle} colSpan={6}>
                          <span>{group.label}</span>
                          <span>{group.definitions.length}</span>
                        </td>
                      </tr>
                      {group.definitions.map((definition) => (
                        <tr
                          key={definition.id}
                          style={
                            selectedScannerIds.length === 1 && selectedScannerIds[0] === definition.id
                              ? activeLibraryRowStyle
                              : libraryRowStyle
                          }
                          onClick={() => {
                            setSelectedScannerIds([definition.id]);
                            setActiveSection('run');
                          }}
                        >
                          <td style={libraryCellStyle}>
                            <span>{definition.name}</span>
                          </td>
                          <td style={libraryCellMutedStyle}>{definition.chartPattern?.signalDirection ?? '-'}</td>
                          <td style={libraryCellMutedStyle}>{definition.scannerType}</td>
                          <td style={libraryCellMutedStyle}>{definition.chartPattern?.reliability ?? '-'}</td>
                          <td style={libraryCellMutedStyle}>{definition.description}</td>
                        </tr>
                      ))}
                    </React.Fragment>
                  ))}
                </tbody>
              </table>
            </div>
          ) : null}

          {activeSection === 'market-movers' ? (
            <MarketMoversFullView />
          ) : null}
        </div>
      </div>
    </FloatingWindow>
  );
}

function ScannerFormulaPanel({
  activeInstrument,
  watchlists,
  availableExchanges,
  draft,
  onDraftChange,
  canRun,
  running,
  onRun,
  onCancel,
}: {
  activeInstrument: InstrumentKey | null;
  watchlists: Watchlist[];
  availableExchanges: readonly string[];
  draft: FormulaScannerDraft;
  onDraftChange: (updates: Partial<FormulaScannerDraft>) => void;
  canRun: boolean;
  running: boolean;
  onRun: (inputs: FormulaScannerInputs) => Promise<void>;
  onCancel: () => void;
}) {
  const { formula, formulaName, predicates, predicate, validationError } = draft;
  const { universeSource, exchange, selectedWatchlistIds, lookbackBars, toDate } = draft;
  const selectedWatchlists = watchlists.filter(({ id }) => selectedWatchlistIds.includes(id));
  const exchangeOptions = buildExchangeOptions(availableExchanges, exchange);

  const checkFormula = () => {
    try {
      onDraftChange({ predicates: prepareScannerFormula(formula).predicates, predicate: '', validationError: '' });
    } catch (error) {
      onDraftChange({
        predicates: [],
        predicate: '',
        validationError: error instanceof Error ? error.message : 'Unable to check the formula.',
      });
    }
  };

  return (
    <form
      style={scannerInfoStyle}
      onSubmit={(event) => {
        event.preventDefault();
        if (!canRun || running || !predicates.includes(predicate)) return;
        void onRun({
          formula,
          formulaName,
          predicate,
          universeSource,
          exchange,
          selectedWatchlists,
          lookbackBars: Number(lookbackBars),
          toDate,
        });
      }}
    >
      <fieldset style={formulaFieldsStyle} disabled={running}>
        <label style={fieldStyle}>
          <span style={labelStyle}>Name (optional)</span>
          <input style={inputStyle} value={formulaName} onChange={(event) => onDraftChange({ formulaName: event.target.value })} />
        </label>
        <label style={fieldStyle}>
          <span style={labelStyle}>Formula</span>
          <textarea
            rows={5}
            spellCheck={false}
            style={formulaCodeStyle}
            placeholder={'MA = SMA(close, 20)\nRULE = close > MA'}
            value={formula}
            onChange={(event) => onDraftChange({ formula: event.target.value, predicates: [], predicate: '', validationError: '' })}
          />
        </label>
        <div style={filterBarStyle}>
          <button type="button" style={secondaryButtonStyle} onClick={checkFormula}>Check Formula</button>
          <label style={fieldStyle}>
            <span style={labelStyle}>Match Predicate</span>
            <select
              style={inputStyle}
              value={predicate}
              disabled={predicates.length === 0}
              onChange={(event) => onDraftChange({ predicate: event.target.value })}
            >
              <option value="">Select a boolean assignment</option>
              {predicates.map((name) => <option key={name} value={name}>{name}</option>)}
            </select>
          </label>
        </div>
        {validationError ? <div role="alert" style={warningListStyle}>{validationError}</div> : null}
        <div style={formulaControlsStyle}>
          <label style={fieldStyle}>
            <span style={labelStyle}>Universe</span>
            <select
              style={inputStyle}
              value={universeSource}
              onChange={(event) => onDraftChange({ universeSource: event.target.value === 'watchlists' ? 'watchlists' : 'active-chart' })}
            >
              <option value="active-chart">Active Chart</option>
              <option value="watchlists">Watchlists</option>
            </select>
          </label>
          {universeSource === 'watchlists' ? (
            <>
              <label style={fieldStyle}>
                <span style={labelStyle}>Exchange</span>
                <select style={inputStyle} value={exchange} onChange={(event) => onDraftChange({ exchange: event.target.value })}>
                  {!exchange && <option value="" disabled>Select exchange...</option>}
                  {exchangeOptions.map((item) => (
                    <option key={item} value={item}>
                      {item}
                    </option>
                  ))}
                </select>
              </label>
              <div style={fieldStyle}>
                <span style={labelStyle}>Watchlists</span>
                <DismissibleDetails style={multiSelectStyle}>
                  <summary style={multiSelectSummaryStyle}>{formatSelectedWatchlistLabel(selectedWatchlists)}</summary>
                  <div style={multiSelectPanelStyle}>
                    {watchlists.length === 0 ? <div style={multiSelectEmptyStyle}>No watchlists available.</div> : null}
                    {watchlists.map(({ id, name }) => (
                      <label key={id} style={multiSelectOptionStyle}>
                        <input
                          type="checkbox"
                          checked={selectedWatchlistIds.includes(id)}
                          onChange={(event) => {
                            onDraftChange({
                              selectedWatchlistIds: event.target.checked
                                ? [...selectedWatchlistIds, id]
                                : selectedWatchlistIds.filter((selectedId) => selectedId !== id),
                            });
                          }}
                        />
                        <span>{name}</span>
                      </label>
                    ))}
                  </div>
                </DismissibleDetails>
              </div>
            </>
          ) : null}
          <label style={fieldStyle}>
            <span style={labelStyle}>Lookback ({MIN_LOOKBACK_BARS}–{FORMULA_LOOKBACK_MAX} bars)</span>
            <input
              type="number"
              style={inputStyle}
              required
              min={MIN_LOOKBACK_BARS}
              max={FORMULA_LOOKBACK_MAX}
              value={lookbackBars}
              onChange={(event) => onDraftChange({ lookbackBars: event.target.value })}
            />
          </label>
          <label style={fieldStyle}>
            <span style={labelStyle}>To Date (optional)</span>
            <input
              type="date"
              style={inputStyle}
              value={toDate}
              max={formulaScannerMarketDate(
                undefined,
                universeSource === 'active-chart' ? activeInstrument?.exchange : exchange,
              )}
              onChange={(event) => onDraftChange({ toDate: event.target.value })}
            />
          </label>
        </div>
        {!canRun ? <span>An open database and loaded settings are required.</span> : null}
        {canRun && universeSource === 'active-chart' && !activeInstrument ? <span>Select an active chart symbol.</span> : null}
        <div style={filterBarStyle}>
          <button
            type="submit"
            style={primaryButtonStyle}
            disabled={!canRun || !predicate || (universeSource === 'active-chart' ? !activeInstrument : !exchange.trim() || selectedWatchlists.length === 0)}
          >
            Scan Formula
          </button>
        </div>
      </fieldset>
      {running ? (
        <div style={filterBarStyle}>
          <button type="button" style={secondaryButtonStyle} onClick={onCancel}>Cancel</button>
        </div>
      ) : null}
    </form>
  );
}

function buildExchangeOptions(availableExchanges: readonly string[], selectedExchange: string): string[] {
  const base = [...availableExchanges];
  const trimmed = selectedExchange.trim();
  if (trimmed && !base.includes(selectedExchange)) {
    base.push(selectedExchange);
  }
  return base;
}

function parseOptionalPositiveFloat(value: string): number | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed) || parsed <= 0) return null;
  return parsed;
}

function formatValues(values: ScannerResult['values']): string {
  if (!values) return '';
  return Object.entries(values)
    .map(([key, value]) => `${key}: ${value ?? '-'}`)
    .join(', ');
}

function formatScannerProgress({
  completed,
  total,
  symbol,
  historyCompleted,
  historyTotal,
  resultCount,
  elapsedMs,
  remainingMs,
}: {
  completed: number;
  total: number;
  symbol: string;
  historyCompleted?: number;
  historyTotal?: number;
  resultCount?: number;
  elapsedMs: number;
  remainingMs: number | null;
}): string {
  const history = historyCompleted && historyTotal ? ` — history ${historyCompleted}/${historyTotal}` : '';
  const matches = resultCount === undefined ? '' : `; ${resultCount} matches`;
  const eta = remainingMs === null ? '' : `; ETA ${formatDuration(remainingMs)}`;
  return `Scanning ${completed}/${total}: ${symbol}${history}${matches}; elapsed ${formatDuration(elapsedMs)}${eta}...`;
}

function scannerResultKey(result: ScannerResult): string {
  const key = getScannerPatternMapResultKey(result);
  const ruleId = result.values?.rule_id;
  return result.scannerId === ACTIVE_CUSTOM_SIGNAL_SCANNER_ID && typeof ruleId === 'string' && ruleId.length > 0
    ? key + ':' + ruleId
    : key;
}

function formatPatternDetails(result: ScannerResult): string {
  const pattern = result.chartPattern;
  if (!pattern) {
    return formatValues(result.values) || '-';
  }

  const breakoutDistance = formatBreakoutDistance(pattern.lifecycle);
  return [
    pattern.lifecycle ? `stage: ${formatLifecycleStageBadgeText(pattern.lifecycle.stage)}` : null,
    breakoutDistance ? `distance: ${breakoutDistance}` : null,
    pattern.patternScale
      ? `scale: ${formatPatternScaleLabel(pattern.patternScale)}${typeof pattern.patternSpanBars === 'number' ? ` (${pattern.patternSpanBars}b)` : ''}`
      : null,
    typeof pattern.qualityScore === 'number' ? `quality: ${pattern.qualityScore}/100` : null,
    `family: ${pattern.family}`,
    `confidence: ${pattern.confidence}`,
    pattern.patternStartDate ? `start: ${pattern.patternStartDate}` : null,
    `end: ${pattern.patternEndDate}`,
    typeof pattern.breakoutLevel === 'number' ? `breakout: ${pattern.breakoutLevel}` : null,
    typeof pattern.supportLevel === 'number' ? `support: ${pattern.supportLevel}` : null,
    typeof pattern.resistanceLevel === 'number' ? `resistance: ${pattern.resistanceLevel}` : null,
    typeof pattern.necklineLevel === 'number' ? `neckline: ${pattern.necklineLevel}` : null,
    typeof pattern.targetPrice === 'number' ? `target: ${pattern.targetPrice}` : null,
    typeof pattern.stopLossPrice === 'number' ? `stopLoss: ${pattern.stopLossPrice}` : null,
    typeof pattern.potentialGainPct === 'number' ? `gain: +${pattern.potentialGainPct}%` : null,
    typeof pattern.riskRewardRatio === 'number' ? `R:R: 1:${pattern.riskRewardRatio}` : null,
    pattern.pivots?.length ? `pivots: ${pattern.pivots.length}` : null,
  ].filter(Boolean).join(', ');
}

function formatGeneratedAt(generatedAt: string): string {
  const parsed = new Date(generatedAt);
  if (Number.isNaN(parsed.getTime())) return generatedAt;
  return parsed.toLocaleString();
}

function getResultViewColumnCount(view: ResultViewPreset): number {
  if (view === 'compact') return 6;
  if (view === 'pattern-detail') return 8;
  if (view === 'debug') return 11;
  return 8;
}

function getScannerChartLevels(result: ScannerResult) {
  const pattern = result.chartPattern;
  if (!pattern) return [];
  return [
    { label: 'Breakout', value: pattern.breakoutLevel },
    { label: 'Support', value: pattern.supportLevel },
    { label: 'Resistance', value: pattern.resistanceLevel },
    { label: 'Neckline', value: pattern.necklineLevel },
  ].filter((level): level is { label: string; value: number } =>
    typeof level.value === 'number' && Number.isFinite(level.value),
  );
}

function findBarIndexOnOrAfter(bars: { date: string }[], date: string): number {
  const exactIndex = bars.findIndex((bar) => bar.date === date);
  if (exactIndex >= 0) return exactIndex;
  const nextIndex = bars.findIndex((bar) => bar.date > date);
  if (nextIndex >= 0) return nextIndex;
  return bars.length - 1;
}

function filterScannerResults(
  results: ScannerResult[],
  definitions: Map<string, ScannerDefinition>,
  options: {
    familyFilter: ResultFamilyFilter;
    directionFilter: ResultDirectionFilter;
    lifecycleStageFilter?: ResultLifecycleStageFilter;
    minScore: number;
    recentOnly: boolean;
  },
): ScannerResult[] {
  const recentCutoff = options.recentOnly ? getRecentResultCutoff(results) : null;
  return results.filter((result) => {
    const definition = definitions.get(result.scannerId);
    const family = definition?.chartPattern?.family ?? 'core';
    if (options.familyFilter !== 'all' && options.familyFilter !== family) return false;
    if (options.directionFilter !== 'all' && result.direction !== options.directionFilter) return false;
    if (options.lifecycleStageFilter && !matchesLifecycleStageFilter(result, options.lifecycleStageFilter)) return false;
    // Core and daily market rows have no score, so a score filter says nothing about them.
    const effectiveScore = result.chartPattern?.qualityScore ?? result.score;
    if (typeof effectiveScore === 'number' && effectiveScore < options.minScore) return false;
    if (recentCutoff && result.date < recentCutoff) return false;
    return true;
  });
}

function getRecentResultCutoff(results: ScannerResult[]): string | null {
  const latestDate = results.reduce<string | null>(
    (latest, result) => (latest === null || result.date > latest ? result.date : latest),
    null,
  );
  if (!latestDate) return null;
  const date = new Date(`${latestDate}T00:00:00`);
  if (Number.isNaN(date.getTime())) return null;
  date.setFullYear(date.getFullYear() - 1);
  return date.toISOString().slice(0, 10);
}

function groupScannerDefinitions(definitions: ScannerDefinition[]): ScannerGroup[] {
  const groups = new Map<string, ScannerDefinition[]>();
  definitions.forEach((definition) => {
    const label = scannerGroupLabel(definition);
    const group = groups.get(label) ?? [];
    group.push(definition);
    groups.set(label, group);
  });

  return [...groups.entries()]
    .map(([label, groupDefinitions]) => ({
      label,
      definitions: groupDefinitions,
    }))
    .sort((first, second) => scannerGroupRank(first.label) - scannerGroupRank(second.label));
}

function scannerGroupLabel(definition: ScannerDefinition): string {
  const family = definition.chartPattern?.family;
  if (!family) return 'Core OHLCV';
  if (family === 'gap') return 'Chart Patterns - Gaps';
  if (family === 'reversal') return 'Chart Patterns - Reversals';
  if (family === 'continuation') return 'Chart Patterns - Continuations';
  return 'Chart Patterns - Neutral/Bilateral';
}

function scannerGroupRank(label: string): number {
  const order = [
    'Core OHLCV',
    'Chart Patterns - Gaps',
    'Chart Patterns - Reversals',
    'Chart Patterns - Continuations',
    'Chart Patterns - Neutral/Bilateral',
  ];
  const index = order.indexOf(label);
  return index === -1 ? order.length : index;
}

function formatScannerOptionLabel(definition: ScannerDefinition): string {
  const direction = definition.chartPattern?.signalDirection;
  return direction ? `${definition.name} - ${direction}` : definition.name;
}

/** Which symbols a scan was asked to cover, for the top of an export. */
function describeScanSymbols(
  universeSource: ScannerWorkspaceConfig['universeSource'],
  exchange: string,
  watchlists: readonly Watchlist[],
  activeInstrument: InstrumentKey | null | undefined,
): string {
  if (universeSource === 'watchlists') {
    return `${watchlists.length === 1 ? 'Watchlist' : 'Watchlists'}: ${watchlists.map((watchlist) => watchlist.name).join(', ')}`;
  }
  if (universeSource === 'active-chart') {
    return activeInstrument ? `Active chart: ${activeInstrument.exchange}:${activeInstrument.symbol}` : 'Active chart';
  }
  return `${exchange} symbol list`;
}

/** The Results filters that are on, as text for an export. */
function describeResultFilters(filters: {
  familyFilter: string;
  directionFilter: string;
  lifecycleStageFilter: string;
  scaleFilter: string;
  minScore: number;
  maxBreakoutDistanceInput: string;
  minVolumeRatioInput: string;
  recencyFilter: string;
}): string[] {
  const on: string[] = [];
  if (filters.familyFilter !== 'all') on.push(`Family: ${filters.familyFilter}`);
  if (filters.directionFilter !== 'all') on.push(`Direction: ${filters.directionFilter}`);
  if (filters.lifecycleStageFilter !== 'all') on.push(`Stage: ${filters.lifecycleStageFilter}`);
  if (filters.scaleFilter !== 'all') on.push(`Scale: ${filters.scaleFilter}`);
  if (filters.minScore > 0) on.push(`Min score: ${filters.minScore}`);
  if (filters.maxBreakoutDistanceInput.trim() !== '') on.push(`Max breakout distance: ${filters.maxBreakoutDistanceInput.trim()}%`);
  if (filters.minVolumeRatioInput.trim() !== '') on.push(`Min volume ratio: ${filters.minVolumeRatioInput.trim()}`);
  if (filters.recencyFilter !== 'all') on.push(`Recency: ${filters.recencyFilter}`);
  return on;
}

function formatSelectedScannerLabel(selectedCount: number, totalCount: number): string {
  if (selectedCount === 0) return 'No scanners selected';
  if (selectedCount === totalCount) return `All scanners (${totalCount})`;
  return `${selectedCount} scanners selected`;
}

function formatSelectedWatchlistLabel(watchlists: Watchlist[]): string {
  if (watchlists.length === 0) return 'Select watchlists';
  if (watchlists.length === 1) return watchlists[0].name;
  return `${watchlists.length} watchlists`;
}

function formatScannerMetadata(definition: ScannerDefinition): string {
  const pattern = definition.chartPattern;
  if (!pattern) {
    return `${definition.categoryName} | ${definition.scannerType}`;
  }
  return `${scannerGroupLabel(definition)} | ${pattern.signalDirection} | ${pattern.reliability} reliability`;
}

function formatScannerCatalogSummary(groups: ScannerGroup[]): string {
  return groups
    .map((group) => `${group.label}: ${group.definitions.length}`)
    .join(' | ');
}

function formatSelectedScannerSummary(definitions: ScannerDefinition[]): string {
  if (definitions.length === 0) return 'No scanners selected.';
  const familyCounts = new Map<string, number>();
  definitions.forEach((definition) => {
    const label = scannerGroupLabel(definition).replace('Chart Patterns - ', '');
    familyCounts.set(label, (familyCounts.get(label) ?? 0) + 1);
  });
  const families = [...familyCounts.entries()].map(([label, count]) => `${label} ${count}`).join(' | ');
  return `Selected ${definitions.length}: ${families}`;
}

function formatResultGroupLabel(
  result: ScannerResult,
  definitions: Map<string, ScannerDefinition>,
): string {
  const definition = definitions.get(result.scannerId);
  return definition ? scannerGroupLabel(definition) : result.categoryName;
}

function formatAlertRuleScope(rule: EodAlertRule): string {
  if (rule.scope === 'any-scanned-symbol') {
    return 'Any scanned symbol';
  }
  if (rule.exchange && rule.symbol) {
    return `${rule.exchange}:${rule.symbol}`;
  }
  return 'Current chart';
}

/** Names an indicator of any open chart, such as "EMA 9", for a message to the user. */
function findChartIndicatorName(indicatorId: string): string | undefined {
  for (const tab of useChartStore.getState().chartTabs) {
    const indicator = tab.indicators.find((candidate) => candidate.id === indicatorId);
    if (!indicator) continue;
    const label = getIndicatorCatalogItemByKind(indicator.kind)?.label ?? indicator.kind;
    return 'period' in indicator && typeof indicator.period === 'number' ? `${label} ${indicator.period}` : label;
  }
  return undefined;
}

function getScannerIdsForAlertRules(rules: EodAlertRule[], allScannerIds: string[]): string[] {
  const scannerIds = new Set<string>();
  let hasAnyScannerMatchRule = false;

  rules.forEach((rule) => {
    if (rule.conditionType !== 'scanner_match') {
      return;
    }
    hasAnyScannerMatchRule = true;
    if (rule.scannerId) {
      scannerIds.add(rule.scannerId);
    }
  });

  if (scannerIds.size > 0) {
    return [...scannerIds];
  }
  return hasAnyScannerMatchRule ? allScannerIds : [];
}

function formatSectionLabel(section: ScannerWorkspaceSection): string {
  if (section === 'daily') return 'Daily';
  if (section === 'run') return 'Run';
  if (section === 'results') return 'Results';
  if (section === 'intraday') return 'Intraday';
  if (section === 'alerts') return 'Alerts';
  if (section === 'warnings') return 'Warnings';
  if (section === 'market-movers') return 'Market Movers';
  return 'Library';
}

const bodyStyle: React.CSSProperties = {
  display: 'flex',
  minHeight: 0,
  flex: 1,
};

const navStyle: React.CSSProperties = {
  width: 170,
  flexShrink: 0,
  borderRight: '1px solid var(--border)',
  padding: 12,
  display: 'flex',
  flexDirection: 'column',
  gap: 8,
  background: 'var(--bg2)',
};

const navTitleStyle: React.CSSProperties = {
  color: 'var(--text-dim)',
  fontSize: 11,
  fontWeight: 700,
  textTransform: 'uppercase',
  letterSpacing: 0,
  marginBottom: 4,
};

const navButtonStyle: React.CSSProperties = {
  display: 'flex',
  justifyContent: 'space-between',
  alignItems: 'center',
  gap: 8,
  minHeight: 34,
  padding: '7px 9px',
  background: 'transparent',
  color: 'var(--text)',
  border: '1px solid transparent',
  borderRadius: 4,
  cursor: 'pointer',
  textAlign: 'left',
  fontWeight: 700,
};

const activeNavButtonStyle: React.CSSProperties = {
  ...navButtonStyle,
  background: 'var(--control-bg-hover)',
  border: '1px solid var(--accent)',
};

const navCountStyle: React.CSSProperties = {
  color: 'var(--text-dim)',
  fontSize: 11,
};

const workspaceStyle: React.CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  minWidth: 0,
  minHeight: 0,
  flex: 1,
  padding: 16,
  gap: 12,
};

const workspaceHeaderStyle: React.CSSProperties = {
  minHeight: 20,
};

// The Results section scrolls as a whole, so the filters and pattern map rows above can
// never leave the cards or the table with only a sliver of height in a small window.
const resultsScrollStyle: React.CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  flex: 1,
  minHeight: 0,
  overflowY: 'auto',
  gap: 8,
};

const resultsCardsAreaStyle: React.CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  flex: 1,
  minHeight: 420,
};

const scanCacheClearButtonStyle: React.CSSProperties = {
  width: '100%',
  minWidth: 0,
  padding: '3px 6px',
  border: '1px solid var(--border)',
  borderRadius: 4,
  background: 'var(--bg2)',
  color: 'var(--text)',
  fontSize: 11,
  cursor: 'pointer',
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
};

// Cells wrap onto extra rows in a narrow floating window instead of overflowing sideways.
const controlsStyle: React.CSSProperties = {
  display: 'grid',
  gridTemplateColumns: 'repeat(auto-fit, minmax(130px, 1fr))',
  gap: 10,
  alignItems: 'end',
};

const runTabScrollStyle: React.CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  flex: 1,
  minHeight: 0,
  overflowY: 'auto',
  gap: 12,
};

const dailyScanControlsStyle: React.CSSProperties = {
  display: 'grid',
  gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))',
  gap: 10,
  alignItems: 'end',
};

const nativeBackendHintStyle: React.CSSProperties = {
  fontSize: 11,
  color: 'var(--text-muted, #8a8a8a)',
  minWidth: 0,
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
};

// The workspace row sits inside a flex container, where an auto-fit grid would shrink to one
// column and stack its buttons. Taking the full row width lets its cells lay out side by side.
const workspaceControlsStyle: React.CSSProperties = {
  ...controlsStyle,
  flex: '1 1 100%',
  width: '100%',
  gridTemplateColumns: 'repeat(auto-fit, minmax(120px, 1fr))',
};

const fieldStyle: React.CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 4,
  minWidth: 0,
};

const labelStyle: React.CSSProperties = {
  fontSize: 11,
  color: 'var(--text-dim)',
};

const inputStyle: React.CSSProperties = {
  height: 32,
  background: 'var(--bg3)',
  color: 'var(--text)',
  border: '1px solid var(--border2)',
  borderRadius: 4,
  padding: '0 8px',
  minWidth: 0,
};

const formulaPanelStyle: React.CSSProperties = { minHeight: 0, overflowY: 'auto' };

const formulaFieldsStyle: React.CSSProperties = {
  display: 'grid',
  gap: 12,
  minWidth: 0,
  margin: 0,
  border: 0,
  padding: 0,
};

const formulaControlsStyle: React.CSSProperties = {
  display: 'grid',
  gridTemplateColumns: 'repeat(auto-fit, minmax(135px, 1fr))',
  alignItems: 'end',
  gap: 12,
};

const formulaCodeStyle: React.CSSProperties = {
  ...inputStyle,
  height: 'auto',
  padding: 8,
  resize: 'vertical',
  fontFamily: 'monospace',
};

const multiSelectStyle: React.CSSProperties = {
  position: 'relative',
  minWidth: 0,
};

const multiSelectSummaryStyle: React.CSSProperties = {
  height: 32,
  display: 'flex',
  alignItems: 'center',
  background: 'var(--bg3)',
  color: 'var(--text)',
  border: '1px solid var(--border2)',
  borderRadius: 4,
  padding: '0 8px',
  cursor: 'pointer',
  whiteSpace: 'nowrap',
  overflow: 'hidden',
  textOverflow: 'ellipsis',
};

const multiSelectPanelStyle: React.CSSProperties = {
  position: 'absolute',
  zIndex: 20,
  top: 34,
  left: 0,
  width: 300,
  maxHeight: 360,
  overflow: 'auto',
  background: 'var(--bg2)',
  border: '1px solid var(--border2)',
  borderRadius: 4,
  boxShadow: '0 10px 24px rgba(0, 0, 0, 0.35)',
  padding: 6,
};

const multiSelectOptionStyle: React.CSSProperties = {
  display: 'grid',
  gridTemplateColumns: '18px 1fr auto',
  gap: 7,
  alignItems: 'center',
  minHeight: 28,
  padding: '4px 6px',
  color: 'var(--text)',
  cursor: 'pointer',
};

const multiSelectNestedOptionStyle: React.CSSProperties = {
  ...multiSelectOptionStyle,
  paddingLeft: 20,
  color: 'var(--text-dim)',
};

const multiSelectGroupStyle: React.CSSProperties = {
  borderTop: '1px solid var(--border)',
  marginTop: 4,
  paddingTop: 4,
};

const multiSelectGroupHeaderStyle: React.CSSProperties = {
  ...multiSelectOptionStyle,
  fontWeight: 700,
};

const multiSelectMetaStyle: React.CSSProperties = {
  color: 'var(--text-dim)',
  fontSize: 11,
};

const multiSelectEmptyStyle: React.CSSProperties = {
  padding: 8,
  color: 'var(--text-dim)',
  fontSize: 12,
};

const primaryButtonStyle: React.CSSProperties = {
  height: 32,
  padding: '0 14px',
  background: 'var(--control-bg-hover)',
  color: 'var(--text)',
  border: '1px solid var(--accent)',
  borderRadius: 4,
  fontWeight: 700,
  cursor: 'pointer',
};

const secondaryButtonStyle: React.CSSProperties = {
  ...primaryButtonStyle,
  background: 'var(--bg3)',
  borderColor: 'var(--border2)',
};

const linkButtonStyle: React.CSSProperties = {
  background: 'transparent',
  color: 'var(--accent-text)',
  border: '1px solid var(--border2)',
  borderRadius: 4,
  padding: '4px 8px',
  cursor: 'pointer',
  fontWeight: 700,
};

const rowActionsStyle: React.CSSProperties = {
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  gap: 4,
};

const metaStyle: React.CSSProperties = {
  display: 'flex',
  flexWrap: 'wrap',
  gap: 12,
  fontSize: 12,
  color: 'var(--text-dim)',
};

const statusLineStyle: React.CSSProperties = {
  flex: '1 1 100%',
  minWidth: 0,
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
};

/** The sections that start a scan or show one. */
const REFRESH_NOTICE_SECTIONS: ReadonlySet<string> = new Set(['daily', 'run', 'results', 'alerts']);

const scannerInfoStyle: React.CSSProperties = {
  display: 'flex',
  flexWrap: 'wrap',
  gap: 10,
  alignItems: 'center',
  padding: '8px 10px',
  border: '1px solid var(--border)',
  borderRadius: 4,
  background: 'var(--bg2)',
  fontSize: 12,
  color: 'var(--text-dim)',
};

const filterBarStyle: React.CSSProperties = {
  display: 'flex',
  flexWrap: 'wrap',
  gap: 10,
  alignItems: 'end',
};

// LA-1: Filters dropdown on the Results bar.
const resultFiltersDetailsStyle: React.CSSProperties = {
  position: 'relative',
};

const resultFiltersSummaryStyle: React.CSSProperties = {
  height: 30,
  display: 'flex',
  alignItems: 'center',
  padding: '0 10px',
  background: 'var(--bg3)',
  color: 'var(--text)',
  border: '1px solid var(--border2)',
  borderRadius: 4,
  fontSize: 12,
  cursor: 'pointer',
  whiteSpace: 'nowrap',
};

const resultFiltersPanelStyle: React.CSSProperties = {
  position: 'absolute',
  zIndex: 20,
  top: 34,
  left: 0,
  width: 'min(680px, 80vw)',
  display: 'flex',
  flexWrap: 'wrap',
  gap: 10,
  alignItems: 'end',
  padding: 10,
  background: 'var(--bg2)',
  border: '1px solid var(--border2)',
  borderRadius: 4,
  boxShadow: '0 10px 24px rgba(0, 0, 0, 0.35)',
};

// LA-1: Pattern Map and Statistics share one compact row above the results.
/** SA-2: the Results tab uses less padding than the other Scanner tabs. */
const resultsWorkspaceStyle: React.CSSProperties = {
  ...workspaceStyle,
  padding: '8px 10px',
  gap: 6,
};

/** SA-2: the card pagination sits at the right end of the toolbar. */
const resultsToolbarPaginationStyle: React.CSSProperties = {
  marginLeft: 'auto',
};

/** SA-1: one wrapping toolbar row above the results (stage chips, layout, filters, tools). */
const resultsToolbarStyle: React.CSSProperties = {
  display: 'flex',
  flexWrap: 'wrap',
  gap: 6,
  alignItems: 'center',
  rowGap: 4,
};

const resultsToolsRowStyle: React.CSSProperties = {
  display: 'flex',
  flexWrap: 'wrap',
  gap: 8,
  alignItems: 'flex-start',
};

const compactToolInfoStyle: React.CSSProperties = {
  display: 'flex',
  flexWrap: 'wrap',
  gap: 8,
  alignItems: 'center',
  padding: '4px 8px',
  border: '1px solid var(--border)',
  borderRadius: 4,
  background: 'var(--bg2)',
  fontSize: 12,
  color: 'var(--text-dim)',
  flex: '1 1 320px',
  minWidth: 0,
};

const layoutToggleGroupStyle: React.CSSProperties = {
  display: 'inline-flex',
  gap: 4,
  alignItems: 'center',
  height: 30,
};

const filterFieldStyle: React.CSSProperties = {
  ...fieldStyle,
  width: 150,
};

const compactFilterFieldStyle: React.CSSProperties = {
  ...fieldStyle,
  width: 100,
};

const filterInputStyle: React.CSSProperties = {
  ...inputStyle,
  height: 30,
};

const checkboxFieldStyle: React.CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 6,
  height: 30,
  color: 'var(--text-dim)',
  fontSize: 12,
};

/** One line above the Results toolbar: the summary, then the order and the export. */
const runSummaryRowStyle: React.CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 6,
  flexShrink: 0,
  minWidth: 0,
};

/** Takes the room the controls leave; the whole text is in its tooltip. */
const runSummaryStyle: React.CSSProperties = {
  flex: 1,
  minWidth: 0,
  color: 'var(--text-dim)',
  fontSize: 12,
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
};

/** Lower than the toolbar's controls, so that the summary line stays a thin line. */
const summaryRowSelectStyle: React.CSSProperties = {
  ...inputStyle,
  width: 'auto',
  height: 24,
  flexShrink: 0,
};

const summaryRowButtonStyle: React.CSSProperties = {
  ...secondaryButtonStyle,
  height: 24,
  padding: '0 10px',
  flexShrink: 0,
  whiteSpace: 'nowrap',
};

const sortHeaderButtonStyle: React.CSSProperties = {
  background: 'transparent',
  border: 'none',
  padding: 0,
  color: 'inherit',
  font: 'inherit',
  fontWeight: 'inherit',
  cursor: 'pointer',
  whiteSpace: 'nowrap',
};

const filterSummaryStyle: React.CSSProperties = {
  height: 30,
  display: 'flex',
  alignItems: 'center',
  color: 'var(--text-dim)',
  fontSize: 12,
};

const stageSummaryStripStyle: React.CSSProperties = {
  display: 'flex',
  flexWrap: 'wrap',
  gap: 4,
  alignItems: 'center',
};

const stageSummaryTileLabelStyle: React.CSSProperties = {
  fontSize: 11,
  color: 'var(--text-dim)',
  whiteSpace: 'nowrap',
};

const stageSummaryTileCountStyle: React.CSSProperties = {
  fontSize: 12,
  fontVariantNumeric: 'tabular-nums',
  lineHeight: 1.1,
};

function stageSummaryTileStyle(
  active: boolean,
  stageId: ResultLifecycleStageFilter,
): React.CSSProperties {
  let accentBorder = 'var(--accent)';
  if (stageId === 'forming') accentBorder = '#60a5fa';
  else if (stageId === 'near-breakout') accentBorder = '#f59e0b';
  else if (stageId === 'fresh-breakout' || stageId === 'retest') accentBorder = '#34d399';
  else if (stageId === 'target-reached') accentBorder = '#4ade80';
  else if (stageId === 'failed-expired' || stageId === 'failed') accentBorder = '#f87171';

  // LA-1: a compact one-line chip ("Near Breakout 23") instead of a two-line tile.
  return {
    display: 'flex',
    flexDirection: 'row',
    alignItems: 'baseline',
    justifyContent: 'center',
    gap: 5,
    padding: '3px 8px',
    borderRadius: 4,
    background: active ? 'var(--accent-soft)' : 'var(--bg2)',
    color: 'var(--text)',
    border: `1px solid ${active ? accentBorder : 'var(--border)'}`,
    borderLeftWidth: 3,
    borderLeftColor: accentBorder,
    cursor: 'pointer',
    textAlign: 'left',
  };
}

const warningListStyle: React.CSSProperties = {
  marginTop: 8,
  maxHeight: 220,
  overflowY: 'auto',
  color: 'var(--red-text)',
};

const tableWrapStyle: React.CSSProperties = {
  flex: 1,
  minHeight: 0,
  overflow: 'auto',
  border: '1px solid var(--border)',
};

const alertSectionStackStyle: React.CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 10,
  minHeight: 0,
};

const alertRunPanelStyle: React.CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 10,
  padding: 10,
  border: '1px solid var(--border)',
  background: 'var(--bg1)',
};

// Wraps, unlike the one-line status of the other sections: the end says what was not checked.
const alertStatusStyle: React.CSSProperties = {
  color: 'var(--text-dim)',
  fontSize: 12,
  overflowWrap: 'anywhere',
};

const scannerSectionHeaderStyle: React.CSSProperties = {
  color: 'var(--text)',
  fontSize: 13,
  fontWeight: 800,
};

const alertReviewHeaderStyle: React.CSSProperties = {
  display: 'flex',
  alignItems: 'flex-end',
  borderBottom: '1px solid var(--border)',
};

const alertReviewTabsStyle: React.CSSProperties = {
  display: 'flex',
  gap: 6,
};

function alertReviewTabStyle(active: boolean): React.CSSProperties {
  return {
    height: 32,
    padding: '0 12px',
    border: `1px solid ${active ? 'var(--accent)' : 'var(--border2)'}`,
    borderBottomColor: active ? 'var(--accent)' : 'var(--border2)',
    borderRadius: '6px 6px 0 0',
    background: active ? 'var(--accent-soft)' : 'var(--bg2)',
    color: active ? 'var(--text)' : 'var(--text-dim)',
    cursor: 'pointer',
    fontSize: 12,
    fontWeight: 800,
  };
}

const tableStyle: React.CSSProperties = {
  width: '100%',
  borderCollapse: 'collapse',
  fontSize: 12,
};

const statsTableStyle: React.CSSProperties = {
  width: '100%',
  borderCollapse: 'collapse',
  fontSize: 11,
};

const statsThStyle: React.CSSProperties = {
  background: 'var(--bg1)',
  color: 'var(--text)',
  borderBottom: '1px solid var(--border)',
  padding: '5px 6px',
  textAlign: 'left',
  whiteSpace: 'nowrap',
};

const statsThNumStyle: React.CSSProperties = {
  ...statsThStyle,
  textAlign: 'right',
};

const statsTdStyle: React.CSSProperties = {
  borderBottom: '1px solid var(--border)',
  padding: '4px 6px',
  verticalAlign: 'middle',
  whiteSpace: 'nowrap',
};

const statsTdNumStyle: React.CSSProperties = {
  ...statsTdStyle,
  textAlign: 'right',
  fontVariantNumeric: 'tabular-nums',
};

const thStyle: React.CSSProperties = {
  position: 'sticky',
  top: 0,
  background: 'var(--bg2)',
  color: 'var(--text)',
  borderBottom: '1px solid var(--border)',
  padding: 8,
  textAlign: 'left',
};

const tdStyle: React.CSSProperties = {
  borderBottom: '1px solid var(--border)',
  padding: 8,
  verticalAlign: 'top',
};

const cellMetaStyle: React.CSSProperties = {
  marginTop: 3,
  color: 'var(--text-dim)',
  fontSize: 11,
};

const emptyCellStyle: React.CSSProperties = {
  ...tdStyle,
  textAlign: 'center',
  color: 'var(--text-dim)',
  padding: 24,
};

const libraryStyle: React.CSSProperties = {
  minHeight: 0,
  overflow: 'auto',
  border: '1px solid var(--border)',
};

const libraryTableStyle: React.CSSProperties = {
  width: '100%',
  borderCollapse: 'collapse',
  fontSize: 12,
};

const libraryGroupCellStyle: React.CSSProperties = {
  position: 'sticky',
  top: 0,
  zIndex: 1,
  background: 'var(--bg2)',
  color: 'var(--text)',
  borderBottom: '1px solid var(--border)',
  padding: '7px 10px',
  fontWeight: 700,
  display: 'flex',
  justifyContent: 'space-between',
};

const libraryRowStyle: React.CSSProperties = {
  cursor: 'pointer',
};

const activeLibraryRowStyle: React.CSSProperties = {
  ...libraryRowStyle,
  background: 'var(--control-bg-hover)',
};

const patternMapSelectedRowStyle: React.CSSProperties = {
  background: 'rgba(59, 130, 246, 0.12)',
};

const libraryCellStyle: React.CSSProperties = {
  borderBottom: '1px solid var(--border)',
  padding: '6px 10px',
  color: 'var(--text)',
  whiteSpace: 'nowrap',
};

const libraryCellMutedStyle: React.CSSProperties = {
  ...libraryCellStyle,
  color: 'var(--text-dim)',
  whiteSpace: 'normal',
};

const dailyPresetBarContainerStyle: React.CSSProperties = {
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  gap: 8,
  padding: '6px 10px',
  background: 'var(--bg1)',
  border: '1px solid var(--border)',
  borderRadius: 4,
};

const dailyPresetLabelStyle: React.CSSProperties = {
  fontSize: 12,
  fontWeight: 700,
  color: 'var(--text)',
  marginRight: 4,
};

function dailyPresetButtonStyle(active: boolean): React.CSSProperties {
  return {
    height: 28,
    padding: '0 10px',
    background: active ? 'var(--accent-soft)' : 'var(--bg2)',
    color: active ? 'var(--text)' : 'var(--text-dim)',
    border: `1px solid ${active ? 'var(--accent)' : 'var(--border2)'}`,
    borderRadius: 4,
    fontSize: 12,
    fontWeight: active ? 700 : 500,
    cursor: 'pointer',
    transition: 'all 0.15s ease-in-out',
  };
}

const patternDetailCellStyle: React.CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 4,
};

const patternDetailHeaderStyle: React.CSSProperties = {
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  gap: 4,
};

const patternDetailMetaChipStyle: React.CSSProperties = {
  display: 'inline-block',
  padding: '1px 6px',
  borderRadius: 3,
  fontSize: 11,
  background: 'var(--bg2)',
  border: '1px solid var(--border)',
  color: 'var(--text)',
  whiteSpace: 'nowrap',
};

function lifecycleStageBadgeStyle(stage: ChartPatternLifecycleStage): React.CSSProperties {
  const base: React.CSSProperties = {
    display: 'inline-block',
    padding: '1px 6px',
    borderRadius: 3,
    fontSize: 11,
    fontWeight: 600,
    whiteSpace: 'nowrap',
  };
  switch (stage) {
    case 'near-breakout':
      return { ...base, background: 'rgba(245, 158, 11, 0.18)', color: '#f59e0b', border: '1px solid rgba(245, 158, 11, 0.45)' };
    case 'developing':
      return { ...base, background: 'rgba(59, 130, 246, 0.16)', color: '#60a5fa', border: '1px solid rgba(59, 130, 246, 0.4)' };
    case 'breakout':
    case 'confirmed':
    case 'retest':
      return { ...base, background: 'rgba(16, 185, 129, 0.16)', color: '#34d399', border: '1px solid rgba(16, 185, 129, 0.4)' };
    case 'target-reached':
      return { ...base, background: 'rgba(34, 197, 94, 0.22)', color: '#4ade80', border: '1px solid rgba(34, 197, 94, 0.5)' };
    case 'failed':
      return { ...base, background: 'rgba(239, 68, 68, 0.16)', color: '#f87171', border: '1px solid rgba(239, 68, 68, 0.4)' };
    case 'expired':
      return { ...base, background: 'rgba(148, 163, 184, 0.16)', color: '#94a3b8', border: '1px solid rgba(148, 163, 184, 0.35)' };
  }
}
