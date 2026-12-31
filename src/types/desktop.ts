export interface KnownDatabase {
  path: string;
  label: string;
  lastOpenedAt: string;
}

export interface DbStats {
  dbName: string;
  dbSizeMb: number;
  symbolCount: number;
  barCount: number;
  dateFrom: string | null;
  dateTo: string | null;
}

export interface InstrumentKey {
  symbol: string;
  exchange: string;
}

export interface InstrumentSummary extends InstrumentKey {
  name?: string | null;
  series?: string | null;
  isin?: string | null;
  isActive?: boolean | null;
  lifecycleStatus?: string | null;
  lastPriceDate?: string | null;
  exchangeLatestPriceDate?: string | null;
  resolvedFromAlias?: boolean;
  matchedSymbol?: string | null;
  matchedName?: string | null;
}

export type SymbolExchangeFilter = 'all' | (string & {});

/** SL-2: input for the whole-exchange Daily Scan universe. */
export interface ListRecentlyTradedSymbolsInput {
  exchange: string;
  seriesFilter?: SymbolSeriesFilter;
  seriesValues?: string[];
  /** Trading sessions back from the exchange's latest bar (1-60). */
  sessions: number;
  limit?: number;
}

export interface RecentTradingCutoff {
  exchange: string;
  latestDate: string | null;
  /** Oldest last-bar date that still counts as traded; null when nothing is excluded. */
  cutoffDate: string | null;
  /** Coverage receipts, a calendar fallback, or no bar dates known (nothing excluded). */
  basis: 'sessions' | 'calendar' | 'unknown';
  listed: number;
  excluded: number;
}

export interface RecentlyTradedSymbols {
  symbols: InstrumentSummary[];
  listedCount: number;
  excludedCount: number;
  sessions: number;
  cutoffs: RecentTradingCutoff[];
  /** The symbols left out, with their last bar date. */
  excluded?: Array<{ exchange: string; symbol: string; lastDate: string }>;
}
export type SymbolSeriesFilter = 'all' | 'nseEquity' | 'nseEq' | 'nseEqTradeForTrade' | 'nseSme';

export interface WatchlistItem extends InstrumentKey {
  name: string | null;
}

export type WatchlistSourceType = 'official';
export type WatchlistSourceExchange = 'NSE' | 'BSE' | (string & {});
export type WatchlistSourceGroupType = 'sector' | 'index';

export interface WatchlistSourceMeta {
  sourceType: WatchlistSourceType;
  sourceExchange: WatchlistSourceExchange;
  sourceGroupType: WatchlistSourceGroupType;
  sourceKey: string;
  sourceDisplayName: string;
  lastSyncedAt: string | null;
}

export interface WatchlistCreateInput {
  databaseIdentity?: string;
  members?: InstrumentKey[];
  name: string;
  sourceMeta?: WatchlistSourceMeta | null;
}

export interface WatchlistRenameInput {
  watchlistId: number;
  name: string;
}

export interface WatchlistDeleteInput {
  watchlistId: number;
}

export interface OfficialWatchlistUpdateInput {
  expectedMembers: InstrumentKey[];
  databaseIdentity: string;
  sourceMeta: WatchlistSourceMeta;
  watchlistId: number;
  symbolsToAdd: InstrumentKey[];
  symbolsToRemove: InstrumentKey[];
  lastSyncedAt: string;
}

export interface SourceLinkedWatchlistReplaceInput {
  databaseIdentity: string;
  watchlistId: number;
  members: InstrumentKey[];
  sourceMeta: WatchlistSourceMeta;
}

export interface OfficialWatchlistSourceFetchInput {
  url: string;
}

export interface Watchlist {
  id: number;
  name: string;
  sourceMeta?: WatchlistSourceMeta | null;
  items: WatchlistItem[];
}

export interface EodRow {
  date: string;
  open: number;
  high: number;
  low: number;
  close: number;
  prevClose?: number | null;
  volume: number;
  openInterest?: number;
}

export interface ChartEventMarker {
  id: string;
  effectiveDate: string;
  type: 'BONUS' | 'SPLIT' | 'DIVIDEND' | 'RIGHTS' | 'DEMERGER' | 'NAME_CHANGE' | 'SYMBOL_CHANGE';
  label: 'B' | 'S' | 'D' | 'R' | 'M' | 'N' | 'T';
  description: string;
}

export interface EodDataInput {
  symbol: string;
  exchange: string;
  from?: string;
  to?: string;
  adjusted?: boolean;
  includeDividendAdjustments?: boolean;
  includeRightsAdjustments?: boolean;
  resolveIdentity?: boolean;
  /** Client-side cache context; never forwarded as a database selection command. */
  databasePath?: string | null;
  forceReload?: boolean;
  /** Explicit bounded read. The cursor excludes the named trading date. */
  historyPage?: { version: 1; limit: number; before?: string };
  /** Opt-in Tauri transport. Omit to use the existing Base64 response. */
  binaryTransport?: 'raw';
}

export interface EodDataResult {
  requestedSymbol: string;
  requestedExchange: string;
  adjusted: boolean;
  includeDividendAdjustments: boolean;
  includeRightsAdjustments: boolean;
  instrument: InstrumentSummary | null;
  bars: EodRow[];
  events: ChartEventMarker[];
  /** Present when the bars are built from intraday data, or come from a broker. The app does not adjust them. */
  builtDaily?: BuiltDailyInfo;
  historyPage?: { version: 1; nextBefore: string | null };
}

export interface BuiltDailyInfo {
  /** The last day, when it was imported before its trading was over. Scans leave it out. */
  unfinishedDate: string | null;
  /** Whose days come before those from the intraday data. Missing for none. */
  brokerDays?: BrokerDaysInfo;
}

/** The daily bars of a broker, of a symbol without a daily file of its own. */
export interface BrokerDaysInfo {
  brokerName: string;
  /** Adjusted for splits and bonuses, by the broker. */
  adjusted: boolean;
}

/** SCN-4: a scan target whose daily bars are built from its intraday data. */
export interface BuiltDailySymbol extends BuiltDailyInfo {
  exchange: string;
  symbol: string;
}

/**
 * IEOD-01 I5: one bounded page of intraday bars for one symbol and one time
 * frame. Times are UTC microseconds as whole numbers. A bar belongs to the
 * range [fromUs, toUs) by its start, and is always built whole.
 */
export interface IntradayHistoryInput {
  version: 1;
  symbol: string;
  exchange: string;
  /** A tick, second, minute or hour time frame: 100t, 30s, 5m, 2h. */
  timeFrame: string;
  fromUs: number;
  toUs: number;
  /** Bars wanted on this page: 1 to 4,096. */
  limit: number;
  /** `nextBefore` of the page read before this one. Omit for the newest page. */
  before?: string;
  /** Renko bricks from every price in place of the bars. Only for a tick, second or range time frame. */
  renko?: IntradayRenkoInput;
}

/** How the size of the bricks of each trading day is found. */
export interface IntradayRenkoInput {
  /** `percent`: of the close of the day before. `atr`: the average range of the 1-minute bars of the day before. */
  size: 'points' | 'percent' | 'atr';
  /** The points or the percentage, with at most four decimals. */
  value?: string;
}

export interface IntradayHistoryBar {
  /** Inclusive. For a tick bar, the time of its first trade. */
  startUs: number;
  /** Exclusive for second, minute and hour bars. For a tick bar, the time of its last trade. */
  endUs: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  /** For a Renko brick: its number among the bricks of its trading day, from 0. */
  openInterest: number;
  tradeCount: number;
  /**
   * Bit 0: built from ticks. Bit 1: imported. Bit 3: the spike filter left a trade out of the prices.
   * Bit 16: a Renko brick that the price has not finished yet.
   */
  flags: number;
}

export interface IntradayHistoryResult {
  requestedSymbol: string;
  requestedExchange: string;
  /** The time frame in its one form: 60m is 1h. */
  timeFrame: string;
  source: 'ticks' | 'minuteBars';
  /** Null when the symbol has no intraday file. */
  priceScale: number | null;
  sizeScale: number | null;
  /** 1t when the symbol has ticks, 1m when it has only 1-minute bars, null when it has neither. */
  finestTimeFrame: string | null;
  spikeFilter: {
    /** `off`, or the threshold like `100bp`. */
    setting: string;
    barsAffected: number;
    /** Null for minute and hour bars: the 1-minute bar file does not hold the count. */
    tradesLeftOut: number | null;
    barsDropped: number | null;
  };
  /** Stored trades or 1-minute bars this request read. */
  recordsRead: number;
  /** Months this page looked at whose 1-minute bar file is missing or out of date. */
  barMonthsNotCurrent: number;
  /** Only for Renko bricks. The box size of the newest day is null on a page behind another one. */
  renko?: { boxSize: number | null };
  /**
   * `nextBefore` is null when the range holds no older bar. A page stopped by
   * `records` can hold no bar and still carry a continuation: read on.
   */
  historyPage: { version: 1; nextBefore: string | null; stoppedBy: 'end' | 'bars' | 'records' };
  /** In time order, oldest first. */
  bars: IntradayHistoryBar[];
}

/** IEOD-01 I6: asks which intraday data one symbol has stored. */
export interface IntradayCoverageInput {
  version: 1;
  symbol: string;
  exchange: string;
}

export interface IntradayCoverage {
  version: 1;
  symbol: string;
  exchange: string;
  /** 1t when the symbol has ticks, else 1s with 1-second bars, 1m with only 1-minute bars, null with none of them. */
  finestTimeFrame: '1t' | '1s' | '1m' | null;
  hasTicks: boolean;
  hasMinuteBars: boolean;
}

/**
 * IEOD-01 I6: the Intraday settings as they travel over the bridge and as
 * they are stored (design section 5.2). No market is built in: every value is
 * the user's. Times are HH:MM on the market's clock; 00:00 to 00:00 means a
 * session is not set.
 */
export interface IntradaySettingsValues {
  filtering: 'show24Hours' | 'daySessionOnly' | 'nightSessionOnly' | 'dayAndNightSessions';
  filterWeekends: boolean;
  daySessionStart: string;
  daySessionEnd: string;
  nightSessionStart: string;
  nightSessionEnd: string;
  dailyBarsUse: 'exchangeTime' | 'localTime' | 'sessionTimes';
  firstDayOfWeek: 'monday' | 'tuesday' | 'wednesday' | 'thursday' | 'friday' | 'saturday' | 'sunday';
  /** An offset from UTC such as +05:30, in steps of 15 minutes. */
  marketTimeZone: string;
  dailyChartsRead: 'dailyFileWhenPresent' | 'alwaysIntraday';
  barTimeShows: 'start' | 'end';
}

/** IEOD-01 I8: asks for one symbol's price step, which range bars are measured in. */
export interface IntradayPriceStepInput {
  version: 1;
  exchange: string;
  symbol: string;
}

/** IEOD-01 I8: stores one symbol's price step as exact decimal text. Left out or null removes it. */
export interface SaveIntradayPriceStepInput {
  version: 1;
  exchange: string;
  symbol: string;
  priceStep?: string | null;
}

export interface IntradayPriceStepResult {
  version: 1;
  /** The names as stored, in capitals. */
  exchange: string;
  symbol: string;
  /** The stored step as decimal text, such as `0.5`. Null when none is stored yet. */
  priceStep: string | null;
  /** The most common price change of the newest stored day of trades. Null when there is none, and once a step is stored. */
  suggestedPriceStep: string | null;
  /** Whether the symbol has stored trades. Range bars are built from them. */
  hasTicks: boolean;
}

/** IEOD-01: a maintenance request that names nothing but its version. */
export interface IntradayMaintenanceInput {
  version: 1;
}

/** IEOD-01: the spike filter of the open database (design section 7). */
export interface IntradaySpikeFilterResult {
  version: 1;
  /** `off`, or the threshold in basis points like `100bp` (1%). */
  setting: string;
  /** False while the database has no setting stored and uses the default. */
  stored: boolean;
  defaultSetting: string;
  maxBasisPoints: number;
}

export interface SaveIntradaySpikeFilterInput {
  version: 1;
  /** `off`, or the threshold in basis points like `100bp`. */
  setting: string;
}

/** IEOD-01: what a rebuild of the 1-minute bars did. No tick file changes. */
export interface IntradayBarRebuildResult {
  version: 1;
  /** The spike filter the bars are built with now. */
  setting: string;
  symbols: number;
  barFilesChecked: number;
  barFilesRebuilt: number;
  barsBuilt: number;
  tradesLeftOut: number;
  dailyFilesBuilt: number;
  dailyFilesRemoved: number;
  /** Why the bars could not be brought in line now. A stored setting stays stored. */
  pending: string | null;
}

/** IEOD-01: asks what intraday data one symbol has stored. */
export interface IntradayStoredDataInput {
  version: 1;
  exchange: string;
  symbol: string;
}

export interface IntradayStoredData {
  version: 1;
  /** The names as stored, in capitals. */
  exchange: string;
  symbol: string;
  /** Tick files: one per UTC day. */
  tickDays: number;
  /** `YYYYMMDD`, UTC. */
  firstTickDay: string | null;
  lastTickDay: string | null;
  /** 1-minute bar files: one per UTC month. */
  barMonths: number;
  /** `YYYYMM`, UTC. */
  firstBarMonth: string | null;
  lastBarMonth: string | null;
  hasBuiltDailyFile: boolean;
  hasPriceStep: boolean;
}

/** Phase 9: a live feed request that names nothing but its version. */
export interface LiveFeedInput {
  version: 1;
}

export type LiveFeedState = 'connected' | 'delayed' | 'stale' | 'replaying' | 'stopped';
export type LiveReplaySpeed = '1x' | '10x' | 'full';

/** Phase 9: how a feed stands. Each update says everything, so a missed one is no loss. */
export interface LiveFeedStatus {
  version: 1;
  state: LiveFeedState;
  feedName: string | null;
  symbolCount: number;
  /** The first symbols, as `EXCHANGE:SYMBOL`. */
  symbols: string[];
  lastTradeTimeUs: number | null;
  tradesReceived: number;
  /** Ticks in the live log. They survive a kill of the app. */
  tradesLogged: number;
  /** Ticks of the log that are in the day files. */
  tradesJoined: number;
  /** Ticks of those that the day files did not have yet. */
  tradesStored: number;
  /** Ticks an earlier feed left in the log, joined now. */
  tradesRecovered: number;
  tradesRepeated: number;
  tradesLate: number;
  tradesRefused: number;
  firstRefusal: string | null;
  gaps: number;
  openGaps: number;
  progressDone: number;
  progressTotal: number;
  /** How often the day files were changed. Charts read again when it rises. */
  saves: number;
  /** Why the last join did not happen. The ticks are safe in the log. */
  saveNote: string | null;
  endNote: string | null;
  failed: boolean;
}

/** Phase 9: replays one stored UTC day of ticks through the live feed. */
export interface StartLiveReplayInput {
  version: 1;
  exchange: string;
  symbols: string[];
  /** `YYYYMMDD`, UTC. */
  day: string;
  speed: LiveReplaySpeed;
  /** The exchange name the replayed ticks are stored under. */
  saveAsExchange: string;
}

export interface LiveFeedOverview {
  version: 1;
  running: boolean;
  /** The feed that runs, or the last one since the app was opened. */
  feed: LiveFeedStatus | null;
  /** Logs of the open database that no feed is writing to. */
  waitingLogs: number;
  waitingLogBytes: number;
}

/** Broker section: what `broker.json` of a plugin says. */
export interface BrokerManifest {
  id: string;
  name: string;
  version: string;
  publisher: string;
  contractVersion: number;
  offers: BrokerOffer[];
}

export type BrokerOffer = 'symbols' | 'livePrices' | 'history' | 'trading';
/** Whether a login is kept: in an encrypted file, or only until the app is closed. */
export type BrokerLoginKept = 'nothing' | 'saved' | 'untilClosed';

export interface BrokerRow {
  id: string;
  /** Missing when `broker.json` cannot be read any more. */
  manifest: BrokerManifest | null;
  fingerprint: string;
  enabled: boolean;
  /** Why it cannot be used. It counts as switched off then. */
  problem: string | null;
  login: BrokerLoginKept;
  /** The watchlist whose symbols get live prices from this broker. */
  watchlist: BrokerWatchlistChoice | null;
  /** How many symbols the broker allows. Known once its program has run. */
  maxSymbols: number | null;
  /** The clock of the broker. Known once its program has run. */
  utcOffsetMinutes: number | null;
  /** When its exchanges trade, on that clock. */
  tradingHours: ({ exchange: string } & TradingSession)[];
}

/** From a minute after midnight to the first one that no longer counts. An end before the start is on the next day. */
export interface TradingSession {
  startMinute: number;
  endMinute: number;
}

/** A watchlist of the open database, by its number and its name. */
export interface BrokerWatchlistChoice {
  id: number;
  name: string;
}

/** A database by its folder. The name inside a database is the same in a copy. */
export interface NamedDatabase {
  path: string;
  name: string;
}

/** The data source of the open database (Database > Database Settings). */
export interface DataSourceOverview {
  /** Missing when no database is open. */
  database: NamedDatabase | null;
  /** Missing for a local database. */
  broker: string | null;
  /** Missing when the broker is not installed on this PC. */
  brokerName: string | null;
  watchlist: BrokerWatchlistChoice | null;
  /** False when the database was copied or moved since the choice. */
  confirmed: boolean;
  /** The database that a running feed saves into. It can be another one. */
  feedDatabase: NamedDatabase | null;
  /** The hours for saving that the user has typed, by exchange and on the clock of the broker. */
  savingHours: Record<string, TradingSession>;
  /** The time zone of the database, as minutes from UTC. Missing when none was ever chosen. */
  timeZoneMinutes: number | null;
}

export interface SetSavingHoursInput {
  /** The database that the user saw. Another one is not changed. */
  databasePath: string;
  exchange: string;
  /** `null` for the hours of the broker. */
  hours: TradingSession | null;
}

export interface SetDataSourceInput {
  /** The database that the user saw. Another one is not changed. */
  databasePath: string;
  broker: string | null;
  watchlist: BrokerWatchlistChoice | null;
}

export type BrokerSymbolKind = 'share' | 'index' | 'future' | 'call' | 'put';

/** One line of a broker's list of symbols. */
export interface BrokerListedSymbol {
  /** The broker's own code. No other line has the same. */
  code: string;
  /** The broker's own name. */
  name: string;
  description?: string;
  kind: BrokerSymbolKind;
  exchange: string;
  symbol: string;
  expiry?: string;
  strike?: string;
  lotSize?: number;
  priceStep?: string;
  isin?: string;
}

export interface BrokerListInfo {
  loadedAtMs: number;
  count: number;
  source: string;
}

/** How a symbol of the database fits the broker's list. */
export type ManagedSymbolState =
  | { kind: 'known'; name: string; isinDiffers: boolean }
  | { kind: 'linked'; name: string }
  | { kind: 'question'; reason: 'sameIsin' | 'isAnIndex' | 'otherSigns'; offered: BrokerListedSymbol }
  | { kind: 'notTheSame' }
  | { kind: 'gone'; name: string }
  /** A contract whose last day is over, such as `2026-12-29`. */
  | { kind: 'expired'; on: string }
  | { kind: 'unknown' };

export interface ManagedSymbol {
  exchange: string;
  symbol: string;
  /** In the watchlist of the live symbols. */
  live: boolean;
  /** Added in the Symbol Manager, so it can be taken out there. */
  added: boolean;
  /** Missing while no list is loaded. */
  state: ManagedSymbolState | null;
}

/** Database > Symbol Manager. */
export interface SymbolManagerOverview {
  database: NamedDatabase | null;
  /** Missing for a local database. */
  broker: string | null;
  brokerName: string | null;
  /** Missing when it was never loaded. */
  list: BrokerListInfo | null;
  exchanges: string[];
  symbols: ManagedSymbol[];
  symbolsLeftOut: boolean;
}

export interface SearchBrokerSymbolsInput {
  databasePath: string;
  text: string;
  kind: BrokerSymbolKind | null;
  exchange: string | null;
}

export interface FoundBrokerSymbols {
  /** `appSymbol` is its name in the app. That of a contract has its last day, such as `NIFTY-29DEC2026-FUT`. */
  symbols: (BrokerListedSymbol & { inDatabase: boolean; appSymbol: string })[];
  total: number;
}

export interface AddBrokerSymbolsInput {
  databasePath: string;
  codes: string[];
  watchlistId: number | null;
}

export interface AddedBrokerSymbols {
  added: number;
  already: number;
  inWatchlist: number;
  /** Why some were left out. */
  refused: string[];
}

export type SymbolDecision = 'yes' | 'no' | 'undo' | 'remove';

export interface DecideBrokerSymbolInput {
  databasePath: string;
  exchange: string;
  symbol: string;
  decision: SymbolDecision;
  /** The code of the symbol that was offered. Only for `yes`. */
  code: string | null;
}

export interface LiveChartBarsInput {
  databasePath: string;
  exchange: string;
  symbol: string;
  timeFrame: string;
  renko?: IntradayRenkoInput;
}

export interface LiveDayBar {
  /** YYYY-MM-DD. */
  date: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  /** The daily chart shows a daily file of its own. When that has this day already, it counts. */
  hasDailyFile: boolean;
}

/** What deleting a symbol from the open database would remove. */
export interface SymbolDeletePreview {
  exchange: string;
  symbol: string;
  intraday: IntradayStoredData;
  watchlists: string[];
  /** Why it cannot be deleted now. */
  refused: string | null;
}

export interface DeleteSymbolInput {
  databasePath: string;
  exchange: string;
  symbol: string;
  /** What the user typed. */
  confirmSymbol: string;
}

export interface LiveSymbolPrice {
  exchange: string;
  symbol: string;
  price: string;
  timeUs: number;
}

