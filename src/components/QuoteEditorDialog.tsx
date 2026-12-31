import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type Dispatch,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type SetStateAction,
} from 'react';
import {
  getDesktopApi,
  type EodQuoteRow,
  type QuoteAnomalyItem,
  type QuoteDeleteProgressEvent,
  type QuoteEditorSymbolEntry,
  type QuoteEditorTarget,
  type QuoteExportSelectedRow,
  type QuoteExportSummary,
  type QuoteInput,
  type QuoteRow,
  type QuoteStoreKind,
  type ScanQuoteAnomaliesResult,
  type Watchlist,
} from '@/platform';
import { useActionConfirmation } from '@/components/common/useActionConfirmation';
import { FloatingWindow } from '@/components/FloatingWindow';
import { DialogFooter, DialogShell } from '@/components/common/DialogShell';
import { useWindowStore } from '@/store/windowStore';
import { getSidebarListWindow } from '@/features/watchlists/sidebarListWindow';
import {
  QUOTE_EDITOR_TABLE_CELL_STYLE,
  buildDateDeleteConfirmation,
  buildQuoteEditorExchangeOptions,
  formatQuoteEditorAllLoadSummary,
  normalizeQuoteEditorExchangeScope,
  quoteEditorExchangeLabel,
  resolveQuoteEditorWriteExchange,
  summarizeQuoteEditorRowsByExchange,
} from '@/features/quoteEditor/quoteEditorExchangeScope';
import {
  computeDateRangeForPreset,
  computePctChange,
  decimalsFromScale,
  formatEditableNumber,
  formatIntegerMetric,
  formatPctChange,
  formatPriceByScale,
  parseEodRowsFromTsv,
  serializeEodRowsToTsv,
  type DateRangePreset,
  type EditableEodField,
} from '@/features/quoteEditor/quoteEditorGridModel';
import {
  followedChartKey,
  isoDatePart,
  sameQuoteTarget,
} from '@/features/quoteEditor/quoteEditorNavigation';
import {
  buildBatchMutationRequest,
  createQuoteBatchState,
  discardBatchChanges,
  getBatchSummary,
  getMergedStagedRows,
  redoBatchChange,
  stageAddRow,
  stageCellEdit,
  stageClampDates,
  stageClampInvalidRows,
  stageInterpolateDates,
  stagePasteRows,
  stageScaleDates,
  stageToggleDeleteDates,
  undoBatchChange,
  type QuoteBatchState,
  type StagedQuoteRow,
} from '@/features/quoteEditor/quoteEditorBatchStore';
import { addDaysIsoDate } from '@/features/quoteEditor/intradayQuoteBatchStore';
import {
  IntradayQuoteWorkbench,
  type IntradayExportTriggerContext,
} from '@/features/quoteEditor/IntradayQuoteWorkbench';
import { QuoteExportDialog } from '@/components/QuoteExportDialog';
import { QuoteAnomalyPanel } from '@/components/QuoteAnomalyPanel';
import {
  QuoteTransformModal,
  type QuoteTransformAction,
  type QuoteTransformSampleRow,
} from '@/components/QuoteTransformModal';

const QUOTE_HEADER_HEIGHT = 32;
const QUOTE_ROW_HEIGHT = 30;
const SYMBOL_ROW_HEIGHT = 40;
const DEFAULT_PAGE_LIMIT = 2000;
const QUOTE_EDITOR_WINDOW_ID = 'quote-editor';

function initialQuoteEditorMode(): QuoteEditorMode {
  return 'dailyRaw';
}

const EDITABLE_NUMERIC_COLUMNS: readonly Exclude<EditableEodField, 'date'>[] = [
  'open',
  'high',
  'low',
  'close',
  'volume',
  'openInterest',
];

const PHASE2_STORE_TABS: ReadonlyArray<{ id: Exclude<QuoteStoreKind, 'daily_raw'>; label: string }> = [
  { id: 'daily_adj', label: 'Daily Adjusted' },
  { id: 'broker_daily', label: 'Broker Daily' },
  { id: 'bars_1m', label: '1-Min Bars' },
  { id: 'bars_1s', label: '1-Sec Bars' },
  { id: 'ticks', label: 'Ticks' },
];

const RANGE_PRESETS: readonly DateRangePreset[] = ['1M', '3M', '1Y', '5Y', 'ALL'];

type QuoteEditorMode =
  | 'dailyRaw'
  | 'daily_adj'
  | 'broker_daily'
  | 'bars_1m'
  | 'bars_1s'
  | 'ticks'
  | 'allSymbolsSingleDate';

interface AllSymbolsFormState {
  date: string;
  open: string;
  high: string;
  low: string;
  close: string;
  volume: string;
  openInterest: string;
}

interface CellRef {
  date: string;
  field: EditableEodField;
}

interface InlineEditState extends CellRef {
  draft: string;
}

type InstrumentReloadOptions = {
  forceReload?: boolean;
  preserveViewport?: boolean;
};

