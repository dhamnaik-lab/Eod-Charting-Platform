import { useMemo, useState, type CSSProperties } from 'react';
import type {
  QuoteAnomalyItem,
  QuoteAnomalyKind,
  ScanQuoteAnomaliesResult,
} from '@/platform';

export interface QuoteAnomalyPanelProps {
  open: boolean;
  loading: boolean;
  error: string | null;
  result: ScanQuoteAnomaliesResult | null;
  canMutate: boolean;
  onScan: (options: { spikeThresholdPct: number; maxCalendarGapDays: number }) => void;
  onJumpToAnomaly: (item: QuoteAnomalyItem) => void;
  onApplyFix: (item: QuoteAnomalyItem) => void;
  onApplyFixAll: (kind: 'CLAMP_HL' | 'DELETE_ZERO_VOL') => void;
  onClose: () => void;
}

const KIND_LABELS: Record<QuoteAnomalyKind, string> = {
  OHLC_BOUNDS: 'OHLC',
  ZERO_OR_NEG_PRICE: 'Price<=0',
  UNADJUSTED_SPIKE: 'Spike',
  ZERO_VOL_FLAT: 'Zero-Vol',
  CALENDAR_GAP: 'Gap',
};

const FIX_LABELS: Record<NonNullable<QuoteAnomalyItem['suggestedFix']>, string> = {
  CLAMP_HL: 'Clamp H/L',
  INTERPOLATE: 'Interpolate',
  DELETE: 'Mark Delete',
};

