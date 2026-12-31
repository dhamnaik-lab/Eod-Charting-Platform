import { useEffect, useMemo, useState, type CSSProperties } from 'react';
import type { QuoteStoreKind } from '@/platform';

export interface QuoteTransformSampleRow {
  label: string;
  open?: number;
  high?: number;
  low?: number;
  close?: number;
  price?: number;
  volume?: number;
  size?: number;
}

export type QuoteTransformAction =
  | { type: 'scale'; priceFactor: number; scaleVolume: boolean }
  | { type: 'clamp' }
  | { type: 'interpolate' }
  | { type: 'delete' };

export interface QuoteTransformModalProps {
  open: boolean;
  store: QuoteStoreKind;
  exchange: string;
  symbol: string;
  isTickStore: boolean;
  targetRowCount: number;
  sampleRows: QuoteTransformSampleRow[];
  priceDecimals: number;
  sizeDecimals: number;
  onApply: (action: QuoteTransformAction) => void;
  onClose: () => void;
}

const FACTOR_PRESETS: ReadonlyArray<{ label: string; value: number }> = [
  { label: '÷10 (0.1)', value: 0.1 },
  { label: '÷5 (0.2)', value: 0.2 },
  { label: '÷2 (0.5)', value: 0.5 },
  { label: '×2', value: 2 },
  { label: '×10', value: 10 },
];

type TransformMode = 'scale' | 'clamp' | 'interpolate' | 'delete';

function formatNum(value: number | undefined, decimals: number): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return '—';
  }
  return value.toFixed(Math.max(0, Math.min(8, decimals)));
}

function roundNum(value: number, decimals: number): number {
  const safe = Math.max(0, Math.min(8, Math.trunc(decimals)));
  const scale = 10 ** safe;
  return Math.round(value * scale) / scale;
}

