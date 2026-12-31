import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
} from 'react';
import {
  getDesktopApi,
  type EodQuoteRow,
  type IntradayQuoteRow,
  type IntradayQuoteStoreKind,
  type QuoteAnomalyItem,
  type QuoteExportSelectedRow,
  type QuoteStoreKind,
  type QuoteTimezone,
  type ScanQuoteAnomaliesResult,
} from '@/platform';
import { getSidebarListWindow } from '@/features/watchlists/sidebarListWindow';
import {
  QUOTE_EDITOR_TABLE_CELL_STYLE,
  quoteEditorExchangeLabel,
} from './quoteEditorExchangeScope';
import {
  computeDateRangeForPreset,
  computePctChange,
  decimalsFromScale,
  formatIntegerMetric,
  formatPctChange,
  formatPriceByScale,
  type DateRangePreset,
} from './quoteEditorGridModel';
import {
  BAR_FLAG_BUILT_FROM_TICKS,
  BAR_FLAG_IMPORTED,
  BAR_FLAG_MANUAL,
  BAR_FLAG_SPIKE_FILTERED,
  MICROS_PER_MINUTE,
  MICROS_PER_SECOND,
  QUOTE_TIMEZONE_OFFSET_OPTIONS,
  addDaysIsoDate,
  buildIntradayBatchMutationRequest,
  createIntradayBatchState,
  discardIntradayBatchChanges,
  formatIntradayDisplayTimestamp,
  formatSizeByScale,
  formatUtcOffsetLabel,
  formatUtcUsToDisplayParts,
  getEditableFieldsForStore,
  getIntradayBatchSummary,
  getMergedStagedIntradayRows,
  redoIntradayBatchChange,
  serializeIntradayRowsToTsv,
  stageIntradayAddRow,
  stageIntradayCellEdit,
  stageIntradayClampKeys,
  stageIntradayInterpolateKeys,
  stageIntradayScaleKeys,
  stageIntradayToggleDeleteKeys,
  undoIntradayBatchChange,
  utcMidnightUsFromIsoDate,
  type EditableIntradayField,
  type IntradayBatchState,
  type StagedIntradayRow,
} from './intradayQuoteBatchStore';
import { nextTimeJumpStep, type TimeJumpPages } from './quoteEditorNavigation';
import { QuoteAnomalyPanel } from '@/components/QuoteAnomalyPanel';
import {
  QuoteTransformModal,
  type QuoteTransformAction,
  type QuoteTransformSampleRow,
} from '@/components/QuoteTransformModal';

const ROW_HEIGHT = 30;
const HEADER_HEIGHT = 32;
const PAGE_LIMIT = 2000;
const RANGE_PRESETS: readonly DateRangePreset[] = ['1M', '3M', '1Y', '5Y', 'ALL'];

type TimezoneMode = 'MARKET' | 'UTC' | 'LOCAL' | 'OFFSET';

interface IntradayCellRef {
  rowKey: string;
  field: EditableIntradayField;
}

interface IntradayInlineEditState extends IntradayCellRef {
  draft: string;
}

export interface IntradayExportTriggerContext {
  store: QuoteStoreKind;
  exchange: string;
  symbol: string;
  fromDate: string;
  toDate: string;
  timezone: QuoteTimezone;
  resolvedOffsetMinutes: number;
  selectedRows: QuoteExportSelectedRow[];
  sampleRows: QuoteExportSelectedRow[];
}

export interface IntradayQuoteWorkbenchProps {
  store: Exclude<QuoteStoreKind, 'daily_raw'>;
  target: { symbol: string; exchange: string } | null;
  hasDatabase: boolean;
  busy: boolean;
  followChart: boolean;
  onToggleFollowChart: (checked: boolean) => void;
  onBusyChange: (busy: boolean) => void;
  onStatusChange: (status: string) => void;
  onBatchMetaChange: (meta: {
    dirtyCount: number;
    canCommit: boolean;
    liveFeedBlocked: boolean;
    summaryText: string;
  }) => void;
  registerActions: (
    actions: {
      commit: () => Promise<void>;
      discard: () => Promise<void>;
      reload: () => Promise<void>;
    } | null,
  ) => void;
  onAfterMutation: (symbol: string, exchange: string) => Promise<void>;
  confirmDiscard: (message: string) => Promise<boolean>;
  onOpenExport?: (context: IntradayExportTriggerContext) => void;
  navigationTarget?: { date?: string; timestampUs?: number; requestId: number } | null;
  onNavigationConsumed?: () => void;
}

interface PendingJump {
  rowKey?: string;
  date?: string;
  timestampUs?: number;
  /** Set while the page of a time is being looked for. */
  pages?: TimeJumpPages;
}

function storeLabel(store: Exclude<QuoteStoreKind, 'daily_raw'>): string {
  switch (store) {
    case 'daily_adj':
      return 'Daily Adjusted';
    case 'broker_daily':
      return 'Broker Daily';
    case 'bars_1m':
      return '1-Min Bars';
    case 'bars_1s':
      return '1-Sec Bars';
    case 'ticks':
      return 'Ticks';
  }
}

function todayIsoUtc(): string {
  const now = new Date();
  return `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}-${String(now.getUTCDate()).padStart(2, '0')}`;
}

