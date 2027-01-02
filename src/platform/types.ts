import type { AppInfo, DesktopBridgeApi } from '@/types/desktop';

export type {
  IdentityApplyProgress,
  CorporateActionReconciliationPreflightInput, CorporateActionReconciliationPreflightResult, CorporateActionHistoricalReport,
  CorporateActionReconciliationPreflightRow, CorporateActionReconciliationBlocker,
  CorporateActionRevocationPreview, CorporateActionRevocationPreviewInput,
  CorporateActionRevocationInput, CorporateActionRevocationResult,
  R1ACheckState, R1AOutcome, R1AEvidenceReference, R1ACandidate, R1ARepairPlanItem,
  AppInfo,
  AppProfileSettingsPayload,
  AppProfileSettingsSaveInput,
  AppSnapshot,
  BatchDownloadConfig,
  BhavcopyBatchStopReply,
  TrackedBhavcopyBatchResult,
  BseHistoryDownloadInput,
  BseHistoryDownloadSummary,
  BhavcopySettings,
  BhavcopyDefaultTemplates,
  ChartEventMarker,
  MarketHoliday,
  CorporateActionInput,
  CorporateActionCsvImportInput,
  CorporateActionCsvImportResult,
  HistoricalCapitalActionBackfillInput,
  HistoricalCapitalActionBackfillBatchInput,
  HistoricalCapitalActionBackfillBatchResult,
  HistoricalCapitalActionBackfillRunListInput,
  HistoricalCapitalActionBackfillRunListResult,
  HistoricalCapitalActionBackfillRunOutcomeRow,
  HistoricalCapitalActionBackfillRunRow,
  HistoricalCapitalActionBackfillResult,
  HistoricalCapitalActionAliasCandidate,
  HistoricalCapitalActionAliasCandidateInput,
  HistoricalCapitalActionAliasCandidateResult,
  HistoricalCapitalActionMajorLiquidCandidate,
  HistoricalCapitalActionMajorLiquidCandidateInput,
  HistoricalCapitalActionMajorLiquidCandidateResult,
  HistoricalCapitalActionSparseCandidate,
  HistoricalCapitalActionSparseCandidateInput,
  HistoricalCapitalActionSparseCandidateResult,
  CorporateActionOfficialFetchInput,
  CorporateActionOfficialFetchResult,
  CorporateActionImportActionType,
  CorporateActionEventIdentity,
  CorporateActionEventIdentityListInput,
  CorporateActionEventIdentityListResult,
  CorporateActionAutoApprovalDisposition,
  CorporateActionAutoApprovalInput,
  CorporateActionAutoApprovalResult,
  CorporateActionDividendPreparedScopeEvaluationDisposition,
  CorporateActionDividendPreparedScopeEvaluationDispositionCode,
  CorporateActionDividendPreparedScopeEvaluationEvidence,
  CorporateActionDividendPreparedScopeEvaluationInput,
  CorporateActionDividendPreparedScopeEvaluationResult,
  CorporateActionDividendWriteStageDisposition,
  CorporateActionDividendWriteStageDispositionCode,
  CorporateActionDividendWriteStageInput,
  CorporateActionDividendWriteStageResult,
  CorporateActionActivityOutcome,
  CorporateActionActivityRun,
  CorporateActionActivityRunListInput,
  CorporateActionActivityRunListResult,
  CorporateActionValidationReportItem,
  CorporateActionValidationReportItemInput,
  CorporateActionValidationReportItemListInput,
  CorporateActionValidationReportItemListResult,
  CorporateActionValidationReportSaveInput,
  CorporateActionValidationReportSaveResult,
  CorporateActionImportApprovalInput,
  CorporateActionImportApprovalResult,
  CorporateActionImportBulkApprovalInput,
  CorporateActionImportBulkApprovalResult,
  CorporateActionImportBulkApprovalError,
  CorporateActionImportBulkRecheckInput,
  CorporateActionImportBulkRecheckResult,
  CorporateActionImportBulkRecheckError,
  CorporateActionImportExceptionalApprovalInput,
  CorporateActionImportListInput,
  CorporateActionImportLookupInput,
  CorporateActionImportResolutionHint,
  CorporateActionImportResolutionHintsInput,
  CorporateActionImportResolutionHintsResult,
  CorporateActionImportResolutionSuggestion,
  CorporateActionImportResolutionSuggestionsInput,
  CorporateActionImportResolutionSuggestionsResult,
  CorporateActionImportQuickResolveInput,
  CorporateActionRepairCanonicalValues,
  CorporateActionRepairEvidenceRecord,
  CorporateActionRepairImportValues,
  CorporateActionRepairPreviewInput,
  CorporateActionRepairPreviewResult,
  CorporateActionRepairPreviewRow,
  CorporateActionRepairProposalRow,
  CorporateActionRepairSourceIdentity,
  CorporateActionImportResolveInput,
  CorporateActionImportResolveResult,
  CorporateActionImportRow,
  NseCurrentUniverseSyncInput,
  NseCurrentUniverseMasterDownloadResult,
  NseCurrentUniverseSyncPreviewRow,
  NseCurrentUniverseSyncResult,
  NseHistoricalIdentityPreviewInput,
  NseHistoricalIdentityApplyInput,
  NseHistoricalIdentityPreviewDisposition,
  NseHistoricalIdentityChangeType,
  NseHistoricalIdentityPreviewRow,
  NseHistoricalIdentityResult,
  CorporateActionResult,
  CorporateActionScanInput,
  CorporateActionScanListInput,
  CorporateActionScanResult,
  CorporateActionScanResultRow,
  CorporateActionValidationPlan,
  CorporateActionScanRun,
  CorporateActionType,
  BseCurrentUniverseSyncInput,
  BseCurrentUniverseSyncPreviewRow,
  BseCurrentUniverseSyncResult,
  BseCurrentUniverseMasterDownloadResult,
  OfficialSourceCheckStatus,
  OfficialSourceDriftClass,
  OfficialSourceHealthResult,
  OfficialSourceHealthReport,
  OfficialSourceUrls,
  OfficialSourceAuthorityEntry,
  OfficialSourceConfigurationAuthority,
  ExpectedOfficialSourceRevision,
  SaveOfficialSourceUrlsReviewedInput,
  SaveOfficialSourceUrlsReviewedResult,
  OfficialSourceCandidateClassification,
  OfficialSourceCandidateReviewPlan,
  FindOfficialSourceReplacementCandidatesInput,
  OfficialSourceReplacementCandidatesResult,
  OfficialSourceCandidateDecision,
  RecordOfficialSourceCandidateDecisionInput,
  OfficialSourceCandidateDecisionResult,
  PromoteOfficialSourceCandidateReviewedInput,
  OfficialSourcePromotionResult,
  OfficialSourceRollbackReview,
  CreateOfficialSourceRollbackReviewInput,
  ApplyOfficialSourceRollbackReviewedInput,
  OfficialSourceRollbackResult,
  RetryOfficialSourcePostHealthInput,
  OfficialSourcePostHealthResult,
  OfficialSourceHistoryEntry,
  CsvPreview,
  DbStats,
  DownloadResult,
  DownloadMode,
  EodDataInput,
  EodDataResult,
  IntradayHistoryBar,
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
  BrokerFeedPhase,
  BrokerFeedHours,
  BrokerFeedStatus,
  BrokerLogOut,
  BrokerLoginAnswer,
  BrokerLoginField,
  BrokerLoginKept,
  BrokerLoginStep,
  BrokerManifest,
  BrokerOffer,
  BrokerOverview,
  BrokerReview,
  BrokerRow,
  BrokerWatchlistChoice,
  AddBrokerSymbolsInput,
  AddedBrokerSymbols,
  BrokerListInfo,
  BrokerListedSymbol,
  BrokerSymbolKind,
  DecideBrokerSymbolInput,
  FoundBrokerSymbols,
  LiveSymbolPrice,
  ManagedSymbol,
  ManagedSymbolState,
  SearchBrokerSymbolsInput,
  SymbolDecision,
  LiveDayBar,
  SymbolDeletePreview,
  DeleteSymbolInput,
  SymbolManagerOverview,
  DataSourceOverview,
  NamedDatabase,
  SetDataSourceInput,
  SetSavingHoursInput,
  TradingSession,
  LiveFeedInput,
  LiveFeedOverview,
  LiveFeedState,
  LiveFeedStatus,
  PastPricesStatus,
  BrokerDaysInfo,
  LiveReplaySpeed,
  SaveWaitingTicksResult,
  StartLiveReplayInput,
  IntradayOwnRule,
  IntradayOwnRuleSide,
  IntradayScanExchange,
  IntradayScanInput,
  IntradayScanMatch,
  IntradayScanNote,
  IntradayScanProgress,
  IntradayScanReport,
  IntradayScanSkip,
  IntradayScanTarget,
  IntradayScanTimeFrame,
  IntradaySkipReason,
  LiveScanEnd,
  LiveScanUpdate,
  StopIntradayScanResult,
  DeleteIntradayDataInput,
  DeleteIntradayDataResult,
  IntradayHistoryInput,
  IntradayHistoryResult,
  IntradayRenkoInput,
  IntradayCsvKind,
  IntradayCsvKindChoice,
  IntradayCsvPreviewInput,
  IntradayCsvPreviewRow,
  IntradayCsvPreviewResult,
  IntradayCsvImportInput,
  IntradayCsvImportPhase,
  IntradayCsvImportProgress,
  IntradayCsvSymbolSummary,
  IntradayCsvBarRefresh,
  IntradayCsvImportReport,
  IntradayCsvImportResult,
  ImportFileKind,
  ImportInspectInput,
  ImportReaderVerdict,
  ImportFileInspection,
  ImportInspectResult,
  DailyMarketSnapshotInput,
  DailyMarketSnapshotResult,
  DailyMarketSnapshotSymbol,
  DailyMarketSnapshotFailure,
  DailyMarketSnapshotProgressEvent,
  CancelDailyMarketSnapshotInput,
  CancelDailyMarketSnapshotResult,
  MarketMoversBasis,
  MarketMoversSummaryInput,
  MarketMoverSummaryRow,
  MarketMoversBreadth,
  MarketMoversSummaryResult,
  MarketMoversProgressEvent,
  CancelMarketMoversSummaryInput,
  CancelMarketMoversSummaryResult,
  EodRow,
  InstrumentKey,
  InstrumentSummary,
  SymbolExchangeFilter,
  SymbolSeriesFilter,
  MergeSymbolsInput,
  MergeSymbolsResult,
  OfficialWatchlistSourceFetchInput,
  OfficialWatchlistUpdateInput,
  ParityIssue,
  ParityIssueType,
  PluginDataFilePickerInput,
  PluginOutputDirectoryPickerInput,
  PluginTextFileReadInput,
  PluginTextFileReadResult,
  ExternalPluginPackageDescriptor,
  ExternalPluginModuleReadResult,
  DnnResearchDatasetExchange,
  DnnResearchDatasetExportInput,
  DnnResearchDatasetExportProgressEvent,
  DnnResearchDatasetExportResult,
  ImportOptions,
  NiftyHistoryInput,
  NiftyHistoryPreview,
  ImportResult,
  ImportBinaryDiagnostics,
  ManualImportRecoverySummary,
  ManualImportUndoResult,
  SaveTextExportInput,
  SaveTextExportResult,
  SaveChartImageInput,
  SaveChartImageResult,
  QuoteInput,
  QuoteDeleteRangeInput,
  QuoteDateListInput,
  QuoteDeleteDateInput,
  QuoteDeleteProgressEvent,
  QuoteRow,
  QuoteStoreKind,
  QuoteEditorSymbolFilter,
  QuoteEditorSymbolEntry,
  QuoteRangeListInput,
  EodQuoteRow,
  PagedQuoteRows,
  BatchQuoteUpsertRow,
  BatchQuoteMutationRequest,
  BatchQuoteMutationResult,
  IntradayQuoteStoreKind,
  QuoteTimezone,
  IntradayQuoteRangeInput,
  IntradayQuoteRow,
  IntradayQuotePage,
  IntradayQuoteUpsertRow,
  IntradayQuoteDeleteKey,
  BatchIntradayQuoteMutationRequest,
  BatchIntradayQuoteMutationResult,
  QuoteExportFormat,
  QuoteExportPreset,
  QuoteExportScope,
  QuoteExportPriceBasis,
  QuoteExportResampleTimeframe,
  QuoteExportFileLayout,
  QuoteExportSymbolTarget,
  QuoteExportSelectedRow,
  QuoteExportRequest,
  QuoteExportProgressEvent,
  QuoteExportSummary,
  PickQuoteExportTargetInput,
  PickQuoteExportTargetResult,
  QuoteEditorTarget,
  QuoteAnomalyKind,
  QuoteAnomalySeverity,
  QuoteAnomalySuggestedFix,
  QuoteAnomalyItem,
  ScanQuoteAnomaliesInput,
  ScanQuoteAnomaliesResult,
  SnapshotOptions,
  SourceLinkedWatchlistReplaceInput,
  ValidateBinaryParityInput,
  ValidationReport,
  DuplicateDateRepairReport,
  ApplyDuplicateDateRepairInput,
  AdjustedEodStatus,
  AdjustedEodSyncReport,
  AdjustedEodCoverage,
  AdjustedEodRefreshEvent,
  AdjustedEodRefreshReport,
  Watchlist,
  WatchlistItem,
  WatchlistCreateInput,
  WatchlistDeleteInput,
  WatchlistRenameInput,
  WatchlistSourceExchange,
  WatchlistSourceGroupType,
  WatchlistSourceMeta,
  WatchlistSourceType,
} from '@/types/desktop';