export type BrokerFeedPhase = 'connecting' | 'connected' | 'waiting' | 'ended';

/** When an exchange of a feed trades, from Monday to Friday on a clock of its own. An end before the start is on the next day. */
export interface BrokerFeedHours {
  exchange: string;
  utcOffsetMinutes: number;
  sessions: TradingSession[];
  /** The user has typed them, and not the broker. */
  own: boolean;
}

/** Broker section, step 4: how a broker's connection stands, beyond what the live feed itself tells. */
/** How the loading of past prices from the connected broker stands. */
export interface PastPricesStatus {
  databasePath: string;
  loading: boolean;
  symbolsDone: number;
  symbolsTotal: number;
  /** The symbols whose stored bars were changed since the last report. */
  changed: InstrumentKey[];
  problemCount: number;
  /** The first of them, each with its symbol. */
  problems: string[];
}

export interface BrokerFeedStatus {
  broker: string;
  name: string;
  phase: BrokerFeedPhase;
  /** While it waits: how long until the next try. */
  retryInSeconds: number | null;
  /** Why the connection broke, or why it ended. */
  problem: string | null;
  symbolCount: number;
  maxSymbols: number;
  /** Symbols of the watchlist the broker does not know. */
  unknownCount: number;
  /** The first of them, as `EXCHANGE:SYMBOL`. */
  unknown: string[];
  removedCount: number;
  removed: { symbol: string; reason: string }[];
  /** Prices the broker's program left out because it could not keep up. */
  pricesLeftOut: number;
  pricesRefused: number;
  /** The exchanges of the feed that have hours. Every price of another one counts. */
  tradingHours: BrokerFeedHours[];
  /** Prices that were left out, because they are not of today or outside the trading hours. */
  pricesOutsideHours: number;
  /** The user wants every price of today, as for a special session. */
  savesAllToday: boolean;
  wrongLines: number;
  /** False when the broker sends no volume at all. */
  sendsVolume: boolean;
  /** Symbols that came without a volume, such as an index. */
  symbolsWithoutVolume: number;
  volumeFell: number;
  reconnects: number;
  failures: number;
  /** What the broker said to the user last. */
  notes: string[];
  loginNotSaved: string | null;
}

export interface BrokerOverview {
  on: boolean;
  /** False on Linux and macOS, where a login is asked for again. */
  savesLogins: boolean;
  brokers: BrokerRow[];
  /** The one broker that gives live prices. */
  liveBroker: string | null;
  /** The broker that is connected, or the last one that was. */
  feed: BrokerFeedStatus | null;
}

/** A picked folder, for the user to approve. Nothing is installed yet. */
export interface BrokerReview {
  manifest: BrokerManifest;
  fingerprint: string;
  files: number;
  /** The installed broker that it takes the place of. */
  replaces: { manifest: BrokerManifest | null; sameFiles: boolean; login: BrokerLoginKept } | null;
}

export interface BrokerLoginField {
  name: string;
  label: string;
  secret: boolean;
}

export type BrokerLoginStep =
  | { kind: 'form'; fields: BrokerLoginField[]; help: string; problem: string | null }
  | { kind: 'question'; fields: BrokerLoginField[] }
  | { kind: 'browser'; host: string }
  | { kind: 'done'; endsAtUs: number | null; kept: BrokerLoginKept; problem: string | null };

export interface BrokerLoginAnswer {
  /** The number of this login. The next call names it. */
  login: number;
  step: BrokerLoginStep;
  /** What the broker said to the user meanwhile. */
  notes: string[];
}

export interface BrokerLogOut {
  wasLoggedIn: boolean;
  kept: BrokerLoginKept;
  problem: string | null;
}

export interface SaveWaitingTicksResult {
  version: 1;
  logsSaved: number;
  tradesRead: number;
  tradesStored: number;
  damagedLogs: number;
}

/** IEOD-01: deletes the intraday data of one symbol. `confirmSymbol` is the symbol typed again. */
export interface DeleteIntradayDataInput {
  version: 1;
  exchange: string;
  symbol: string;
  confirmSymbol: string;
}

export interface DeleteIntradayDataResult {
  version: 1;
  exchange: string;
  symbol: string;
  tickFilesRemoved: number;
  barFilesRemoved: number;
  builtDailyFileRemoved: boolean;
  priceStepRemoved: boolean;
}

/** Asks for the settings of the database (no exchange) or of the symbols of one exchange name. */
/** Scanner phases 7 and 10: one symbol of an intraday scan. */
export interface IntradayScanTarget {
  exchange: string;
  symbol: string;
}

/** Minutes or hours in the one form the app saves, from `1m` to `4h`: `60m` is `1h`. */
export type IntradayScanTimeFrame = `${number}m` | `${number}h`;

/** Scanner part 7c: what an own signal rule compares. */
export type IntradayOwnRuleSide =
  | { kind: 'constant'; value: number }
  | { kind: 'ohlc'; source: IntradayOwnRuleSource }
  | { kind: 'ema' | 'sma' | 'rsi'; period: number; source: IntradayOwnRuleSource };

export type IntradayOwnRuleSource = 'close' | 'open' | 'high' | 'low' | 'hl2' | 'hlc3' | 'ohlc4';

/** One of the user's own signal rules, with all that is needed to judge it. */
export interface IntradayOwnRule {
  /** `own:` and the id the rule was saved under. */
  id: string;
  label: string;
  conditionType: 'crosses_above' | 'crosses_below' | 'greater_than' | 'less_than';
  seriesA: IntradayOwnRuleSide;
  seriesB: IntradayOwnRuleSide;
}

/** Scanner phase 7: which intraday rules to look for, and where. */
export interface IntradayScanInput {
  version: 1;
  timeFrame: IntradayScanTimeFrame;
  /** Left out: every symbol with stored intraday data. A live scan covers the feed's symbols instead. */
  targets?: IntradayScanTarget[];
  /** Intraday rules, candle patterns, signals and own signal rules, by their ids. */
  rules: string[];
  /** What the own rules among them are. Left out when none is chosen. */
  ownRules?: IntradayOwnRule[];
  openingRangeMinutes: number;
  /** 200 means twice the average. */
  volumeFactorPercent: number;
  volumeAverageBars: number;
  /** How many of the newest closed bars a match may lie on. Left out: the whole trading day. */
  withinBars?: number;
}

/** One closed bar of one symbol that fulfils one rule. */
export interface IntradayScanMatch extends IntradayScanTarget {
  ruleId: string;
  /** Only of an own signal rule: its name when the scan was started. */
  ruleLabel?: string;
  direction: 'bullish' | 'bearish' | 'neutral';
  timeFrame: IntradayScanTimeFrame;
  /** The bar in UTC microseconds: start inclusive, end exclusive. */
  barStartUs: number;
  barEndUs: number;
  close: number;
  volume: number;
  /** The price the rule compares with. */
  level: number | null;
  volumeRatio: number | null;
  fromTicks: boolean;
  /** The spike filter left a trade out of the bar's prices. */
  spikeFiltered: boolean;
}

export type IntradaySkipReason = 'noBars' | 'barsNotCurrent' | 'olderDay' | 'noClosedBar';

export interface IntradayScanSkip extends IntradayScanTarget {
  reason: IntradaySkipReason;
}

/** A rule that could not be judged for a symbol, or a symbol that failed. */
export interface IntradayScanNote extends IntradayScanTarget {
  /** Null when the whole symbol could not be read. */
  ruleId: string | null;
  /** Only of an own signal rule: its name when the scan was started. */
  ruleLabel?: string;
  message: string;
}

/** Up to where the data of one exchange name goes. */
export interface IntradayScanExchange {
  exchange: string;
  /** The latest trading day with a closed bar, as `YYYY-MM-DD`. */
  tradingDay: string;
  lastBarEndUs: number;
}

export interface IntradayScanReport {
  version: 1;
  timeFrame: IntradayScanTimeFrame;
  targets: number;
  /** Symbols that were judged. */
  scanned: number;
  exchanges: IntradayScanExchange[];
  /** Newest bar first. */
  matches: IntradayScanMatch[];
  /** How many older matches were left out, because a report holds 50,000. */
  matchesLeftOut: number;
  skipped: IntradayScanSkip[];
  notEvaluated: IntradayScanNote[];
  failed: IntradayScanNote[];
  /** True when the scan was stopped. The report then holds what was done. */
  cancelled: boolean;
  elapsedMs: number;
}

export interface IntradayScanProgress {
  version: 1;
  done: number;
  total: number;
}

/** Scanner phase 10: what one pass over the feed's symbols changed. */
export interface LiveScanUpdate {
  version: 1;
  /** Counts the passes from 1. */
  pass: number;
  /** The first pass shows what the day already held. Its matches are not news. */
  first: boolean;
  /** The feed has ended and this is the last pass. */
  last: boolean;
  saves: number;
  timeFrame: IntradayScanTimeFrame;
  exchanges: IntradayScanExchange[];
  added: IntradayScanMatch[];
  /** Matches of the pass before that a late tick took away. */
  withdrawn: IntradayScanMatch[];
  /** How many matches of the trading day stand after this pass. */
  standing: number;
  targets: number;
  scanned: number;
  skipped: IntradayScanSkip[];
  notEvaluated: IntradayScanNote[];
  failed: IntradayScanNote[];
  elapsedMs: number;
}

export interface LiveScanEnd {
  /** The error that ended the live scan, if any. */
  error: string | null;
}

export interface StopIntradayScanResult {
  /** False when no such scan was running. */
  stopped: boolean;
}

export interface IntradaySettingsInput {
  version: 1;
  exchange?: string | null;
}

export interface IntradaySettingsResult {
  version: 1;
  /** The exchange name asked for, as stored. Null for the database. */
  exchange: string | null;
  /** Where the settings come from: nothing stored, the database, or the exchange name's own copy. */
  source: 'default' | 'database' | 'exchange';
  settings: IntradaySettingsValues;
  /** The exchange names that carry their own copy of the settings. */
  exchangesWithOwnSettings: string[];
  /** The PC's offset from UTC in minutes, which "local time" daily bars use. */
  pcUtcOffsetMinutes: number;
}

/** With an exchange name and no settings, the exchange name's own copy is removed. */
export interface SaveIntradaySettingsInput {
  version: 1;
  exchange?: string | null;
  settings?: IntradaySettingsValues | null;
}

export interface SaveIntradaySettingsResult {
  version: 1;
  saved: IntradaySettingsResult;
  dailyFilesBuilt: number;
  dailyFilesRemoved: number;
  /** Why the daily files built from intraday data could not be updated now. The settings are saved all the same. */
  dailyFilesPending: string | null;
}

/**
 * IEOD-01 import dialog: the two intraday files the store reads. `ticks` is
 * one trade a row, `bars` is one 1-minute bar a row.
 */
export type IntradayCsvKind = 'ticks' | 'bars';

/** The preview may work the kind out from the header row. The import may not. */
export type IntradayCsvKindChoice = 'auto' | IntradayCsvKind;

export interface IntradayCsvPreviewInput {
  version: 1;
  kind: IntradayCsvKindChoice;
  filePath: string;
  /** Needed when the file has no symbol column. */
  symbol?: string;
  /** The time zone the file's times are written in, as minutes east of UTC. */
  fileUtcOffsetMinutes: number;
  /** Decimal places kept for trade sizes and volumes: 0 to 8. */
  sizeDecimals: number;
}

export interface IntradayCsvPreviewRow {
  /** Line of the file, counting the header row as line 1. */
  line: number;
  /** Why the import would reject this row, or null when it is readable. */
  error: string | null;
  symbol: string | null;
  /** UTC microseconds, as the row will be stored. */
  timeUs: number | null;
  /** Exact decimal text, in the order of `valueFields`. Empty for a rejected row. */
  values: string[];
}

export interface IntradayCsvPreviewResult {
  version: 1;
  kind: IntradayCsvKind;
  fileSizeBytes: number;
  /** Which header the import reads each field from. */
  columns: Array<{ field: string; header: string }>;
  valueFields: string[];
  /** The first rows of the file, at most `rowLimit`. */
  rows: IntradayCsvPreviewRow[];
  rowLimit: number;
  rowsReadable: number;
  rowsRejected: number;
  /** Ticks only: the most decimal places a size in the preview rows uses. */
  sizeDecimalsSeen: number | null;
  sizeDecimals: number;
  /** The file's time zone as text, like +05:30. */
  fileTimeZone: string;
  /** The market time zone the database already holds, or null when it has none yet. */
  marketTimeZone: string | null;
}

export interface IntradayCsvImportInput {
  version: 1;
  kind: IntradayCsvKind;
  filePath: string;
  /** The venue name typed in the dialog. The file never supplies it. */
  exchange: string;
  symbol?: string;
  fileUtcOffsetMinutes: number;
  sizeDecimals: number;
  /** Bars only, and required for them: a different bar for a stored minute replaces it or is skipped. */
  sameTime?: 'replace' | 'skip';
  /** Bars only: the file is 1-minute data with gaps, although no two of its bars are a minute apart. */
  sparseMinutesConfirmed?: boolean;
}

export type IntradayCsvImportPhase = 'reading' | 'preparing' | 'publishing' | 'buildingBars';

export interface IntradayCsvImportProgress {
  kind: IntradayCsvKind;
  phase: IntradayCsvImportPhase;
  rowsRead: number;
  bytesRead: number;
  bytesTotal: number;
  /** Files saved so far and in all. Zero until the import starts saving. */
  partitionsDone: number;
  partitionsTotal: number;
}

export interface IntradayCsvSymbolSummary {
  symbol: string;
  rowsStored: number;
  rowsDuplicate: number;
  rowsReplaced: number | null;
  rowsSkipped: number | null;
  rowsCoveredByTicks: number | null;
  firstTimeUs: number;
  lastTimeUs: number;
}

/** What rebuilding the 1-minute and daily bars did after the rows were stored. */
export interface IntradayCsvBarRefresh {
  cancelled: boolean;
  symbols: number;
  barFilesChecked: number;
  barFilesRebuilt: number;
  barFilesWritten: number;
  barFilesRemoved: number;
  barsBuilt: number;
  /** Trades the spike filter left out of the bar prices. */
  tradesLeftOut: number;
  minutesWithoutBar: number;
  importedBarsReplacedByTicks: number;
  dailyFilesBuilt: number;
  dailyFilesRemoved: number;
}

export interface IntradayCsvImportReport {
  kind: IntradayCsvKind;
  exchange: string;
  rowsRead: number;
  rowsStored: number;
  /** Rows the store already held, unchanged. */
  rowsDuplicate: number;
  rowsRejected: number;
  rowsOutOfOrder: number;
  /** The next four are for 1-minute bars, and null for ticks. */
  rowsReplaced: number | null;
  rowsSkipped: number | null;
  rowsCoveredByTicks: number | null;
  rowsRepeatedInFile: number | null;
  /** The first rejected rows, at most `rejectedListLimit`. */
  rejected: Array<{ line: number; reason: string }>;
  rejectedListLimit: number;
  firstTimeUs: number | null;
  lastTimeUs: number | null;
  symbols: IntradayCsvSymbolSummary[];
  partitionsWritten: number;
  partitionsUnchanged: number;
  /** Set when this import was the first and fixed the database's market time zone. */
  marketTimeZoneSet: string | null;
  bars: IntradayCsvBarRefresh;
}

export interface IntradayCsvImportResult {
  version: 1;
  /**
   * `needsSparseMinutesConfirmation`: nothing was stored. The file looks like
   * another bar size, and `message` says why. Import again with
   * `sparseMinutesConfirmed` when it is 1-minute data with gaps.
   */
  status: 'imported' | 'cancelled' | 'needsSparseMinutesConfirmation';
  message: string | null;
  report: IntradayCsvImportReport | null;
}

/**
 * One import screen, phase N1: what a picked file holds. `dailyBars` is one
 * row per symbol and day, `minuteBars` one 1-minute bar a row, `ticks` one
 * trade a row.
 */
export type ImportFileKind = 'dailyBars' | 'minuteBars' | 'ticks';

export interface ImportInspectInput {
  version: 1;
  filePaths: string[];
}

/** What one of the three readers said about a file. */
export interface ImportReaderVerdict {
  kind: ImportFileKind;
  /** True when the header row and every row read fit this reader. */
  fits: boolean;
  /** One sentence: what the reader found, or why the file does not fit it. */
  message: string;
}

export interface ImportFileInspection {
  filePath: string;
  /** Null when the file could not be opened. */
  fileSizeBytes: number | null;
  /** Null when the kind is not decided: no reader fits, two fit, or the rows look like daily rows stamped with midnight. */
  kind: ImportFileKind | null;
  /** Why, in a few words. */
  reason: string;
  /** Which header the decided kind reads each field from. Empty when the kind is not decided. */
  columns: Array<{ field: string; header: string }>;
  /** Data rows read, at most `rowLimit` of the result. */
  rowsRead: number;
  /** The three readers, in the order daily bars, 1-minute bars, ticks. Empty when the file could not be read at all. */
  readers: ImportReaderVerdict[];
  /** Why the file could not be read at all, or null. */
  error: string | null;
}

/** A suggestion for the import screen. Nothing is stored when files are inspected. */
export interface ImportInspectResult {
  version: 1;
  rowLimit: number;
  /** One entry per path of the input, in the same order. */
  files: ImportFileInspection[];
}

export interface DailyMarketSnapshotInput {
  requestId?: string;
  exchange?: SymbolExchangeFilter;
  historySessions?: number;
  adjusted?: boolean;
  includeDividendAdjustments?: boolean;
  includeRightsAdjustments?: boolean;
  seriesFilter?: SymbolSeriesFilter;
  seriesValues?: string[];
}

export type MarketMoversBasis = 'adjusted' | 'raw';

export interface MarketMoversSummaryInput {
  requestId?: string;
  expectedDatabasePath?: string;
  asOfDate?: string;
  basis: MarketMoversBasis;
  forceRefresh?: boolean;
  cacheOnly?: boolean;
}

export interface CancelMarketMoversSummaryInput {
  requestId: string;
}

export interface CancelMarketMoversSummaryResult {
  cancelled: boolean;
}

export interface MarketMoverSummaryRow {
  symbol: string;
  exchange: string;
  name: string | null;
  series: string | null;
  isIndex: boolean;
  tradingDate: string;
  close: number;
  previousClose: number;
  absoluteChange: number;
  changePercent: number;
  volume: number;
  turnover: number;
  averageVolume20: number | null;
  volumeRatio20: number | null;
  change5dPercent: number | null;
  change20dPercent: number | null;
  high52w: number | null;
  low52w: number | null;
  is52wHigh: boolean;
  is52wLow: boolean;
  isBuiltDaily: boolean;
}

export interface MarketMoversBreadth {
  advances: number;
  declines: number;
  unchanged: number;
}

export interface MarketMoversSummaryResult {
  requestId: string;
  cacheHit: boolean;
  durationMs: number;
  databaseIdentity: string;
  databaseRevision: string;
  basis: MarketMoversBasis;
  asOfDate: string | null;
  latestDatabaseDate: string | null;
  commonDateSymbolCount: number;
  commonDateCoveragePercent: number;
  coverageWarning: string | null;
  incompleteUniverseWarning: string | null;
  targetSymbolCount: number;
  fetchedSymbolCount: number;
  failedSymbolCount: number;
  insufficientHistoryCount: number;
  staleSymbolCount: number;
  invalidMetricsCount: number;
  breadth: MarketMoversBreadth;
  rows: MarketMoverSummaryRow[];
  fetchFailureMessages: string[];
}

export interface MarketMoversProgressEvent {
  requestId: string;
  processedSymbolCount: number;
  targetSymbolCount: number;
  fetchedSymbolCount: number;
  failedSymbolCount: number;
  currentSymbol: string | null;
  currentExchange: string | null;
  cancelled: boolean;
}

export interface CancelDailyMarketSnapshotInput {
  requestId: string;
}

export interface CancelDailyMarketSnapshotResult {
  cancelled: boolean;
}

export interface DailyMarketSnapshotProgressEvent {
  requestId: string;
  processedSymbolCount: number;
  targetSymbolCount: number;
  fetchedSymbolCount: number;
  failedSymbolCount: number;
  currentSymbol: string | null;
  currentExchange: string | null;
  cancelled: boolean;
}

export interface DailyMarketSnapshotSymbol {
  instrument: InstrumentSummary;
  bars: EodRow[];
  adjusted: boolean;
  includeDividendAdjustments: boolean;
  includeRightsAdjustments: boolean;
  events: ChartEventMarker[];
}

export interface DailyMarketSnapshotFailure {
  symbol: string;
  exchange: string;
  error: string;
}

export interface DailyMarketSnapshotResult {
  requestId: string;
  databaseIdentity: string;
  databaseRevision: string;
  latestDatabaseDate: string | null;
  targetSymbolCount: number;
  fetchedSymbolCount: number;
  failedSymbolCount: number;
  symbols: DailyMarketSnapshotSymbol[];
  failures: DailyMarketSnapshotFailure[];
}

export interface QuoteRow extends EodRow {
  symbol: string;
  exchange: string;
  prevClose: number | null;
}

export interface QuoteInput {
  symbol: string;
  exchange: string;
  date: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  openInterest?: number;
}

export interface QuoteDeleteRangeInput {
  symbol: string;
  exchange: string;
  fromDate: string;
  toDate: string;
}

export type QuoteStoreKind =
  | 'daily_raw'
  | 'daily_adj'
  | 'broker_daily'
  | 'bars_1m'
  | 'bars_1s'
  | 'ticks';

export interface QuoteEditorSymbolFilter {
  query?: string;
  exchange?: string;
  storeFilter?: QuoteStoreKind | 'ALL';
  includeInactive?: boolean;
  watchlistId?: number;
  limit?: number;
}

