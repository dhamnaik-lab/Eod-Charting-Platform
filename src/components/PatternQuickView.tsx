import React, { useRef } from 'react';
import { createPortal } from 'react-dom';
import { useDialogFocus } from '@/features/app/useDialogFocus';
import {
  PatternMiniChartSvg,
  chipStyle,
  directionBadgeStyle,
  formatCompactPrice,
  isActiveThemeLight,
  openChartButtonStyle,
  readableBadgeStyle,
  secondaryActionButtonStyle,
  stageBadgeStyle,
} from '@/components/PatternChartCard';
import { ScannerWatchlistMenu } from '@/components/ScannerWatchlistMenu';
import { getInstrumentBarsKey } from '@/features/chartPatterns/outcomeStats';
import {
  DARK_PATTERN_CARD_PALETTE,
  LIGHT_PATTERN_OVERLAY_PALETTE,
} from '@/features/chartPatterns/overlayPalette';
import { buildMiniChartCardScene, type MiniChartCardScene } from '@/features/scanner/miniChartCardGeometry';
import {
  formatBreakoutDistance,
  formatLifecycleStageBadgeText,
  formatPatternScaleLabel,
} from '@/features/scanner/scannerChartPatternEnrichment';
import { CUSTOM_FORMULA_SCANNER_ID } from '@/features/scanner/scannerRunner';
import type { EodBar, ScannerResult } from '@/features/scanner/types';
import type { InstrumentKey, Watchlist } from '@/platform';

// Slice B: a larger look at one Results card - more history around the pattern, its figures and
// the card's actions - with Prev/Next through the filtered card list.

export const QUICK_VIEW_CHART_WIDTH = 960;
export const QUICK_VIEW_CHART_HEIGHT = 440;
export const QUICK_VIEW_MAX_BARS = 260;
export const QUICK_VIEW_PAD_BEFORE = 40;
export const QUICK_VIEW_PAD_AFTER = 20;
export const QUICK_VIEW_FALLBACK_BARS = 160;

export function buildQuickViewScene(
  bars: readonly EodBar[] | undefined,
  result: ScannerResult,
  light: boolean,
): MiniChartCardScene | null {
  if (!bars || bars.length === 0) return null;
  return buildMiniChartCardScene(bars, result, {
    width: QUICK_VIEW_CHART_WIDTH,
    height: QUICK_VIEW_CHART_HEIGHT,
    maxBars: QUICK_VIEW_MAX_BARS,
    padBefore: QUICK_VIEW_PAD_BEFORE,
    padAfter: QUICK_VIEW_PAD_AFTER,
    fallbackBars: QUICK_VIEW_FALLBACK_BARS,
    palette: light ? LIGHT_PATTERN_OVERLAY_PALETTE : DARK_PATTERN_CARD_PALETTE,
  });
}

export interface QuickViewStep {
  key: string;
  index: number;
  /** 1-based card page that holds the result. */
  page: number;
}

/** Prev (-1) / Next (+1) from the open result; null at either end or when it is gone. */
export function resolveQuickViewStep(
  results: readonly ScannerResult[],
  getResultKey: (result: ScannerResult) => string,
  currentKey: string,
  delta: -1 | 1,
  pageSize: number,
): QuickViewStep | null {
  const current = results.findIndex((result) => getResultKey(result) === currentKey);
  if (current < 0) return null;
  const index = current + delta;
  if (index < 0 || index >= results.length) return null;
  const safePageSize = Math.max(1, Math.floor(pageSize));
  return { key: getResultKey(results[index]!), index, page: Math.floor(index / safePageSize) + 1 };
}

export interface PatternQuickViewProps {
  results: readonly ScannerResult[];
  resultKey: string;
  getResultKey: (result: ScannerResult) => string;
  pageSize: number;
  barsMap: ReadonlyMap<string, readonly EodBar[]>;
  loadingKeys?: ReadonlySet<string>;
  editableWatchlists?: readonly Watchlist[];
  watchlistActionDisabled?: boolean;
  lightTheme?: boolean;
  onNavigate: (step: QuickViewStep) => void;
  onClose: () => void;
  onOpenChart: (result: ScannerResult) => void;
  onCreateAlert?: (result: ScannerResult) => void;
  onAddToWatchlist?: (watchlistId: number, instrument: InstrumentKey) => void;
}

export function PatternQuickView(props: PatternQuickViewProps) {
  const ref = useRef<HTMLDivElement>(null);
  useDialogFocus(ref, props.onClose);
  return createPortal(
    <div
      style={backdropStyle}
      data-testid="pattern-quick-view-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) props.onClose();
      }}
    >
      <PatternQuickViewPanel {...props} panelRef={ref} />
    </div>,
    document.body,
  );
}

