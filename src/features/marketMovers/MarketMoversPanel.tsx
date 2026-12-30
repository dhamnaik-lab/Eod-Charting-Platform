import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { openWatchlistAsTab } from '@/features/watchlists/watchlistTab';
import { MAX_CHARTS_IN_TAB } from '@/features/workspace/chartGroups';
import { formatNumberForExchange } from '@/plugins/exchangeProfiles';
import { useChartStore } from '@/store/chartStore';
import { useUiStore } from '@/store/uiStore';
import type { SymbolExchangeFilter, Watchlist } from '@/platform';
import { useDailyMarketMovers } from './useDailyMarketMovers';
import {
  buildMoversTabTitle,
  getOpenAsTabTooltip,
  selectMarketMoversView,
} from './marketMoversSelector';
import { MarketMoverRow } from './MarketMoverRow';
import { MarketMoversBreadthBar } from './MarketMoversBreadthBar';
import {
  MARKET_MOVERS_MENU_HEIGHT,
  MARKET_MOVERS_MENU_WIDTH,
  MarketMoversContextMenu,
} from './MarketMoversContextMenu';
import { MarketMoversProgressBanner } from './MarketMoversProgressBanner';
import {
  MarketMoversBasisToggle,
  MarketMoversFilterControls,
  buildMarketMoversExchangeOptions,
  clampFloatingPosition,
  createMarketMoversFilterDraft,
  formatMarketMoversAllExchangesLabel,
  normalizeMarketMoversFilterDraft,
  resolveMarketMoversExchangeSelection,
  useMarketMoversExchanges,
  type MarketMoversFilterDraft,
} from './MarketMoversFilterControls';
import type {
  MarketMoversTab,
  MarketMoversUniverseScope,
  NormalizedMoverRecord,
} from './marketMoversTypes';
import { marketMoversStyles } from './marketMoversStyles';

const MARKET_MOVERS_PAGE_STEP = 8;
const POPOVER_WIDTH = 240;
const POPOVER_HEIGHT = 360;
const EMPTY_WATCHLISTS: Watchlist[] = [];

interface ContextMenuState {
  x: number;
  y: number;
  record: NormalizedMoverRecord;
}

interface MarketMoversPanelProps {
  onOpenFullView?: () => void;
}

