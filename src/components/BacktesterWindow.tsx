import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { BacktesterCompareDialog } from '@/components/BacktesterCompareDialog';
import { BacktesterResults } from '@/components/BacktesterResults';
import { FloatingWindow } from '@/components/FloatingWindow';
import { openRegisteredWindow } from '@/components/common/registeredWindow';
import { useActionConfirmation } from '@/components/common/useActionConfirmation';
import { readExchangeChoices } from '@/features/app/appSettingsService';
import { focusTradeOnChart, markedChart, showRunOnChart } from '@/features/backtester/backtestActions';
import { discardOnDatabaseChange, useBacktestRun, type SymbolQueryPatch, type TradeQueryPatch } from '@/features/backtester/backtestRun';
import { countText, dateText, inPlainWords, minuteText, moneyLabel, moneyText, parseMinuteInput } from '@/features/backtester/formatBacktest';
import { BACKTEST_BULLISH_PATTERNS, filterBacktestPatterns } from '@/features/backtester/patternCatalog';
import {
  defaultSeriesForExchange,
  defaultSquareOffMinuteForExchange,
  describeScope,
  exchangeOfScopeText,
  INTRADAY_TIMEFRAMES,
  parseSeriesInput,
  resolveWatchlistTargets,
  scopeExchanges,
  type BacktestScope,
} from '@/features/backtester/runScope';
import { BACKTEST_FORMULA_CHIPS, BACKTEST_FORMULA_HINT, formulaConditions } from '@/features/backtester/strategyFormula';
import {
  BACKTEST_STARTER_TEMPLATES,
  buildBacktestRequest,
  INDIA_COST_PRESETS,
  isSameStrategy,
  newStrategy,
  parseTypedNumber,
  strategyFromRequest,
  type BacktestCostPreset,
  type BacktestItemizedCostModel,
  type BacktestStrategy,
  type StrategySource,
} from '@/features/backtester/strategyRequest';
import { deleteStrategy, readStrategies, saveStrategy } from '@/features/backtester/strategyStore';
import { tradeMarks } from '@/features/backtester/tradeMarks';
import { ownIntradayRules, type OwnIntradayRule } from '@/features/scanner/ownSignalRules';
import { openChartIndicators } from '@/features/signals/signalIndicators';
import { fetchWatchlists } from '@/features/watchlists/watchlistService';
import {
  compareSavedBacktestRuns,
  deleteSavedBacktestRun,
  exportBacktestTearsheetHtml,
  exportBacktestTradesCsv,
  listSavedBacktestRuns,
  openSavedBacktestRun,
  renameSavedBacktestRun,
  saveBacktestRun,
  toBacktestError,
  type BacktestComparison,
  type BacktestRefusal,
  type BacktestTarget,
  type BacktestTradeRow,
  type BacktestTradeSide,
  type SavedBacktestRunSummary,
  type Watchlist,
} from '@/platform';
import { moneyStyleOf, resolveExchangeProfile, type MoneyStyle } from '@/plugins/exchangeProfiles';
import { useChartStore } from '@/store/chartStore';
import { useUiStore } from '@/store/uiStore';
import { useWindowStore } from '@/store/windowStore';

const WINDOW_ID = 'backtester-window';