export function QuoteEditorDialog({
  activeInstrument,
  hasDatabase,
  onClose,
  onRefresh,
  openRequestCount,
  navigationTarget,
  onConsumeNavigationTarget,
  onReloadInstrument,
}: {
  activeInstrument: { symbol: string; exchange: string } | null;
  hasDatabase: boolean;
  onClose: () => void;
  onRefresh: () => Promise<void>;
  openRequestCount: number;
  navigationTarget?: QuoteEditorTarget | null;
  onConsumeNavigationTarget?: () => void;
  onReloadInstrument: (
    symbol: string,
    exchange: string,
    options?: InstrumentReloadOptions,
  ) => Promise<void>;
}) {
  const api = getDesktopApi();
  const confirmation = useActionConfirmation();

  const registerWindow = useWindowStore((state) => state.registerWindow);
  const openWindow = useWindowStore((state) => state.openWindow);
  const focusWindow = useWindowStore((state) => state.focusWindow);
  const closeWindow = useWindowStore((state) => state.closeWindow);

  const [mode, setMode] = useState<QuoteEditorMode>(initialQuoteEditorMode);
  const [followChart, setFollowChart] = useState(true);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  const [quoteDeleteProgress, setQuoteDeleteProgress] = useState<QuoteDeleteProgressEvent | null>(null);

  // Symbol rail state
  const [availableExchanges, setAvailableExchanges] = useState<string[]>([]);
  const [watchlists, setWatchlists] = useState<Watchlist[]>([]);
  const [railQuery, setRailQuery] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [railExchange, setRailExchange] = useState('ALL');
  const [railStoreFilter, setRailStoreFilter] = useState<QuoteStoreKind | 'ALL'>('ALL');
  const [railWatchlistId, setRailWatchlistId] = useState('ALL');
  const [includeInactive, setIncludeInactive] = useState(false);
  const [catalog, setCatalog] = useState<QuoteEditorSymbolEntry[]>([]);
  const [catalogLoading, setCatalogLoading] = useState(false);

  // Manual symbol jump input
  const [manualSymbol, setManualSymbol] = useState(activeInstrument?.symbol ?? '');
  const [manualExchange, setManualExchange] = useState(activeInstrument?.exchange ?? 'ALL');

  // Daily Raw workbench state
  const [loadedTarget, setLoadedTarget] = useState<{ symbol: string; exchange: string } | null>(null);
  // The symbol the Daily Raw rows were read for. The other tabs change `loadedTarget` alone.
  const [dailyRowsTarget, setDailyRowsTarget] = useState<{ symbol: string; exchange: string } | null>(null);
  // Only the newest Daily Raw load may fill the grid; a jump waits until that load has.
  const dailyLoadSeqRef = useRef(0);
  const [dailyLoadedSeq, setDailyLoadedSeq] = useState(0);
  const followedChartKeyRef = useRef<string | null>(null);
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [activePreset, setActivePreset] = useState<DateRangePreset>('ALL');
  const [pageOffset, setPageOffset] = useState(0);
  const [totalCount, setTotalCount] = useState(0);
  const [priceScale, setPriceScale] = useState(10000);
  const [batchState, setBatchState] = useState<QuoteBatchState>(() => createQuoteBatchState([]));
  const [selectedDates, setSelectedDates] = useState<Set<string>>(() => new Set());
  const [selectionAnchorDate, setSelectionAnchorDate] = useState<string | null>(null);
  const [focusedCell, setFocusedCell] = useState<CellRef | null>(null);
  const [editingCell, setEditingCell] = useState<InlineEditState | null>(null);
  const [rangeDeleteOpen, setRangeDeleteOpen] = useState(false);
  const [rangeDeleteFrom, setRangeDeleteFrom] = useState(() => todayIso());
  const [rangeDeleteTo, setRangeDeleteTo] = useState(() => todayIso());
  const [pasteBoxOpen, setPasteBoxOpen] = useState(false);
  const [pasteBoxText, setPasteBoxText] = useState('');
  const [exportContext, setExportContext] = useState<IntradayExportTriggerContext | null>(null);
  const [anomalyPanelOpen, setAnomalyPanelOpen] = useState(false);
  const [anomalyLoading, setAnomalyLoading] = useState(false);
  const [anomalyError, setAnomalyError] = useState<string | null>(null);
  const [anomalyResult, setAnomalyResult] = useState<ScanQuoteAnomaliesResult | null>(null);
  const [transformModalOpen, setTransformModalOpen] = useState(false);
  const [intradayNavTarget, setIntradayNavTarget] = useState<{
    date?: string;
    timestampUs?: number;
    requestId: number;
  } | null>(null);
  const pendingDailyJumpDateRef = useRef<string | null>(null);
  const pendingDailyJumpFallbackRef = useRef<string | null>(null);
  const consumedNavKeyRef = useRef<string | null>(null);

  // All Symbols / Date Tools state (preserved existing workflow)
  const [dateModeExchange, setDateModeExchange] = useState<string>(
    () => normalizeQuoteEditorExchangeScope(activeInstrument?.exchange ?? '') ?? 'ALL',
  );
  const [dateModeQuotes, setDateModeQuotes] = useState<QuoteRow[]>([]);
  const [dateModeSymbol, setDateModeSymbol] = useState('');
  const [selectedQuoteKey, setSelectedQuoteKey] = useState<string | null>(null);
  const [selectedQuoteExchange, setSelectedQuoteExchange] = useState<string | null>(null);
  const [dateForm, setDateForm] = useState<AllSymbolsFormState>(() => createEmptyDateForm());
  const [dateDeleteFrom, setDateDeleteFrom] = useState(todayIso());
  const [dateDeleteTo, setDateDeleteTo] = useState(todayIso());
  const [loadedAllSymbolsDate, setLoadedAllSymbolsDate] = useState<string | null>(null);
  const [loadedAllSymbolsCount, setLoadedAllSymbolsCount] = useState(0);

  // Virtualized scroll refs
  const symbolRailRef = useRef<HTMLDivElement | null>(null);
  const symbolScrollRafRef = useRef<number | null>(null);
  const [symbolScroll, setSymbolScroll] = useState({ top: 0, height: 420 });

  const quotesBodyRef = useRef<HTMLDivElement | null>(null);
  const quotesScrollRafRef = useRef<number | null>(null);
  const [quotesScroll, setQuotesScroll] = useState({ top: 0, height: 480 });

  const gridContainerRef = useRef<HTMLDivElement | null>(null);
  const inlineInputRef = useRef<HTMLInputElement | null>(null);
  const inlineCommittedRef = useRef(false);
  const catalogRefreshKeyRef = useRef(0);
  const intradayActionsRef = useRef<{
    commit: () => Promise<void>;
    discard: () => Promise<void>;
    reload: () => Promise<void>;
  } | null>(null);
  const [intradayMeta, setIntradayMeta] = useState({
    dirtyCount: 0,
    canCommit: false,
    liveFeedBlocked: false,
    summaryText: '',
  });

  const isPhase2Mode = mode !== 'dailyRaw' && mode !== 'allSymbolsSingleDate';
  const isEditablePhase2Mode = isPhase2Mode && mode !== 'daily_adj';

  const handleIntradayMetaChange = useCallback(
    (meta: {
      dirtyCount: number;
      canCommit: boolean;
      liveFeedBlocked: boolean;
      summaryText: string;
    }) => {
      setIntradayMeta((prev) =>
        prev.dirtyCount === meta.dirtyCount &&
        prev.canCommit === meta.canCommit &&
        prev.liveFeedBlocked === meta.liveFeedBlocked &&
        prev.summaryText === meta.summaryText
          ? prev
          : meta,
      );
    },
    [],
  );

  const registerIntradayActions = useCallback(
    (
      actions: {
        commit: () => Promise<void>;
        discard: () => Promise<void>;
        reload: () => Promise<void>;
      } | null,
    ) => {
      intradayActionsRef.current = actions;
    },
    [],
  );

  const mergedRows = useMemo(() => getMergedStagedRows(batchState), [batchState]);
  const batchSummary = useMemo(() => getBatchSummary(batchState), [batchState]);
  const decimalCount = useMemo(() => decimalsFromScale(priceScale), [priceScale]);

  const exchangeOptions = useMemo(
    () => buildQuoteEditorExchangeOptions(availableExchanges, manualExchange),
    [availableExchanges, manualExchange],
  );
  const dateModeExchangeOptions = useMemo(
    () => buildQuoteEditorExchangeOptions(availableExchanges, dateModeExchange),
    [availableExchanges, dateModeExchange],
  );
  const showDateExchangeColumn =
    mode === 'allSymbolsSingleDate' &&
    normalizeQuoteEditorExchangeScope(dateModeExchange) === 'ALL';

  const symbolWindow = getSidebarListWindow(
    catalog.length,
    symbolScroll.top,
    symbolScroll.height,
    SYMBOL_ROW_HEIGHT,
    0,
  );
  const dailyRowWindow = getSidebarListWindow(
    mergedRows.length,
    quotesScroll.top,
    quotesScroll.height,
    QUOTE_ROW_HEIGHT,
    QUOTE_HEADER_HEIGHT,
  );
  const dateModeRowWindow = getSidebarListWindow(
    dateModeQuotes.length,
    quotesScroll.top,
    quotesScroll.height,
    QUOTE_ROW_HEIGHT,
    QUOTE_HEADER_HEIGHT,
  );

  // Register floating window bounds (1180x740 default, 880x540 minimum)
  useEffect(() => {
    registerWindow({
      id: QUOTE_EDITOR_WINDOW_ID,
      title: 'Quotations Editor',
      bounds: {
        x: 60,
        y: 44,
        width: 1180,
        height: 740,
      },
      minWidth: 880,
      minHeight: 540,
    });
  }, [registerWindow]);

  useEffect(() => {
    if (openRequestCount > 0) {
      openWindow(QUOTE_EDITOR_WINDOW_ID);
      focusWindow(QUOTE_EDITOR_WINDOW_ID);
    }
  }, [openRequestCount, openWindow, focusWindow]);

  // Measure scroll viewports
  useEffect(() => {
    const measureQuotes = () => {
      const el = quotesBodyRef.current;
      if (!el) return;
      const nextHeight = el.clientHeight || 480;
      const nextTop = el.scrollTop;
      setQuotesScroll((prev) =>
        prev.height === nextHeight && prev.top === nextTop ? prev : { top: nextTop, height: nextHeight },
      );
    };
    const measureRail = () => {
      const el = symbolRailRef.current;
      if (!el) return;
      const nextHeight = el.clientHeight || 420;
      const nextTop = el.scrollTop;
      setSymbolScroll((prev) =>
        prev.height === nextHeight && prev.top === nextTop ? prev : { top: nextTop, height: nextHeight },
      );
    };
    measureQuotes();
    measureRail();
    const observer =
      typeof ResizeObserver !== 'undefined'
        ? new ResizeObserver(() => {
            measureQuotes();
            measureRail();
          })
        : null;
    if (quotesBodyRef.current) observer?.observe(quotesBodyRef.current);
    if (symbolRailRef.current) observer?.observe(symbolRailRef.current);
    window.addEventListener('resize', measureQuotes);
    window.addEventListener('resize', measureRail);
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', measureQuotes);
      window.removeEventListener('resize', measureRail);
      if (quotesScrollRafRef.current !== null) {
        window.cancelAnimationFrame(quotesScrollRafRef.current);
        quotesScrollRafRef.current = null;
      }
      if (symbolScrollRafRef.current !== null) {
        window.cancelAnimationFrame(symbolScrollRafRef.current);
        symbolScrollRafRef.current = null;
      }
    };
  }, [mode]);

  useEffect(() => {
    if (editingCell && inlineInputRef.current) {
      inlineCommittedRef.current = false;
      inlineInputRef.current.focus();
      inlineInputRef.current.select();
    }
  }, [editingCell?.date, editingCell?.field]);

  // Debounce rail search
  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedQuery(railQuery.trim());
    }, 160);
    return () => window.clearTimeout(timer);
  }, [railQuery]);

  // Subscribe to delete progress events
  useEffect(() => {
    if (!api) return undefined;
    return api.onQuoteDeleteProgress((event) => {
      setQuoteDeleteProgress(event);
      setStatus(event.message);
    });
  }, [api]);

  // Clear state when database closes
  useEffect(() => {
    if (!hasDatabase) {
      setStatus('Open a database first.');
      setCatalog([]);
      setAvailableExchanges([]);
      setWatchlists([]);
      setLoadedTarget(null);
      setDailyRowsTarget(null);
      setBatchState(createQuoteBatchState([]));
      setTotalCount(0);
      setPageOffset(0);
      setSelectedDates(new Set());
      setSelectionAnchorDate(null);
      setFocusedCell(null);
      setEditingCell(null);
      setDateModeQuotes([]);
      setSelectedQuoteKey(null);
      setSelectedQuoteExchange(null);
      setDateForm(createEmptyDateForm());
      setLoadedAllSymbolsDate(null);
      setLoadedAllSymbolsCount(0);
      setQuoteDeleteProgress(null);
      setAnomalyResult(null);
      setAnomalyError(null);
      setAnomalyPanelOpen(false);
      setTransformModalOpen(false);
      return;
    }
    setStatus('');
  }, [hasDatabase]);

  // Load dynamic exchanges & watchlists
  useEffect(() => {
    if (!hasDatabase || !api) {
      setAvailableExchanges([]);
      setWatchlists([]);
      return undefined;
    }
    let active = true;
    if (typeof api.listExchanges === 'function') {
      void api
        .listExchanges()
        .then((exchanges) => {
          if (!active) return;
          const cleaned = Array.from(
            new Set(
              (exchanges ?? [])
                .map((item) => normalizeQuoteEditorExchangeScope(item))
                .filter((item): item is string => Boolean(item) && item !== 'ALL'),
            ),
          );
          setAvailableExchanges(cleaned);
        })
        .catch(() => {
          if (active) setAvailableExchanges([]);
        });
    }
    if (typeof api.getWatchlists === 'function') {
      void api
        .getWatchlists()
        .then((lists) => {
          if (active) setWatchlists(lists ?? []);
        })
        .catch(() => {
          if (active) setWatchlists([]);
        });
    }
    return () => {
      active = false;
    };
  }, [api, hasDatabase, openRequestCount]);

  const loadSymbolCatalog = useCallback(async () => {
    if (!hasDatabase || !api || typeof api.listQuoteEditorSymbols !== 'function') {
      setCatalog([]);
      return;
    }
    const requestId = ++catalogRefreshKeyRef.current;
    setCatalogLoading(true);
    try {
      const parsedWatchlist =
        railWatchlistId === 'ALL' ? undefined : Number(railWatchlistId);
      const entries = await api.listQuoteEditorSymbols({
        query: debouncedQuery || undefined,
        exchange: railExchange === 'ALL' ? undefined : railExchange,
        storeFilter: railStoreFilter,
        includeInactive,
        watchlistId:
          parsedWatchlist != null && Number.isFinite(parsedWatchlist)
            ? parsedWatchlist
            : undefined,
        limit: 5000,
      });
      if (catalogRefreshKeyRef.current === requestId) {
        setCatalog(entries ?? []);
      }
    } catch (error) {
      if (catalogRefreshKeyRef.current === requestId) {
        setCatalog([]);
        setStatus(error instanceof Error ? error.message : 'Could not load symbol catalog.');
      }
    } finally {
      if (catalogRefreshKeyRef.current === requestId) {
        setCatalogLoading(false);
      }
    }
  }, [
    api,
    debouncedQuery,
    hasDatabase,
    includeInactive,
    railExchange,
    railStoreFilter,
    railWatchlistId,
  ]);

  const handleAfterIntradayMutation = useCallback(
    async (symbol: string, exchange: string) => {
      await loadSymbolCatalog();
      await onRefresh();
      await onReloadInstrument(symbol, exchange, {
        forceReload: true,
        preserveViewport: true,
      });
    },
    [loadSymbolCatalog, onRefresh, onReloadInstrument],
  );

  useEffect(() => {
    void loadSymbolCatalog();
  }, [loadSymbolCatalog, openRequestCount]);

  const resetQuotesScroll = () => {
    if (quotesBodyRef.current) {
      quotesBodyRef.current.scrollTop = 0;
    }
    setQuotesScroll((prev) => (prev.top === 0 ? prev : { ...prev, top: 0 }));
  };

  const handleQuotesScroll = () => {
    if (quotesScrollRafRef.current !== null) return;
    quotesScrollRafRef.current = window.requestAnimationFrame(() => {
      quotesScrollRafRef.current = null;
      const container = quotesBodyRef.current;
      if (!container) return;
      const nextTop = container.scrollTop;
      const nextHeight = container.clientHeight || 480;
      const nextRow = Math.floor(Math.max(0, nextTop - QUOTE_HEADER_HEIGHT) / QUOTE_ROW_HEIGHT);
      setQuotesScroll((prev) => {
        const currentRow = Math.floor(Math.max(0, prev.top - QUOTE_HEADER_HEIGHT) / QUOTE_ROW_HEIGHT);
        if (currentRow === nextRow && prev.height === nextHeight) return prev;
        return { top: nextTop, height: nextHeight };
      });
    });
  };

  const handleSymbolRailScroll = () => {
    if (symbolScrollRafRef.current !== null) return;
    symbolScrollRafRef.current = window.requestAnimationFrame(() => {
      symbolScrollRafRef.current = null;
      const container = symbolRailRef.current;
      if (!container) return;
      const nextTop = container.scrollTop;
      const nextHeight = container.clientHeight || 420;
      const nextRow = Math.floor(nextTop / SYMBOL_ROW_HEIGHT);
      setSymbolScroll((prev) => {
        const currentRow = Math.floor(prev.top / SYMBOL_ROW_HEIGHT);
        if (currentRow === nextRow && prev.height === nextHeight) return prev;
        return { top: nextTop, height: nextHeight };
      });
    });
  };

  const loadDailyRange = useCallback(
    async (
      targetExchange: string,
      targetSymbol: string,
      opts?: {
        from?: string;
        to?: string;
        offset?: number;
        confirmDiscard?: boolean;
      },
    ) => {
      if (!api || !hasDatabase) return;
      const normalizedSymbol = targetSymbol.trim().toUpperCase();
      const normalizedExchange = normalizeQuoteEditorExchangeScope(targetExchange);
      if (!normalizedSymbol) {
        setStatus('Enter or select a symbol before loading.');
        return;
      }
      if (!normalizedExchange || normalizedExchange === 'ALL') {
        setStatus('Choose a concrete exchange before loading Daily Raw quotes.');
        return;
      }
      if (opts?.confirmDiscard && batchSummary.totalDirty > 0) {
        const confirmed = await confirmation.confirm(
          `Discard ${batchSummary.totalDirty} unsaved staged change(s) and switch to ${normalizedExchange}:${normalizedSymbol}?`,
        );
        if (!confirmed) return;
      }

      const nextFrom = opts?.from !== undefined ? opts.from : fromDate;
      const nextTo = opts?.to !== undefined ? opts.to : toDate;
      const nextOffset = opts?.offset ?? 0;
      const loadSeq = ++dailyLoadSeqRef.current;

      setBusy(true);
      setQuoteDeleteProgress(null);
      setEditingCell(null);
      setStatus(`Loading ${quoteEditorExchangeLabel(normalizedExchange)}:${normalizedSymbol}...`);
      try {
        if (typeof api.listQuotesRange !== 'function') {
          throw new Error('listQuotesRange bridge is unavailable in this build.');
        }
        const page = await api.listQuotesRange({
          exchange: normalizedExchange,
          symbol: normalizedSymbol,
          fromDate: nextFrom.trim() || undefined,
          toDate: nextTo.trim() || undefined,
          offset: nextOffset,
          limit: DEFAULT_PAGE_LIMIT,
          includeAdjustedDiff: false,
        });
        if (loadSeq !== dailyLoadSeqRef.current) return;
        setLoadedTarget({ symbol: normalizedSymbol, exchange: normalizedExchange });
        setDailyRowsTarget({ symbol: normalizedSymbol, exchange: normalizedExchange });
        setDailyLoadedSeq(loadSeq);
        setManualSymbol(normalizedSymbol);
        setManualExchange(normalizedExchange);
        setAnomalyResult((prev) =>
          loadedTarget &&
          loadedTarget.exchange === normalizedExchange &&
          loadedTarget.symbol === normalizedSymbol
            ? prev
            : null,
        );
        setAnomalyError(null);
        setPageOffset(page.offset);
        setTotalCount(page.totalCount);
        setPriceScale(page.priceScale > 0 ? page.priceScale : 10000);
        setBatchState(createQuoteBatchState(page.rows));
        setSelectedDates(new Set());
        setSelectionAnchorDate(null);
        setFocusedCell(page.rows[0] ? { date: page.rows[0].date, field: 'close' } : null);
        if (page.rows.length > 0) {
          setRangeDeleteTo(page.rows[0].date);
          setRangeDeleteFrom(page.rows[page.rows.length - 1].date);
        }
        resetQuotesScroll();
        setStatus(
          page.totalCount === 0
            ? `No Daily Raw quotes for ${quoteEditorExchangeLabel(normalizedExchange)}:${normalizedSymbol}. Use "+ Add Row" to create one.`
            : `Loaded ${page.rows.length} of ${page.totalCount.toLocaleString()} row(s) for ${quoteEditorExchangeLabel(normalizedExchange)}:${normalizedSymbol}.`,
        );
      } catch (error) {
        if (loadSeq !== dailyLoadSeqRef.current) return;
        pendingDailyJumpDateRef.current = null;
        pendingDailyJumpFallbackRef.current = null;
        setStatus(error instanceof Error ? error.message : 'Could not load quotes.');
      } finally {
        if (loadSeq === dailyLoadSeqRef.current) setBusy(false);
      }
    },
    [api, batchSummary.totalDirty, confirmation, fromDate, hasDatabase, toDate],
  );

  // Apply external chart-to-editor navigation targets
  useEffect(() => {
    if (!hasDatabase || !navigationTarget) {
      return;
    }
    const navKey = `${openRequestCount}:${navigationTarget.exchange}:${navigationTarget.symbol}:${navigationTarget.store ?? ''}:${navigationTarget.targetDate ?? ''}:${navigationTarget.targetTimestampUs ?? ''}`;
    if (consumedNavKeyRef.current === navKey) {
      return;
    }
    consumedNavKeyRef.current = navKey;

    const ex = normalizeQuoteEditorExchangeScope(navigationTarget.exchange);
    const sym = navigationTarget.symbol.trim().toUpperCase();
    if (!ex || ex === 'ALL' || !sym) {
      onConsumeNavigationTarget?.();
      return;
    }

    if (
      activeInstrument &&
      (activeInstrument.symbol.trim().toUpperCase() !== sym ||
        normalizeQuoteEditorExchangeScope(activeInstrument.exchange) !== ex)
    ) {
      setFollowChart(false);
    } else {
      // This load shows the chart's symbol already; following it too would undo the jump.
      followedChartKeyRef.current = followedChartKey(openRequestCount, { symbol: sym, exchange: ex });
    }

    const nextMode: QuoteEditorMode =
      !navigationTarget.store || navigationTarget.store === 'daily_raw'
        ? 'dailyRaw'
        : navigationTarget.store;
    setMode(nextMode);
    setManualExchange(ex);
    setManualSymbol(sym);

    if (nextMode === 'dailyRaw') {
      pendingDailyJumpDateRef.current = navigationTarget.targetDate ?? null;
      pendingDailyJumpFallbackRef.current = null;
      setFromDate('');
      setToDate('');
      setActivePreset('ALL');
      void loadDailyRange(ex, sym, { from: '', to: '', offset: 0 });
    } else {
      setLoadedTarget({ symbol: sym, exchange: ex });
      setIntradayNavTarget({
        date: isoDatePart(navigationTarget.targetDate),
        timestampUs: navigationTarget.targetTimestampUs,
        requestId: openRequestCount,
      });
    }
    onConsumeNavigationTarget?.();
  }, [
    activeInstrument,
    hasDatabase,
    loadDailyRange,
    navigationTarget,
    onConsumeNavigationTarget,
    openRequestCount,
  ]);

  // Used once: the other intraday tabs must not open at the bar of an earlier jump.
  const clearIntradayNavTarget = useCallback(() => setIntradayNavTarget(null), []);

  const scrollDailyDateIntoView = useCallback(
    (targetDate: string) => {
      const idx = mergedRows.findIndex((row) => row.date === targetDate);
      if (idx < 0) {
        return false;
      }
      setSelectedDates(new Set([targetDate]));
      setSelectionAnchorDate(targetDate);
      setFocusedCell({ date: targetDate, field: 'close' });
      const el = quotesBodyRef.current;
      if (el) {
        const viewHeight = el.clientHeight || 480;
        const nextTop = Math.max(
          0,
          idx * QUOTE_ROW_HEIGHT - Math.floor(viewHeight / 2) + QUOTE_ROW_HEIGHT,
        );
        el.scrollTop = nextTop;
        setQuotesScroll({ top: nextTop, height: viewHeight });
      }
      return true;
    },
    [mergedRows],
  );

  // Scroll/load window for pending daily navigation or anomaly jump
  useEffect(() => {
    const targetDate = pendingDailyJumpDateRef.current;
    if (!targetDate || busy || mode !== 'dailyRaw' || !loadedTarget) {
      return;
    }
    // The rows on screen are still the old ones until the load that was started has finished.
    if (dailyLoadedSeq !== dailyLoadSeqRef.current) {
      return;
    }
    if (scrollDailyDateIntoView(targetDate)) {
      pendingDailyJumpDateRef.current = null;
      pendingDailyJumpFallbackRef.current = null;
      return;
    }
    if (pendingDailyJumpFallbackRef.current === targetDate) {
      pendingDailyJumpDateRef.current = null;
      pendingDailyJumpFallbackRef.current = null;
      setStatus(`Date ${targetDate} not found in ${loadedTarget.exchange}:${loadedTarget.symbol}.`);
      return;
    }
    const fromWin = addDaysIsoDate(targetDate, -30);
    const toWin = addDaysIsoDate(targetDate, 30);
    pendingDailyJumpFallbackRef.current = targetDate;
    setFromDate(fromWin);
    setToDate(toWin);
    setActivePreset('ALL');
    void loadDailyRange(loadedTarget.exchange, loadedTarget.symbol, {
      from: fromWin,
      to: toWin,
      offset: 0,
    });
  }, [busy, dailyLoadedSeq, loadDailyRange, loadedTarget, mergedRows, mode, scrollDailyDateIntoView]);

  const handleScanDailyAnomalies = useCallback(
    async (options: { spikeThresholdPct: number; maxCalendarGapDays: number }) => {
      if (!api || !loadedTarget) {
        setAnomalyError('Load a symbol first before scanning anomalies.');
        return;
      }
      if (typeof api.scanQuoteAnomalies !== 'function') {
        setAnomalyError('scanQuoteAnomalies bridge is unavailable in this build.');
        return;
      }
      setAnomalyLoading(true);
      setAnomalyError(null);
      try {
        const result = await api.scanQuoteAnomalies({
          store: 'daily_raw',
          exchange: loadedTarget.exchange,
          symbol: loadedTarget.symbol,
          fromDate: fromDate.trim() || null,
          toDate: toDate.trim() || null,
          timezone: 'MARKET',
          spikeThresholdPct: options.spikeThresholdPct,
          maxCalendarGapDays: options.maxCalendarGapDays,
          limit: 500,
        });
        setAnomalyResult(result);
        setStatus(
          `Scanned ${result.scannedRows.toLocaleString()} row(s): ${result.errorCount} error(s), ${result.warningCount} warning(s).`,
        );
      } catch (error) {
        setAnomalyError(error instanceof Error ? error.message : 'Anomaly scan failed.');
      } finally {
        setAnomalyLoading(false);
      }
    },
    [api, fromDate, loadedTarget, toDate],
  );

  const handleJumpDailyAnomaly = useCallback(
    (item: QuoteAnomalyItem) => {
      if (!loadedTarget) return;
      if (scrollDailyDateIntoView(item.date)) {
        setStatus(`Jumped to ${item.date} (${item.kind}).`);
        return;
      }
      const fromWin = addDaysIsoDate(item.date, -30);
      const toWin = addDaysIsoDate(item.date, 30);
      pendingDailyJumpDateRef.current = item.date;
      pendingDailyJumpFallbackRef.current = item.date;
      setFromDate(fromWin);
      setToDate(toWin);
      setActivePreset('ALL');
      void loadDailyRange(loadedTarget.exchange, loadedTarget.symbol, {
        from: fromWin,
        to: toWin,
        offset: 0,
      });
    },
    [loadDailyRange, loadedTarget, scrollDailyDateIntoView],
  );

  const handleApplyDailyAnomalyFix = useCallback(
    (item: QuoteAnomalyItem) => {
      if (!item.suggestedFix) return;
      if (!mergedRows.some((row) => row.date === item.date)) {
        handleJumpDailyAnomaly(item);
        setStatus(`Loaded ${item.date}; click ${item.suggestedFix} again to stage fix.`);
        return;
      }
      if (item.suggestedFix === 'CLAMP_HL') {
        setBatchState((prev) => stageClampDates(prev, [item.date]));
      } else if (item.suggestedFix === 'INTERPOLATE') {
        setBatchState((prev) => stageInterpolateDates(prev, [item.date], decimalCount));
      } else {
        setBatchState((prev) => stageToggleDeleteDates(prev, [item.date]));
      }
      void scrollDailyDateIntoView(item.date);
      setStatus(`Staged ${item.suggestedFix} for ${item.date}.`);
    },
    [decimalCount, handleJumpDailyAnomaly, mergedRows, scrollDailyDateIntoView],
  );

  const handleApplyDailyFixAll = useCallback(
    (kind: 'CLAMP_HL' | 'DELETE_ZERO_VOL') => {
      if (!anomalyResult) return;
      const dates = anomalyResult.items
        .filter((item) =>
          kind === 'CLAMP_HL'
            ? item.kind === 'OHLC_BOUNDS'
            : item.kind === 'ZERO_VOL_FLAT',
        )
        .map((item) => item.date)
        .filter((date) => mergedRows.some((row) => row.date === date));
      if (dates.length === 0) {
        setStatus('No matching anomaly rows are currently loaded on this page.');
        return;
      }
      if (kind === 'CLAMP_HL') {
        setBatchState((prev) => stageClampDates(prev, dates));
        setStatus(`Staged H/L clamp for ${dates.length} row(s).`);
      } else {
        setBatchState((prev) => stageToggleDeleteDates(prev, dates));
        setStatus(`Staged delete toggle for ${dates.length} zero-volume flat row(s).`);
      }
    },
    [anomalyResult, mergedRows],
  );

  const dailyTransformTargetDates = useMemo(() => {
    const active = mergedRows.filter((row) => row.rowState !== 'deleted');
    if (selectedDates.size > 0) {
      return active.filter((row) => selectedDates.has(row.date)).map((row) => row.date);
    }
    return active.map((row) => row.date);
  }, [mergedRows, selectedDates]);

  const dailyTransformSampleRows = useMemo<QuoteTransformSampleRow[]>(() => {
    const dateSet = new Set(dailyTransformTargetDates);
    return mergedRows
      .filter((row) => row.rowState !== 'deleted' && dateSet.has(row.date))
      .slice(0, 5)
      .map((row) => ({
        label: row.date,
        open: row.open,
        high: row.high,
        low: row.low,
        close: row.close,
        volume: row.volume,
      }));
  }, [dailyTransformTargetDates, mergedRows]);

  const handleApplyDailyTransform = useCallback(
    (action: QuoteTransformAction) => {
      const dates = dailyTransformTargetDates;
      if (dates.length === 0) return;
      if (action.type === 'scale') {
        setBatchState((prev) =>
          stageScaleDates(prev, dates, {
            priceFactor: action.priceFactor,
            scaleVolume: action.scaleVolume,
            roundDecimals: decimalCount,
          }),
        );
        setStatus(`Staged scale (×${action.priceFactor}) for ${dates.length} row(s).`);
      } else if (action.type === 'clamp') {
        setBatchState((prev) => stageClampDates(prev, dates));
        setStatus(`Staged H/L clamp for ${dates.length} row(s).`);
      } else if (action.type === 'interpolate') {
        setBatchState((prev) => stageInterpolateDates(prev, dates, decimalCount));
        setStatus(`Staged interpolation for ${dates.length} row(s).`);
      } else {
        setBatchState((prev) => stageToggleDeleteDates(prev, dates));
        setStatus(`Staged delete toggle for ${dates.length} row(s).`);
      }
    },
    [dailyTransformTargetDates, decimalCount],
  );

  // Follow the active chart when it shows another symbol, if enabled and clean. A symbol chosen
  // in the editor stays until then.
  useEffect(() => {
    if (!hasDatabase || mode === 'allSymbolsSingleDate' || !followChart || !activeInstrument) {
      return;
    }
    const dirty = isPhase2Mode ? intradayMeta.dirtyCount : batchSummary.totalDirty;
    if (dirty > 0 || busy) {
      return;
    }
    const nextExchange = normalizeQuoteEditorExchangeScope(activeInstrument.exchange);
    const nextSymbol = activeInstrument.symbol.trim().toUpperCase();
    if (!nextExchange || nextExchange === 'ALL' || !nextSymbol) {
      return;
    }
    const chartKey = followedChartKey(openRequestCount, { symbol: nextSymbol, exchange: nextExchange });
    if (followedChartKeyRef.current === chartKey) {
      return;
    }
    followedChartKeyRef.current = chartKey;
    if (
      loadedTarget &&
      loadedTarget.exchange === nextExchange &&
      loadedTarget.symbol === nextSymbol
    ) {
      return;
    }
    if (isPhase2Mode) {
      setLoadedTarget({ symbol: nextSymbol, exchange: nextExchange });
      setManualSymbol(nextSymbol);
      setManualExchange(nextExchange);
      return;
    }
    void loadDailyRange(nextExchange, nextSymbol, { offset: 0 });
  }, [
    activeInstrument,
    batchSummary.totalDirty,
    busy,
    followChart,
    hasDatabase,
    intradayMeta.dirtyCount,
    isPhase2Mode,
    loadDailyRange,
    loadedTarget,
    mode,
    openRequestCount,
  ]);

  const handleToggleFollowChart = (next: boolean) => {
    if (next) followedChartKeyRef.current = null;
    setFollowChart(next);
  };

  const applyRangePreset = (preset: DateRangePreset) => {
    setActivePreset(preset);
    const anchor = toDate || todayIso();
    const range = computeDateRangeForPreset(preset, anchor);
    setFromDate(range.fromDate);
    setToDate(range.toDate);
    if (loadedTarget) {
      void loadDailyRange(loadedTarget.exchange, loadedTarget.symbol, {
        from: range.fromDate,
        to: range.toDate,
        offset: 0,
        confirmDiscard: true,
      });
    }
  };

  const handleAddRow = () => {
    const baseTarget = loadedTarget ?? (
      manualSymbol.trim() && normalizeQuoteEditorExchangeScope(manualExchange) && normalizeQuoteEditorExchangeScope(manualExchange) !== 'ALL'
        ? { symbol: manualSymbol.trim().toUpperCase(), exchange: normalizeQuoteEditorExchangeScope(manualExchange)! }
        : null
    );
    if (!baseTarget) {
      setStatus('Select a symbol or enter Ticker + Exchange before adding a row.');
      return;
    }
    if (!loadedTarget) {
      setLoadedTarget(baseTarget);
      setDailyRowsTarget(baseTarget);
    }

    const activeDates = new Set(mergedRows.map((row) => row.date));
    let candidateDate = todayIso();
    if (mergedRows.length > 0 && activeDates.has(candidateDate)) {
      candidateDate = addDaysIso(mergedRows[0].date, 1);
    }
    while (activeDates.has(candidateDate)) {
      candidateDate = addDaysIso(candidateDate, 1);
    }

    const refRow = mergedRows.find((row) => row.rowState !== 'deleted');
    const seedPrice = refRow && refRow.close > 0 ? refRow.close : 100;
    const newRow: EodQuoteRow = {
      date: candidateDate,
      open: seedPrice,
      high: seedPrice,
      low: seedPrice,
      close: seedPrice,
      prevClose: refRow ? refRow.close : null,
      volume: 0,
      openInterest: 0,
    };

    setBatchState((prev) => stageAddRow(prev, newRow));
    setSelectedDates(new Set([candidateDate]));
    setSelectionAnchorDate(candidateDate);
    setFocusedCell({ date: candidateDate, field: 'date' });
    setEditingCell({ date: candidateDate, field: 'date', draft: candidateDate });
    resetQuotesScroll();
    setStatus(`Staged new row ${candidateDate}. Edit cells and click Commit Batch.`);
  };

  const handleToggleDeleteSelected = () => {
    const dates =
      selectedDates.size > 0
        ? Array.from(selectedDates)
        : focusedCell
          ? [focusedCell.date]
          : [];
    if (dates.length === 0) {
      setStatus('Select one or more rows first.');
      return;
    }
    setEditingCell(null);
    setBatchState((prev) => stageToggleDeleteDates(prev, dates));
    setStatus(`Toggled delete state for ${dates.length} row(s).`);
  };

  const handleCommitBatch = async () => {
    if (!api || !loadedTarget || !batchSummary.canCommit) {
      return;
    }
    if (!sameQuoteTarget(dailyRowsTarget, loadedTarget)) {
      setStatus(
        `The rows shown were not loaded for ${quoteEditorExchangeLabel(loadedTarget.exchange)}:${loadedTarget.symbol}. Nothing was written. Press Load and edit again.`,
      );
      return;
    }
    setEditingCell(null);
    setBusy(true);
    setStatus(`Committing ${batchSummary.totalDirty} staged change(s)...`);
    try {
      if (typeof api.batchMutateQuotes !== 'function') {
        throw new Error('batchMutateQuotes bridge is unavailable in this build.');
      }
      const request = buildBatchMutationRequest(
        loadedTarget.exchange,
        loadedTarget.symbol,
        batchState,
        true,
      );
      const result = await api.batchMutateQuotes(request);
      await loadDailyRange(loadedTarget.exchange, loadedTarget.symbol, { offset: pageOffset });
      await loadSymbolCatalog();
      await onRefresh();
      await onReloadInstrument(loadedTarget.symbol, loadedTarget.exchange, {
        forceReload: true,
        preserveViewport: true,
      });
      setStatus(
        `Committed ${result.upsertedCount} upsert(s), ${result.deletedCount} delete(s)${
          result.adjustedRefreshed ? ' (adjusted mirror refreshed).' : '.'
        }`,
      );
    } catch (error) {
      setStatus(error instanceof Error ? error.message : 'Batch commit failed.');
    } finally {
      setBusy(false);
    }
  };

  const handleDiscardBatch = async () => {
    if (batchSummary.totalDirty === 0) return;
    const confirmed = await confirmation.confirm(
      `Discard all ${batchSummary.totalDirty} unsaved staged change(s)?`,
    );
    if (!confirmed) return;
    setEditingCell(null);
    setBatchState((prev) => discardBatchChanges(prev));
    setStatus('Discarded staged changes.');
  };

  const handleDeleteRange = async () => {
    if (!api || !loadedTarget) return;
    const [start, end] =
      rangeDeleteFrom <= rangeDeleteTo
        ? [rangeDeleteFrom, rangeDeleteTo]
        : [rangeDeleteTo, rangeDeleteFrom];
    if (!start || !end) {
      setStatus('Choose both From and To dates for range deletion.');
      return;
    }
    const confirmed = await confirmation.confirm(
      `Delete Daily Raw quotes for ${quoteEditorExchangeLabel(loadedTarget.exchange)}:${loadedTarget.symbol} from ${start} to ${end}?\n\nQuote-only deletion: the instrument identity stays in the database.`,
    );
    if (!confirmed) return;
    setBusy(true);
    try {
      const result = await api.deleteQuoteRange({
        symbol: loadedTarget.symbol,
        exchange: loadedTarget.exchange,
        fromDate: start,
        toDate: end,
      });
      setRangeDeleteOpen(false);
      await loadDailyRange(loadedTarget.exchange, loadedTarget.symbol, { offset: 0 });
      await loadSymbolCatalog();
      await onRefresh();
      await onReloadInstrument(loadedTarget.symbol, loadedTarget.exchange, {
        forceReload: true,
        preserveViewport: true,
      });
      setStatus(`Deleted ${result.deleted} quote(s) from ${start} to ${end}.`);
    } catch (error) {
      setStatus(error instanceof Error ? error.message : 'Range delete failed.');
    } finally {
      setBusy(false);
    }
  };

  const copySelectedRowsAsTsv = async () => {
    const targets =
      selectedDates.size > 0
        ? mergedRows.filter((row) => selectedDates.has(row.date))
        : focusedCell
          ? mergedRows.filter((row) => row.date === focusedCell.date)
          : [];
    if (targets.length === 0) {
      setStatus('Select row(s) to copy as TSV.');
      return;
    }
    const tsv = serializeEodRowsToTsv(targets, true);
    try {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        await navigator.clipboard.writeText(tsv);
        setStatus(`Copied ${targets.length} row(s) as TSV.`);
      } else {
        setStatus('Clipboard write is unavailable in this environment.');
      }
    } catch {
      setStatus('Unable to write TSV to clipboard.');
    }
  };

  const applyPastedTsvText = (rawText: string) => {
    const parsed = parseEodRowsFromTsv(rawText);
    if (parsed.rows.length === 0) {
      setStatus(
        parsed.errors[0] ?? 'Clipboard did not contain valid OHLCV rows.',
      );
      return;
    }
    setBatchState((prev) => stagePasteRows(prev, parsed.rows));
    setPasteBoxOpen(false);
    setPasteBoxText('');
    setStatus(
      `Staged ${parsed.rows.length} pasted row(s)${
        parsed.errors.length > 0 ? ` (${parsed.errors.length} skipped: ${parsed.errors[0]})` : '.'
      }`,
    );
  };

  const handlePasteTsvButton = async () => {
    try {
      if (navigator.clipboard && typeof navigator.clipboard.readText === 'function') {
        const text = await navigator.clipboard.readText();
        if (text.trim()) {
          applyPastedTsvText(text);
          return;
        }
      }
    } catch {
      // Fall through to manual paste box
    }
    setPasteBoxOpen((open) => !open);
  };

  const beginInlineEdit = (row: StagedQuoteRow, field: EditableEodField) => {
    if (row.rowState === 'deleted') return;
    if (field === 'date' && row.rowState !== 'added') return;
    const draft =
      field === 'date'
        ? row.date
        : formatEditableNumber(
            row[field],
            priceScale,
            field === 'volume' || field === 'openInterest',
          );
    setFocusedCell({ date: row.date, field });
    setEditingCell({ date: row.date, field, draft });
  };

  const moveFocusFrom = (
    date: string,
    field: EditableEodField,
    direction: 'down' | 'up' | 'next' | 'prev',
  ) => {
    const rowIndex = mergedRows.findIndex((row) => row.date === date);
    if (rowIndex < 0) return;
    const row = mergedRows[rowIndex];
    const rowEditableFields: EditableEodField[] =
      row.rowState === 'added'
        ? ['date', ...EDITABLE_NUMERIC_COLUMNS]
        : [...EDITABLE_NUMERIC_COLUMNS];

    if (direction === 'down' || direction === 'up') {
      const nextIdx =
        direction === 'down'
          ? Math.min(mergedRows.length - 1, rowIndex + 1)
          : Math.max(0, rowIndex - 1);
      const targetRow = mergedRows[nextIdx];
      const nextField =
        field === 'date' && targetRow.rowState !== 'added' ? 'open' : field;
      setFocusedCell({ date: targetRow.date, field: nextField });
      return;
    }

    const colIdx = rowEditableFields.indexOf(field);
    if (direction === 'next') {
      if (colIdx >= 0 && colIdx < rowEditableFields.length - 1) {
        setFocusedCell({ date, field: rowEditableFields[colIdx + 1] });
      } else if (rowIndex < mergedRows.length - 1) {
        const nextRow = mergedRows[rowIndex + 1];
        setFocusedCell({
          date: nextRow.date,
          field: nextRow.rowState === 'added' ? 'date' : 'open',
        });
      }
      return;
    }
    if (colIdx > 0) {
      setFocusedCell({ date, field: rowEditableFields[colIdx - 1] });
    } else if (rowIndex > 0) {
      const prevRow = mergedRows[rowIndex - 1];
      setFocusedCell({ date: prevRow.date, field: 'openInterest' });
    }
  };

  const commitInlineEdit = (move?: 'down' | 'up' | 'next' | 'prev') => {
    if (!editingCell || inlineCommittedRef.current) return;
    inlineCommittedRef.current = true;
    const { date, field, draft } = editingCell;
    setBatchState((prev) => stageCellEdit(prev, date, field, draft));
    setEditingCell(null);
    if (move) {
      moveFocusFrom(field === 'date' ? draft.trim() || date : date, field, move);
    }
    gridContainerRef.current?.focus();
  };

  const handleRowClick = (event: ReactMouseEvent<HTMLDivElement>, row: StagedQuoteRow, field: EditableEodField) => {
    setFocusedCell({ date: row.date, field });
    if (event.shiftKey && selectionAnchorDate) {
      const anchorIdx = mergedRows.findIndex((item) => item.date === selectionAnchorDate);
      const targetIdx = mergedRows.findIndex((item) => item.date === row.date);
      if (anchorIdx >= 0 && targetIdx >= 0) {
        const [start, end] = anchorIdx <= targetIdx ? [anchorIdx, targetIdx] : [targetIdx, anchorIdx];
        const next = new Set<string>();
        for (let i = start; i <= end; i += 1) {
          next.add(mergedRows[i].date);
        }
        setSelectedDates(next);
        return;
      }
    }
    if (event.ctrlKey || event.metaKey) {
      setSelectedDates((prev) => {
        const next = new Set(prev);
        if (next.has(row.date)) {
          next.delete(row.date);
        } else {
          next.add(row.date);
        }
        return next;
      });
      setSelectionAnchorDate(row.date);
      return;
    }
    setSelectedDates(new Set([row.date]));
    setSelectionAnchorDate(row.date);
  };

  const handleGridKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (editingCell) return;
    const target = event.target as HTMLElement | null;
    if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT')) {
      return;
    }

    const mod = event.ctrlKey || event.metaKey;
    if (mod && event.key.toLowerCase() === 'z') {
      event.preventDefault();
      if (event.shiftKey) {
        setBatchState((prev) => redoBatchChange(prev));
      } else {
        setBatchState((prev) => undoBatchChange(prev));
      }
      return;
    }
    if (mod && event.key.toLowerCase() === 'y') {
      event.preventDefault();
      setBatchState((prev) => redoBatchChange(prev));
      return;
    }
    if (mod && event.key.toLowerCase() === 's') {
      event.preventDefault();
      if (batchSummary.canCommit && !busy) {
        void handleCommitBatch();
      }
      return;
    }
    if (mod && event.key.toLowerCase() === 'c') {
      event.preventDefault();
      void copySelectedRowsAsTsv();
      return;
    }
    if (event.key === 'Delete') {
      event.preventDefault();
      handleToggleDeleteSelected();
      return;
    }
    if (event.key === 'F2' && focusedCell) {
      const row = mergedRows.find((item) => item.date === focusedCell.date);
      if (row) {
        event.preventDefault();
        beginInlineEdit(row, focusedCell.field);
      }
      return;
    }
    if (focusedCell) {
      if (event.key === 'ArrowDown') {
        event.preventDefault();
        moveFocusFrom(focusedCell.date, focusedCell.field, 'down');
      } else if (event.key === 'ArrowUp') {
        event.preventDefault();
        moveFocusFrom(focusedCell.date, focusedCell.field, 'up');
      } else if (event.key === 'ArrowRight') {
        event.preventDefault();
        moveFocusFrom(focusedCell.date, focusedCell.field, 'next');
      } else if (event.key === 'ArrowLeft') {
        event.preventDefault();
        moveFocusFrom(focusedCell.date, focusedCell.field, 'prev');
      }
    }
  };

  // Switch between Daily Raw, Phase 2 store tabs, and All Symbols / Date Tools
  const switchMode = async (nextMode: QuoteEditorMode) => {
    if (nextMode === mode) return;
    if (mode === 'dailyRaw' && batchSummary.totalDirty > 0) {
      const confirmed = await confirmation.confirm(
        `Discard ${batchSummary.totalDirty} unsaved staged change(s) and switch tabs?`,
      );
      if (!confirmed) return;
      setBatchState((prev) => discardBatchChanges(prev));
    } else if (isEditablePhase2Mode && intradayMeta.dirtyCount > 0) {
      const confirmed = await confirmation.confirm(
        `Discard ${intradayMeta.dirtyCount} unsaved staged change(s) and switch tabs?`,
      );
      if (!confirmed) return;
    }
    setEditingCell(null);
    setMode(nextMode);
    resetQuotesScroll();
    setQuoteDeleteProgress(null);
    setStatus('');

    const nextIsPhase2 = nextMode !== 'dailyRaw' && nextMode !== 'allSymbolsSingleDate';
    if (nextIsPhase2 && !loadedTarget) {
      const seedExchange = normalizeQuoteEditorExchangeScope(
        manualExchange !== 'ALL' ? manualExchange : (activeInstrument?.exchange ?? ''),
      );
      const seedSymbol = (manualSymbol.trim() || activeInstrument?.symbol || '').toUpperCase();
      if (seedExchange && seedExchange !== 'ALL' && seedSymbol) {
        setLoadedTarget({ symbol: seedSymbol, exchange: seedExchange });
        setManualSymbol(seedSymbol);
        setManualExchange(seedExchange);
      }
    }

    // Another tab may have chosen another symbol: its name must not stand above the old rows.
    if (nextMode === 'dailyRaw' && loadedTarget && !sameQuoteTarget(dailyRowsTarget, loadedTarget)) {
      setDailyRowsTarget(null);
      setBatchState(createQuoteBatchState([]));
      setTotalCount(0);
      setPageOffset(0);
      setSelectedDates(new Set());
      setSelectionAnchorDate(null);
      setFocusedCell(null);
      setAnomalyResult(null);
      setAnomalyError(null);
      void loadDailyRange(loadedTarget.exchange, loadedTarget.symbol, { offset: 0 });
    }
  };

  const selectSymbolInCurrentMode = async (targetExchange: string, targetSymbol: string) => {
    const normalizedSymbol = targetSymbol.trim().toUpperCase();
    const normalizedExchange = normalizeQuoteEditorExchangeScope(targetExchange);
    if (!normalizedSymbol) {
      setStatus('Enter or select a symbol before loading.');
      return;
    }
    if (!normalizedExchange || normalizedExchange === 'ALL') {
      setStatus('Choose a concrete exchange before loading quotes.');
      return;
    }
    if (isPhase2Mode) {
      if (isEditablePhase2Mode && intradayMeta.dirtyCount > 0) {
        const confirmed = await confirmation.confirm(
          `Discard ${intradayMeta.dirtyCount} unsaved staged change(s) and switch to ${normalizedExchange}:${normalizedSymbol}?`,
        );
        if (!confirmed) return;
      }
      setLoadedTarget({ symbol: normalizedSymbol, exchange: normalizedExchange });
      setManualSymbol(normalizedSymbol);
      setManualExchange(normalizedExchange);
      return;
    }
    if (mode !== 'dailyRaw') {
      setMode('dailyRaw');
    }
    await loadDailyRange(normalizedExchange, normalizedSymbol, {
      offset: 0,
      confirmDiscard: true,
    });
  };

  // All Symbols / Date Tools handlers (preserved existing workflow)
  const loadDateQuotes = async () => {
    if (!api) return;
    setBusy(true);
    setQuoteDeleteProgress(null);
    const normalizedExchange = normalizeQuoteEditorExchangeScope(dateModeExchange) ?? 'ALL';
    setStatus(`Loading ${quoteEditorExchangeLabel(normalizedExchange)} quotes for ${dateForm.date}...`);
    try {
      const rows = await api.listQuotesByDate({
        exchange: normalizedExchange,
        date: dateForm.date,
        limit: normalizedExchange === 'ALL' ? 50000 : 10000,
      });
      setLoadedAllSymbolsDate(dateForm.date);
      setLoadedAllSymbolsCount(rows.length);
      setDateModeQuotes(rows);
      resetQuotesScroll();
      if (rows[0]) {
        selectDateQuoteRow(rows[0], setSelectedQuoteKey, setDateModeSymbol, setDateForm);
        setSelectedQuoteExchange(rows[0].exchange);
        setDateDeleteFrom(rows[0].date);
        setDateDeleteTo(rows[0].date);
        setStatus(
          normalizedExchange === 'ALL'
            ? formatQuoteEditorAllLoadSummary(
                dateForm.date,
                rows.length,
                summarizeQuoteEditorRowsByExchange(rows, availableExchanges),
              )
            : `Loaded ${rows.length} quotes for ${dateForm.date}.`,
        );
      } else {
        setSelectedQuoteKey(null);
        setSelectedQuoteExchange(null);
        setDateModeSymbol('');
        setDateForm(createEmptyDateForm(dateForm.date));
        setDateDeleteFrom(dateForm.date);
        setDateDeleteTo(dateForm.date);
        setStatus(`No quotes found for ${normalizedExchange} on ${dateForm.date}.`);
      }
    } catch (error) {
      setStatus(error instanceof Error ? error.message : 'Could not load quotes.');
    } finally {
      setBusy(false);
    }
  };

  const saveDateQuote = async () => {
    if (!api) return;
    const normalizedSymbol = dateModeSymbol.trim().toUpperCase();
    if (!normalizedSymbol) {
      setStatus('Select or enter a symbol before saving this date.');
      return;
    }
    const writeExchange = resolveQuoteEditorWriteExchange(dateModeExchange, selectedQuoteExchange);
    if (!writeExchange) {
      setStatus('Choose a concrete exchange or select a row before saving while the exchange filter is ALL.');
      return;
    }
    const validationError = validateDateQuoteForm(dateForm);
    if (validationError) {
      setStatus(validationError);
      return;
    }
    setBusy(true);
    setQuoteDeleteProgress(null);
    setStatus(`Saving ${normalizedSymbol} on ${dateForm.date}...`);
    try {
      const payload = buildDateQuotePayload(normalizedSymbol, writeExchange, dateForm);
      const saved = await api.upsertQuote(payload);
      const nextRows = upsertQuoteRowBySymbol(dateModeQuotes, saved);
      setDateModeQuotes(nextRows);
      selectDateQuoteRow(saved, setSelectedQuoteKey, setDateModeSymbol, setDateForm);
      setSelectedQuoteExchange(saved.exchange);
      setLoadedAllSymbolsDate(saved.date);
      setLoadedAllSymbolsCount(nextRows.length);
      await loadSymbolCatalog();
      await onRefresh();
      await onReloadInstrument(payload.symbol, payload.exchange, { forceReload: true, preserveViewport: true });
      setStatus(`Saved ${payload.symbol} on ${payload.date} and refreshed the date view.`);
    } catch (error) {
      setStatus(error instanceof Error ? error.message : 'Could not save quote.');
    } finally {
      setBusy(false);
    }
  };

  const deleteDateQuotes = async () => {
    if (!api) return;
    const normalizedExchange = normalizeQuoteEditorExchangeScope(dateModeExchange) ?? 'ALL';
    const rawFrom = dateDeleteFrom || dateForm.date;
    const rawTo = dateDeleteTo || rawFrom;
    if (!rawFrom || !rawTo) {
      setStatus('Select a delete date or date range first.');
      return;
    }
    const [delFrom, delTo] = rawFrom <= rawTo ? [rawFrom, rawTo] : [rawTo, rawFrom];
    setBusy(true);
    setQuoteDeleteProgress(null);
    try {
      const singleDateDelete = delFrom === delTo;
      let rowsForDate =
        singleDateDelete && loadedAllSymbolsDate === delFrom ? dateModeQuotes : [];
      if (singleDateDelete && (loadedAllSymbolsDate !== delFrom || rowsForDate.length === 0)) {
        setStatus(`Loading ${normalizedExchange} quotes for ${delFrom} before delete...`);
        rowsForDate = await api.listQuotesByDate({
          exchange: normalizedExchange,
          date: delFrom,
          limit: normalizedExchange === 'ALL' ? 50000 : 10000,
        });
        setLoadedAllSymbolsDate(delFrom);
        setLoadedAllSymbolsCount(rowsForDate.length);
        setDateModeQuotes(rowsForDate);
        resetQuotesScroll();
      }
      if (singleDateDelete && rowsForDate.length === 0) {
        setStatus(`No quotes found for ${normalizedExchange} on ${delFrom}. Nothing to delete.`);
        return;
      }
      const confirmed = await confirmation.confirm(
        buildDateDeleteConfirmation({
          exchange: normalizedExchange,
          fromDate: delFrom,
          toDate: delTo,
          loadedQuotations: singleDateDelete ? rowsForDate.length : null,
          exchanges: availableExchanges,
        }),
      );
      if (!confirmed) {
        setStatus('Delete cancelled.');
        return;
      }
      setStatus(
        singleDateDelete
          ? `Deleting ${rowsForDate.length} quote(s) on ${delFrom} across ${normalizedExchange}...`
          : `Deleting quotes from ${delFrom} to ${delTo} across ${normalizedExchange}...`,
      );
      const result = await api.deleteQuoteDate({
        exchange: normalizedExchange,
        date: delFrom,
        toDate: singleDateDelete ? undefined : delTo,
        symbols:
          singleDateDelete && normalizedExchange !== 'ALL'
            ? rowsForDate.map((row) => row.symbol)
            : undefined,
      });
      if (result.success) {
        setDateModeQuotes([]);
        resetQuotesScroll();
        setSelectedQuoteKey(null);
        setSelectedQuoteExchange(null);
        setDateModeSymbol('');
        setLoadedAllSymbolsDate(singleDateDelete ? delFrom : null);
        setLoadedAllSymbolsCount(0);
        await loadSymbolCatalog();
        await onRefresh();
        if (
          activeInstrument &&
          (normalizedExchange === 'ALL' ||
            normalizeQuoteEditorExchangeScope(activeInstrument.exchange) === normalizedExchange)
        ) {
          await onReloadInstrument(activeInstrument.symbol, activeInstrument.exchange, {
            forceReload: true,
            preserveViewport: true,
          });
        }
      }
      setStatus(
        result.success
          ? singleDateDelete
            ? `Deleted ${result.deleted} quote(s) on ${delFrom} across ${normalizedExchange}.`
            : `Deleted ${result.deleted} quote(s) from ${delFrom} to ${delTo} across ${normalizedExchange}.`
          : singleDateDelete
            ? `No matching quotes were deleted on ${delFrom}.`
            : `No matching quotes were deleted from ${delFrom} to ${delTo}.`,
      );
      setQuoteDeleteProgress(null);
    } catch (error) {
      setStatus(error instanceof Error ? error.message : 'Could not delete quote.');
      setQuoteDeleteProgress(null);
    } finally {
      setBusy(false);
    }
  };

  const handleClose = async () => {
    if (batchSummary.totalDirty > 0) {
      const confirmed = await confirmation.confirm(
        `Discard ${batchSummary.totalDirty} unsaved staged change(s) and close Quotations Editor?`,
      );
      if (!confirmed) return;
    } else if (isEditablePhase2Mode && intradayMeta.dirtyCount > 0) {
      const confirmed = await confirmation.confirm(
        `Discard ${intradayMeta.dirtyCount} unsaved staged change(s) and close Quotations Editor?`,
      );
      if (!confirmed) return;
    }
    setEditingCell(null);
    closeWindow(QUOTE_EDITOR_WINDOW_ID);
    onClose();
  };

  const footerStatusText =
    status ||
    (isPhase2Mode
      ? intradayMeta.summaryText || 'Select a symbol from the left rail or enter Ticker + Exchange.'
      : mode === 'dailyRaw'
        ? loadedTarget
          ? `${quoteEditorExchangeLabel(loadedTarget.exchange)}:${loadedTarget.symbol} · Daily Raw · ${totalCount.toLocaleString()} total · ${decimalCount} dec (scale ${priceScale})`
          : 'Select a symbol from the left rail or enter Ticker + Exchange.'
        : `All Symbols / Date · ${dateModeQuotes.length} row(s) loaded${loadedAllSymbolsCount > 0 ? ` (${loadedAllSymbolsDate ?? ''})` : ''}.`);

  const quoteProgressMessage =
    busy && quoteDeleteProgress
      ? `${quoteDeleteProgress.processedFiles}/${quoteDeleteProgress.totalFiles} files${
          quoteDeleteProgress.currentSymbol ? ` - ${quoteDeleteProgress.currentSymbol}` : ''
        } (${quoteDeleteProgress.percent}%)`
      : null;

  const pageStartDisplay = totalCount === 0 ? 0 : pageOffset + 1;
  const pageEndDisplay = Math.min(totalCount, pageOffset + batchState.baseRows.length);

  return (
    <FloatingWindow id={QUOTE_EDITOR_WINDOW_ID} onClose={() => void handleClose()}>
      {confirmation.dialog}
      <QuoteExportDialog
        open={exportContext !== null}
        onClose={() => setExportContext(null)}
        initialStore={exportContext?.store ?? 'daily_raw'}
        initialExchange={exportContext?.exchange ?? loadedTarget?.exchange ?? manualExchange}
        initialSymbol={exportContext?.symbol ?? loadedTarget?.symbol ?? manualSymbol}
        initialFromDate={exportContext?.fromDate ?? fromDate}
        initialToDate={exportContext?.toDate ?? toDate}
        initialTimezone={exportContext?.timezone ?? 'MARKET'}
        resolvedOffsetMinutes={exportContext?.resolvedOffsetMinutes ?? 0}
        availableExchanges={availableExchanges}
        selectedRows={exportContext?.selectedRows ?? []}
        sampleRows={exportContext?.sampleRows ?? []}
        onExportComplete={(summary: QuoteExportSummary) => {
          setStatus(
            summary.status === 'cancelled'
              ? `Export cancelled (${summary.writtenRows.toLocaleString()} rows written).`
              : `Exported ${summary.writtenRows.toLocaleString()} rows across ${summary.writtenFiles} file(s) to ${summary.targetPath}.`,
          );
        }}
      />
      <QuoteTransformModal
        open={mode === 'dailyRaw' && transformModalOpen && loadedTarget !== null}
        store="daily_raw"
        exchange={loadedTarget?.exchange ?? manualExchange}
        symbol={loadedTarget?.symbol ?? manualSymbol}
        isTickStore={false}
        targetRowCount={dailyTransformTargetDates.length}
        sampleRows={dailyTransformSampleRows}
        priceDecimals={decimalCount}
        sizeDecimals={0}
        onApply={handleApplyDailyTransform}
        onClose={() => setTransformModalOpen(false)}
      />
      <DialogShell
        scroll={false}
        footer={
          <DialogFooter
            destructive={
              mode === 'dailyRaw' && loadedTarget ? (
                <button
                  type="button"
                  style={dangerGhostButtonStyle}
                  onClick={() => setRangeDeleteOpen((open) => !open)}
                  disabled={busy || !hasDatabase}
                >
                  Delete Range…
                </button>
              ) : undefined
            }
            status={
              <span style={footerStatusStyle} title={footerStatusText}>
                {quoteProgressMessage ? `${quoteProgressMessage} · ` : ''}
                {footerStatusText}
              </span>
            }
            secondary={
              <>
                {mode === 'dailyRaw' && batchSummary.totalDirty > 0 ? (
                  <button
                    type="button"
                    style={compactButtonStyle}
                    onClick={() => void handleDiscardBatch()}
                    disabled={busy}
                  >
                    Discard
                  </button>
                ) : isEditablePhase2Mode && intradayMeta.dirtyCount > 0 ? (
                  <button
                    type="button"
                    style={compactButtonStyle}
                    onClick={() => void intradayActionsRef.current?.discard()}
                    disabled={busy}
                  >
                    Discard
                  </button>
                ) : null}
                <button type="button" style={compactButtonStyle} onClick={() => void handleClose()}>
                  Close
                </button>
              </>
            }
            primary={
              mode === 'dailyRaw' ? (
                <button
                  type="button"
                  style={batchSummary.canCommit ? primaryButtonStyle : disabledPrimaryButtonStyle}
                  onClick={() => void handleCommitBatch()}
                  disabled={busy || !batchSummary.canCommit}
                >
                  {batchSummary.totalDirty > 0
                    ? `Commit Batch (${batchSummary.totalDirty})`
                    : 'Commit Batch'}
                </button>
              ) : isEditablePhase2Mode ? (
                <button
                  type="button"
                  style={
                    intradayMeta.canCommit && !intradayMeta.liveFeedBlocked
                      ? primaryButtonStyle
                      : disabledPrimaryButtonStyle
                  }
                  onClick={() => void intradayActionsRef.current?.commit()}
                  disabled={busy || !intradayMeta.canCommit || intradayMeta.liveFeedBlocked}
                >
                  {intradayMeta.dirtyCount > 0
                    ? `Commit Batch (${intradayMeta.dirtyCount})`
                    : 'Commit Batch'}
                </button>
              ) : undefined
            }
          />
        }
      >
        <div style={workbenchRootStyle}>
          {/* Zone 1: Left Symbol Rail */}
          <aside style={symbolRailStyle}>
            <div style={railControlsStyle}>
              <input
                type="search"
                value={railQuery}
                onChange={(event) => setRailQuery(event.target.value)}
                placeholder="Search symbol or name…"
                style={railInputStyle}
                aria-label="Search Quote Editor symbols"
              />
              <div style={railFilterRowStyle}>
                <select
                  value={railExchange}
                  onChange={(event) => setRailExchange(event.target.value)}
                  style={railSelectStyle}
                  aria-label="Filter symbols by exchange"
                >
                  <option value="ALL">Exch: ALL</option>
                  {exchangeOptions
                    .filter((option) => option.value !== 'ALL')
                    .map((option) => (
                      <option key={option.value} value={option.value}>
                        {option.label}
                      </option>
                    ))}
                </select>
                <select
                  value={railStoreFilter}
                  onChange={(event) => setRailStoreFilter(event.target.value as QuoteStoreKind | 'ALL')}
                  style={railSelectStyle}
                  aria-label="Filter symbols by store"
                >
                  <option value="ALL">Store: ALL</option>
                  <option value="daily_raw">Daily Raw</option>
                  <option value="daily_adj">Adjusted</option>
                  <option value="broker_daily">Broker Daily</option>
                  <option value="bars_1m">1m Bars</option>
                  <option value="bars_1s">1s Bars</option>
                  <option value="ticks">Ticks</option>
                </select>
              </div>
              {watchlists.length > 0 ? (
                <select
                  value={railWatchlistId}
                  onChange={(event) => setRailWatchlistId(event.target.value)}
                  style={railInputStyle}
                  aria-label="Filter symbols by watchlist"
                >
                  <option value="ALL">All Watchlists</option>
                  {watchlists.map((wl) => (
                    <option key={wl.id} value={String(wl.id)}>
                      {wl.name} ({wl.items.length})
                    </option>
                  ))}
                </select>
              ) : null}
              <label style={railCheckboxStyle}>
                <input
                  type="checkbox"
                  checked={includeInactive}
                  onChange={(event) => setIncludeInactive(event.target.checked)}
                />
                <span>Show inactive symbols</span>
              </label>
            </div>

            <div style={railListHeaderStyle}>
              <span>Symbols</span>
              <span style={tabularStyle}>
                {catalogLoading ? 'Loading…' : catalog.length.toLocaleString()}
              </span>
            </div>

            <div
              ref={symbolRailRef}
              style={railListScrollStyle}
              onScroll={handleSymbolRailScroll}
            >
              {catalog.length === 0 ? (
                <div style={railEmptyStyle}>
                  {hasDatabase
                    ? catalogLoading
                      ? 'Scanning database stores…'
                      : 'No symbols match filters.'
                    : 'No database open.'}
                </div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', width: '100%' }}>
                  {symbolWindow.topSpacer > 0 ? (
                    <div aria-hidden="true" style={{ height: symbolWindow.topSpacer, flex: '0 0 auto' }} />
                  ) : null}
                  {catalog.slice(symbolWindow.start, symbolWindow.end).map((entry) => {
                    const key = `${entry.exchange}:${entry.symbol}`;
                    const active =
                      loadedTarget?.exchange === entry.exchange &&
                      loadedTarget?.symbol === entry.symbol;
                    return (
                      <button
                        key={key}
                        type="button"
                        style={symbolRowStyle(active, entry.isActive)}
                        onClick={() => {
                          void selectSymbolInCurrentMode(entry.exchange, entry.symbol);
                        }}
                        title={`${entry.exchange}:${entry.symbol}${entry.name ? ` — ${entry.name}` : ''}`}
                      >
                        <div style={symbolRowTopStyle}>
                          <span style={symbolNameStyle}>{entry.symbol}</span>
                          <span style={exchangeChipStyle}>
                            {quoteEditorExchangeLabel(entry.exchange)}
                          </span>
                        </div>
                        <div style={symbolRowBottomStyle}>
                          <span style={symbolSubtextStyle}>
                            {entry.name || entry.lastDate || 'No quotes yet'}
                          </span>
                          <span style={badgeGroupStyle}>
                            {entry.hasEod ? <span style={storeBadgeStyle('eod')}>D</span> : null}
                            {entry.hasAdjusted ? <span style={storeBadgeStyle('adj')}>A</span> : null}
                            {entry.hasBrokerDaily ? <span style={storeBadgeStyle('bd')}>BD</span> : null}
                            {entry.hasBars1m ? <span style={storeBadgeStyle('1m')}>1m</span> : null}
                            {entry.hasBars1s ? <span style={storeBadgeStyle('1s')}>1s</span> : null}
                            {entry.hasTicks ? <span style={storeBadgeStyle('t')}>T</span> : null}
                          </span>
                        </div>
                      </button>
                    );
                  })}
                  {symbolWindow.bottomSpacer > 0 ? (
                    <div aria-hidden="true" style={{ height: symbolWindow.bottomSpacer, flex: '0 0 auto' }} />
                  ) : null}
                </div>
              )}
            </div>

            {/* Compact manual ticker jump / seed */}
            <div style={manualJumpStyle}>
              <div style={manualJumpLabelStyle}>Jump / New Symbol</div>
              <div style={manualJumpRowStyle}>
                <input
                  value={manualSymbol}
                  onChange={(event) => setManualSymbol(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') {
                      void selectSymbolInCurrentMode(manualExchange, manualSymbol);
                    }
                  }}
                  placeholder="TICKER"
                  style={railInputStyle}
                  aria-label="Manual ticker input"
                />
                <select
                  value={normalizeQuoteEditorExchangeScope(manualExchange) ?? 'ALL'}
                  onChange={(event) => setManualExchange(event.target.value)}
                  style={{ ...railSelectStyle, width: 92, flexShrink: 0 }}
                  aria-label="Manual exchange selector"
                >
                  {exchangeOptions.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>
              </div>
              <button
                type="button"
                style={{ ...compactButtonStyle, width: '100%' }}
                disabled={busy || !hasDatabase || !manualSymbol.trim()}
                onClick={() => {
                  void selectSymbolInCurrentMode(manualExchange, manualSymbol);
                }}
              >
                Load Symbol
              </button>
            </div>
          </aside>

          {/* Zone 2 & Zone 3: Main Workbench */}
          <div style={mainAreaStyle}>
            {/* Store Tab Strip */}
            <div style={tabBarStyle} role="tablist" aria-label="Quote storage layers">
              <button
                type="button"
                role="tab"
                aria-selected={mode === 'dailyRaw'}
                style={storeTabStyle(mode === 'dailyRaw', false)}
                onClick={() => void switchMode('dailyRaw')}
              >
                Daily Raw
              </button>
              {PHASE2_STORE_TABS.map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={mode === tab.id}
                  style={storeTabStyle(mode === tab.id, false)}
                  onClick={() => void switchMode(tab.id)}
                >
                  {tab.label}
                </button>
              ))}
              <div style={{ flex: 1 }} />
              <button
                type="button"
                role="tab"
                aria-selected={mode === 'allSymbolsSingleDate'}
                style={storeTabStyle(mode === 'allSymbolsSingleDate', false)}
                onClick={() => void switchMode('allSymbolsSingleDate')}
              >
                All Symbols / Date
              </button>
            </div>

            {mode === 'dailyRaw' ? (
              <>
                {/* Daily Raw Toolbar */}
                <div style={toolbarStyle}>
                  <div style={toolbarGroupStyle}>
                    <label style={inlineLabelStyle}>
                      <span>From</span>
                      <input
                        type="date"
                        value={fromDate}
                        onChange={(event) => {
                          setActivePreset('ALL');
                          setFromDate(event.target.value);
                        }}
                        style={compactDateInputStyle}
                      />
                    </label>
                    <label style={inlineLabelStyle}>
                      <span>To</span>
                      <input
                        type="date"
                        value={toDate}
                        onChange={(event) => {
                          setActivePreset('ALL');
                          setToDate(event.target.value);
                        }}
                        style={compactDateInputStyle}
                      />
                    </label>
                    <div style={presetStripStyle}>
                      {RANGE_PRESETS.map((preset) => (
                        <button
                          key={preset}
                          type="button"
                          style={presetButtonStyle(activePreset === preset)}
                          onClick={() => applyRangePreset(preset)}
                          disabled={busy || !hasDatabase}
                        >
                          {preset === 'ALL' ? 'All' : preset}
                        </button>
                      ))}
                    </div>
                    <button
                      type="button"
                      style={compactButtonStyle}
                      disabled={busy || !hasDatabase || (!loadedTarget && !manualSymbol.trim())}
                      onClick={() => {
                        const ex = loadedTarget?.exchange ?? manualExchange;
                        const sym = loadedTarget?.symbol ?? manualSymbol;
                        void loadDailyRange(ex, sym, { offset: 0, confirmDiscard: true });
                      }}
                    >
                      Load
                    </button>
                  </div>
                  <div style={toolbarGroupStyle}>
                    <button
                      type="button"
                      style={compactButtonStyle}
                      onClick={handleAddRow}
                      disabled={busy || !hasDatabase}
                    >
                      + Add Row
                    </button>
                    <button
                      type="button"
                      style={compactButtonStyle}
                      onClick={handleToggleDeleteSelected}
                      disabled={busy || !hasDatabase || (selectedDates.size === 0 && !focusedCell)}
                    >
                      Delete Selected
                    </button>
                    <button
                      type="button"
                      style={compactButtonStyle}
                      onClick={() => void copySelectedRowsAsTsv()}
                      disabled={mergedRows.length === 0}
                    >
                      Copy TSV
                    </button>
                    <button
                      type="button"
                      style={compactButtonStyle}
                      onClick={() => void handlePasteTsvButton()}
                      disabled={busy || !hasDatabase}
                    >
                      Paste TSV
                    </button>
                    <button
                      type="button"
                      style={compactButtonStyle}
                      disabled={busy || !hasDatabase || !loadedTarget}
                      onClick={() => {
                        setAnomalyPanelOpen((open) => {
                          const next = !open;
                          if (next && !anomalyResult && loadedTarget) {
                            void handleScanDailyAnomalies({
                              spikeThresholdPct: 30,
                              maxCalendarGapDays: 5,
                            });
                          }
                          return next;
                        });
                      }}
                    >
                      Anomalies
                    </button>
                    <button
                      type="button"
                      style={compactButtonStyle}
                      disabled={busy || !hasDatabase || !loadedTarget || dailyTransformTargetDates.length === 0}
                      onClick={() => setTransformModalOpen(true)}
                    >
                      Transform…
                    </button>
                    <button
                      type="button"
                      style={compactButtonStyle}
                      disabled={busy || !hasDatabase}
                      onClick={() => {
                        const exchange = loadedTarget?.exchange ?? manualExchange;
                        const symbol = loadedTarget?.symbol ?? manualSymbol;
                        const toExportRow = (row: StagedQuoteRow): QuoteExportSelectedRow => ({
                          exchange,
                          symbol,
                          date: row.date,
                          displayDate: row.date,
                          displayTime: '',
                          open: row.open,
                          high: row.high,
                          low: row.low,
                          close: row.close,
                          prevClose: row.prevClose,
                          volume: row.volume,
                          openInterest: row.openInterest,
                        });
                        const liveRows = mergedRows.filter((row) => row.rowState !== 'deleted');
                        setExportContext({
                          store: 'daily_raw',
                          exchange,
                          symbol,
                          fromDate,
                          toDate,
                          timezone: 'MARKET',
                          resolvedOffsetMinutes: 0,
                          selectedRows: liveRows
                            .filter((row) => selectedDates.has(row.date))
                            .map(toExportRow),
                          sampleRows: liveRows.slice(0, 6).map(toExportRow),
                        });
                      }}
                    >
                      Export…
                    </button>
                    <label style={followChartLabelStyle} title="Automatically load the active chart symbol when no edits are staged">
                      <input
                        type="checkbox"
                        checked={followChart}
                        onChange={(event) => handleToggleFollowChart(event.target.checked)}
                      />
                      <span>Follow Chart</span>
                    </label>
                  </div>
                </div>

                {/* Optional inline Delete Range bar */}
                {rangeDeleteOpen && loadedTarget ? (
                  <div style={inlinePanelStyle}>
                    <strong style={{ color: 'var(--red-text)', fontSize: 12 }}>
                      Delete Range ({quoteEditorExchangeLabel(loadedTarget.exchange)}:{loadedTarget.symbol})
                    </strong>
                    <input
                      type="date"
                      value={rangeDeleteFrom}
                      onChange={(event) => setRangeDeleteFrom(event.target.value)}
                      style={compactDateInputStyle}
                    />
                    <span style={{ color: 'var(--text-dim)', fontSize: 12 }}>to</span>
                    <input
                      type="date"
                      value={rangeDeleteTo}
                      onChange={(event) => setRangeDeleteTo(event.target.value)}
                      style={compactDateInputStyle}
                    />
                    <button
                      type="button"
                      style={dangerButtonStyle}
                      onClick={() => void handleDeleteRange()}
                      disabled={busy}
                    >
                      Confirm Delete Range
                    </button>
                    <button
                      type="button"
                      style={compactButtonStyle}
                      onClick={() => setRangeDeleteOpen(false)}
                    >
                      Cancel
                    </button>
                  </div>
                ) : null}

                {/* Optional inline TSV Paste Fallback box */}
                {pasteBoxOpen ? (
                  <div style={inlinePasteBoxStyle}>
                    <textarea
                      value={pasteBoxText}
                      onChange={(event) => setPasteBoxText(event.target.value)}
                      placeholder="Paste TSV or CSV lines: YYYY-MM-DD[tab]Open[tab]High[tab]Low[tab]Close[tab]Volume[tab]OI"
                      style={pasteTextareaStyle}
                    />
                    <div style={{ display: 'flex', gap: 6, justifyContent: 'flex-end' }}>
                      <button
                        type="button"
                        style={compactButtonStyle}
                        onClick={() => {
                          setPasteBoxOpen(false);
                          setPasteBoxText('');
                        }}
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        style={primaryButtonStyle}
                        onClick={() => applyPastedTsvText(pasteBoxText)}
                        disabled={!pasteBoxText.trim()}
                      >
                        Stage Pasted Rows
                      </button>
                    </div>
                  </div>
                ) : null}

                {/* Staged Commit Strip */}
                {batchSummary.totalDirty > 0 ? (
                  <div style={dirtyStripStyle}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                      <strong style={{ color: 'var(--yellow-text)' }}>Staged Batch:</strong>
                      <span style={tabularStyle}>
                        {batchSummary.editedCount} edited · {batchSummary.addedCount} added ·{' '}
                        {batchSummary.deletedCount} deleted
                      </span>
                      {batchSummary.invalidCount > 0 ? (
                        <span style={{ color: 'var(--red-text)', fontWeight: 600 }}>
                          ({batchSummary.invalidCount} invalid row{batchSummary.invalidCount === 1 ? '' : 's'} — fix before commit)
                        </span>
                      ) : null}
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                      {batchSummary.invalidCount > 0 ? (
                        <button
                          type="button"
                          style={compactButtonStyle}
                          onClick={() => setBatchState((prev) => stageClampInvalidRows(prev))}
                        >
                          Clamp H/L
                        </button>
                      ) : null}
                      <button
                        type="button"
                        style={compactButtonStyle}
                        disabled={!batchSummary.canUndo}
                        onClick={() => setBatchState((prev) => undoBatchChange(prev))}
                      >
                        Undo
                      </button>
                      <button
                        type="button"
                        style={compactButtonStyle}
                        disabled={!batchSummary.canRedo}
                        onClick={() => setBatchState((prev) => redoBatchChange(prev))}
                      >
                        Redo
                      </button>
                      <button
                        type="button"
                        style={compactButtonStyle}
                        onClick={() => void handleDiscardBatch()}
                      >
                        Discard
                      </button>
                      <button
                        type="button"
                        style={batchSummary.canCommit ? primaryButtonStyle : disabledPrimaryButtonStyle}
                        disabled={busy || !batchSummary.canCommit}
                        onClick={() => void handleCommitBatch()}
                      >
                        Commit Batch
                      </button>
                    </div>
                  </div>
                ) : null}

                {/* Grid Meta / Paging Strip */}
                <div style={gridMetaBarStyle}>
                  <span style={tabularStyle}>
                    {loadedTarget
                      ? `${quoteEditorExchangeLabel(loadedTarget.exchange)}:${loadedTarget.symbol} · Precision: ${decimalCount} dec (scale ${priceScale})`
                      : 'No symbol loaded'}
                  </span>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <span style={tabularStyle}>
                      {totalCount > 0
                        ? `Showing ${pageStartDisplay.toLocaleString()}–${pageEndDisplay.toLocaleString()} of ${totalCount.toLocaleString()}`
                        : `${mergedRows.length} rows`}
                    </span>
                    {totalCount > DEFAULT_PAGE_LIMIT && loadedTarget ? (
                      <>
                        <button
                          type="button"
                          style={miniPageButtonStyle}
                          disabled={busy || pageOffset === 0}
                          onClick={() =>
                            void loadDailyRange(loadedTarget.exchange, loadedTarget.symbol, {
                              offset: Math.max(0, pageOffset - DEFAULT_PAGE_LIMIT),
                              confirmDiscard: true,
                            })
                          }
                        >
                          Prev
                        </button>
                        <button
                          type="button"
                          style={miniPageButtonStyle}
                          disabled={busy || pageOffset + DEFAULT_PAGE_LIMIT >= totalCount}
                          onClick={() =>
                            void loadDailyRange(loadedTarget.exchange, loadedTarget.symbol, {
                              offset: pageOffset + DEFAULT_PAGE_LIMIT,
                              confirmDiscard: true,
                            })
                          }
                        >
                          Next
                        </button>
                      </>
                    ) : null}
                  </div>
                </div>

                {/* Zone 3: Virtualized Inline Spreadsheet Grid */}
                <QuoteAnomalyPanel
                  open={anomalyPanelOpen}
                  loading={anomalyLoading}
                  error={anomalyError}
                  result={anomalyResult}
                  canMutate={!busy && hasDatabase && loadedTarget !== null}
                  onScan={(opts) => void handleScanDailyAnomalies(opts)}
                  onJumpToAnomaly={handleJumpDailyAnomaly}
                  onApplyFix={handleApplyDailyAnomalyFix}
                  onApplyFixAll={handleApplyDailyFixAll}
                  onClose={() => setAnomalyPanelOpen(false)}
                />
                <div
                  ref={gridContainerRef}
                  tabIndex={0}
                  style={tableFrameStyle}
                  onKeyDown={handleGridKeyDown}
                  onPaste={(event) => {
                    if (editingCell) return;
                    const target = event.target as HTMLElement | null;
                    if (
                      target &&
                      (target.tagName === 'INPUT' ||
                        target.tagName === 'TEXTAREA' ||
                        target.tagName === 'SELECT')
                    ) {
                      return;
                    }
                    const text = event.clipboardData?.getData('text/plain');
                    if (text && text.trim()) {
                      event.preventDefault();
                      applyPastedTsvText(text);
                    }
                  }}
                >
                  <div ref={quotesBodyRef} style={quotesBodyStyle} onScroll={handleQuotesScroll}>
                    <div style={dailyGridInnerStyle}>
                      <div style={dailyGridHeaderStyle}>
                        <span style={QUOTE_EDITOR_TABLE_CELL_STYLE}>Date</span>
                        <span style={numHeaderCellStyle}>Open</span>
                        <span style={numHeaderCellStyle}>High</span>
                        <span style={numHeaderCellStyle}>Low</span>
                        <span style={numHeaderCellStyle}>Close</span>
                        <span style={numHeaderCellStyle}>Prev Close</span>
                        <span style={numHeaderCellStyle}>% Chg</span>
                        <span style={numHeaderCellStyle}>Volume</span>
                        <span style={numHeaderCellStyle}>OI</span>
                      </div>

                      {mergedRows.length === 0 ? (
                        <div style={emptyGridStateStyle}>
                          {hasDatabase
                            ? 'Select a symbol on the left rail or click "+ Add Row" to add quotes.'
                            : 'Open a database first.'}
                        </div>
                      ) : (
                        <>
                          {dailyRowWindow.topSpacer > 0 ? (
                            <div aria-hidden="true" style={{ height: dailyRowWindow.topSpacer, flex: '0 0 auto' }} />
                          ) : null}
                          {mergedRows
                            .slice(dailyRowWindow.start, dailyRowWindow.end)
                            .map((row) => {
                              const isSelected = selectedDates.has(row.date);
                              const pct = computePctChange(row.close, row.prevClose);
                              const renderEditableCell = (
                                field: EditableEodField,
                                displayValue: string,
                                isNumeric: boolean,
                              ) => {
                                const isEditing =
                                  editingCell?.date === row.date && editingCell.field === field;
                                const isFocused =
                                  focusedCell?.date === row.date && focusedCell.field === field;
                                const isDirty = row.dirtyFields.includes(field);
                                const isInvalid = row.validation.invalidFields.includes(field);
                                const canEdit =
                                  row.rowState !== 'deleted' &&
                                  (field !== 'date' || row.rowState === 'added');

                                return (
                                  <div
                                    role="gridcell"
                                    style={gridCellStyle({
                                      isNumeric,
                                      isFocused,
                                      isDirty,
                                      isInvalid,
                                      isDeleted: row.rowState === 'deleted',
                                    })}
                                    title={
                                      isInvalid
                                        ? row.validation.errors.join(' ')
                                        : canEdit
                                          ? 'Double-click or press F2 to edit'
                                          : displayValue
                                    }
                                    onClick={(event) => handleRowClick(event, row, field)}
                                    onDoubleClick={() => beginInlineEdit(row, field)}
                                  >
                                    {isEditing ? (
                                      <input
                                        ref={inlineInputRef}
                                        type="text"
                                        value={editingCell.draft}
                                        onChange={(event) =>
                                          setEditingCell((prev) =>
                                            prev ? { ...prev, draft: event.target.value } : null,
                                          )
                                        }
                                        onBlur={() => commitInlineEdit()}
                                        onKeyDown={(event) => {
                                          if (event.key === 'Enter') {
                                            event.preventDefault();
                                            commitInlineEdit(event.shiftKey ? 'up' : 'down');
                                          } else if (event.key === 'Tab') {
                                            event.preventDefault();
                                            commitInlineEdit(event.shiftKey ? 'prev' : 'next');
                                          } else if (event.key === 'Escape') {
                                            event.preventDefault();
                                            inlineCommittedRef.current = true;
                                            setEditingCell(null);
                                            gridContainerRef.current?.focus();
                                          }
                                        }}
                                        style={inlineCellInputStyle(isNumeric)}
                                      />
                                    ) : (
                                      <span style={QUOTE_EDITOR_TABLE_CELL_STYLE}>
                                        {displayValue}
                                      </span>
                                    )}
                                  </div>
                                );
                              };

                              return (
                                <div
                                  key={`${row.rowState}:${row.date}`}
                                  role="row"
                                  style={dailyRowStyle(row.rowState, isSelected, !row.validation.valid)}
                                >
                                  {renderEditableCell('date', row.date, false)}
                                  {renderEditableCell('open', formatPriceByScale(row.open, priceScale), true)}
                                  {renderEditableCell('high', formatPriceByScale(row.high, priceScale), true)}
                                  {renderEditableCell('low', formatPriceByScale(row.low, priceScale), true)}
                                  {renderEditableCell('close', formatPriceByScale(row.close, priceScale), true)}
                                  <div
                                    role="gridcell"
                                    style={readOnlyNumCellStyle}
                                    onClick={(event) => handleRowClick(event, row, 'close')}
                                  >
                                    {formatPriceByScale(row.prevClose, priceScale)}
                                  </div>
                                  <div
                                    role="gridcell"
                                    style={pctCellStyle(pct)}
                                    onClick={(event) => handleRowClick(event, row, 'close')}
                                  >
                                    {formatPctChange(pct)}
                                  </div>
                                  {renderEditableCell('volume', formatIntegerMetric(row.volume), true)}
                                  {renderEditableCell('openInterest', formatIntegerMetric(row.openInterest), true)}
                                </div>
                              );
                            })}
                          {dailyRowWindow.bottomSpacer > 0 ? (
                            <div aria-hidden="true" style={{ height: dailyRowWindow.bottomSpacer, flex: '0 0 auto' }} />
                          ) : null}
                        </>
                      )}
                    </div>
                  </div>
                </div>
              </>
            ) : isPhase2Mode ? (
              <IntradayQuoteWorkbench
                key={mode}
                store={mode}
                target={loadedTarget}
                hasDatabase={hasDatabase}
                busy={busy}
                followChart={followChart}
                navigationTarget={intradayNavTarget}
                onNavigationConsumed={clearIntradayNavTarget}
                onToggleFollowChart={handleToggleFollowChart}
                onBusyChange={setBusy}
                onStatusChange={setStatus}
                onBatchMetaChange={handleIntradayMetaChange}
                registerActions={registerIntradayActions}
                onAfterMutation={handleAfterIntradayMutation}
                confirmDiscard={(message) => confirmation.confirm(message)}
                onOpenExport={(context) => setExportContext(context)}
              />
            ) : (
              /* Preserved All Symbols / Date Tools Mode */
              <div style={dateModeContainerStyle}>
                <div style={toolbarStyle}>
                  <div style={toolbarGroupStyle}>
                    <label style={inlineLabelStyle}>
                      <span>Date</span>
                      <input
                        type="date"
                        value={dateForm.date}
                        onChange={(event) => {
                          const value = event.target.value;
                          setDateForm((prev) => ({ ...prev, date: value }));
                          setSelectedQuoteKey(null);
                          setSelectedQuoteExchange(null);
                          setDateModeSymbol('');
                          setDateDeleteFrom(value);
                          setDateDeleteTo(value);
                        }}
                        style={compactDateInputStyle}
                      />
                    </label>
                    <select
                      value={normalizeQuoteEditorExchangeScope(dateModeExchange) ?? 'ALL'}
                      onChange={(event) => {
                        setDateModeExchange(event.target.value);
                        setSelectedQuoteExchange(null);
                        setSelectedQuoteKey(null);
                        setDateModeQuotes([]);
                        setDateModeSymbol('');
                        setLoadedAllSymbolsDate(null);
                        setLoadedAllSymbolsCount(0);
                        resetQuotesScroll();
                      }}
                      style={railSelectStyle}
                      aria-label="Date mode exchange filter"
                    >
                      {dateModeExchangeOptions.map((option) => (
                        <option key={option.value} value={option.value}>
                          {option.label}
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      style={compactButtonStyle}
                      onClick={() => void loadDateQuotes()}
                      disabled={busy || !hasDatabase}
                    >
                      Load Date
                    </button>
                  </div>
                  <div style={toolbarGroupStyle}>
                    <label style={inlineLabelStyle}>
                      <span>Del From</span>
                      <input
                        type="date"
                        value={dateDeleteFrom}
                        onChange={(event) => setDateDeleteFrom(event.target.value)}
                        style={compactDateInputStyle}
                      />
                    </label>
                    <label style={inlineLabelStyle}>
                      <span>To</span>
                      <input
                        type="date"
                        value={dateDeleteTo}
                        onChange={(event) => setDateDeleteTo(event.target.value)}
                        style={compactDateInputStyle}
                      />
                    </label>
                    <button
                      type="button"
                      style={dangerButtonStyle}
                      onClick={() => void deleteDateQuotes()}
                      disabled={busy || !hasDatabase || !dateDeleteFrom || !dateDeleteTo}
                    >
                      Delete
                    </button>
                  </div>
                </div>

                {/* Single-row quick edit form */}
                <div style={dateEditStripStyle}>
                  <input
                    value={dateModeSymbol}
                    onChange={(event) => setDateModeSymbol(event.target.value)}
                    placeholder="Symbol"
                    style={{ ...compactTextInputStyle, width: 110 }}
                  />
                  <input
                    type="number"
                    step="0.0001"
                    value={dateForm.open}
                    onChange={(event) => setDateForm((prev) => ({ ...prev, open: event.target.value }))}
                    placeholder="Open"
                    style={{ ...compactTextInputStyle, width: 82 }}
                  />
                  <input
                    type="number"
                    step="0.0001"
                    value={dateForm.high}
                    onChange={(event) => setDateForm((prev) => ({ ...prev, high: event.target.value }))}
                    placeholder="High"
                    style={{ ...compactTextInputStyle, width: 82 }}
                  />
                  <input
                    type="number"
                    step="0.0001"
                    value={dateForm.low}
                    onChange={(event) => setDateForm((prev) => ({ ...prev, low: event.target.value }))}
                    placeholder="Low"
                    style={{ ...compactTextInputStyle, width: 82 }}
                  />
                  <input
                    type="number"
                    step="0.0001"
                    value={dateForm.close}
                    onChange={(event) => setDateForm((prev) => ({ ...prev, close: event.target.value }))}
                    placeholder="Close"
                    style={{ ...compactTextInputStyle, width: 82 }}
                  />
                  <input
                    type="number"
                    step="1"
                    min="0"
                    value={dateForm.volume}
                    onChange={(event) => setDateForm((prev) => ({ ...prev, volume: event.target.value }))}
                    placeholder="Volume"
                    style={{ ...compactTextInputStyle, width: 92 }}
                  />
                  <input
                    type="number"
                    step="1"
                    min="0"
                    value={dateForm.openInterest}
                    onChange={(event) =>
                      setDateForm((prev) => ({ ...prev, openInterest: event.target.value }))
                    }
                    placeholder="OI"
                    style={{ ...compactTextInputStyle, width: 78 }}
                  />
                  <button
                    type="button"
                    style={primaryButtonStyle}
                    onClick={() => void saveDateQuote()}
                    disabled={busy || !hasDatabase || !dateModeSymbol.trim()}
                  >
                    Save
                  </button>
                </div>

                <div style={tableFrameStyle}>
                  <div ref={quotesBodyRef} style={quotesBodyStyle} onScroll={handleQuotesScroll}>
                    <div style={dateModeGridInnerStyle(showDateExchangeColumn)}>
                      <div style={dateModeGridHeaderStyle(showDateExchangeColumn)}>
                        <span style={QUOTE_EDITOR_TABLE_CELL_STYLE}>Ticker</span>
                        {showDateExchangeColumn ? (
                          <span style={QUOTE_EDITOR_TABLE_CELL_STYLE}>Exchange</span>
                        ) : null}
                        <span style={QUOTE_EDITOR_TABLE_CELL_STYLE}>Date</span>
                        <span style={numHeaderCellStyle}>Open</span>
                        <span style={numHeaderCellStyle}>High</span>
                        <span style={numHeaderCellStyle}>Low</span>
                        <span style={numHeaderCellStyle}>Close</span>
                        <span style={numHeaderCellStyle}>Prev Close</span>
                        <span style={numHeaderCellStyle}>% Chg</span>
                        <span style={numHeaderCellStyle}>Volume</span>
                        <span style={numHeaderCellStyle}>OI</span>
                      </div>
                      {dateModeQuotes.length === 0 ? (
                        <div style={emptyGridStateStyle}>
                          Choose a date and exchange, then click Load Date.
                        </div>
                      ) : (
                        <>
                          {dateModeRowWindow.topSpacer > 0 ? (
                            <div aria-hidden="true" style={{ height: dateModeRowWindow.topSpacer, flex: '0 0 auto' }} />
                          ) : null}
                          {dateModeQuotes
                            .slice(dateModeRowWindow.start, dateModeRowWindow.end)
                            .map((row) => {
                              const key = quoteRowKey(row);
                              const active = selectedQuoteKey === key;
                              const pct = computePctChange(row.close, row.prevClose ?? null);
                              return (
                                <button
                                  key={key}
                                  type="button"
                                  style={dateModeRowStyle(showDateExchangeColumn, active)}
                                  onClick={() => {
                                    selectDateQuoteRow(row, setSelectedQuoteKey, setDateModeSymbol, setDateForm);
                                    setSelectedQuoteExchange(row.exchange);
                                    setDateDeleteFrom(row.date);
                                    setDateDeleteTo(row.date);
                                  }}
                                >
                                  <span style={QUOTE_EDITOR_TABLE_CELL_STYLE}>{row.symbol}</span>
                                  {showDateExchangeColumn ? (
                                    <span style={QUOTE_EDITOR_TABLE_CELL_STYLE}>
                                      {quoteEditorExchangeLabel(row.exchange)}
                                    </span>
                                  ) : null}
                                  <span style={QUOTE_EDITOR_TABLE_CELL_STYLE}>{row.date}</span>
                                  <span style={numValueCellStyle}>{formatPriceByScale(row.open, 10000)}</span>
                                  <span style={numValueCellStyle}>{formatPriceByScale(row.high, 10000)}</span>
                                  <span style={numValueCellStyle}>{formatPriceByScale(row.low, 10000)}</span>
                                  <span style={numValueCellStyle}>{formatPriceByScale(row.close, 10000)}</span>
                                  <span style={numValueCellStyle}>{formatPriceByScale(row.prevClose, 10000)}</span>
                                  <span style={pctCellStyle(pct)}>{formatPctChange(pct)}</span>
                                  <span style={numValueCellStyle}>{formatIntegerMetric(row.volume)}</span>
                                  <span style={numValueCellStyle}>{formatIntegerMetric(row.openInterest ?? 0)}</span>
                                </button>
                              );
                            })}
                          {dateModeRowWindow.bottomSpacer > 0 ? (
                            <div aria-hidden="true" style={{ height: dateModeRowWindow.bottomSpacer, flex: '0 0 auto' }} />
                          ) : null}
                        </>
                      )}
                    </div>
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      </DialogShell>
    </FloatingWindow>
  );
}

function createEmptyDateForm(date = todayIso()): AllSymbolsFormState {
  return {
    date,
    open: '',
    high: '',
    low: '',
    close: '',
    volume: '0',
    openInterest: '0',
  };
}

function buildDateQuotePayload(
  symbol: string,
  exchange: string,
  form: AllSymbolsFormState,
): QuoteInput {
  const normalizedExchange = normalizeQuoteEditorExchangeScope(exchange);
  if (!normalizedExchange || normalizedExchange === 'ALL') {
    throw new Error('A concrete exchange is required before saving a quote.');
  }
  return {
    symbol: symbol.trim().toUpperCase(),
    exchange: normalizedExchange,
    date: form.date,
    open: Number(form.open),
    high: Number(form.high),
    low: Number(form.low),
    close: Number(form.close),
    volume: Number(form.volume),
    openInterest: form.openInterest.trim() ? Number(form.openInterest) : 0,
  };
}

function quoteRowKey(row: Pick<QuoteRow, 'exchange' | 'symbol' | 'date'>): string {
  return `${row.exchange}:${row.symbol}:${row.date}`;
}

function upsertQuoteRowBySymbol(rows: QuoteRow[], nextRow: QuoteRow): QuoteRow[] {
  const nextKey = `${nextRow.exchange}:${nextRow.symbol}`;
  const merged = rows.filter((row) => `${row.exchange}:${row.symbol}` !== nextKey);
  merged.push(nextRow);
  merged.sort(
    (left, right) =>
      left.exchange.localeCompare(right.exchange) || left.symbol.localeCompare(right.symbol),
  );
  return merged;
}

function selectDateQuoteRow(
  row: QuoteRow,
  setSelectedQuoteKey: Dispatch<SetStateAction<string | null>>,
  setSymbol: Dispatch<SetStateAction<string>>,
  setForm: Dispatch<SetStateAction<AllSymbolsFormState>>,
) {
  setSelectedQuoteKey(quoteRowKey(row));
  setSymbol(row.symbol);
  setForm({
    date: row.date,
    open: String(row.open),
    high: String(row.high),
    low: String(row.low),
    close: String(row.close),
    volume: String(row.volume),
    openInterest: String(row.openInterest ?? 0),
  });
}

function validateDateQuoteForm(form: AllSymbolsFormState): string | null {
  const requiredFields: Array<[keyof AllSymbolsFormState, string]> = [
    ['open', 'Open'],
    ['high', 'High'],
    ['low', 'Low'],
    ['close', 'Close'],
  ];
  for (const [key, label] of requiredFields) {
    if (!form[key].trim()) {
      return `${label} is required before saving a quote.`;
    }
    const value = Number(form[key]);
    if (!Number.isFinite(value) || value <= 0) {
      return `${label} must be greater than zero.`;
    }
  }
  return null;
}

function todayIso(): string {
  return new Date().toISOString().slice(0, 10);
}

function addDaysIso(isoDate: string, days: number): string {
  const parts = isoDate.split('-').map(Number);
  if (parts.length !== 3 || parts.some((n) => !Number.isFinite(n))) {
    return todayIso();
  }
  const date = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2] + days));
  return date.toISOString().slice(0, 10);
}