export interface QuoteEditorSymbolEntry {
  symbol: string;
  exchange: string;
  name: string;
  isActive: boolean;
  hasEod: boolean;
  hasAdjusted: boolean;
  hasBrokerDaily: boolean;
  hasBars1m: boolean;
  hasBars1s: boolean;
  hasTicks: boolean;
  priceScale: number;
  sizeScale: number;
  firstDate: string | null;
  lastDate: string | null;
}

export interface QuoteRangeListInput {
  exchange: string;
  symbol: string;
  fromDate?: string;
  toDate?: string;
  offset?: number;
  limit?: number;
  includeAdjustedDiff?: boolean;
}

export interface EodQuoteRow {
  date: string;
  open: number;
  high: number;
  low: number;
  close: number;
  prevClose: number | null;
  volume: number;
  openInterest: number;
  adjOpen?: number | null;
  adjHigh?: number | null;
  adjLow?: number | null;
  adjClose?: number | null;
  adjFactor?: number | null;
}

export interface PagedQuoteRows<T> {
  rows: T[];
  totalCount: number;
  offset: number;
  limit: number;
  priceScale: number;
  sizeScale: number;
  availablePartitions?: string[];
}

export interface BatchQuoteUpsertRow {
  date: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  openInterest?: number;
}

export interface BatchQuoteMutationRequest {
  exchange: string;
  symbol: string;
  upserts: BatchQuoteUpsertRow[];
  deletes: string[];
  triggerAdjustedSync?: boolean;
}

export interface BatchQuoteMutationResult {
  upsertedCount: number;
  deletedCount: number;
  adjustedRefreshed: boolean;
  affectedMinDate: string | null;
  affectedMaxDate: string | null;
}

export type IntradayQuoteStoreKind =
  | 'bars_1m'
  | 'bars_1s'
  | 'ticks'
  | 'broker_daily';

export type QuoteTimezone =
  | 'MARKET'
  | 'UTC'
  | 'LOCAL'
  | { offsetMinutes: number };

export interface IntradayQuoteRangeInput {
  exchange: string;
  symbol: string;
  store: IntradayQuoteStoreKind;
  partition?: string | null;
  fromUs?: number | null;
  toUs?: number | null;
  fromDate?: string | null;
  toDate?: string | null;
  timezone?: QuoteTimezone | null;
  offset?: number | null;
  limit?: number | null;
}

export interface IntradayQuoteRow {
  timeUs: number;
  displayDate: string;
  displayTime: string;
  open: number | null;
  high: number | null;
  low: number | null;
  close: number | null;
  prevClose: number | null;
  price: number | null;
  volume: number | null;
  size: number | null;
  openInterest: number | null;
  tradeCount: number | null;
  sequence: number | null;
  side: 'UNKNOWN' | 'BUY' | 'SELL' | null;
  flags: number;
  manualFlag: boolean;
}

export interface IntradayQuotePage {
  rows: IntradayQuoteRow[];
  totalCount: number;
  offset: number;
  limit: number;
  priceScale: number;
  sizeScale: number;
  availablePartitions: string[];
  activePartition: string | null;
  resolvedUtcOffsetMinutes: number;
  liveFeedActive: boolean;
  liveFeedReason: string | null;
  brokerOwnerName: string | null;
}

export interface IntradayQuoteUpsertRow {
  timeUs: number;
  date?: string | null;
  open?: number | null;
  high?: number | null;
  low?: number | null;
  close?: number | null;
  price?: number | null;
  volume?: number | null;
  size?: number | null;
  openInterest?: number | null;
  tradeCount?: number | null;
  sequence?: number | null;
  side?: 'UNKNOWN' | 'BUY' | 'SELL' | null;
  flags?: number | null;
}

export interface IntradayQuoteDeleteKey {
  timeUs: number;
  sequence?: number | null;
  date?: string | null;
}

export interface BatchIntradayQuoteMutationRequest {
  exchange: string;
  symbol: string;
  store: IntradayQuoteStoreKind;
  upserts: IntradayQuoteUpsertRow[];
  deletes: IntradayQuoteDeleteKey[];
  overwriteManualBars?: boolean;
}

export interface BatchIntradayQuoteMutationResult {
  upsertedCount: number;
  deletedCount: number;
  partitionsWritten: number;
  partitionsRemoved: number;
  bars1mRebuilt: number;
  dailyBuiltRefreshed: boolean;
}

export type QuoteExportFormat = 'csv' | 'txt' | 'json' | 'jsonl';

export type QuoteExportPreset =
  | 'generic'
  | 'amibroker'
  | 'ninjatrader'
  | 'raw_tick';

export type QuoteExportScope =
  | 'current_symbol'
  | 'selected_rows'
  | 'symbol_list'
  | 'entire_exchange';

export type QuoteExportPriceBasis = 'raw' | 'adjusted';

export type QuoteExportResampleTimeframe =
  | 'native'
  | '1m'
  | '5m'
  | '15m'
  | '1h'
  | '1d';

export type QuoteExportFileLayout = 'single_file' | 'per_symbol_folder';

export interface QuoteExportSymbolTarget {
  exchange: string;
  symbol: string;
}

export interface QuoteExportSelectedRow {
  exchange?: string | null;
  symbol?: string | null;
  date?: string | null;
  timeUs?: number | null;
  displayDate?: string | null;
  displayTime?: string | null;
  open?: number | null;
  high?: number | null;
  low?: number | null;
  close?: number | null;
  prevClose?: number | null;
  price?: number | null;
  volume?: number | null;
  size?: number | null;
  openInterest?: number | null;
  tradeCount?: number | null;
  sequence?: number | null;
  side?: 'UNKNOWN' | 'BUY' | 'SELL' | null;
  flags?: number | null;
}

export interface QuoteExportRequest {
  jobId: string;
  format: QuoteExportFormat;
  preset: QuoteExportPreset;
  delimiter?: ',' | '\t' | ';' | '|' | null;
  includeHeader: boolean;
  timezone: QuoteTimezone;
  priceBasis: QuoteExportPriceBasis;
  resampleTimeframe: QuoteExportResampleTimeframe;
  store: QuoteStoreKind;
  scope: QuoteExportScope;
  exchange?: string | null;
  symbol?: string | null;
  symbols?: QuoteExportSymbolTarget[] | null;
  fromDate?: string | null;
  toDate?: string | null;
  selectedRows?: QuoteExportSelectedRow[] | null;
  fileLayout: QuoteExportFileLayout;
  targetPath: string;
  includeInactive?: boolean | null;
}

export interface QuoteExportProgressEvent {
  jobId: string;
  processedSymbols: number;
  totalSymbols: number;
  writtenRows: number;
  writtenFiles: number;
  currentExchange: string | null;
  currentSymbol: string | null;
  percent: number;
  status: string;
  message: string;
}

export interface QuoteExportSummary {
  jobId: string;
  status: 'complete' | 'cancelled' | string;
  targetPath: string;
  writtenFiles: number;
  writtenRows: number;
  processedSymbols: number;
  totalSymbols: number;
  skippedSymbols: number;
  elapsedMs: number;
}

export interface PickQuoteExportTargetInput {
  fileLayout: QuoteExportFileLayout;
  format: QuoteExportFormat;
  suggestedFileName?: string | null;
  title?: string | null;
}

export interface PickQuoteExportTargetResult {
  selectedPath: string | null;
}

export interface QuoteEditorTarget {
  exchange: string;
  symbol: string;
  store?: QuoteStoreKind;
  targetDate?: string;
  targetTimestampUs?: number;
}

export type QuoteAnomalyKind =
  | 'OHLC_BOUNDS'
  | 'ZERO_OR_NEG_PRICE'
  | 'UNADJUSTED_SPIKE'
  | 'ZERO_VOL_FLAT'
  | 'CALENDAR_GAP';

export type QuoteAnomalySeverity = 'error' | 'warning';

export type QuoteAnomalySuggestedFix = 'CLAMP_HL' | 'INTERPOLATE' | 'DELETE';

export interface QuoteAnomalyItem {
  rowKey: string;
  date: string;
  time?: string;
  timestampUs?: number;
  kind: QuoteAnomalyKind;
  severity: QuoteAnomalySeverity;
  message: string;
  suggestedFix?: QuoteAnomalySuggestedFix;
}

export interface ScanQuoteAnomaliesInput {
  store: QuoteStoreKind;
  exchange: string;
  symbol: string;
  fromDate?: string | null;
  toDate?: string | null;
  timezone?: QuoteTimezone | null;
  spikeThresholdPct?: number | null;
  maxCalendarGapDays?: number | null;
  limit?: number | null;
}

export interface ScanQuoteAnomaliesResult {
  items: QuoteAnomalyItem[];
  scannedRows: number;
  totalFound: number;
  truncated: boolean;
  errorCount: number;
  warningCount: number;
  resolvedOffsetMinutes: number;
}

export interface MergeSymbolsInput {
  sourceSymbol: string;
  sourceExchange: string;
  targetSymbol: string;
  targetExchange: string;
  targetName?: string | null;
  overwriteDuplicates?: boolean;
  deleteSourceAfterMerge?: boolean;
}

export interface MergeSymbolsResult {
  mergedRows: number;
  mergedWatchlistItems: number;
  targetSymbol: string;
  targetExchange: string;
}

export type CorporateActionType =
  | 'SPLIT'
  | 'BONUS'
  | 'DIVIDEND'
  | 'RIGHTS'
  | 'DEMERGER'
  | 'NAME_CHANGE'
  | 'SYMBOL_CHANGE'
  | 'BOTH';

export interface CorporateActionInput {
  actionType: CorporateActionType;
  exchange: string;
  effectiveDate: string;
  symbol?: string;
  isin?: string | null;
  recordDate?: string | null;
  ratioNum?: number | null;
  ratioDen?: number | null;
  oldFaceValue?: number | null;
  newFaceValue?: number | null;
  cashAmount?: number | null;
  costAllocationPct?: number | null;
  spunoffSymbol?: string | null;
  adjustVolume?: boolean;
  oldSymbol?: string | null;
  oldName?: string | null;
  newSymbol?: string | null;
  newName?: string | null;
  currentSymbol?: string | null;
  currentName?: string | null;
  note?: string | null;
  source?: string | null;
  sourceRef?: string | null;
}

export interface CorporateActionResult {
  storedRecordId: number;
  actionType: CorporateActionType;
  exchange: string;
  effectiveDate: string;
  currentSymbol: string;
  currentName: string | null;
  factor: number | null;
  affectedRows: number;
  message: string;
}

export type CorporateActionImportActionType = 'SPLIT' | 'BONUS' | 'DIVIDEND' | 'RIGHTS' | 'DEMERGER' | 'OTHER';

export interface CorporateActionCsvImportInput {
  filePath: string;
  exchange: string;
}

export interface CorporateActionOfficialFetchInput {
  exchange: string;
  fromDate: string;
  toDate: string;
  forceRefresh?: boolean | null;
}

export interface CorporateActionFetchCoverage {
  exchange: 'NSE' | 'BSE';
  missingRanges: { fromDate: string; toDate: string }[];
}

export interface CorporateActionFetchCoverageInput {
  expectedDatabasePath: string;
  exchange: 'NSE' | 'BSE' | 'BOTH';
  fromDate: string;
  toDate: string;
}

export interface HistoricalCapitalActionBackfillInput {
  exchange: string;
  symbol: string;
  fromDate: string;
  toDate: string;
  bseScripCode?: string | null;
}

export interface HistoricalCapitalActionBackfillBatchSymbolInput {
  symbol: string;
  bseScripCode?: string | null;
}

export interface HistoricalCapitalActionBackfillBatchInput {
  exchange: string;
  fromDate: string;
  toDate: string;
  symbols: HistoricalCapitalActionBackfillBatchSymbolInput[];
  stopOnError?: boolean | null;
}

export interface CorporateActionImportListInput {
  reviewStatus?: string | null;
  actionTypes?: CorporateActionImportActionType[] | null;
  searchQuery?: string | null;
  excludeApproved?: boolean | null;
  limit?: number;
  offset?: number | null;
}

/** Read-only, bounded lookup in the database that the operator reviewed. */
export interface CorporateActionImportLookupInput {
  importIds: number[];
  expectedDatabasePath: string;
}

/** Phase 3: informational notices are closed once and logged; never a price change. */
export interface CorporateActionInformationalClosureInput {
  expectedDatabasePath: string;
}

export interface CorporateActionInformationalReopenInput {
  importId: number;
  expectedDatabasePath: string;
}

export interface CorporateActionInformationalClosureResult {
  closed: number;
  reopened: number;
  totalClosed: number;
}

/** AUD-B-07: read-only preview of revoking one approved corporate action. */
export interface CorporateActionRevocationPreviewInput {
  corporateActionId: number;
  expectedDatabasePath: string;
}

export interface CorporateActionRevocationPreview {
  corporateActionId: number;
  symbol: string;
  exchange: string;
  actionType: string;
  effectiveDate: string;
  factor: number;
  source: string | null;
  linkedImportIds: number[];
  scanResultLinks: number;
  /** Every stored column; the revoke refuses if the row changed after this preview. */
  rowJson: string;
}

export interface CorporateActionRevocationInput {
  corporateActionId: number;
  expectedDatabasePath: string;
  expectedRowJson: string;
  expectedLinkedImportIds: number[];
  reason: string;
  /** Must be the typed word REVOKE. */
  confirmation: string;
}

export interface CorporateActionRevocationResult {
  revocationId: number;
  corporateActionId: number;
  revokedImportIds: number[];
  scanResultsUnlinked: number;
  message: string;
}

export interface CorporateActionConfirmation {
  confirmedAt: string;
  mode: 'selected' | 'all-ready' | 'direct';
  items: { importId: number; fingerprint: string }[];
}

export interface CorporateActionImportApprovalInput {
  confirmation?: CorporateActionConfirmation;
  importId: number;
  expectedDatabasePath: string;
}

export interface CorporateActionImportBulkApprovalInput {
  confirmation?: CorporateActionConfirmation;
  importIds: number[];
  expectedDatabasePath: string;
}

export interface CorporateActionAutoApprovalInput {
  importIds: number[];
  expectedDatabasePath: string;
}

export interface CorporateActionDividendPreparedScopeEvaluationInput {
  importIds: number[];
  expectedDatabasePath: string;
}

export interface CorporateActionDividendWriteStageInput {
  importIds: number[];
  expectedDatabasePath: string;
  expectedPolicyVersion: string;
  expectedScopeVersion: string;
  expectedWriteStageVersion: string;
  expectedScopeFingerprint: string;
}

export interface CorporateActionImportBulkRecheckInput {
  importIds: number[];
}

export interface CorporateActionImportResolutionHintsInput {
  importIds: number[];
}

export interface CorporateActionImportResolutionSuggestionsInput {
  importId: number;
}

export interface CorporateActionImportResolveInput {
  importId: number;
  symbol?: string | null;
  exchange?: string | null;
  reason?: string | null;
}

export interface CorporateActionImportExceptionalApprovalInput {
  confirmation?: CorporateActionConfirmation;
  importId: number;
  reason: string;
  expectedDatabasePath: string;
}

export interface CorporateActionImportQuickResolveInput {
  importId: number;
}

export interface CorporateActionRepairPreviewInput {
  importIds: number[];
}

export interface NseHistoricalIdentityPreviewInput {
  archiveRootPath?: string | null;
}

export interface NseHistoricalIdentityApplyInput extends NseHistoricalIdentityPreviewInput {
  expectedPlanSha256: string;
  expectedDatabasePath: string;
}

export type NseHistoricalIdentityPreviewDisposition =
  | 'NEW'
  | 'DUPLICATE'
  | 'SKIPPED'
  | 'ERROR';

export type NseHistoricalIdentityChangeType =
  | 'SYMBOL_CHANGE'
  | 'NAME_CHANGE'
  | 'BOTH';

export interface NseHistoricalIdentityPreviewRow {
  disposition: NseHistoricalIdentityPreviewDisposition;
  changeType: NseHistoricalIdentityChangeType;
  effectiveDate: string | null;
  oldSymbol: string | null;
  newSymbol: string | null;
  currentSymbol: string | null;
  oldName: string | null;
  newName: string | null;
  sourceFile: string;
  detail: string;
}

export interface NseCurrentUniverseSyncInput {
  archiveRootPath?: string | null;
}

export interface NseCurrentUniverseApplyInput extends NseCurrentUniverseSyncInput {
  expectedPlanSha256: string;
  expectedDatabasePath: string;
}

export interface NseDelistedWorkbookDownloadResult {
  filePath: string;
  sourceUrl: string;
  symbolsRead: number;
  bytesWritten: number;
  message: string;
}

export interface NseCurrentUniverseMasterDownloadResult {
  equityFilePath: string;
  smeFilePath: string;
  symbolChangeFilePath: string;
  companyNameChangeFilePath: string;
  equityRowsRead: number;
  smeRowsRead: number;
  symbolChangeRowsRead: number;
  companyNameChangeRowsRead: number;
  bytesWritten: number;
  message: string;
}

export interface BseNameHistoryInput {
  sourceMode: 'official' | 'manual';
  filePath?: string;
}
export interface BseNameHistoryApplyInput extends BseNameHistoryInput {
  expectedPlanSha256: string;
  expectedDatabasePath: string;
}
export interface BseNameHistoryRow {
  securityCode: string; currentId: string | null; oldName: string; newName: string;
  sourceDate: string; outcome: 'NEW' | 'DUPLICATE' | 'SKIPPED' | 'HELD'; reason: string;
}
export interface BseNameHistoryResult {
  filePath: string; sourceMode: 'official' | 'manual'; sourceSha256: string; planSha256: string;
  rows: BseNameHistoryRow[]; newNameChanges: number; duplicateRows: number;
  skippedRows: number; heldRows: number; canApply: boolean; applied: boolean;
  runId: string | null; completedAt: string | null; warning: string | null;
}
export interface BseNameHistorySource { filePath: string; sourceSha256: string; rows: number; }
export interface BseNameHistoryRun { runId: string; completedAt: string; newNameChanges: number; }

export interface BseCurrentUniverseSyncInput {
  masterFilePath: string;
}

export interface BseCurrentUniverseApplyInput extends BseCurrentUniverseSyncInput {
  expectedPlanSha256: string;
  expectedDatabasePath: string;
}

export type IdentityInstrumentCategory = 'equity' | 'etf' | 'mutualFund' | 'debt' | 'reitInvit' | 'unknown';
export interface HistoricalIdentityLegacyRow {
  id: number; createdAt: string | null; changeType: string | null; effectiveDate: string | null;
  oldSymbol: string | null; newSymbol: string | null; oldName: string | null; newName: string | null; sourceFile: string | null;
}
export interface HistoricalIdentityApplyHistory {
  runs: Array<Pick<NseHistoricalIdentityResult, 'runId' | 'completedAt' | 'newSymbolChanges' | 'newNameChanges' | 'newCombinedChanges'>>; legacyRows: HistoricalIdentityLegacyRow[];
}

export interface NseHistoricalIdentityResult {
  runId?: string | null;
  completedAt?: string | null;
  refreshWarning?: string | null;
  categoryEvidence?: Record<string, { category: IdentityInstrumentCategory; evidence: string }> | null;
  archiveRootPath: string;
  applied: boolean;
  canApply: boolean;
  planSha256: string;
  securitiesAvailableSha256: string;
  symbolChangesSha256: string;
  companyNameChangesSha256: string;
  masterRowsRead: number;
  masterRowsPlanned: number;
  currentEquitySymbols: number;
  symbolChangeRowsRead: number;
  nameChangeRowsRead: number;
  newSymbolChanges: number;
  newNameChanges: number;
  newCombinedChanges: number;
  duplicateRows: number;
  skippedRows: number;
  errorRows: number;
  currentUniversePlanSha256: string | null;
  activeSyncActivateCount: number;
  activeSyncUpdateCount: number;
  activeSyncDeactivateCount: number;
  activeSyncUnchangedCount: number;
  historyRows: NseHistoricalIdentityPreviewRow[];
  currentUniversePreviewRows: NseCurrentUniverseSyncPreviewRow[];
  errors: string[];
}

export interface NseCurrentUniverseSyncPreviewRow {
  action: string;
  symbol: string;
  companyName: string | null;
  series: string | null;
  isin: string | null;
  currentStatus: string;
  proposedStatus: string;
  matchedSymbol: string | null;
  reason: string;
}

export interface IdentityApplyProgress {
  stage: 'checking' | 'applying' | 'committing' | 'committed' | 'refreshing';
  processed: number; total: number; percent: number | null;
}

export interface NseCurrentUniverseSyncResult {
  runId?: string | null;
  completedAt?: string | null;
  refreshWarning?: string | null;
  archiveRootPath: string;
  applied: boolean;
  masterRowsRead: number;
  currentUniverseSymbols: number;
  matchedBySymbol: number;
  matchedByIsin: number;
  matchedByIdentity: number;
  newSymbols: number;
  activateCount: number;
  updateCount: number;
  deactivateCount: number;
  unchangedActive: number;
  identityHistoryRows: number;
  officialDelistedSymbols: number;
  previewRows: NseCurrentUniverseSyncPreviewRow[];
  planSha256: string;
  message: string;
}

/** Read-only source assessment. Never an approval grant or a financial eligibility result. */
export interface CorporateActionImportDecision {
  policyVersion: 'CA_IMPORT_V1';
  reviewFingerprint: string;
  databaseId: string;
  eventKey: string;
  sourceImportId: number;
  componentId: string;
  ledgerActionId: number | null;
  evidenceId: number | null;
  scanId: number | null;
  scanStatus: string | null;
  closesObserved: boolean;
  financialEligibility: 'NOT_ASSESSED';
  outcome: 'DEFERRED' | 'INFORMATIONAL' | 'LINKED' | 'RECHECK' | 'REVIEW';
  primaryReason: string;
  secondaryBlockers: string[];
  owner: string;
  nextAction: string;
  retryTrigger: string;
  indicativeShareFactor: number | null;
  indicativePriceFactor: number | null;
  actor: string | null;
  approvalRoute: string | null;
  confirmationReceiptId: string | null;
  confirmedAt: string | null;
  approvalEffect: 'CREATED' | 'LINKED_EXISTING' | null;
}

