import { endOfMonth, format, getISOWeek, getISOWeekYear, parseISO, startOfWeek } from 'date-fns';
import { chartTimeframeParts, isIntradayChartTimeframe } from '@/engine/chartTimeframeKind';
import { clampViewport, getAllowedFutureBars } from '@/engine/ScaleManager';
import type { FutureMarginMode, OHLCBar, OverlayIndicator, Viewport } from '@/engine/types';
import type { EodRow } from '@/platform';
import type { WorkspaceTimeframe } from '@/features/workspace/workspacePersistence';
import { WEEKDAYS, type Weekday } from '@/features/intraday/intradaySettings';
import { findDisplayBarIndexForTimestamp } from '@/features/charts/drawingTimeframeAnchorService';

function shouldWarnUnexpectedTimeframe(): boolean {
  return typeof window !== 'undefined' && window.location.protocol !== 'tauri:';
}

function warnUnexpectedTimeframe(timeframe: WorkspaceTimeframe): void {
  if (shouldWarnUnexpectedTimeframe()) {
    console.warn('[chart-data-utils] unexpected timeframe fallback', { timeframe });
  }
}

/**
 * The week a date belongs to. With Monday as the first day (the default) this
 * is the ISO week, exactly as before the setting existed. With another first
 * day (IEOD-01 I6, "First day of week") it is the date that week began on.
 */
function weekKey(date: Date, weekStartsOn: Weekday, padWeek: boolean): string {
  if (weekStartsOn === 'monday') {
    const week = getISOWeek(date);
    return `${getISOWeekYear(date)}-${padWeek ? String(week).padStart(2, '0') : week}`;
  }
  // date-fns counts Sunday as 0; WEEKDAYS begins on Monday.
  const firstDay = ((WEEKDAYS.indexOf(weekStartsOn) + 1) % 7) as 0 | 1 | 2 | 3 | 4 | 5 | 6;
  return format(startOfWeek(date, { weekStartsOn: firstDay }), 'yyyy-MM-dd');
}

function getAggregateGroupKey(date: Date, timeframe: WorkspaceTimeframe, weekStartsOn: Weekday): string {
  switch (timeframe) {
    case 'W':
      return weekKey(date, weekStartsOn, true);
    case 'M':
      return format(endOfMonth(date), 'yyyy-MM-dd');
    case 'Q': {
      const quarter = Math.floor(date.getMonth() / 3) + 1;
      return `${date.getFullYear()}-Q${quarter}`;
    }
    case 'Y':
      return `${date.getFullYear()}-01-01`;
    default:
      warnUnexpectedTimeframe(timeframe);
      return format(endOfMonth(date), 'yyyy-MM-dd');
  }
}

function getAggregateDisplayDate(
  firstBar: OHLCBar,
  groupKey: string,
  timeframe: WorkspaceTimeframe,
): string {
  switch (timeframe) {
    case 'W':
      return firstBar.date;
    case 'Q': {
      const firstDate = firstBar.timestamp ? new Date(firstBar.timestamp) : new Date();
      const quarter = Math.floor(firstDate.getMonth() / 3) + 1;
      return `${firstDate.getFullYear()}-Q${quarter}`;
    }
    case 'Y': {
      const firstDate = firstBar.timestamp ? new Date(firstBar.timestamp) : new Date();
      return `${firstDate.getFullYear()}-01-01`;
    }
    case 'M':
      return groupKey;
    default:
      warnUnexpectedTimeframe(timeframe);
      return groupKey;
  }
}

export function toBar(row: EodRow): OHLCBar {
  return {
    date: row.date,
    timestamp: parseISO(row.date).getTime(),
    open: row.open,
    high: row.high,
    low: row.low,
    close: row.close,
    volume: row.volume,
    prevClose: row.prevClose ?? undefined,
  };
}

