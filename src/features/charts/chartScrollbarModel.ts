import { format, parseISO } from 'date-fns';
import type { Viewport } from '@/engine/types';

export const CHART_SCROLLBAR_MIN_THUMB_PX = 28;
const MAX_RECENT_ENGINE_VIEWPORTS = 16;
const VIEWPORT_MATCH_EPSILON = 0.001;

export interface ChartScrollbarGeometry {
  trackWidth: number;
  thumbWidth: number;
  thumbLeft: number;
  maxThumbLeft: number;
  scrollable: boolean;
}

export function computeChartScrollbarGeometry(params: {
  trackWidth: number;
  totalBars: number;
  visibleSpan: number;
  scrollValue: number;
  maxScrollStart: number;
  minThumbWidth?: number;
}): ChartScrollbarGeometry {
  const trackWidth = Number.isFinite(params.trackWidth) ? Math.max(0, params.trackWidth) : 0;
  if (
    trackWidth <= 0 ||
    !Number.isFinite(params.totalBars) ||
    params.totalBars <= 0 ||
    !Number.isFinite(params.maxScrollStart) ||
    params.maxScrollStart <= VIEWPORT_MATCH_EPSILON
  ) {
    return {
      trackWidth,
      thumbWidth: trackWidth,
      thumbLeft: 0,
      maxThumbLeft: 0,
      scrollable: false,
    };
  }

  const safeVisibleSpan = Number.isFinite(params.visibleSpan) ? Math.max(1, params.visibleSpan) : 1;
  const totalRange = safeVisibleSpan + params.maxScrollStart;
  const minThumb = Math.min(
    trackWidth,
    Number.isFinite(params.minThumbWidth) && (params.minThumbWidth ?? 0) > 0
      ? (params.minThumbWidth as number)
      : CHART_SCROLLBAR_MIN_THUMB_PX,
  );
  const rawThumbWidth = (safeVisibleSpan / totalRange) * trackWidth;
  const thumbWidth = Math.max(minThumb, Math.min(trackWidth, rawThumbWidth));
  const maxThumbLeft = Math.max(0, trackWidth - thumbWidth);
  const clampedScrollValue = Number.isFinite(params.scrollValue)
    ? Math.max(0, Math.min(params.maxScrollStart, params.scrollValue))
    : 0;
  const thumbLeft = maxThumbLeft * (clampedScrollValue / params.maxScrollStart);

  return {
    trackWidth,
    thumbWidth,
    thumbLeft,
    maxThumbLeft,
    scrollable: maxThumbLeft > 0,
  };
}

export function thumbLeftToViewportStart(
  thumbLeft: number,
  maxThumbLeft: number,
  maxScrollStart: number,
): number {
  if (
    !Number.isFinite(maxThumbLeft) ||
    maxThumbLeft <= 0 ||
    !Number.isFinite(maxScrollStart) ||
    maxScrollStart <= 0
  ) {
    return 0;
  }
  const clampedLeft = Number.isFinite(thumbLeft)
    ? Math.max(0, Math.min(maxThumbLeft, thumbLeft))
    : 0;
  return (clampedLeft / maxThumbLeft) * maxScrollStart;
}

export function trackClickToViewportStart(
  clickX: number,
  geometry: ChartScrollbarGeometry,
  maxScrollStart: number,
): number {
  if (!geometry.scrollable) {
    return 0;
  }
  const targetThumbLeft = (Number.isFinite(clickX) ? clickX : 0) - geometry.thumbWidth / 2;
  return thumbLeftToViewportStart(targetThumbLeft, geometry.maxThumbLeft, maxScrollStart);
}

export function recordEngineEmittedViewport(recent: Viewport[], viewport: Viewport): void {
  recent.push({ startIndex: viewport.startIndex, endIndex: viewport.endIndex });
  if (recent.length > MAX_RECENT_ENGINE_VIEWPORTS) {
    recent.splice(0, recent.length - MAX_RECENT_ENGINE_VIEWPORTS);
  }
}

export function consumeMatchingEngineViewportEcho(recent: Viewport[], viewport: Viewport): boolean {
  const matchIndex = recent.findIndex(
    (entry) =>
      Math.abs(entry.startIndex - viewport.startIndex) < VIEWPORT_MATCH_EPSILON &&
      Math.abs(entry.endIndex - viewport.endIndex) < VIEWPORT_MATCH_EPSILON,
  );
  if (matchIndex < 0) {
    recent.length = 0;
    return false;
  }
  recent.splice(0, matchIndex + 1);
  return true;
}

export function formatVisibleDate(rawDate: string): string {
  const date = parseISO(rawDate);
  if (Number.isNaN(date.getTime())) {
    return rawDate;
  }
  return format(date, 'dd MMM yy');
}

export function formatVisibleDateRange(
  bars: ReadonlyArray<{ date: string }>,
  viewport: Viewport,
  visibleBarCount: number,
): string | null {
  if (visibleBarCount <= 0 || bars.length === 0) {
    return null;
  }
  const startIdx = Math.max(0, Math.min(bars.length - 1, Math.floor(viewport.startIndex)));
  const endIdx = Math.max(0, Math.min(bars.length - 1, Math.ceil(viewport.endIndex) - 1));
  const startBar = bars[startIdx] ?? null;
  const endBar = bars[endIdx] ?? null;
  if (!startBar || !endBar) {
    return null;
  }
  return `${formatVisibleDate(startBar.date)} -> ${formatVisibleDate(endBar.date)}`;
}