/** CA-02A evidence reference. `PROOF` and `TRANSITION` rows carry a digest and row locator. */
export interface CorporateActionIdentityEvidenceReference {
  evidenceId: string;
  role: 'PROOF' | 'TRANSITION' | 'CONTRADICTION' | 'CLASS_VARIANT' | 'SIBLING_SERIES' | 'OUTSIDE_INTERVAL' | 'CANDIDATE';
  authority: 'OFFICIAL_EXCHANGE' | 'LOCAL_RECORD';
  source: string | null;
  sourceId: string | null;
  reference: string | null;
  sha256: string | null;
  evidenceDate: string | null;
  rowLocator: string | null;
  validFrom: string | null;
  validTo: string | null;
}

export interface CorporateActionDatedIdentity {
  exchange: string;
  officialCode: string | null;
  symbol: string | null;
  isin: string | null;
  securityClass: 'ORDINARY_EQUITY' | 'PARTLY_PAID' | 'OTHER' | null;
  settlementSeries: string | null;
  validFrom: string | null;
  validTo: string | null;
}

/**
 * Read-only event-date identity verification. Never an approval grant, a price
 * availability result or a financial eligibility result. Present on exact-ID reads only.
 */
export interface CorporateActionEventDateIdentity {
  ruleVersion: 'CA_EVENT_DATE_IDENTITY_V2';
  status: 'VERIFIED' | 'MISSING_EVIDENCE' | 'AMBIGUOUS' | 'CONFLICTING' | 'UNVERIFIED_TRANSITION'
    | 'SECURITY_CLASS_MISMATCH' | 'SETTLEMENT_SERIES_MISMATCH';
  primaryReason: string;
  secondaryBlockers: string[];
  determinationReason: string;
  responsibleParty: string;
  nextAction: string;
  retryTrigger: string;
  missingEvidence: string[];
  evidenceExamined: CorporateActionIdentityEvidenceReference[];
  effectiveDate: string | null;
  claimed: CorporateActionDatedIdentity;
  resolved: CorporateActionDatedIdentity | null;
  candidates: CorporateActionDatedIdentity[];
  inputFingerprint: string;
  priceAvailability: 'NOT_ASSESSED';
  financialEligibility: 'NOT_ASSESSED';
}

/** A face value found in an official source, for a rights notice that states none. */
export interface CorporateActionFaceValueFact {
  value: number;
  source: 'NSE_NOTICE' | 'LATER_SPLIT' | 'EARLIER_SPLIT' | 'SECURITIES_LIST';
  reference: string;
  evidenceDate: string | null;
}

/** Terms the application could complete by itself. Shown for review; never saved or used. */
export interface CorporateActionRightsProposal {
  /** More than one value means the sources disagree. */
  faceValues: CorporateActionFaceValueFact[];
  issuePrice: number | null;
  calculation: CorporateActionRightsVerification['terp'];
  priorCloseVerified: boolean;
  exDateOpen: number | null;
  priceDifferencePercent: number | null;
  agreesWithExDatePrice: boolean | null;
}

/** Rights terms verification (`CA_RIGHTS_TERMS_V2`). Present on exact-ID reads of rights notices. */
export interface CorporateActionRightsVerification {
  rulesVersion: 'CA_RIGHTS_TERMS_V2';
  status: 'TERMS_VERIFIED' | 'PREMIUM_ONLY' | 'MISSING_ISSUE_PRICE' | 'FACE_VALUE_CONFLICT' | 'MISSING_RATIO' | 'RATIO_DIRECTION_UNCONFIRMED'
    | 'MIXED_TERMS' | 'PAYMENT_SCHEDULE_INCOMPLETE' | 'UNSUPPORTED_INSTRUMENT' | 'STORED_PRICE_MISMATCH'
    | 'IDENTITY_UNVERIFIED' | 'MISSING_CUM_PRICE' | 'NO_DILUTION';
  primaryReason: string;
  explanation: string;
  nextAction: string;
  blockers: string[];
  sourceTerms: {
    newShares: number | null;
    heldShares: number | null;
    ratioDirectionExplicit: boolean;
    statedPremium: number | null;
    statedFaceValue: number | null;
    statedIssuePrice: number | null;
    establishedIssuePrice: number | null;
    issuePriceBasis: 'NOTICE_ISSUE_PRICE' | 'NOTICE_FACE_VALUE_PLUS_PREMIUM' | 'NSE_FACE_VALUE_PLUS_PREMIUM'
      | 'OFFICIAL_OFFER_TERMS' | 'OWNER_CONFIRMED_TERMS' | 'NOT_ESTABLISHED';
    partlyPaidWording: boolean;
    otherComponents: string[];
  };
  terp: {
    cumPrice: number;
    cumPriceDate: string | null;
    issuePrice: number;
    newShares: number;
    heldShares: number;
    terp: number;
    priceFactor: number;
    formula: string;
  } | null;
  proposal?: CorporateActionRightsProposal | null;
  termsSupportApproval: boolean;
  financialEligibility: 'NOT_ASSESSED';
  fingerprint: string;
}

/** CA-05 demerger evidence verification (`CA_DEMERGER_EVIDENCE_V1`). Present on exact-ID reads of demerger notices. */
export interface CorporateActionDemergerVerification {
  rulesVersion: 'CA_DEMERGER_EVIDENCE_V1';
  status: 'EVIDENCE_COMPLETE' | 'NO_EVIDENCE' | 'PRICE_GAP_ONLY' | 'ENTITLEMENT_RATIO_ONLY' | 'ALLOCATION_INCOMPLETE'
    | 'ALLOCATION_CONFLICT' | 'EFFECTIVE_DATE_MISMATCH' | 'UNSUPPORTED_SECURITY' | 'IDENTITY_UNVERIFIED' | 'SEPARATE_POLICY';
  primaryReason: string;
  explanation: string;
  nextAction: string;
  blockers: string[];
  savedPriceFactor: number | null;
  proposedPriceFactor: number | null;
  calculation: string | null;
  expectedImpactPercent: number | null;
  differsFromSaved: boolean;
  historicalFactorPreserved: boolean;
  evidenceSource: string | null;
  resultingEntities: Array<{ name: string; allocationPercent: number | null }>;
  separatePolicy: string | null;
  evidenceSupportsApproval: boolean;
  financialEligibility: 'NOT_ASSESSED';
  fingerprint: string;
}

/** CA-06 incremental validation (`CA_VALIDATION_DEPENDENCY_V1`). */
export interface CorporateActionValidationPlanInput {
  expectedDatabasePath: string;
  /** Between 1 and 1000 unique import IDs. */
  importIds: number[];
  /** Manual full recheck: reuse nothing. */
  fullRecheck?: boolean;
}

export type CorporateActionValidationRecheckReason =
  | 'FULL_RECHECK_REQUESTED' | 'NO_CHECKPOINT' | 'DEPENDENCY_UNAVAILABLE' | 'CHECKPOINT_UNREADABLE' | 'CHECKPOINT_TOO_OLD'
  | 'STORED_RESULT_MISSING' | 'DATABASE_CHANGED' | 'EXCHANGE_CHANGED' | 'COMPONENT_SET_CHANGED' | 'SOURCE_REVISED'
  | 'TERMS_CHANGED' | 'IDENTITY_CHANGED' | 'POLICY_CHANGED' | 'PRICE_WINDOW_CHANGED' | 'LEDGER_CHANGED';

export interface CorporateActionValidationPlan {
  rulesVersion: 'CA_VALIDATION_DEPENDENCY_V1';
  requested: number;
  /** Imports whose stored check is still current. */
  reuse: number[];
  /** Imports that must be checked again, each with every reason. */
  recompute: Array<{ importId: number; reasons: CorporateActionValidationRecheckReason[] }>;
  reused: number;
  recomputed: number;
  blocked: number;
  failed: number;
  fullRecheck: boolean;
}

export interface CorporateActionValidationCheckpointResult {
  recorded: number;
  withoutResult: number;
  totalCheckpoints: number;
}

/** Terms the owner saved on a rights notice, with where they were found. */
export interface CorporateActionRightsOwnerTerms {
  newShares: number;
  heldShares: number;
  premium: number | null;
  faceValue: number | null;
  /** Where the application found the face value; null when the owner typed it. */
  faceValueSource: string | null;
  issuePrice: number;
  /** Values the application did not know by itself. */
  typed: string[];
  document: { name: string; date: string } | null;
  ratioReason: string | null;
  company: { reason: string; exchange: string; symbol: string | null; isin: string | null; openChecks: string[] } | null;
}

export interface CorporateActionRightsSavedTerms {
  evidenceId: number;
  savedAt: string;
  terms: CorporateActionRightsOwnerTerms;
}

/** The owner's "No official proof available". */
export interface CorporateActionRightsSetAside {
  reason: string;
  at: string;
}

/** May this open rights notice be approved (`CA_RIGHTS_APPROVAL_V1`)? The backend asks again at approval. */
export interface CorporateActionRightsApproval {
  rulesVersion: string;
  ready: boolean;
  status: 'READY' | 'SET_ASIDE' | 'UNMATCHED' | 'TERMS_NEEDED' | 'NOT_SUPPORTED' | 'INACTIVE_SECURITY' | 'PRICES_MISSING'
    | 'NO_ADJUSTMENT' | 'COMPANY_UNCONFIRMED';
  explanation: string;
  nextAction: string;
  identityBasis: 'VERIFIED' | 'CONSISTENT' | 'OWNER_CONFIRMED' | 'UNCONFIRMED';
  companyChecks: { code: string; passed: boolean; detail: string }[];
  calculation: CorporateActionRightsVerification['terp'];
  exDateOpen: number | null;
  /** Date of the first bar on or after the ex-date. */
  exBarDate: string | null;
  priceDifferencePercent: number | null;
  agreesWithExDatePrice: boolean | null;
}

export interface CorporateActionRightsTermsInput {
  expectedDatabasePath: string;
  importId: number;
  newShares: number | null;
  heldShares: number | null;
  premium: number | null;
  faceValue: number | null;
  issuePrice: number | null;
  documentName: string | null;
  documentDate: string | null;
  ratioReason: string | null;
  companyReason: string | null;
  /** `decision.reviewFingerprint` of the row on screen. Required to save. */
  reviewFingerprint: string | null;
}

/** What the entries of the form give. Nothing is saved by a preview. */
export interface CorporateActionRightsTermsPreview {
  importId: number;
  /** Terms the application knows without the owner. */
  known: {
    newShares: number | null;
    heldShares: number | null;
    premium: number | null;
    faceValue: number | null;
    faceValueSource: string | null;
    issuePrice: number | null;
    priceSupported: boolean;
  };
  issuePrice: number | null;
  typed: string[];
  needsDocument: boolean;
  needsRatioConfirmation: boolean;
  needsCompanyConfirmation: boolean;
  /** Everything that stops saving. Empty: Save is allowed. */
  problems: string[];
  /** How the notice would stand after saving. */
  approval: CorporateActionRightsApproval | null;
}

export interface CorporateActionOfficialTermsPreviewInput {
  expectedDatabasePath: string;
  importId: number;
  /** An official terms file chosen by the user. It is only read. */
  termsFile: string;
}

/** CA-05C preview against supplied official terms. Nothing is stored. */
export interface CorporateActionOfficialTermsPreview {
  importId: number;
  source: 'USER_SUPPLIED_OFFICIAL_TERMS_FILE';
  fileSha256: string;
  terms: {
    kind: 'RIGHTS' | 'DEMERGER';
    exchange: string;
    symbol: string;
    exDate: string;
    sourceReference: string;
  };
  rightsVerification?: CorporateActionRightsVerification;
  demergerVerification?: CorporateActionDemergerVerification;
  stored: false;
  note: string;
}

export interface CorporateActionMixedHistoryInput {
  expectedDatabasePath: string;
  exchange: string;
  symbol: string;
  /** Official daily quotation files chosen by the user. They are only read. */
  officialQuotationFiles?: string[];
}

export interface CorporateActionMixedHistoryApplyInput extends CorporateActionMixedHistoryInput {
  reviewFingerprint: string;
  useProvenDates?: string[];
  quarantineDates?: string[];
  confirmedAt: string;
}

export interface CorporateActionMixedHistoryDate {
  date: string;
  status: 'PROVEN' | 'DISPUTED';
  reason: string;
  useRoute: string | null;
  bars: {
    route: string; open: number; high: number; low: number; close: number; volume: number;
    verdict: 'THIS_INSTRUMENT' | 'OTHER_INSTRUMENT' | 'UNPROVEN';
    matchedEvidenceId: string | null; matchedOfficialCode: string | null; matchedIsin: string | null;
    evidenceSha256: string | null; evidenceRow: string | null;
  }[];
  missingEvidence: string[];
  nextAction: string;
}

export interface CorporateActionReadTimeMap {
  version: 'READ_TIME_DATE_MAP_V1';
  exchange: string;
  symbol: string;
  ruleVersion: string;
  reviewFingerprint: string;
  reviewedAt: string;
  entries: { date: string; decision: 'USE_ROUTE' | 'QUARANTINE'; route: string | null; evidenceSha256: string | null; evidenceRow: string | null }[];
}

/** CA-02C result. A mapping changes which stored bar is read; it never changes a stored bar. */
export interface CorporateActionMixedHistoryResult {
  review: {
    ruleVersion: 'CA_MIXED_HISTORY_V1';
    instrument: { exchange: string; officialCode: string | null; symbol: string; isin: string | null; securityClass: string | null; settlementSeries: string };
    routes: string[];
    datesCompared: number;
    disputedDates: CorporateActionMixedHistoryDate[];
    provenCount: number;
    unresolvedCount: number;
    historyComplete: boolean;
    reviewFingerprint: string;
  };
  currentMap: CorporateActionReadTimeMap | null;
  quarantinedDates: string[];
  officialFilesRead: number;
  message: string;
}

export interface CorporateActionPriceWindowBar {
  route: string;
  date: string;
  open: number;
  close: number;
  volume: number;
  source: string;
  reference: string;
}

/**
 * CA-04 read-only dividend evaluation (`CA_DIVIDEND_ELIGIBILITY_V1`).
 * Review only. Both exchange routes are disabled: the dividend approval rules
 * decide NSE dividends, and BSE dividends stay on hold (B1), so
 * `eligibleNow` is always false. Present on exact-ID reads of dividend notices only.
 */
export interface CorporateActionDividendEvaluation {
  rulesVersion: 'CA_DIVIDEND_ELIGIBILITY_V1';
  exchange: 'NSE' | 'BSE';
  route: 'NSE_SIMPLE_CASH_V1' | 'BSE_SIMPLE_CASH_V1';
  routeEnabled: boolean;
  policyKey: string;
  policyReason: string;
  class: 'ORDINARY' | 'INTERIM' | 'FINAL' | 'SPECIAL' | 'COMBINED' | 'INCLUSIVE_TOTAL' | 'PERCENTAGE' | 'PER_UNIT'
    | 'NON_EQUITY' | 'UNPARSED';
  label: 'ORDINARY_CANDIDATE' | 'PREVIOUSLY_REPRESENTED' | 'REPEATED_NOTICE' | 'CONFLICTING_AMOUNTS' | 'UNSUPPORTED'
    | 'NEEDS_EVIDENCE';
  primaryReason: string;
  explanation: string;
  nextAction: string;
  components: Array<{ kind: string; amount: number | null; percentage: number | null }>;
  perShareCash: number | null;
  checks: Array<{ code: string; passed: boolean; detail: string }>;
  sameDayPaymentIds: number[];
  repeatedNoticeOf: number | null;
  conflictingWith: number[];
  wouldMeetRouteConditions: boolean;
  eligibleNow: boolean;
  basisFingerprint: string;
  basis: {
    rulesVersion: string;
    policyKey: string;
    route: string;
    databaseId: string;
    importId: number;
    componentIds: number[];
    perShareCash: string | null;
    exDate: string | null;
    identityFingerprint: string;
    priceRouteFingerprint: string;
    previousClose: string | null;
    sourceRevision: string;
  };
}

/**
 * CA-02B read-only price-window resolution for the verified event-date identity.
 * Never an approval grant or a financial eligibility result. Present on exact-ID reads only.
 */
export interface CorporateActionEventPriceWindow {
  ruleVersion: 'CA_EVENT_PRICE_WINDOW_V1';
  identityRuleVersion: string;
  status: 'VERIFIED_PRICE_ROUTE' | 'INCORRECT_PRICE_ROUTE' | 'MISSING_EARLIER_QUOTATION' | 'MISSING_LATER_QUOTATION'
    | 'SUSPENSION' | 'MISSING_IDENTIFICATION_EVIDENCE' | 'CONFLICTING_QUOTATION_EVIDENCE' | 'MULTIPLE_POSSIBLE_OWNERS'
    | 'UNSUPPORTED_ACTION_TERMS' | 'PRICE_DISCREPANCY';
  primaryReason: string;
  secondaryBlockers: string[];
  determinationReason: string;
  responsibleParty: string;
  nextAction: string;
  retryTrigger: string;
  missingEvidence: string[];
  effectiveDate: string | null;
  verifiedRoutes: string[];
  routesExamined: { route: string; ownership: 'OWNED' | 'NOT_OWNED' | 'MIXED'; bars: number; firstDate: string | null; lastDate: string | null }[];
  /** Nearest local bars in every history examined, whoever owns them. Never proof or a verified price. */
  observedCoverage?: { latestBefore: string | null; earliestAfter: string | null; needsEarlier: boolean; needsLater: boolean };
  previous: CorporateActionPriceWindowBar | null;
  ex: CorporateActionPriceWindowBar | null;
  observedPriceDivisor: number | null;
  expectedPriceDivisor: number | null;
  routeFingerprint: string;
  financialEligibility: 'NOT_ASSESSED';
}

export interface CorporateActionImportRow {
  decision?: CorporateActionImportDecision | null;
  /** CA-02B price-window resolution; absent on list reads and older backends. */
  eventPriceWindow?: CorporateActionEventPriceWindow | null;
  /** CA-04 read-only dividend evaluation. Review only; never an eligibility grant. */
  dividendEvaluation?: CorporateActionDividendEvaluation | null;
  /** CA-05 rights terms verification. Explanation only. */
  rightsVerification?: CorporateActionRightsVerification | null;
  /** Rights self-service: may this notice be approved. Exact-ID reads only; absent means not Ready. */
  rightsApproval?: CorporateActionRightsApproval | null;
  /** Terms the owner saved on this rights notice. Exact-ID reads only. */
  rightsSavedTerms?: CorporateActionRightsSavedTerms | null;
  /** The owner set this rights notice aside. List and exact-ID reads. */
  rightsSetAside?: CorporateActionRightsSetAside | null;
  /** CA-05 demerger evidence verification. A saved factor is shown, never changed. */
  demergerVerification?: CorporateActionDemergerVerification | null;
  /** CA-02A identity verification; absent on list reads and older backends. */
  eventDateIdentity?: CorporateActionEventDateIdentity | null;
  /** Fresh backend proof; never substitutes for the official source symbol. */
  verifiedAdjustmentTarget?: string | null;
  /** Exact symbol/exchange instrument metadata; absent means unknown. */
  instrumentIsActive?: boolean | null;
  id: number;
  exchange: string;
  source: string;
  sourceFile: string | null;
  symbol: string | null;
  isin: string | null;
  bseScripCode: string | null;
  companyName: string | null;
  purposeRaw: string;
  exDate: string | null;
  recordDate: string | null;
  actionType: CorporateActionImportActionType;
  ratioNum: number | null;
  ratioDen: number | null;
  oldFaceValue: number | null;
  newFaceValue: number | null;
  cashAmount: number | null;
  factor: number | null;
  priceFactor: number | null;
  parseStatus: string;
  reviewStatus: string;
  message: string | null;
  approvedCorporateActionId: number | null;
  importedAt: string;
  approvedAt: string | null;
  evidenceCount: number;
  evidenceSources: string[];
  latestEvidenceCapturedAt: string | null;
  latestEvidenceSourceLocator: string | null;
  latestEvidenceNote: string | null;
}


export interface CorporateActionEventIdentityListInput {
  importIds: number[];
}

export interface CorporateActionEventIdentity {
  importId: number;
  exchange: string;
  rawSymbol: string | null;
  rawIsin: string | null;
  eventSymbol: string | null;
  eventIsin: string | null;
  resolved: boolean;
  resolutionType: string | null;
  resolutionAuthority: string | null;
  chainId: string | null;
  transitionOldSymbol: string | null;
  transitionNewSymbol: string | null;
  transitionEffectiveDate: string | null;
  rawIdentitySourceRef: string | null;
  rawIdentitySourceSha256: string | null;
  rawIdentitySourceLineNumber: number | null;
  resolutionFingerprint: string | null;
}

export interface CorporateActionEventIdentityListResult {
  requested: number;
  identities: CorporateActionEventIdentity[];
  existingDividends?: { importId: number; corporateActionId: number }[];
  message: string;
}

export interface CorporateActionRepairSourceIdentity {
  exchange: string;
  source: string;
  sourceFile: string | null;
  symbol: string | null;
  isin: string | null;
  bseScripCode: string | null;
  companyName: string | null;
  exDate: string | null;
  recordDate: string | null;
}