export type DesktopRuntime = 'tauri';

export interface DesktopCapabilities {
  runtime: DesktopRuntime | null;
  hasBusinessBackend: boolean;
  hasAppInfo: boolean;
  hasExternalLinks: boolean;
  hasMenuCommandBridge: boolean;
}

export type PluginMenuParentV1 =
  | 'file'
  | 'database'
  | 'watchlist'
  | 'chart'
  | 'view'
  | 'settings'
  | 'tools';

export interface PluginMenuContributionV1 {
  parent: PluginMenuParentV1;
  id: string;
  label: string;
  commandEvent: string;
}

export interface BackendPluginManifestV1 {
  id: string;
  name: string;
  version: string;
  hostApi: string;
  menus: PluginMenuContributionV1[];
  managedDbDirs: string[];
  protectedSettings: string[];
  mutatingActions: string[];
}

export interface RuntimeCapabilitiesV1 {
  hostApiVersion: string;
  buildProfile: string;
  dataMode: string;
  plugins: BackendPluginManifestV1[];
  degradedPlugins: string[];
  /** Exchanges to offer for a database without prices, the first choice first. */
  offeredExchanges: string[];
}

export interface InvokePluginCommandOptions {
  mutatesPrices?: boolean;
}

export interface PluginEventEnvelope<TPayload = unknown> {
  eventName: string;
  payload: TPayload;
}