export function QuoteTransformModal({
  open,
  store,
  exchange,
  symbol,
  isTickStore,
  targetRowCount,
  sampleRows,
  priceDecimals,
  sizeDecimals,
  onApply,
  onClose,
}: QuoteTransformModalProps) {
  const [mode, setMode] = useState<TransformMode>('scale');
  const [factorText, setFactorText] = useState('0.5');
  const [scaleVolume, setScaleVolume] = useState(true);

  useEffect(() => {
    if (!open) return;
    if (isTickStore && mode === 'clamp') {
      setMode('scale');
    }
  }, [isTickStore, mode, open]);

  useEffect(() => {
    if (!open) return undefined;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose, open]);

  const parsedFactor = Number(factorText);
  const factorValid = Number.isFinite(parsedFactor) && parsedFactor > 0;

  const previewRows = useMemo(() => {
    return sampleRows.slice(0, 5).map((row) => {
      if (mode === 'scale' && factorValid) {
        if (isTickStore) {
          const oldP = row.price ?? 0;
          const oldS = row.size ?? 0;
          const newP = roundNum(oldP * parsedFactor, priceDecimals);
          const newS = scaleVolume
            ? Math.max(0, roundNum(oldS / parsedFactor, sizeDecimals))
            : oldS;
          return {
            label: row.label,
            before: `P ${formatNum(oldP, priceDecimals)} · Sz ${formatNum(oldS, sizeDecimals)}`,
            after: `P ${formatNum(newP, priceDecimals)} · Sz ${formatNum(newS, sizeDecimals)}`,
          };
        }
        const o = row.open ?? 0;
        const h = row.high ?? 0;
        const l = row.low ?? 0;
        const c = row.close ?? 0;
        const v = row.volume ?? 0;
        const nV = scaleVolume ? Math.max(0, roundNum(v / parsedFactor, sizeDecimals)) : v;
        return {
          label: row.label,
          before: `O ${formatNum(o, priceDecimals)} H ${formatNum(h, priceDecimals)} L ${formatNum(l, priceDecimals)} C ${formatNum(c, priceDecimals)} V ${formatNum(v, sizeDecimals)}`,
          after: `O ${formatNum(roundNum(o * parsedFactor, priceDecimals), priceDecimals)} H ${formatNum(roundNum(h * parsedFactor, priceDecimals), priceDecimals)} L ${formatNum(roundNum(l * parsedFactor, priceDecimals), priceDecimals)} C ${formatNum(roundNum(c * parsedFactor, priceDecimals), priceDecimals)} V ${formatNum(nV, sizeDecimals)}`,
        };
      }
      if (mode === 'clamp' && !isTickStore) {
        const o = row.open ?? 0;
        const h = row.high ?? 0;
        const l = row.low ?? 0;
        const c = row.close ?? 0;
        const nextH = Math.max(o, h, l, c);
        const nextL = Math.min(o, h, l, c);
        return {
          label: row.label,
          before: `H ${formatNum(h, priceDecimals)} · L ${formatNum(l, priceDecimals)}`,
          after: `H ${formatNum(nextH, priceDecimals)} · L ${formatNum(nextL, priceDecimals)}`,
        };
      }
      if (mode === 'interpolate') {
        return {
          label: row.label,
          before: isTickStore
            ? `P ${formatNum(row.price, priceDecimals)}`
            : `C ${formatNum(row.close, priceDecimals)}`,
          after: 'Linearly interpolated from nearest valid neighbors',
        };
      }
      if (mode === 'delete') {
        return {
          label: row.label,
          before: 'Active row',
          after: 'Marked for deletion (staged)',
        };
      }
      return { label: row.label, before: '—', after: 'Enter a positive factor k > 0' };
    });
  }, [factorValid, isTickStore, mode, parsedFactor, priceDecimals, sampleRows, scaleVolume, sizeDecimals]);

  if (!open) {
    return null;
  }

  const canApply = targetRowCount > 0 && (mode !== 'scale' || factorValid);

  const handleSubmit = () => {
    if (!canApply) return;
    if (mode === 'scale') {
      onApply({ type: 'scale', priceFactor: parsedFactor, scaleVolume });
    } else if (mode === 'clamp') {
      onApply({ type: 'clamp' });
    } else if (mode === 'interpolate') {
      onApply({ type: 'interpolate' });
    } else {
      onApply({ type: 'delete' });
    }
    onClose();
  };

  return (
    <div style={backdropStyle} onMouseDown={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Bulk Quote Transform"
        style={modalStyle}
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div style={headerStyle}>
          <div>
            <strong style={{ fontSize: 13, color: 'var(--text)' }}>Bulk Transform</strong>
            <div style={{ fontSize: 11, color: 'var(--text-dim)', marginTop: 2 }}>
              {exchange}:{symbol} · {store} · {targetRowCount.toLocaleString()} target row(s)
            </div>
          </div>
          <button type="button" style={closeButtonStyle} onClick={onClose} aria-label="Close">
            ×
          </button>
        </div>

        <div style={bodyStyle}>
          <div style={modeTabsStyle}>
            <button
              type="button"
              style={modePillStyle(mode === 'scale')}
              onClick={() => setMode('scale')}
            >
              Scale (Price × k)
            </button>
            {!isTickStore ? (
              <button
                type="button"
                style={modePillStyle(mode === 'clamp')}
                onClick={() => setMode('clamp')}
              >
                Auto-Clamp H/L
              </button>
            ) : null}
            <button
              type="button"
              style={modePillStyle(mode === 'interpolate')}
              onClick={() => setMode('interpolate')}
            >
              Interpolate
            </button>
            <button
              type="button"
              style={modePillStyle(mode === 'delete')}
              onClick={() => setMode('delete')}
            >
              Mark Deleted
            </button>
          </div>

          {mode === 'scale' ? (
            <div style={sectionStyle}>
              <div style={rowStyle}>
                <label style={labelStyle}>
                  <span>Factor k (price × k)</span>
                  <input
                    type="number"
                    step="any"
                    min="0.000001"
                    value={factorText}
                    onChange={(event) => setFactorText(event.target.value)}
                    style={numberInputStyle}
                  />
                </label>
                <label style={checkboxLabelStyle}>
                  <input
                    type="checkbox"
                    checked={scaleVolume}
                    onChange={(event) => setScaleVolume(event.target.checked)}
                  />
                  <span>
                    Adjust {isTickStore ? 'Size' : 'Volume'} inversely ({isTickStore ? 'Size' : 'Volume'} ÷ k)
                  </span>
                </label>
              </div>
              <div style={presetRowStyle}>
                {FACTOR_PRESETS.map((preset) => (
                  <button
                    key={preset.label}
                    type="button"
                    style={presetButtonStyle(factorValid && Math.abs(parsedFactor - preset.value) < 1e-9)}
                    onClick={() => setFactorText(String(preset.value))}
                  >
                    {preset.label}
                  </button>
                ))}
              </div>
              {!factorValid ? (
                <div style={errorTextStyle}>Factor k must be a finite number greater than 0.</div>
              ) : null}
            </div>
          ) : null}

          <div style={previewSectionStyle}>
            <div style={previewTitleStyle}>Before / After Preview (up to 5 rows)</div>
            {previewRows.length === 0 ? (
              <div style={emptyPreviewStyle}>No sample rows in current target selection.</div>
            ) : (
              <div style={previewListStyle}>
                {previewRows.map((row, idx) => (
                  <div key={`${row.label}:${idx}`} style={previewRowStyle}>
                    <div style={previewLabelStyle}>{row.label}</div>
                    <div style={previewBeforeStyle}>{row.before}</div>
                    <div style={previewArrowStyle}>→</div>
                    <div style={previewAfterStyle}>{row.after}</div>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div style={noteStyle}>
            Changes are staged and undoable until you click Commit Batch. Live-feed guards and atomic batch checks remain active on commit.
          </div>
        </div>

        <div style={footerStyle}>
          <button type="button" style={secondaryButtonStyle} onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            style={mode === 'delete' ? dangerButtonStyle : primaryButtonStyle}
            onClick={handleSubmit}
            disabled={!canApply}
          >
            Stage Transform ({targetRowCount.toLocaleString()})
          </button>
        </div>
      </div>
    </div>
  );
}

const backdropStyle: CSSProperties = {
  position: 'fixed',
  inset: 0,
  background: 'var(--overlay-bg)',
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  zIndex: 1200,
  padding: 16,
};

const modalStyle: CSSProperties = {
  width: 620,
  maxWidth: '96vw',
  maxHeight: '88vh',
  display: 'flex',
  flexDirection: 'column',
  background: 'var(--bg2)',
  border: '1px solid var(--border2)',
  borderRadius: 8,
  boxShadow: 'var(--shadow-lg)',
  overflow: 'hidden',
};

const headerStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  padding: '10px 14px',
  borderBottom: '1px solid var(--border)',
  background: 'var(--bg3)',
};

const closeButtonStyle: CSSProperties = {
  width: 24,
  height: 24,
  padding: 0,
  fontSize: 16,
  border: 'none',
  borderRadius: 4,
  background: 'transparent',
  color: 'var(--text-dim)',
  cursor: 'pointer',
};

const bodyStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 12,
  padding: 14,
  overflowY: 'auto',
};

const modeTabsStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 6,
  flexWrap: 'wrap',
};

function modePillStyle(active: boolean): CSSProperties {
  return {
    height: 26,
    padding: '0 10px',
    fontSize: 12,
    fontWeight: active ? 600 : 400,
    border: active ? '1px solid var(--accent)' : '1px solid var(--border2)',
    borderRadius: 4,
    background: active ? 'var(--accent-soft)' : 'var(--control-bg)',
    color: active ? 'var(--accent-text)' : 'var(--text)',
    cursor: 'pointer',
  };
}

const sectionStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 8,
  padding: 10,
  border: '1px solid var(--border)',
  borderRadius: 6,
  background: 'var(--bg)',
};

const rowStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 14,
  flexWrap: 'wrap',
};

const labelStyle: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 8,
  fontSize: 12,
  color: 'var(--text)',
};