/** Backtester plan, phase B2. The engine is in Rust: this window builds the request and shows the answer. */
export function BacktesterWindow() {
  const openRequestCount = useUiStore((state) => state.backtesterOpenRequestCount);
  const onClose = useUiStore((state) => state.closeBacktesterWindow);
  const signalRules = useUiStore((state) => state.signalRules);
  const overlay = useUiStore((state) => state.backtestChartOverlay);
  const setOverlay = useUiStore((state) => state.setBacktestChartOverlay);
  const chartTabs = useChartStore((state) => state.chartTabs);
  const activeChartTabId = useChartStore((state) => state.activeChartTabId);
  const databasePath = useChartStore((state) => state.snapshot?.activeDatabasePath ?? null);
  const { run, error, start, openSavedRun, cancel, discard, loadMoreSymbols, setSymbolQuery, loadMoreTrades, setTradeQuery } = useBacktestRun();
  const { confirm, dialog } = useActionConfirmation();

  const [strategy, setStrategy] = useState(() => newStrategy(crypto.randomUUID()));
  const [strategies, setStrategies] = useState<BacktestStrategy[]>([]);
  const [strategyMessage, setStrategyMessage] = useState<{ text: string; failed: boolean }>({ text: '', failed: false });
  const [savedRuns, setSavedRuns] = useState<SavedBacktestRunSummary[]>([]);
  const [savedRunsLoading, setSavedRunsLoading] = useState(false);
  const [savedRunsError, setSavedRunsError] = useState('');
  const [selectedCompareIds, setSelectedCompareIds] = useState<string[]>([]);
  const [comparison, setComparison] = useState<BacktestComparison | null>(null);
  const [exporting, setExporting] = useState(false);
  const [exportMessage, setExportMessage] = useState<{ text: string; failed: boolean }>({ text: '', failed: false });
  const [saveRunName, setSaveRunName] = useState('');
  const [savingRun, setSavingRun] = useState(false);
  const [saveRunMessage, setSaveRunMessage] = useState<{ text: string; failed: boolean }>({ text: '', failed: false });
  const [turnoverFieldVersion, setTurnoverFieldVersion] = useState(0);
  const [dates, setDates] = useState({ fromDate: '', toDate: '' });
  const [scopeKind, setScopeKind] = useState<BacktestScope['kind']>('chart');
  const [watchlists, setWatchlists] = useState<Watchlist[]>([]);
  const [selectedWatchlistIds, setSelectedWatchlistIds] = useState<number[]>([]);
  const [exchanges, setExchanges] = useState<string[]>([]);
  const [exchange, setExchange] = useState('');
  const [allSeries, setAllSeries] = useState(false);
  const [seriesText, setSeriesText] = useState('');
  const [includeInactive, setIncludeInactive] = useState(false);
  const [minAverageTurnover, setMinAverageTurnover] = useState<number | null>(null);
  const [minClosePrice, setMinClosePrice] = useState<number | null>(null);
  const [maxClosePrice, setMaxClosePrice] = useState<number | null>(null);
  const [regimeEnabled, setRegimeEnabled] = useState(false);
  /** The user's own. Until then the filter takes the index of the market that is tested. */
  const [ownBenchmark, setOwnBenchmark] = useState<BacktestTarget | null>(null);
  const [regimeFormula, setRegimeFormula] = useState('close > sma(close, 200)');
  const [secondaryExchange, setSecondaryExchange] = useState('');
  const [secondarySymbol, setSecondarySymbol] = useState('');
  const [timeFrame, setTimeFrame] = useState('D');
  const [squareOffText, setSquareOffText] = useState('');
  /** What was asked when the engine refused, so that its reasons go once that is changed. */
  const [refusedInput, setRefusedInput] = useState('');
  const [chartError, setChartError] = useState('');

  useEffect(
    () => openRegisteredWindow({ id: WINDOW_ID, title: 'Backtester', width: 1180, height: 720, minWidth: 760, minHeight: 440 }),
    [],
  );
  // A second request to open brings the window back, also when it is minimized.
  useEffect(() => {
    useWindowStore.getState().openWindow(WINDOW_ID);
  }, [openRequestCount]);
  useEffect(() => discardOnDatabaseChange(useChartStore), []);
  // The trades live in the engine until the window is closed (decision D7).
  useEffect(() => () => discard(), [discard]);
  useEffect(() => {
    let open = true;
    readStrategies()
      .then((saved) => { if (open) setStrategies(saved); })
      .catch((reason: unknown) => { if (open) setStrategyMessage({ text: toBacktestError(reason).message, failed: true }); });
    return () => { open = false; };
  }, []);
  useEffect(() => {
    let open = true;
    Promise.all([
      fetchWatchlists().catch(() => [] as Watchlist[]),
      readExchangeChoices().catch(() => ({ exchanges: [] as string[], defaultExchange: '' })),
    ]).then(([lists, choices]) => {
      if (!open) return;
      setWatchlists(lists);
      setExchanges(choices.exchanges);
      setExchange((current) => {
        const chosen = [current, choices.defaultExchange].find((name) => name && choices.exchanges.includes(name))
          ?? choices.exchanges[0] ?? '';
        if (chosen && chosen !== current) {
          const defaults = defaultSeriesForExchange(chosen);
          setSeriesText(defaults.join(', '));
          setAllSeries(defaults.length === 0);
        }
        return chosen;
      });
    });
    return () => { open = false; };
  }, [databasePath]);

  const refreshSavedRuns = useCallback(async (dbPath: string | null) => {
    if (!dbPath) {
      setSavedRuns([]);
      setSavedRunsError('');
      return;
    }
    setSavedRunsLoading(true);
    setSavedRunsError('');
    try {
      const items = await listSavedBacktestRuns({ expectedDatabasePath: dbPath });
      setSavedRuns(items);
    } catch (reason) {
      setSavedRuns([]);
      setSavedRunsError(toBacktestError(reason).message);
    } finally {
      setSavedRunsLoading(false);
    }
  }, []);

  useEffect(() => {
    let active = true;
    if (!databasePath) {
      setSavedRuns([]);
      setSavedRunsError('');
      setSavedRunsLoading(false);
      return () => { active = false; };
    }
    setSavedRunsLoading(true);
    setSavedRunsError('');
    listSavedBacktestRuns({ expectedDatabasePath: databasePath })
      .then((items) => { if (active) setSavedRuns(items); })
      .catch((reason: unknown) => {
        if (active) {
          setSavedRuns([]);
          setSavedRunsError(toBacktestError(reason).message);
        }
      })
      .finally(() => { if (active) setSavedRunsLoading(false); });
    return () => { active = false; };
  }, [databasePath]);

  useEffect(() => {
    if (run && !run.savedRun && run.phase === 'ended' && run.complete && !run.complete.cancelled) {
      setSaveRunName(run.strategyName || describeScope(run.scope));
      setSaveRunMessage({ text: '', failed: false });
    }
  }, [run?.runId, run?.phase]);

  const activeTab = chartTabs.find((tab) => tab.id === activeChartTabId) ?? null;
  const target = activeTab?.instrument ?? null;
  const scope = useMemo<BacktestScope>(() => {
    if (scopeKind === 'chart') return { kind: 'chart', target };
    if (scopeKind === 'watchlists') {
      const resolved = resolveWatchlistTargets(watchlists, selectedWatchlistIds);
      return {
        kind: 'watchlists',
        watchlistIds: selectedWatchlistIds,
        watchlistNames: resolved.names,
        targets: resolved.targets,
      };
    }
    const parsedSeries = allSeries ? null : parseSeriesInput(seriesText);
    return {
      kind: 'exchange',
      exchange,
      seriesIn: parsedSeries && parsedSeries.length > 0 ? parsedSeries : null,
      includeInactive,
    };
  }, [scopeKind, target, watchlists, selectedWatchlistIds, exchange, allSeries, seriesText, includeInactive]);

  const { exchange: regimeExchange, symbol: regimeSymbol } = ownBenchmark
    ?? resolveExchangeProfile(scopeExchanges(scope)[0] ?? exchange).benchmark ?? { exchange: '', symbol: '' };
  const money = moneyOfScope(scope, exchange);
  const rules = useMemo(
    () => ownIntradayRules(signalRules, openChartIndicators({ chartTabs, activeChartTabId }), 'The Backtester'),
    [signalRules, chartTabs, activeChartTabId],
  );
  const squareOffMinute = useMemo(() => parseMinuteInput(squareOffText), [squareOffText]);
  const built = useMemo(
    () => buildBacktestRequest(strategy, {
      runId: '',
      scope,
      ...dates,
      minAverageTurnover,
      minClosePrice,
      maxClosePrice,
      regimeEnabled,
      regimeExchange,
      regimeSymbol,
      regimeFormula,
      timeFrame,
      squareOffMinute,
      secondaryExchange,
      secondarySymbol,
    }),
    [strategy, scope, dates, minAverageTurnover, minClosePrice, maxClosePrice, regimeEnabled, regimeExchange, regimeSymbol, regimeFormula, timeFrame, squareOffMinute, secondaryExchange, secondarySymbol],
  );
  const input = JSON.stringify(built.request);
  const refusals = built.request ? (refusedInput === input ? (error?.refusals ?? []).map(inPlainWords) : []) : built.refusals;
  const running = run?.phase === 'running';
  const errorText = !error ? '' : !error.refusals?.length ? error.message
    : refusedInput === input ? 'The engine refused this backtest. The reasons stand beside the fields.' : '';

  // The active chart changes with every move of the mouse over it, so only what counts is read.
  const { timeframe, chartType, loadedAdjusted, loadedDividendAdjusted, loadedRightsAdjusted, displayBars, rawBars } = activeTab ?? {};
  const marks = useMemo(
    () => (overlay && activeTab ? tradeMarks(overlay, markedChart(activeTab, databasePath)) : null),
    [overlay, target, databasePath, timeframe, chartType, loadedAdjusted, loadedDividendAdjusted, loadedRightsAdjusted, displayBars, rawBars],
  );
  const marksNote = chartError || marks?.refusal
    || (marks && marks.missing > 0 ? `Entries and exits on days this chart has no bar for: ${countText(marks.missing)}. They are not drawn.` : '');

  const selectTimeFrame = (next: string) => {
    setTimeFrame(next);
    if (next !== 'D' && !squareOffText.trim()) {
      const refExchange = target?.exchange ?? (scope.kind === 'watchlists' ? scope.targets[0]?.exchange : exchange);
      const defaultMinute = defaultSquareOffMinuteForExchange(refExchange);
      if (defaultMinute !== null) setSquareOffText(minuteText(defaultMinute));
    }
  };
  const selectExchange = (next: string) => {
    setExchange(next);
    const defaults = defaultSeriesForExchange(next);
    setSeriesText(defaults.join(', '));
    setAllSeries(defaults.length === 0);
  };
  const toggleWatchlist = (id: number) => {
    setSelectedWatchlistIds((current) => (current.includes(id) ? current.filter((item) => item !== id) : [...current, id]));
  };

  const runNow = async () => {
    if (!built.request || running) return;
    setChartError('');
    if (scope.kind === 'watchlists') {
      try {
        const freshLists = await fetchWatchlists();
        setWatchlists(freshLists);
        const resolved = resolveWatchlistTargets(freshLists, selectedWatchlistIds);
        const freshScope: BacktestScope = {
          kind: 'watchlists',
          watchlistIds: selectedWatchlistIds,
          watchlistNames: resolved.names,
          targets: resolved.targets,
        };
        const freshBuilt = buildBacktestRequest(strategy, {
          runId: '',
          scope: freshScope,
          ...dates,
          minAverageTurnover,
          minClosePrice,
          maxClosePrice,
          regimeEnabled,
          regimeExchange,
          regimeSymbol,
          regimeFormula,
          timeFrame,
          squareOffMinute,
          secondaryExchange,
          secondarySymbol,
        });
        if (!freshBuilt.request) return;
        setRefusedInput(JSON.stringify(freshBuilt.request));
        void start({ ...freshBuilt.request, runId: crypto.randomUUID() }, databasePath, strategy.name.trim(), freshScope);
        return;
      } catch {
        // Fall back to the already-loaded list if re-reading fails.
      }
    }
    setRefusedInput(input);
    void start({ ...built.request, runId: crypto.randomUUID() }, databasePath, strategy.name.trim(), scope);
  };
  const showOnChart = useCallback((shown: BacktestTarget) => {
    setChartError('');
    void showRunOnChart(shown).then(setChartError);
  }, []);
  const hideMarks = useCallback(() => {
    setChartError('');
    setOverlay(null);
  }, [setOverlay]);
  const changeSymbolQuery = useCallback((patch: SymbolQueryPatch) => {
    void setSymbolQuery(patch);
  }, [setSymbolQuery]);
  const changeTradeQuery = useCallback((patch: TradeQueryPatch) => {
    void setTradeQuery(patch);
  }, [setTradeQuery]);
  const handleFocusTrade = useCallback((trade: BacktestTradeRow) => {
    setChartError('');
    void focusTradeOnChart(trade).then(setChartError);
  }, []);
  const handleExport = useCallback(async (format: 'csv' | 'html') => {
    if (!run || !run.complete || run.phase !== 'ended' || !databasePath || exporting) return;
    setExporting(true);
    setExportMessage({ text: '', failed: false });
    const baseName = (run.strategyName || 'backtest')
      .replace(/[^A-Za-z0-9_-]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 60) || 'backtest';
    try {
      const payload = {
        expectedDatabasePath: databasePath,
        ...(run.savedRun ? { savedRunId: run.savedRun.id } : { runId: run.runId }),
        strategyName: run.strategyName || 'Backtest Strategy',
        scopeText: describeScope(run.scope),
        suggestedFileName: format === 'csv' ? `${baseName}_trades.csv` : `${baseName}_tearsheet.html`,
      };
      const result = format === 'csv'
        ? await exportBacktestTradesCsv(payload)
        : await exportBacktestTearsheetHtml(payload);
      if (result.cancelled) {
        setExportMessage({ text: '', failed: false });
      } else {
        const suffix = result.tradesCut ? ' (kept trades were truncated).' : '.';
        setExportMessage({
          text: `Exported ${countText(result.exportedRows)} rows to ${result.filePath ?? ''}${suffix}`,
          failed: false,
        });
      }
    } catch (reason) {
      setExportMessage({ text: toBacktestError(reason).message, failed: true });
    } finally {
      setExporting(false);
    }
  }, [run, databasePath, exporting]);
  const toggleCompareId = useCallback((id: string) => {
    setSelectedCompareIds((current) => {
      if (current.includes(id)) return current.filter((item) => item !== id);
      if (current.length >= 2) return [current[1]!, id];
      return [...current, id];
    });
  }, []);
  const handleCompareSelected = useCallback(async () => {
    if (!databasePath || selectedCompareIds.length !== 2) return;
    setSavedRunsError('');
    try {
      const result = await compareSavedBacktestRuns({
        expectedDatabasePath: databasePath,
        runA: { kind: 'saved', savedRunId: selectedCompareIds[0]! },
        runB: { kind: 'saved', savedRunId: selectedCompareIds[1]! },
      });
      setComparison(result);
    } catch (reason) {
      setSavedRunsError(toBacktestError(reason).message);
    }
  }, [databasePath, selectedCompareIds]);
  const handleCompareWithCurrent = useCallback(async () => {
    if (!databasePath || selectedCompareIds.length !== 1 || !run || !run.complete || run.complete.cancelled || run.savedRun) return;
    setSavedRunsError('');
    try {
      const result = await compareSavedBacktestRuns({
        expectedDatabasePath: databasePath,
        runA: { kind: 'saved', savedRunId: selectedCompareIds[0]! },
        runB: { kind: 'current', runId: run.runId },
      });
      setComparison(result);
    } catch (reason) {
      setSavedRunsError(toBacktestError(reason).message);
    }
  }, [databasePath, selectedCompareIds, run]);

  // --- The saved strategies ----------------------------------------------------------------

  const saved = strategies.find(({ id }) => id === strategy.id);
  const changed = !isSameStrategy(strategy, saved ?? newStrategy(strategy.id));
  const mayLeave = async () => !changed || confirm('The changes to this strategy are not saved. Leave them?');
  const change = async (action: Promise<BacktestStrategy[]>, text: string): Promise<BacktestStrategy[] | null> => {
    try {
      const all = await action;
      setStrategies(all);
      setStrategyMessage({ text, failed: false });
      return all;
    } catch (reason) {
      setStrategyMessage({ text: toBacktestError(reason).message, failed: true });
      return null;
    }
  };
  // Escape closes the window too, also from a field.
  const close = async () => { if (await mayLeave()) onClose(); };
  const load = async (id: string) => {
    if (id === strategy.id || !(await mayLeave())) return;
    setStrategy(strategies.find((item) => item.id === id) ?? newStrategy(crypto.randomUUID()));
    setStrategyMessage({ text: '', failed: false });
  };
  const loadTemplate = async (templateId: string) => {
    const template = BACKTEST_STARTER_TEMPLATES.find((item) => item.id === templateId);
    if (!template || !(await mayLeave())) return;
    setStrategy(template.create(crypto.randomUUID()));
    setStrategyMessage({ text: `Loaded template "${template.name}" (not saved yet).`, failed: false });
  };
  const save = async () => {
    const all = await change(saveStrategy(strategy), 'Strategy saved.');
    const now = all?.find(({ id }) => id === strategy.id);
    // Only the name is tidied by saving. What was typed meanwhile stays.
    if (now) setStrategy((current) => (current.id === now.id && current.name === strategy.name ? { ...current, name: now.name } : current));
  };
  const remove = async () => {
    if (!saved || !(await confirm(`Delete the strategy "${saved.name}"?`))) return;
    if (await change(deleteStrategy(saved.id), 'Strategy deleted.')) setStrategy(newStrategy(crypto.randomUUID()));
  };

  // --- The saved runs (Phase B6) -----------------------------------------------------------

  const handleSaveRun = useCallback(async () => {
    if (!run || !run.complete || run.complete.cancelled || run.savedRun || !databasePath || savingRun) return;
    const trimmed = saveRunName.trim();
    if (!trimmed) return;
    setSavingRun(true);
    setSaveRunMessage({ text: '', failed: false });
    try {
      await saveBacktestRun({
        expectedDatabasePath: databasePath,
        runId: run.runId,
        name: trimmed,
        scopeText: describeScope(run.scope),
      });
      setSaveRunMessage({ text: 'Run saved.', failed: false });
      await refreshSavedRuns(databasePath);
    } catch (reason) {
      setSaveRunMessage({ text: toBacktestError(reason).message, failed: true });
    } finally {
      setSavingRun(false);
    }
  }, [run, databasePath, savingRun, saveRunName, refreshSavedRuns]);

  const handleOpenSavedRun = useCallback(async (savedRunId: string) => {
    if (!databasePath || running) return;
    setChartError('');
    setSavedRunsError('');
    try {
      const opened = await openSavedBacktestRun({ expectedDatabasePath: databasePath, savedRunId });
      openSavedRun(opened, databasePath);
    } catch (reason) {
      setSavedRunsError(toBacktestError(reason).message);
    }
  }, [databasePath, running, openSavedRun]);

  const handleRenameSavedRun = useCallback(async (savedRunId: string, nextName: string) => {
    if (!databasePath) return;
    const trimmed = nextName.trim();
    if (!trimmed) return;
    setSavedRunsError('');
    try {
      await renameSavedBacktestRun({ expectedDatabasePath: databasePath, savedRunId, name: trimmed });
      await refreshSavedRuns(databasePath);
      if (run?.savedRun?.id === savedRunId) {
        const opened = await openSavedBacktestRun({ expectedDatabasePath: databasePath, savedRunId });
        openSavedRun(opened, databasePath);
      }
    } catch (reason) {
      setSavedRunsError(toBacktestError(reason).message);
    }
  }, [databasePath, refreshSavedRuns, run?.savedRun?.id, openSavedRun]);

  const handleDeleteSavedRun = useCallback(async (summary: SavedBacktestRunSummary) => {
    if (!databasePath) return;
    if (!(await confirm(`Delete the saved run "${summary.name}"?`))) return;
    setSavedRunsError('');
    try {
      await deleteSavedBacktestRun({ expectedDatabasePath: databasePath, savedRunId: summary.id });
      if (run?.savedRun?.id === summary.id) discard();
      await refreshSavedRuns(databasePath);
    } catch (reason) {
      setSavedRunsError(toBacktestError(reason).message);
    }
  }, [databasePath, confirm, run?.savedRun?.id, discard, refreshSavedRuns]);

  const handleLoadSavedStrategy = async () => {
    if (!run?.savedRun) return;
    if (!(await mayLeave())) return;
    const { strategy: loaded, warnings } = strategyFromRequest(
      run.request,
      crypto.randomUUID(),
      run.savedRun.name,
    );
    setStrategy(loaded);
    setDates({
      fromDate: run.request.fromDate !== undefined ? dateText(run.request.fromDate) : '',
      toDate: run.request.toDate !== undefined ? dateText(run.request.toDate) : '',
    });
    setTimeFrame(run.request.timeFrame ?? 'D');
    setSquareOffText(minuteText(run.request.squareOffMinute ?? null));
    setMinAverageTurnover(run.request.filters?.minAverageTurnover ?? null);
    setMinClosePrice(run.request.filters?.minClosePrice ?? null);
    setMaxClosePrice(run.request.filters?.maxClosePrice ?? null);
    setRegimeEnabled(Boolean(run.request.filters?.regime));
    if (run.request.filters?.regime) {
      setOwnBenchmark(run.request.filters.regime.benchmark);
    }
    setSecondaryExchange(run.request.secondarySymbol?.exchange ?? '');
    setSecondarySymbol(run.request.secondarySymbol?.symbol ?? '');
    setTurnoverFieldVersion((value) => value + 1);
    setStrategyMessage({
      text: warnings.length > 0 ? warnings.join(' ') : 'Loaded strategy from saved run (not saved yet).',
      failed: false,
    });
  };

  return (
    <FloatingWindow id={WINDOW_ID} onClose={() => void close()}>
      <div style={shellStyle}>
        <div style={formColumnStyle}>
          <div style={formScrollStyle}>
            <StrategySection
              money={money}
              strategy={strategy}
              strategies={strategies}
              rules={rules}
              refusals={refusals}
              changed={changed}
              isIntraday={timeFrame !== 'D'}
              message={strategyMessage}
              onChange={(patch) => setStrategy((current) => ({ ...current, ...patch }))}
              onLoad={(id) => void load(id)}
              onLoadTemplate={(templateId) => void loadTemplate(templateId)}
              onSave={() => void save()}
              onDelete={() => void remove()}
            />
            <SavedRunsSection
              homeExchange={exchange}
              runs={savedRuns}
              activeSavedRunId={run?.savedRun?.id ?? null}
              selectedCompareIds={selectedCompareIds}
              canCompareWithCurrent={Boolean(run && run.complete && !run.complete.cancelled && !run.savedRun && !running)}
              errorText={savedRunsError}
              loading={savedRunsLoading}
              disabled={running || !databasePath}
              onOpen={(id) => void handleOpenSavedRun(id)}
              onRename={handleRenameSavedRun}
              onDelete={(summary) => void handleDeleteSavedRun(summary)}
              onToggleCompare={toggleCompareId}
              onCompareSelected={() => void handleCompareSelected()}
              onCompareWithCurrent={() => void handleCompareWithCurrent()}
            />
          </div>
          <RunSection
            scope={scope}
            target={target}
            watchlists={watchlists}
            selectedWatchlistIds={selectedWatchlistIds}
            exchanges={exchanges}
            exchange={exchange}
            allSeries={allSeries}
            seriesText={seriesText}
            includeInactive={includeInactive}
            minAverageTurnover={minAverageTurnover}
            minClosePrice={minClosePrice}
            maxClosePrice={maxClosePrice}
            regimeEnabled={regimeEnabled}
            regimeExchange={regimeExchange}
            regimeSymbol={regimeSymbol}
            regimeFormula={regimeFormula}
            secondaryExchange={secondaryExchange}
            secondarySymbol={secondarySymbol}
            turnoverFieldVersion={turnoverFieldVersion}
            timeFrame={timeFrame}
            squareOffText={squareOffText}
            dates={dates}
            refusals={refusals}
            running={running}
            cancelling={running && run.cancelRequested}
            canRun={built.request !== null && refusals.length === 0}
            onScopeKind={setScopeKind}
            onToggleWatchlist={toggleWatchlist}
            onExchange={selectExchange}
            onAllSeries={setAllSeries}
            onSeriesText={setSeriesText}
            onIncludeInactive={setIncludeInactive}
            onMinAverageTurnover={setMinAverageTurnover}
            onMinClosePrice={setMinClosePrice}
            onMaxClosePrice={setMaxClosePrice}
            onRegimeEnabled={setRegimeEnabled}
            onRegimeExchange={(name) => setOwnBenchmark({ exchange: name, symbol: regimeSymbol })}
            onRegimeSymbol={(name) => setOwnBenchmark({ exchange: regimeExchange, symbol: name })}
            onRegimeFormula={setRegimeFormula}
            onSecondaryExchange={setSecondaryExchange}
            onSecondarySymbol={setSecondarySymbol}
            onTimeFrame={selectTimeFrame}
            onSquareOffText={setSquareOffText}
            onDates={(patch) => setDates((current) => ({ ...current, ...patch }))}
            onRun={() => void runNow()}
            onCancel={cancel}
          />
        </div>
        <BacktesterResults
          run={run}
          errorText={errorText}
          strategyChanged={
            run !== null
            && !run.savedRun
            && JSON.stringify(built.request ? { ...built.request, runId: run.runId } : null) !== JSON.stringify(run.request)
          }
          marksShown={overlay !== null}
          marksNote={marksNote}
          onShowOnChart={showOnChart}
          onHideMarks={hideMarks}
          onLoadMoreSymbols={() => void loadMoreSymbols()}
          onSymbolQuery={changeSymbolQuery}
          onLoadMore={loadMoreTrades}
          onTradeQuery={changeTradeQuery}
          onFocusTrade={handleFocusTrade}
          exporting={exporting}
          exportMessage={exportMessage}
          onExportCsv={() => void handleExport('csv')}
          onExportHtml={() => void handleExport('html')}
          saveRunName={saveRunName}
          savingRun={savingRun}
          saveRunMessage={saveRunMessage}
          onSaveRunName={setSaveRunName}
          onSaveRun={() => void handleSaveRun()}
          onLoadSavedStrategy={() => void handleLoadSavedStrategy()}
        />
      </div>
      {comparison ? <BacktesterCompareDialog comparison={comparison} homeExchange={exchange} onClose={() => setComparison(null)} /> : null}
      {dialog}
    </FloatingWindow>
  );
}