export interface CorporateActionRepairImportValues {
  importId: number;
  dedupeKey: string;
  purposeRaw: string;
  actionType: CorporateActionImportActionType;
  ratioNum: number | null;
  ratioDen: number | null;
  oldFaceValue: number | null;
  newFaceValue: number | null;
  cashAmount: number | null;
  factor: number | null;
  priceFactor: number | null;
  parseStatus: string;
  reviewStatus: string;
  message: string | null;
  approvedCorporateActionId: number | null;
  importedAt: string;
  approvedAt: string | null;
}

export interface CorporateActionRepairCanonicalValues {
  id: number;
  symbol: string;
  exchange: string;
  isin: string | null;
  effectiveDate: string;
  recordDate: string | null;
  actionType: CorporateActionImportActionType;
  factor: number;
  ratioNum: number | null;
  ratioDen: number | null;
  oldFaceValue: number | null;
  newFaceValue: number | null;
  cashAmount: number | null;
  adjustVolume: boolean;
  note: string | null;
  source: string | null;
  sourceRef: string | null;
  appliedAt: string;
  createdAt: string | null;
  updatedAt: string | null;
}

export interface CorporateActionRepairEvidenceRecord {
  id: number;
  sourceCode: string;
  sourceLocator: string | null;
  capturedAt: string;
  symbolSeen: string | null;
  isinSeen: string | null;
  companyNameSeen: string | null;
  actionTypeSeen: string | null;
  eventDateSeen: string | null;
  factorSeen: number | null;
  rawReference: string | null;
  note: string | null;
}

export interface CorporateActionRepairProposalRow {
  actionType: CorporateActionImportActionType;
  disposition: string;
  currentCanonicalId: number | null;
  factor: number | null;
  factorDerivation: string | null;
  ratioNum: number | null;
  ratioDen: number | null;
  oldFaceValue: number | null;
  newFaceValue: number | null;
  cashAmount: number | null;
  confidence: string;
  manualReviewRequired: boolean;
  blockingReasons: string[];
  message: string | null;
}

export interface CorporateActionRepairPreviewRow {
  importId: number;
  rowFingerprint: string;
  evidenceGrade: string;
  sourceIdentity: CorporateActionRepairSourceIdentity;
  currentImport: CorporateActionRepairImportValues;
  currentCanonical: CorporateActionRepairCanonicalValues | null;
  currentSameDateCanonicalActions: CorporateActionRepairCanonicalValues[];
  evidence: CorporateActionRepairEvidenceRecord[];
  proposedOutcomes: CorporateActionRepairProposalRow[];
  confidence: string;
  manualReviewRequired: boolean;
  repairBlocked: boolean;
  blockingReasons: string[];
  previewable: boolean;
}

export interface CorporateActionRepairPreviewResult {
  requested: number;
  uniqueRequested: number;
  missingImportIds: number[];
  previewable: number;
  blocked: number;
  databaseQueryOnly: boolean;
  fingerprintVersion: string;
  fingerprintFields: string[];
  rows: CorporateActionRepairPreviewRow[];
  message: string;
}

export interface CorporateActionCsvImportResult {
  rowsRead: number;
  rowsInserted: number;
  rowsDuplicate: number;
  rowsError: number;
  rowsUnresolved: number;
  rowsParsed: number;
  rowsUnsupported: number;
  parseStatusCounts: Record<string, number>;
  reviewStatusCounts: Record<string, number>;
  imports: CorporateActionImportRow[];
  errors: string[];
}

export interface CorporateActionOfficialFetchResult {
  exchange: string;
  source: string;
  fromDate: string;
  toDate: string;
  requestedDays: number;
  cachedDays: number;
  fetchedDays: number;
  fetchedRanges: number;
  rowsRead: number;
  rowsInserted: number;
  rowsDuplicate: number;
  rowsError: number;
  rowsUnresolved: number;
  rowsParsed: number;
  rowsUnsupported: number;
  imports: CorporateActionImportRow[];
  errors: string[];
}

export interface HistoricalCapitalActionBackfillSourceAttempt {
  source: string;
  requestedSymbol: string | null;
  sourceLocator: string | null;
  rowsRead: number;
  rowsInserted: number;
  rowsDuplicate: number;
  rowsEvidenceAttached: number;
  rowsError: number;
  earliestExDate: string | null;
  latestExDate: string | null;
  message: string;
}

export interface HistoricalCapitalActionBackfillResult {
  exchange: string;
  requestedSymbol: string;
  canonicalSymbol: string | null;
  fromDate: string;
  toDate: string;
  searchedSymbols: string[];
  bseScripCode: string | null;
  rowsRead: number;
  rowsInserted: number;
  rowsDuplicate: number;
  rowsEvidenceAttached: number;
  rowsError: number;
  rowsUnresolved: number;
  rowsParsed: number;
  rowsUnsupported: number;
  imports: CorporateActionImportRow[];
  sourceAttempts: HistoricalCapitalActionBackfillSourceAttempt[];
  warnings: string[];
  errors: string[];
  message: string;
}

export interface BseCurrentUniverseSyncPreviewRow {
  action: string;
  symbol: string;
  securityCode: string | null;
  companyName: string | null;
  series: string | null;
  isin: string | null;
  currentStatus: string;
  proposedStatus: string;
  reason: string;
}

export interface BseCurrentUniverseSyncResult {
  runId?: string | null;
  completedAt?: string | null;
  refreshWarning?: string | null;
  planSha256: string;
  masterSha256: string;
  newSymbols: number;
  masterFilePath: string;
  applied: boolean;
  masterRowsRead: number;
  currentUniverseSymbols: number;
  activateCount: number;
  updateCount: number;
  deactivateCount: number;
  unchangedActive: number;
  previewRows: BseCurrentUniverseSyncPreviewRow[];
  message: string;
}

export interface BseCurrentUniverseMasterDownloadResult {
  filePath: string;
  sourceUrl: string;
  rowsRead: number;
  message: string;
}

export type OfficialSourceCheckStatus =
  | 'PASS'
  | 'FAIL'
  | 'NOT_APPLICABLE'
  | 'NOT_EVALUATED';

export type OfficialSourceDriftClass =
  | 'COMPATIBLE'
  | 'ADAPTER_REQUIRED'
  | 'SEMANTIC_CONTRACT_CHANGE';

export interface OfficialSourceHealthResult {
  sourceId: string;
  exchange: 'NSE' | 'BSE';
  role: string;
  requestUrl: string;
  finalUrl: string | null;
  provenanceStatus: OfficialSourceCheckStatus;
  transportStatus: OfficialSourceCheckStatus;
  httpStatus: number | null;
  contentBytes: number | null;
  contentSha256: string | null;
  formatStatus: OfficialSourceCheckStatus;
  populationStatus: OfficialSourceCheckStatus;
  populationCount: number | null;
  freshnessStatus: OfficialSourceCheckStatus;
  driftClass: OfficialSourceDriftClass | null;
  reason: string;
  diagnostic?: string | null;
}

export interface OfficialSourceHealthReport {
  assessedAtUtc: string;
  results: OfficialSourceHealthResult[];
}

export interface OfficialSourceUrls {
  nseSecuritiesAvailablePageUrl: string;
  nseEquityMasterUrl: string;
  nseSmeMasterUrl: string;
  nseSymbolChangeUrl: string;
  nseCompanyNameChangeUrl: string;
  nseDelistedPageUrl: string;
  nseDelistedWorkbookUrl: string;
  bseListScripsUrlPrefix: string;
  bseListScripsReferer: string;
}

export interface OfficialSourceAuthorityEntry {
  sourceKey: string;
  exchange: 'NSE' | 'BSE';
  sourceId: string | null;
  sourceRole: string | null;
  configField: keyof OfficialSourceUrls;
  candidatePromotionEligible: boolean;
  currentVersionId: number;
  revision: number;
  currentUrl: string;
}

export interface OfficialSourceConfigurationAuthority {
  schemaVersion: number;
  configurationFingerprint: string;
  urls: OfficialSourceUrls;
  sources: OfficialSourceAuthorityEntry[];
}

export interface ExpectedOfficialSourceRevision {
  sourceKey: string;
  revision: number;
}

export interface SaveOfficialSourceUrlsReviewedInput {
  expectedConfigurationFingerprint: string;
  expectedSourceRevisions: ExpectedOfficialSourceRevision[];
  urls: OfficialSourceUrls;
  operatorNote?: string | null;
}

export interface SaveOfficialSourceUrlsReviewedResult {
  success: boolean;
  changedSourceKeys: string[];
  authority: OfficialSourceConfigurationAuthority;
}

export type OfficialSourceCandidateClassification =
  | 'VALIDATED_CANDIDATE_NOT_PROMOTED'
  | 'INDETERMINATE_CANDIDATE'
  | 'REJECTED_CANDIDATE';

export interface OfficialSourceCandidateReviewPlan {
  schemaVersion: number;
  sourceKey: string;
  exchange: 'NSE';
  sourceId: string;
  sourceRole: string;
  baseVersionId: number;
  baseRevision: number;
  currentUrl: string;
  candidateUrl: string;
  candidateFinalUrl: string | null;
  candidateContentSha256: string | null;
  classification: OfficialSourceCandidateClassification;
  discoveryReason: string;
  httpStatus: number | null;
  contentType: string | null;
  responseBytes: number | null;
  parserStatus: string;
  schemaStatus: string;
  populationStatus: string;
  populationCount: number | null;
  freshnessStatus: string;
  validationReason: string;
  validationReportSha256: string;
  reviewFingerprint: string;
  promotable: boolean;
}

export interface FindOfficialSourceReplacementCandidatesInput {
  sourceKey: string;
  triggerCategory:
    | 'PROVENANCE_FAILURE'
    | 'TRANSPORT_FAILURE'
    | 'HTTP_FAILURE'
    | 'FORMAT_OR_SCHEMA_FAILURE'
    | 'POPULATION_FAILURE'
    | 'SEMANTIC_FAILURE';
}

export interface OfficialSourceReplacementCandidatesResult {
  authority: OfficialSourceConfigurationAuthority;
  sourceKey: string;
  candidates: OfficialSourceCandidateReviewPlan[];
  discoveryRejectionCount: number;
}

export type OfficialSourceCandidateDecision = 'KEEP_CURRENT' | 'REJECT_CANDIDATE';

export interface RecordOfficialSourceCandidateDecisionInput {
  review: OfficialSourceCandidateReviewPlan;
  decision: OfficialSourceCandidateDecision;
  operatorNote?: string | null;
}

export interface OfficialSourceCandidateDecisionResult {
  success: boolean;
}

export interface PromoteOfficialSourceCandidateReviewedInput {
  review: OfficialSourceCandidateReviewPlan;
  operatorNote?: string | null;
}

export interface OfficialSourcePromotionResult {
  resultStatus: string;
  resultVersionId: number;
  authority: OfficialSourceConfigurationAuthority;
  postHealthReport: OfficialSourceHealthReport | null;
}

export interface OfficialSourceRollbackReview {
  schemaVersion: number;
  sourceKey: string;
  currentVersionId: number;
  currentRevision: number;
  currentUrl: string;
  targetVersionId: number;
  targetUrl: string;
  targetValidationSha256: string;
  rollbackFingerprint: string;
}

export interface CreateOfficialSourceRollbackReviewInput {
  sourceKey: string;
  targetVersionId: number;
}

export interface ApplyOfficialSourceRollbackReviewedInput {
  review: OfficialSourceRollbackReview;
  operatorNote?: string | null;
}

export interface OfficialSourceRollbackResult {
  resultStatus: string;
  resultVersionId: number;
  authority: OfficialSourceConfigurationAuthority;
  postHealthReport: OfficialSourceHealthReport | null;
}

export interface RetryOfficialSourcePostHealthInput {
  sourceKey: string;
  resultVersionId: number;
}

export interface OfficialSourcePostHealthResult {
  resultStatus: string;
  resultVersionId: number;
  postHealthReport: OfficialSourceHealthReport | null;
}

export interface OfficialSourceHistoryEntry {
  entryKind: 'VERSION' | 'REVIEW';
  versionId: number;
  revision: number;
  active: boolean;
  url: string;
  changeKind: string;
  parentVersionId: number | null;
  createdAt: string;
  candidateContentSha256: string | null;
  reviewDecision: string | null;
  reviewResultStatus: string | null;
  resultVersionId: number | null;
  operatorNote: string | null;
  postHealthStatus: string | null;
}


export interface HistoricalCapitalActionBackfillBatchSymbolResult {
  runSymbolId: number | null;
  symbol: string;
  status: string;
  bseScripCode: string | null;
  result: HistoricalCapitalActionBackfillResult | null;
  error: string | null;
}

export interface HistoricalCapitalActionBackfillBatchResult {
  runId: number | null;
  exchange: string;
  fromDate: string;
  toDate: string;
  requestedSymbols: string[];
  totalSymbols: number;
  completedSymbols: number;
  failedSymbols: number;
  stoppedOnError: boolean;
  rowsRead: number;
  rowsInserted: number;
  rowsDuplicate: number;
  rowsEvidenceAttached: number;
  rowsError: number;
  rowsUnresolved: number;
  rowsParsed: number;
  rowsUnsupported: number;
  parseStatusCounts: Record<string, number>;
  reviewStatusCounts: Record<string, number>;
  symbolResults: HistoricalCapitalActionBackfillBatchSymbolResult[];
  errors: string[];
  message: string;
}

export interface HistoricalCapitalActionBackfillRunListInput {
  status?: string | null;
  searchQuery?: string | null;
  limit?: number | null;
  offset?: number | null;
}

export interface HistoricalCapitalActionBackfillRunSymbolRow {
  id: number;
  runId: number;
  symbol: string;
  canonicalSymbol: string | null;
  bseScripCode: string | null;
  status: string;
  rowsRead: number;
  rowsInserted: number;
  rowsDuplicate: number;
  rowsEvidenceAttached: number;
  rowsError: number;
  rowsUnresolved: number;
  rowsParsed: number;
  rowsUnsupported: number;
  parseStatusCounts: Record<string, number>;
  reviewStatusCounts: Record<string, number>;
  warningCount: number;
  errorMessage: string | null;
  startedAt: string;
  completedAt: string | null;
  message: string | null;
  outcomes: HistoricalCapitalActionBackfillRunOutcomeRow[];
}

export interface HistoricalCapitalActionBackfillRunOutcomeRow {
  id: number;
  runSymbolId: number;
  source: string;
  requestedSymbol: string | null;
  sourceLocator: string | null;
  outcome: string;
  importId: number | null;
  evidenceId: number | null;
  actionType: string | null;
  parseStatus: string | null;
  reviewStatus: string | null;
  message: string | null;
  evidenceSymbolSeen: string | null;
  evidenceIsinSeen: string | null;
  evidenceCompanyNameSeen: string | null;
  evidenceRawReference: string | null;
  evidenceNote: string | null;
  createdAt: string;
}

export interface HistoricalCapitalActionBackfillRunRow {
  id: number;
  exchange: string;
  fromDate: string;
  toDate: string;
  requestedSymbols: string[];
  stopOnError: boolean;
  status: string;
  totalSymbols: number;
  completedSymbols: number;
  failedSymbols: number;
  rowsRead: number;
  rowsInserted: number;
  rowsDuplicate: number;
  rowsEvidenceAttached: number;
  rowsError: number;
  rowsUnresolved: number;
  rowsParsed: number;
  rowsUnsupported: number;
  parseStatusCounts: Record<string, number>;
  reviewStatusCounts: Record<string, number>;
  startedAt: string;
  completedAt: string | null;
  message: string | null;
  symbols: HistoricalCapitalActionBackfillRunSymbolRow[];
}

export interface HistoricalCapitalActionBackfillRunListResult {
  runs: HistoricalCapitalActionBackfillRunRow[];
  total: number;
  offset: number;
  limit: number;
  hasMore: boolean;
  message: string;
}

export interface HistoricalCapitalActionSparseCandidateInput {
  exchange?: string | null;
  limit?: number | null;
}

export interface HistoricalCapitalActionSparseCandidate {
  symbol: string;
  exchange: string;
  name: string | null;
  series: string | null;
  isin: string | null;
  firstPriceDate: string | null;
  approvedCapitalActions: number;
  importedCapitalActions: number;
  unresolvedImportRows: number;
  firstKnownCapitalActionDate: string | null;
  lastKnownCapitalActionDate: string | null;
  reason: string;
}

export interface HistoricalCapitalActionSparseCandidateResult {
  candidates: HistoricalCapitalActionSparseCandidate[];
  message: string;
}

export interface HistoricalCapitalActionAliasCandidateInput {
  exchange?: string | null;
  limit?: number | null;
}

export interface HistoricalCapitalActionAliasCandidate {
  symbol: string;
  exchange: string;
  name: string | null;
  series: string | null;
  isin: string | null;
  oldSymbols: string[];
  aliasCount: number;
  earliestAliasDate: string | null;
  latestAliasDate: string | null;
  firstPriceDate: string | null;
  reason: string;
}

export interface HistoricalCapitalActionAliasCandidateResult {
  candidates: HistoricalCapitalActionAliasCandidate[];
  message: string;
}

export interface HistoricalCapitalActionMajorLiquidCandidateInput {
  exchange?: string | null;
  limit?: number | null;
}

export interface HistoricalCapitalActionMajorLiquidCandidate {
  symbol: string;
  exchange: string;
  name: string | null;
  series: string | null;
  isin: string | null;
  firstPriceDate: string | null;
  lastPriceDate: string | null;
  barCount: number;
  recentBarCount: number;
  averageRecentTurnover: number;
  reason: string;
}

export interface HistoricalCapitalActionMajorLiquidCandidateResult {
  candidates: HistoricalCapitalActionMajorLiquidCandidate[];
  message: string;
}

export interface CorporateActionImportApprovalResult {
  importRecord: CorporateActionImportRow;
  approvedRecord: CorporateActionResult | null;
  message: string;
}

export interface CorporateActionImportBulkApprovalError {
  importId: number;
  message: string;
}

export interface CorporateActionImportBulkApprovalResult {
  requested: number;
  approved: number;
  linkedExisting: number;
  alreadyApproved: number;
  failed: number;
  results: CorporateActionImportApprovalResult[];
  errors: CorporateActionImportBulkApprovalError[];
  message: string;
}

export interface CorporateActionAutoApprovalDisposition {
  importId: number;
  disposition: 'AUTO_APPROVED' | 'LINKED_EXISTING' | 'ALREADY_APPROVED' | 'SKIPPED' | 'FAILED';
  reason: string;
  importRecord: CorporateActionImportRow | null;
  approvedRecord: CorporateActionResult | null;
}

export interface CorporateActionAutoApprovalResult {
  requested: number;
  eligible: number;
  autoApproved: number;
  linkedExisting: number;
  alreadyApproved: number;
  skipped: number;
  failed: number;
  dispositions: CorporateActionAutoApprovalDisposition[];
  policyVersion: string;
  message: string;
}

export interface CorporateActionDividendPreparedScopeEvaluationEvidence {
  identityProof: string;
  officialEvidenceId: number;
  evidenceCapturedAt: string;
  sourceLocator: string | null;
  cashAmount: number;
  previousTradeDate: string;
  previousClose: number;
  computedFactor: number;
}

export type CorporateActionDividendPreparedScopeEvaluationDispositionCode =
  | 'ELIGIBLE'
  | 'INELIGIBLE'
  | 'ALREADY_APPROVED'
  | 'STALE_SCOPE'
  | 'MISSING'
  | 'FAILED';

export interface CorporateActionDividendPreparedScopeEvaluationDisposition {
  importId: number;
  disposition: CorporateActionDividendPreparedScopeEvaluationDispositionCode;
  reason: string;
  currentActionType: string | null;
  currentParseStatus: string | null;
  currentReviewStatus: string | null;
  evidence: CorporateActionDividendPreparedScopeEvaluationEvidence | null;
}

export interface CorporateActionDividendPreparedScopeEvaluationResult {
  requested: number;
  /** Backend compatibility checks; the remainder received full policy evaluation. */
  reusedCount?: number;
  eligible: number;
  ineligible: number;
  alreadyApproved: number;
  staleScope: number;
  missing: number;
  failed: number;
  dispositions: CorporateActionDividendPreparedScopeEvaluationDisposition[];
  policyVersion: string;
  scopeVersion: string;
  scopeFingerprint: string;
  complete: boolean;
  message: string;
}

export type CorporateActionDividendWriteStageDispositionCode =
  | 'AUTO_APPROVED'
  | 'INELIGIBLE'
  | 'ALREADY_APPROVED'
  | 'STALE_SCOPE'
  | 'MISSING'
  | 'FAILED';

export interface CorporateActionDividendWriteStageDisposition {
  importId: number;
  disposition: CorporateActionDividendWriteStageDispositionCode;
  reason: string;
  corporateActionId: number | null;
}

export interface CorporateActionDividendWriteStageResult {
  requested: number;
  revalidatedEligible: number;
  autoApproved: number;
  ineligible: number;
  alreadyApproved: number;
  staleScope: number;
  missing: number;
  failed: number;
  dispositions: CorporateActionDividendWriteStageDisposition[];
  policyVersion: string;
  scopeVersion: string;
  writeStageVersion: string;
  scopeFingerprint: string;
  complete: boolean;
  message: string;
}

export type CorporateActionActivityOutcome = 'COMPLETED' | 'INCOMPLETE' | 'FAILED' | 'CANCELLED';

export interface CorporateActionValidationReportItemInput {
  importId: number;
  resultCode: CorporateActionDividendPreparedScopeEvaluationDispositionCode;
  reasonSnapshot: string;
  currentActionType: string | null;
  currentParseStatus: string | null;
  currentReviewStatus: string | null;
  storedApprovalState: string | null;
  evidence: CorporateActionDividendPreparedScopeEvaluationEvidence | null;
}

