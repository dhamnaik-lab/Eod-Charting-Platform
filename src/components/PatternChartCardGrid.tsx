import React from 'react';
import { PatternChartCard } from '@/components/PatternChartCard';
import { getInstrumentBarsKey } from '@/features/chartPatterns/outcomeStats';
import { paginatePatternResults } from '@/features/scanner/miniChartCardGeometry';
import type { EodBar, ScannerResult } from '@/features/scanner/types';
import type { InstrumentKey, Watchlist } from '@/platform';

export type PatternCardPageSize = 12 | 20;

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
  /** LA-1: minimum card width in pixels (card size control); default 280. */
  cardMinWidth?: number;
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
  cardMinWidth = DEFAULT_CARD_MIN_WIDTH,
}: PatternChartCardGridProps) {
  if (results.length === 0) {
    return (
      <div style={emptyContainerStyle} data-testid="pattern-card-grid-empty">
        {totalUnfilteredCount === 0 ? 'No scanner matches yet.' : 'No matches for the current filters.'}
      </div>
    );
  }

  const paged = paginatePatternResults(results, page, pageSize);

  const paginationControls = (position: 'top' | 'bottom') => (
    <div
      style={paginationBarStyle}
      data-testid={position === 'top' ? 'pattern-card-pagination' : 'pattern-card-pagination-bottom'}
    >
      <span style={paginationMetaStyle}>
        Cards {paged.startIndex + 1}–{paged.endIndex} of {paged.totalItems}
      </span>
      <div style={paginationActionsStyle}>
        {position === 'top' ? (
          <label style={pageSizeLabelStyle}>
            <span>Per page</span>
            <select
              style={pageSizeSelectStyle}
              data-testid="pattern-card-page-size"
              value={paged.pageSize}
              onChange={(event) => onPageSizeChange(event.target.value === '20' ? 20 : 12)}
            >
              <option value={12}>12</option>
              <option value={20}>20</option>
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

  return (
    <div style={wrapperStyle} data-testid="pattern-card-grid-wrapper">
      {paginationControls('top')}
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
            />
          );
        })}
      </div>
      {paged.totalPages > 1 ? paginationControls('bottom') : null}
    </div>
  );
}

const wrapperStyle: React.CSSProperties = {
  flex: 1,
  minHeight: 0,
  overflow: 'auto',
  display: 'flex',
  flexDirection: 'column',
  gap: 10,
  padding: 10,
  border: '1px solid var(--border)',
  background: 'var(--bg1)',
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