// --- Strategy --------------------------------------------------------------------------------

interface StrategySectionProps {
  strategy: BacktestStrategy;
  money: MoneyStyle;
  strategies: readonly BacktestStrategy[];
  rules: readonly OwnIntradayRule[];
  refusals: readonly BacktestRefusal[];
  changed: boolean;
  isIntraday?: boolean;
  message: { text: string; failed: boolean };
  onChange: (patch: Partial<BacktestStrategy>) => void;
  /** An empty id asks for a new strategy. */
  onLoad: (id: string) => void;
  onLoadTemplate?: (templateId: string) => void;
  onSave: () => void;
  onDelete: () => void;
}

export function StrategySection({ strategy, money, strategies, rules, refusals, changed, isIntraday = false, message, onChange, onLoad, onLoadTemplate, onSave, onDelete }: StrategySectionProps) {
  const isSaved = strategies.some(({ id }) => id === strategy.id);
  const side: BacktestTradeSide = strategy.side ?? 'long';
  return (
    <section style={sectionStyle} aria-label="Strategy">
      <h3 style={headingStyle}>Strategy</h3>
      <Field label="Saved strategies">
        <select style={inputStyle} value={isSaved ? strategy.id : ''} onChange={(event) => onLoad(event.target.value)}>
          <option value="">New strategy</option>
          {strategies.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
        </select>
      </Field>
      {onLoadTemplate ? (
        <Field label="Load template">
          <select
            style={inputStyle}
            aria-label="Load template"
            value=""
            onChange={(event) => {
              const id = event.target.value;
              if (id) onLoadTemplate(id);
            }}
          >
            <option value="">Choose a starter template...</option>
            {BACKTEST_STARTER_TEMPLATES.map((tpl) => (
              <option key={tpl.id} value={tpl.id} title={tpl.description}>{tpl.name}</option>
            ))}
          </select>
        </Field>
      ) : null}
      <Field label="Name">
        <input style={inputStyle} value={strategy.name} onChange={(event) => onChange({ name: event.target.value })} />
      </Field>
      <div style={buttonRowStyle}>
        <button type="button" style={buttonStyle} disabled={!changed || !strategy.name.trim()} onClick={onSave}>Save</button>
        <button type="button" style={buttonStyle} disabled={!isSaved} onClick={onDelete}>Delete</button>
        <span role="status" style={message.failed ? refusalStyle : hintStyle}>{message.text || (isSaved && changed ? 'Not saved yet.' : '')}</span>
      </div>

      <Field label="Direction">
        <select
          style={inputStyle}
          aria-label="Direction"
          value={side}
          onChange={(event) => {
            const next = event.target.value as BacktestTradeSide;
            if (next !== 'long' && !strategy.shortEntry) {
              onChange({ side: next, shortEntry: { kind: 'signalRule', ruleId: '', rule: null } });
            } else {
              onChange({ side: next });
            }
          }}
        >
          <option value="long">Long only</option>
          <option value="short">Short only</option>
          <option value="both">Long &amp; Short</option>
        </select>
      </Field>
      {side !== 'short' ? (
        <>
          <SourceFields title="Buy when" field="entry" source={strategy.entry} rules={rules} refusals={refusals} onChange={(entry) => { if (entry) onChange({ entry }); }} />
          <SourceFields title="Sell when" field="exit" optional source={strategy.exit} rules={rules} refusals={refusals} onChange={(exit) => onChange({ exit })} />
        </>
      ) : null}
      {side !== 'long' ? (
        <>
          <SourceFields title="Short when" field="shortEntry" optional={false} source={strategy.shortEntry ?? null} rules={rules} refusals={refusals} onChange={(shortEntry) => onChange({ shortEntry })} />
          <SourceFields title="Cover when" field="shortExit" optional source={strategy.shortExit ?? null} rules={rules} refusals={refusals} onChange={(shortExit) => onChange({ shortExit })} />
          {!isIntraday ? (
            <>
              <label style={checkboxRowStyle}>
                <input
                  type="checkbox"
                  checked={Boolean(strategy.allowDailyCashShort)}
                  onChange={(event) => onChange({ allowDailyCashShort: event.target.checked })}
                />
                <span>Allow daily cash short (theoretical / F&amp;O proxy)</span>
              </label>
              <Refusals field="rules.allowDailyCashShort" refusals={refusals} />
            </>
          ) : null}
        </>
      ) : null}

      <div style={gridStyle}>
        <NumberField key={`stop-${strategy.id}`} label="Stop, % below entry" value={strategy.stopLossPct} field="rules.stopLossPct" refusals={refusals} placeholder="None" onChange={(stopLossPct) => onChange({ stopLossPct })} />
        <NumberField key={`target-${strategy.id}`} label="Target, % above entry" value={strategy.targetPct} field="rules.targetPct" refusals={refusals} placeholder="None" onChange={(targetPct) => onChange({ targetPct })} />
        <NumberField key={`bars-${strategy.id}`} label="Maximum bars held" value={strategy.maxHoldingBars} field="rules.maxHoldingBars" refusals={refusals} placeholder="No limit" onChange={(maxHoldingBars) => onChange({ maxHoldingBars })} />
        <NumberField key={`amount-${strategy.id}`} label={moneyLabel('Amount for each trade', money)} value={strategy.tradeAmount} field="rules.tradeAmount" refusals={refusals} onChange={(tradeAmount) => onChange({ tradeAmount })} />
        <Field label="Cost model">
          <select
            style={inputStyle}
            aria-label="Cost model"
            value={strategy.costPreset ?? (strategy.costModel?.kind === 'itemized' ? 'custom' : 'flat')}
            onChange={(event) => {
              const next = event.target.value as BacktestCostPreset;
              if (next === 'flat') {
                onChange({ costPreset: 'flat', costModel: null });
              } else if (next === 'nseDelivery' || next === 'nseIntraday') {
                const preset = INDIA_COST_PRESETS[next];
                onChange({
                  costPreset: next,
                  costModel: { ...preset, slippagePctPerSide: strategy.slippagePctPerSide ?? preset.slippagePctPerSide },
                });
              } else {
                const seed: BacktestItemizedCostModel = strategy.costModel?.kind === 'itemized'
                  ? { ...strategy.costModel }
                  : { ...INDIA_COST_PRESETS.nseDelivery };
                onChange({ costPreset: 'custom', costModel: seed });
              }
            }}
          >
            <option value="flat">Flat % per side</option>
            <option value="nseDelivery">NSE Equity Delivery (CNC)</option>
            <option value="nseIntraday">NSE Equity Intraday (MIS)</option>
            <option value="custom">Custom itemized</option>
          </select>
        </Field>
        <NumberField key={`slip-${strategy.id}`} label="Slippage, % per side" value={strategy.slippagePctPerSide ?? null} field="rules.slippagePctPerSide" refusals={refusals} placeholder="0" onChange={(slippagePctPerSide) => onChange({ slippagePctPerSide })} />
        {(strategy.costPreset ?? 'flat') === 'flat' && strategy.costModel?.kind !== 'itemized' ? (
          <NumberField key={`cost-${strategy.id}`} label="Cost for each side, %" value={strategy.costPctPerSide} field="rules.costPctPerSide" refusals={refusals} onChange={(costPctPerSide) => onChange({ costPctPerSide })} />
        ) : null}
      </div>
      {strategy.costModel?.kind === 'itemized' ? (
        <details style={fieldsetStyle}>
          <summary style={{ ...legendStyle, cursor: 'pointer' }}>Itemized statutory rates (editable)</summary>
          <div style={{ ...gridStyle, marginTop: 6 }}>
            <NumberField key={`cm-bp-${strategy.id}-${strategy.costPreset}`} label="Brokerage, %" value={strategy.costModel.brokeragePct} field="rules.costModel.brokeragePct" refusals={refusals} onChange={(v) => onChange({ costPreset: 'custom', costModel: { ...(strategy.costModel as BacktestItemizedCostModel), brokeragePct: v ?? 0 } })} />
            <NumberField key={`cm-bf-${strategy.id}-${strategy.costPreset}`} label={moneyLabel('Flat brokerage / order', money)} value={strategy.costModel.brokerageFlatPerOrder} field="rules.costModel.brokerageFlatPerOrder" refusals={refusals} onChange={(v) => onChange({ costPreset: 'custom', costModel: { ...(strategy.costModel as BacktestItemizedCostModel), brokerageFlatPerOrder: v ?? 0 } })} />
            <NumberField key={`cm-bc-${strategy.id}-${strategy.costPreset}`} label={moneyLabel('Brokerage cap / order', money)} value={strategy.costModel.brokerageCapPerOrder ?? null} field="rules.costModel.brokerageCapPerOrder" refusals={refusals} placeholder="None" onChange={(v) => onChange({ costPreset: 'custom', costModel: { ...(strategy.costModel as BacktestItemizedCostModel), ...(v === null ? { brokerageCapPerOrder: undefined } : { brokerageCapPerOrder: v }) } })} />
            <NumberField key={`cm-sttb-${strategy.id}-${strategy.costPreset}`} label="STT buy, %" value={strategy.costModel.sttBuyPct} field="rules.costModel.sttBuyPct" refusals={refusals} onChange={(v) => onChange({ costPreset: 'custom', costModel: { ...(strategy.costModel as BacktestItemizedCostModel), sttBuyPct: v ?? 0 } })} />
            <NumberField key={`cm-stts-${strategy.id}-${strategy.costPreset}`} label="STT sell, %" value={strategy.costModel.sttSellPct} field="rules.costModel.sttSellPct" refusals={refusals} onChange={(v) => onChange({ costPreset: 'custom', costModel: { ...(strategy.costModel as BacktestItemizedCostModel), sttSellPct: v ?? 0 } })} />
            <NumberField key={`cm-txn-${strategy.id}-${strategy.costPreset}`} label="Exchange txn, %" value={strategy.costModel.exchangeTxnPct} field="rules.costModel.exchangeTxnPct" refusals={refusals} onChange={(v) => onChange({ costPreset: 'custom', costModel: { ...(strategy.costModel as BacktestItemizedCostModel), exchangeTxnPct: v ?? 0 } })} />
            <NumberField key={`cm-sebi-${strategy.id}-${strategy.costPreset}`} label="SEBI, %" value={strategy.costModel.sebiPct} field="rules.costModel.sebiPct" refusals={refusals} onChange={(v) => onChange({ costPreset: 'custom', costModel: { ...(strategy.costModel as BacktestItemizedCostModel), sebiPct: v ?? 0 } })} />
            <NumberField key={`cm-stamp-${strategy.id}-${strategy.costPreset}`} label="Stamp duty buy, %" value={strategy.costModel.stampBuyPct} field="rules.costModel.stampBuyPct" refusals={refusals} onChange={(v) => onChange({ costPreset: 'custom', costModel: { ...(strategy.costModel as BacktestItemizedCostModel), stampBuyPct: v ?? 0 } })} />
            <NumberField key={`cm-gst-${strategy.id}-${strategy.costPreset}`} label="GST, % (brok+txn+SEBI)" value={strategy.costModel.gstPct} field="rules.costModel.gstPct" refusals={refusals} onChange={(v) => onChange({ costPreset: 'custom', costModel: { ...(strategy.costModel as BacktestItemizedCostModel), gstPct: v ?? 0 } })} />
            <NumberField key={`cm-dp-${strategy.id}-${strategy.costPreset}`} label={moneyLabel('DP charge / sell', money)} value={strategy.costModel.dpChargePerSell} field="rules.costModel.dpChargePerSell" refusals={refusals} onChange={(v) => onChange({ costPreset: 'custom', costModel: { ...(strategy.costModel as BacktestItemizedCostModel), dpChargePerSell: v ?? 0 } })} />
          </div>
          <div style={{ ...hintStyle, marginTop: 4 }}>Editable preset — confirm rates against your broker contract note.</div>
        </details>
      ) : null}
      <label style={checkboxRowStyle}>
        <input
          type="checkbox"
          checked={Boolean(strategy.includeDividends)}
          onChange={(event) => onChange({ includeDividends: event.target.checked })}
        />
        <span>Include dividends as cash (before tax)</span>
      </label>
      <details style={fieldsetStyle}>
        <summary style={{ ...legendStyle, cursor: 'pointer' }}>Advanced stops (optional)</summary>
        <div style={{ ...gridStyle, marginTop: 6 }}>
          <NumberField key={`trail-${strategy.id}`} label="Trailing stop, %" value={strategy.trailingStopPct ?? null} field="rules.trailingStopPct" refusals={refusals} placeholder="None" onChange={(trailingStopPct) => onChange({ trailingStopPct })} />
          <NumberField key={`be-trig-${strategy.id}`} label="Breakeven trigger, %" value={strategy.breakevenTriggerPct ?? null} field="rules.breakevenTriggerPct" refusals={refusals} placeholder="None" onChange={(breakevenTriggerPct) => onChange({ breakevenTriggerPct })} />
          <NumberField key={`be-off-${strategy.id}`} label="Breakeven offset, %" value={strategy.breakevenOffsetPct ?? null} field="rules.breakevenOffsetPct" refusals={refusals} placeholder="0" onChange={(breakevenOffsetPct) => onChange({ breakevenOffsetPct })} />
          <NumberField key={`atr-per-${strategy.id}`} label="ATR period" value={strategy.atrPeriod ?? null} field="rules.atrPeriod" refusals={refusals} placeholder="14" onChange={(atrPeriod) => onChange({ atrPeriod })} />
          <NumberField key={`atr-stop-${strategy.id}`} label="ATR stop mult" value={strategy.atrStopMult ?? null} field="rules.atrStopMult" refusals={refusals} placeholder="None" onChange={(atrStopMult) => onChange({ atrStopMult })} />
          <NumberField key={`atr-tgt-${strategy.id}`} label="ATR target mult" value={strategy.atrTargetMult ?? null} field="rules.atrTargetMult" refusals={refusals} placeholder="None" onChange={(atrTargetMult) => onChange({ atrTargetMult })} />
          <NumberField key={`atr-trail-${strategy.id}`} label="ATR trailing mult" value={strategy.atrTrailingMult ?? null} field="rules.atrTrailingMult" refusals={refusals} placeholder="None" onChange={(atrTrailingMult) => onChange({ atrTrailingMult })} />
        </div>
        <div style={{ ...hintStyle, marginTop: 4 }}>Updated at bar close; active from next bar.</div>
      </details>
      <div style={hintStyle}>Buys at the next day&apos;s open. When a stop and a target lie in one bar, the stop counts.</div>
    </section>
  );
}

interface SourceFieldsProps {
  title: string;
  field: 'entry' | 'exit' | 'shortEntry' | 'shortExit';
  optional?: boolean;
  source: StrategySource | null;
  rules: readonly OwnIntradayRule[];
  refusals: readonly BacktestRefusal[];
  onChange: (source: StrategySource | null) => void;
}

function SourceFields({ title, field, optional = false, source, rules, refusals, onChange }: SourceFieldsProps) {
  const setKind = (kind: string) => {
    if (kind === 'signalRule') onChange({ kind, ruleId: '', rule: null });
    else if (kind === 'formula') onChange({ kind, formula: '', condition: '' });
    else if (kind === 'pattern') onChange({ kind, id: '' });
    else onChange(null);
  };
  return (
    <fieldset style={fieldsetStyle}>
      <legend style={legendStyle}>{title}</legend>
      <select style={inputStyle} aria-label={`${title}: from`} value={source?.kind ?? ''} onChange={(event) => setKind(event.target.value)}>
        {optional ? <option value="">No exit signal</option> : null}
        <option value="signalRule">Signal rule</option>
        <option value="formula">Formula</option>
        {field === 'entry' || field === 'shortEntry' ? <option value="pattern">Pattern</option> : null}
      </select>
      {source?.kind === 'signalRule' ? <RuleFields title={title} source={source} rules={rules} onChange={onChange} /> : null}
      {source?.kind === 'formula' ? <FormulaFields title={title} source={source} onChange={onChange} /> : null}
      {source?.kind === 'pattern' ? <PatternFields title={title} source={source} onChange={onChange} /> : null}
      <Refusals field={field} refusals={refusals} />
    </fieldset>
  );
}

function PatternFields({ title, source, onChange }: {
  title: string;
  source: Extract<StrategySource, { kind: 'pattern' }>;
  onChange: (source: StrategySource) => void;
}) {
  const [query, setQuery] = useState('');
  const filtered = useMemo(() => filterBacktestPatterns(query), [query]);
  const selectedOutside = source.id && !filtered.some(({ id }) => id === source.id)
    ? BACKTEST_BULLISH_PATTERNS.find(({ id }) => id === source.id) ?? null
    : null;
  return (
    <>
      <input
        type="search"
        style={inputStyle}
        aria-label={`${title}: search patterns`}
        placeholder="Search patterns..."
        value={query}
        onChange={(event) => setQuery(event.target.value)}
      />
      <select
        style={inputStyle}
        aria-label={`${title}: pattern`}
        value={source.id}
        onChange={(event) => onChange({ kind: 'pattern', id: event.target.value })}
      >
        <option value="">Choose a pattern</option>
        {selectedOutside ? (
          <option value={selectedOutside.id}>{`${selectedOutside.name} (${selectedOutside.category})`}</option>
        ) : null}
        {source.id && !selectedOutside && !filtered.some(({ id }) => id === source.id) ? (
          <option value={source.id}>{source.id}</option>
        ) : null}
        {filtered.map(({ id, name, category }) => (
          <option key={id} value={id}>{`${name} (${category})`}</option>
        ))}
      </select>
      <div style={hintStyle}>Bullish chart and candlestick patterns only. Enters at the next day&apos;s open on the first bar of a match.</div>
    </>
  );
}

function RuleFields({ title, source, rules, onChange }: {
  title: string;
  source: Extract<StrategySource, { kind: 'signalRule' }>;
  rules: readonly OwnIntradayRule[];
  onChange: (source: StrategySource) => void;
}) {
  const current = rules.find(({ id }) => id === source.ruleId);
  const choose = (id: string) => onChange({ kind: 'signalRule', ruleId: id, rule: rules.find((rule) => rule.id === id)?.definition ?? null });
  const isOther = source.rule !== null && (!current?.definition || JSON.stringify(current.definition) !== JSON.stringify(source.rule));
  return (
    <>
      <select style={inputStyle} aria-label={`${title}: signal rule`} value={source.ruleId} onChange={(event) => choose(event.target.value)}>
        <option value="">Choose a signal rule</option>
        {source.ruleId && !current ? <option value={source.ruleId}>{source.rule?.label ?? 'A rule that is gone'}</option> : null}
        {rules.map(({ id, label, refusal }) => <option key={id} value={id}>{refusal ? `${label} (cannot be used)` : label}</option>)}
      </select>
      {rules.length === 0 ? <div style={hintStyle}>Make a signal rule in the Signals window first, or use a formula.</div> : null}
      {source.rule === null && current?.refusal ? <div style={refusalStyle}>{current.refusal}</div> : null}
      {source.rule !== null && !isOther && current ? <div style={hintStyle}>{current.hint}</div> : null}
      {isOther ? (
        <div style={hintStyle}>
          {`The strategy keeps its own copy of "${source.rule?.label}". ${current ? 'The rule in the Signals window is different now.' : 'The rule is no longer in the Signals window.'} `}
          {current?.definition ? <button type="button" style={buttonStyle} onClick={() => choose(current.id)}>Use the rule as it is now</button> : null}
        </div>
      ) : null}
    </>
  );
}

function FormulaFields({ title, source, onChange }: {
  title: string;
  source: Extract<StrategySource, { kind: 'formula' }>;
  onChange: (source: StrategySource) => void;
}) {
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const { conditions } = useMemo(() => formulaConditions(source.formula), [source.formula]);
  const isListed = conditions.some((name) => name === source.condition);
  const setFormula = (formula: string) => {
    const found = formulaConditions(formula).conditions;
    // With one condition there is nothing to choose.
    onChange({ ...source, formula, condition: found.length === 1 ? found[0]! : source.condition });
  };
  const insertSnippet = (snippet: string) => {
    const el = textareaRef.current;
    if (!el) {
      setFormula(source.formula ? `${source.formula}${snippet}` : snippet);
      return;
    }
    const start = el.selectionStart ?? source.formula.length;
    const end = el.selectionEnd ?? start;
    const next = `${source.formula.slice(0, start)}${snippet}${source.formula.slice(end)}`;
    setFormula(next);
    const caret = start + snippet.length;
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(caret, caret);
    });
  };
  return (
    <>
      <textarea
        ref={textareaRef}
        rows={4}
        spellCheck={false}
        style={formulaStyle}
        aria-label={`${title}: formula`}
        placeholder={'MA = sma(close, 50)\nBUY = crossover(close, MA)'}
        value={source.formula}
        onChange={(event) => setFormula(event.target.value)}
      />
      <div style={chipRowStyle} aria-label={`${title}: formula chips`}>
        {BACKTEST_FORMULA_CHIPS.map((chip) => (
          <button
            key={chip.label}
            type="button"
            style={chipButtonStyle}
            title={chip.description}
            onClick={() => insertSnippet(chip.snippet)}
          >
            {chip.label}
          </button>
        ))}
      </div>
      <select style={inputStyle} aria-label={`${title}: condition`} value={source.condition} onChange={(event) => onChange({ ...source, condition: event.target.value })}>
        <option value="">Choose a condition</option>
        {source.condition && !isListed ? <option value={source.condition}>{source.condition}</option> : null}
        {conditions.map((name) => <option key={name} value={name}>{name}</option>)}
      </select>
      <div style={hintStyle} data-testid="backtest-formula-hint">{BACKTEST_FORMULA_HINT}</div>
    </>
  );
}