export interface CorporateActionValidationReportSaveInput {
  expectedDatabasePath: string;
  operationKind: 'DIVIDEND_VALIDATION';
  requestedScope: Record<string, unknown>;
  startedAtUtc: string;
  completedAtUtc: string | null;
  outcome: CorporateActionActivityOutcome;
  requestedCount: number;
  checkedCount: number;
  eligibleCount: number;
  ineligibleCount: number;
  alreadyApprovedCount: number;
  staleCount: number;
  missingCount: number;
  failedCount: number;
  reusedCount: number;
  errorMessage: string | null;
  policyVersion: string;
  scopeVersion: string;
  scopeFingerprint: string;
  items: CorporateActionValidationReportItemInput[];
}

export interface CorporateActionActivityRun {
  id: number;
  databaseInstanceId: string;
  operationKind: string;
  requestedScope: Record<string, unknown>;
  startedAtUtc: string;
  completedAtUtc: string | null;
  outcome: CorporateActionActivityOutcome;
  requestedCount: number;
  checkedCount: number;
  eligibleCount: number;
  ineligibleCount: number;
  alreadyApprovedCount: number;
  staleCount: number;
  missingCount: number;
  failedCount: number;
  reusedCount: number;
  errorMessage: string | null;
  appVersion: string;
  policyVersion: string | null;
  scopeVersion: string | null;
  scopeFingerprint: string | null;
  createdAtUtc: string;
}

export interface CorporateActionActivityRunListInput {
  operationKind?: 'DIVIDEND_VALIDATION' | null;
  limit?: number | null;
  offset?: number | null;
}

export interface CorporateActionActivityRunListResult {
  runs: CorporateActionActivityRun[];
  total: number;
  offset: number;
  limit: number;
  hasMore: boolean;
}

export interface CorporateActionValidationReportItem extends CorporateActionValidationReportItemInput {
  id: number;
  runId: number;
  checkedAtUtc: string;
  policyVersion: string;
}

export interface CorporateActionValidationReportItemListInput {
  runId: number;
  limit?: number | null;
  offset?: number | null;
}

export interface CorporateActionValidationReportItemListResult {
  runId: number;
  items: CorporateActionValidationReportItem[];
  total: number;
  offset: number;
  limit: number;
  hasMore: boolean;
}

export interface CorporateActionValidationReportSaveResult {
  run: CorporateActionActivityRun;
  savedItemCount: number;
}

export interface CorporateActionImportResolveResult {
  importRecord: CorporateActionImportRow;
  message: string;
}

export interface CorporateActionImportBulkRecheckError {
  importId: number;
  message: string;
}

export interface CorporateActionImportBulkRecheckResult {
  requested: number;
  rechecked: number;
  reviewable: number;
  stillUnresolved: number;
  failed: number;
  results: CorporateActionImportResolveResult[];
  errors: CorporateActionImportBulkRecheckError[];
  message: string;
}

export interface CorporateActionImportResolutionHint {
  importId: number;
  status: string;
  quickResolvable: boolean;
  activeSuggestionCount: number;
  totalSuggestionCount: number;
  topSuggestionSymbol: string | null;
  topSuggestionExchange: string | null;
  recommendedIsinException: boolean;
  recommendationReason: string | null;
  message: string;
}

export interface CorporateActionImportResolutionHintsResult {
  requested: number;
  hints: CorporateActionImportResolutionHint[];
  message: string;
}

export interface CorporateActionImportResolutionSuggestion {
  symbol: string;
  exchange: string;
  name: string | null;
  series: string | null;
  isin: string | null;
  isActive: boolean;
  hasEventDateIsinEvidence: boolean;
  reason: string;
}

export interface CorporateActionImportResolutionSuggestionsResult {
  importRecord: CorporateActionImportRow;
  suggestions: CorporateActionImportResolutionSuggestion[];
  message: string;
}

export interface CorporateActionScanInput {
  scope?: string | null;
  importIds?: number[] | null;
}

export interface CorporateActionScanListInput {
  scanRunId?: number | null;
  importIds?: number[] | null;
  searchQuery?: string | null;
  limit?: number;
}

export interface CorporateActionScanRun {
  id: number;
  scope: string;
  actionTypes: string;
  startedAt: string;
  completedAt: string | null;
  status: string;
  message: string | null;
  totalResults: number;
}

export interface CorporateActionScanResultRow {
  id: number;
  scanRunId: number;
  corporateActionImportId: number | null;
  corporateActionId: number | null;
  symbol: string | null;
  exchange: string;
  scanStatus: string;
  prevTradeDate: string | null;
  exTradeDate: string | null;
  prevClose: number | null;
  exOpen: number | null;
  exClose: number | null;
  expectedFactor: number | null;
  actualOpenFactor: number | null;
  actualCloseFactor: number | null;
  confidence: number | null;
  message: string | null;
  scannedAt: string;
}

export interface CorporateActionScanResult {
  scanRun: CorporateActionScanRun | null;
  results: CorporateActionScanResultRow[];
}

export type ParityIssueType =
  | 'BINARY_MISSING'
  | 'COUNT_MISMATCH'
  | 'DATE_RANGE_MISMATCH'
  | 'FILE_CORRUPT';

export interface ParityIssue {
  symbol: string;
  exchange: string;
  issueType: ParityIssueType;
  sqliteCount: number;
  binaryCount: number;
  sqliteFirstDate: string | null;
  sqliteLastDate: string | null;
  binaryFirstDate: string | null;
  binaryLastDate: string | null;
  message: string;
}

export interface ValidationReport {
  success: boolean;
  symbolsProcessed: number;
  issuesFound: number;
  issues: ParityIssue[];
  durationMs: number;
}

export interface ValidateBinaryParityInput {
  scope: 'global' | 'exchange' | 'symbol';
  symbol?: string | null;
  exchange?: string | null;
  quickCheck: boolean;
}

/** Bound B: legacy `.eod` files that store a date more than once. */
export type DuplicateDateKeepReason = 'prevCloseChain' | 'nearestClose' | 'highestVolume';

export interface DuplicateDateRemovedRow {
  date: number;
  open: number;
  high: number;
  low: number;
  close: number;
  prevClose: number;
  volume: number;
  openInterest: number;
  keptClose: number;
  reason: DuplicateDateKeepReason;
}

export interface DuplicateDateFile {
  exchange: string;
  symbol: string;
  priceScale: number;
  recordsBefore: number;
  recordsAfter: number;
  duplicateDates: number;
  removedRows: number;
  reasons: { prevCloseChain: number; nearestClose: number; highestVolume: number };
  removed: DuplicateDateRemovedRow[];
}

export interface DuplicateDateRepairReport {
  applied: boolean;
  filesScanned: number;
  files: DuplicateDateFile[];
  skipped: Array<{ exchange: string; symbol: string; reason: string }>;
  totalDuplicateDates: number;
  totalRemovedRows: number;
  filesWritten: number;
  sidecarRowsPublished: number;
  warnings: string[];
}

export interface ApplyDuplicateDateRepairInput {
  expectedFiles: number;
  expectedRemovedRows: number;
}

export interface AdjustedEodStatus {
  basisKey: string;
  basisLabel: string;
  storeExists: boolean;
  outputFolder: string;
  totalInstruments: number;
  syncedCount: number;
  staleCount: number;
  missingCount: number;
  orphanCount: number;
  totalBytes: number;
  lastSyncedAtUtc: string | null;
  /** CA-03: instruments the last synchronization could not complete. */
  lastSyncIssues?: AdjustedEodLastSyncIssues | null;
  /** CA-03: targeted refreshes that failed and still wait for a retry. */
  pendingRefresh?: AdjustedEodPendingRefresh[];
}

/** Progress of the background refresh that follows a daily quotation update. */
export interface AdjustedEodRefreshEvent {
  state: 'running' | 'complete' | 'failed';
  processed: number;
  total: number;
  message: string;
}

export interface AdjustedEodInstrumentIssue {
  exchange: string;
  symbol: string;
  state: 'BLOCKED' | 'FAILED' | string;
  reason: string;
}

export interface AdjustedEodLastSyncIssues {
  recordedAtUtc: string;
  mode: string;
  stoppedEarly: boolean;
  stopReason: string | null;
  blockedCount: number;
  failedCount: number;
  notProcessedCount: number;
  issues: AdjustedEodInstrumentIssue[];
}

export interface AdjustedEodPendingRefresh {
  exchange: string;
  symbol: string;
  reason: string;
  recordedAtUtc: string;
}

export interface AdjustedEodTarget {
  exchange: string;
  symbol: string;
}

export interface AdjustedEodRefreshReport {
  requested: number;
  written: number;
  fresh: number;
  skippedEmpty: number;
  removed: number;
  blocked: number;
  failed: number;
  stoppedEarly: boolean;
  stopReason: string | null;
  issues: AdjustedEodInstrumentIssue[];
  pendingRefresh: AdjustedEodPendingRefresh[];
}

export type AdjustedEodCoverageState =
  | 'FRESH'
  | 'STALE'
  | 'MISSING'
  | 'BLOCKED'
  | 'FAILED'
  | 'PENDING_REFRESH'
  | 'NOT_INITIALIZED'
  | 'UNKNOWN_INSTRUMENT';

export interface AdjustedEodCoverage {
  exchange: string;
  symbol: string;
  basisKey: string;
  basisLabel: string;
  includesDividends: boolean;
  state: AdjustedEodCoverageState | string;
  reason: string | null;
}

export interface AdjustedEodSyncReport {
  basisKey: string;
  basisLabel: string;
  mode: string;
  outputFolder: string;
  symbolsInspected: number;
  symbolsWritten: number;
  symbolsUpToDate: number;
  symbolsSkippedEmpty: number;
  orphansRemoved: number;
  recordsWritten: number;
  totalBytes: number;
  durationMs: number;
  errors: string[];
  /** CA-03 per-instrument outcome counts. Absent on older backends. */
  symbolsBlocked?: number;
  symbolsFailed?: number;
  symbolsStale?: number;
  symbolsMissing?: number;
  symbolsNotProcessed?: number;
  stoppedEarly?: boolean;
  stopReason?: string | null;
  orphanRemovalSuppressed?: boolean;
  issues?: AdjustedEodInstrumentIssue[];
}

export interface CsvPreview {
  headers: string[];
  rows: string[][];
  detectedDelimiter: string;
  totalEstimatedRows: number;
}

export interface NiftyHistoryInput {
  filePath?: string;
  fromDate: string;
  toDate: string;
  verifyOfficial: boolean;
}

export interface NiftyHistoryPreview {
  token: string;
  databasePath: string;
  sourceSha256: string;
  officialSha256: string | null;
  sourceUrl: string | null;
  sourceRows: number;
  ready: number;
  existing: number;
  conflicts: number;
  held: number;
  rejected: number;
  closeOnly: number;
  status: string;
  certificationScope: string;
  evidencePath: string;
  rows: Array<{
    date: string; originalName: string;
    open: number | null; high: number | null; low: number | null; close: number | null;
    volume: number | null; status: string; reason: string;
  }>;
}

export interface ImportOptions {
  filePaths: string[];
  exchange?: string;
  hasHeader?: boolean;
  dateFormat?:
    | 'auto'
    | 'YYYYMMDD'
    | 'YYYY-MM-DD'
    | 'YYYY/MM/DD'
    | 'DD-MM-YYYY'
    | 'DD/MM/YYYY'
    | 'DD-MMM-YYYY';
  delimiter?: ',' | '\t' | ';';
  onDuplicate?: 'skip' | 'overwrite' | 'error';
  trimWhitespace?: boolean;
  allowExchangeMismatch?: boolean;
}

export interface ImportBinaryDiagnostics {
  workers: number;
  parsePrepareMs: number;
  binaryFilterMs: number;
  binaryWriteMs: number;
  insertedDates: number;
  changedDates: number;
  unchangedDates: number;
  binaryErrors: number;
  newFiles: number;
  appendNewest: number;
  rewriteTail: number;
  updateExisting: number;
  insertHistorical: number;
  noOp: number;
  existsUs: number;
  openUs: number;
  headerReadUs: number;
  lastDateReadUs: number;
  sortUs: number;
  lookupUs: number;
  tailReadUs: number;
  newFileWriteUs: number;
  seekUs: number;
  dataWriteUs: number;
  byteShiftUs: number;
  setLenUs: number;
  headerWriteUs: number;
  flushUs: number;
  flushCalls: number;
  syncDataUs: number;
  syncDataCalls: number;
  parallelSummedSymbolUs: number;
  p50SymbolUs: number;
  p95SymbolUs: number;
  maxSymbolUs: number;
}

export interface ManualImportRecoverySummary {
  sessionId: string;
  status: string;
  exchange: string;
  duplicateMode: string;
  storageMode: string;
  createdAt: string;
  completedAt: string | null;
  undoneAt: string | null;
  fileCount: number;
  sourceFiles: string[];
  rowsRead: number;
  rowsInserted: number;
  rowsSkipped: number;
  rowsError: number;
  symbolCount: number;
  dateFrom: string | null;
  dateTo: string | null;
  plannedChanges: number;
  createdInstruments: number;
  undoable: boolean;
  errorSummary: string | null;
}

export interface ManualImportUndoResult {
  success: boolean;
  sessionId: string;
  revertedInsertedRows: number;
  restoredOverwrittenRows: number;
  alreadyRevertedRows: number;
  conflicts: number;
  removedInstruments: number;
  preservedInstruments: number;
  message: string;
}

export interface ImportResult {
  success: boolean;
  rowsRead: number;
  rowsInserted: number;
  rowsSkipped: number;
  rowsError: number;
  symbolCount: number;
  dateRange: { from: string; to: string } | null;
  sampleSymbols: InstrumentKey[];
  errors: string[];
  durationMs: number;
  binaryDiagnostics: ImportBinaryDiagnostics | null;
  recoverySession: ManualImportRecoverySummary | null;
}

export type DownloadOutcome = 'imported' | 'alreadyPresent' | 'partialCoverage'
  | 'confirmedAbsent' | 'sourceAcquired' | 'sourceRejected' | 'sourceError' | 'importError'
  | 'workerError' | 'calendarSkip' | 'cancelled' | 'reportingWarning';

export interface DownloadResult {
  /** Optional for legacy clients/fixtures; the current Rust backend always supplies it. */
  outcome?: DownloadOutcome;
  diagnostic?: boolean;
  followUpWarning?: string;
  success: boolean;
  tradeDate: string;
  exchange: string;
  rowsInserted: number;
  message: string;
}

export type BhavcopyBatchStopReply = 'accepted' | 'alreadyRequested' | 'noMatchingRun';

export type BhavcopyActivityStatus = 'existing' | 'imported' | 'weekend' | 'holiday'
  | 'notDue' | 'absent' | 'incomplete' | 'failed' | 'cancelled';

export interface BhavcopyActivityEntry {
  tradeDate: string;
  exchange: string;
  rowsInserted: number;
  status: BhavcopyActivityStatus;
  message: string;
  context: string | null;
}

export interface BhavcopyActivityReport {
  entries: BhavcopyActivityEntry[];
  calendarWarning: string | null;
}

export interface TrackedBhavcopyBatchResult {
  cancelled: boolean;
  results: DownloadResult[];
  /** Additive, presentation-only report; legacy fixtures may omit it. */
  activity?: BhavcopyActivityReport;
  /** Backend proof: no new quotation writer was entered after prior recovery. */
  noNewQuotationWrites?: boolean;
}

export interface BatchDownloadConfig {
  mode: DownloadMode;
  exchanges: {
    nse: boolean;
    bse: boolean;
    nseIndex: boolean;
    bseIndex: boolean;
  };
  startDate: string;
  endDate: string;
  workers: number;
  excludedSeries: string[];
  nseEquityUrlOverride?: string | null;
  nseIndexUrlOverride?: string | null;
  bseEquityUrlOverride?: string | null;
  bseIndexUrlOverride?: string | null;
  /**
   * Repair switch: plan and import every session in the range even when the
   * store already covers it, replacing existing bars with the source rows.
   * Normal Range behaviour stays gap-filling.
   */
  forceRedownload?: boolean;
}

export interface BseHistoryDownloadInput {
  startDate: string;
  endDate: string;
  scope: 'selected' | 'known';
  codes: string[];
}

export interface BseHistoryDownloadSummary {
  outputFolder: string;
  securities: number;
  plannedWindows: number;
  completedWindows: number;
  failedWindows: number;
  emptyWindows: number;
  sourceRows: number;
  reviewRows: number;
  missingVolumeRows: number;
  heldRows: number;
  cancelled: boolean;
}

export type DownloadMode = 'range' | 'update' | 'fullHistory';

export interface BhavcopySettings {
  exchanges: {
    nse: boolean;
    bse: boolean;
    nseIndex: boolean;
    bseIndex: boolean;
  };
  workers: number;
  excludedSeries: string[];
  nseEquityUrlOverride?: string | null;
  nseIndexUrlOverride?: string | null;
  bseEquityUrlOverride?: string | null;
  bseIndexUrlOverride?: string | null;
}

export interface MarketHoliday {
  id: number;
  date: string;
  name: string;
  source: 'BUILTIN' | 'USER' | string;
}

export interface OfficialHolidayRow {
  date: string;
  name: string;
}

export interface OfficialHolidayExchangePreview {
  exchange: 'NSE' | 'BSE';
  verified: boolean;
  message: string;
  sourceUrls: string[];
  sourceSha256: string | null;
  holidays: OfficialHolidayRow[];
  newDates: string[];
  legacyOnlyDates: string[];
  changedNames: string[];
}

export interface OfficialHolidaySyncPreview {
  token: string;
  year: number;
  exchanges: OfficialHolidayExchangePreview[];
}

export interface OfficialHolidayAcceptedSnapshot {
  exchange: string;
  year: number;
  acceptedAt: string;
  recordCount: number;
  sourceUrls: string[];
  sourceSha256: string;
}

/** HOL-06: one accepted official holiday row, per exchange. */
export interface OfficialHolidayEntry {
  exchange: string;
  date: string;
  name: string;
}

/** HOL-06: one (exchange, year) block inside an imported official-holiday CSV. */
export interface OfficialHolidayCsvGroup {
  exchange: string;
  year: number;
  rows: number;
  replacesExisting: number;
}

/** HOL-06: dry-run result of an official-holiday CSV import. */
export interface OfficialHolidayCsvPreview {
  sha256: string;
  totalRows: number;
  groups: OfficialHolidayCsvGroup[];
}

export interface OfficialHolidayCsvImportResult {
  rows: number;
  groups: number;
  years: number[];
}

/** HOL-06: everything the Market Holiday tab needs for one year, in one call. */
export interface HolidayCalendarView {
  year: number;
  availableYears: number[];
  officialEntries: OfficialHolidayEntry[];
  sources: HolidaySourceRow[];
  snapshots: OfficialHolidayAcceptedSnapshot[];
}

/** HOL-06: where an exchange/year official calendar is fetched from. */
export interface HolidaySourceRow {
  exchange: string;
  year: number;
  documentIndex: number;
  url: string;
  parser: string;
  requiredFragments: string[];
  expectedRows: number | null;
  operatorNote: string | null;
  updatedAt: string;
}

export interface OfficialHolidaySyncResult {
  year: number;
  accepted: string[];
  records: number;
}

export interface BhavcopyDefaultTemplates {
  nseEquity: string[];
  nseIndex: string[];
  bseEquity: string[];
  bseIndex: string[];
}

export interface LatestClosesInput {
  symbols: InstrumentKey[];
  /** How many daily closes for each symbol, up to 60. */
  sessions: number;
  adjusted: boolean;
  includeDividendAdjustments: boolean;
  includeRightsAdjustments: boolean;
  /** UX-22: goes up when stored daily prices may have changed. The newest days are worked out once for each value. */
  dataRevision?: number;
}

export interface LatestClosesRow extends InstrumentKey {
  /** The day of the last close, or null when nothing is stored for the symbol. */
  lastDate: string | null;
  /** Oldest first. */
  closes: number[];
}

export interface LatestClosesResult {
  rows: LatestClosesRow[];
  /** UX-22: the newest stored day of each exchange asked for. An exchange whose newest day is not known is left out. */
  newestDates?: Array<{ exchange: string; date: string }>;
}

export interface AppSnapshot {
  databaseIdentity?: string;
  activeDatabasePath: string | null;
  knownDatabases: KnownDatabase[];
  dbStats: DbStats | null;
  watchlists: Watchlist[];
  theme: string;
}

export interface SnapshotOptions {
  includeStats?: boolean;
  includeWatchlists?: boolean;
}

export interface AppInfo {
  name: string;
  version: string;
  buildNumber?: string;
  builtAt?: string;
  runtime: 'tauri';
  dataMode?: 'portable' | 'system';
  buildProfile?: 'debug' | 'release';
  dataDir?: string;
  stateDir?: string;
  profileDir?: string;
  defaultProfileDir?: string;
  logFile?: string;
  executableDir?: string;
}

export interface AppProfileSettingsPayload {
  theme: string;
  defaultExchange: string;
  candleUpColor: string;
  candleDownColor: string;
  gridColor: string;
  crosshairColor: string;
  chartColorsCustomized?: boolean | null;
  pluginEnabled: Record<string, boolean>;
  pluginConfigurations: Record<string, unknown>;
  eodAlertRules: unknown[];
  eodAlertHistory: unknown[];
  scannerWorkspace: unknown;
  profileDirectory: string;
  defaultProfileDirectory: string;
}

export interface AppProfileSettingsSaveInput {
  theme: string;
  defaultExchange: string;
  candleUpColor: string;
  candleDownColor: string;
  gridColor: string;
  crosshairColor: string;
  chartColorsCustomized?: boolean | null;
  pluginEnabled?: Record<string, boolean>;
  pluginConfigurations?: Record<string, unknown>;
  eodAlertRules?: unknown[];
  eodAlertHistory?: unknown[];
  scannerWorkspace?: unknown;
  profileDirectory?: string | null;
}