export function IntradayQuoteWorkbench({
  store,
  target,
  hasDatabase,
  busy,
  followChart,
  onToggleFollowChart,
  onBusyChange,
  onStatusChange,
  onBatchMetaChange,
  registerActions,
  onAfterMutation,
  confirmDiscard,
  onOpenExport,
  navigationTarget,
  onNavigationConsumed,
}: IntradayQuoteWorkbenchProps) {
  const api = getDesktopApi();
  const isAdjusted = store === 'daily_adj';
  const intradayStore: IntradayQuoteStoreKind = isAdjusted ? 'bars_1m' : store;
  const usesPartition =
    store === 'bars_1m' || store === 'bars_1s' || store === 'ticks';

  // Common filters & pagination
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [activePreset, setActivePreset] = useState<DateRangePreset>('ALL');
  const [pageOffset, setPageOffset] = useState(0);
  const [totalCount, setTotalCount] = useState(0);
  const [priceScale, setPriceScale] = useState(10000);
  const [sizeScale, setSizeScale] = useState(1);

  // Adjusted RO state
  const [adjRows, setAdjRows] = useState<EodQuoteRow[]>([]);

  // Intraday state
  const [partition, setPartition] = useState('');
  const [availablePartitions, setAvailablePartitions] = useState<string[]>([]);
  const [activePartition, setActivePartition] = useState<string | null>(null);
  const [timezoneMode, setTimezoneMode] = useState<TimezoneMode>('MARKET');
  const [customOffsetMinutes, setCustomOffsetMinutes] = useState(330);
  const [resolvedOffsetMinutes, setResolvedOffsetMinutes] = useState(0);
  const [overwriteManualBars, setOverwriteManualBars] = useState(false);
  const [liveFeedActive, setLiveFeedActive] = useState(false);
  const [liveFeedReason, setLiveFeedReason] = useState<string | null>(null);
  const [brokerOwnerName, setBrokerOwnerName] = useState<string | null>(null);

  const [batchState, setBatchState] = useState<IntradayBatchState>(() =>
    createIntradayBatchState(intradayStore, []),
  );
  const [selectedKeys, setSelectedKeys] = useState<Set<string>>(() => new Set());
  const [anchorKey, setAnchorKey] = useState<string | null>(null);
  const [focusedCell, setFocusedCell] = useState<IntradayCellRef | null>(null);
  const [editingCell, setEditingCell] = useState<IntradayInlineEditState | null>(null);
  const [anomalyPanelOpen, setAnomalyPanelOpen] = useState(false);
  const [anomalyLoading, setAnomalyLoading] = useState(false);
  const [anomalyError, setAnomalyError] = useState<string | null>(null);
  const [anomalyResult, setAnomalyResult] = useState<ScanQuoteAnomaliesResult | null>(null);
  const [transformModalOpen, setTransformModalOpen] = useState(false);
  const pendingJumpRef = useRef<PendingJump | null>(null);
  // Only the newest load may fill the grid; a jump waits until that load has.
  const loadSeqRef = useRef(0);
  const [loadedSeq, setLoadedSeq] = useState(0);
  // What the rows on screen were asked for. Prev, Next and Refresh ask for the same again.
  const loadedQueryRef = useRef<{ from: string; to: string; partition: string } | null>(null);
  const jumpLoadTargetRef = useRef<string | null>(null);
  const consumedNavReqRef = useRef<number | null>(null);

  const bodyRef = useRef<HTMLDivElement | null>(null);
  const gridRef = useRef<HTMLDivElement | null>(null);
  const inlineInputRef = useRef<HTMLInputElement | null>(null);
  const inlineSelectRef = useRef<HTMLSelectElement | null>(null);
  const inlineCommittedRef = useRef(false);
  const scrollRafRef = useRef<number | null>(null);
  const synthSeqRef = useRef(1);
  const [scrollState, setScrollState] = useState({ top: 0, height: 480 });

  const mergedRows = useMemo(
    () => getMergedStagedIntradayRows(batchState),
    [batchState],
  );
  const summary = useMemo(
    () => getIntradayBatchSummary(batchState),
    [batchState],
  );
  const decimalCount = useMemo(() => decimalsFromScale(priceScale), [priceScale]);

  const effectiveTimezone: QuoteTimezone = useMemo(
    () =>
      timezoneMode === 'OFFSET'
        ? { offsetMinutes: customOffsetMinutes }
        : timezoneMode,
    [customOffsetMinutes, timezoneMode],
  );

  const sizeDecimals = useMemo(() => decimalsFromScale(sizeScale), [sizeScale]);

  const rowCount = isAdjusted ? adjRows.length : mergedRows.length;
  const rowWindow = getSidebarListWindow(
    rowCount,
    scrollState.top,
    scrollState.height,
    ROW_HEIGHT,
    HEADER_HEIGHT,
  );

  const resetScroll = () => {
    if (bodyRef.current) {
      bodyRef.current.scrollTop = 0;
    }
    setScrollState((prev) => ({ ...prev, top: 0 }));
  };

  useEffect(() => {
    const measure = () => {
      const el = bodyRef.current;
      if (!el) return;
      const nextHeight = el.clientHeight || 480;
      setScrollState((prev) =>
        prev.height === nextHeight && prev.top === el.scrollTop
          ? prev
          : { top: el.scrollTop, height: nextHeight },
      );
    };
    measure();
    const observer =
      typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : null;
    if (bodyRef.current) observer?.observe(bodyRef.current);
    window.addEventListener('resize', measure);
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, []);

  useEffect(() => {
    if (editingCell) {
      inlineCommittedRef.current = false;
      if (editingCell.field === 'side' && inlineSelectRef.current) {
        inlineSelectRef.current.focus();
      } else if (inlineInputRef.current) {
        inlineInputRef.current.focus();
        inlineInputRef.current.select();
      }
    }
    // Not on `editingCell` itself: it holds the text, and selecting the text after every
    // character would leave only the last one.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editingCell?.rowKey, editingCell?.field]);

  const handleScroll = () => {
    if (scrollRafRef.current !== null) return;
    scrollRafRef.current = window.requestAnimationFrame(() => {
      scrollRafRef.current = null;
      const el = bodyRef.current;
      if (!el) return;
      const nextTop = el.scrollTop;
      const nextHeight = el.clientHeight || 480;
      const nextRow = Math.floor(Math.max(0, nextTop - HEADER_HEIGHT) / ROW_HEIGHT);
      setScrollState((prev) => {
        const curRow = Math.floor(Math.max(0, prev.top - HEADER_HEIGHT) / ROW_HEIGHT);
        if (curRow === nextRow && prev.height === nextHeight) return prev;
        return { top: nextTop, height: nextHeight };
      });
    });
  };

  const loadData = useCallback(
    async (opts?: {
      offset?: number;
      partition?: string;
      from?: string;
      to?: string;
      timezone?: QuoteTimezone;
      confirmUnsaved?: boolean;
      /** Another page, or the same rows again: ask for what is on screen, not for what the boxes say. */
      sameQuery?: boolean;
    }) => {
      if (!api || !hasDatabase || !target) {
        return;
      }
      if (!isAdjusted && opts?.confirmUnsaved && summary.totalDirty > 0) {
        const ok = await confirmDiscard(
          `Discard ${summary.totalDirty} unsaved staged change(s) and reload ${storeLabel(store)}?`,
        );
        if (!ok) return;
      }
      const nextOffset = opts?.offset ?? 0;
      const base =
        (opts?.sameQuery ? loadedQueryRef.current : null) ?? { from: fromDate, to: toDate, partition };
      const nextFrom = opts?.from !== undefined ? opts.from : base.from;
      const nextTo = opts?.to !== undefined ? opts.to : base.to;
      const nextPartition = opts?.partition !== undefined ? opts.partition : base.partition;
      const nextTz = opts?.timezone ?? effectiveTimezone;
      const loadSeq = ++loadSeqRef.current;
      const showLoadedQuery = (loadedPartition: string) => {
        loadedQueryRef.current = { from: nextFrom, to: nextTo, partition: loadedPartition };
        setFromDate(nextFrom);
        setToDate(nextTo);
        setPartition(loadedPartition);
        setLoadedSeq(loadSeq);
      };

      setEditingCell(null);
      onBusyChange(true);
      onStatusChange(
        `Loading ${storeLabel(store)} for ${quoteEditorExchangeLabel(target.exchange)}:${target.symbol}...`,
      );
      try {
        if (isAdjusted) {
          if (typeof api.listQuotesRange !== 'function') {
            throw new Error('listQuotesRange bridge is unavailable in this build.');
          }
          const page = await api.listQuotesRange({
            exchange: target.exchange,
            symbol: target.symbol,
            fromDate: nextFrom.trim() || undefined,
            toDate: nextTo.trim() || undefined,
            offset: nextOffset,
            limit: PAGE_LIMIT,
            includeAdjustedDiff: true,
          });
          if (loadSeq !== loadSeqRef.current) return;
          showLoadedQuery('');
          setAdjRows(page.rows);
          setTotalCount(page.totalCount);
          setPageOffset(page.offset);
          setPriceScale(page.priceScale > 0 ? page.priceScale : 10000);
          setSizeScale(page.sizeScale > 0 ? page.sizeScale : 1);
          setLiveFeedActive(false);
          setLiveFeedReason(null);
          resetScroll();
          onStatusChange(
            page.totalCount === 0
              ? `No Daily Adjusted rows for ${quoteEditorExchangeLabel(target.exchange)}:${target.symbol}.`
              : `Loaded ${page.rows.length} of ${page.totalCount.toLocaleString()} Daily Adjusted row(s).`,
          );
          return;
        }

        if (typeof api.listIntradayQuotesRange !== 'function') {
          throw new Error('listIntradayQuotesRange bridge is unavailable in this build.');
        }
        const page = await api.listIntradayQuotesRange({
          exchange: target.exchange,
          symbol: target.symbol,
          store: intradayStore,
          partition: usesPartition && nextPartition.trim() ? nextPartition.trim() : null,
          fromDate: nextFrom.trim() || null,
          toDate: nextTo.trim() || null,
          timezone: nextTz,
          offset: nextOffset,
          limit: PAGE_LIMIT,
        });
        if (loadSeq !== loadSeqRef.current) return;
        showLoadedQuery(usesPartition ? nextPartition.trim() || page.activePartition || '' : '');
        setBatchState(createIntradayBatchState(intradayStore, page.rows));
        setTotalCount(page.totalCount);
        setPageOffset(page.offset);
        setPriceScale(page.priceScale > 0 ? page.priceScale : 100000000);
        setSizeScale(page.sizeScale > 0 ? page.sizeScale : 1);
        setAvailablePartitions(page.availablePartitions ?? []);
        setActivePartition(page.activePartition ?? null);
        setResolvedOffsetMinutes(page.resolvedUtcOffsetMinutes ?? 0);
        setLiveFeedActive(Boolean(page.liveFeedActive));
        setLiveFeedReason(page.liveFeedReason ?? null);
        setBrokerOwnerName(page.brokerOwnerName ?? null);
        setSelectedKeys(new Set());
        setAnchorKey(null);
        setFocusedCell(null);
        resetScroll();
        onStatusChange(
          page.liveFeedActive
            ? `${storeLabel(store)} opened read-only: ${page.liveFeedReason ?? 'LIVE_FEED_ACTIVE'}`
            : page.totalCount === 0
              ? `No ${storeLabel(store)} rows for ${quoteEditorExchangeLabel(target.exchange)}:${target.symbol}.`
              : `Loaded ${page.rows.length} of ${page.totalCount.toLocaleString()} ${storeLabel(store)} row(s).`,
        );
      } catch (error) {
        if (loadSeq !== loadSeqRef.current) return;
        pendingJumpRef.current = null;
        onStatusChange(error instanceof Error ? error.message : `Could not load ${storeLabel(store)}.`);
      } finally {
        if (loadSeq === loadSeqRef.current) onBusyChange(false);
      }
    },
    [
      api,
      confirmDiscard,
      effectiveTimezone,
      fromDate,
      hasDatabase,
      intradayStore,
      isAdjusted,
      onBusyChange,
      onStatusChange,
      partition,
      store,
      summary.totalDirty,
      target,
      toDate,
      usesPartition,
    ],
  );

  const scrollRowIndexIntoView = useCallback((idx: number) => {
    if (idx < 0) return;
    const el = bodyRef.current;
    if (el) {
      const viewHeight = el.clientHeight || 480;
      const nextTop = Math.max(0, idx * ROW_HEIGHT - Math.floor(viewHeight / 2) + ROW_HEIGHT);
      el.scrollTop = nextTop;
      setScrollState({ top: nextTop, height: viewHeight });
    }
  }, []);

  const focusRowAt = useCallback(
    (idx: number) => {
      const row = mergedRows[idx];
      setSelectedKeys(new Set([row.rowKey]));
      setAnchorKey(row.rowKey);
      const fields = getEditableFieldsForStore(intradayStore, row.isNew);
      setFocusedCell({ rowKey: row.rowKey, field: fields[fields.length - 1] ?? fields[0] });
      scrollRowIndexIntoView(idx);
    },
    [intradayStore, mergedRows, scrollRowIndexIntoView],
  );

  /** Goes to the row itself when it is loaded. A time that has no row of its own is looked for by the jump. */
  const tryScrollToTarget = useCallback(
    (spec: PendingJump) => {
      if (isAdjusted) {
        const idx = spec.date
          ? adjRows.findIndex((row) => row.date === spec.date)
          : -1;
        if (idx < 0) return false;
        setSelectedKeys(new Set([adjRows[idx].date]));
        scrollRowIndexIntoView(idx);
        return true;
      }
      let idx = spec.rowKey ? mergedRows.findIndex((row) => row.rowKey === spec.rowKey) : -1;
      if (idx < 0 && spec.date && spec.timestampUs === undefined) {
        idx = mergedRows.findIndex((row) => row.displayDate === spec.date);
      }
      if (idx < 0) return false;
      focusRowAt(idx);
      return true;
    },
    [adjRows, focusRowAt, isAdjusted, mergedRows, scrollRowIndexIntoView],
  );

  /** Loads the days around a date and leaves the jump for the effect below. */
  const loadAroundJump = useCallback(
    (jump: PendingJump) => {
      pendingJumpRef.current = jump;
      if (!jump.date) return false;
      const days = isAdjusted || store === 'broker_daily' ? 30 : 1;
      setActivePreset('ALL');
      void loadData({
        from: addDaysIsoDate(jump.date, -days),
        to: addDaysIsoDate(jump.date, days),
        partition: '',
        offset: 0,
      });
      return true;
    },
    [isAdjusted, loadData, store],
  );

  // Reset anomaly results when target changes
  useEffect(() => {
    setAnomalyResult(null);
    setAnomalyError(null);
  }, [target?.exchange, target?.symbol, store]);

  // Apply external chart-to-editor navigation target
  useEffect(() => {
    if (!navigationTarget || !target || !hasDatabase) {
      return;
    }
    if (consumedNavReqRef.current === navigationTarget.requestId) {
      return;
    }
    consumedNavReqRef.current = navigationTarget.requestId;
    if (loadAroundJump({ date: navigationTarget.date, timestampUs: navigationTarget.timestampUs })) {
      jumpLoadTargetRef.current = `${target.exchange}:${target.symbol}`;
    }
    onNavigationConsumed?.();
  }, [hasDatabase, loadAroundJump, navigationTarget, onNavigationConsumed, target]);

  // Fulfil a pending jump once the rows it asked for are there
  useEffect(() => {
    const spec = pendingJumpRef.current;
    if (!spec || busy || !target || loadedSeq !== loadSeqRef.current) {
      return;
    }
    if (tryScrollToTarget(spec)) {
      pendingJumpRef.current = null;
      return;
    }
    if (!isAdjusted && spec.timestampUs !== undefined) {
      const step = nextTimeJumpStep({
        rows: mergedRows,
        pageOffset,
        totalCount,
        pageLimit: PAGE_LIMIT,
        targetUs: spec.timestampUs,
        pages: spec.pages,
      });
      if (step.kind === 'page') {
        spec.pages = step.pages;
        void loadData({ offset: step.offset, sameQuery: true });
        return;
      }
      if (step.kind === 'row') {
        pendingJumpRef.current = null;
        focusRowAt(step.index);
        return;
      }
    }
    pendingJumpRef.current = null;
    onStatusChange(
      `No ${storeLabel(store)} row for ${spec.date ?? 'that bar'} in ${quoteEditorExchangeLabel(target.exchange)}:${target.symbol}.`,
    );
  }, [
    busy,
    focusRowAt,
    isAdjusted,
    loadData,
    loadedSeq,
    mergedRows,
    onStatusChange,
    pageOffset,
    store,
    target,
    totalCount,
    tryScrollToTarget,
  ]);

  const handleScanAnomalies = useCallback(
    async (options: { spikeThresholdPct: number; maxCalendarGapDays: number }) => {
      if (!api || !target) {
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
          store,
          exchange: target.exchange,
          symbol: target.symbol,
          fromDate: fromDate.trim() || null,
          toDate: toDate.trim() || null,
          timezone: isAdjusted || store === 'broker_daily' ? 'MARKET' : effectiveTimezone,
          spikeThresholdPct: options.spikeThresholdPct,
          maxCalendarGapDays: options.maxCalendarGapDays,
          limit: 500,
        });
        setAnomalyResult(result);
        onStatusChange(
          `Scanned ${result.scannedRows.toLocaleString()} row(s): ${result.errorCount} error(s), ${result.warningCount} warning(s).`,
        );
      } catch (error) {
        setAnomalyError(error instanceof Error ? error.message : 'Anomaly scan failed.');
      } finally {
        setAnomalyLoading(false);
      }
    },
    [api, effectiveTimezone, fromDate, isAdjusted, onStatusChange, store, target, toDate],
  );

  const handleJumpAnomaly = useCallback(
    (item: QuoteAnomalyItem) => {
      const spec = {
        rowKey: item.rowKey,
        date: item.date,
        timestampUs: item.timestampUs,
      };
      if (tryScrollToTarget(spec)) {
        onStatusChange(`Jumped to ${item.date}${item.time ? ` ${item.time}` : ''} (${item.kind}).`);
        return;
      }
      loadAroundJump(spec);
    },
    [loadAroundJump, onStatusChange, tryScrollToTarget],
  );

  const handleApplyAnomalyFix = useCallback(
    (item: QuoteAnomalyItem) => {
      if (isAdjusted || liveFeedActive || !item.suggestedFix) return;
      if (!mergedRows.some((row) => row.rowKey === item.rowKey)) {
        handleJumpAnomaly(item);
        onStatusChange(`Loaded ${item.date}; click ${item.suggestedFix} again to stage fix.`);
        return;
      }
      if (item.suggestedFix === 'CLAMP_HL') {
        setBatchState((prev) => stageIntradayClampKeys(prev, [item.rowKey]));
      } else if (item.suggestedFix === 'INTERPOLATE') {
        setBatchState((prev) => stageIntradayInterpolateKeys(prev, [item.rowKey], priceScale));
      } else {
        setBatchState((prev) => stageIntradayToggleDeleteKeys(prev, [item.rowKey]));
      }
      void tryScrollToTarget({ rowKey: item.rowKey, date: item.date, timestampUs: item.timestampUs });
      onStatusChange(`Staged ${item.suggestedFix} for ${item.date}${item.time ? ` ${item.time}` : ''}.`);
    },
    [handleJumpAnomaly, isAdjusted, liveFeedActive, mergedRows, onStatusChange, priceScale, tryScrollToTarget],
  );

  const handleApplyAnomalyFixAll = useCallback(
    (kind: 'CLAMP_HL' | 'DELETE_ZERO_VOL') => {
      if (isAdjusted || liveFeedActive || !anomalyResult) return;
      const loadedKeys = new Set(mergedRows.map((row) => row.rowKey));
      const keys = anomalyResult.items
        .filter((item) =>
          kind === 'CLAMP_HL' ? item.kind === 'OHLC_BOUNDS' : item.kind === 'ZERO_VOL_FLAT',
        )
        .map((item) => item.rowKey)
        .filter((key) => loadedKeys.has(key));
      if (keys.length === 0) {
        onStatusChange('No matching anomaly rows are currently loaded on this page.');
        return;
      }
      if (kind === 'CLAMP_HL') {
        setBatchState((prev) => stageIntradayClampKeys(prev, keys));
        onStatusChange(`Staged H/L clamp for ${keys.length} row(s).`);
      } else {
        setBatchState((prev) => stageIntradayToggleDeleteKeys(prev, keys));
        onStatusChange(`Staged delete toggle for ${keys.length} zero-volume flat row(s).`);
      }
    },
    [anomalyResult, isAdjusted, liveFeedActive, mergedRows, onStatusChange],
  );

  const transformTargetKeys = useMemo(() => {
    if (isAdjusted) return [];
    const active = mergedRows.filter((row) => row.rowState !== 'deleted');
    if (selectedKeys.size > 0) {
      return active.filter((row) => selectedKeys.has(row.rowKey)).map((row) => row.rowKey);
    }
    return active.map((row) => row.rowKey);
  }, [isAdjusted, mergedRows, selectedKeys]);

  const transformSampleRows = useMemo<QuoteTransformSampleRow[]>(() => {
    const keySet = new Set(transformTargetKeys);
    return mergedRows
      .filter((row) => row.rowState !== 'deleted' && keySet.has(row.rowKey))
      .slice(0, 5)
      .map((row) => ({
        label: row.displayTime ? `${row.displayDate} ${row.displayTime}` : row.displayDate,
        open: row.open ?? undefined,
        high: row.high ?? undefined,
        low: row.low ?? undefined,
        close: row.close ?? undefined,
        price: row.price ?? undefined,
        volume: row.volume ?? undefined,
        size: row.size ?? undefined,
      }));
  }, [mergedRows, transformTargetKeys]);

  const handleApplyTransform = useCallback(
    (action: QuoteTransformAction) => {
      if (isAdjusted || liveFeedActive || transformTargetKeys.length === 0) return;
      if (action.type === 'scale') {
        setBatchState((prev) =>
          stageIntradayScaleKeys(prev, transformTargetKeys, {
            priceFactor: action.priceFactor,
            scaleVolume: action.scaleVolume,
            priceScale,
            sizeScale,
          }),
        );
        onStatusChange(`Staged scale (×${action.priceFactor}) for ${transformTargetKeys.length} row(s).`);
      } else if (action.type === 'clamp') {
        setBatchState((prev) => stageIntradayClampKeys(prev, transformTargetKeys));
        onStatusChange(`Staged H/L clamp for ${transformTargetKeys.length} row(s).`);
      } else if (action.type === 'interpolate') {
        setBatchState((prev) => stageIntradayInterpolateKeys(prev, transformTargetKeys, priceScale));
        onStatusChange(`Staged interpolation for ${transformTargetKeys.length} row(s).`);
      } else {
        setBatchState((prev) => stageIntradayToggleDeleteKeys(prev, transformTargetKeys));
        onStatusChange(`Staged delete toggle for ${transformTargetKeys.length} row(s).`);
      }
    },
    [isAdjusted, liveFeedActive, onStatusChange, priceScale, sizeScale, transformTargetKeys],
  );

  // Auto-load when target or database readiness changes
  const targetKey = target ? `${target.exchange}:${target.symbol}` : '';
  useEffect(() => {
    // A jump from the chart to this symbol has started its own load.
    const jumpLoads = target !== null && hasDatabase && jumpLoadTargetRef.current === targetKey;
    jumpLoadTargetRef.current = null;
    setPartition('');
    setAvailablePartitions([]);
    setActivePartition(null);
    setPageOffset(0);
    // The rows of the symbol before must not stand under the new name, not even if its load fails.
    setAdjRows([]);
    setBatchState(createIntradayBatchState(intradayStore, []));
    setTotalCount(0);
    loadedQueryRef.current = null;
    if (!hasDatabase || !target) {
      setLiveFeedActive(false);
      setLiveFeedReason(null);
      setBrokerOwnerName(null);
      return;
    }
    if (jumpLoads) return;
    void loadData({ offset: 0, partition: '' });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hasDatabase, store, targetKey]);

  const handleCommit = useCallback(async () => {
    if (!api || !target || isAdjusted || liveFeedActive || !summary.canCommit) {
      return;
    }
    setEditingCell(null);
    onBusyChange(true);
    onStatusChange(`Committing ${summary.totalDirty} ${storeLabel(store)} change(s)...`);
    try {
      if (typeof api.batchMutateIntradayQuotes !== 'function') {
        throw new Error('batchMutateIntradayQuotes bridge is unavailable in this build.');
      }
      const req = buildIntradayBatchMutationRequest(
        target.exchange,
        target.symbol,
        intradayStore,
        batchState,
        overwriteManualBars,
      );
      const res = await api.batchMutateIntradayQuotes(req);
      await loadData({ offset: pageOffset, sameQuery: true });
      await onAfterMutation(target.symbol, target.exchange);
      const extras: string[] = [];
      if (res.bars1mRebuilt > 0) extras.push(`${res.bars1mRebuilt} 1m file(s) rebuilt`);
      if (res.dailyBuiltRefreshed) extras.push('daily_built refreshed');
      onStatusChange(
        `Committed ${res.upsertedCount} upsert(s), ${res.deletedCount} delete(s)${extras.length ? ` (${extras.join(', ')})` : ''}.`,
      );
    } catch (error) {
      onStatusChange(error instanceof Error ? error.message : 'Intraday batch commit failed.');
    } finally {
      onBusyChange(false);
    }
  }, [
    api,
    batchState,
    intradayStore,
    isAdjusted,
    liveFeedActive,
    loadData,
    onAfterMutation,
    onBusyChange,
    onStatusChange,
    overwriteManualBars,
    pageOffset,
    store,
    summary.canCommit,
    summary.totalDirty,
    target,
  ]);

  const handleDiscard = useCallback(async () => {
    if (isAdjusted || summary.totalDirty === 0) return;
    const ok = await confirmDiscard(`Discard all ${summary.totalDirty} unsaved ${storeLabel(store)} change(s)?`);
    if (!ok) return;
    setEditingCell(null);
    setBatchState((prev) => discardIntradayBatchChanges(prev));
    onStatusChange('Discarded staged changes.');
  }, [confirmDiscard, isAdjusted, onStatusChange, store, summary.totalDirty]);

  // Publish footer metadata & actions to parent dialog
  useEffect(() => {
    const label = target
      ? `${quoteEditorExchangeLabel(target.exchange)}:${target.symbol} · ${storeLabel(store)}`
      : storeLabel(store);
    const details = isAdjusted
      ? `${totalCount.toLocaleString()} row(s) · Read-Only Raw Diff · ${decimalCount} dec`
      : `${totalCount.toLocaleString()} row(s)${activePartition ? ` · ${activePartition}` : ''}${
          usesPartition ? ` · ${formatUtcOffsetLabel(resolvedOffsetMinutes)}` : ''
        } · ${decimalCount} dec${liveFeedActive ? ' · LIVE FEED LOCKED' : ''}`;
    onBatchMetaChange({
      dirtyCount: isAdjusted ? 0 : summary.totalDirty,
      canCommit: !isAdjusted && !liveFeedActive && summary.canCommit,
      liveFeedBlocked: !isAdjusted && liveFeedActive,
      summaryText: `${label} · ${details}`,
    });
  }, [
    activePartition,
    decimalCount,
    isAdjusted,
    liveFeedActive,
    onBatchMetaChange,
    resolvedOffsetMinutes,
    store,
    summary.canCommit,
    summary.totalDirty,
    target,
    totalCount,
    usesPartition,
  ]);

  useEffect(() => {
    registerActions({
      commit: handleCommit,
      discard: handleDiscard,
      reload: () => loadData({ offset: pageOffset, sameQuery: true }),
    });
    return () => registerActions(null);
  }, [handleCommit, handleDiscard, loadData, pageOffset, registerActions]);

  const applyPreset = (preset: DateRangePreset) => {
    setActivePreset(preset);
    const range = computeDateRangeForPreset(preset, toDate || todayIsoUtc());
    void loadData({ from: range.fromDate, to: range.toDate, partition: '', offset: 0, confirmUnsaved: true });
  };

  const handleAddRow = () => {
    if (isAdjusted || liveFeedActive || !target) return;
    const refRow = mergedRows.find((r) => r.rowState !== 'deleted');
    const synthId = String(synthSeqRef.current++);
    let newRow: IntradayQuoteRow;
    let firstField: EditableIntradayField;

    if (store === 'broker_daily') {
      const candidateDate = refRow ? addDaysIsoDate(refRow.displayDate, 1) : todayIsoUtc();
      const timeUs = utcMidnightUsFromIsoDate(candidateDate) ?? 0;
      const seedPrice = refRow?.close && refRow.close > 0 ? refRow.close : 100;
      newRow = {
        timeUs,
        displayDate: candidateDate,
        displayTime: '',
        open: seedPrice,
        high: seedPrice,
        low: seedPrice,
        close: seedPrice,
        prevClose: refRow?.close ?? null,
        price: null,
        volume: 0,
        size: null,
        openInterest: 0,
        tradeCount: null,
        sequence: null,
        side: null,
        flags: 0,
        manualFlag: false,
      };
      firstField = 'date';
    } else if (store === 'ticks') {
      const baseTime = refRow?.timeUs ?? Math.floor(Date.now() / 1000) * MICROS_PER_SECOND;
      const parts = formatUtcUsToDisplayParts(baseTime, resolvedOffsetMinutes, true);
      newRow = {
        timeUs: baseTime,
        displayDate: parts.displayDate,
        displayTime: parts.displayTime,
        open: null,
        high: null,
        low: null,
        close: null,
        prevClose: null,
        price: refRow?.price && refRow.price > 0 ? refRow.price : 100,
        volume: null,
        size: 1,
        openInterest: null,
        tradeCount: null,
        sequence: null,
        side: 'UNKNOWN',
        flags: 0,
        manualFlag: false,
      };
      firstField = 'timestamp';
    } else {
      const step = store === 'bars_1m' ? MICROS_PER_MINUTE : MICROS_PER_SECOND;
      const baseTime = refRow
        ? refRow.timeUs + step
        : Math.floor(Date.now() / (step / 1000)) * step;
      const parts = formatUtcUsToDisplayParts(baseTime, resolvedOffsetMinutes, false);
      const seedPrice = refRow?.close && refRow.close > 0 ? refRow.close : 100;
      newRow = {
        timeUs: baseTime,
        displayDate: parts.displayDate,
        displayTime: parts.displayTime,
        open: seedPrice,
        high: seedPrice,
        low: seedPrice,
        close: seedPrice,
        prevClose: null,
        price: null,
        volume: 0,
        size: null,
        openInterest: 0,
        tradeCount: 0,
        sequence: null,
        side: null,
        flags: BAR_FLAG_MANUAL,
        manualFlag: true,
      };
      firstField = 'timestamp';
    }

    const added = stageIntradayAddRow(batchState, newRow, synthId);
    setBatchState(added.state);
    setSelectedKeys(new Set([added.rowKey]));
    setAnchorKey(added.rowKey);
    const draft =
      firstField === 'date' ? newRow.displayDate : formatIntradayDisplayTimestamp(newRow);
    setFocusedCell({ rowKey: added.rowKey, field: firstField });
    setEditingCell({ rowKey: added.rowKey, field: firstField, draft });
    resetScroll();
    onStatusChange(`Staged new ${storeLabel(store)} row. Edit cells and click Commit Batch.`);
  };

  const handleToggleDelete = () => {
    if (isAdjusted || liveFeedActive) return;
    const keys =
      selectedKeys.size > 0
        ? Array.from(selectedKeys)
        : focusedCell
          ? [focusedCell.rowKey]
          : [];
    if (keys.length === 0) {
      onStatusChange('Select one or more rows first.');
      return;
    }
    setEditingCell(null);
    setBatchState((prev) => stageIntradayToggleDeleteKeys(prev, keys));
    onStatusChange(`Toggled delete state for ${keys.length} row(s).`);
  };

  const copySelectedTsv = async () => {
    if (isAdjusted) {
      const targets = adjRows;
      if (targets.length === 0) return;
      const lines = [
        'Date\tRawClose\tAdjOpen\tAdjHigh\tAdjLow\tAdjClose\tFactor\tVolume\tOI',
        ...targets.map((r) =>
          [
            r.date,
            formatPriceByScale(r.close, priceScale),
            formatPriceByScale(r.adjOpen, priceScale),
            formatPriceByScale(r.adjHigh, priceScale),
            formatPriceByScale(r.adjLow, priceScale),
            formatPriceByScale(r.adjClose, priceScale),
            r.adjFactor != null ? r.adjFactor.toFixed(6) : '',
            Math.round(r.volume),
            Math.round(r.openInterest),
          ].join('\t'),
        ),
      ];
      try {
        await navigator.clipboard.writeText(lines.join('\n'));
        onStatusChange(`Copied ${targets.length} Daily Adjusted row(s) as TSV.`);
      } catch {
        onStatusChange('Unable to write TSV to clipboard.');
      }
      return;
    }
    const targets =
      selectedKeys.size > 0
        ? mergedRows.filter((row) => selectedKeys.has(row.rowKey))
        : mergedRows;
    if (targets.length === 0) return;
    try {
      await navigator.clipboard.writeText(
        serializeIntradayRowsToTsv(intradayStore, targets, priceScale, sizeScale),
      );
      onStatusChange(`Copied ${targets.length} ${storeLabel(store)} row(s) as TSV.`);
    } catch {
      onStatusChange('Unable to write TSV to clipboard.');
    }
  };

  const draftForField = (row: StagedIntradayRow, field: EditableIntradayField): string => {
    if (field === 'date') return row.displayDate;
    if (field === 'timestamp') return formatIntradayDisplayTimestamp(row);
    if (field === 'side') return row.side ?? 'UNKNOWN';
    if (field === 'tradeCount') return String(row.tradeCount ?? 0);
    if (field === 'volume' || field === 'openInterest') {
      const val = row[field];
      return val == null || !Number.isFinite(val) ? '' : String(val);
    }
    if (field === 'size') {
      return row.size == null || !Number.isFinite(row.size) ? '' : String(row.size);
    }
    const val = row[field];
    return val == null || !Number.isFinite(val) ? '' : String(val);
  };

  const beginEdit = (row: StagedIntradayRow, field: EditableIntradayField) => {
    if (isAdjusted || liveFeedActive || row.rowState === 'deleted') return;
    const allowed = getEditableFieldsForStore(intradayStore, row.isNew);
    if (!allowed.includes(field)) return;
    setFocusedCell({ rowKey: row.rowKey, field });
    setEditingCell({ rowKey: row.rowKey, field, draft: draftForField(row, field) });
  };

  const moveFocus = (
    rowKey: string,
    field: EditableIntradayField,
    dir: 'down' | 'up' | 'next' | 'prev',
  ) => {
    const rowIdx = mergedRows.findIndex((r) => r.rowKey === rowKey);
    if (rowIdx < 0) return;
    const row = mergedRows[rowIdx];
    const fields = getEditableFieldsForStore(intradayStore, row.isNew);
    const colIdx = fields.indexOf(field);
    if (dir === 'down' && rowIdx < mergedRows.length - 1) {
      setFocusedCell({ rowKey: mergedRows[rowIdx + 1].rowKey, field });
    } else if (dir === 'up' && rowIdx > 0) {
      setFocusedCell({ rowKey: mergedRows[rowIdx - 1].rowKey, field });
    } else if (dir === 'next') {
      if (colIdx >= 0 && colIdx < fields.length - 1) {
        setFocusedCell({ rowKey, field: fields[colIdx + 1] });
      } else if (rowIdx < mergedRows.length - 1) {
        const nextRow = mergedRows[rowIdx + 1];
        const nextFields = getEditableFieldsForStore(intradayStore, nextRow.isNew);
        setFocusedCell({ rowKey: nextRow.rowKey, field: nextFields[0] });
      }
    } else if (dir === 'prev') {
      if (colIdx > 0) {
        setFocusedCell({ rowKey, field: fields[colIdx - 1] });
      } else if (rowIdx > 0) {
        const prevRow = mergedRows[rowIdx - 1];
        const prevFields = getEditableFieldsForStore(intradayStore, prevRow.isNew);
        setFocusedCell({
          rowKey: prevRow.rowKey,
          field: prevFields[prevFields.length - 1],
        });
      }
    }
  };

  const commitInlineEdit = (
    move?: 'down' | 'up' | 'next' | 'prev',
    overrideDraft?: string,
  ) => {
    if (!editingCell || inlineCommittedRef.current) return;
    inlineCommittedRef.current = true;
    const { rowKey, field } = editingCell;
    const draft = overrideDraft !== undefined ? overrideDraft : editingCell.draft;
    setBatchState((prev) =>
      stageIntradayCellEdit(prev, rowKey, field, draft, resolvedOffsetMinutes),
    );
    setEditingCell(null);
    if (move) {
      moveFocus(rowKey, field, move);
    }
    gridRef.current?.focus();
  };

  const handleRowClick = (
    event: ReactMouseEvent<HTMLDivElement>,
    row: StagedIntradayRow,
    field: EditableIntradayField,
  ) => {
    setFocusedCell({ rowKey: row.rowKey, field });
    if (event.shiftKey && anchorKey) {
      const a = mergedRows.findIndex((r) => r.rowKey === anchorKey);
      const b = mergedRows.findIndex((r) => r.rowKey === row.rowKey);
      if (a >= 0 && b >= 0) {
        const [start, end] = a <= b ? [a, b] : [b, a];
        const next = new Set<string>();
        for (let i = start; i <= end; i += 1) {
          next.add(mergedRows[i].rowKey);
        }
        setSelectedKeys(next);
        return;
      }
    }
    if (event.ctrlKey || event.metaKey) {
      setSelectedKeys((prev) => {
        const next = new Set(prev);
        if (next.has(row.rowKey)) next.delete(row.rowKey);
        else next.add(row.rowKey);
        return next;
      });
      setAnchorKey(row.rowKey);
      return;
    }
    setSelectedKeys(new Set([row.rowKey]));
    setAnchorKey(row.rowKey);
  };

  const handleGridKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (isAdjusted || editingCell) return;
    const el = event.target as HTMLElement | null;
    if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT')) {
      return;
    }
    const mod = event.ctrlKey || event.metaKey;
    if (mod && event.key.toLowerCase() === 'z') {
      event.preventDefault();
      setBatchState((prev) =>
        event.shiftKey ? redoIntradayBatchChange(prev) : undoIntradayBatchChange(prev),
      );
      return;
    }
    if (mod && event.key.toLowerCase() === 'y') {
      event.preventDefault();
      setBatchState((prev) => redoIntradayBatchChange(prev));
      return;
    }
    if (event.key === 'Delete' && !liveFeedActive) {
      event.preventDefault();
      handleToggleDelete();
      return;
    }
    if (!focusedCell) return;
    if (event.key === 'F2' || event.key === 'Enter') {
      const row = mergedRows.find((r) => r.rowKey === focusedCell.rowKey);
      if (row) {
        event.preventDefault();
        beginEdit(row, focusedCell.field);
      }
      return;
    }
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      moveFocus(focusedCell.rowKey, focusedCell.field, 'down');
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      moveFocus(focusedCell.rowKey, focusedCell.field, 'up');
    } else if (event.key === 'ArrowRight' || (event.key === 'Tab' && !event.shiftKey)) {
      event.preventDefault();
      moveFocus(focusedCell.rowKey, focusedCell.field, 'next');
    } else if (event.key === 'ArrowLeft' || (event.key === 'Tab' && event.shiftKey)) {
      event.preventDefault();
      moveFocus(focusedCell.rowKey, focusedCell.field, 'prev');
    }
  };

  const renderEditableCell = (
    row: StagedIntradayRow,
    field: EditableIntradayField,
    displayValue: string,
    isNumeric: boolean,
  ) => {
    const isEditing = editingCell?.rowKey === row.rowKey && editingCell.field === field;
    const isFocused = focusedCell?.rowKey === row.rowKey && focusedCell.field === field;
    const isDirty = row.dirtyFields.includes(field);
    const isInvalid = row.validation.invalidFields.includes(field);
    const canEdit =
      !liveFeedActive &&
      row.rowState !== 'deleted' &&
      getEditableFieldsForStore(intradayStore, row.isNew).includes(field);

    return (
      <div
        role="gridcell"
        style={cellStyle({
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
        onDoubleClick={() => beginEdit(row, field)}
      >
        {isEditing ? (
          field === 'side' ? (
            <select
              ref={inlineSelectRef}
              value={editingCell.draft}
              onChange={(event) => {
                const value = event.target.value;
                setEditingCell((prev) => (prev ? { ...prev, draft: value } : null));
                commitInlineEdit('down', value);
              }}
              onBlur={() => commitInlineEdit()}
              onKeyDown={(event) => {
                if (event.key === 'Escape') {
                  event.preventDefault();
                  inlineCommittedRef.current = true;
                  setEditingCell(null);
                  gridRef.current?.focus();
                }
              }}
              style={inlineInputStyle(false)}
            >
              <option value="UNKNOWN">UNKNOWN</option>
              <option value="BUY">BUY</option>
              <option value="SELL">SELL</option>
            </select>
          ) : (
            <input
              ref={inlineInputRef}
              type="text"
              value={editingCell.draft}
              onChange={(event) =>
                setEditingCell((prev) => (prev ? { ...prev, draft: event.target.value } : null))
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
                  gridRef.current?.focus();
                }
              }}
              style={inlineInputStyle(isNumeric)}
            />
          )
        ) : (
          <span style={QUOTE_EDITOR_TABLE_CELL_STYLE}>{displayValue}</span>
        )}
      </div>
    );
  };

  const renderFlags = (flags: number, manualFlag: boolean) => (
    <div style={flagsCellStyle}>
      {manualFlag ? (
        <span style={flagBadgeStyle('manual')} title="Manual override (BAR_FLAG_MANUAL = 0x10)">
          MANUAL
        </span>
      ) : null}
      {(flags & BAR_FLAG_BUILT_FROM_TICKS) !== 0 ? (
        <span style={flagBadgeStyle('tick')} title="Built from ticks">
          TICK
        </span>
      ) : null}
      {(flags & BAR_FLAG_IMPORTED) !== 0 ? (
        <span style={flagBadgeStyle('imp')} title="Imported bar">
          IMP
        </span>
      ) : null}
      {(flags & BAR_FLAG_SPIKE_FILTERED) !== 0 ? (
        <span style={flagBadgeStyle('spike')} title="Spike filtered">
          SPK
        </span>
      ) : null}
      {flags === 0 && !manualFlag ? <span style={{ color: 'var(--text-mute)' }}>—</span> : null}
    </div>
  );

  const pageStart = totalCount === 0 ? 0 : pageOffset + 1;
  const pageEnd = Math.min(
    totalCount,
    pageOffset + (isAdjusted ? adjRows.length : batchState.baseRows.length),
  );

  const gridTemplate = isAdjusted
    ? '100px repeat(5, minmax(84px, 1fr)) 82px 74px minmax(88px, 1fr) minmax(76px, 0.9fr)'
    : store === 'ticks'
      ? 'minmax(186px, 1.5fr) 64px minmax(100px, 1fr) minmax(90px, 1fr) 92px'
      : store === 'broker_daily'
        ? '100px repeat(5, minmax(86px, 1fr)) 74px minmax(92px, 1fr) minmax(80px, 0.9fr)'
        : 'minmax(156px, 1.35fr) repeat(4, minmax(80px, 1fr)) minmax(82px, 0.95fr) minmax(72px, 0.85fr) 66px 128px';

  return (
    <div style={rootStyle}>
      {/* Live-feed safety lock banner */}
      {!isAdjusted && liveFeedActive ? (
        <div role="alert" style={liveFeedBannerStyle}>
          <strong>LIVE FEED LOCKED (Read-Only):</strong>{' '}
          <span>{liveFeedReason ?? 'Stop the active feed or save waiting ticks before editing.'}</span>
        </div>
      ) : null}

      {/* Top Toolbar */}
      <div style={toolbarStyle}>
        <div style={toolbarGroupStyle}>
          {isAdjusted ? (
            <span style={readOnlyChipStyle}>Read-Only · Corporate-Action Adjusted</span>
          ) : null}
          {store === 'broker_daily' && brokerOwnerName ? (
            <span style={neutralChipStyle}>Broker Owner: {brokerOwnerName}</span>
          ) : null}
          {usesPartition ? (
            <label style={inlineLabelStyle}>
              <span>Partition</span>
              <select
                value={partition}
                onChange={(event) => {
                  const next = event.target.value;
                  void loadData({
                    partition: next,
                    from: next ? '' : fromDate,
                    to: next ? '' : toDate,
                    offset: 0,
                    confirmUnsaved: true,
                  });
                }}
                style={compactSelectStyle}
                aria-label="Intraday partition selector"
              >
                <option value="">All in date range</option>
                {availablePartitions.map((part) => (
                  <option key={part} value={part}>
                    {part}
                  </option>
                ))}
              </select>
            </label>
          ) : null}
          <label style={inlineLabelStyle}>
            <span>From</span>
            <input
              type="date"
              value={fromDate}
              onChange={(event) => {
                setFromDate(event.target.value);
                setActivePreset('ALL');
              }}
              style={compactInputStyle}
            />
          </label>
          <label style={inlineLabelStyle}>
            <span>To</span>
            <input
              type="date"
              value={toDate}
              onChange={(event) => {
                setToDate(event.target.value);
                setActivePreset('ALL');
              }}
              style={compactInputStyle}
            />
          </label>
          {isAdjusted ? (
            <div style={presetStripStyle}>
              {RANGE_PRESETS.map((preset) => (
                <button
                  key={preset}
                  type="button"
                  style={presetButtonStyle(activePreset === preset)}
                  onClick={() => applyPreset(preset)}
                >
                  {preset}
                </button>
              ))}
            </div>
          ) : null}
          <button
            type="button"
            style={compactButtonStyle}
            disabled={busy || !hasDatabase || !target}
            onClick={() =>
              void loadData({
                partition: fromDate || toDate ? '' : partition,
                offset: 0,
                confirmUnsaved: true,
              })
            }
          >
            Load
          </button>
        </div>

        <div style={toolbarGroupStyle}>
          {usesPartition ? (
            <>
              <label style={inlineLabelStyle}>
                <span>TZ</span>
                <select
                  value={timezoneMode}
                  onChange={(event) => {
                    const nextMode = event.target.value as TimezoneMode;
                    setTimezoneMode(nextMode);
                    const nextTz: QuoteTimezone =
                      nextMode === 'OFFSET' ? { offsetMinutes: customOffsetMinutes } : nextMode;
                    void loadData({ timezone: nextTz, offset: pageOffset, sameQuery: true, confirmUnsaved: true });
                  }}
                  style={compactSelectStyle}
                  aria-label="Timestamp timezone mode"
                >
                  <option value="MARKET">Market</option>
                  <option value="UTC">UTC</option>
                  <option value="LOCAL">Local</option>
                  <option value="OFFSET">Custom Offset</option>
                </select>
              </label>
              {timezoneMode === 'OFFSET' ? (
                <select
                  value={customOffsetMinutes}
                  onChange={(event) => {
                    const offset = Number(event.target.value);
                    setCustomOffsetMinutes(offset);
                    void loadData({
                      timezone: { offsetMinutes: offset },
                      offset: pageOffset,
                      sameQuery: true,
                      confirmUnsaved: true,
                    });
                  }}
                  style={compactSelectStyle}
                  aria-label="Custom UTC offset"
                >
                  {QUOTE_TIMEZONE_OFFSET_OPTIONS.map((offset) => (
                    <option key={offset} value={offset}>
                      {formatUtcOffsetLabel(offset)}
                    </option>
                  ))}
                </select>
              ) : (
                <span style={neutralChipStyle}>
                  {formatUtcOffsetLabel(resolvedOffsetMinutes)}
                </span>
              )}
            </>
          ) : null}
          {store === 'ticks' ? (
            <label
              style={checkboxLabelStyle}
              title="When unchecked, tick edits rebuild 1-minute bars while preserving BAR_FLAG_MANUAL overrides."
            >
              <input
                type="checkbox"
                checked={overwriteManualBars}
                onChange={(event) => setOverwriteManualBars(event.target.checked)}
              />
              <span>Overwrite Manual Bars</span>
            </label>
          ) : null}
          <label style={checkboxLabelStyle}>
            <input
              type="checkbox"
              checked={followChart}
              onChange={(event) => onToggleFollowChart(event.target.checked)}
            />
            <span>Follow Chart</span>
          </label>
        </div>
      </div>

      {/* Action Strip */}
      <div style={toolbarStyle}>
        <div style={toolbarGroupStyle}>
          {!isAdjusted ? (
            <>
              <button
                type="button"
                style={compactButtonStyle}
                disabled={busy || !hasDatabase || !target || liveFeedActive}
                onClick={handleAddRow}
              >
                + Add Row
              </button>
              <button
                type="button"
                style={compactButtonStyle}
                disabled={busy || !hasDatabase || liveFeedActive || (selectedKeys.size === 0 && !focusedCell)}
                onClick={handleToggleDelete}
              >
                Delete
              </button>
              <button
                type="button"
                style={compactButtonStyle}
                disabled={!summary.canUndo}
                onClick={() => setBatchState((prev) => undoIntradayBatchChange(prev))}
              >
                Undo
              </button>
              <button
                type="button"
                style={compactButtonStyle}
                disabled={!summary.canRedo}
                onClick={() => setBatchState((prev) => redoIntradayBatchChange(prev))}
              >
                Redo
              </button>
              {summary.totalDirty > 0 ? (
                <button
                  type="button"
                  style={compactButtonStyle}
                  disabled={busy}
                  onClick={() => void handleDiscard()}
                >
                  Discard
                </button>
              ) : null}
            </>
          ) : null}
          <button
            type="button"
            style={compactButtonStyle}
            disabled={rowCount === 0}
            onClick={() => void copySelectedTsv()}
          >
            Copy TSV
          </button>
          <button
            type="button"
            style={compactButtonStyle}
            disabled={busy || !hasDatabase || !target}
            onClick={() => {
              setAnomalyPanelOpen((open) => {
                const next = !open;
                if (next && !anomalyResult && target) {
                  void handleScanAnomalies({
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
          {!isAdjusted ? (
            <button
              type="button"
              style={compactButtonStyle}
              disabled={busy || !hasDatabase || !target || liveFeedActive || transformTargetKeys.length === 0}
              onClick={() => setTransformModalOpen(true)}
            >
              Transform…
            </button>
          ) : null}
          {onOpenExport ? (
            <button
              type="button"
              style={compactButtonStyle}
              disabled={busy || !hasDatabase}
              onClick={() => {
                const exchange = target?.exchange ?? '';
                const symbol = target?.symbol ?? '';
                const mapAdj = (row: EodQuoteRow): QuoteExportSelectedRow => ({
                  exchange,
                  symbol,
                  date: row.date,
                  displayDate: row.date,
                  displayTime: '',
                  open: row.adjOpen ?? row.open,
                  high: row.adjHigh ?? row.high,
                  low: row.adjLow ?? row.low,
                  close: row.adjClose ?? row.close,
                  prevClose: row.prevClose,
                  volume: row.volume,
                  openInterest: row.openInterest,
                });
                const mapIntraday = (row: StagedIntradayRow): QuoteExportSelectedRow => ({
                  exchange,
                  symbol,
                  date: store === 'broker_daily' ? row.displayDate : undefined,
                  timeUs: row.timeUs,
                  displayDate: row.displayDate,
                  displayTime: row.displayTime,
                  open: row.open,
                  high: row.high,
                  low: row.low,
                  close: row.close,
                  prevClose: row.prevClose,
                  price: row.price,
                  volume: row.volume,
                  size: row.size,
                  openInterest: row.openInterest,
                  tradeCount: row.tradeCount,
                  sequence: row.sequence,
                  side: row.side,
                  flags: row.flags,
                });
                const selectedRows = isAdjusted
                  ? adjRows.filter((row) => selectedKeys.has(row.date)).map(mapAdj)
                  : mergedRows
                      .filter((row) => selectedKeys.has(row.rowKey) && row.rowState !== 'deleted')
                      .map(mapIntraday);
                const sampleRows = isAdjusted
                  ? adjRows.slice(0, 6).map(mapAdj)
                  : mergedRows
                      .filter((row) => row.rowState !== 'deleted')
                      .slice(0, 6)
                      .map(mapIntraday);
                onOpenExport({
                  store,
                  exchange,
                  symbol,
                  fromDate,
                  toDate,
                  timezone: isAdjusted || store === 'broker_daily' ? 'MARKET' : effectiveTimezone,
                  resolvedOffsetMinutes,
                  selectedRows,
                  sampleRows,
                });
              }}
            >
              Export…
            </button>
          ) : null}
          <button
            type="button"
            style={compactButtonStyle}
            disabled={busy || !hasDatabase || !target}
            onClick={() => void loadData({ offset: pageOffset, sameQuery: true, confirmUnsaved: true })}
          >
            Refresh
          </button>
        </div>

        <div style={toolbarGroupStyle}>
          {!isAdjusted && summary.totalDirty > 0 ? (
            <span style={summary.invalidCount > 0 ? errorChipStyle : dirtyChipStyle}>
              {summary.totalDirty} staged
              {summary.invalidCount > 0 ? ` · ${summary.invalidCount} invalid` : ''}
            </span>
          ) : null}
          <span style={pageInfoStyle}>
            {totalCount === 0
              ? '0 rows'
              : `${pageStart.toLocaleString()}–${pageEnd.toLocaleString()} of ${totalCount.toLocaleString()}`}
          </span>
          <button
            type="button"
            style={miniButtonStyle}
            disabled={busy || pageOffset === 0}
            onClick={() =>
              void loadData({
                offset: Math.max(0, pageOffset - PAGE_LIMIT),
                sameQuery: true,
                confirmUnsaved: true,
              })
            }
          >
            Prev
          </button>
          <button
            type="button"
            style={miniButtonStyle}
            disabled={busy || pageOffset + PAGE_LIMIT >= totalCount}
            onClick={() =>
              void loadData({
                offset: pageOffset + PAGE_LIMIT,
                sameQuery: true,
                confirmUnsaved: true,
              })
            }
          >
            Next
          </button>
        </div>
      </div>

      {/* Virtualized Grid */}
      <QuoteAnomalyPanel
        open={anomalyPanelOpen}
        loading={anomalyLoading}
        error={anomalyError}
        result={anomalyResult}
        canMutate={!busy && !isAdjusted && !liveFeedActive && target !== null}
        onScan={(opts) => void handleScanAnomalies(opts)}
        onJumpToAnomaly={handleJumpAnomaly}
        onApplyFix={handleApplyAnomalyFix}
        onApplyFixAll={handleApplyAnomalyFixAll}
        onClose={() => setAnomalyPanelOpen(false)}
      />
      <QuoteTransformModal
        open={!isAdjusted && transformModalOpen && target !== null}
        store={store}
        exchange={target?.exchange ?? ''}
        symbol={target?.symbol ?? ''}
        isTickStore={store === 'ticks'}
        targetRowCount={transformTargetKeys.length}
        sampleRows={transformSampleRows}
        priceDecimals={decimalCount}
        sizeDecimals={sizeDecimals}
        onApply={handleApplyTransform}
        onClose={() => setTransformModalOpen(false)}
      />
      <div ref={gridRef} tabIndex={0} style={tableFrameStyle} onKeyDown={handleGridKeyDown}>
        <div ref={bodyRef} style={bodyScrollStyle} onScroll={handleScroll}>
          <div style={{ display: 'flex', flexDirection: 'column', minWidth: '100%' }}>
            <div style={{ ...headerRowStyle, gridTemplateColumns: gridTemplate }}>
              {isAdjusted ? (
                <>
                  <span style={QUOTE_EDITOR_TABLE_CELL_STYLE}>Date</span>
                  <span style={numHeaderStyle}>Raw Close</span>
                  <span style={numHeaderStyle}>Adj Open</span>
                  <span style={numHeaderStyle}>Adj High</span>
                  <span style={numHeaderStyle}>Adj Low</span>
                  <span style={numHeaderStyle}>Adj Close</span>
                  <span style={numHeaderStyle}>Factor</span>
                  <span style={numHeaderStyle}>Diff %</span>
                  <span style={numHeaderStyle}>Volume</span>
                  <span style={numHeaderStyle}>OI</span>
                </>
              ) : store === 'ticks' ? (
                <>
                  <span style={QUOTE_EDITOR_TABLE_CELL_STYLE}>Date &amp; Time</span>
                  <span style={numHeaderStyle}>Seq</span>
                  <span style={numHeaderStyle}>Price</span>
                  <span style={numHeaderStyle}>Size</span>
                  <span style={QUOTE_EDITOR_TABLE_CELL_STYLE}>Side</span>
                </>
              ) : store === 'broker_daily' ? (
                <>
                  <span style={QUOTE_EDITOR_TABLE_CELL_STYLE}>Date</span>
                  <span style={numHeaderStyle}>Open</span>
                  <span style={numHeaderStyle}>High</span>
                  <span style={numHeaderStyle}>Low</span>
                  <span style={numHeaderStyle}>Close</span>
                  <span style={numHeaderStyle}>Prev Close</span>
                  <span style={numHeaderStyle}>% Chg</span>
                  <span style={numHeaderStyle}>Volume</span>
                  <span style={numHeaderStyle}>OI</span>
                </>
              ) : (
                <>
                  <span style={QUOTE_EDITOR_TABLE_CELL_STYLE}>Date &amp; Time</span>
                  <span style={numHeaderStyle}>Open</span>
                  <span style={numHeaderStyle}>High</span>
                  <span style={numHeaderStyle}>Low</span>
                  <span style={numHeaderStyle}>Close</span>
                  <span style={numHeaderStyle}>Volume</span>
                  <span style={numHeaderStyle}>OI</span>
                  <span style={numHeaderStyle}>Trades</span>
                  <span style={QUOTE_EDITOR_TABLE_CELL_STYLE}>Flags</span>
                </>
              )}
            </div>

            {rowCount === 0 ? (
              <div style={emptyStateStyle}>
                {!hasDatabase
                  ? 'Open a database first.'
                  : !target
                    ? 'Select a symbol from the left rail.'
                    : isAdjusted
                      ? 'No corporate-action adjusted mirror rows found for this symbol and range.'
                      : `No ${storeLabel(store)} rows loaded. ${liveFeedActive ? 'Editing is locked while live feed is active.' : 'Click "+ Add Row" to create one.'}`}
              </div>
            ) : (
              <>
                {rowWindow.topSpacer > 0 ? (
                  <div aria-hidden="true" style={{ height: rowWindow.topSpacer, flex: '0 0 auto' }} />
                ) : null}

                {isAdjusted
                  ? adjRows.slice(rowWindow.start, rowWindow.end).map((row) => {
                      const hasAdj = row.adjClose != null && Number.isFinite(row.adjClose);
                      const factorDiff =
                        row.adjFactor != null && Math.abs(row.adjFactor - 1) > 1e-6;
                      const diffPct =
                        hasAdj && row.close > 0
                          ? (((row.adjClose as number) - row.close) / row.close) * 100
                          : null;
                      return (
                        <div
                          key={row.date}
                          role="row"
                          style={{
                            ...dataRowStyle('clean', selectedKeys.has(row.date), false, factorDiff),
                            gridTemplateColumns: gridTemplate,
                          }}
                        >
                          <div style={readOnlyTextCellStyle}>{row.date}</div>
                          <div style={readOnlyNumCellStyle}>
                            {formatPriceByScale(row.close, priceScale)}
                          </div>
                          <div style={readOnlyNumCellStyle}>
                            {formatPriceByScale(row.adjOpen, priceScale)}
                          </div>
                          <div style={readOnlyNumCellStyle}>
                            {formatPriceByScale(row.adjHigh, priceScale)}
                          </div>
                          <div style={readOnlyNumCellStyle}>
                            {formatPriceByScale(row.adjLow, priceScale)}
                          </div>
                          <div style={readOnlyNumCellStyle}>
                            {formatPriceByScale(row.adjClose, priceScale)}
                          </div>
                          <div style={readOnlyNumCellStyle}>
                            {row.adjFactor != null ? row.adjFactor.toFixed(4) : '—'}
                          </div>
                          <div style={pctCellStyle(diffPct)}>{formatPctChange(diffPct)}</div>
                          <div style={readOnlyNumCellStyle}>
                            {formatIntegerMetric(row.volume)}
                          </div>
                          <div style={readOnlyNumCellStyle}>
                            {formatIntegerMetric(row.openInterest)}
                          </div>
                        </div>
                      );
                    })
                  : mergedRows.slice(rowWindow.start, rowWindow.end).map((row) => {
                      const isSelected = selectedKeys.has(row.rowKey);
                      const pct =
                        store === 'broker_daily' && row.close != null
                          ? computePctChange(row.close, row.prevClose)
                          : null;
                      return (
                        <div
                          key={`${row.rowState}:${row.rowKey}`}
                          role="row"
                          style={{
                            ...dataRowStyle(row.rowState, isSelected, !row.validation.valid, false),
                            gridTemplateColumns: gridTemplate,
                          }}
                        >
                          {store === 'ticks' ? (
                            <>
                              {renderEditableCell(
                                row,
                                'timestamp',
                                formatIntradayDisplayTimestamp(row),
                                false,
                              )}
                              <div
                                role="gridcell"
                                style={readOnlyNumCellStyle}
                                onClick={(event) => handleRowClick(event, row, 'price')}
                              >
                                {row.isNew ? 'new' : (row.sequence ?? 0)}
                              </div>
                              {renderEditableCell(
                                row,
                                'price',
                                formatPriceByScale(row.price, priceScale),
                                true,
                              )}
                              {renderEditableCell(
                                row,
                                'size',
                                formatSizeByScale(row.size, sizeScale),
                                true,
                              )}
                              {renderEditableCell(row, 'side', row.side ?? 'UNKNOWN', false)}
                            </>
                          ) : store === 'broker_daily' ? (
                            <>
                              {renderEditableCell(row, 'date', row.displayDate, false)}
                              {renderEditableCell(
                                row,
                                'open',
                                formatPriceByScale(row.open, priceScale),
                                true,
                              )}
                              {renderEditableCell(
                                row,
                                'high',
                                formatPriceByScale(row.high, priceScale),
                                true,
                              )}
                              {renderEditableCell(
                                row,
                                'low',
                                formatPriceByScale(row.low, priceScale),
                                true,
                              )}
                              {renderEditableCell(
                                row,
                                'close',
                                formatPriceByScale(row.close, priceScale),
                                true,
                              )}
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
                              {renderEditableCell(
                                row,
                                'volume',
                                formatIntegerMetric(row.volume),
                                true,
                              )}
                              {renderEditableCell(
                                row,
                                'openInterest',
                                formatIntegerMetric(row.openInterest),
                                true,
                              )}
                            </>
                          ) : (
                            <>
                              {renderEditableCell(
                                row,
                                'timestamp',
                                formatIntradayDisplayTimestamp(row),
                                false,
                              )}
                              {renderEditableCell(
                                row,
                                'open',
                                formatPriceByScale(row.open, priceScale),
                                true,
                              )}
                              {renderEditableCell(
                                row,
                                'high',
                                formatPriceByScale(row.high, priceScale),
                                true,
                              )}
                              {renderEditableCell(
                                row,
                                'low',
                                formatPriceByScale(row.low, priceScale),
                                true,
                              )}
                              {renderEditableCell(
                                row,
                                'close',
                                formatPriceByScale(row.close, priceScale),
                                true,
                              )}
                              {renderEditableCell(
                                row,
                                'volume',
                                formatSizeByScale(row.volume, sizeScale),
                                true,
                              )}
                              {renderEditableCell(
                                row,
                                'openInterest',
                                formatSizeByScale(row.openInterest, sizeScale),
                                true,
                              )}
                              {renderEditableCell(
                                row,
                                'tradeCount',
                                formatIntegerMetric(row.tradeCount),
                                true,
                              )}
                              <div
                                role="gridcell"
                                style={readOnlyTextCellStyle}
                                onClick={(event) => handleRowClick(event, row, 'close')}
                              >
                                {renderFlags(row.flags, row.manualFlag)}
                              </div>
                            </>
                          )}
                        </div>
                      );
                    })}

                {rowWindow.bottomSpacer > 0 ? (
                  <div
                    aria-hidden="true"
                    style={{ height: rowWindow.bottomSpacer, flex: '0 0 auto' }}
                  />
                ) : null}
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

const rootStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  flex: 1,
  minWidth: 0,
  minHeight: 0,
  gap: 8,
};

const liveFeedBannerStyle: CSSProperties = {
  padding: '6px 10px',
  borderRadius: 4,
  border: '1px solid var(--red)',
  background: 'color-mix(in srgb, var(--red) 14%, transparent)',
  color: 'var(--red-text)',
  fontSize: 12,
};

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

const checkboxLabelStyle: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 5,
  fontSize: 11.5,
  color: 'var(--text-dim)',
  cursor: 'pointer',
};

const compactInputStyle: CSSProperties = {
  height: 27,
  border: '1px solid var(--border)',
  borderRadius: 4,
  background: 'var(--control-bg)',
  color: 'var(--text)',
  padding: '0 6px',
  fontSize: 12,
};

const compactSelectStyle: CSSProperties = {
  height: 27,
  border: '1px solid var(--border)',
  borderRadius: 4,
  background: 'var(--control-bg)',
  color: 'var(--text)',
  padding: '0 6px',
  fontSize: 12,
};

const compactButtonStyle: CSSProperties = {
  height: 27,
  padding: '0 10px',
  border: '1px solid var(--border2)',
  borderRadius: 4,
  background: 'var(--control-bg)',
  color: 'var(--text)',
  fontSize: 12,
  cursor: 'pointer',
};

const miniButtonStyle: CSSProperties = {
  height: 24,
  padding: '0 8px',
  border: '1px solid var(--border)',
  borderRadius: 4,
  background: 'var(--control-bg)',
  color: 'var(--text-dim)',
  fontSize: 11,
  cursor: 'pointer',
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

const readOnlyChipStyle: CSSProperties = {
  fontSize: 11,
  fontWeight: 600,
  padding: '2px 7px',
  borderRadius: 3,
  border: '1px solid var(--accent)',
  background: 'var(--accent-soft)',
  color: 'var(--accent-text)',
};

const neutralChipStyle: CSSProperties = {
  fontSize: 11,
  padding: '2px 7px',
  borderRadius: 3,
  border: '1px solid var(--border)',
  background: 'var(--bg3)',
  color: 'var(--text-dim)',
};

const dirtyChipStyle: CSSProperties = {
  fontSize: 11,
  fontWeight: 600,
  padding: '2px 7px',
  borderRadius: 3,
  border: '1px solid var(--yellow-text)',
  background: 'color-mix(in srgb, var(--yellow-text) 16%, transparent)',
  color: 'var(--yellow-text)',
};

const errorChipStyle: CSSProperties = {
  fontSize: 11,
  fontWeight: 600,
  padding: '2px 7px',
  borderRadius: 3,
  border: '1px solid var(--red)',
  background: 'color-mix(in srgb, var(--red) 14%, transparent)',
  color: 'var(--red-text)',
};

const pageInfoStyle: CSSProperties = {
  fontSize: 11,
  color: 'var(--text-dim)',
  fontVariantNumeric: 'tabular-nums',
};

const tableFrameStyle: CSSProperties = {
  flex: 1,
  minHeight: 0,
  border: '1px solid var(--border)',
  borderRadius: 4,
  background: 'var(--bg2)',
  overflow: 'hidden',
  outline: 'none',
  display: 'flex',
  flexDirection: 'column',
};

const bodyScrollStyle: CSSProperties = {
  flex: 1,
  minHeight: 0,
  overflow: 'auto',
};

const headerRowStyle: CSSProperties = {
  display: 'grid',
  alignItems: 'center',
  height: HEADER_HEIGHT,
  padding: '0 8px',
  position: 'sticky',
  top: 0,
  zIndex: 2,
  background: 'var(--bg3)',
  borderBottom: '1px solid var(--border)',
  fontSize: 11,
  fontWeight: 600,
  color: 'var(--text-dim)',
  gap: 6,
};

const numHeaderStyle: CSSProperties = {
  ...QUOTE_EDITOR_TABLE_CELL_STYLE,
  textAlign: 'right',
};

function dataRowStyle(
  rowState: 'clean' | 'edited' | 'added' | 'deleted',
  isSelected: boolean,
  isInvalid: boolean,
  highlightAdjusted: boolean,
): CSSProperties {
  let background = highlightAdjusted
    ? 'color-mix(in srgb, var(--accent) 12%, transparent)'
    : 'transparent';
  if (isSelected) {
    background = 'var(--accent-soft)';
  } else if (rowState === 'deleted') {
    background = 'color-mix(in srgb, var(--red) 14%, transparent)';
  } else if (rowState === 'added') {
    background = 'color-mix(in srgb, var(--green) 14%, transparent)';
  } else if (rowState === 'edited') {
    background = 'color-mix(in srgb, var(--yellow-text) 12%, transparent)';
  }
  return {
    display: 'grid',
    alignItems: 'center',
    height: ROW_HEIGHT,
    padding: '0 8px',
    gap: 6,
    borderBottom: '1px solid var(--border)',
    background,
    outline: isInvalid ? '1px solid var(--red)' : undefined,
    fontSize: 12,
    fontVariantNumeric: 'tabular-nums',
    color: rowState === 'deleted' ? 'var(--text-mute)' : 'var(--text)',
    textDecoration: rowState === 'deleted' ? 'line-through' : 'none',
  };
}

function cellStyle(opts: {
  isNumeric: boolean;
  isFocused: boolean;
  isDirty: boolean;
  isInvalid: boolean;
  isDeleted: boolean;
}): CSSProperties {
  return {
    minWidth: 0,
    height: ROW_HEIGHT - 6,
    display: 'flex',
    alignItems: 'center',
    justifyContent: opts.isNumeric ? 'flex-end' : 'flex-start',
    padding: '0 4px',
    borderRadius: 2,
    border: opts.isInvalid
      ? '1px solid var(--red)'
      : opts.isFocused
        ? '1px solid var(--focus-ring)'
        : opts.isDirty
          ? '1px solid color-mix(in srgb, var(--yellow-text) 65%, transparent)'
          : '1px solid transparent',
    background: opts.isInvalid
      ? 'color-mix(in srgb, var(--red) 14%, transparent)'
      : 'transparent',
    color: opts.isInvalid
      ? 'var(--red-text)'
      : opts.isDeleted
        ? 'var(--text-mute)'
        : 'var(--text)',
    cursor: opts.isDeleted ? 'default' : 'text',
  };
}

const readOnlyTextCellStyle: CSSProperties = {
  ...QUOTE_EDITOR_TABLE_CELL_STYLE,
  color: 'var(--text-dim)',
  display: 'flex',
  alignItems: 'center',
};

const readOnlyNumCellStyle: CSSProperties = {
  ...QUOTE_EDITOR_TABLE_CELL_STYLE,
  textAlign: 'right',
  color: 'var(--text-dim)',
  fontVariantNumeric: 'tabular-nums',
};

function pctCellStyle(pct: number | null): CSSProperties {
  return {
    ...QUOTE_EDITOR_TABLE_CELL_STYLE,
    textAlign: 'right',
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

function inlineInputStyle(isNumeric: boolean): CSSProperties {
  return {
    width: '100%',
    height: ROW_HEIGHT - 8,
    padding: '0 4px',
    border: '1px solid var(--accent)',
    borderRadius: 2,
    background: 'var(--bg)',
    color: 'var(--text)',
    fontSize: 12,
    textAlign: isNumeric ? 'right' : 'left',
    outline: 'none',
    fontVariantNumeric: isNumeric ? 'tabular-nums' : undefined,
  };
}

const flagsCellStyle: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 3,
  minWidth: 0,
  overflow: 'hidden',
};

function flagBadgeStyle(kind: 'manual' | 'tick' | 'imp' | 'spike'): CSSProperties {
  if (kind === 'manual') {
    return {
      fontSize: 9.5,
      fontWeight: 700,
      padding: '0 4px',
      borderRadius: 2,
      border: '1px solid var(--yellow-text)',
      background: 'color-mix(in srgb, var(--yellow-text) 16%, transparent)',
      color: 'var(--yellow-text)',
    };
  }
  if (kind === 'spike') {
    return {
      fontSize: 9.5,
      fontWeight: 600,
      padding: '0 4px',
      borderRadius: 2,
      border: '1px solid var(--red)',
      background: 'color-mix(in srgb, var(--red) 14%, transparent)',
      color: 'var(--red-text)',
    };
  }
  return {
    fontSize: 9.5,
    fontWeight: 600,
    padding: '0 4px',
    borderRadius: 2,
    border: '1px solid var(--border)',
    background: 'var(--bg3)',
    color: kind === 'tick' ? 'var(--accent-text)' : 'var(--text-dim)',
  };
}

const emptyStateStyle: CSSProperties = {
  padding: 24,
  textAlign: 'center',
  fontSize: 12.5,
  color: 'var(--text-dim)',
};
