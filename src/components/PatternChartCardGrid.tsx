import React from 'react';
import { PatternChartCard } from '@/components/PatternChartCard';
import { getInstrumentBarsKey } from '@/features/chartPatterns/outcomeStats';
import { paginatePatternResults } from '@/features/scanner/miniChartCardGeometry';
import type { EodBar, ScannerResult } from '@/features/scanner/types';
import type { InstrumentKey, Watchlist } from '@/platform';

/** SA-1: cards per page (default 12). */
export type PatternCardPageSize = 12 | 24 | 48 | 96;
export const PATTERN_CARD_PAGE_SIZES: readonly PatternCardPageSize[] = [12, 24, 48, 96];
export const DEFAULT_PATTERN_CARD_PAGE_SIZE: PatternCardPageSize = 12;

export function normalizePatternCardPageSize(value: unknown): PatternCardPageSize {
  const parsed = typeof value === 'number' ? value : Number(value);
  return (PATTERN_CARD_PAGE_SIZES as readonly number[]).includes(parsed)
    ? (parsed as PatternCardPageSize)
    : DEFAULT_PATTERN_CARD_PAGE_SIZE;
}

export interface PatternChartCardGridProps {
  results: readonly ScannerResult[];
  totalUnfilteredCount: number;
  barsMap: ReadonlyMap<string, readonly EodBar[]>;
  loadingKeys?: ReadonlySet<string>;
  page: number;
  pageSize: PatternCardPageSize;
  selectedResultKey?: string | null;
  editableWatchlists?: readonly Watchlist[];
  watchlistActionDisabled?: boolean;
  getResultKey: (result: ScannerResult) => string;
  onPageChange: (page: number) => void;
  onPageSizeChange: (pageSize: PatternCardPageSize) => void;
  onOpenChart: (result: ScannerResult) => void;
  onCreateAlert?: (result: ScannerResult) => void;
  onAddToWatchlist?: (watchlistId: number, instrument: InstrumentKey) => void;
  /** Slice B: clicking a card's chart opens the quick view. */
  onQuickView?: (result: ScannerResult) => void;
  /** LA-1: minimum card width in pixels (card size control); default 280. */
  cardMinWidth?: number;
  /**
   * SA-2: false when the host shows `PatternCardPagination` in its own toolbar; the grid then
   * drops its top bar and frame so the cards get the space. Default true.
   */
  showTopPagination?: boolean;
}

export type PatternCardPaginationPosition = 'top' | 'bottom' | 'toolbar';

export interface PatternCardPaginationProps {
  paged: Pick<
    ReturnType<typeof paginatePatternResults>,
    'page' | 'pageSize' | 'totalItems' | 'totalPages' | 'startIndex' | 'endIndex'
  >;
  position: PatternCardPaginationPosition;
  onPageChange: (page: number) => void;
  onPageSizeChange: (pageSize: PatternCardPageSize) => void;
}

const PAGINATION_TEST_IDS: Record<PatternCardPaginationPosition, string> = {
  top: 'pattern-card-pagination',
  bottom: 'pattern-card-pagination-bottom',
  toolbar: 'scanner-card-pagination',
};

/**
 * Card pagination bar ("Cards 1–12 of N · Per page · Prev · Page · Next"). A plain function so
 * the grid can inline it; `PatternCardPagination` wraps it for hosts (SA-2 toolbar).
 */
export function renderPatternCardPagination({
  paged,
  position,
  onPageChange,
  onPageSizeChange,
}: PatternCardPaginationProps) {
  const inToolbar = position === 'toolbar';
  return (
    <div
      style={inToolbar ? toolbarPaginationStyle : paginationBarStyle}
      data-testid={PAGINATION_TEST_IDS[position]}
    >
      <span style={paginationMetaStyle}>
        Cards {paged.totalItems === 0 ? 0 : paged.startIndex + 1}–{paged.endIndex} of {paged.totalItems}
      </span>
      <div style={paginationActionsStyle}>
        {position !== 'bottom' ? (
          <label style={pageSizeLabelStyle}>
            <span>Per page</span>
            <select
              style={pageSizeSelectStyle}
              data-testid={inToolbar ? 'scanner-card-page-size' : 'pattern-card-page-size'}
              value={paged.pageSize}
              onChange={(event) => onPageSizeChange(normalizePatternCardPageSize(event.target.value))}
            >
              {PATTERN_CARD_PAGE_SIZES.map((size) => (
                <option key={size} value={size}>{size}</option>
              ))}
            </select>
          </label>
        ) : null}
        <button
          type="button"
          style={pageButtonStyle}
          data-testid={`pattern-card-prev-${position}`}
          disabled={paged.page <= 1}
          onClick={() => onPageChange(paged.page - 1)}
        >
          Prev
        </button>
        <span style={paginationMetaStyle}>
          Page {paged.page} / {paged.totalPages}
        </span>
        <button
          type="button"
          style={pageButtonStyle}
          data-testid={`pattern-card-next-${position}`}
          disabled={paged.page >= paged.totalPages}
          onClick={() => onPageChange(paged.page + 1)}
        >
          Next
        </button>
      </div>
    </div>
  );
}

export function PatternCardPagination(props: PatternCardPaginationProps) {
  return renderPatternCardPagination(props);
}