export interface PluginDataFilePickerInput {
  title?: string | null;
  filterName?: string | null;
  extensions: string[];
}

export interface PluginOutputDirectoryPickerInput {
  title?: string | null;
}

export interface PluginTextFileReadInput {
  filePath: string;
  allowedExtensions: string[];
  maxBytes?: number | null;
}

export interface ExternalPluginPackageDescriptor {
  id: string;
  name: string;
  version: string;
  minHostVersion?: string | null;
  pluginType: string;
  description: string;
  entry: string;
  capabilities: string[];
  permissions: string[];
  folderPath: string;
}

export interface ExternalPluginModuleReadResult {
  pluginId: string;
  entry: string;
  code: string;
}

export interface PluginTextFileReadResult {
  filePath: string;
  byteLength: number;
  text: string;
}

export type DnnResearchDatasetExchange = 'all' | (string & {});

export interface DnnResearchDatasetExportInput {
  outputParentDirectory: string;
  exchange?: DnnResearchDatasetExchange | null;
  fromDate?: string | null;
  toDate?: string | null;
  adjusted?: boolean | null;
  includeDividendAdjustments?: boolean | null;
  includeRightsAdjustments?: boolean | null;
  includeInactive?: boolean | null;
}

export interface DnnResearchDatasetExportProgressEvent {
  processedInstrumentCount: number;
  targetInstrumentCount: number;
  exportedInstrumentCount: number;
  exportedBarCount: number;
  failureCount: number;
  currentSymbol: string | null;
  currentExchange: string | null;
  percent: number;
  message: string;
}

export interface DnnResearchDatasetExportResult {
  status: 'complete' | 'completeWithFailures';
  datasetDirectory: string;
  manifestPath: string;
  databaseRevision: string;
  fromDate: string;
  toDate: string;
  targetInstrumentCount: number;
  exportedInstrumentCount: number;
  exportedBarCount: number;
  exportedCorporateActionCount: number;
  failureCount: number;
}


export interface SaveTextExportInput {
  title?: string | null;
  suggestedFileName: string;
  content: string;
  defaultExtension?: string | null;
  filterName?: string | null;
  filterExtensions?: string[] | null;
}

export interface SaveTextExportResult {
  success: boolean;
  filePath: string | null;
}

export interface SaveChartImageInput {
  title?: string | null;
  suggestedFileName: string;
  pngBase64: string;
}

export interface SaveChartImageResult {
  success: boolean;
  filePath: string | null;
}

export interface QuoteDateListInput {
  exchange: string;
  date: string;
  limit?: number;
}

export interface QuoteDeleteDateInput {
  exchange: string;
  date: string;
  toDate?: string;
  symbols?: string[];
}

export interface QuoteDeleteProgressEvent {
  processedFiles: number;
  totalFiles: number;
  currentSymbol?: string | null;
  percent: number;
  message: string;
}

export interface DesktopBridgeApi {
  getPriceStorageMode(): Promise<'hybrid' | 'binary'>;
  getAppInfo(): Promise<AppInfo>;
  getAppProfileSettings(): Promise<AppProfileSettingsPayload>;
  saveAppProfileSettings(input: AppProfileSettingsSaveInput): Promise<{ success: boolean }>;
  pickAppProfileDirectory(): Promise<string | null>;
  pickPluginDataFile(input: PluginDataFilePickerInput): Promise<string | null>;
  pickPluginOutputDirectory(input: PluginOutputDirectoryPickerInput): Promise<string | null>;
  readPluginTextFile(input: PluginTextFileReadInput): Promise<PluginTextFileReadResult>;
  listExternalPlugins(): Promise<ExternalPluginPackageDescriptor[]>;
  readExternalPluginModule(input: { pluginId: string }): Promise<ExternalPluginModuleReadResult>;
  installExternalPluginPackage(): Promise<ExternalPluginPackageDescriptor | null>;
  uninstallExternalPlugin(input: { pluginId: string }): Promise<{ success: boolean }>;
  exportDnnResearchDataset(
    input: DnnResearchDatasetExportInput,
  ): Promise<DnnResearchDatasetExportResult>;
  saveTextExport(input: SaveTextExportInput): Promise<SaveTextExportResult>;
  saveChartImage(input: SaveChartImageInput): Promise<SaveChartImageResult>;
  openExternal(url: string): Promise<{ success: boolean }>;
  getAppSnapshot(options?: SnapshotOptions): Promise<AppSnapshot>;
  getDbStats(): Promise<DbStats | null>;
  createDatabaseInteractive(requestedMode?: 'hybrid' | 'binary'): Promise<AppSnapshot>;
  openDatabaseInteractive(): Promise<AppSnapshot>;
  activateDatabasePath(filePath: string): Promise<AppSnapshot>;
  closeDatabase(): Promise<AppSnapshot>;
  removeRecentDatabase(filePath: string): Promise<AppSnapshot>;
  deleteDatabase(filePath: string): Promise<AppSnapshot>;
  listExchanges(): Promise<string[]>;
  searchSymbols(input: {
    query: string;
    exchange?: string | null;
    limit?: number;
    seriesFilter?: SymbolSeriesFilter;
    seriesValues?: string[];
    /** IEOD-01 I6: also return symbols that hold only imported intraday data. */
    includeIntradayOnly?: boolean;
  }): Promise<InstrumentSummary[]>;
  listSymbols(input?: {
    query?: string;
    exchange?: string | null;
    limit?: number;
    seriesFilter?: SymbolSeriesFilter;
    seriesValues?: string[];
    includeInactive?: boolean;
    /** IEOD-01 I6: also return symbols that hold only imported intraday data. */
    includeIntradayOnly?: boolean;
  }): Promise<InstrumentSummary[]>;
  listRecentlyTradedSymbols(input: ListRecentlyTradedSymbolsInput): Promise<RecentlyTradedSymbols>;
  /** The targets that a chart and a scan read from built daily bars. */
  listBuiltDailySymbols(input: { targets: Array<{ exchange: string; symbol: string }> }): Promise<BuiltDailySymbol[]>;
  getEodData(input: EodDataInput): Promise<EodDataResult>;
  getIntradayHistory(input: IntradayHistoryInput): Promise<IntradayHistoryResult>;
  /** The bar of today of a daily chart with every price of the running feed. Null when the feed has none for the symbol. */
  getLiveDayBar(input: Omit<LiveChartBarsInput, 'timeFrame'>): Promise<LiveDayBar | null>;
  /** The newest bars of a chart with every price of the running feed. Null when the feed has none for it. */
  getLiveChartBars(input: LiveChartBarsInput): Promise<IntradayHistoryResult | null>;
  /** IEOD-01 I6: the finest intraday data stored for one symbol. Reads file names only. */
  getIntradayCoverage(input: IntradayCoverageInput): Promise<IntradayCoverage>;
  getIntradaySettings(input: IntradaySettingsInput): Promise<IntradaySettingsResult>;
  saveIntradaySettings(input: SaveIntradaySettingsInput): Promise<SaveIntradaySettingsResult>;
  /** IEOD-01 I8: one symbol's price step for range bars, and the step its trades suggest. Writes nothing. */
  getIntradayPriceStep(input: IntradayPriceStepInput): Promise<IntradayPriceStepResult>;
  /** IEOD-01 I8: stores or removes one symbol's price step. No tick file and no bar file changes. */
  saveIntradayPriceStep(input: SaveIntradayPriceStepInput): Promise<IntradayPriceStepResult>;
  /** IEOD-01: the spike filter of the open database. Writes nothing. */
  getIntradaySpikeFilter(input: IntradayMaintenanceInput): Promise<IntradaySpikeFilterResult>;
  /** IEOD-01: stores the spike filter and builds the 1-minute bars again. No tick file changes. */
  saveIntradaySpikeFilter(input: SaveIntradaySpikeFilterInput): Promise<IntradayBarRebuildResult>;
  /** IEOD-01: brings every 1-minute bar file in line with its ticks and the settings. */
  rebuildIntradayBars(input: IntradayMaintenanceInput): Promise<IntradayBarRebuildResult>;
  /** IEOD-01: what intraday data one symbol has stored. Writes nothing. */
  getIntradayStoredData(input: IntradayStoredDataInput): Promise<IntradayStoredData>;
  /** IEOD-01: deletes the intraday data of one symbol. It cannot be undone. */
  deleteIntradayData(input: DeleteIntradayDataInput): Promise<DeleteIntradayDataResult>;
  /** Phase 9: how the live feed stands, and whether ticks wait in its log. Writes nothing. */
  getLiveFeed(input: LiveFeedInput): Promise<LiveFeedOverview>;
  /** Phase 9: replays one stored day of ticks. One feed runs at a time. */
  startLiveReplay(input: StartLiveReplayInput): Promise<LiveFeedOverview>;
  /** Phase 9: asks the feed to stop. The status event says when it has. */
  stopLiveFeed(input: LiveFeedInput): Promise<LiveFeedOverview>;
  /** Phase 9: saves the ticks a feed left in the log when the app was closed. */
  saveWaitingLiveTicks(input: LiveFeedInput): Promise<SaveWaitingTicksResult>;
  /** Broker section: the installed brokers, and the one that is connected. Starts nothing. */
  getBrokers(): Promise<BrokerOverview>;
  /** Lets the user pick a plugin folder and reads it. `null` when none was picked. */
  pickBrokerFolder(): Promise<BrokerReview | null>;
  /** Installs the folder that was shown last. Nothing of it runs yet. */
  approveBroker(fingerprint: string): Promise<void>;
  /** Removes a broker, its own files and its login. */
  removeBroker(id: string): Promise<void>;
  /** Starts the broker's program for a login. A rejected call of a login means that it is over. */
  startBrokerLogin(id: string): Promise<BrokerLoginAnswer>;
  answerBrokerLogin(login: number, values: Record<string, string>): Promise<BrokerLoginAnswer>;
  /** Resolves when the user is back from the browser and the broker has answered. */
  waitForBrokerBrowser(login: number): Promise<BrokerLoginAnswer>;
  /** Ends the login and its program. `null` ends the one that runs, whichever it is. */
  endBrokerLogin(login: number | null): Promise<void>;
  logOutBroker(id: string): Promise<BrokerLogOut>;
  /** Deletes the saved login on this PC. The broker is not told. */
  forgetBrokerLogin(id: string): Promise<void>;
  /** The data source of the open database: local, or a broker with a watchlist. */
  getDataSource(): Promise<DataSourceOverview>;
  /** Keeps the choice in the open database. Nothing is connected. */
  setDataSource(input: SetDataSourceInput): Promise<DataSourceOverview>;
  /** Starts the program of the database's broker with the saved login and feeds its prices into this database. */
  connectDataSource(databasePath: string): Promise<LiveFeedOverview>;
  /**
   * Lets a connected broker go on with the symbols that its watchlist has now, or with changed links. The connection is
   * made again, which takes some seconds. False when nothing had to be done.
   */
  renewLiveSymbols(databasePath: string, linksChanged: boolean): Promise<boolean>;
  /**
   * Loads the past prices of a symbol whose chart was opened, while the broker of the open database is connected.
   * The live symbols are loaded without it. False when nothing new is asked for.
   */
  loadPastPrices(input: { databasePath: string; exchange: string; symbol: string }): Promise<boolean>;
  /** Saves every price of today from now on, also outside the trading hours. */
  saveAllPricesToday(databasePath: string): Promise<void>;
  /** Keeps the hours for saving that the user has typed for an exchange. They count from the next price on. */
  setSavingHours(input: SetSavingHoursInput): Promise<DataSourceOverview>;
  /** Gives the open database another time zone. Resolves with why its built daily files could not follow now, if so. */
  setDatabaseTimeZone(databasePath: string, utcOffsetMinutes: number): Promise<string | null>;
  /** What the Symbol Manager shows for the open database. Starts nothing. */
  getSymbolManager(): Promise<SymbolManagerOverview>;
  /** Asks the broker of the database for its whole list and keeps it outside the database. */
  loadBrokerSymbols(databasePath: string): Promise<SymbolManagerOverview>;
  searchBrokerSymbols(input: SearchBrokerSymbolsInput): Promise<FoundBrokerSymbols>;
  addBrokerSymbols(input: AddBrokerSymbolsInput): Promise<AddedBrokerSymbols>;
  /** Keeps what the user said about one symbol. */
  decideBrokerSymbol(input: DecideBrokerSymbolInput): Promise<SymbolManagerOverview>;
  /** What a delete of the symbol would remove. Changes nothing. */
  getSymbolDeletePreview(input: Omit<DeleteSymbolInput, 'confirmSymbol'>): Promise<SymbolDeletePreview>;
  /** Deletes a symbol with its intraday prices from the open database. It cannot be undone. */
  deleteDatabaseSymbol(input: DeleteSymbolInput): Promise<void>;
  /** The last prices of a feed that saves into the open database. */
  getLiveSymbolPrices(): Promise<LiveSymbolPrice[]>;
  /** Ends the connection for live prices. It resolves when the broker's program has ended. */
  disconnectBroker(): Promise<void>;
  /** Scanner phase 7: scans the stored 5 or 15 minute bars. Writes nothing. One such scan runs at a time. */
  runIntradayScan(input: IntradayScanInput): Promise<IntradayScanReport>;
  /** Asks the running intraday scan to stop. Its report then holds what was done. */
  cancelIntradayScan(): Promise<StopIntradayScanResult>;
  /** Scanner phase 10: scans the running feed's symbols after each of its saves. Results come as events. */
  startLiveScan(input: IntradayScanInput): Promise<void>;
  /** Asks the live scan to stop. The feed goes on. */
  stopLiveScan(): Promise<StopIntradayScanResult>;
  previewIntradayCsv(input: IntradayCsvPreviewInput): Promise<IntradayCsvPreviewResult>;
  importIntradayCsv(input: IntradayCsvImportInput): Promise<IntradayCsvImportResult>;
  /** Asks the running intraday import to stop. `cancelled` is false when none is running. */
  cancelIntradayCsvImport(): Promise<{ cancelled: boolean }>;
  /** One import screen, phase N1: says what each picked file looks like. Reads only. */
  inspectImportFiles(input: ImportInspectInput): Promise<ImportInspectResult>;
  /** The last closes of up to 200 symbols, as their daily charts show them. Reads only. */
  getLatestCloses(input: LatestClosesInput): Promise<LatestClosesResult>;
  getDailyMarketSnapshot(input: DailyMarketSnapshotInput): Promise<DailyMarketSnapshotResult>;
  cancelDailyMarketSnapshot(
    input: CancelDailyMarketSnapshotInput,
  ): Promise<CancelDailyMarketSnapshotResult>;
  getMarketMoversSummary(input: MarketMoversSummaryInput): Promise<MarketMoversSummaryResult>;
  cancelMarketMoversSummary(
    input: CancelMarketMoversSummaryInput,
  ): Promise<CancelMarketMoversSummaryResult>;
  clearMarketMoversCache(): Promise<void>;
  listQuoteEditorSymbols(input?: QuoteEditorSymbolFilter): Promise<QuoteEditorSymbolEntry[]>;
  listQuotes(input: { symbol: string; exchange: string; limit?: number }): Promise<QuoteRow[]>;
  listQuotesRange(input: QuoteRangeListInput): Promise<PagedQuoteRows<EodQuoteRow>>;
  listIntradayQuotesRange(input: IntradayQuoteRangeInput): Promise<IntradayQuotePage>;
  listQuotesByDate(input: QuoteDateListInput): Promise<QuoteRow[]>;
  upsertQuote(input: QuoteInput): Promise<QuoteRow>;
  batchMutateQuotes(input: BatchQuoteMutationRequest): Promise<BatchQuoteMutationResult>;
  batchMutateIntradayQuotes(
    input: BatchIntradayQuoteMutationRequest,
  ): Promise<BatchIntradayQuoteMutationResult>;
  exportQuotes(input: QuoteExportRequest): Promise<QuoteExportSummary>;
  cancelQuoteExport(jobId: string): Promise<boolean>;
  pickQuoteExportTarget(
    input: PickQuoteExportTargetInput,
  ): Promise<PickQuoteExportTargetResult>;
  scanQuoteAnomalies(
    input: ScanQuoteAnomaliesInput,
  ): Promise<ScanQuoteAnomaliesResult>;
  onQuoteExportProgress(
    callback: (event: QuoteExportProgressEvent) => void,
  ): () => void;
  deleteQuote(input: { symbol: string; exchange: string; date: string }): Promise<{ success: boolean; deleted: number }>;
  deleteQuoteRange(input: QuoteDeleteRangeInput): Promise<{ success: boolean; deleted: number }>;
  deleteQuoteDate(input: QuoteDeleteDateInput): Promise<{ success: boolean; deleted: number }>;
  mergeSymbols(input: MergeSymbolsInput): Promise<MergeSymbolsResult>;
  applyCorporateAction(input: CorporateActionInput): Promise<CorporateActionResult>;
  previewNseHistoricalIdentityArchive(input: NseHistoricalIdentityPreviewInput): Promise<NseHistoricalIdentityResult>;
  applyNseHistoricalIdentityArchive(input: NseHistoricalIdentityApplyInput, onProgress?: (progress: IdentityApplyProgress) => void): Promise<NseHistoricalIdentityResult>;
  listNseHistoricalIdentityApplyHistory(): Promise<HistoricalIdentityApplyHistory>;
  getNseHistoricalIdentityApplyReport(runId: string): Promise<NseHistoricalIdentityResult>;
  downloadNseDelistedWorkbook(): Promise<NseDelistedWorkbookDownloadResult>;
  downloadNseCurrentUniverseMaster(): Promise<NseCurrentUniverseMasterDownloadResult>;
  previewNseCurrentUniverseSync(input: NseCurrentUniverseSyncInput): Promise<NseCurrentUniverseSyncResult>;
  applyNseCurrentUniverseSync(input: NseCurrentUniverseApplyInput, onProgress?: (progress: IdentityApplyProgress) => void): Promise<NseCurrentUniverseSyncResult>;
  listNseIdentityApplyHistory(): Promise<NseCurrentUniverseSyncResult[]>;
  downloadBseCurrentUniverseMaster(): Promise<BseCurrentUniverseMasterDownloadResult>;
  previewBseCurrentUniverseSync(input: BseCurrentUniverseSyncInput): Promise<BseCurrentUniverseSyncResult>;
  applyBseCurrentUniverseSync(input: BseCurrentUniverseApplyInput, onProgress?: (progress: IdentityApplyProgress) => void): Promise<BseCurrentUniverseSyncResult>;
  listBseIdentityApplyHistory(): Promise<BseCurrentUniverseSyncResult[]>;
  refreshBseNameHistory(): Promise<BseNameHistorySource>;
  previewBseNameHistory(input: BseNameHistoryInput): Promise<BseNameHistoryResult>;
  applyBseNameHistory(input: BseNameHistoryApplyInput, onProgress?: (progress: IdentityApplyProgress) => void): Promise<BseNameHistoryResult>;
  listBseNameHistoryRuns(): Promise<BseNameHistoryRun[]>;
  getBseNameHistoryReport(runId: string): Promise<BseNameHistoryResult>;
  assessIdentityOfficialSourceHealth(): Promise<OfficialSourceHealthReport>;
  getOfficialSourceConfigurationAuthority(): Promise<OfficialSourceConfigurationAuthority>;
  saveOfficialSourceUrlsReviewed(
    input: SaveOfficialSourceUrlsReviewedInput,
  ): Promise<SaveOfficialSourceUrlsReviewedResult>;
  findOfficialSourceReplacementCandidates(
    input: FindOfficialSourceReplacementCandidatesInput,
  ): Promise<OfficialSourceReplacementCandidatesResult>;
  recordOfficialSourceCandidateDecision(
    input: RecordOfficialSourceCandidateDecisionInput,
  ): Promise<OfficialSourceCandidateDecisionResult>;
  promoteOfficialSourceCandidateReviewed(
    input: PromoteOfficialSourceCandidateReviewedInput,
  ): Promise<OfficialSourcePromotionResult>;
  createOfficialSourceRollbackReview(
    input: CreateOfficialSourceRollbackReviewInput,
  ): Promise<OfficialSourceRollbackReview>;
  applyOfficialSourceRollbackReviewed(
    input: ApplyOfficialSourceRollbackReviewedInput,
  ): Promise<OfficialSourceRollbackResult>;
  retryOfficialSourcePostHealth(
    input: RetryOfficialSourcePostHealthInput,
  ): Promise<OfficialSourcePostHealthResult>;
  listOfficialSourceHistory(input: { sourceKey: string }): Promise<OfficialSourceHistoryEntry[]>;
  importCorporateActionsCsv(input: CorporateActionCsvImportInput): Promise<CorporateActionCsvImportResult>;
  fetchOfficialCorporateActions(input: CorporateActionOfficialFetchInput): Promise<CorporateActionOfficialFetchResult>;
  readCorporateActionFetchCoverage(input: CorporateActionFetchCoverageInput): Promise<CorporateActionFetchCoverage[]>;
  cancelOfficialCorporateActionFetch(): Promise<boolean>;
  backfillHistoricalCapitalActionsForSymbol(
    input: HistoricalCapitalActionBackfillInput,
  ): Promise<HistoricalCapitalActionBackfillResult>;
  backfillHistoricalCapitalActionsBatch(
    input: HistoricalCapitalActionBackfillBatchInput,
  ): Promise<HistoricalCapitalActionBackfillBatchResult>;
  listHistoricalCapitalActionBackfillRuns(
    input?: HistoricalCapitalActionBackfillRunListInput,
  ): Promise<HistoricalCapitalActionBackfillRunListResult>;
  listHistoricalCapitalActionSparseCandidates(
    input?: HistoricalCapitalActionSparseCandidateInput,
  ): Promise<HistoricalCapitalActionSparseCandidateResult>;
  listHistoricalCapitalActionAliasCandidates(
    input?: HistoricalCapitalActionAliasCandidateInput,
  ): Promise<HistoricalCapitalActionAliasCandidateResult>;
  listHistoricalCapitalActionMajorLiquidCandidates(
    input?: HistoricalCapitalActionMajorLiquidCandidateInput,
  ): Promise<HistoricalCapitalActionMajorLiquidCandidateResult>;
  listCorporateActionImports(input?: CorporateActionImportListInput): Promise<CorporateActionImportRow[]>;
  getCorporateActionImportsByIds(input: CorporateActionImportLookupInput): Promise<CorporateActionImportRow[]>;
  /** CA-02C: read-only review of dates that differ between an instrument's price histories. */
  previewCorporateActionMixedHistory(input: CorporateActionMixedHistoryInput): Promise<CorporateActionMixedHistoryResult>;
  previewCorporateActionOfficialTerms(input: CorporateActionOfficialTermsPreviewInput): Promise<CorporateActionOfficialTermsPreview>;
  /** Rights self-service: check the entries of "Complete this notice" and show the result. Read-only. */
  previewCorporateActionRightsTerms(input: CorporateActionRightsTermsInput): Promise<CorporateActionRightsTermsPreview>;
  /** Save the owner's terms on a rights notice. Never approves. */
  saveCorporateActionRightsTerms(input: CorporateActionRightsTermsInput): Promise<CorporateActionImportRow>;
  /** Put back the terms from before the last save, while the notice is not approved. */
  undoCorporateActionRightsTerms(
    input: { expectedDatabasePath: string; importId: number; evidenceId: number },
  ): Promise<CorporateActionImportRow>;
  /** "No official proof available", or reopen such a notice. */
  setCorporateActionRightsAside(
    input: { expectedDatabasePath: string; importId: number; setAside: boolean; reason: string | null },
  ): Promise<CorporateActionImportRow>;
  planCorporateActionValidation(input: CorporateActionValidationPlanInput): Promise<CorporateActionValidationPlan>;
  recordCorporateActionValidationCheckpoints(input: Omit<CorporateActionValidationPlanInput, 'fullRecheck'>): Promise<CorporateActionValidationCheckpointResult>;
  /** CA-02C: save a reviewed read-time mapping. Stored price files are never changed. */
  applyCorporateActionMixedHistoryMap(input: CorporateActionMixedHistoryApplyInput): Promise<CorporateActionMixedHistoryResult>;
  /** CA-02C: remove the mapping and read the histories as before. */
  removeCorporateActionMixedHistoryMap(input: CorporateActionMixedHistoryInput): Promise<CorporateActionMixedHistoryResult>;
  refreshCorporateActionImportClassifications(input: CorporateActionImportLookupInput): Promise<CorporateActionImportRow[]>;
  syncCorporateActionInformationalClosures(
    input: CorporateActionInformationalClosureInput,
  ): Promise<CorporateActionInformationalClosureResult>;
  reopenCorporateActionInformationalClosure(
    input: CorporateActionInformationalReopenInput,
  ): Promise<CorporateActionImportRow>;
  listCorporateActionEventIdentities(
    input: CorporateActionEventIdentityListInput,
  ): Promise<CorporateActionEventIdentityListResult>;
  previewSplitBonusReconciliation(input: CorporateActionReconciliationPreflightInput): Promise<CorporateActionReconciliationPreflightResult>;
  previewCorporateActionHistory(expectedDatabasePath: string): Promise<CorporateActionHistoricalReport>;
  previewCorporateActionRepairs(
    input: CorporateActionRepairPreviewInput,
  ): Promise<CorporateActionRepairPreviewResult>;
  approveCorporateActionImport(input: CorporateActionImportApprovalInput): Promise<CorporateActionImportApprovalResult>;
  approveCorporateActionImportWithIsinMismatch(
    input: CorporateActionImportExceptionalApprovalInput,
  ): Promise<CorporateActionImportApprovalResult>;
  approveCorporateActionImportWithPriceValidationException(
    input: CorporateActionImportExceptionalApprovalInput,
  ): Promise<CorporateActionImportApprovalResult>;
  approveCorporateActionImports(input: CorporateActionImportBulkApprovalInput): Promise<CorporateActionImportBulkApprovalResult>;
  previewCorporateActionRevocation(input: CorporateActionRevocationPreviewInput): Promise<CorporateActionRevocationPreview>;
  revokeCorporateActionApproval(input: CorporateActionRevocationInput): Promise<CorporateActionRevocationResult>;
  autoApproveCorporateActionImports(input: CorporateActionAutoApprovalInput): Promise<CorporateActionAutoApprovalResult>;
  evaluateSimpleCashDividendPreparedScope(
    input: CorporateActionDividendPreparedScopeEvaluationInput,
  ): Promise<CorporateActionDividendPreparedScopeEvaluationResult>;
  executeSimpleCashDividendWriteStage(
    input: CorporateActionDividendWriteStageInput,
  ): Promise<CorporateActionDividendWriteStageResult>;
  saveCorporateActionValidationReport(
    input: CorporateActionValidationReportSaveInput,
  ): Promise<CorporateActionValidationReportSaveResult>;
  listCorporateActionActivityRuns(
    input?: CorporateActionActivityRunListInput,
  ): Promise<CorporateActionActivityRunListResult>;
  listCorporateActionValidationReportItems(
    input: CorporateActionValidationReportItemListInput,
  ): Promise<CorporateActionValidationReportItemListResult>;
  approveRecommendedCorporateActionIsinMismatches(
    input: CorporateActionImportBulkApprovalInput,
  ): Promise<CorporateActionImportBulkApprovalResult>;
  recheckCorporateActionImports(input: CorporateActionImportBulkRecheckInput): Promise<CorporateActionImportBulkRecheckResult>;
  listCorporateActionImportResolutionHints(
    input: CorporateActionImportResolutionHintsInput,
  ): Promise<CorporateActionImportResolutionHintsResult>;
  listCorporateActionImportResolutionSuggestions(
    input: CorporateActionImportResolutionSuggestionsInput,
  ): Promise<CorporateActionImportResolutionSuggestionsResult>;
  resolveCorporateActionImport(input: CorporateActionImportResolveInput): Promise<CorporateActionImportResolveResult>;
  quickResolveCorporateActionImport(
    input: CorporateActionImportQuickResolveInput,
  ): Promise<CorporateActionImportResolveResult>;
  runCorporateActionScan(input?: CorporateActionScanInput): Promise<CorporateActionScanResult>;
  listCorporateActionScanResults(input?: CorporateActionScanListInput): Promise<CorporateActionScanResult>;
  getWatchlists(): Promise<Watchlist[]>;
  createWatchlist(input: WatchlistCreateInput): Promise<Watchlist>;
  renameWatchlist(input: WatchlistRenameInput): Promise<Watchlist>;
  deleteWatchlist(input: WatchlistDeleteInput): Promise<{ success: boolean }>;
  addToWatchlist(input: { watchlistId: number; symbol: string; exchange: string }): Promise<{ success: boolean }>;
  removeFromWatchlist(input: { watchlistId: number; symbol: string; exchange: string }): Promise<{ success: boolean }>;
  applyOfficialWatchlistUpdate(input: OfficialWatchlistUpdateInput): Promise<{ success: boolean }>;
  replaceSourceLinkedWatchlist(input: SourceLinkedWatchlistReplaceInput): Promise<{ success: boolean }>;
  fetchOfficialWatchlistSource(input: OfficialWatchlistSourceFetchInput): Promise<string>;
  pickCsvFiles(): Promise<string[]>;
  previewCsv(filePath: string): Promise<CsvPreview>;
  importCsv(options: ImportOptions): Promise<ImportResult>;
  previewNiftyHistory(input: NiftyHistoryInput): Promise<NiftyHistoryPreview>;
  applyNiftyHistory(input: { token: string; approved: boolean }): Promise<ImportResult>;
  getLatestManualImportRecovery(): Promise<ManualImportRecoverySummary | null>;
  listManualImportRecoveryHistory(): Promise<ManualImportRecoverySummary[]>;
  undoManualImportRecovery(input: { sessionId: string }): Promise<ManualImportUndoResult>;
  downloadBhavcopy(date?: string): Promise<DownloadResult>;
  downloadBhavcopyBatch(config: BatchDownloadConfig): Promise<DownloadResult[]>;
  runTrackedBhavcopyBatch(
    config: BatchDownloadConfig,
    runId: string,
    onStarted: () => void,
  ): Promise<TrackedBhavcopyBatchResult>;
  cancelBhavcopyBatch(runId: string): Promise<BhavcopyBatchStopReply>;
  downloadBsePriceHistory(input: BseHistoryDownloadInput): Promise<BseHistoryDownloadSummary>;
  cancelBsePriceHistoryDownload(): Promise<boolean>;
  getBhavcopySettings(): Promise<BhavcopySettings>;
  saveBhavcopySettings(settings: BhavcopySettings): Promise<{ success: boolean }>;
  getBhavcopyDefaultTemplates(): Promise<BhavcopyDefaultTemplates>;
  listMarketHolidays(): Promise<MarketHoliday[]>;
  listOfficialExchangeHolidaySnapshots(year: number): Promise<OfficialHolidayAcceptedSnapshot[]>;
  listOfficialExchangeHolidays(year: number): Promise<OfficialHolidayEntry[]>;
  getHolidayCalendarView(year: number): Promise<HolidayCalendarView>;
  previewOfficialHolidayCsv(csvText: string): Promise<OfficialHolidayCsvPreview>;
  applyOfficialHolidayCsv(csvText: string, sha256: string): Promise<OfficialHolidayCsvImportResult>;
  listHolidaySourceRegistry(year?: number): Promise<HolidaySourceRow[]>;
  upsertHolidaySourceUrl(input: {
    exchange: string;
    year: number;
    url: string;
    requiredFragments?: string[];
    operatorNote?: string;
  }): Promise<HolidaySourceRow>;
  previewOfficialExchangeHolidays(year: number): Promise<OfficialHolidaySyncPreview>;
  applyOfficialExchangeHolidays(token: string, exchanges: string[]): Promise<OfficialHolidaySyncResult>;
  addMarketHoliday(date: string, name: string): Promise<MarketHoliday>;
  deleteMarketHoliday(id: number): Promise<void>;
  getSavedLayouts(): Promise<Array<{ name: string; timestamp: string }>>;
  saveLayout(name: string, layoutData: string): Promise<{ success: boolean }>;
  loadLayout(name: string): Promise<string | null>;
  deleteLayout(name: string): Promise<{ success: boolean }>;
  getSetting(key: string): Promise<string | null>;
  setSetting(input: { key: string; value: string; expectedDatabasePath?: string }): Promise<{ success: boolean }>;
  validateBinaryParity(input: ValidateBinaryParityInput): Promise<ValidationReport>;
  previewLegacyDuplicateDateRepair(): Promise<DuplicateDateRepairReport>;
  applyLegacyDuplicateDateRepair(input: ApplyDuplicateDateRepairInput): Promise<DuplicateDateRepairReport>;
  getAdjustedEodStatus(): Promise<AdjustedEodStatus>;
  syncAdjustedEodStore(): Promise<AdjustedEodSyncReport>;
  rebuildAdjustedEodStore(): Promise<AdjustedEodSyncReport>;
  retryAdjustedEodRefresh(targets?: AdjustedEodTarget[] | null): Promise<AdjustedEodRefreshReport>;
  getAdjustedEodCoverage(exchange: string, symbol: string): Promise<AdjustedEodCoverage>;
  onMenuCommand(callback: (command: string, payload?: unknown) => void): () => void;
  onImportProgress(callback: (pct: number, message: string) => void): () => void;
  onQuoteDeleteProgress(callback: (event: QuoteDeleteProgressEvent) => void): () => void;
  onCorporateActionProgress(callback: (pct: number, message: string) => void): () => void;
  onDownloadProgress(callback: (pct: number, message: string) => void): () => void;
  onDownloadResult(callback: (result: DownloadResult) => void): () => void;
  onDailyMarketSnapshotProgress(
    callback: (event: DailyMarketSnapshotProgressEvent) => void,
  ): () => void;
  onMarketMoversProgress(callback: (event: MarketMoversProgressEvent) => void): () => void;
  onIntradayImportProgress(
    callback: (event: IntradayCsvImportProgress) => void,
  ): () => void;
  /** Phase 9: at most four times a second while a feed runs, and once at its end. */
  onLiveFeedStatus(callback: (status: LiveFeedStatus) => void): () => void;
  /** About once a second while past prices are loaded, and once at the end. */
  onPastPrices(callback: (status: PastPricesStatus) => void): () => void;
  onIntradayScanProgress(callback: (progress: IntradayScanProgress) => void): () => void;
  /** Scanner phase 10: after every pass of a live scan. No command returns the matches again. */
  onLiveScanUpdate(callback: (update: LiveScanUpdate) => void): () => void;
  onLiveScanEnd(callback: (end: LiveScanEnd) => void): () => void;
  onDnnResearchExportProgress(
    callback: (event: DnnResearchDatasetExportProgressEvent) => void,
  ): () => void;
  onAdjustedEodRefresh?(callback: (event: AdjustedEodRefreshEvent) => void): () => void;
  onDatabaseChanged(callback: (snapshot: AppSnapshot) => void): () => void;
}