// --- Saved runs ------------------------------------------------------------------------------

interface SavedRunsSectionProps {
  runs: readonly SavedBacktestRunSummary[];
  /** For the money of a run over watchlists, whose text names no exchange. */
  homeExchange?: string;
  activeSavedRunId: string | null;
  selectedCompareIds?: readonly string[];
  canCompareWithCurrent?: boolean;
  errorText: string;
  loading: boolean;
  disabled: boolean;
  onOpen: (id: string) => void;
  onRename: (id: string, name: string) => Promise<void>;
  onDelete: (summary: SavedBacktestRunSummary) => void;
  onToggleCompare?: (id: string) => void;
  onCompareSelected?: () => void;
  onCompareWithCurrent?: () => void;
}

export function SavedRunsSection({
  runs, homeExchange = '', activeSavedRunId, selectedCompareIds = [], canCompareWithCurrent = false,
  errorText, loading, disabled, onOpen, onRename, onDelete,
  onToggleCompare, onCompareSelected, onCompareWithCurrent,
}: SavedRunsSectionProps) {
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameText, setRenameText] = useState('');
  const startRename = (summary: SavedBacktestRunSummary) => {
    setRenamingId(summary.id);
    setRenameText(summary.name);
  };
  const submitRename = async () => {
    if (!renamingId || !renameText.trim()) return;
    const id = renamingId;
    const next = renameText.trim();
    setRenamingId(null);
    await onRename(id, next);
  };
  return (
    <section style={sectionStyle} aria-label="Saved runs">
      <div style={savedRunTitleRowStyle}>
        <h3 style={headingStyle}>Saved runs</h3>
        {(onCompareSelected || onCompareWithCurrent) && runs.length > 0 ? (
          <div style={buttonRowStyle}>
            {onCompareSelected ? (
              <button
                type="button"
                style={smallSavedButtonStyle}
                disabled={disabled || selectedCompareIds.length !== 2}
                onClick={onCompareSelected}
              >
                {`Compare (${selectedCompareIds.length}/2)`}
              </button>
            ) : null}
            {onCompareWithCurrent && canCompareWithCurrent && selectedCompareIds.length === 1 ? (
              <button
                type="button"
                style={smallSavedButtonStyle}
                disabled={disabled}
                onClick={onCompareWithCurrent}
              >
                Compare with current
              </button>
            ) : null}
          </div>
        ) : null}
      </div>
      {errorText ? <div role="alert" style={refusalStyle} data-testid="backtest-saved-runs-error">{errorText}</div> : null}
      {loading && runs.length === 0 ? <div style={hintStyle}>Loading saved runs...</div> : null}
      {!loading && !errorText && runs.length === 0 ? <div style={hintStyle}>No saved runs in this database.</div> : null}
      {runs.length > 0 ? (
        <div style={savedRunsListStyle}>
          {runs.map((item) => {
            const isRenaming = renamingId === item.id;
            const isActive = activeSavedRunId === item.id;
            const checked = selectedCompareIds.includes(item.id);
            return (
              <div key={item.id} style={savedRunItemStyle}>
                {isRenaming ? (
                  <div style={buttonRowStyle}>
                    <input
                      style={{ ...inputStyle, flex: 1 }}
                      aria-label="New name for saved run"
                      value={renameText}
                      onChange={(event) => setRenameText(event.target.value)}
                    />
                    <button type="button" style={smallSavedButtonStyle} disabled={!renameText.trim()} onClick={() => void submitRename()}>Save</button>
                    <button type="button" style={smallSavedButtonStyle} onClick={() => setRenamingId(null)}>Cancel</button>
                  </div>
                ) : (
                  <>
                    <div style={savedRunTitleRowStyle}>
                      <label style={{ display: 'flex', alignItems: 'center', gap: 6, cursor: onToggleCompare ? 'pointer' : 'default' }}>
                        {onToggleCompare ? (
                          <input
                            type="checkbox"
                            aria-label={`Select ${item.name} to compare`}
                            checked={checked}
                            disabled={disabled}
                            onChange={() => onToggleCompare(item.id)}
                          />
                        ) : null}
                        <strong style={{ fontSize: 12, fontWeight: isActive ? 700 : 600 }}>{item.name}</strong>
                      </label>
                      <span style={hintStyle}>{item.savedAtUtc.slice(0, 10)}</span>
                    </div>
                    <div style={hintStyle}>
                      {`${item.scopeText} · ${item.timeFrame ?? 'D'} · ${countText(item.closedTrades)} closed · ${moneyText(item.totalProfit, moneyStyleOf([exchangeOfScopeText(item.scopeText) ?? homeExchange]))}`}
                    </div>
                    <div style={buttonRowStyle}>
                      <button type="button" style={smallSavedButtonStyle} disabled={disabled} onClick={() => onOpen(item.id)}>Open</button>
                      <button type="button" style={smallSavedButtonStyle} disabled={disabled} onClick={() => startRename(item)}>Rename</button>
                      <button type="button" style={smallSavedButtonStyle} disabled={disabled} onClick={() => onDelete(item)}>Delete</button>
                    </div>
                  </>
                )}
              </div>
            );
          })}
        </div>
      ) : null}
    </section>
  );
}