/* ============================================================================
   Styles — uses strictly generated tokens from src/styles/theme-tokens.generated.css
   ============================================================================ */

const DAILY_GRID_COLUMNS =
  '106px repeat(4, minmax(84px, 1fr)) minmax(84px, 1fr) 74px minmax(88px, 1fr) minmax(76px, 0.9fr)';

const tabularStyle: CSSProperties = {
  fontVariantNumeric: 'tabular-nums',
};

const workbenchRootStyle: CSSProperties = {
  display: 'grid',
  gridTemplateColumns: '268px minmax(0, 1fr)',
  height: '100%',
  minHeight: 0,
  flex: 1,
  overflow: 'hidden',
  background: 'var(--bg)',
};

const symbolRailStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  minWidth: 0,
  minHeight: 0,
  borderRight: '1px solid var(--border)',
  background: 'var(--bg2)',
};

const railControlsStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 6,
  padding: 10,
  borderBottom: '1px solid var(--border)',
};

const railFilterRowStyle: CSSProperties = {
  display: 'grid',
  gridTemplateColumns: '1fr 1fr',
  gap: 6,
};

const railInputStyle: CSSProperties = {
  height: 28,
  minWidth: 0,
  width: '100%',
  border: '1px solid var(--border)',
  borderRadius: 4,
  background: 'var(--control-bg)',
  color: 'var(--text)',
  padding: '0 8px',
  fontSize: 12,
};

