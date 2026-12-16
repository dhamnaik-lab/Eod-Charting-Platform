import React from 'react';
import type { ChartPatternLifecycleStage } from '@/features/chartPatterns/types';
import { ScannerWatchlistMenu } from '@/components/ScannerWatchlistMenu';
import {
  MINI_CHART_DEFAULT_HEIGHT,
  MINI_CHART_DEFAULT_WIDTH,
  buildMiniChartCardScene,
  type MiniChartCardScene,
} from '@/features/scanner/miniChartCardGeometry';
import {
  formatBreakoutDistance,
  formatLifecycleStageBadgeText,
  formatPatternScaleLabel,
} from '@/features/scanner/scannerChartPatternEnrichment';
import { CUSTOM_FORMULA_SCANNER_ID } from '@/features/scanner/scannerRunner';
import type { EodBar, ScannerResult } from '@/features/scanner/types';
import type { InstrumentKey, Watchlist } from '@/platform';
import { getChartTheme } from '@/features/app/themeService';
import {
  DARK_PATTERN_CARD_PALETTE,
  LIGHT_PATTERN_OVERLAY_PALETTE,
  isLightBackground,
} from '@/features/chartPatterns/overlayPalette';
import { useUiStore } from '@/store/uiStore';

export interface PatternChartCardProps {
  result: ScannerResult;
  bars?: readonly EodBar[];
  loading?: boolean;
  selected?: boolean;
  editableWatchlists?: readonly Watchlist[];
  watchlistActionDisabled?: boolean;
  onOpenChart: (result: ScannerResult) => void;
  onCreateAlert?: (result: ScannerResult) => void;
  onAddToWatchlist?: (watchlistId: number, instrument: InstrumentKey) => void;
  /** Slice B: clicking the chart opens the quick view. */
  onQuickView?: (result: ScannerResult) => void;
  /** OV-2: force light/dark card colours; defaults to the active app theme. */
  lightTheme?: boolean;
}

/** OV-2: read without a hook so the card stays a plain function; updates on next render. */
export function isActiveThemeLight(): boolean {
  return isLightBackground(getChartTheme(useUiStore.getState().currentTheme).background);
}