// --- Run -------------------------------------------------------------------------------------

interface RunSectionProps {
  scope: BacktestScope;
  target: BacktestTarget | null;
  watchlists: readonly Watchlist[];
  selectedWatchlistIds: readonly number[];
  exchanges: readonly string[];
  exchange: string;
  allSeries: boolean;
  seriesText: string;
  includeInactive: boolean;
  minAverageTurnover: number | null;
  minClosePrice?: number | null;
  maxClosePrice?: number | null;
  regimeEnabled?: boolean;
  regimeExchange?: string;
  regimeSymbol?: string;
  regimeFormula?: string;
  secondaryExchange?: string;
  secondarySymbol?: string;
  turnoverFieldVersion?: number;
  timeFrame: string;
  squareOffText: string;
  dates: { fromDate: string; toDate: string };
  refusals: readonly BacktestRefusal[];
  running: boolean;
  cancelling: boolean;
  canRun: boolean;
  onScopeKind: (kind: BacktestScope['kind']) => void;
  onToggleWatchlist: (id: number) => void;
  onExchange: (exchange: string) => void;
  onAllSeries: (all: boolean) => void;
  onSeriesText: (text: string) => void;
  onIncludeInactive: (include: boolean) => void;
  onMinAverageTurnover: (value: number | null) => void;
  onMinClosePrice?: (value: number | null) => void;
  onMaxClosePrice?: (value: number | null) => void;
  onRegimeEnabled?: (enabled: boolean) => void;
  onRegimeExchange?: (exchange: string) => void;
  onRegimeSymbol?: (symbol: string) => void;
  onRegimeFormula?: (formula: string) => void;
  onSecondaryExchange?: (exchange: string) => void;
  onSecondarySymbol?: (symbol: string) => void;
  onTimeFrame: (tf: string) => void;
  onSquareOffText: (text: string) => void;
  onDates: (patch: Partial<{ fromDate: string; toDate: string }>) => void;
  onRun: () => void;
  onCancel: () => void;
}

