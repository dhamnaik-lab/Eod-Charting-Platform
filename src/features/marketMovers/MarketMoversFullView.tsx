import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { openWatchlistAsTab } from '@/features/watchlists/watchlistTab';
import { MAX_CHARTS_IN_TAB } from '@/features/workspace/chartGroups';
import { formatNumberForExchange, formatPriceForExchange } from '@/plugins/exchangeProfiles';
import { useChartStore } from '@/store/chartStore';
import type { SymbolExchangeFilter, Watchlist } from '@/platform';
import { useDailyMarketMovers } from './useDailyMarketMovers';
import {
  buildMoversTabTitle,
  formatCompactTurnover,
  getOpenAsTabTooltip,
  selectMarketMoversView,
} from './marketMoversSelector';
import { MarketMoversBreadthBar } from './MarketMoversBreadthBar';
import {
  MARKET_MOVERS_MENU_HEIGHT,
  MARKET_MOVERS_MENU_WIDTH,
  MarketMoversContextMenu,
} from './MarketMoversContextMenu';
import { MarketMoversProgressBanner } from './MarketMoversProgressBanner';
import {
  EXTREME_MOVE_TOOLTIP,
  type MarketMoversTab,
  type MarketMoversUniverseScope,
  type NormalizedMoverRecord,
} from './marketMoversTypes';
import {
  MarketMoversBasisToggle,
  MarketMoversFilterControls,
  buildMarketMoversExchangeOptions,
  clampFloatingPosition,
  createMarketMoversFilterDraft,
  formatMarketMoversAllExchangesLabel,
  formatMarketMoversExchangeLabel,
  normalizeMarketMoversFilterDraft,
  resolveMarketMoversExchangeSelection,
  useMarketMoversExchanges,
  type MarketMoversFilterDraft,
} from './MarketMoversFilterControls';
import { marketMoversStyles } from './marketMoversStyles';

const PAGE_SIZE = 100;
const EMPTY_WATCHLISTS: Watchlist[] = [];

interface ContextMenuState {
  x: number;
  y: number;
  record: NormalizedMoverRecord;
}