export function PatternChartCard({
  result,
  bars,
  loading = false,
  selected = false,
  editableWatchlists,
  watchlistActionDisabled = false,
  onOpenChart,
  onCreateAlert,
  onAddToWatchlist,
  onQuickView,
  lightTheme,
}: PatternChartCardProps) {
  const light = lightTheme ?? isActiveThemeLight();
  const palette = light ? LIGHT_PATTERN_OVERLAY_PALETTE : DARK_PATTERN_CARD_PALETTE;
  const scene = bars && bars.length > 0 ? buildMiniChartCardScene(bars, result, { palette }) : null;

  const pattern = result.chartPattern;
  const stage = pattern?.lifecycle?.stage;
  const breakoutDistance = formatBreakoutDistance(pattern?.lifecycle);
  const qualityScore = pattern?.qualityScore ?? result.score;
  const targetPrice = pattern?.targetPrice ?? pattern?.geometry?.targetProjection?.targetPrice;
  const stopPrice = pattern?.stopLossPrice ?? pattern?.geometry?.targetProjection?.stopLossPrice;

  return (
    <article
      data-testid="pattern-chart-card"
      style={selected ? selectedCardStyle : cardStyle}
    >
      <div style={headerStyle}>
        <div style={titleGroupStyle}>
          <strong style={symbolStyle}>{result.exchange}:{result.symbol}</strong>
          <span style={patternNameStyle} title={result.scannerName}>
            {result.scannerName}
          </span>
        </div>
        {stage ? (
          <span style={readableBadgeStyle(stageBadgeStyle(stage), light)} data-testid="card-lifecycle-badge">
            {formatLifecycleStageBadgeText(stage)}
          </span>
        ) : result.direction ? (
          <span style={readableBadgeStyle(directionBadgeStyle(result.direction), light)}>
            {result.direction}
          </span>
        ) : null}
      </div>

      {(() => {
        const chart = scene ? (
          <PatternMiniChartSvg
            scene={scene}
            label={`${result.exchange}:${result.symbol} ${result.scannerName} preview chart`}
          />
        ) : (
          <div style={placeholderStyle} data-testid="pattern-card-placeholder">
            {loading ? 'Loading EOD chart preview...' : 'EOD preview unavailable'}
          </div>
        );
        // Slice B: the chart opens the quick view; without a handler it stays a plain preview.
        return onQuickView ? (
          <button
            type="button"
            style={chartQuickViewButtonStyle}
            data-testid="card-quick-view-button"
            title="Quick view"
            aria-label={`Quick view ${result.exchange}:${result.symbol} ${result.scannerName}`}
            onClick={() => onQuickView(result)}
          >
            {chart}
          </button>
        ) : (
          <div style={chartContainerStyle}>{chart}</div>
        );
      })()}

      <div style={metricsRowStyle}>
        {typeof qualityScore === 'number' ? (
          <span style={chipStyle} data-testid="card-quality-chip">
            Q{Math.round(qualityScore)}
          </span>
        ) : null}
        {breakoutDistance ? (
          <span style={chipStyle} data-testid="card-distance-chip">
            Dist {breakoutDistance}
          </span>
        ) : null}
        {pattern?.patternScale ? (
          <span style={chipStyle}>
            {formatPatternScaleLabel(pattern.patternScale)}
            {typeof pattern.patternSpanBars === 'number' ? ` · ${pattern.patternSpanBars}b` : ''}
          </span>
        ) : null}
        {typeof pattern?.breakoutLevel === 'number' && Number.isFinite(pattern.breakoutLevel) ? (
          <span style={chipStyle}>BO {formatCompactPrice(pattern.breakoutLevel)}</span>
        ) : null}
        {typeof targetPrice === 'number' && Number.isFinite(targetPrice) ? (
          <span style={chipStyle}>Tgt {formatCompactPrice(targetPrice)}</span>
        ) : null}
        {typeof stopPrice === 'number' && Number.isFinite(stopPrice) ? (
          <span style={chipStyle}>SL {formatCompactPrice(stopPrice)}</span>
        ) : null}
      </div>

      <div style={footerStyle}>
        <div style={dateMetaStyle}>
          <span>{result.date}</span>
          {result.history && result.history.matchCount > 1 ? (
            <span> · {result.history.matchCount}×</span>
          ) : null}
          {scene ? (
            <span> · C {formatCompactPrice(scene.priceRange.lastClose)}</span>
          ) : null}
        </div>
        <div style={actionsStyle}>
          <button
            type="button"
            style={openChartButtonStyle}
            data-testid="card-open-chart-button"
            onClick={() => onOpenChart(result)}
          >
            Open Chart
          </button>
          {onAddToWatchlist ? (
            <ScannerWatchlistMenu
              instrument={{ exchange: result.exchange, symbol: result.symbol }}
              editableWatchlists={editableWatchlists ?? []}
              disabled={watchlistActionDisabled}
              compact
              onAddToWatchlist={onAddToWatchlist}
            />
          ) : null}
          {onCreateAlert && result.scannerId !== CUSTOM_FORMULA_SCANNER_ID ? (
            <button
              type="button"
              style={secondaryActionButtonStyle}
              data-testid="card-create-alert-button"
              onClick={() => onCreateAlert(result)}
            >
              Alert
            </button>
          ) : null}
        </div>
      </div>
    </article>
  );
}

export interface PatternMiniChartSvgProps {
  scene: MiniChartCardScene;
  label: string;
  testId?: string;
  height?: number;
  style?: React.CSSProperties;
  levelFontSize?: number | string;
}