/** The money of what is tested, or of the chosen exchange while nothing is. */
function moneyOfScope(scope: BacktestScope, exchange: string): MoneyStyle {
  const exchanges = scopeExchanges(scope);
  return moneyStyleOf(exchanges.length > 0 ? exchanges : [exchange]);
}

/** The fields that say themselves what is refused. A reason for anything else stands beside the button. */
const FIELDS_WITH_REASONS = ['entry', 'exit', 'shortEntry', 'shortExit', 'rules', 'fromDate', 'toDate', 'filters', 'universe', 'timeFrame', 'squareOffMinute', 'secondarySymbol'];

export function RunSection({
  scope, target, watchlists, selectedWatchlistIds, exchanges, exchange, allSeries, seriesText, includeInactive,
  minAverageTurnover, minClosePrice = null, maxClosePrice = null,
  regimeEnabled = false, regimeExchange = '', regimeSymbol = '', regimeFormula = 'close > sma(close, 200)',
  secondaryExchange = '', secondarySymbol = '',
  turnoverFieldVersion = 0, timeFrame, squareOffText, dates, refusals, running, cancelling, canRun,
  onScopeKind, onToggleWatchlist, onExchange, onAllSeries, onSeriesText, onIncludeInactive, onMinAverageTurnover,
  onMinClosePrice, onMaxClosePrice, onRegimeEnabled, onRegimeExchange, onRegimeSymbol, onRegimeFormula,
  onSecondaryExchange, onSecondarySymbol,
  onTimeFrame, onSquareOffText, onDates, onRun, onCancel,
}: RunSectionProps) {
  const money = moneyOfScope(scope, exchange);
  const others = refusals.filter(({ field }) => !FIELDS_WITH_REASONS.some((own) => isField(field, own)));
  const isIntraday = timeFrame !== 'D';
  return (
    <section style={runSectionStyle} aria-label="Run">
      <div style={runFieldsStyle}>
        <h3 style={headingStyle}>Run</h3>
        <div style={gridStyle}>
          <Field label="Time frame">
            <select
              style={inputStyle}
              aria-label="Time frame"
              value={timeFrame}
              onChange={(event) => onTimeFrame(event.target.value)}
            >
              <option value="D">Daily (D)</option>
              {INTRADAY_TIMEFRAMES.map((tf) => <option key={tf} value={tf}>{tf}</option>)}
            </select>
            <Refusals field="timeFrame" refusals={refusals} />
          </Field>
          {isIntraday ? (
            <Field label="Square off at (market clock)">
              <input
                style={inputStyle}
                aria-label="Square off at (market clock)"
                value={squareOffText}
                placeholder="15:15"
                onChange={(event) => onSquareOffText(event.target.value)}
              />
              <Refusals field="squareOffMinute" refusals={refusals} />
            </Field>
          ) : null}
        </div>
        <Field label="Run on">
          <select
            style={inputStyle}
            aria-label="Run on"
            value={scope.kind}
            onChange={(event) => onScopeKind(event.target.value as BacktestScope['kind'])}
          >
            <option value="chart">Active chart symbol</option>
            <option value="watchlists">Watchlists</option>
            <option value="exchange">Whole exchange</option>
          </select>
        </Field>
        {scope.kind === 'chart' ? (
          <div style={{ fontSize: 12 }}>
            {target ? <>Symbol of the active chart: <strong>{`${target.exchange}:${target.symbol}`}</strong>{`, ${isIntraday ? `${timeFrame} bars` : 'daily bars'}`}</> : 'There is no symbol on the active chart.'}
          </div>
        ) : null}
        {scope.kind === 'watchlists' ? (
          <div style={watchlistBoxStyle}>
            {watchlists.length === 0 ? (
              <div style={hintStyle}>No watchlists in this database.</div>
            ) : (
              watchlists.map((list) => (
                <label key={list.id} style={checkboxRowStyle}>
                  <input
                    type="checkbox"
                    checked={selectedWatchlistIds.includes(list.id)}
                    onChange={() => onToggleWatchlist(list.id)}
                  />
                  <span>{`${list.name} (${countText(list.items.length)})`}</span>
                </label>
              ))
            )}
            <div style={hintStyle}>{`Unique symbols selected: ${countText(scope.targets.length)}`}</div>
          </div>
        ) : null}
        {scope.kind === 'exchange' ? (
          <>
            <Field label="Exchange">
              <select style={inputStyle} aria-label="Exchange" value={exchange} onChange={(event) => onExchange(event.target.value)}>
                {exchanges.length === 0 ? <option value="">No exchanges available</option> : null}
                {exchanges.map((name) => <option key={name} value={name}>{name}</option>)}
              </select>
              <Refusals field="universe" refusals={refusals} />
            </Field>
            <label style={checkboxRowStyle}>
              <input type="checkbox" checked={allSeries} onChange={(event) => onAllSeries(event.target.checked)} />
              <span>All series</span>
            </label>
            {!allSeries ? (
              <Field label="Series (comma separated)">
                <input style={inputStyle} value={seriesText} onChange={(event) => onSeriesText(event.target.value)} placeholder={defaultSeriesForExchange(exchange).join(', ')} />
              </Field>
            ) : null}
            <label style={checkboxRowStyle}>
              <input type="checkbox" checked={includeInactive} onChange={(event) => onIncludeInactive(event.target.checked)} />
              <span>Include stopped shares</span>
            </label>
          </>
        ) : null}
        <NumberField
          key={`turnover-${turnoverFieldVersion}`}
          label={`${moneyLabel('Min 20-bar average turnover', money)} (about)`}
          value={minAverageTurnover}
          field="filters.minAverageTurnover"
          refusals={refusals}
          placeholder="No limit"
          onChange={onMinAverageTurnover}
        />
        <div style={hintStyle}>About: demergers and rights change the adjusted price and not the volume.</div>
        {(onMinClosePrice || onMaxClosePrice) ? (
          <div style={gridStyle}>
            <NumberField
              key={`minclose-${turnoverFieldVersion}`}
              label={moneyLabel('Min close', money)}
              value={minClosePrice}
              field="filters.minClosePrice"
              refusals={refusals}
              placeholder="No limit"
              onChange={(value) => onMinClosePrice?.(value)}
            />
            <NumberField
              key={`maxclose-${turnoverFieldVersion}`}
              label={moneyLabel('Max close', money)}
              value={maxClosePrice}
              field="filters.maxClosePrice"
              refusals={refusals}
              placeholder="No limit"
              onChange={(value) => onMaxClosePrice?.(value)}
            />
          </div>
        ) : null}
        {onRegimeEnabled ? (
          <fieldset style={fieldsetStyle}>
            <label style={checkboxRowStyle}>
              <input
                type="checkbox"
                checked={regimeEnabled}
                onChange={(event) => onRegimeEnabled(event.target.checked)}
              />
              <span>Market regime filter (entry only)</span>
            </label>
            {regimeEnabled ? (
              <>
                <div style={gridStyle}>
                  <Field label="Benchmark exchange">
                    <input
                      style={inputStyle}
                      aria-label="Benchmark exchange"
                      value={regimeExchange}
                      placeholder="NSE_INDEX"
                      onChange={(event) => onRegimeExchange?.(event.target.value)}
                    />
                  </Field>
                  <Field label="Benchmark symbol">
                    <input
                      style={inputStyle}
                      aria-label="Benchmark symbol"
                      value={regimeSymbol}
                      placeholder="NIFTY"
                      onChange={(event) => onRegimeSymbol?.(event.target.value)}
                    />
                  </Field>
                </div>
                <Refusals field="filters.regime.benchmark" refusals={refusals} />
                <Field label="Regime formula (true = allow entries)">
                  <input
                    style={formulaStyle}
                    aria-label="Regime formula"
                    value={regimeFormula}
                    placeholder="close > sma(close, 200)"
                    onChange={(event) => onRegimeFormula?.(event.target.value)}
                  />
                </Field>
                <Refusals field="filters.regime.expression" refusals={refusals} />
                <div style={hintStyle}>Entries are blocked on false or missing benchmark dates. Exits are never blocked.</div>
              </>
            ) : null}
          </fieldset>
        ) : null}
        {(onSecondaryExchange || onSecondarySymbol) ? (
          <fieldset style={fieldsetStyle}>
            <legend style={legendStyle}>Secondary peer symbol (optional)</legend>
            <div style={gridStyle}>
              <Field label="Secondary exchange">
                <input
                  style={inputStyle}
                  aria-label="Secondary exchange"
                  value={secondaryExchange}
                  placeholder="NSE"
                  onChange={(event) => onSecondaryExchange?.(event.target.value)}
                />
              </Field>
              <Field label="Secondary symbol">
                <input
                  style={inputStyle}
                  aria-label="Secondary symbol"
                  value={secondarySymbol}
                  placeholder="BANKNIFTY"
                  onChange={(event) => onSecondarySymbol?.(event.target.value)}
                />
              </Field>
            </div>
            <Refusals field="secondarySymbol" refusals={refusals} />
            <div style={hintStyle}>Optional peer for ict_smt_div (strict date/timestamp alignment, no forward-fill).</div>
          </fieldset>
        ) : null}
        <div style={gridStyle}>
          <Field label="From (empty: the first bar)">
            <input type="date" style={inputStyle} value={dates.fromDate} onChange={(event) => onDates({ fromDate: event.target.value })} />
            <Refusals field="fromDate" refusals={refusals} />
          </Field>
          <Field label="To (empty: the last bar)">
            <input type="date" style={inputStyle} value={dates.toDate} onChange={(event) => onDates({ toDate: event.target.value })} />
            <Refusals field="toDate" refusals={refusals} />
          </Field>
        </div>
        {others.map(({ field, message }) => <div key={`${field}:${message}`} style={refusalStyle}>{message}</div>)}
      </div>
      <div style={runActionsStyle}>
        <button type="button" style={primaryButtonStyle} disabled={!canRun || running} onClick={onRun}>Run backtest</button>
        <button type="button" style={buttonStyle} disabled={!running || cancelling} onClick={onCancel}>{cancelling ? 'Cancelling...' : 'Cancel'}</button>
        {!canRun && !running ? <span style={hintStyle}>The reasons it cannot run stand beside the fields.</span> : null}
      </div>
    </section>
  );
}

