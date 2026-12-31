/**
 * Smooth UI Phase 2 C2: pure helpers for the optional floating crosshair data panel.
 * Placement keeps the panel away from the cursor and flips it at the pane edges; the readout
 * formatter turns the hovered bar plus indicator values into display rows.
 */
import { formatVolume } from '@/engine/Crosshair';
import { shortFutureName } from '@/features/charts/indexFuturesVolume';
import { formatBarDateForReadout } from '@/engine/IntradayTimeAxis';
import { formatIndicatorValue, formatPrice, formatSignedValue } from '@/engine/Renderer';
import type { OHLCBar } from '@/engine/types';

export const CROSSHAIR_PANEL_CURSOR_OFFSET = 16;
export const CROSSHAIR_PANEL_EDGE_PADDING = 4;

export interface CrosshairPanelPlacementInput {
  cursorX: number;
  cursorY: number;
  paneTop: number;
  paneHeight: number;
  containerWidth: number;
  /** Space taken by the right price axis; the panel never covers it. */
  rightReserve: number;
  /** Space taken by an optional left price axis. */
  leftReserve?: number;
  panelWidth: number;
  panelHeight: number;
  offset?: number;
}

export interface CrosshairPanelPlacement {
  left: number;
  top: number;
  flippedX: boolean;
  flippedY: boolean;
}

/**
 * Places the panel below-right of the cursor by default. It flips to the left when it would cross
 * the plot's right edge, and above the cursor when it would cross the pane's bottom edge.
 */
export function computeCrosshairPanelPlacement(input: CrosshairPanelPlacementInput): CrosshairPanelPlacement {
  const offset = Math.max(0, input.offset ?? CROSSHAIR_PANEL_CURSOR_OFFSET);
  const pad = CROSSHAIR_PANEL_EDGE_PADDING;
  const minX = Math.max(0, input.leftReserve ?? 0) + pad;
  const maxX = Math.max(minX, input.containerWidth - Math.max(0, input.rightReserve) - pad);
  const minY = Math.max(0, input.paneTop) + pad;
  const maxY = Math.max(minY, input.paneTop + Math.max(0, input.paneHeight) - pad);
  const width = Math.max(0, input.panelWidth);
  const height = Math.max(0, input.panelHeight);

  let left = input.cursorX + offset;
  let flippedX = false;
  if (left + width > maxX) {
    left = input.cursorX - offset - width;
    flippedX = true;
  }
  let top = input.cursorY + offset;
  let flippedY = false;
  if (top + height > maxY) {
    top = input.cursorY - offset - height;
    flippedY = true;
  }

  left = clamp(left, minX, Math.max(minX, maxX - width));
  top = clamp(top, minY, Math.max(minY, maxY - height));
  return { left: Math.round(left), top: Math.round(top), flippedX, flippedY };
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

export type CrosshairReadoutTone = 'up' | 'down' | 'neutral';

export interface CrosshairReadoutRow {
  label: string;
  value: string;
  tone?: CrosshairReadoutTone;
  /** CSS color for indicator rows (indicator line colour). */
  color?: string;
}

export interface CrosshairIndicatorValue {
  label: string;
  value: number | null | undefined;
  color?: string;
  decimals?: number;
}

export interface CrosshairReadout {
  title: string;
  rows: CrosshairReadoutRow[];
  indicatorRows: CrosshairReadoutRow[];
}

/**
 * Formats the hovered bar, its change vs the previous close, and indicator values.
 * On an intraday chart only the previous trading day's close counts, not the bar before (UX-01).
 */
export function formatCrosshairReadout(
  bar: OHLCBar | null | undefined,
  prevBar: OHLCBar | null | undefined,
  indicatorValues: CrosshairIndicatorValue[] = [],
  intraday = false,
): CrosshairReadout | null {
  if (!bar) return null;
  const rows: CrosshairReadoutRow[] = [
    { label: 'O', value: formatPrice(bar.open) },
    { label: 'H', value: formatPrice(bar.high) },
    { label: 'L', value: formatPrice(bar.low) },
    { label: 'C', value: formatPrice(bar.close) },
    {
      label: bar.volumeFrom ? `V (${shortFutureName(bar.volumeFrom)})` : 'V',
      value: Number.isFinite(bar.volume) ? formatVolume(bar.volume) : '—',
    },
  ];
  const reference = Number.isFinite(bar.prevClose) && (bar.prevClose as number) > 0
    ? (bar.prevClose as number)
    : !intraday && prevBar && Number.isFinite(prevBar.close) && prevBar.close > 0
      ? prevBar.close
      : null;
  if (reference !== null && Number.isFinite(bar.close)) {
    const change = bar.close - reference;
    const pct = (change / reference) * 100;
    const tone: CrosshairReadoutTone = change > 0 ? 'up' : change < 0 ? 'down' : 'neutral';
    rows.push({
      label: 'Chg',
      value: `${formatSignedValue(change)} (${pct > 0 ? '+' : ''}${pct.toFixed(2)}%)`,
      tone,
    });
  } else {
    rows.push({ label: 'Chg', value: '—', tone: 'neutral' });
  }
  const indicatorRows: CrosshairReadoutRow[] = [];
  for (const item of indicatorValues) {
    if (typeof item.value !== 'number' || !Number.isFinite(item.value)) continue;
    indicatorRows.push({ label: item.label, value: formatIndicatorValue(item, item.value), ...(item.color ? { color: item.color } : {}) });
  }
  return { title: formatBarDateForReadout(bar.date), rows, indicatorRows };
}