export function MarketMoversFullView() {
  const {
    settings,
    basis,
    rawSummary,
    status,
    error,
    dirty,
    setSettings,
    setBasis,
    runScan,
    cancelScan,
  } = useDailyMarketMovers();

  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);
  const [resultView, setResultView] = useState<'price' | 'volume' | 'turnover' | '52w'>('price');
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [showFilters, setShowFilters] = useState(false);
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
  const [draft, setDraft] = useState<MarketMoversFilterDraft>(() =>
    createMarketMoversFilterDraft(settings),
  );
  const contextMenuRef = useRef<HTMLDivElement>(null);

  const activeDatabasePath = useChartStore((state) => state.snapshot?.activeDatabasePath ?? null);
  const watchlists = useChartStore((state) => state.snapshot?.watchlists ?? EMPTY_WATCHLISTS);
  const createChartTab = useChartStore((state) => state.createChartTab);
  const addToWatchlist = useChartStore((state) => state.addToWatchlist);
  const addToast = useChartStore((state) => state.addToast);
  const availableExchanges = useMarketMoversExchanges(activeDatabasePath);
  const exchangeOptions = useMemo(
    () => buildMarketMoversExchangeOptions(availableExchanges, settings.exchange),
    [availableExchanges, settings.exchange],
  );
  const allExchangesLabel = formatMarketMoversAllExchangesLabel(availableExchanges);
  const selectedExchangeValue = resolveMarketMoversExchangeSelection(
    availableExchanges,
    settings.exchange,
  );

  const watchlistMemberKeys = useMemo(() => {
    if (!settings.universeScope.startsWith('watchlist:')) return null;
    const idText = settings.universeScope.slice('watchlist:'.length);
    const wl = watchlists.find((item) => String(item.id) === idText);
    if (!wl) return new Set<string>();
    return new Set(
      wl.items.map(
        (item) => `${item.exchange.trim().toUpperCase().replace(/-/g, '_')}:${item.symbol.trim().toUpperCase()}`,
      ),
    );
  }, [settings.universeScope, watchlists]);

  const view = useMemo(
    () => selectMarketMoversView(rawSummary, settings, watchlistMemberKeys),
    [rawSummary, settings, watchlistMemberKeys],
  );

  useEffect(() => {
    setVisibleCount(PAGE_SIZE);
    setSelectedKey(null);
  }, [rawSummary?.databaseRevision, rawSummary?.basis]);

  useEffect(() => {
    if (!showFilters && !contextMenu) return;
    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (contextMenu && contextMenuRef.current && target && !contextMenuRef.current.contains(target)) {
        setContextMenu(null);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setShowFilters(false);
        setContextMenu(null);
      }
    };
    const handleScroll = () => setContextMenu(null);
    window.addEventListener('pointerdown', handlePointerDown);
    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('scroll', handleScroll, true);
    return () => {
      window.removeEventListener('pointerdown', handlePointerDown);
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('scroll', handleScroll, true);
    };
  }, [showFilters, contextMenu]);

  const gainers = useMemo(() => view.gainers.slice(0, visibleCount), [view.gainers, visibleCount]);
  const losers = useMemo(() => view.losers.slice(0, visibleCount), [view.losers, visibleCount]);
  const volumeSurge = useMemo(
    () => view.volumeSurge.slice(0, visibleCount),
    [view.volumeSurge, visibleCount],
  );
  const mostActive = useMemo(
    () => view.mostActive.slice(0, visibleCount),
    [view.mostActive, visibleCount],
  );
  const highs52w = useMemo(
    () => view.highs52w.slice(0, visibleCount),
    [view.highs52w, visibleCount],
  );
  const lows52w = useMemo(
    () => view.lows52w.slice(0, visibleCount),
    [view.lows52w, visibleCount],
  );
  const tabRecords =
    resultView === 'volume'
      ? volumeSurge
      : resultView === 'turnover'
        ? mostActive
        : resultView === '52w'
          ? highs52w
          : gainers;
  const tabKind: MarketMoversTab =
    resultView === 'volume'
      ? 'volume'
      : resultView === 'turnover'
        ? 'turnover'
        : resultView === '52w'
          ? 'high52w'
          : 'gainers';
  const hasMore =
    resultView === 'volume'
      ? view.volumeSurge.length > visibleCount
      : resultView === 'turnover'
        ? view.mostActive.length > visibleCount
        : resultView === '52w'
          ? view.highs52w.length > visibleCount || view.lows52w.length > visibleCount
          : view.gainers.length > visibleCount || view.losers.length > visibleCount;

  const openFilters = () => {
    setDraft(createMarketMoversFilterDraft(settings));
    setShowFilters(true);
  };
  const applyFilters = () => {
    setSettings(normalizeMarketMoversFilterDraft(draft));
    setShowFilters(false);
  };

  const openActive = useCallback((record: NormalizedMoverRecord) => {
    void useChartStore
      .getState()
      .loadInstrument({ symbol: record.symbol, exchange: record.exchange });
  }, []);
  const openNewTab = useCallback(
    (record: NormalizedMoverRecord) => {
      createChartTab();
      void useChartStore
        .getState()
        .loadInstrument({ symbol: record.symbol, exchange: record.exchange });
    },
    [createChartTab],
  );
  const handleAddToWatchlist = useCallback(
    (watchlist: Watchlist, record: NormalizedMoverRecord) => {
      void addToWatchlist(watchlist.id, {
        symbol: record.symbol,
        exchange: record.exchange,
      }).then(() => {
        addToast(`Added ${record.symbol} to ${watchlist.name}.`, 'success', 'Watchlists');
      });
    },
    [addToWatchlist, addToast],
  );
  const handleCopySymbol = useCallback(
    (record: NormalizedMoverRecord) => {
      void navigator.clipboard.writeText(record.symbol);
      addToast(`Copied ${record.symbol}`, 'info', 'Clipboard');
    },
    [addToast],
  );
  const handleOpenTopAsTab = useCallback(() => {
    if (tabRecords.length === 0) return;
    openWatchlistAsTab(
      useChartStore.getState(),
      buildMoversTabTitle(tabKind, settings.exchange),
      tabRecords.map((record) => ({ symbol: record.symbol, exchange: record.exchange })),
    );
  }, [tabRecords, tabKind, settings.exchange]);
  const openRecord = (record: NormalizedMoverRecord, inNewTab: boolean) => {
    setSelectedKey(`${record.exchange}:${record.symbol}`);
    if (inNewTab) openNewTab(record);
    else openActive(record);
  };
  const handleRowContextMenu = (event: React.MouseEvent, record: NormalizedMoverRecord) => {
    event.preventDefault();
    setSelectedKey(`${record.exchange}:${record.symbol}`);
    const pos = clampFloatingPosition(
      event.clientX,
      event.clientY,
      MARKET_MOVERS_MENU_WIDTH,
      MARKET_MOVERS_MENU_HEIGHT,
      window.innerWidth,
      window.innerHeight,
    );
    setContextMenu({ x: pos.left, y: pos.top, record });
  };

  const toolbarControls = (
    <div style={{ ...marketMoversStyles.subToolbar, flexWrap: 'wrap', gap: 10 }}>
      <label>
        Market exchange{' '}
        <select
          value={selectedExchangeValue}
          onChange={(event) =>
            setSettings({ exchange: event.target.value as SymbolExchangeFilter })
          }
          style={marketMoversStyles.selectInput}
        >
          {exchangeOptions.map((exchange) => (
            <option key={exchange} value={exchange}>
              {exchange}
            </option>
          ))}
          <option value="all">{allExchangesLabel}</option>
        </select>
      </label>
      <label>
        Scope{' '}
        <select
          value={settings.universeScope}
          onChange={(event) =>
            setSettings({ universeScope: event.target.value as MarketMoversUniverseScope })
          }
          style={marketMoversStyles.selectInput}
        >
          <option value="all-equity">All Equity</option>
          <option value="indices">Indices</option>
          {watchlists.map((wl) => (
            <option key={wl.id} value={`watchlist:${wl.id}`}>
              {wl.name}
            </option>
          ))}
        </select>
      </label>
      <MarketMoversBasisToggle basis={basis} onChange={(next) => void setBasis(next)} />
      <label>
        Results{' '}
        <select
          value={resultView}
          onChange={(event) => {
            const val = event.target.value;
            setResultView(
              val === 'volume'
                ? 'volume'
                : val === 'turnover'
                  ? 'turnover'
                  : val === '52w'
                    ? '52w'
                    : 'price',
            );
            setVisibleCount(PAGE_SIZE);
          }}
          style={marketMoversStyles.selectInput}
        >
          <option value="price">Gainers and losers</option>
          <option value="volume">Volume surge</option>
          <option value="turnover">Most active (Turnover)</option>
          <option value="52w">52W High / Low</option>
        </select>
      </label>
      <input
        type="search"
        aria-label="Search symbol or name"
        placeholder="Search symbol…"
        value={settings.searchQuery}
        onChange={(event) => setSettings({ searchQuery: event.target.value })}
        style={{ ...marketMoversStyles.searchInput, width: 140 }}
      />
      <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 11 }}>
        <input
          type="checkbox"
          checked={settings.hideExtremeMoves}
          onChange={(event) => setSettings({ hideExtremeMoves: event.target.checked })}
        />
        Hide &gt;= 50%
      </label>
      <button
        type="button"
        style={marketMoversStyles.iconButton}
        aria-expanded={showFilters}
        aria-controls="market-movers-full-filters"
        onClick={openFilters}
      >
        Filters
      </button>
    </div>
  );

  const filterPanel = showFilters ? (
    <div
      id="market-movers-full-filters"
      role="region"
      aria-label="Market Movers filters"
      style={{
        ...marketMoversStyles.subToolbar,
        justifyContent: 'flex-start',
        alignItems: 'flex-end',
        flexWrap: 'wrap',
        gap: 12,
      }}
    >
      <MarketMoversFilterControls
        draft={draft}
        onDraftChange={setDraft}
        onCancel={() => setShowFilters(false)}
        onApply={applyFilters}
      />
    </div>
  ) : null;

  if (!rawSummary && status === 'idle') {
    return (
      <div style={marketMoversStyles.container}>
        {toolbarControls}
        {filterPanel}
        <div style={marketMoversStyles.emptyState}>
          <strong>Market Movers has not been scanned.</strong>
          <span>Opening this view does not start a full-market scan automatically.</span>
          <button
            type="button"
            style={marketMoversStyles.primaryButton}
            onClick={() => void runScan()}
          >
            Scan Market
          </button>
        </div>
      </div>
    );
  }

  if (!rawSummary && status === 'loading') {
    return (
      <div style={marketMoversStyles.container}>
        {toolbarControls}
        {filterPanel}
        <MarketMoversProgressBanner
          exchange={settings.exchange}
          onCancel={() => void cancelScan()}
          compact
        />
      </div>
    );
  }

  if (!rawSummary && status === 'error') {
    return (
      <div style={marketMoversStyles.container}>
        {toolbarControls}
        {filterPanel}
        <div style={marketMoversStyles.emptyState}>
          <strong>Market Movers could not be loaded.</strong>
          <span>{error}</span>
          <button
            type="button"
            style={marketMoversStyles.primaryButton}
            onClick={() => void runScan()}
          >
            Retry
          </button>
        </div>
      </div>
    );
  }

  if (!rawSummary) {
    return (
      <div style={marketMoversStyles.container}>
        {toolbarControls}
        {filterPanel}
      </div>
    );
  }

  const exchangeLabel = formatMarketMoversExchangeLabel(settings.exchange, availableExchanges);

  return (
    <div style={marketMoversStyles.container} onClick={() => setContextMenu(null)}>
      <div style={marketMoversStyles.fullViewHeader}>
        <div>
          <strong>Market Movers</strong>
          <div style={{ color: 'var(--text-mute)', fontSize: 11 }}>
            {exchangeLabel} · {rawSummary.basis === 'adjusted' ? 'Adjusted' : 'Raw'} ·{' '}
            {rawSummary.asOfDate ? `As of ${rawSummary.asOfDate}` : 'No valid common market date'}
            {rawSummary.cacheHit ? ' · cached' : ''}
          </div>
          <div style={{ color: 'var(--text-mute)', fontSize: 11 }}>
            {formatNumberForExchange(rawSummary.targetSymbolCount, settings.exchange)} targeted ·{' '}
            {formatNumberForExchange(rawSummary.fetchedSymbolCount, settings.exchange)} fetched ·{' '}
            {formatNumberForExchange(rawSummary.failedSymbolCount, settings.exchange)} failed ·{' '}
            {formatNumberForExchange(view.qualifyingSymbolCount, settings.exchange)} qualifying ·{' '}
            {formatNumberForExchange(view.excludedSymbolCount, settings.exchange)} excluded
          </div>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <button
            type="button"
            disabled={tabRecords.length === 0}
            title={getOpenAsTabTooltip(tabRecords.length, MAX_CHARTS_IN_TAB)}
            style={{
              ...marketMoversStyles.iconButton,
              opacity: tabRecords.length === 0 ? 0.45 : 1,
              cursor: tabRecords.length === 0 ? 'default' : 'pointer',
            }}
            onClick={handleOpenTopAsTab}
          >
            Open as tab
          </button>
          <button
            type="button"
            style={
              status === 'loading'
                ? marketMoversStyles.iconButton
                : marketMoversStyles.primaryButton
            }
            onClick={() => {
              if (status === 'loading') void cancelScan();
              else void runScan();
            }}
          >
            {status === 'loading' ? 'Cancel' : 'Update'}
          </button>
        </div>
      </div>

      {toolbarControls}
      <MarketMoversBreadthBar breadth={view.breadth} exchange={settings.exchange} />
      {filterPanel}

      {status === 'loading' && (
        <MarketMoversProgressBanner
          exchange={settings.exchange}
          onCancel={() => void cancelScan()}
        />
      )}

      {error && status !== 'loading' && (
        <div style={{ ...marketMoversStyles.statusBanner, ...marketMoversStyles.errorBanner }}>
          <span>{error}</span>
          <button
            type="button"
            style={marketMoversStyles.iconButton}
            onClick={() => void runScan()}
          >
            Retry
          </button>
        </div>
      )}

      {dirty && status !== 'loading' && (
        <div style={{ ...marketMoversStyles.statusBanner, ...marketMoversStyles.warningBanner }}>
          Database data changed — select Update to rescan.
        </div>
      )}

      {status === 'stale' && (
        <div style={{ ...marketMoversStyles.statusBanner, ...marketMoversStyles.warningBanner }}>
          Market snapshot is stale.
        </div>
      )}
      {rawSummary.coverageWarning && (
        <div style={{ ...marketMoversStyles.statusBanner, ...marketMoversStyles.warningBanner }}>
          {rawSummary.coverageWarning}
        </div>
      )}
      {rawSummary.incompleteUniverseWarning && (
        <div style={{ ...marketMoversStyles.statusBanner, ...marketMoversStyles.warningBanner }}>
          {rawSummary.incompleteUniverseWarning}
        </div>
      )}
      {rawSummary.failedSymbolCount > 0 && (
        <div style={marketMoversStyles.statusBanner}>
          {rawSummary.failedSymbolCount} symbols failed to load.
          {rawSummary.fetchFailureMessages.length > 0
            ? ` First error: ${rawSummary.fetchFailureMessages[0]}`
            : ''}
        </div>
      )}

      {view.qualifyingSymbolCount === 0 ? (
        <div style={marketMoversStyles.emptyState}>
          No qualifying market-mover records for the selected filters.
        </div>
      ) : resultView === 'volume' ? (
        <ResultTable
          title="VOLUME SURGE"
          records={volumeSurge}
          selectedKey={selectedKey}
          onOpenRecord={openRecord}
          onContextMenu={handleRowContextMenu}
        />
      ) : resultView === 'turnover' ? (
        <ResultTable
          title="MOST ACTIVE (TURNOVER)"
          records={mostActive}
          selectedKey={selectedKey}
          onOpenRecord={openRecord}
          onContextMenu={handleRowContextMenu}
        />
      ) : resultView === '52w' ? (
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr)',
            minHeight: 0,
            minWidth: 0,
            flex: 1,
            overflow: 'hidden',
          }}
        >
          <ResultTable
            title="52W HIGHS"
            records={highs52w}
            selectedKey={selectedKey}
            lastColMode="high52w"
            onOpenRecord={openRecord}
            onContextMenu={handleRowContextMenu}
          />
          <ResultTable
            title="52W LOWS"
            records={lows52w}
            selectedKey={selectedKey}
            lastColMode="low52w"
            onOpenRecord={openRecord}
            onContextMenu={handleRowContextMenu}
          />
        </div>
      ) : (
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr)',
            minHeight: 0,
            minWidth: 0,
            flex: 1,
            overflow: 'hidden',
          }}
        >
          <ResultTable
            title="TOP GAINERS"
            records={gainers}
            selectedKey={selectedKey}
            onOpenRecord={openRecord}
            onContextMenu={handleRowContextMenu}
          />
          <ResultTable
            title="TOP LOSERS"
            records={losers}
            selectedKey={selectedKey}
            onOpenRecord={openRecord}
            onContextMenu={handleRowContextMenu}
          />
        </div>
      )}

      {hasMore && (
        <div style={{ ...marketMoversStyles.footer, justifyContent: 'center' }}>
          <button
            type="button"
            style={marketMoversStyles.iconButton}
            onClick={() => setVisibleCount((count) => count + PAGE_SIZE)}
          >
            Load next {PAGE_SIZE}
          </button>
        </div>
      )}

      {contextMenu && (
        <MarketMoversContextMenu
          menuRef={contextMenuRef}
          x={contextMenu.x}
          y={contextMenu.y}
          record={contextMenu.record}
          watchlists={watchlists}
          onOpenActive={openActive}
          onOpenNewTab={openNewTab}
          onAddToWatchlist={handleAddToWatchlist}
          onCopySymbol={handleCopySymbol}
          onClose={() => setContextMenu(null)}
        />
      )}
    </div>
  );
}