// --- Parts -----------------------------------------------------------------------------------

/** `entry.expression.left` belongs to `entry`. */
function isField(field: string, own: string): boolean {
  return field === own || field.startsWith(`${own}.`);
}

function Refusals({ field, refusals }: { field: string; refusals: readonly BacktestRefusal[] }) {
  return (
    <>
      {refusals.filter((refusal) => isField(refusal.field, field)).map(({ field: at, message }) => (
        <span key={`${at}:${message}`} style={refusalStyle}>{message}</span>
      ))}
    </>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label style={fieldStyle}>
      <span style={labelStyle}>{label}</span>
      {children}
    </label>
  );
}

function NumberField({ label, value, field, refusals, placeholder, onChange }: {
  label: string;
  value: number | null;
  field: string;
  refusals: readonly BacktestRefusal[];
  placeholder?: string;
  onChange: (value: number | null) => void;
}) {
  const id = useId();
  // The text stays as it was typed. A text that is no number is refused and not left out.
  const [text, setText] = useState(value === null || Number.isNaN(value) ? '' : String(value));
  return (
    <div style={fieldStyle}>
      <label htmlFor={id} style={labelStyle}>{label}</label>
      <input
        id={id}
        inputMode="decimal"
        style={inputStyle}
        value={text}
        placeholder={placeholder}
        onChange={(event) => { setText(event.target.value); onChange(parseTypedNumber(event.target.value)); }}
      />
      <Refusals field={field} refusals={refusals} />
    </div>
  );
}