/** Slice B: the card's chart drawing, shared with the quick view. Defaults draw the card. */
export function PatternMiniChartSvg({
  scene,
  label,
  testId = 'pattern-card-svg',
  height = MINI_CHART_DEFAULT_HEIGHT,
  style = svgStyle,
  levelFontSize = '8.5',
}: PatternMiniChartSvgProps) {
  return (
    <svg
      data-testid={testId}
      viewBox={`0 0 ${scene.width} ${scene.height}`}
      width="100%"
      height={height}
      role="img"
      aria-label={label}
      style={style}
    >
      {scene.zones.map((zone) => (
        <rect
          key={zone.id}
          x={zone.x}
          y={zone.y}
          width={zone.width}
          height={zone.height}
          fill={zone.fill}
          fillOpacity={zone.fillOpacity}
          stroke={zone.stroke}
          strokeOpacity={0.55}
          strokeWidth={0.8}
          strokeDasharray={zone.strokeDasharray}
        />
      ))}

      {scene.levels.map((level) => (
        <g key={level.id}>
          <line
            x1={6}
            y1={level.y}
            x2={scene.width - 6}
            y2={level.y}
            stroke={level.stroke}
            strokeOpacity={0.75}
            strokeWidth={1}
            strokeDasharray={level.strokeDasharray}
          />
          <text
            x={scene.width - 8}
            y={Math.max(10, level.y - 2)}
            textAnchor="end"
            fontSize={levelFontSize}
            fill={level.stroke}
          >
            {level.label} {formatCompactPrice(level.price)}
          </text>
        </g>
      ))}

      {scene.candles.map((candle) => {
        const color = candle.bullish ? '#26a69a' : '#ef5350';
        return (
          <g key={candle.index}>
            <line
              x1={candle.x}
              y1={candle.wickTop}
              x2={candle.x}
              y2={candle.wickBottom}
              stroke={color}
              strokeWidth={0.9}
            />
            <rect
              x={candle.x - candle.bodyWidth / 2}
              y={candle.bodyTop}
              width={candle.bodyWidth}
              height={candle.bodyHeight}
              fill={color}
            />
          </g>
        );
      })}

      {scene.trendLines.map((line) => (
        <line
          key={line.id}
          x1={line.x1}
          y1={line.y1}
          x2={line.x2}
          y2={line.y2}
          stroke={line.stroke}
          strokeWidth={line.strokeWidth}
          strokeDasharray={line.strokeDasharray}
        />
      ))}

      {scene.pivotDots.map((dot) => (
        <circle
          key={dot.id}
          cx={dot.cx}
          cy={dot.cy}
          r={dot.isBreakout ? 3 : 2.1}
          fill={dot.color}
        />
      ))}
    </svg>
  );
}

export function formatCompactPrice(value: number): string {
  if (!Number.isFinite(value)) return '-';
  if (Math.abs(value) >= 1000) return value.toFixed(1);
  return value.toFixed(2);
}

const cardStyle: React.CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 6,
  padding: 10,
  background: 'var(--bg2)',
  border: '1px solid var(--border)',
  borderRadius: 6,
  minWidth: 0,
};

const selectedCardStyle: React.CSSProperties = {
  ...cardStyle,
  borderColor: 'var(--accent)',
  boxShadow: '0 0 0 1px var(--accent)',
};

const headerStyle: React.CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: 8,
  minWidth: 0,
};

const titleGroupStyle: React.CSSProperties = {
  display: 'flex',
  alignItems: 'baseline',
  gap: 6,
  minWidth: 0,
  overflow: 'hidden',
};

const symbolStyle: React.CSSProperties = {
  fontSize: 12,
  color: 'var(--text)',
  whiteSpace: 'nowrap',
};

const patternNameStyle: React.CSSProperties = {
  fontSize: 11,
  color: 'var(--text-dim)',
  whiteSpace: 'nowrap',
  overflow: 'hidden',
  textOverflow: 'ellipsis',
};

const chartContainerStyle: React.CSSProperties = {
  width: '100%',
  minHeight: MINI_CHART_DEFAULT_HEIGHT,
  background: 'var(--bg1)',
  border: '1px solid var(--border)',
  borderRadius: 4,
  overflow: 'hidden',
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
};

const chartQuickViewButtonStyle: React.CSSProperties = {
  ...chartContainerStyle,
  padding: 0,
  margin: 0,
  font: 'inherit',
  color: 'inherit',
  cursor: 'zoom-in',
};

const svgStyle: React.CSSProperties = {
  display: 'block',
  width: '100%',
  // LA-1: keep the chart's aspect ratio so larger cards get a taller chart, not side bars.
  height: 'auto',
  maxWidth: MINI_CHART_DEFAULT_WIDTH * 2,
};

const placeholderStyle: React.CSSProperties = {
  fontSize: 11,
  color: 'var(--text-dim)',
  padding: 12,
  textAlign: 'center',
};

const metricsRowStyle: React.CSSProperties = {
  display: 'flex',
  flexWrap: 'wrap',
  gap: 4,
  alignItems: 'center',
};

export const chipStyle: React.CSSProperties = {
  display: 'inline-block',
  padding: '1px 5px',
  borderRadius: 3,
  fontSize: 10.5,
  background: 'var(--bg1)',
  border: '1px solid var(--border)',
  color: 'var(--text)',
  whiteSpace: 'nowrap',
  fontVariantNumeric: 'tabular-nums',
};

