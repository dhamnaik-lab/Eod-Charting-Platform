import type { CSSProperties } from 'react';
import { EMPTY_STATE_COMMANDS, openSymbolSearch } from '@/features/app/appCommandDispatch';

/**
 * Smooth UI Phase 2 B2: shared loading/empty-state primitives.
 * The shimmer animation lives on the `eod-skeleton` CSS class (global.css) so the
 * single prefers-reduced-motion block can disable it; never set it inline.
 */
export function Skeleton({ width = '100%', height = 12, radius = 4, style }: {
  width?: number | string;
  height?: number | string;
  radius?: number;
  style?: CSSProperties;
}) {
  return (
    <span
      className="eod-skeleton"
      aria-hidden="true"
      data-testid="eod-skeleton"
      style={{ display: 'block', width, height, borderRadius: radius, ...style }}
    />
  );
}

export function SkeletonRows({ rows = 6, label }: { rows?: number; label: string }) {
  return (
    <div role="status" aria-live="polite" aria-busy="true" style={skeletonRowsStyle}>
      <span style={visuallyHiddenStyle}>{label}</span>
      {Array.from({ length: rows }, (_, index) => (
        <div key={index} style={skeletonRowStyle}>
          <Skeleton width={`${38 + ((index * 17) % 30)}%`} height={10} />
          <Skeleton width={42} height={10} />
        </div>
      ))}
    </div>
  );
}

export function ChartLoadingSkeleton({ label }: { label: string }) {
  return (
    <div role="status" aria-live="polite" aria-busy="true" style={chartSkeletonStyle} data-testid="chart-loading-skeleton">
      <div style={chartSkeletonBarsStyle} aria-hidden="true">
        {Array.from({ length: 18 }, (_, index) => (
          <Skeleton key={index} width={8} height={`${30 + ((index * 23) % 55)}%`} radius={2} />
        ))}
      </div>
      <div style={chartSkeletonLabelStyle}>{label}</div>
    </div>
  );
}

export type EmptyStateAction = { label: string; commandId: string };

const BHAVCOPY_ACTION: EmptyStateAction = { label: 'Run Bhavcopy Update', commandId: EMPTY_STATE_COMMANDS.runBhavcopyUpdate };
const IMPORT_DATA_ACTION: EmptyStateAction = { label: 'Import data', commandId: EMPTY_STATE_COMMANDS.importData };

/** The Bhavcopy command exists only while the india-bhavcopy plugin is active; otherwise offer import alone. */
export function getChartEmptyStateActions(bhavcopyActive: boolean): readonly EmptyStateAction[] {
  return bhavcopyActive ? [BHAVCOPY_ACTION, IMPORT_DATA_ACTION] : [IMPORT_DATA_ACTION];
}

export function chartEmptyStateMessage(symbol: string | null | undefined): string {
  return `No data for ${symbol && symbol.trim() ? symbol.trim() : 'this symbol'}`;
}

export function ChartEmptyState({ symbol, bhavcopyActive, onCommand }: {
  symbol: string | null | undefined;
  bhavcopyActive: boolean;
  onCommand: (commandId: string) => void;
}) {
  return (
    <div role="status" style={chartEmptyStyle} data-testid="chart-empty-state">
      <div style={chartEmptyTitleStyle}>{chartEmptyStateMessage(symbol)}</div>
      <div style={chartEmptyHintStyle}>
        {bhavcopyActive
          ? 'Download end-of-day data or import a file to chart this symbol.'
          : 'Import a file to chart this symbol.'}
      </div>
      <div style={chartEmptyActionsStyle}>
        {getChartEmptyStateActions(bhavcopyActive).map((action, index) => (
          <button
            key={action.commandId}
            type="button"
            data-command-id={action.commandId}
            style={index === 0 ? primaryButtonStyle : secondaryButtonStyle}
            onClick={() => onCommand(action.commandId)}
          >
            {action.label}
          </button>
        ))}
      </div>
    </div>
  );
}

