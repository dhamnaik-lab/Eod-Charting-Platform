/**
 * Smooth UI Phase 2 C1: pure helpers for the watchlist row visuals (sparkline, % change bar,
 * density) and an order reducer. Kept free of React/DOM so they run in vitest's node env.
 */

import { DEFAULT_UI_DENSITY, UI_DENSITY_ROW_OFFSETS, type UiDensity } from '@/features/app/uiDensity';

export type WatchlistDensity = 'compact' | 'comfortable';

export const DEFAULT_WATCHLIST_DENSITY: WatchlistDensity = 'comfortable';

export const WATCHLIST_ROW_HEIGHTS: Readonly<Record<WatchlistDensity, number>> = {
  compact: 24,
  comfortable: 30,
};

/** Closes drawn in a row sparkline. */
export const WATCHLIST_SPARKLINE_POINTS = 30;
export const WATCHLIST_SPARKLINE_WIDTH = 44;
export const WATCHLIST_CHANGE_BAR_MAX_WIDTH = 28;
/** Absolute % change that fills the change bar. */
export const WATCHLIST_CHANGE_BAR_FULL_PCT = 5;

/** Narrowest sidebar where each trailing visual fits beside a readable symbol. */
export const WATCHLIST_PERCENT_MIN_SIDEBAR_WIDTH = 240;
export const WATCHLIST_SPARKLINE_MIN_SIDEBAR_WIDTH = 270;

/** UX-08: narrowest sidebar where the change bar fits as well, beside the price. The sparkline and the % go first. */
export const WATCHLIST_CHANGE_BAR_MIN_SIDEBAR_WIDTH = 310;

export type WatchlistTrailingMode = 'none' | 'percent' | 'full';

/** Drops the sparkline first, then the %, instead of clipping them (a clipped % reads as a wrong number). */
export function getWatchlistTrailingMode(sidebarWidth: number): WatchlistTrailingMode {
  if (sidebarWidth >= WATCHLIST_SPARKLINE_MIN_SIDEBAR_WIDTH) return 'full';
  return sidebarWidth >= WATCHLIST_PERCENT_MIN_SIDEBAR_WIDTH ? 'percent' : 'none';
}

/** Width of the sidebar that the texts and drawings behind a symbol cannot use: rail, borders, paddings, scrollbar and the symbol. */
const WATCHLIST_TRAILING_RESERVED_WIDTH = 185;
const WATCHLIST_TRAILING_GAP = 6;
/** The % column keeps this width where there is room, so that the prices stand in one line. */
export const WATCHLIST_CHANGE_TEXT_MIN_WIDTH = 46;
/** A narrower sparkline says nothing. */
const WATCHLIST_SPARKLINE_MIN_WIDTH = 20;

/** About the width of a price or a % in the 11 px text of a row. Slightly too wide rather than too narrow. */
function trailingTextWidth(text: string): number {
  let width = 0;
  for (const sign of text) {
    width += sign >= '0' && sign <= '9' ? 6.1 : sign === '%' ? 9.2 : sign === ',' || sign === '.' ? 2.8 : 7.6;
  }
  return width;
}

export interface WatchlistTrailingFit {
  sparkline: boolean;
  changeBar: boolean;
  change: boolean;
  /** False when the % has room only without its column width. */
  changeColumn: boolean;
}

/** UX-19: what fits behind the symbol of one row. A long price drops the drawings first and then the %, and nothing is cut. */
export function fitWatchlistTrailing(sidebarWidth: number, priceText: string, changeText: string): WatchlistTrailingFit {
  const room = sidebarWidth - WATCHLIST_TRAILING_RESERVED_WIDTH;
  const price = priceText ? trailingTextWidth(priceText) + WATCHLIST_TRAILING_GAP : 0;
  const changeWidth = trailingTextWidth(changeText);
  const texts = price + Math.max(WATCHLIST_CHANGE_TEXT_MIN_WIDTH, changeWidth);
  const withSparkline = texts + WATCHLIST_TRAILING_GAP + WATCHLIST_SPARKLINE_MIN_WIDTH;
  return {
    sparkline: room >= withSparkline,
    changeBar: room >= withSparkline + WATCHLIST_TRAILING_GAP + WATCHLIST_CHANGE_BAR_MAX_WIDTH,
    change: room >= price + changeWidth,
    changeColumn: room >= texts,
  };
}