export function PatternChartCardGrid({
  results,
  totalUnfilteredCount,
  barsMap,
  loadingKeys,
  page,
  pageSize,
  selectedResultKey,
  editableWatchlists,
  watchlistActionDisabled = false,
  getResultKey,
  onPageChange,
  onPageSizeChange,
  onOpenChart,
  onCreateAlert,
  onAddToWatchlist,
  onQuickView,
  cardMinWidth = DEFAULT_CARD_MIN_WIDTH,
  showTopPagination = true,
}: PatternChartCardGridProps) {
  if (results.length === 0) {
    return (
      <div style={emptyContainerStyle} data-testid="pattern-card-grid-empty">
        {totalUnfilteredCount === 0 ? 'No scanner matches yet.' : 'No matches for the current filters.'}
      </div>
    );
  }

  const paged = paginatePatternResults(results, page, pageSize);

  const paginationControls = (position: 'top' | 'bottom') =>
    renderPatternCardPagination({ paged, position, onPageChange, onPageSizeChange });

  // SA-1: the top pagination bar stays fixed; only the card area below it scrolls.
  return (
    <div style={showTopPagination ? wrapperStyle : bareWrapperStyle} data-testid="pattern-card-grid-wrapper">
      {showTopPagination ? paginationControls('top') : null}
      <div
        // Remount per page so a new page starts at the top of the scroll area.
        key={`page-${paged.page}-${paged.pageSize}`}
        style={cardScrollStyle}
        data-testid="pattern-card-scroll"
      >
        <div
          style={{ ...gridStyle, gridTemplateColumns: `repeat(auto-fill, minmax(${Math.max(160, cardMinWidth)}px, 1fr))` }}
          data-testid="pattern-card-grid"
        >
          {paged.items.map((result) => {
            const resultKey = getResultKey(result);
            const instrumentKey = getInstrumentBarsKey(result.exchange, result.symbol);
            return (
              <PatternChartCard
                key={resultKey}
                result={result}
                bars={barsMap.get(instrumentKey)}
                loading={loadingKeys?.has(instrumentKey) ?? false}
                selected={selectedResultKey === resultKey}
                editableWatchlists={editableWatchlists}
                watchlistActionDisabled={watchlistActionDisabled}
                onOpenChart={onOpenChart}
                onCreateAlert={onCreateAlert}
                onAddToWatchlist={onAddToWatchlist}
                onQuickView={onQuickView}
              />
            );
          })}
        </div>
        {paged.totalPages > 1 ? paginationControls('bottom') : null}
      </div>
    </div>
  );
}

const wrapperStyle: React.CSSProperties = {
  flex: 1,
  minHeight: 0,
  overflow: 'hidden',
  display: 'flex',
  flexDirection: 'column',
  gap: 8,
  padding: 8,
  border: '1px solid var(--border)',
  background: 'var(--bg1)',
};

/** SA-2: no frame when the pagination bar lives in the host toolbar. */
const bareWrapperStyle: React.CSSProperties = {
  ...wrapperStyle,
  gap: 0,
  padding: 0,
  border: 'none',
  background: 'transparent',
};

/** SA-1: the scroll container for the cards (and the bottom pagination bar). */
const cardScrollStyle: React.CSSProperties = {
  flex: 1,
  minHeight: 0,
  overflowY: 'auto',
  display: 'flex',
  flexDirection: 'column',
  gap: 10,
};

const DEFAULT_CARD_MIN_WIDTH = 280;

const gridStyle: React.CSSProperties = {
  display: 'grid',
  gridTemplateColumns: 'repeat(auto-fill, minmax(280px, 1fr))',
  gap: 10,
  alignItems: 'start',
};

const emptyContainerStyle: React.CSSProperties = {
  flex: 1,
  minHeight: 0,
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  padding: 24,
  border: '1px solid var(--border)',
  color: 'var(--text-dim)',
  fontSize: 12,
};

const paginationBarStyle: React.CSSProperties = {
  flex: '0 0 auto',
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: 8,
  padding: '4px 6px',
  background: 'var(--bg2)',
  border: '1px solid var(--border)',
  borderRadius: 4,
};

/** SA-2: inline pagination for the Scanner Results toolbar (no frame). */
const toolbarPaginationStyle: React.CSSProperties = {
  display: 'inline-flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  gap: 8,
};

const paginationMetaStyle: React.CSSProperties = {
  fontSize: 11.5,
  color: 'var(--text-dim)',
  fontVariantNumeric: 'tabular-nums',
};

const paginationActionsStyle: React.CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 6,
};

const pageSizeLabelStyle: React.CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 4,
  fontSize: 11,
  color: 'var(--text-dim)',
};

const pageSizeSelectStyle: React.CSSProperties = {
  height: 24,
  padding: '0 6px',
  background: 'var(--bg3)',
  color: 'var(--text)',
  border: '1px solid var(--border2)',
  borderRadius: 4,
  fontSize: 11,
};

const pageButtonStyle: React.CSSProperties = {
  height: 24,
  padding: '0 8px',
  background: 'var(--bg3)',
  color: 'var(--text)',
  border: '1px solid var(--border2)',
  borderRadius: 4,
  fontSize: 11,
  fontWeight: 700,
  cursor: 'pointer',
};