/** The dialog itself, without the portal and focus handling (renders statically for tests). */
export function PatternQuickViewPanel({
  results,
  resultKey,
  getResultKey,
  pageSize,
  barsMap,
  loadingKeys,
  editableWatchlists,
  watchlistActionDisabled = false,
  lightTheme,
  onNavigate,
  onClose,
  onOpenChart,
  onCreateAlert,
  onAddToWatchlist,
  panelRef,
  embedded = false,
}: PatternQuickViewProps & {
  panelRef?: React.Ref<HTMLDivElement>;
  /** PW3: rendered inside a FloatingWindow (no modal marker, own close button or card frame). */
  embedded?: boolean;
}) {
  const index = results.findIndex((candidate) => getResultKey(candidate) === resultKey);
  const result = index >= 0 ? results[index] : undefined;
  if (!result) return null;

  const light = lightTheme ?? isActiveThemeLight();
  const instrumentKey = getInstrumentBarsKey(result.exchange, result.symbol);
  const scene = buildQuickViewScene(barsMap.get(instrumentKey), result, light);
  const loading = loadingKeys?.has(instrumentKey) ?? false;

  const pattern = result.chartPattern;
  const stage = pattern?.lifecycle?.stage;
  const qualityScore = pattern?.qualityScore ?? result.score;
  const breakoutDistance = formatBreakoutDistance(pattern?.lifecycle);
  const targetPrice = pattern?.targetPrice ?? pattern?.geometry?.targetProjection?.targetPrice;
  const stopPrice = pattern?.stopLossPrice ?? pattern?.geometry?.targetProjection?.stopLossPrice;
  const previous = resolveQuickViewStep(results, getResultKey, resultKey, -1, pageSize);
  const next = resolveQuickViewStep(results, getResultKey, resultKey, 1, pageSize);
  const titleId = 'pattern-quick-view-title';

  const figures: Array<[string, string]> = [];
  const price = (label: string, value: number | undefined) => {
    if (typeof value === 'number' && Number.isFinite(value)) figures.push([label, formatCompactPrice(value)]);
  };
  if (typeof qualityScore === 'number' && Number.isFinite(qualityScore)) figures.push(['Quality', `Q${Math.round(qualityScore)}`]);
  if (breakoutDistance) figures.push(['Distance', breakoutDistance]);
  if (pattern?.patternScale) {
    figures.push([
      'Scale',
      `${formatPatternScaleLabel(pattern.patternScale)}${typeof pattern.patternSpanBars === 'number' ? ` · ${pattern.patternSpanBars} bars` : ''}`,
    ]);
  }
  price('Breakout', pattern?.breakoutLevel);
  price('Target', targetPrice);
  price('Stop', stopPrice);
  figures.push(['Signal date', result.date]);
  if (pattern?.patternStartDate) figures.push(['Pattern start', pattern.patternStartDate]);
  if (pattern?.patternEndDate) figures.push(['Pattern end', pattern.patternEndDate]);
  if (scene) figures.push(['Last close', formatCompactPrice(scene.priceRange.lastClose)]);
  if (result.history && result.history.matchCount > 1) figures.push(['Matches in history', String(result.history.matchCount)]);

  return (
    <div
      ref={panelRef}
      role={embedded ? undefined : 'dialog'}
      aria-modal={embedded ? undefined : 'true'}
      aria-labelledby={titleId}
      tabIndex={-1}
      style={embedded ? embeddedPanelStyle : panelStyle}
      data-testid="pattern-quick-view"
      onKeyDown={(event) => {
        if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return;
        const target = event.target as HTMLElement;
        if (target.closest('select, input, textarea')) return;
        const step = event.key === 'ArrowLeft' ? previous : event.key === 'ArrowRight' ? next : null;
        if (!step) return;
        event.preventDefault();
        onNavigate(step);
      }}
    >
      <div style={headerStyle}>
        <div style={titleGroupStyle}>
          <strong id={titleId} style={symbolStyle}>{result.exchange}:{result.symbol}</strong>
          <span style={patternNameStyle} title={result.scannerName}>{result.scannerName}</span>
          {stage ? (
            <span style={readableBadgeStyle(stageBadgeStyle(stage), light)}>{formatLifecycleStageBadgeText(stage)}</span>
          ) : result.direction ? (
            <span style={readableBadgeStyle(directionBadgeStyle(result.direction), light)}>{result.direction}</span>
          ) : null}
        </div>
        <div style={navGroupStyle}>
          <span style={positionStyle} data-testid="pattern-quick-view-position">
            {`${index + 1} / ${results.length}`}
          </span>
          <button
            type="button"
            style={secondaryActionButtonStyle}
            disabled={!previous}
            aria-label="Previous result"
            data-testid="pattern-quick-view-prev"
            onClick={() => previous && onNavigate(previous)}
          >
            ‹ Prev
          </button>
          <button
            type="button"
            style={secondaryActionButtonStyle}
            disabled={!next}
            aria-label="Next result"
            data-testid="pattern-quick-view-next"
            onClick={() => next && onNavigate(next)}
          >
            Next ›
          </button>
          {embedded ? null : (
            <button
              type="button"
              style={secondaryActionButtonStyle}
              aria-label="Close quick view"
              data-testid="pattern-quick-view-close"
              onClick={onClose}
            >
              ✕
            </button>
          )}
        </div>
      </div>

      <div style={chartFrameStyle}>
        {scene ? (
          <PatternMiniChartSvg
            scene={scene}
            label={`${result.exchange}:${result.symbol} ${result.scannerName} quick view chart`}
            testId="pattern-quick-view-svg"
            height={QUICK_VIEW_CHART_HEIGHT}
            style={chartSvgStyle}
            levelFontSize="11"
          />
        ) : (
          <div style={placeholderStyle} data-testid="pattern-quick-view-placeholder">
            {loading ? 'Loading EOD chart...' : 'EOD chart unavailable'}
          </div>
        )}
      </div>

      <dl style={figuresStyle} data-testid="pattern-quick-view-figures">
        {figures.map(([label, value]) => (
          <div key={label} style={figureStyle}>
            <dt style={figureLabelStyle}>{label}</dt>
            <dd style={{ ...chipStyle, margin: 0 }}>{value}</dd>
          </div>
        ))}
      </dl>

      <div style={actionsStyle}>
        <button
          type="button"
          style={openChartButtonStyle}
          data-testid="pattern-quick-view-open-chart"
          onClick={() => {
            onClose();
            onOpenChart(result);
          }}
        >
          Open Chart
        </button>
        {onAddToWatchlist ? (
          <ScannerWatchlistMenu
            instrument={{ exchange: result.exchange, symbol: result.symbol }}
            editableWatchlists={editableWatchlists ?? []}
            disabled={watchlistActionDisabled}
            onAddToWatchlist={onAddToWatchlist}
          />
        ) : null}
        {onCreateAlert && result.scannerId !== CUSTOM_FORMULA_SCANNER_ID ? (
          <button
            type="button"
            style={secondaryActionButtonStyle}
            data-testid="pattern-quick-view-alert"
            onClick={() => onCreateAlert(result)}
          >
            Alert
          </button>
        ) : null}
        <span style={hintStyle}>← → previous / next · Esc closes</span>
      </div>
    </div>
  );
}