const railSelectStyle: CSSProperties = {
  height: 28,
  minWidth: 0,
  border: '1px solid var(--border)',
  borderRadius: 4,
  background: 'var(--control-bg)',
  color: 'var(--text)',
  padding: '0 6px',
  fontSize: 12,
};

const railCheckboxStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 6,
  fontSize: 11.5,
  color: 'var(--text-dim)',
  cursor: 'pointer',
};

const railListHeaderStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  padding: '5px 10px',
  borderBottom: '1px solid var(--border)',
  background: 'var(--bg3)',
  color: 'var(--text-dim)',
  fontSize: 11,
  fontWeight: 600,
  textTransform: 'uppercase',
  letterSpacing: '0.03em',
};

const railListScrollStyle: CSSProperties = {
  flex: 1,
  minHeight: 0,
  overflow: 'auto',
  overscrollBehavior: 'contain',
};

const railEmptyStyle: CSSProperties = {
  padding: 16,
  color: 'var(--text-mute)',
  fontSize: 12,
  textAlign: 'center',
};

function symbolRowStyle(active: boolean, isActive: boolean): CSSProperties {
  return {
    display: 'flex',
    flexDirection: 'column',
    justifyContent: 'center',
    gap: 2,
    width: '100%',
    height: SYMBOL_ROW_HEIGHT,
    flexShrink: 0,
    padding: '0 10px',
    border: 0,
    borderBottom: '1px solid var(--border)',
    background: active ? 'var(--accent-soft)' : 'transparent',
    color: isActive ? 'var(--text)' : 'var(--text-mute)',
    cursor: 'pointer',
    textAlign: 'left',
  };
}

const symbolRowTopStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: 6,
  minWidth: 0,
};

const symbolNameStyle: CSSProperties = {
  fontSize: 12,
  fontWeight: 600,
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
};

const exchangeChipStyle: CSSProperties = {
  fontSize: 10,
  color: 'var(--text-dim)',
  border: '1px solid var(--border)',
  borderRadius: 3,
  padding: '0 4px',
  flexShrink: 0,
};

const symbolRowBottomStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: 6,
  minWidth: 0,
};

const symbolSubtextStyle: CSSProperties = {
  fontSize: 10.5,
  color: 'var(--text-mute)',
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
};

const badgeGroupStyle: CSSProperties = {
  display: 'inline-flex',
  gap: 2,
  flexShrink: 0,
};

function storeBadgeStyle(kind: 'eod' | 'adj' | 'bd' | '1m' | '1s' | 't'): CSSProperties {
  const color =
    kind === 'eod'
      ? 'var(--green-text)'
      : kind === 'adj'
        ? 'var(--accent-text)'
        : kind === 'bd'
          ? 'var(--yellow-text)'
          : 'var(--text-dim)';
  return {
    fontSize: 9.5,
    fontWeight: 600,
    padding: '0 3px',
    borderRadius: 2,
    border: '1px solid var(--border)',
    color,
    background: 'var(--bg3)',
  };
}

const manualJumpStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 6,
  padding: 10,
  borderTop: '1px solid var(--border)',
  background: 'var(--bg3)',
};

const manualJumpLabelStyle: CSSProperties = {
  fontSize: 11,
  fontWeight: 600,
  color: 'var(--text-dim)',
  textTransform: 'uppercase',
  letterSpacing: '0.03em',
};

const manualJumpRowStyle: CSSProperties = {
  display: 'flex',
  gap: 6,
};

const mainAreaStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  minWidth: 0,
  minHeight: 0,
  overflow: 'hidden',
  padding: 10,
  gap: 8,
};

const tabBarStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 4,
  borderBottom: '1px solid var(--border)',
  paddingBottom: 6,
  flexWrap: 'wrap',
};

function storeTabStyle(active: boolean, disabled: boolean): CSSProperties {
  return {
    height: 26,
    padding: '0 10px',
    borderRadius: 4,
    border: active ? '1px solid var(--accent)' : '1px solid var(--border)',
    background: active ? 'var(--accent-soft)' : 'var(--control-bg)',
    color: disabled ? 'var(--text-mute)' : active ? 'var(--accent-text)' : 'var(--text-dim)',
    fontSize: 12,
    fontWeight: active ? 600 : 500,
    cursor: disabled ? 'not-allowed' : 'pointer',
    opacity: disabled ? 0.65 : 1,
    whiteSpace: 'nowrap',
  };
}

const toolbarStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: 8,
  flexWrap: 'wrap',
};

const toolbarGroupStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 6,
  flexWrap: 'wrap',
};

const inlineLabelStyle: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 5,
  fontSize: 11.5,
  color: 'var(--text-dim)',
};

const compactDateInputStyle: CSSProperties = {
  height: 27,
  border: '1px solid var(--border)',
  borderRadius: 4,
  background: 'var(--control-bg)',
  color: 'var(--text)',
  padding: '0 6px',
  fontSize: 12,
};

const compactTextInputStyle: CSSProperties = {
  height: 27,
  border: '1px solid var(--border)',
  borderRadius: 4,
  background: 'var(--control-bg)',
  color: 'var(--text)',
  padding: '0 6px',
  fontSize: 12,
};

const presetStripStyle: CSSProperties = {
  display: 'inline-flex',
  border: '1px solid var(--border)',
  borderRadius: 4,
  overflow: 'hidden',
};

function presetButtonStyle(active: boolean): CSSProperties {
  return {
    height: 25,
    padding: '0 7px',
    border: 0,
    borderRight: '1px solid var(--border)',
    background: active ? 'var(--accent-soft)' : 'var(--control-bg)',
    color: active ? 'var(--accent-text)' : 'var(--text-dim)',
    fontSize: 11,
    fontWeight: active ? 600 : 500,
    cursor: 'pointer',
  };
}