const footerStyle: React.CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: 8,
  paddingTop: 4,
  borderTop: '1px solid var(--border)',
};

const dateMetaStyle: React.CSSProperties = {
  fontSize: 11,
  color: 'var(--text-dim)',
  fontVariantNumeric: 'tabular-nums',
  whiteSpace: 'nowrap',
  overflow: 'hidden',
  textOverflow: 'ellipsis',
};

const actionsStyle: React.CSSProperties = {
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  gap: 5,
  flexShrink: 0,
};

export const openChartButtonStyle: React.CSSProperties = {
  background: 'var(--control-bg-hover)',
  color: 'var(--text)',
  border: '1px solid var(--accent)',
  borderRadius: 4,
  padding: '3px 8px',
  fontSize: 11,
  fontWeight: 700,
  cursor: 'pointer',
};

export const secondaryActionButtonStyle: React.CSSProperties = {
  background: 'transparent',
  color: 'var(--accent-text)',
  border: '1px solid var(--border2)',
  borderRadius: 4,
  padding: '3px 7px',
  fontSize: 11,
  fontWeight: 700,
  cursor: 'pointer',
};

/**
 * OV-2: on a light theme the badge text uses a darker shade of the same hue so it stays
 * readable on white; the tinted background and border are unchanged.
 */
const LIGHT_BADGE_TEXT: Readonly<Record<string, string>> = {
  '#34d399': '#047857',
  '#f87171': '#b91c1c',
  '#f59e0b': '#b45309',
  '#60a5fa': '#1d4ed8',
  '#4ade80': '#15803d',
  '#94a3b8': '#475569',
};

export function readableBadgeStyle(style: React.CSSProperties, light: boolean): React.CSSProperties {
  if (!light || typeof style.color !== 'string') return style;
  const darker = LIGHT_BADGE_TEXT[style.color];
  return darker ? { ...style, color: darker } : style;
}

export function directionBadgeStyle(direction: 'bullish' | 'bearish' | 'neutral'): React.CSSProperties {
  const base: React.CSSProperties = {
    display: 'inline-block',
    padding: '1px 6px',
    borderRadius: 3,
    fontSize: 10.5,
    fontWeight: 600,
    whiteSpace: 'nowrap',
  };
  if (direction === 'bullish') {
    return { ...base, background: 'rgba(16, 185, 129, 0.16)', color: '#34d399', border: '1px solid rgba(16, 185, 129, 0.4)' };
  }
  if (direction === 'bearish') {
    return { ...base, background: 'rgba(239, 68, 68, 0.16)', color: '#f87171', border: '1px solid rgba(239, 68, 68, 0.4)' };
  }
  return { ...base, background: 'rgba(245, 158, 11, 0.16)', color: '#f59e0b', border: '1px solid rgba(245, 158, 11, 0.4)' };
}

export function stageBadgeStyle(stage: ChartPatternLifecycleStage): React.CSSProperties {
  const base: React.CSSProperties = {
    display: 'inline-block',
    padding: '1px 6px',
    borderRadius: 3,
    fontSize: 10.5,
    fontWeight: 600,
    whiteSpace: 'nowrap',
  };
  switch (stage) {
    case 'near-breakout':
      return { ...base, background: 'rgba(245, 158, 11, 0.18)', color: '#f59e0b', border: '1px solid rgba(245, 158, 11, 0.45)' };
    case 'developing':
      return { ...base, background: 'rgba(59, 130, 246, 0.16)', color: '#60a5fa', border: '1px solid rgba(59, 130, 246, 0.4)' };
    case 'breakout':
    case 'confirmed':
    case 'retest':
      return { ...base, background: 'rgba(16, 185, 129, 0.16)', color: '#34d399', border: '1px solid rgba(16, 185, 129, 0.4)' };
    case 'target-reached':
      return { ...base, background: 'rgba(34, 197, 94, 0.22)', color: '#4ade80', border: '1px solid rgba(34, 197, 94, 0.5)' };
    case 'failed':
      return { ...base, background: 'rgba(239, 68, 68, 0.16)', color: '#f87171', border: '1px solid rgba(239, 68, 68, 0.4)' };
    case 'expired':
      return { ...base, background: 'rgba(148, 163, 184, 0.16)', color: '#94a3b8', border: '1px solid rgba(148, 163, 184, 0.35)' };
  }
}