const backdropStyle: React.CSSProperties = {
  position: 'fixed',
  inset: 0,
  zIndex: 1500,
  display: 'grid',
  placeItems: 'center',
  background: 'rgba(0, 0, 0, 0.45)',
  padding: 16,
};

const panelStyle: React.CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 10,
  width: `min(${QUICK_VIEW_CHART_WIDTH + 34}px, calc(100vw - 32px))`,
  maxHeight: 'calc(100vh - 32px)',
  overflowY: 'auto',
  padding: 16,
  background: 'var(--bg2)',
  color: 'var(--text)',
  border: '1px solid var(--border)',
  borderRadius: 8,
  outline: 'none',
};

// PW3: fills the FloatingWindow body.
const embeddedPanelStyle: React.CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 10,
  height: '100%',
  minHeight: 0,
  overflowY: 'auto',
  padding: 16,
  background: 'var(--bg2)',
  color: 'var(--text)',
  outline: 'none',
};

const headerStyle: React.CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: 10,
  minWidth: 0,
};

const titleGroupStyle: React.CSSProperties = {
  display: 'flex',
  alignItems: 'baseline',
  gap: 8,
  minWidth: 0,
  overflow: 'hidden',
};

const symbolStyle: React.CSSProperties = {
  fontSize: 15,
  whiteSpace: 'nowrap',
};

const patternNameStyle: React.CSSProperties = {
  fontSize: 13,
  color: 'var(--text-dim)',
  whiteSpace: 'nowrap',
  overflow: 'hidden',
  textOverflow: 'ellipsis',
};

const navGroupStyle: React.CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 6,
  flexShrink: 0,
};

const positionStyle: React.CSSProperties = {
  fontSize: 12,
  color: 'var(--text-dim)',
  fontVariantNumeric: 'tabular-nums',
  marginRight: 4,
};

const chartFrameStyle: React.CSSProperties = {
  width: '100%',
  background: 'var(--bg1)',
  border: '1px solid var(--border)',
  borderRadius: 4,
  overflow: 'hidden',
};

const chartSvgStyle: React.CSSProperties = {
  display: 'block',
  width: '100%',
  height: 'auto',
};

const placeholderStyle: React.CSSProperties = {
  display: 'grid',
  placeItems: 'center',
  minHeight: 200,
  fontSize: 12,
  color: 'var(--text-dim)',
};

const figuresStyle: React.CSSProperties = {
  display: 'flex',
  flexWrap: 'wrap',
  gap: '6px 14px',
  margin: 0,
};

const figureStyle: React.CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 5,
};

const figureLabelStyle: React.CSSProperties = {
  fontSize: 11,
  color: 'var(--text-dim)',
};

const actionsStyle: React.CSSProperties = {
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  gap: 8,
  paddingTop: 8,
  borderTop: '1px solid var(--border)',
};

const hintStyle: React.CSSProperties = {
  marginLeft: 'auto',
  fontSize: 11,
  color: 'var(--text-dim)',
};
