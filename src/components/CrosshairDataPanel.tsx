/**
 * Smooth UI Phase 2 C2: optional floating crosshair data panel (off by default; the price legend
 * stays the default readout). ChartCanvas feeds it through the imperative `update` handle from the
 * engine's crosshairMove event, so cursor movement never re-renders React. Updates are coalesced
 * into one requestAnimationFrame and written straight to the DOM.
 */
import { forwardRef, useEffect, useImperativeHandle, useMemo, useRef, type CSSProperties } from 'react';
import { buildRenderableIndicators } from '@/engine/Indicators';
import { getCompactIndicatorDisplayLabel } from '@/indicators/catalog';
import { valueAt, type SeriesValues } from '@/indicators/seriesValues';
import type { CrosshairState, OHLCBar, OverlayIndicator } from '@/engine/types';
import {
  computeCrosshairPanelPlacement,
  formatCrosshairReadout,
  type CrosshairIndicatorValue,
  type CrosshairReadout,
} from '@/features/charts/crosshairDataPanel';

export const CROSSHAIR_PANEL_MAX_INDICATOR_ROWS = 8;

export interface CrosshairDataPanelHandle {
  update: (crosshair: CrosshairState | null | undefined) => void;
}

export interface CrosshairDataPanelProps {
  bars: OHLCBar[];
  overlays: OverlayIndicator[];
  axisWidth: number;
  leftAxisWidth: number;
  timeframe?: string;
  /** UX-01: on an intraday chart the change is measured from the previous trading day's close. */
  intraday?: boolean;
}

interface IndicatorSeries {
  label: string;
  color: string;
  values: SeriesValues;
  decimals?: number;
}

const TONE_COLORS = {
  up: 'var(--green-text)',
  down: 'var(--red-text)',
  neutral: 'var(--legend-text)',
} as const;

export const CrosshairDataPanel = forwardRef<CrosshairDataPanelHandle, CrosshairDataPanelProps>(
  function CrosshairDataPanel({ bars, overlays, axisWidth, leftAxisWidth, timeframe, intraday = false }, ref) {
    const panelRef = useRef<HTMLDivElement | null>(null);
    const frameRef = useRef<number | null>(null);
    const pendingRef = useRef<CrosshairState | null>(null);
    const renderedKeyRef = useRef<string>('');

    const indicatorSeries = useMemo<IndicatorSeries[]>(() => {
      if (!bars.length || !overlays.some((indicator) => indicator.visible !== false)) return [];
      try {
        const bundle = buildRenderableIndicators(bars, overlays, { timeframe });
        const series: IndicatorSeries[] = [];
        for (const renderable of [...bundle.overlays, ...bundle.panes]) {
          for (const line of renderable.lines) {
            if (line.readout === false) continue;
            series.push({
              label: line.label && line.label !== renderable.title
                ? `${renderable.title} ${line.label}`.trim()
                : renderable.title || getCompactIndicatorDisplayLabel(renderable.indicator),
              color: line.color,
              values: line.values,
              decimals: renderable.decimals,
            });
            if (series.length >= CROSSHAIR_PANEL_MAX_INDICATOR_ROWS) return series;
          }
        }
        return series;
      } catch {
        return [];
      }
    }, [bars, overlays, timeframe]);

    const latestRef = useRef({ bars, indicatorSeries, axisWidth, leftAxisWidth, intraday });
    latestRef.current = { bars, indicatorSeries, axisWidth, leftAxisWidth, intraday };

    useEffect(() => () => {
      if (frameRef.current !== null) cancelAnimationFrame(frameRef.current);
      frameRef.current = null;
    }, []);

    useImperativeHandle(ref, () => ({
      update(crosshair) {
        pendingRef.current = crosshair && crosshair.visible ? crosshair : null;
        if (frameRef.current !== null) return;
        frameRef.current = requestAnimationFrame(() => {
          frameRef.current = null;
          paint(pendingRef.current);
        });
      },
    }), []);

    function paint(crosshair: CrosshairState | null) {
      const panel = panelRef.current;
      if (!panel) return;
      const { bars: currentBars, indicatorSeries: series, axisWidth: right, leftAxisWidth: left, intraday: onIntraday } = latestRef.current;
      const index = crosshair?.barIndex ?? -1;
      const bar = crosshair && index >= 0 ? currentBars[index] ?? crosshair.bar : null;
      if (!crosshair || !bar) {
        panel.style.visibility = 'hidden';
        renderedKeyRef.current = '';
        return;
      }
      const key = `${index}:${bar.date}:${series.length}:${bar.prevClose ?? ''}`;
      if (renderedKeyRef.current !== key) {
        const values: CrosshairIndicatorValue[] = series.map((item) => ({
          label: item.label,
          color: item.color,
          value: valueAt(item.values, index),
          decimals: item.decimals,
        }));
        writeReadout(panel, formatCrosshairReadout(bar, index > 0 ? currentBars[index - 1] : null, values, onIntraday));
        renderedKeyRef.current = key;
      }
      const container = panel.offsetParent as HTMLElement | null;
      const placement = computeCrosshairPanelPlacement({
        cursorX: left + crosshair.x,
        cursorY: crosshair.y,
        paneTop: crosshair.paneTop,
        paneHeight: crosshair.paneHeight,
        containerWidth: container?.clientWidth ?? 0,
        rightReserve: right,
        leftReserve: left,
        panelWidth: panel.offsetWidth,
        panelHeight: panel.offsetHeight,
      });
      panel.style.transform = `translate3d(${placement.left}px, ${placement.top}px, 0)`;
      panel.style.visibility = 'visible';
    }

    return <div ref={panelRef} className="crosshair-data-panel" style={panelStyle} aria-hidden="true" data-testid="crosshair-data-panel" />;
  },
);