export interface DesktopPluginClientApi {
  getRuntimeCapabilities(options?: { forceRefresh?: boolean }): Promise<RuntimeCapabilitiesV1>;
  invokePluginCommand<TRes = unknown>(
    pluginId: string,
    action: string,
    payload?: unknown,
    opts?: InvokePluginCommandOptions,
  ): Promise<TRes>;
  onPluginEvent<TPayload = unknown>(
    pluginId: string,
    eventName: string,
    handler: (payload: TPayload) => void,
  ): () => void;
}

export type NativeMenuTimeframe = 'D' | 'W' | 'M' | 'Q' | 'Y';
export type NativeMenuChartType =
  | 'candles'
  | 'line'
  | 'area'
  | 'bar'
  | 'baseline'
  | 'hlcArea'
  | 'heikinAshi'
  | 'renko';
export type NativeMenuLayoutMode = 'single' | 'tile' | 'tile-h' | 'tile-v' | 'tile-grid';

export interface NativeMenuState {
  /** The active chart's time frame. The menu ticks D, W, M, Q or Y; any other text ticks none (IEOD-01 I6). */
  timeframe: NativeMenuTimeframe | string;
  chartType: NativeMenuChartType;
  adjustedMode: boolean;
  includeDividendAdjustments: boolean;
  includeRightsAdjustments: boolean;
  layoutMode: NativeMenuLayoutMode;
  sidebarVisible: boolean;
  ohlcvBarVisible: boolean;
  statusBarVisible: boolean;
  magnetEnabled: boolean;
  showSplitEvents: boolean;
  showBonusEvents: boolean;
  showDividendEvents: boolean;
  showRightsEvents: boolean;
  showSymbolChangeEvents: boolean;
  showNameChangeEvents: boolean;
}