export interface EodChartTestBridge {
  createChartTab(): void;
  activateChartTab(tabId: string): void;
  loadInstrument(input: { symbol: string; exchange: string; meta?: InstrumentSummary | null }): Promise<void>;
  getState(): {
    activeChartTabId: string;
    chartTabs: Array<{
      id: string;
      title: string;
      instrument: InstrumentKey | null;
      /** D, W, M, Q or Y, or a text form such as 5m, 100t or 3D (IEOD-01 I6). */
      timeframe: string;
      displayBarCount: number;
      rawBarCount: number;
    }>;
    snapshot: AppSnapshot | null;
  };
}

declare global {
  interface Window {
    __EOD_CHART_TEST__?: EodChartTestBridge;
  }
}

// R1-A read-only diagnostic contract. No mutation authority.
export interface CorporateActionHistoricalReport {
  databasePath: string;
  databaseId: string;
  build: { buildNumber?: string } | null;
  ruleVersion: string;
  coverage: { exchange: string; source: string; earliest: string; latest: string; ranges: number }[];
  eventCount: number;
  componentCount: number;
  approvedLinkCount: number;
  revokedActionCount: number;
  sourceOutcomes: Record<string, number>;
  ledgerOutcomes: Record<string, number>;
  imports: {
    importId: number; exchange: string; symbol: string | null; actionType: string;
    exDate: string | null; reviewStatus: string; decision: CorporateActionImportDecision;
  }[];
  ledger: {
    actionId: number; exchange: string; symbol: string; actionType: string; exDate: string;
    storedFactor: number | null; importIds: number[]; outcome: 'CONFLICTING' | 'OUTSIDE_CURRENT_POLICY' | 'MISSING_EVIDENCE' | 'REPRODUCIBLE';
    reason: string; owner: string; nextAction: string; comparisonFactor: number | null;
    previousDate: string | null; previousClose: number | null;
  }[];
}

export interface CorporateActionReconciliationPreflightInput {
  importIds: number[];
  expectedDatabasePath: string;
  requestToken: string;
}

export type R1ACheckState = 'PASS' | 'BLOCKED' | 'NOT_EVALUATED' | 'ERROR';
export type R1AOutcome =
  | 'ALREADY_LINKED_REVIEW'
  | 'READY_FOR_EXISTING_APPROVAL_RECHECK'
  | 'REPAIR_CANDIDATE'
  | 'EVIDENCE_BLOCKED'
  | 'DEFERRED_SCOPE'
  | 'CLASSIFICATION_REVIEW'
  | 'MISSING_IMPORT'
  | 'PREPARATION_ERROR';

export interface R1AEvidenceReference {
  owner: string;               // Existing module/function owner, not a permission.
  kind: string;                // E.g. IMPORT, ISIN_HISTORY, EVENT_IDENTITY, SCAN.
  recordId: number | null;
  fingerprint: string | null;
}

export interface CorporateActionReconciliationBlocker {
  code: string;                // One of the Design R1 section 8 codes.
  stage: 'REQUEST' | 'SCOPE' | 'IDENTITY' | 'TERMS' | 'CANONICAL' | 'PRICE' | 'POLICY';
  severity: 'BLOCKING' | 'WARNING' | 'INFORMATION';
  message: string;
  evidence: R1AEvidenceReference[];
  nextOperation: string;       // Descriptive owner operation; never executed here.
  retryableReadOnly: boolean;
}

export interface R1ACandidate {
  symbol: string;
  exchange: string;
  isin: string | null;
  isActive: boolean;
  evidence: R1AEvidenceReference[];
}

export interface R1ARepairPlanItem {
  operation: string;
  owner: string;
  availability:
    | 'EXISTING_OWNER_REQUIRES_SEPARATE_EXECUTION'
    | 'CANDIDATE_REQUIRES_R1B_PROOF'
    | 'NEEDS_EXTERNAL_EVIDENCE'
    | 'NEEDS_SEPARATE_DATA_REPAIR'
    | 'NO_SAFE_REPAIR_ESTABLISHED';
  prerequisites: string[];
  evidence: R1AEvidenceReference[];
  executed: false;
}

export interface CorporateActionReconciliationPreflightRow {
  importId: number;
  exists: boolean;
  exchange: string | null;
  symbol: string | null;
  actionType: string | null;
  exDate: string | null;
  recordDate: string | null;
  purposeRaw: string | null;
  rowFingerprint: string;      // Missing-row sentinel also has a deterministic digest.
  storedState: {
    reviewStatus: string | null;
    parseStatus: string | null;
    approvedCorporateActionId: number | null;
  };
  identity: {
    rawSymbol: string | null;
    rawIsin: string | null;
    eventSymbol: string | null;
    eventIsin: string | null;
    candidates: R1ACandidate[];
    proofState: R1ACheckState;
    proofOwner: string | null;
    proofDescription: string | null;
    evidence: R1AEvidenceReference[];
  };
  classification: {
    state: 'ORDINARY_SPLIT' | 'ORDINARY_BONUS' | 'SUPPORTED_COMPOUND_REVIEW'
      | 'OTHER_SECURITY_REVIEW' | 'CONFLICT' | 'UNPARSED' | 'OUTSIDE_REQUEST_SCOPE';
    storedShareFactor: number | null;
    proposedShareFactor: number | null;
    proposedPriceFactor: number | null;
    proposalOnly: true;
  };
  canonical: {
    state: 'NONE' | 'CANDIDATE_ONLY' | 'OWNER_MATCH_REQUIRES_RECHECK'
      | 'MULTIPLE_OR_CONFLICTING' | 'LINKED_RECORD_PRESENT';
    linkedId: number | null;
    ownerMatchCandidateId: number | null;
    candidateIds: number[];
    evidence: R1AEvidenceReference[];
  };
  price: {
    scanId: number | null;
    scanRunId: number | null;
    scannedAt: string | null;
    scanStatus: string | null;
    confidence: number | null;
    expectedFactor: number | null;
    previousTradeDate: string | null;
    exTradeDate: string | null;
    previousClose: number | null;
    exOpen: number | null;
    exClose: number | null;
    rowFingerprintCheck: R1ACheckState;
    compoundFingerprintCheck: R1ACheckState;
    rawPriceRevalidation: 'NOT_RUN'; // V1 has no new price scan execution path.
  };
  ordinaryReadiness: {
    state: 'READY_FOR_WRITER_RECHECK' | 'BLOCKED' | 'ALREADY_LINKED' | 'NOT_EVALUATED' | 'ERROR';
    message: string;
  };
  safeV1: {
    policyVersion: 'AUTO_APPROVAL_SAFE_V2';
    state: 'ELIGIBLE_AT_READ_SNAPSHOT' | 'INELIGIBLE' | 'ALREADY_APPROVED' | 'NOT_EVALUATED' | 'ERROR';
    reason: string | null;
    evidence: R1AEvidenceReference[];
  };
  blockers: CorporateActionReconciliationBlocker[];
  repairPlan: R1ARepairPlanItem[];
  outcome: R1AOutcome;
  blocksInScopeCompleteness: boolean | null;
}

export interface CorporateActionReconciliationPreflightResult {
  version: 'CA_RECONCILIATION_PREFLIGHT_V1';
  status: 'COMPLETE' | 'PARTIAL' | 'REJECTED';
  requestToken: string;
  generatedAt: string;           // ISO-8601 with timezone.
  databaseContext: {
    canonicalDatabasePath: string;
    databaseFileIdentity: string;
    schemaFingerprint: string;
    readContext: 'CONSISTENT_READ_TRANSACTION' | 'REJECTED_BEFORE_READ';
    selectionSource: 'EXISTING_CACHED_ACTIVE_FOLDER';
    buildIdentity: string;
  } | null;
  selection: {
    requestedCount: number;
    uniqueCount: number;
    duplicateCount: number;
    uniqueImportIds: number[];
    idSetFingerprint: string | null;
  };
  fingerprint: string | null;
  readOnly: true;
  executedRepairs: 0;
  approvalWrites: 0;
  rows: CorporateActionReconciliationPreflightRow[];
  globalBlockers: CorporateActionReconciliationBlocker[];
  summary: {
    accountedFor: number;
    outcomeCounts: Record<R1AOutcome, number>;
    inScopeBlockedRows: number;
    applicabilityUnknownRows: number;
    deferredRows: number;
    coverageCertification: 'NOT_ASSESSED';
    databaseComplete: false;
  };
}