const compactButtonStyle: CSSProperties = {
  height: 27,
  padding: '0 10px',
  border: '1px solid var(--border2)',
  borderRadius: 4,
  background: 'var(--control-bg)',
  color: 'var(--text)',
  fontSize: 12,
  cursor: 'pointer',
  whiteSpace: 'nowrap',
};

const miniPageButtonStyle: CSSProperties = {
  height: 22,
  padding: '0 8px',
  border: '1px solid var(--border)',
  borderRadius: 3,
  background: 'var(--control-bg)',
  color: 'var(--text)',
  fontSize: 11,
  cursor: 'pointer',
};

const primaryButtonStyle: CSSProperties = {
  ...compactButtonStyle,
  borderColor: 'var(--accent)',
  background: 'var(--accent)',
  color: 'var(--accent-contrast)',
  fontWeight: 600,
};

const disabledPrimaryButtonStyle: CSSProperties = {
  ...compactButtonStyle,
  borderColor: 'var(--border)',
  background: 'var(--bg3)',
  color: 'var(--text-mute)',
  cursor: 'not-allowed',
};

const dangerButtonStyle: CSSProperties = {
  ...compactButtonStyle,
  borderColor: 'var(--red-text)',
  color: 'var(--red-text)',
};

const dangerGhostButtonStyle: CSSProperties = {
  ...compactButtonStyle,
  borderColor: 'var(--border)',
  color: 'var(--red-text)',
};

const followChartLabelStyle: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 5,
  fontSize: 11.5,
  color: 'var(--text-dim)',
  cursor: 'pointer',
};

const inlinePanelStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 8,
  flexWrap: 'wrap',
  padding: '6px 10px',
  border: '1px solid var(--border)',
  borderRadius: 4,
  background: 'color-mix(in srgb, var(--red-text) 14%, transparent)',
};

const inlinePasteBoxStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 6,
  padding: 8,
  border: '1px solid var(--border)',
  borderRadius: 4,
  background: 'var(--bg2)',
};

const pasteTextareaStyle: CSSProperties = {
  width: '100%',
  minHeight: 74,
  resize: 'vertical',
  border: '1px solid var(--border)',
  borderRadius: 4,
  background: 'var(--control-bg)',
  color: 'var(--text)',
  padding: 8,
  fontFamily: 'ui-monospace, Consolas, monospace',
  fontSize: 11.5,
};

const dirtyStripStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: 10,
  flexWrap: 'wrap',
  padding: '6px 10px',
  border: '1px solid var(--yellow-text)',
  borderRadius: 4,
  background: 'color-mix(in srgb, var(--yellow-text) 14%, transparent)',
  color: 'var(--text)',
  fontSize: 12,
};

const gridMetaBarStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: 8,
  fontSize: 11.5,
  color: 'var(--text-dim)',
};

const tableFrameStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  flex: 1,
  minHeight: 0,
  minWidth: 0,
  overflow: 'hidden',
  border: '1px solid var(--border)',
  borderRadius: 4,
  background: 'var(--bg2)',
  outline: 'none',
};

const quotesBodyStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  flex: 1,
  minHeight: 0,
  minWidth: 0,
  overflow: 'auto',
  overscrollBehavior: 'contain',
  scrollbarGutter: 'stable',
};

const dailyGridInnerStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  width: '100%',
  minWidth: 820,
};

const dailyGridHeaderStyle: CSSProperties = {
  display: 'grid',
  gridTemplateColumns: DAILY_GRID_COLUMNS,
  gap: 0,
  alignItems: 'center',
  height: QUOTE_HEADER_HEIGHT,
  minHeight: QUOTE_HEADER_HEIGHT,
  padding: '0 8px',
  position: 'sticky',
  top: 0,
  zIndex: 2,
  borderBottom: '1px solid var(--border2)',
  background: 'var(--bg3)',
  color: 'var(--text-dim)',
  fontSize: 11,
  fontWeight: 600,
  textTransform: 'uppercase',
  letterSpacing: '0.03em',
};

const numHeaderCellStyle: CSSProperties = {
  ...QUOTE_EDITOR_TABLE_CELL_STYLE,
  textAlign: 'right',
  paddingRight: 8,
};

function dailyRowStyle(
  rowState: StagedQuoteRow['rowState'],
  isSelected: boolean,
  isInvalid: boolean,
): CSSProperties {
  let background = isSelected ? 'var(--blue-dim)' : 'transparent';
  if (rowState === 'deleted') {
    background = 'color-mix(in srgb, var(--red-text) 14%, transparent)';
  } else if (isInvalid) {
    background = 'color-mix(in srgb, var(--red-text) 14%, transparent)';
  } else if (rowState === 'added') {
    background = isSelected
      ? 'var(--blue-dim)'
      : 'color-mix(in srgb, var(--green-text) 12%, transparent)';
  } else if (rowState === 'edited' && !isSelected) {
    background = 'color-mix(in srgb, var(--yellow-text) 10%, transparent)';
  }

  return {
    display: 'grid',
    gridTemplateColumns: DAILY_GRID_COLUMNS,
    gap: 0,
    alignItems: 'center',
    height: QUOTE_ROW_HEIGHT,
    minHeight: QUOTE_ROW_HEIGHT,
    padding: '0 8px',
    flexShrink: 0,
    borderBottom: '1px solid var(--border)',
    background,
    color: rowState === 'deleted' ? 'var(--text-mute)' : 'var(--text)',
    textDecoration: rowState === 'deleted' ? 'line-through' : undefined,
    fontSize: 12,
    fontVariantNumeric: 'tabular-nums',
  };
}

function gridCellStyle({
  isNumeric,
  isFocused,
  isDirty,
  isInvalid,
  isDeleted,
}: {
  isNumeric: boolean;
  isFocused: boolean;
  isDirty: boolean;
  isInvalid: boolean;
  isDeleted: boolean;
}): CSSProperties {
  return {
    ...QUOTE_EDITOR_TABLE_CELL_STYLE,
    display: 'flex',
    alignItems: 'center',
    justifyContent: isNumeric ? 'flex-end' : 'flex-start',
    height: '100%',
    padding: isNumeric ? '0 8px 0 4px' : '0 4px',
    background: isInvalid
      ? 'color-mix(in srgb, var(--red-text) 20%, transparent)'
      : isDirty && !isDeleted
        ? 'color-mix(in srgb, var(--yellow-text) 18%, transparent)'
        : 'transparent',
    outline: isFocused ? '1px solid var(--focus-ring)' : 'none',
    outlineOffset: -1,
    cursor: isDeleted ? 'default' : 'cell',
  };
}

function inlineCellInputStyle(isNumeric: boolean): CSSProperties {
  return {
    width: '100%',
    height: 24,
    padding: '0 4px',
    border: '1px solid var(--focus-ring)',
    borderRadius: 2,
    background: 'var(--control-bg)',
    color: 'var(--text)',
    textAlign: isNumeric ? 'right' : 'left',
    fontSize: 12,
    fontVariantNumeric: 'tabular-nums',
    outline: 'none',
  };
}

const readOnlyNumCellStyle: CSSProperties = {
  ...QUOTE_EDITOR_TABLE_CELL_STYLE,
  textAlign: 'right',
  paddingRight: 8,
  color: 'var(--text-dim)',
  fontVariantNumeric: 'tabular-nums',
};

const numValueCellStyle: CSSProperties = {
  ...QUOTE_EDITOR_TABLE_CELL_STYLE,
  textAlign: 'right',
  paddingRight: 8,
  fontVariantNumeric: 'tabular-nums',
};

function pctCellStyle(pct: number | null): CSSProperties {
  return {
    ...QUOTE_EDITOR_TABLE_CELL_STYLE,
    textAlign: 'right',
    paddingRight: 8,
    fontVariantNumeric: 'tabular-nums',
    color:
      pct == null
        ? 'var(--text-mute)'
        : pct > 0
          ? 'var(--green-text)'
          : pct < 0
            ? 'var(--red-text)'
            : 'var(--text-dim)',
  };
}

const emptyGridStateStyle: CSSProperties = {
  padding: 28,
  textAlign: 'center',
  color: 'var(--text-mute)',
  fontSize: 12.5,
};

const footerStatusStyle: CSSProperties = {
  minWidth: 0,
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
  fontSize: 12,
  color: 'var(--text-dim)',
  fontVariantNumeric: 'tabular-nums',
};

const dateModeContainerStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  flex: 1,
  minHeight: 0,
  gap: 8,
};

const dateEditStripStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 6,
  flexWrap: 'wrap',
  padding: '6px 8px',
  border: '1px solid var(--border)',
  borderRadius: 4,
  background: 'var(--bg2)',
};

function dateModeGridInnerStyle(showExchange: boolean): CSSProperties {
  return {
    display: 'flex',
    flexDirection: 'column',
    width: '100%',
    minWidth: showExchange ? 960 : 880,
  };
}

function dateModeColumns(showExchange: boolean): string {
  return showExchange
    ? 'minmax(110px, 1.1fr) 82px 96px repeat(4, minmax(74px, 1fr)) minmax(74px, 1fr) 72px minmax(82px, 1fr) minmax(70px, 0.8fr)'
    : 'minmax(120px, 1.2fr) 96px repeat(4, minmax(74px, 1fr)) minmax(74px, 1fr) 72px minmax(82px, 1fr) minmax(70px, 0.8fr)';
}

function dateModeGridHeaderStyle(showExchange: boolean): CSSProperties {
  return {
    display: 'grid',
    gridTemplateColumns: dateModeColumns(showExchange),
    gap: 0,
    alignItems: 'center',
    height: QUOTE_HEADER_HEIGHT,
    minHeight: QUOTE_HEADER_HEIGHT,
    padding: '0 8px',
    position: 'sticky',
    top: 0,
    zIndex: 2,
    borderBottom: '1px solid var(--border2)',
    background: 'var(--bg3)',
    color: 'var(--text-dim)',
    fontSize: 11,
    fontWeight: 600,
    textTransform: 'uppercase',
    letterSpacing: '0.03em',
  };
}

function dateModeRowStyle(showExchange: boolean, active: boolean): CSSProperties {
  return {
    display: 'grid',
    gridTemplateColumns: dateModeColumns(showExchange),
    gap: 0,
    alignItems: 'center',
    width: '100%',
    height: QUOTE_ROW_HEIGHT,
    minHeight: QUOTE_ROW_HEIGHT,
    padding: '0 8px',
    flexShrink: 0,
    border: 0,
    borderBottom: '1px solid var(--border)',
    background: active ? 'var(--blue-dim)' : 'transparent',
    color: 'var(--text)',
    fontSize: 12,
    textAlign: 'left',
    cursor: 'pointer',
    fontVariantNumeric: 'tabular-nums',
  };
}