function mergeBarGroup(group: OHLCBar[]): OHLCBar {
  const first = group[0];
  let high = first.high;
  let low = first.low;
  let volume = 0;
  for (const bar of group) {
    if (bar.high > high) high = bar.high;
    if (bar.low < low) low = bar.low;
    volume += bar.volume;
  }
  return {
    date: first.date,
    timestamp: first.timestamp,
    open: first.open,
    high,
    low,
    close: group[group.length - 1].close,
    volume,
    prevClose: first.prevClose,
  };
}

/**
 * IEOD-01 I6 (design D6): bars of several days, weeks or months. The count
 * starts again at the first trading day of each calendar year, so the same
 * bars appear wherever the history begins.
 * - Days: every `count` trading days of the year.
 * - Weeks: every `count` weeks of the year. A week is an ISO week, as on the W
 *   chart, and belongs to the year of its first trading day.
 * - Months: calendar months in steps of `count` from January, so 3 months is a
 *   quarter and 6 months is a half year.
 * A bar carries the date of its first trading day.
 */
function aggregateSeveral(
  bars: OHLCBar[],
  count: number,
  unit: 'D' | 'W' | 'M',
  weekStartsOn: Weekday,
): OHLCBar[] {
  const result: OHLCBar[] = [];
  let group: OHLCBar[] = [];
  let groupKey = '';
  let year = -1;
  let unitsInYear = -1;
  let lastUnitKey = '';
  for (const bar of bars) {
    const date = parseISO(bar.date);
    const barYear = date.getFullYear();
    let key: string;
    if (unit === 'M') {
      key = `${barYear}-${Math.floor(date.getMonth() / count)}`;
    } else {
      const unitKey = unit === 'D' ? bar.date : weekKey(date, weekStartsOn, false);
      if (unitKey !== lastUnitKey) {
        // A week that began in the old year stays whole; the count restarts
        // with the first week or day that begins in the new year.
        if (barYear !== year) {
          year = barYear;
          unitsInYear = -1;
        }
        unitsInYear += 1;
        lastUnitKey = unitKey;
      }
      key = `${year}-${Math.floor(unitsInYear / count)}`;
    }
    if (key !== groupKey && group.length > 0) {
      result.push(mergeBarGroup(group));
      group = [];
    }
    groupKey = key;
    group.push(bar);
  }
  if (group.length > 0) result.push(mergeBarGroup(group));
  return result;
}

/**
 * `weekStartsOn` is "First day of week" of the Intraday settings. It only
 * matters on week time frames, and Monday leaves them as they always were.
 */
export function aggregateBars(
  bars: OHLCBar[],
  timeframe: WorkspaceTimeframe,
  weekStartsOn: Weekday = 'monday',
): OHLCBar[] {
  if (timeframe === 'D') {
    return bars;
  }
  // IEOD-01 I6: intraday bars are built by the backend and arrive ready.
  if (isIntradayChartTimeframe(timeframe)) {
    return bars;
  }
  const parts = chartTimeframeParts(timeframe);
  if (parts && parts.count > 1 && (parts.unit === 'D' || parts.unit === 'W' || parts.unit === 'M')) {
    return aggregateSeveral(bars, parts.count, parts.unit, weekStartsOn);
  }

  const groups = new Map<string, OHLCBar[]>();
  bars.forEach((bar) => {
    const date = parseISO(bar.date);
    const key = getAggregateGroupKey(date, timeframe, weekStartsOn);
    const group = groups.get(key) ?? [];
    group.push(bar);
    groups.set(key, group);
  });

  return [...groups.entries()].map(([key, group]) => {
    const first = group[0];
    const last = group[group.length - 1];
    return {
      date: getAggregateDisplayDate(first, key, timeframe),
      timestamp: first.timestamp,
      open: first.open,
      high: Math.max(...group.map((bar) => bar.high)),
      low: Math.min(...group.map((bar) => bar.low)),
      close: last.close,
      volume: group.reduce((sum, bar) => sum + bar.volume, 0),
      prevClose: first.prevClose,
    };
  });
}