function writeReadout(panel: HTMLDivElement, readout: CrosshairReadout | null) {
  panel.replaceChildren();
  if (!readout) return;
  const doc = panel.ownerDocument;
  const title = doc.createElement('div');
  title.textContent = readout.title;
  Object.assign(title.style, titleStyle);
  panel.appendChild(title);
  const grid = doc.createElement('div');
  Object.assign(grid.style, gridStyle);
  const appendRow = (label: string, value: string, color: string, labelColor = 'var(--legend-muted)') => {
    const labelEl = doc.createElement('span');
    labelEl.textContent = label;
    labelEl.style.color = labelColor;
    const valueEl = doc.createElement('span');
    valueEl.textContent = value;
    valueEl.style.color = color;
    valueEl.style.textAlign = 'right';
    grid.append(labelEl, valueEl);
  };
  for (const row of readout.rows) appendRow(row.label, row.value, TONE_COLORS[row.tone ?? 'neutral']);
  for (const row of readout.indicatorRows) {
    appendRow(row.label, row.value, row.color ?? 'var(--legend-text)', row.color ?? 'var(--legend-muted)');
  }
  panel.appendChild(grid);
}

const panelStyle: CSSProperties = {
  position: 'absolute',
  left: 0,
  top: 0,
  zIndex: 6,
  minWidth: 132,
  maxWidth: 240,
  padding: '6px 8px',
  borderRadius: 6,
  border: '1px solid var(--border)',
  background: 'var(--legend-bg)',
  color: 'var(--legend-text)',
  boxShadow: 'var(--shadow-lg)',
  fontSize: 11,
  lineHeight: 1.35,
  fontVariantNumeric: 'tabular-nums',
  pointerEvents: 'none',
  visibility: 'hidden',
  willChange: 'transform',
  whiteSpace: 'nowrap',
};

const titleStyle: Partial<CSSStyleDeclaration> = {
  fontWeight: '600',
  marginBottom: '3px',
  color: 'var(--legend-text)',
};

const gridStyle: Partial<CSSStyleDeclaration> = {
  display: 'grid',
  gridTemplateColumns: 'auto 1fr',
  columnGap: '10px',
  overflow: 'hidden',
  textOverflow: 'ellipsis',
};