export function normalizeWatchlistDensity(value: unknown): WatchlistDensity {
  return value === 'compact' || value === 'comfortable' ? value : DEFAULT_WATCHLIST_DENSITY;
}

/**
 * D2: the app-wide UI density shifts the C1 row height by a small offset, so the per-watchlist
 * compact/comfortable choice stays relative instead of being duplicated.
 */
export function getWatchlistRowHeight(density: WatchlistDensity, uiDensity: UiDensity = DEFAULT_UI_DENSITY): number {
  const base = WATCHLIST_ROW_HEIGHTS[density] ?? WATCHLIST_ROW_HEIGHTS[DEFAULT_WATCHLIST_DENSITY];
  return base + (UI_DENSITY_ROW_OFFSETS[uiDensity] ?? 0);
}

function finiteCloses(closes: readonly number[]): number[] {
  return closes.filter((value) => typeof value === 'number' && Number.isFinite(value));
}

/**
 * SVG path (`M x y L x y ...`) through the closes, scaled into a `width` x `height` box with a
 * 1px vertical inset. Returns '' when fewer than two finite closes exist (the row shows nothing).
 */
export function buildSparklinePath(closes: readonly number[], width: number, height: number): string {
  const values = finiteCloses(closes);
  if (values.length < 2 || !(width > 0) || !(height > 0)) {
    return '';
  }
  let min = values[0];
  let max = values[0];
  for (const value of values) {
    if (value < min) min = value;
    if (value > max) max = value;
  }
  const range = max - min;
  const inset = height > 2 ? 1 : 0;
  const usable = height - inset * 2;
  const step = width / (values.length - 1);
  const round = (value: number) => Math.round(value * 100) / 100;
  return values
    .map((value, index) => {
      const x = round(index * step);
      const y = round(range === 0 ? height / 2 : inset + (1 - (value - min) / range) * usable);
      return `${index === 0 ? 'M' : 'L'}${x} ${y}`;
    })
    .join(' ');
}

/** % change between the last two finite closes, or null when unavailable. */
export function computeChangePct(closes: readonly number[]): number | null {
  const values = finiteCloses(closes);
  if (values.length < 2) {
    return null;
  }
  const previous = values[values.length - 2];
  const last = values[values.length - 1];
  if (previous === 0) {
    return null;
  }
  return ((last - previous) / Math.abs(previous)) * 100;
}

/** Bar width in px proportional to |pct|, clamped to [0, maxWidth]; a non-zero move shows ≥1px. */
export function computeChangeBarWidth(pct: number | null, fullPct: number, maxWidth: number): number {
  if (pct === null || !Number.isFinite(pct) || !(fullPct > 0) || !(maxWidth > 0)) {
    return 0;
  }
  const magnitude = Math.abs(pct);
  if (magnitude === 0) {
    return 0;
  }
  const width = Math.min(maxWidth, (magnitude / fullPct) * maxWidth);
  return Math.max(1, Math.round(width * 10) / 10);
}

export function formatChangePct(pct: number | null): string {
  if (pct === null || !Number.isFinite(pct)) {
    return '';
  }
  const sign = pct > 0 ? '+' : pct < 0 ? '−' : '';
  return `${sign}${Math.abs(pct).toFixed(2)}%`;
}

/**
 * Move one item from `from` to `to`, returning a new array. Out-of-range or no-op moves return
 * the original array. Order persistence is intentionally NOT wired (see HANDOFF, Phase C1).
 */
export function reorderList<T>(list: readonly T[], from: number, to: number): readonly T[] {
  if (
    !Number.isInteger(from) || !Number.isInteger(to) ||
    from < 0 || from >= list.length || to < 0 || to >= list.length || from === to
  ) {
    return list;
  }
  const next = list.slice();
  const [moved] = next.splice(from, 1);
  next.splice(to, 0, moved);
  return next;
}
