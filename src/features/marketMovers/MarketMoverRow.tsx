import React, { useState } from 'react';
import { formatNumberForExchange, formatPriceForExchange } from '@/plugins/exchangeProfiles';
import { formatCompactTurnover } from './marketMoversSelector';
import { EXTREME_MOVE_TOOLTIP, type NormalizedMoverRecord } from './marketMoversTypes';
import { marketMoversStyles } from './marketMoversStyles';

interface MarketMoverRowProps {
  record: NormalizedMoverRecord;
  index: number;
  selected: boolean;
  metric: 'change' | 'volume' | 'turnover' | 'high52w' | 'low52w';
  onSelect: (record: NormalizedMoverRecord) => void;
  onOpenActive: (record: NormalizedMoverRecord) => void;
  onOpenNewTab: (record: NormalizedMoverRecord) => void;
  onContextMenu?: (event: React.MouseEvent, record: NormalizedMoverRecord) => void;
}

export const MarketMoverRow = React.memo(function MarketMoverRow({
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

  const handleClick = (event: React.MouseEvent) => {
    onSelect(record);
    if (event.ctrlKey || event.metaKey) onOpenNewTab(record);
    else onOpenActive(record);
  };

  const positive = record.changePercent >= 0;
  const pctLabel = `${positive ? '+' : ''}${record.changePercent.toFixed(2)}%`;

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
        <div style={marketMoversStyles.symbolRow}>
          <span style={marketMoversStyles.symbolText} title={`${record.exchange}:${record.symbol}`}>
            {record.symbol}
          </span>
          {record.isExtremeMove ? (
            <span
              style={{ ...marketMoversStyles.badge, ...marketMoversStyles.warningBadge }}
              title={EXTREME_MOVE_TOOLTIP}
              aria-label="Extreme 1-day move"
            >
              !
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
        </div>
        <span style={marketMoversStyles.exchangeText}>
          {record.exchange}
          {record.series ? ` · ${record.series}` : ''}
          {record.isBuiltDaily ? ' · Intraday' : ''}
        </span>
      </div>
      <div style={marketMoversStyles.priceCol}>
        {formatPriceForExchange(record.close, record.exchange)}
      </div>
      <div
        style={{
          ...marketMoversStyles.changeCol,
          ...(metric === 'volume' || metric === 'turnover'
            ? marketMoversStyles.volumeCol
            : positive
              ? marketMoversStyles.greenText
              : marketMoversStyles.redText),
        }}
      >
        {metric === 'volume' ? (
          <>
            <span>
              {record.volumeRatio20 !== null
                ? `${record.volumeRatio20.toFixed(1)}x`
                : formatNumberForExchange(record.volume, record.exchange)}
            </span>
            <span
              style={{
                ...marketMoversStyles.volumeSubChange,
                ...(positive ? marketMoversStyles.greenText : marketMoversStyles.redText),
              }}
            >
              {pctLabel}
            </span>
          </>
        ) : metric === 'turnover' ? (
          <>
            <span>{formatCompactTurnover(record.turnover, record.exchange)}</span>
            <span
              style={{
                ...marketMoversStyles.volumeSubChange,
                ...(positive ? marketMoversStyles.greenText : marketMoversStyles.redText),
              }}
            >
              {pctLabel}
            </span>
          </>
        ) : metric === 'high52w' ? (
          <>
            <span>{pctLabel}</span>
            {record.high52w !== null ? (
              <span
                style={{
                  ...marketMoversStyles.volumeSubChange,
                  color: 'var(--text-mute)',
                }}
              >
                {`H ${formatPriceForExchange(record.high52w, record.exchange)}`}
              </span>
            ) : null}
          </>
        ) : metric === 'low52w' ? (
          <>
            <span>{pctLabel}</span>
            {record.low52w !== null ? (
              <span
                style={{
                  ...marketMoversStyles.volumeSubChange,
                  color: 'var(--text-mute)',
                }}
              >
                {`L ${formatPriceForExchange(record.low52w, record.exchange)}`}
              </span>
            ) : null}
          </>
        ) : (
          pctLabel
        )}
      </div>
    </div>
  );
});