export function QuoteAnomalyPanel({
  open,
  loading,
  error,
  result,
  canMutate,
  onScan,
  onJumpToAnomaly,
  onApplyFix,
  onApplyFixAll,
  onClose,
}: QuoteAnomalyPanelProps) {
  const [spikeThresholdPct, setSpikeThresholdPct] = useState('30');
  const [maxCalendarGapDays, setMaxCalendarGapDays] = useState('5');
  const [kindFilter, setKindFilter] = useState<QuoteAnomalyKind | 'ALL'>('ALL');
  const [collapsed, setCollapsed] = useState(false);

  const countsByKind = useMemo(() => {
    const counts: Record<QuoteAnomalyKind, number> = {
      OHLC_BOUNDS: 0,
      ZERO_OR_NEG_PRICE: 0,
      UNADJUSTED_SPIKE: 0,
      ZERO_VOL_FLAT: 0,
      CALENDAR_GAP: 0,
    };
    if (!result) return counts;
    for (const item of result.items) {
      counts[item.kind] += 1;
    }
    return counts;
  }, [result]);

  const filteredItems = useMemo(() => {
    if (!result) return [];
    if (kindFilter === 'ALL') return result.items;
    return result.items.filter((item) => item.kind === kindFilter);
  }, [kindFilter, result]);

  if (!open) {
    return null;
  }

  const triggerScan = () => {
    const parsedSpike = Number(spikeThresholdPct);
    const parsedGap = Number(maxCalendarGapDays);
    const safeSpike = Number.isFinite(parsedSpike) ? Math.min(500, Math.max(5, parsedSpike)) : 30;
    const safeGap = Number.isFinite(parsedGap) ? Math.min(60, Math.max(2, Math.round(parsedGap))) : 5;
    setSpikeThresholdPct(String(safeSpike));
    setMaxCalendarGapDays(String(safeGap));
    onScan({ spikeThresholdPct: safeSpike, maxCalendarGapDays: safeGap });
  };

  return (
    <div style={panelContainerStyle}>
      <div style={headerRowStyle}>
        <div style={titleGroupStyle}>
          <button
            type="button"
            style={iconToggleButtonStyle}
            onClick={() => setCollapsed((prev) => !prev)}
            title={collapsed ? 'Expand anomaly list' : 'Collapse anomaly list'}
            aria-label={collapsed ? 'Expand anomaly list' : 'Collapse anomaly list'}
          >
            {collapsed ? '▸' : '▾'}
          </button>
          <strong style={{ fontSize: 12, color: 'var(--text)' }}>Anomaly QA</strong>
          {result ? (
            <span style={summaryTextStyle}>
              {result.scannedRows.toLocaleString()} rows scanned ·{' '}
              <span style={{ color: result.errorCount > 0 ? 'var(--red-text)' : 'var(--text-dim)' }}>
                {result.errorCount} error{result.errorCount === 1 ? '' : 's'}
              </span>{' '}
              ·{' '}
              <span style={{ color: result.warningCount > 0 ? 'var(--yellow-text)' : 'var(--text-dim)' }}>
                {result.warningCount} warning{result.warningCount === 1 ? '' : 's'}
              </span>
              {result.truncated ? ` (showing first ${result.items.length} of ${result.totalFound})` : ''}
            </span>
          ) : (
            <span style={summaryTextStyle}>Click Scan to inspect prices, spikes, zero-vol bars & gaps.</span>
          )}
        </div>

        <div style={controlsGroupStyle}>
          <label style={paramLabelStyle} title="Price jump warning threshold (percent)">
            <span>Spike %</span>
            <input
              type="number"
              min={5}
              max={500}
              step={1}
              value={spikeThresholdPct}
              onChange={(event) => setSpikeThresholdPct(event.target.value)}
              style={paramInputStyle}
              disabled={loading}
            />
          </label>
          <label style={paramLabelStyle} title="Minimum missing weekday trading days for a calendar gap warning">
            <span>Gap d</span>
            <input
              type="number"
              min={2}
              max={60}
              step={1}
              value={maxCalendarGapDays}
              onChange={(event) => setMaxCalendarGapDays(event.target.value)}
              style={paramInputStyle}
              disabled={loading}
            />
          </label>
          <button
            type="button"
            style={scanButtonStyle}
            onClick={triggerScan}
            disabled={loading}
          >
            {loading ? 'Scanning…' : 'Scan'}
          </button>
          {canMutate && countsByKind.OHLC_BOUNDS > 0 ? (
            <button
              type="button"
              style={actionButtonStyle}
              onClick={() => onApplyFixAll('CLAMP_HL')}
              disabled={loading}
            >
              Clamp All H/L ({countsByKind.OHLC_BOUNDS})
            </button>
          ) : null}
          {canMutate && countsByKind.ZERO_VOL_FLAT > 0 ? (
            <button
              type="button"
              style={actionButtonStyle}
              onClick={() => onApplyFixAll('DELETE_ZERO_VOL')}
              disabled={loading}
            >
              Mark Zero-Vol ({countsByKind.ZERO_VOL_FLAT})
            </button>
          ) : null}
          <button type="button" style={closeButtonStyle} onClick={onClose} aria-label="Close anomaly panel">
            ×
          </button>
        </div>
      </div>

      {error ? <div style={errorStripStyle}>{error}</div> : null}

      {!collapsed && result ? (
        <div style={bodyStyle}>
          <div style={filterStripStyle}>
            <button
              type="button"
              style={filterPillStyle(kindFilter === 'ALL')}
              onClick={() => setKindFilter('ALL')}
            >
              All ({result.items.length})
            </button>
            {(Object.keys(KIND_LABELS) as QuoteAnomalyKind[]).map((kind) => (
              <button
                key={kind}
                type="button"
                style={filterPillStyle(kindFilter === kind)}
                onClick={() => setKindFilter(kind)}
              >
                {KIND_LABELS[kind]} ({countsByKind[kind]})
              </button>
            ))}
          </div>

          {filteredItems.length === 0 ? (
            <div style={emptyStyle}>
              {result.items.length === 0
                ? 'No anomalies detected for the current scope and thresholds.'
                : 'No anomalies match the active filter.'}
            </div>
          ) : (
            <div style={listStyle} role="list">
              {filteredItems.map((item, idx) => (
                <div
                  key={`${item.kind}:${item.rowKey}:${idx}`}
                  role="listitem"
                  style={itemRowStyle}
                >
                  <span style={severityBadgeStyle(item.severity)}>
                    {item.severity === 'error' ? 'ERR' : 'WARN'}
                  </span>
                  <span style={kindBadgeStyle}>{KIND_LABELS[item.kind]}</span>
                  <span style={dateTextStyle}>
                    {item.date}
                    {item.time ? ` ${item.time}` : ''}
                  </span>
                  <span style={messageTextStyle} title={item.message}>
                    {item.message}
                  </span>
                  <div style={rowActionsStyle}>
                    <button
                      type="button"
                      style={smallActionButtonStyle}
                      onClick={() => onJumpToAnomaly(item)}
                    >
                      Jump
                    </button>
                    {canMutate && item.suggestedFix ? (
                      <button
                        type="button"
                        style={smallFixButtonStyle}
                        onClick={() => onApplyFix(item)}
                      >
                        {FIX_LABELS[item.suggestedFix]}
                      </button>
                    ) : null}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      ) : null}
    </div>
  );
}

const panelContainerStyle: CSSProperties = {
  borderBottom: '1px solid var(--border)',
  background: 'var(--bg2)',
  display: 'flex',
  flexDirection: 'column',
  flex: '0 0 auto',
};

const headerRowStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: 8,
  flexWrap: 'wrap',
  padding: '6px 10px',
  borderBottom: '1px solid var(--border)',
};

const titleGroupStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 8,
  minWidth: 0,
  flex: '1 1 240px',
};

const controlsGroupStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 6,
  flexWrap: 'wrap',
};

const iconToggleButtonStyle: CSSProperties = {
  width: 20,
  height: 20,
  padding: 0,
  border: '1px solid var(--border)',
  borderRadius: 3,
  background: 'var(--control-bg)',
  color: 'var(--text)',
  cursor: 'pointer',
  fontSize: 11,
  lineHeight: 1,
};

const summaryTextStyle: CSSProperties = {
  fontSize: 11,
  color: 'var(--text-dim)',
  whiteSpace: 'nowrap',
  overflow: 'hidden',
  textOverflow: 'ellipsis',
};

const paramLabelStyle: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 4,
  fontSize: 11,
  color: 'var(--text-dim)',
};

const paramInputStyle: CSSProperties = {
  width: 50,
  height: 22,
  padding: '0 4px',
  fontSize: 11,
  border: '1px solid var(--border2)',
  borderRadius: 3,
  background: 'var(--bg)',
  color: 'var(--text)',
};

const scanButtonStyle: CSSProperties = {
  height: 22,
  padding: '0 10px',
  fontSize: 11,
  fontWeight: 600,
  border: '1px solid var(--accent)',
  borderRadius: 3,
  background: 'var(--accent)',
  color: 'var(--accent-contrast)',
  cursor: 'pointer',
};

const actionButtonStyle: CSSProperties = {
  height: 22,
  padding: '0 8px',
  fontSize: 11,
  border: '1px solid var(--border2)',
  borderRadius: 3,
  background: 'var(--control-bg)',
  color: 'var(--text)',
  cursor: 'pointer',
};

const closeButtonStyle: CSSProperties = {
  width: 22,
  height: 22,
  padding: 0,
  fontSize: 14,
  lineHeight: 1,
  border: '1px solid transparent',
  borderRadius: 3,
  background: 'transparent',
  color: 'var(--text-dim)',
  cursor: 'pointer',
};

const errorStripStyle: CSSProperties = {
  padding: '5px 10px',
  fontSize: 11,
  color: 'var(--red-text)',
  background: 'color-mix(in srgb, var(--red) 12%, var(--bg2))',
  borderBottom: '1px solid var(--border)',
};

const bodyStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  maxHeight: 200,
};

const filterStripStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 4,
  flexWrap: 'wrap',
  padding: '4px 10px',
  borderBottom: '1px solid var(--border)',
  background: 'var(--bg3)',
};

function filterPillStyle(active: boolean): CSSProperties {
  return {
    height: 20,
    padding: '0 8px',
    fontSize: 10,
    fontWeight: active ? 600 : 400,
    border: active ? '1px solid var(--accent)' : '1px solid var(--border)',
    borderRadius: 10,
    background: active ? 'var(--accent-soft)' : 'var(--bg)',
    color: active ? 'var(--accent-text)' : 'var(--text-dim)',
    cursor: 'pointer',
  };
}

const emptyStyle: CSSProperties = {
  padding: '10px 12px',
  fontSize: 11,
  color: 'var(--green-text)',
};

const listStyle: CSSProperties = {
  overflowY: 'auto',
  maxHeight: 162,
  display: 'flex',
  flexDirection: 'column',
};

const itemRowStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 8,
  padding: '4px 10px',
  borderBottom: '1px solid var(--border)',
  fontSize: 11,
};

function severityBadgeStyle(severity: QuoteAnomalyItem['severity']): CSSProperties {
  const isError = severity === 'error';
  return {
    padding: '1px 5px',
    borderRadius: 3,
    fontSize: 9,
    fontWeight: 700,
    letterSpacing: '0.03em',
    flex: '0 0 auto',
    color: isError ? 'var(--red-text)' : 'var(--yellow-text)',
    background: isError
      ? 'color-mix(in srgb, var(--red) 15%, var(--bg))'
      : 'color-mix(in srgb, var(--yellow-text) 14%, var(--bg))',
    border: isError
      ? '1px solid color-mix(in srgb, var(--red) 40%, var(--border))'
      : '1px solid color-mix(in srgb, var(--yellow-text) 35%, var(--border))',
  };
}

const kindBadgeStyle: CSSProperties = {
  padding: '1px 5px',
  borderRadius: 3,
  fontSize: 10,
  color: 'var(--text-dim)',
  background: 'var(--bg3)',
  border: '1px solid var(--border)',
  flex: '0 0 auto',
};

const dateTextStyle: CSSProperties = {
  fontVariantNumeric: 'tabular-nums',
  fontWeight: 600,
  color: 'var(--text)',
  flex: '0 0 auto',
  minWidth: 82,
};

const messageTextStyle: CSSProperties = {
  flex: '1 1 auto',
  minWidth: 0,
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
  color: 'var(--text-dim)',
};

const rowActionsStyle: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 4,
  flex: '0 0 auto',
};

const smallActionButtonStyle: CSSProperties = {
  height: 20,
  padding: '0 7px',
  fontSize: 10,
  border: '1px solid var(--border2)',
  borderRadius: 3,
  background: 'var(--control-bg)',
  color: 'var(--text)',
  cursor: 'pointer',
};

const smallFixButtonStyle: CSSProperties = {
  height: 20,
  padding: '0 7px',
  fontSize: 10,
  fontWeight: 600,
  border: '1px solid color-mix(in srgb, var(--accent) 45%, var(--border2))',
  borderRadius: 3,
  background: 'var(--accent-soft)',
  color: 'var(--accent-text)',
  cursor: 'pointer',
};