const numberInputStyle: CSSProperties = {
  width: 110,
  height: 26,
  padding: '0 8px',
  fontSize: 12,
  border: '1px solid var(--border2)',
  borderRadius: 4,
  background: 'var(--bg2)',
  color: 'var(--text)',
};

const checkboxLabelStyle: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 6,
  fontSize: 12,
  color: 'var(--text-dim)',
  cursor: 'pointer',
};

const presetRowStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 6,
  flexWrap: 'wrap',
};

function presetButtonStyle(active: boolean): CSSProperties {
  return {
    height: 22,
    padding: '0 8px',
    fontSize: 11,
    border: active ? '1px solid var(--accent)' : '1px solid var(--border)',
    borderRadius: 3,
    background: active ? 'var(--accent-soft)' : 'var(--bg2)',
    color: active ? 'var(--accent-text)' : 'var(--text-dim)',
    cursor: 'pointer',
  };
}

const errorTextStyle: CSSProperties = {
  fontSize: 11,
  color: 'var(--red-text)',
};

const previewSectionStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 6,
};

const previewTitleStyle: CSSProperties = {
  fontSize: 11,
  fontWeight: 600,
  color: 'var(--text-dim)',
};

const emptyPreviewStyle: CSSProperties = {
  padding: 10,
  fontSize: 11,
  color: 'var(--text-mute)',
  border: '1px solid var(--border)',
  borderRadius: 4,
  background: 'var(--bg)',
};

const previewListStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  border: '1px solid var(--border)',
  borderRadius: 4,
  background: 'var(--bg)',
  overflow: 'hidden',
};

const previewRowStyle: CSSProperties = {
  display: 'grid',
  gridTemplateColumns: '125px minmax(0, 1fr) 16px minmax(0, 1fr)',
  gap: 6,
  alignItems: 'center',
  padding: '5px 8px',
  fontSize: 11,
  borderBottom: '1px solid var(--border)',
  fontVariantNumeric: 'tabular-nums',
};

const previewLabelStyle: CSSProperties = {
  fontWeight: 600,
  color: 'var(--text)',
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
};

const previewBeforeStyle: CSSProperties = {
  color: 'var(--text-dim)',
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
};

const previewArrowStyle: CSSProperties = {
  color: 'var(--text-mute)',
  textAlign: 'center',
};

const previewAfterStyle: CSSProperties = {
  color: 'var(--accent-text)',
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
};

const noteStyle: CSSProperties = {
  fontSize: 11,
  color: 'var(--text-mute)',
};

const footerStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'flex-end',
  gap: 8,
  padding: '10px 14px',
  borderTop: '1px solid var(--border)',
  background: 'var(--bg3)',
};

const secondaryButtonStyle: CSSProperties = {
  height: 28,
  padding: '0 12px',
  fontSize: 12,
  border: '1px solid var(--border2)',
  borderRadius: 4,
  background: 'var(--control-bg)',
  color: 'var(--text)',
  cursor: 'pointer',
};

const primaryButtonStyle: CSSProperties = {
  height: 28,
  padding: '0 14px',
  fontSize: 12,
  fontWeight: 600,
  border: '1px solid var(--accent)',
  borderRadius: 4,
  background: 'var(--accent)',
  color: 'var(--accent-contrast)',
  cursor: 'pointer',
};

const dangerButtonStyle: CSSProperties = {
  height: 28,
  padding: '0 14px',
  fontSize: 12,
  fontWeight: 600,
  border: '1px solid var(--red)',
  borderRadius: 4,
  background: 'var(--red)',
  color: 'var(--accent-contrast)',
  cursor: 'pointer',
};