export function createDefaultViewport(
  totalBars: number,
  futureMarginMode: FutureMarginMode = 'normal',
): Viewport {
  if (totalBars <= 0) {
    return { startIndex: 0, endIndex: 0 };
  }

  const span = Math.min(totalBars, 120);
  const futureBars = getAllowedFutureBars(span, futureMarginMode);
  const startIndex = Math.max(totalBars + futureBars - span, 0);
  return clampViewport(
    {
      startIndex,
      endIndex: startIndex + span,
    },
    totalBars,
    5,
    futureMarginMode,
  );
}

export function isViewportMeaningful(viewport: Viewport): boolean {
  return (
    Number.isFinite(viewport.startIndex) &&
    Number.isFinite(viewport.endIndex) &&
    viewport.endIndex > viewport.startIndex
  );
}

export function remapViewportAcrossTimeframe(
  currentViewport: Viewport,
  sourceBars: readonly OHLCBar[],
  targetBars: readonly OHLCBar[],
  futureMarginMode: FutureMarginMode = 'normal',
): Viewport {
  if (!targetBars.length) {
    return { startIndex: 0, endIndex: 0 };
  }
  if (!sourceBars.length || !isViewportMeaningful(currentViewport)) {
    return createDefaultViewport(targetBars.length, futureMarginMode);
  }

  const span = Math.max(Math.round(currentViewport.endIndex - currentViewport.startIndex), 5);
  const targetFutureBars = getAllowedFutureBars(span, futureMarginMode);
  const sourceFutureBars = getAllowedFutureBars(span, futureMarginMode);

  // If the viewport was aligned to the right edge (latest data), keep it right-aligned.
  const isRightAligned = currentViewport.endIndex >= sourceBars.length + sourceFutureBars - 1;
  if (isRightAligned) {
    const endIndex = targetBars.length + targetFutureBars;
    return clampViewport(
      {
        startIndex: Math.max(0, endIndex - span),
        endIndex,
      },
      targetBars.length,
      5,
      futureMarginMode,
    );
  }

  // If viewing historical data, anchor to the center timestamp of the visible range.
  const centerIndex = (currentViewport.startIndex + currentViewport.endIndex) / 2;
  const clampedSourceCenter = Math.max(0, Math.min(sourceBars.length - 1, Math.round(centerIndex)));
  const anchorTimestamp = sourceBars[clampedSourceCenter]?.timestamp;

  if (Number.isFinite(anchorTimestamp)) {
    const targetCenterIndex = findDisplayBarIndexForTimestamp(targetBars, anchorTimestamp, clampedSourceCenter);
    const halfSpan = span / 2;
    const nextStart = targetCenterIndex - halfSpan;
    return clampViewport(
      {
        startIndex: nextStart,
        endIndex: nextStart + span,
      },
      targetBars.length,
      5,
      futureMarginMode,
    );
  }

  const rightOffset = Math.max(0, (sourceBars.length + sourceFutureBars) - currentViewport.endIndex);
  const endIndex = Math.max(span, (targetBars.length + targetFutureBars) - rightOffset);
  return clampViewport(
    {
      startIndex: endIndex - span,
      endIndex,
    },
    targetBars.length,
    5,
    futureMarginMode,
  );
}

export function fitViewportToBarCount(
  currentViewport: Viewport,
  totalBars: number,
  futureMarginMode: FutureMarginMode = 'normal',
): Viewport {
  if (totalBars <= 0) {
    return { startIndex: 0, endIndex: 0 };
  }

  const span = Math.max(Math.round(currentViewport.endIndex - currentViewport.startIndex), 5);
  const futureBars = getAllowedFutureBars(span, futureMarginMode);
  return clampViewport(
    {
      startIndex: Math.max(totalBars + futureBars - span, 0),
      endIndex: Math.max(totalBars + futureBars, span),
    },
    totalBars,
    5,
    futureMarginMode,
  );
}

export function appendIndicator(
  indicators: OverlayIndicator[],
  nextIndicator: OverlayIndicator,
): OverlayIndicator[] {
  return [...indicators, nextIndicator];
}