export interface DesktopShellApi {
  getAppInfo(): Promise<AppInfo>;
  openExternal(url: string): Promise<{ success: boolean }>;
  syncMenuState(state: NativeMenuState): Promise<{ success: boolean }>;
  onMenuCommand(callback: (command: string, payload?: unknown) => void): () => void;
  /** AUD-H-03: close the main window after the owner chose how to handle a running save. */
  confirmAppClose?(mode: 'now' | 'whenDone'): Promise<{ success: boolean }>;
  /** Custom frameless window controls (Windows/Linux integrated title bar). */
  minimizeWindow?(): Promise<{ success: boolean }>;
  toggleWindowMaximize?(): Promise<boolean>;
  isWindowMaximized?(): Promise<boolean>;
  closeWindow?(): Promise<{ success: boolean }>;
  startWindowDragging?(): Promise<{ success: boolean }>;
  toggleWindowFullscreen?(): Promise<boolean>;
}

export type DesktopApi = Pick<
  DesktopBridgeApi,
  | 'getPriceStorageMode'
  | 'getAppSnapshot'
  | 'getDbStats'
  | 'getAppProfileSettings'
  | 'saveAppProfileSettings'
  | 'pickAppProfileDirectory'
  | 'pickPluginDataFile'
  | 'pickPluginOutputDirectory'
  | 'readPluginTextFile'
  | 'listExternalPlugins'
  | 'readExternalPluginModule'
  | 'installExternalPluginPackage'
  | 'uninstallExternalPlugin'
  | 'exportDnnResearchDataset'
  | 'saveTextExport'
  | 'saveChartImage'
  | 'createDatabaseInteractive'
  | 'openDatabaseInteractive'
  | 'activateDatabasePath'
  | 'closeDatabase'
  | 'removeRecentDatabase'
  | 'deleteDatabase'
  | 'searchSymbols'
  | 'listSymbols'
  | 'listRecentlyTradedSymbols'
  | 'listBuiltDailySymbols'
  | 'listExchanges'
  | 'onMenuCommand'
  | 'getEodData'
  | 'getIntradayHistory'
  | 'getLiveChartBars'
  | 'getLiveDayBar'
  | 'getIntradayCoverage'
  | 'getIntradaySettings'
  | 'saveIntradaySettings'
  | 'getIntradayPriceStep'
  | 'saveIntradayPriceStep'
  | 'getIntradaySpikeFilter'
  | 'saveIntradaySpikeFilter'
  | 'rebuildIntradayBars'
  | 'getIntradayStoredData'
  | 'deleteIntradayData'
  | 'getLiveFeed'
  | 'startLiveReplay'
  | 'stopLiveFeed'
  | 'saveWaitingLiveTicks'
  | 'getBrokers'
  | 'pickBrokerFolder'
  | 'approveBroker'
  | 'removeBroker'
  | 'startBrokerLogin'
  | 'answerBrokerLogin'
  | 'waitForBrokerBrowser'
  | 'endBrokerLogin'
  | 'logOutBroker'
  | 'forgetBrokerLogin'
  | 'getDataSource'
  | 'setDataSource'
  | 'connectDataSource'
  | 'renewLiveSymbols'
  | 'loadPastPrices'
  | 'saveAllPricesToday'
  | 'setSavingHours'
  | 'setDatabaseTimeZone'
  | 'getSymbolManager'
  | 'loadBrokerSymbols'
  | 'searchBrokerSymbols'
  | 'addBrokerSymbols'
  | 'decideBrokerSymbol'
  | 'getSymbolDeletePreview'
  | 'deleteDatabaseSymbol'
  | 'getLiveSymbolPrices'
  | 'disconnectBroker'
  | 'runIntradayScan'
  | 'cancelIntradayScan'
  | 'startLiveScan'
  | 'stopLiveScan'
  | 'previewIntradayCsv'
  | 'importIntradayCsv'
  | 'cancelIntradayCsvImport'
  | 'inspectImportFiles'
  | 'getDailyMarketSnapshot'
  | 'getLatestCloses'
  | 'cancelDailyMarketSnapshot'
  | 'getMarketMoversSummary'
  | 'cancelMarketMoversSummary'
  | 'clearMarketMoversCache'
  | 'listQuoteEditorSymbols'
  | 'listQuotes'
  | 'listQuotesRange'
  | 'listIntradayQuotesRange'
  | 'listQuotesByDate'
  | 'upsertQuote'
  | 'batchMutateQuotes'
  | 'batchMutateIntradayQuotes'
  | 'exportQuotes'
  | 'cancelQuoteExport'
  | 'pickQuoteExportTarget'
  | 'scanQuoteAnomalies'
  | 'deleteQuote'
  | 'deleteQuoteRange'
  | 'deleteQuoteDate'
  | 'mergeSymbols'
  | 'applyCorporateAction'
  | 'previewNseHistoricalIdentityArchive'
  | 'applyNseHistoricalIdentityArchive'
  | 'downloadNseDelistedWorkbook'
  | 'downloadNseCurrentUniverseMaster'
  | 'previewNseCurrentUniverseSync'
  | 'applyNseCurrentUniverseSync'
  | 'listNseIdentityApplyHistory'
  | 'listNseHistoricalIdentityApplyHistory'
  | 'getNseHistoricalIdentityApplyReport'
  | 'downloadBseCurrentUniverseMaster'
  | 'previewBseCurrentUniverseSync'
  | 'applyBseCurrentUniverseSync'
  | 'listBseIdentityApplyHistory'
  | 'refreshBseNameHistory'
  | 'previewBseNameHistory'
  | 'applyBseNameHistory'
  | 'listBseNameHistoryRuns'
  | 'getBseNameHistoryReport'
  | 'assessIdentityOfficialSourceHealth'
  | 'getOfficialSourceConfigurationAuthority'
  | 'saveOfficialSourceUrlsReviewed'
  | 'findOfficialSourceReplacementCandidates'
  | 'recordOfficialSourceCandidateDecision'
  | 'promoteOfficialSourceCandidateReviewed'
  | 'createOfficialSourceRollbackReview'
  | 'applyOfficialSourceRollbackReviewed'
  | 'retryOfficialSourcePostHealth'
  | 'listOfficialSourceHistory'
  | 'importCorporateActionsCsv'
  | 'fetchOfficialCorporateActions'
  | 'readCorporateActionFetchCoverage'
  | 'cancelOfficialCorporateActionFetch'
  | 'backfillHistoricalCapitalActionsForSymbol'
  | 'backfillHistoricalCapitalActionsBatch'
  | 'listHistoricalCapitalActionBackfillRuns'
  | 'listHistoricalCapitalActionAliasCandidates'
  | 'listHistoricalCapitalActionMajorLiquidCandidates'
  | 'listHistoricalCapitalActionSparseCandidates'
  | 'listCorporateActionImports'
  | 'getCorporateActionImportsByIds'
  | 'refreshCorporateActionImportClassifications'
  | 'syncCorporateActionInformationalClosures'
  | 'reopenCorporateActionInformationalClosure'
  | 'listCorporateActionEventIdentities'
  | 'previewCorporateActionMixedHistory'
  | 'previewCorporateActionOfficialTerms'
  | 'previewCorporateActionRightsTerms'
  | 'saveCorporateActionRightsTerms'
  | 'undoCorporateActionRightsTerms'
  | 'setCorporateActionRightsAside'
  | 'planCorporateActionValidation'
  | 'recordCorporateActionValidationCheckpoints'
  | 'applyCorporateActionMixedHistoryMap'
  | 'removeCorporateActionMixedHistoryMap'
  | 'previewCorporateActionRepairs'
  | 'previewSplitBonusReconciliation'
  | 'previewCorporateActionHistory'
  | 'approveCorporateActionImport'
  | 'approveCorporateActionImportWithIsinMismatch'
  | 'approveCorporateActionImportWithPriceValidationException'
  | 'approveCorporateActionImports'
  | 'previewCorporateActionRevocation'
  | 'revokeCorporateActionApproval'
  | 'autoApproveCorporateActionImports'
  | 'evaluateSimpleCashDividendPreparedScope'
  | 'executeSimpleCashDividendWriteStage'
  | 'saveCorporateActionValidationReport'
  | 'listCorporateActionActivityRuns'
  | 'listCorporateActionValidationReportItems'
  | 'approveRecommendedCorporateActionIsinMismatches'
  | 'recheckCorporateActionImports'
  | 'listCorporateActionImportResolutionHints'
  | 'listCorporateActionImportResolutionSuggestions'
  | 'quickResolveCorporateActionImport'
  | 'resolveCorporateActionImport'
  | 'runCorporateActionScan'
  | 'listCorporateActionScanResults'
  | 'getWatchlists'
  | 'createWatchlist'
  | 'renameWatchlist'
  | 'deleteWatchlist'
  | 'addToWatchlist'
  | 'removeFromWatchlist'
  | 'applyOfficialWatchlistUpdate'
  | 'replaceSourceLinkedWatchlist'
  | 'fetchOfficialWatchlistSource'
  | 'pickCsvFiles'
  | 'previewCsv'
  | 'importCsv'
  | 'previewNiftyHistory'
  | 'applyNiftyHistory'
  | 'getLatestManualImportRecovery'
  | 'listManualImportRecoveryHistory'
  | 'undoManualImportRecovery'
  | 'downloadBhavcopy'
  | 'downloadBhavcopyBatch'
  | 'runTrackedBhavcopyBatch'
  | 'cancelBhavcopyBatch'
  | 'downloadBsePriceHistory'
  | 'cancelBsePriceHistoryDownload'
  | 'getBhavcopySettings'
  | 'saveBhavcopySettings'
  | 'getBhavcopyDefaultTemplates'
  | 'listMarketHolidays'
  | 'addMarketHoliday'
  | 'deleteMarketHoliday'
  | 'listOfficialExchangeHolidaySnapshots'
  | 'listOfficialExchangeHolidays'
  | 'getHolidayCalendarView'
  | 'previewOfficialHolidayCsv'
  | 'applyOfficialHolidayCsv'
  | 'listHolidaySourceRegistry'
  | 'upsertHolidaySourceUrl'
  | 'previewOfficialExchangeHolidays'
  | 'applyOfficialExchangeHolidays'
  | 'getSavedLayouts'
  | 'saveLayout'
  | 'loadLayout'
  | 'deleteLayout'
  | 'getSetting'
  | 'setSetting'
  | 'validateBinaryParity'
  | 'previewLegacyDuplicateDateRepair'
  | 'applyLegacyDuplicateDateRepair'
  | 'getAdjustedEodStatus'
  | 'syncAdjustedEodStore'
  | 'rebuildAdjustedEodStore'
  | 'retryAdjustedEodRefresh'
  | 'getAdjustedEodCoverage'
  | 'onImportProgress'
  | 'onQuoteDeleteProgress'
  | 'onCorporateActionProgress'
  | 'onDownloadProgress'
  | 'onDownloadResult'
  | 'onDailyMarketSnapshotProgress'
  | 'onMarketMoversProgress'
  | 'onIntradayImportProgress'
  | 'onLiveFeedStatus'
  | 'onPastPrices'
  | 'onIntradayScanProgress'
  | 'onLiveScanUpdate'
  | 'onLiveScanEnd'
  | 'onDnnResearchExportProgress'
  | 'onQuoteExportProgress'
  | 'onAdjustedEodRefresh'
  | 'onDatabaseChanged'
> &
  Partial<DesktopPluginClientApi>;
