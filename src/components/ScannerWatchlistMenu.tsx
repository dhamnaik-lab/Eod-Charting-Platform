import React from 'react';
import type { InstrumentKey, Watchlist } from '@/platform';

export interface ScannerWatchlistMenuProps {
  instrument: InstrumentKey;
  editableWatchlists: readonly Watchlist[];
  disabled?: boolean;
  compact?: boolean;
  onAddToWatchlist: (watchlistId: number, instrument: InstrumentKey) => void;
}

export function getEditableLocalWatchlists(watchlists: readonly Watchlist[]): Watchlist[] {
  return watchlists.filter((watchlist) => watchlist.sourceMeta?.sourceType !== 'official');
}

export function isInstrumentInWatchlist(
  watchlist: Watchlist,
  instrument: InstrumentKey,
): boolean {
  const targetExchange = instrument.exchange.trim().toUpperCase();
  const targetSymbol = instrument.symbol.trim().toUpperCase();
  return watchlist.items.some(
    (item) =>
      item.exchange.trim().toUpperCase() === targetExchange &&
      item.symbol.trim().toUpperCase() === targetSymbol,
  );
}

export function ScannerWatchlistMenu({
  instrument,
  editableWatchlists,
  disabled = false,
  compact = false,
  onAddToWatchlist,
}: ScannerWatchlistMenuProps) {
  const hasLocalWatchlists = editableWatchlists.length > 0;
  const isDisabled = disabled || !hasLocalWatchlists;
  const title = !hasLocalWatchlists
    ? 'Create a local watchlist to add scanner results (imported official watchlists are read-only).'
    : `Add ${instrument.exchange}:${instrument.symbol} to a local watchlist`;

  return (
    <select
      data-testid="scanner-add-watchlist-select"
      aria-label={`Add ${instrument.exchange}:${instrument.symbol} to watchlist`}
      title={title}
      value=""
      disabled={isDisabled}
      style={compact ? compactSelectStyle : selectStyle}
      onChange={(event) => {
        const raw = event.target.value;
        if (!raw) return;
        const watchlistId = Number(raw);
        if (!Number.isInteger(watchlistId) || watchlistId <= 0) return;
        onAddToWatchlist(watchlistId, instrument);
      }}
    >
      <option value="">{hasLocalWatchlists ? '+ Watchlist' : 'No local lists'}</option>
      {editableWatchlists.map((watchlist) => {
        const alreadyPresent = isInstrumentInWatchlist(watchlist, instrument);
        return (
          <option
            key={watchlist.id}
            value={String(watchlist.id)}
            disabled={alreadyPresent}
          >
            {alreadyPresent ? `${watchlist.name} ✓` : watchlist.name}
          </option>
        );
      })}
    </select>
  );
}

const selectStyle: React.CSSProperties = {
  height: 25,
  maxWidth: 112,
  background: 'var(--bg3)',
  color: 'var(--text)',
  border: '1px solid var(--border2)',
  borderRadius: 4,
  padding: '0 6px',
  fontSize: 11,
  fontWeight: 600,
  cursor: 'pointer',
};

const compactSelectStyle: React.CSSProperties = {
  ...selectStyle,
  height: 23,
  maxWidth: 96,
  padding: '0 5px',
};
