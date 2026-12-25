import React, { useState } from 'react';
import { formatNumberForExchange, formatPriceForExchange } from '@/plugins/exchangeProfiles';
import type { NormalizedMoverRecord } from './marketMoversTypes';
import { marketMoversStyles } from './marketMoversStyles';

interface MarketMoverRowProps {
  record: NormalizedMoverRecord;
  index: number;
  selected: boolean;
  metric: 'change' | 'volume';
  onSelect: (record: NormalizedMoverRecord) => void;
  onOpenActive: (record: NormalizedMoverRecord) => void;
  onOpenNewTab: (record: NormalizedMoverRecord) => void;
  onContextMenu?: (event: React.MouseEvent, record: NormalizedMoverRecord) => void;
}

export function MarketMoverRow({
  record,
  index,
  selected,
  metric,
  onSelect,
  onOpenActive,
  onOpenNewTab,
  onContextMenu,
}: MarketMoverRowProps) {
  const [hovered, setHovered] = useState(false);

  // UX-13: opens at once. Ctrl or the middle button opens a new tab, where a double click did.
  const handleClick = (event: React.MouseEvent) => {
    onSelect(record);
    if (event.ctrlKey || event.metaKey) onOpenNewTab(record);
    else onOpenActive(record);
  };

  const positive = record.changePercent >= 0;
  return (
    <div
      id={`market-mover-row-${index}`}
      data-market-mover-index={index}
      role="option"
      aria-selected={selected}
      tabIndex={-1}
      style={{
        ...marketMoversStyles.row,
        ...(hovered ? marketMoversStyles.rowHovered : null),
        ...(selected ? marketMoversStyles.rowSelected : null),
      }}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onClick={handleClick}
      onAuxClick={(event) => {
        if (event.button !== 1) return;
        event.preventDefault();
        onSelect(record);
        onOpenNewTab(record);
      }}
      title={`${record.exchange}:${record.symbol}. Click to open, Ctrl+click for a new tab.`}
      onContextMenu={(event) => {
        event.preventDefault();
        onSelect(record);
        onContextMenu?.(event, record);
      }}
    >
      <div style={marketMoversStyles.symbolCol}>
        <span style={marketMoversStyles.symbolText} title={`${record.exchange}:${record.symbol}`}>
          {record.symbol}
          {record.corporateActionWarning ? (
            <span
              style={{ ...marketMoversStyles.badge, ...marketMoversStyles.warningBadge }}
              title={record.corporateActionWarning}
            >
              CA
            </span>
          ) : null}
          {hovered || selected ? (
            <button
              type="button"
              tabIndex={-1}
              style={marketMoversStyles.newTabButton}
              title="Open in a new tab"
              aria-label={`Open ${record.symbol} in a new tab`}
              onClick={(event) => {
                event.stopPropagation();
                onSelect(record);
                onOpenNewTab(record);
              }}
            >
              +
            </button>
          ) : null}
        </span>
        <span style={marketMoversStyles.exchangeText}>{record.exchange}</span>
      </div>
      <div style={marketMoversStyles.priceCol}>{formatPriceForExchange(record.close, record.exchange)}</div>
      <div
        style={{
          ...marketMoversStyles.changeCol,
          ...(metric === 'volume'
            ? marketMoversStyles.volumeCol
            : positive
              ? marketMoversStyles.greenText
              : marketMoversStyles.redText),
        }}
      >
        {metric === 'volume'
          ? record.volumeRatio20 !== null
            ? `${record.volumeRatio20.toFixed(1)}x`
            : formatNumberForExchange(record.volume, record.exchange)
          : `${positive ? '+' : ''}${record.changePercent.toFixed(2)}%`}
      </div>
    </div>
  );
}