/** The line in the middle of an intraday chart without bars, with an import button when an import can fill it. */
export function IntradayChartNotice({
  text,
  onImport,
  onShowDaily,
}: {
  text: string;
  onImport?: () => void;
  /** UX-23: a chart copied to a new tab can have no intraday data; one click shows its daily bars. */
  onShowDaily?: () => void;
}) {
  return (
    <div style={intradayNoticeStyle} role="status">
      <div>{text}</div>
      {onImport || onShowDaily ? (
        <div style={{ display: 'flex', gap: 8, justifyContent: 'center', marginTop: 8 }}>
          {onImport ? (
            <button
              type="button"
              data-command-id={EMPTY_STATE_COMMANDS.importData}
              style={{ ...primaryButtonStyle, pointerEvents: 'auto' }}
              onMouseDown={(event) => event.stopPropagation()}
              onClick={onImport}
            >
              {IMPORT_DATA_ACTION.label}
            </button>
          ) : null}
          {onShowDaily ? (
            <button
              type="button"
              style={{ ...secondaryButtonStyle, pointerEvents: 'auto' }}
              onMouseDown={(event) => event.stopPropagation()}
              onClick={onShowDaily}
            >
              Show daily chart
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

/**
 * Watchlist "Add symbol": focus the existing quick-add input; fall back to the
 * symbol-mode command palette when the input is not rendered (no database).
 */
export function focusWatchlistQuickAdd(input: { focus: () => void } | null | undefined): 'input' | 'palette' {
  if (input) {
    input.focus();
    return 'input';
  }
  openSymbolSearch();
  return 'palette';
}

export function ListEmptyState({ hint, onAddSymbol }: { hint: string; onAddSymbol?: () => void }) {
  return (
    <div style={listEmptyStyle} data-testid="list-empty-state">
      <div>{hint}</div>
      {onAddSymbol ? (
        <button type="button" data-command-id="palette:symbol" style={{ ...secondaryButtonStyle, marginTop: 8 }} onClick={onAddSymbol}>
          Add symbol
        </button>
      ) : null}
    </div>
  );
}

// The chart behind the line can still be dragged; only the button takes the pointer.
const intradayNoticeStyle: CSSProperties = {
  position: 'absolute',
  left: '50%',
  top: '42%',
  transform: 'translate(-50%, -50%)',
  maxWidth: '70%',
  padding: '8px 12px',
  border: '1px solid var(--border)',
  borderRadius: 'var(--panel-radius)',
  background: 'var(--bg2)',
  color: 'var(--text-dim)',
  fontSize: 12,
  lineHeight: 1.4,
  textAlign: 'center',
  pointerEvents: 'none',
  zIndex: 5,
};
const visuallyHiddenStyle: CSSProperties = {
  position: 'absolute', width: 1, height: 1, overflow: 'hidden', clip: 'rect(0 0 0 0)', whiteSpace: 'nowrap',
};
const skeletonRowsStyle: CSSProperties = { display: 'flex', flexDirection: 'column', gap: 10, padding: '10px 12px' };
const skeletonRowStyle: CSSProperties = { display: 'flex', justifyContent: 'space-between', gap: 12 };
// Above the engine canvases (z-index 1 and 2), below the legend (6). Opaque, so the canvas's own
// "No chart data loaded" text does not show through.
const CHART_STATE_Z_INDEX = 3;
const chartSkeletonStyle: CSSProperties = {
  position: 'absolute', inset: 0, zIndex: CHART_STATE_Z_INDEX, display: 'flex', flexDirection: 'column', alignItems: 'center',
  justifyContent: 'center', gap: 12, background: 'var(--chart-bg)', color: 'var(--text)', fontSize: 12,
};
const chartSkeletonBarsStyle: CSSProperties = {
  display: 'flex', alignItems: 'flex-end', gap: 6, width: 'min(60%, 260px)', height: 96,
};
const chartSkeletonLabelStyle: CSSProperties = { color: 'var(--text-dim)' };
const chartEmptyStyle: CSSProperties = {
  position: 'absolute', inset: 0, zIndex: CHART_STATE_Z_INDEX, background: 'var(--chart-bg)', display: 'flex', flexDirection: 'column', alignItems: 'center',
  justifyContent: 'center', gap: 6, padding: 24, textAlign: 'center', color: 'var(--text)', pointerEvents: 'auto',
};
const chartEmptyTitleStyle: CSSProperties = { fontSize: 14, fontWeight: 600 };
const chartEmptyHintStyle: CSSProperties = { fontSize: 12, color: 'var(--text-dim)' };
const chartEmptyActionsStyle: CSSProperties = { display: 'flex', gap: 8, marginTop: 8 };
const primaryButtonStyle: CSSProperties = {
  padding: '5px 12px', borderRadius: 4, border: '1px solid var(--accent)', background: 'var(--accent)',
  color: 'var(--accent-contrast)', fontSize: 12, cursor: 'pointer',
};
const secondaryButtonStyle: CSSProperties = {
  padding: '5px 12px', borderRadius: 4, border: '1px solid var(--border)', background: 'var(--control-bg)',
  color: 'var(--text)', fontSize: 12, cursor: 'pointer',
};
const listEmptyStyle: CSSProperties = {
  display: 'flex', flexDirection: 'column', alignItems: 'center', padding: '16px 12px', textAlign: 'center',
  color: 'var(--text-dim)', fontSize: 12,
};