const shellStyle: React.CSSProperties = { display: 'grid', gridTemplateColumns: 'minmax(300px, 360px) minmax(0, 1fr)', flex: 1, minHeight: 0, color: 'var(--text)' };
const formColumnStyle: React.CSSProperties = { display: 'flex', flexDirection: 'column', borderRight: '1px solid var(--border)', minHeight: 0 };
// The Run section stays in view below the strategy. It takes at most half of the column, so that its
// fields never squeeze the strategy away; each part scrolls by itself and the buttons stay in place.
const formScrollStyle: React.CSSProperties = { flex: '1 1 50%', overflowY: 'auto', minHeight: '50%' };
const runSectionStyle: React.CSSProperties = { display: 'flex', flexDirection: 'column', flex: '0 1 auto', minHeight: 0, borderTop: '1px solid var(--border)' };
const runFieldsStyle: React.CSSProperties = { display: 'flex', flexDirection: 'column', gap: 8, padding: '12px 12px 8px', flex: '0 1 auto', minHeight: 0, overflowY: 'auto' };
const sectionStyle: React.CSSProperties = { display: 'flex', flexDirection: 'column', gap: 8, padding: 12, borderBottom: '1px solid var(--border)' };
const headingStyle: React.CSSProperties = { margin: 0, fontSize: 14, fontWeight: 700 };
const fieldsetStyle: React.CSSProperties = { display: 'flex', flexDirection: 'column', gap: 6, margin: 0, padding: 8, border: '1px solid var(--border)', borderRadius: 4, minWidth: 0 };
const legendStyle: React.CSSProperties = { fontSize: 12, fontWeight: 700, padding: '0 4px' };
const gridStyle: React.CSSProperties = { display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 };
const fieldStyle: React.CSSProperties = { display: 'flex', flexDirection: 'column', gap: 4, minWidth: 0 };
const labelStyle: React.CSSProperties = { color: 'var(--text-dim)', fontSize: 12 };
const hintStyle: React.CSSProperties = { color: 'var(--text-dim)', fontSize: 12 };
const refusalStyle: React.CSSProperties = { color: 'var(--red-text)', fontSize: 12 };
const inputStyle: React.CSSProperties = { height: 30, width: '100%', boxSizing: 'border-box', background: 'var(--bg3)', color: 'var(--text)', border: '1px solid var(--border2)', borderRadius: 4, padding: '0 8px', minWidth: 0 };
const formulaStyle: React.CSSProperties = { ...inputStyle, height: 'auto', padding: 8, fontFamily: 'monospace', resize: 'vertical' };
const buttonRowStyle: React.CSSProperties = { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8 };
const runActionsStyle: React.CSSProperties = { ...buttonRowStyle, flex: 'none', padding: '8px 12px', borderTop: '1px solid var(--border)' };
const watchlistBoxStyle: React.CSSProperties = { display: 'flex', flexDirection: 'column', gap: 4, maxHeight: 110, overflowY: 'auto', padding: 6, border: '1px solid var(--border)', borderRadius: 4, background: 'var(--bg1)' };
const checkboxRowStyle: React.CSSProperties = { display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, cursor: 'pointer' };
const buttonStyle: React.CSSProperties = { border: '1px solid var(--border)', background: 'var(--bg2)', color: 'var(--text)', borderRadius: 4, padding: '5px 10px', fontSize: 12, cursor: 'pointer' };
const chipRowStyle: React.CSSProperties = { display: 'flex', flexWrap: 'wrap', gap: 4 };
const chipButtonStyle: React.CSSProperties = { border: '1px solid var(--border)', background: 'var(--bg1)', color: 'var(--text-dim)', borderRadius: 3, padding: '1px 6px', fontSize: 10, fontFamily: 'monospace', cursor: 'pointer' };
const smallSavedButtonStyle: React.CSSProperties = { border: '1px solid var(--border)', background: 'var(--bg2)', color: 'var(--text)', borderRadius: 4, padding: '2px 7px', fontSize: 11, cursor: 'pointer' };
const savedRunsListStyle: React.CSSProperties = { display: 'flex', flexDirection: 'column', gap: 6, maxHeight: 200, overflowY: 'auto' };
const savedRunItemStyle: React.CSSProperties = { display: 'flex', flexDirection: 'column', gap: 4, padding: 6, border: '1px solid var(--border)', borderRadius: 4, background: 'var(--bg1)' };
const savedRunTitleRowStyle: React.CSSProperties = { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 };
const primaryButtonStyle: React.CSSProperties = { ...buttonStyle, border: '1px solid var(--accent)', fontWeight: 700 };