interface ResultTableProps {
  title: string;
  records: NormalizedMoverRecord[];
  selectedKey: string | null;
  lastColMode?: 'volRatio' | 'high52w' | 'low52w';
  onOpenRecord: (record: NormalizedMoverRecord, inNewTab: boolean) => void;
  onContextMenu: (event: React.MouseEvent, record: NormalizedMoverRecord) => void;
}

function ResultTable({
  title,
  records,
  selectedKey,
  lastColMode = 'volRatio',
  onOpenRecord,
  onContextMenu,
}: ResultTableProps) {
  const compactHeaderStyle: React.CSSProperties = {
    ...marketMoversStyles.th,
    padding: '7px 6px',
    whiteSpace: 'nowrap',
  };
  const compactCellStyle: React.CSSProperties = {
    ...marketMoversStyles.td,
    padding: '7px 6px',
    whiteSpace: 'nowrap',
  };

  return (
    <section
      style={{
        display: 'flex',
        flexDirection: 'column',
        flex: 1,
        minHeight: 0,
        minWidth: 0,
        overflow: 'hidden',
        borderRight: '1px solid var(--border)',
      }}
    >
      <div style={marketMoversStyles.subToolbar}>
        <strong>{title}</strong>
        <span>{records.length} shown</span>
      </div>
      <div
        style={{
          flex: 1,
          minHeight: 0,
          minWidth: 0,
          overflowY: 'auto',
          overflowX: 'hidden',
          overscrollBehavior: 'contain',
          scrollbarGutter: 'stable',
        }}
      >
        <table style={{ ...marketMoversStyles.table, tableLayout: 'fixed' }}>
          <colgroup>
            <col style={{ width: '27%' }} />
            <col style={{ width: '14%' }} />
            <col style={{ width: '13%' }} />
            <col style={{ width: '17%' }} />
            <col style={{ width: '16%' }} />
            <col style={{ width: '13%' }} />
          </colgroup>
          <thead>
            <tr>
              <th
                style={{
                  ...compactHeaderStyle,
                  position: 'sticky',
                  left: 0,
                  zIndex: 6,
                  backgroundColor: 'var(--bg2)',
                }}
              >
                Symbol
              </th>
              <th style={{ ...compactHeaderStyle, textAlign: 'right' }}>Close</th>
              <th style={{ ...compactHeaderStyle, textAlign: 'right' }}>Chg %</th>
              <th style={{ ...compactHeaderStyle, textAlign: 'right' }}>Volume</th>
              <th style={{ ...compactHeaderStyle, textAlign: 'right' }}>Turnover</th>
              <th style={{ ...compactHeaderStyle, textAlign: 'right' }}>
                {lastColMode === 'high52w'
                  ? '52W High'
                  : lastColMode === 'low52w'
                    ? '52W Low'
                    : 'Vol/20D'}
              </th>
            </tr>
          </thead>
          <tbody>
            {records.length === 0 ? (
              <tr>
                <td
                  colSpan={6}
                  style={{
                    ...compactCellStyle,
                    textAlign: 'center',
                    color: 'var(--text-mute)',
                    padding: '18px 8px',
                  }}
                >
                  No qualifying symbols.
                </td>
              </tr>
            ) : null}
            {records.map((record) => {
              const key = `${record.exchange}:${record.symbol}`;
              const positive = record.changePercent >= 0;
              const selected = selectedKey === key;
              return (
                <tr
                  key={key}
                  style={{
                    cursor: 'pointer',
                    ...(selected ? marketMoversStyles.rowSelected : null),
                  }}
                  title="Click to open, Ctrl+click for a new tab, right-click for actions"
                  onClick={(event) => onOpenRecord(record, event.ctrlKey || event.metaKey)}
                  onAuxClick={(event) => {
                    if (event.button === 1) onOpenRecord(record, true);
                  }}
                  onContextMenu={(event) => onContextMenu(event, record)}
                >
                  <td
                    style={{
                      ...compactCellStyle,
                      position: 'sticky',
                      left: 0,
                      zIndex: 1,
                      backgroundColor: selected ? 'var(--accent-soft)' : 'var(--bg)',
                    }}
                    title={`${record.exchange}:${record.symbol}`}
                  >
                    <div style={marketMoversStyles.symbolRow}>
                      <span
                        style={{
                          ...marketMoversStyles.symbolText,
                          fontSize: 12,
                        }}
                      >
                        {record.symbol}
                      </span>
                      {record.isExtremeMove ? (
                        <span
                          style={{
                            ...marketMoversStyles.badge,
                            ...marketMoversStyles.warningBadge,
                          }}
                          title={EXTREME_MOVE_TOOLTIP}
                        >
                          !
                        </span>
                      ) : null}
                      <span style={{ color: 'var(--text-mute)', fontSize: 10, flexShrink: 0 }}>
                        {record.exchange}
                      </span>
                    </div>
                  </td>
                  <td style={{ ...compactCellStyle, textAlign: 'right' }}>
                    {formatPriceForExchange(record.close, record.exchange)}
                  </td>
                  <td
                    style={{
                      ...compactCellStyle,
                      textAlign: 'right',
                      color: positive ? 'var(--green)' : 'var(--red)',
                      fontWeight: 700,
                    }}
                  >
                    {positive ? '+' : ''}
                    {record.changePercent.toFixed(2)}%
                  </td>
                  <td style={{ ...compactCellStyle, textAlign: 'right', fontSize: 11 }}>
                    {formatNumberForExchange(record.volume, record.exchange)}
                  </td>
                  <td style={{ ...compactCellStyle, textAlign: 'right', fontSize: 11 }}>
                    {formatCompactTurnover(record.turnover, record.exchange)}
                  </td>
                  <td style={{ ...compactCellStyle, textAlign: 'right', fontSize: 11 }}>
                    {lastColMode === 'high52w'
                      ? record.high52w !== null
                        ? formatPriceForExchange(record.high52w, record.exchange)
                        : '-'
                      : lastColMode === 'low52w'
                        ? record.low52w !== null
                          ? formatPriceForExchange(record.low52w, record.exchange)
                          : '-'
                        : record.volumeRatio20 !== null
                          ? `${record.volumeRatio20.toFixed(1)}x`
                          : '-'}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}