export function MarketMoversPanel({ onOpenFullView }: MarketMoversPanelProps) {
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

  const [activeTab, setActiveTab] = useState<MarketMoversTab>('gainers');
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
  const [showFilters, setShowFilters] = useState(false);
  const [draft, setDraft] = useState<MarketMoversFilterDraft>(() =>
    createMarketMoversFilterDraft(settings),
  );
  const [popoverPosition, setPopoverPosition] = useState({ top: 0, left: 0 });
  const filterButtonRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const contextMenuRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  const activeDatabasePath = useChartStore((state) => state.snapshot?.activeDatabasePath ?? null);
  const watchlists = useChartStore((state) => state.snapshot?.watchlists ?? EMPTY_WATCHLISTS);
  const loadInstrument = useChartStore((state) => state.loadInstrument);
  const createChartTab = useChartStore((state) => state.createChartTab);
  const addToWatchlist = useChartStore((state) => state.addToWatchlist);
  const addToast = useChartStore((state) => state.addToast);
  const openScannerWindow = useUiStore((state) => state.openScannerWindow);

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

  const activeRecords = useMemo(() => {
    const list =
      activeTab === 'gainers'
        ? view.gainers
        : activeTab === 'losers'
          ? view.losers
          : activeTab === 'volume'
            ? view.volumeSurge
            : activeTab === 'turnover'
              ? view.mostActive
              : activeTab === 'high52w'
                ? view.highs52w
                : view.lows52w;
    return list.slice(0, settings.resultCount);
  }, [view, activeTab, settings.resultCount]);

  useEffect(() => {
    setSelectedIndex((current) => Math.min(current, Math.max(0, activeRecords.length - 1)));
  }, [activeRecords.length]);

  useEffect(() => {
    const row = listRef.current?.querySelector<HTMLElement>(
      `[data-market-mover-index="${selectedIndex}"]`,
    );
    row?.scrollIntoView?.({ block: 'nearest' });
  }, [selectedIndex]);

  // Dismiss filter popover and context menu on outside pointerdown, Escape, or scroll.
  useEffect(() => {
    if (!showFilters && !contextMenu) return;

    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (
        showFilters &&
        popoverRef.current &&
        target &&
        !popoverRef.current.contains(target) &&
        !filterButtonRef.current?.contains(target)
      ) {
        setShowFilters(false);
      }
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

    const handleScroll = () => {
      setShowFilters(false);
      setContextMenu(null);
    };

    window.addEventListener('pointerdown', handlePointerDown);
    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('scroll', handleScroll, true);
    return () => {
      window.removeEventListener('pointerdown', handlePointerDown);
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('scroll', handleScroll, true);
    };
  }, [showFilters, contextMenu]);

  const handleOpenActive = useCallback(
    (record: NormalizedMoverRecord) => {
      void loadInstrument({ symbol: record.symbol, exchange: record.exchange });
    },
    [loadInstrument],
  );

  const handleOpenNewTab = useCallback(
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
    if (activeRecords.length === 0) return;
    openWatchlistAsTab(
      useChartStore.getState(),
      buildMoversTabTitle(activeTab, settings.exchange),
      activeRecords.map((record) => ({ symbol: record.symbol, exchange: record.exchange })),
    );
  }, [activeRecords, activeTab, settings.exchange]);

  const handleSelectRecord = useCallback(
    (record: NormalizedMoverRecord) => {
      const index = activeRecords.findIndex(
        (candidate) =>
          candidate.symbol === record.symbol && candidate.exchange === record.exchange,
      );
      if (index >= 0) {
        setSelectedIndex(index);
        listRef.current?.focus();
      }
    },
    [activeRecords],
  );

  const handleKeyDownList = useCallback(
    (event: React.KeyboardEvent<HTMLDivElement>) => {
      if (activeRecords.length === 0) return;
      if (event.key === 'ArrowDown') {
        event.preventDefault();
        setSelectedIndex((current) => Math.min(current + 1, activeRecords.length - 1));
      } else if (event.key === 'ArrowUp') {
        event.preventDefault();
        setSelectedIndex((current) => Math.max(current - 1, 0));
      } else if (event.key === 'PageDown') {
        event.preventDefault();
        setSelectedIndex((current) =>
          Math.min(current + MARKET_MOVERS_PAGE_STEP, activeRecords.length - 1),
        );
      } else if (event.key === 'PageUp') {
        event.preventDefault();
        setSelectedIndex((current) => Math.max(current - MARKET_MOVERS_PAGE_STEP, 0));
      } else if (event.key === 'Home') {
        event.preventDefault();
        setSelectedIndex(0);
      } else if (event.key === 'End') {
        event.preventDefault();
        setSelectedIndex(activeRecords.length - 1);
      } else if (event.key === 'Enter') {
        event.preventDefault();
        const selected = activeRecords[selectedIndex];
        if (selected && (event.ctrlKey || event.metaKey)) handleOpenNewTab(selected);
        else if (selected) handleOpenActive(selected);
      }
    },
    [activeRecords, selectedIndex, handleOpenActive, handleOpenNewTab],
  );

  const openFilters = () => {
    setDraft(createMarketMoversFilterDraft(settings));
    const rect = filterButtonRef.current?.getBoundingClientRect();
    if (rect) {
      setPopoverPosition(
        clampFloatingPosition(
          rect.right - POPOVER_WIDTH,
          rect.bottom + 6,
          POPOVER_WIDTH,
          POPOVER_HEIGHT,
          window.innerWidth,
          window.innerHeight,
        ),
      );
    }
    setShowFilters(true);
  };

  const applyFilters = () => {
    setSettings(normalizeMarketMoversFilterDraft(draft));
    setShowFilters(false);
  };

  const handleExpandView = () => {
    if (onOpenFullView) onOpenFullView();
    else openScannerWindow('market-movers');
  };

  const handleScanButton = () => {
    if (status === 'loading') void cancelScan();
    else void runScan();
  };

  const scanButtonLabel = status === 'loading' ? 'Cancel' : rawSummary ? 'Update' : 'Scan';

  return (
    <div style={marketMoversStyles.container} onClick={() => setContextMenu(null)}>
      <div style={marketMoversStyles.headerBar}>
        <MarketMoversBasisToggle basis={basis} onChange={(next) => void setBasis(next)} />
        <div style={marketMoversStyles.actionButtons}>
          <button
            ref={filterButtonRef}
            type="button"
            onClick={openFilters}
            style={marketMoversStyles.iconButton}
            aria-expanded={showFilters}
          >
            Filters
          </button>
          <button type="button" onClick={handleScanButton} style={marketMoversStyles.iconButton}>
            {scanButtonLabel}
          </button>
          <button type="button" onClick={handleExpandView} style={marketMoversStyles.iconButton}>
            Expand
          </button>
        </div>
      </div>

      <div style={{ ...marketMoversStyles.subToolbar, flexWrap: 'wrap', gap: 4, padding: '5px 8px' }}>
        <select
          aria-label="Market exchange"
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
        <select
          aria-label="Universe scope"
          value={settings.universeScope}
          onChange={(event) =>
            setSettings({ universeScope: event.target.value as MarketMoversUniverseScope })
          }
          style={{ ...marketMoversStyles.selectInput, maxWidth: 112 }}
        >
          <option value="all-equity">All Equity</option>
          <option value="indices">Indices</option>
          {watchlists.map((wl) => (
            <option key={wl.id} value={`watchlist:${wl.id}`}>
              {wl.name}
            </option>
          ))}
        </select>
        <select
          aria-label="Result count"
          value={settings.resultCount}
          onChange={(event) =>
            setSettings({ resultCount: Number(event.target.value) as 5 | 10 | 20 })
          }
          style={{
            ...marketMoversStyles.selectInput,
            marginLeft: 'auto',
            padding: '2px 3px',
            fontSize: 10,
          }}
        >
          <option value={5}>Top 5</option>
          <option value={10}>Top 10</option>
          <option value={20}>Top 20</option>
        </select>
        <button
          type="button"
          disabled={activeRecords.length === 0}
          title={getOpenAsTabTooltip(activeRecords.length, MAX_CHARTS_IN_TAB)}
          onClick={handleOpenTopAsTab}
          style={{
            ...marketMoversStyles.iconButton,
            padding: '3px 6px',
            fontSize: 10,
            opacity: activeRecords.length === 0 ? 0.45 : 1,
            cursor: activeRecords.length === 0 ? 'default' : 'pointer',
          }}
        >
          Open as tab
        </button>
      </div>

      {dirty && rawSummary && status !== 'loading' && (
        <div style={{ ...marketMoversStyles.statusBanner, ...marketMoversStyles.warningBanner }}>
          <span>Database data changed — select Update to rescan.</span>
        </div>
      )}

      {status === 'stale' && (
        <div style={{ ...marketMoversStyles.statusBanner, ...marketMoversStyles.warningBanner }}>
          <span>Market snapshot is stale.</span>
        </div>
      )}
      {rawSummary?.coverageWarning && (
        <div style={{ ...marketMoversStyles.statusBanner, ...marketMoversStyles.warningBanner }}>
          <span>{rawSummary.coverageWarning}</span>
        </div>
      )}
      {rawSummary?.incompleteUniverseWarning && (
        <div style={{ ...marketMoversStyles.statusBanner, ...marketMoversStyles.warningBanner }}>
          <span>{rawSummary.incompleteUniverseWarning}</span>
        </div>
      )}

      {rawSummary ? (
        <MarketMoversBreadthBar breadth={view.breadth} exchange={settings.exchange} />
      ) : null}

      <div
        style={{
          ...marketMoversStyles.tabRow,
          display: 'grid',
          gridTemplateColumns: 'repeat(3, minmax(0, 1fr))',
          padding: '0 4px',
          gap: 0,
        }}
        role="tablist"
      >
        {(
          [
            ['gainers', 'Gainers'],
            ['losers', 'Losers'],
            ['volume', 'Volume'],
            ['turnover', 'Turnover'],
            ['high52w', '52W High'],
            ['low52w', '52W Low'],
          ] as const
        ).map(([tab, label]) => (
          <button
            key={tab}
            type="button"
            role="tab"
            aria-selected={activeTab === tab}
            style={{
              ...marketMoversStyles.tabButton,
              ...(activeTab === tab ? marketMoversStyles.activeTabButton : null),
              textAlign: 'center',
              padding: '5px 4px',
              fontSize: 10.5,
              whiteSpace: 'nowrap',
            }}
            onClick={() => {
              setActiveTab(tab);
              setSelectedIndex(0);
            }}
          >
            {label}
          </button>
        ))}
      </div>

      {status === 'loading' && (
        <MarketMoversProgressBanner
          exchange={settings.exchange}
          onCancel={() => void cancelScan()}
          compact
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

      {!rawSummary && status !== 'loading' && !error && (
        <div style={marketMoversStyles.emptyState}>
          <strong>Market Movers has not been scanned.</strong>
          <span>Click Scan Market to build a compact summary for this database.</span>
          <button
            type="button"
            style={marketMoversStyles.primaryButton}
            onClick={() => void runScan()}
          >
            Scan Market
          </button>
        </div>
      )}

      {rawSummary && activeRecords.length === 0 && status !== 'loading' && (
        <div style={marketMoversStyles.emptyState}>
          No qualifying symbols for the selected filters.
        </div>
      )}

      {rawSummary && activeRecords.length > 0 && (
        <div
          ref={listRef}
          style={marketMoversStyles.listArea}
          className="chart-native-scrollbar"
          role="listbox"
          tabIndex={0}
          aria-activedescendant={`market-mover-row-${selectedIndex}`}
          onKeyDown={handleKeyDownList}
        >
          {activeRecords.map((record, index) => (
            <MarketMoverRow
              key={`${record.exchange}:${record.symbol}`}
              record={record}
              index={index}
              selected={index === selectedIndex}
              metric={
                activeTab === 'volume'
                  ? 'volume'
                  : activeTab === 'turnover'
                    ? 'turnover'
                    : activeTab === 'high52w'
                      ? 'high52w'
                      : activeTab === 'low52w'
                        ? 'low52w'
                        : 'change'
              }
              onSelect={handleSelectRecord}
              onOpenActive={handleOpenActive}
              onOpenNewTab={handleOpenNewTab}
              onContextMenu={(event, selectedRecord) => {
                const pos = clampFloatingPosition(
                  event.clientX,
                  event.clientY,
                  MARKET_MOVERS_MENU_WIDTH,
                  MARKET_MOVERS_MENU_HEIGHT,
                  window.innerWidth,
                  window.innerHeight,
                );
                setContextMenu({ x: pos.left, y: pos.top, record: selectedRecord });
              }}
            />
          ))}
        </div>
      )}

      {rawSummary && (
        <div style={marketMoversStyles.footer}>
          <span>
            {rawSummary.asOfDate ? `${rawSummary.asOfDate} · ` : ''}
            {formatNumberForExchange(rawSummary.fetchedSymbolCount, settings.exchange)}/
            {formatNumberForExchange(rawSummary.targetSymbolCount, settings.exchange)} fetched ·{' '}
            {formatNumberForExchange(rawSummary.failedSymbolCount, settings.exchange)} failed
          </span>
          <span>
            {formatNumberForExchange(view.qualifyingSymbolCount, settings.exchange)} qualifying ·{' '}
            {formatNumberForExchange(view.excludedSymbolCount, settings.exchange)} excluded
          </span>
        </div>
      )}

      {showFilters &&
        createPortal(
          <div
            ref={popoverRef}
            role="dialog"
            aria-label="Market Movers filters"
            style={{
              ...marketMoversStyles.popover,
              top: popoverPosition.top,
              left: popoverPosition.left,
            }}
            onWheel={(event) => event.stopPropagation()}
          >
            <MarketMoversFilterControls
              draft={draft}
              onDraftChange={setDraft}
              onCancel={() => setShowFilters(false)}
              onApply={applyFilters}
            />
          </div>,
          document.body,
        )}

      {contextMenu && (
        <MarketMoversContextMenu
          menuRef={contextMenuRef}
          x={contextMenu.x}
          y={contextMenu.y}
          record={contextMenu.record}
          watchlists={watchlists}
          onOpenActive={handleOpenActive}
          onOpenNewTab={handleOpenNewTab}
          onAddToWatchlist={handleAddToWatchlist}
          onCopySymbol={handleCopySymbol}
          onClose={() => setContextMenu(null)}
        />
      )}
    </div>
  );
}
