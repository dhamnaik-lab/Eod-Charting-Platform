// Time-of-day labels for intraday charts (IEOD-01, phase I6).
//
// An intraday bar's `date` is its wall-clock time on the chart's clock, written
// as YYYY-MM-DDTHH:mm:ss (a tick bar may carry a fraction of a second). The
// labels are read from that text, so they follow the chart clock without any
// time zone arithmetic here.

import type { OHLCBar, ScaleX, Viewport } from './types';

export interface IntradayAxisTick {
  index: number;
  label: string;
  isMajor: boolean;
  isYear?: boolean;
  isContext?: boolean;
}

/** Label steps within a day, in seconds, finest first. */
const TIME_STEPS_SECONDS = [
  1, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1_800, 3_600, 7_200, 10_800, 14_400, 21_600, 43_200,
] as const;

/** Above this many visible bars only days, months and years are labelled. */
const MAX_BARS_FOR_TIME_LABELS = 4_096;

const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const;

const DIGIT_ZERO = 48;

function twoDigits(text: string, at: number): number {
  return (text.charCodeAt(at) - DIGIT_ZERO) * 10 + (text.charCodeAt(at + 1) - DIGIT_ZERO);
}

/** Seconds since the start of the day, or -1 when the text holds no time. */
export function intradaySecondOfDay(date: string): number {
  if (date.length < 16 || date.charCodeAt(10) !== 84 /* T */) return -1;
  const seconds = date.length >= 19 ? twoDigits(date, 17) : 0;
  const value = twoDigits(date, 11) * 3_600 + twoDigits(date, 14) * 60 + seconds;
  return Number.isFinite(value) ? value : -1;
}

function sameDay(left: string, right: string): boolean {
  return left.length >= 10 && right.length >= 10 && left.startsWith(right.slice(0, 10));
}

function sameMonth(left: string, right: string): boolean {
  return left.length >= 7 && right.length >= 7 && left.startsWith(right.slice(0, 7));
}

function sameYear(left: string, right: string): boolean {
  return left.length >= 4 && right.length >= 4 && left.startsWith(right.slice(0, 4));
}

function monthName(date: string): string {
  return MONTH_NAMES[twoDigits(date, 5) - 1] ?? '';
}

/** `05 Oct`, the label of the first bar of a day. */
export function formatIntradayDayLabel(date: string): string {
  return `${date.slice(8, 10)} ${monthName(date)}`;
}

/** `09:15`, or `09:15:30` when seconds are wanted. */
export function formatIntradayTimeLabel(date: string, withSeconds: boolean): string {
  if (intradaySecondOfDay(date) < 0) return '';
  const minutes = date.slice(11, 16);
  if (!withSeconds) return minutes;
  return `${minutes}:${date.length >= 19 ? date.slice(17, 19) : '00'}`;
}

/** `05 Oct 2026 09:15`, with seconds for tick and second charts. */
export function formatIntradayDateTime(date: string, withSeconds: boolean): string {
  if (date.length < 10) return date;
  const day = `${date.slice(8, 10)} ${monthName(date)} ${date.slice(0, 4)}`;
  const time = formatIntradayTimeLabel(date, withSeconds);
  return time ? `${day} ${time}` : day;
}

/**
 * IEOD-01 I7: a bar's date as the legend and the measuring tools show it. A
 * daily bar's date is shown as it is. An intraday bar's date and time are
 * shown as `2026-10-05 09:15`, with the seconds when they are not zero.
 */
export function formatBarDateForReadout(date: string): string {
  if (date.length <= 10 || date[10] !== 'T') return date;
  const seconds = date.length >= 19 ? date.slice(17, 19) : '00';
  return `${date.slice(0, 10)} ${date.slice(11, 16)}${seconds === '00' ? '' : `:${seconds}`}`;
}

/**
 * IEOD-01 I7: the time between two intraday bars, for the measuring tools:
 * `45s`, `25m`, `2h 30m`, `3d 4h`. Whole parts only; a zero part is left out.
 */
export function formatIntradayElapsed(milliseconds: number): string {
  const totalSeconds = Math.round(Math.abs(milliseconds) / 1_000);
  if (totalSeconds < 60) return `${totalSeconds}s`;
  const totalMinutes = Math.round(totalSeconds / 60);
  if (totalMinutes < 60) return `${totalMinutes}m`;
  if (totalMinutes < 1_440) {
    const hours = Math.floor(totalMinutes / 60);
    const minutes = totalMinutes - hours * 60;
    return minutes === 0 ? `${hours}h` : `${hours}h ${minutes}m`;
  }
  const totalHours = Math.round(totalMinutes / 60);
  const days = Math.floor(totalHours / 24);
  const hours = totalHours - days * 24;
  return hours === 0 ? `${days}d` : `${days}d ${hours}h`;
}

type AxisLevel = { kind: 'time'; stepSeconds: number } | { kind: 'day' } | { kind: 'month' } | { kind: 'year' };

function pickLevel(bars: OHLCBar[], start: number, end: number, targetTicks: number): AxisLevel {
  const visible = end - start + 1;
  const stepCounts = new Array<number>(TIME_STEPS_SECONDS.length).fill(0);
  const countTimeSteps = visible <= MAX_BARS_FOR_TIME_LABELS;
  let days = 0;
  let months = 0;
  let years = 0;
  for (let index = Math.max(start, 1); index <= end; index += 1) {
    const date = bars[index].date;
    const previous = bars[index - 1].date;
    const dayChanged = !sameDay(date, previous);
    if (dayChanged) {
      days += 1;
      if (!sameMonth(date, previous)) months += 1;
      if (!sameYear(date, previous)) years += 1;
    }
    if (!countTimeSteps) continue;
    const second = intradaySecondOfDay(date);
    const previousSecond = intradaySecondOfDay(previous);
    for (let step = 0; step < TIME_STEPS_SECONDS.length; step += 1) {
      const size = TIME_STEPS_SECONDS[step];
      if (dayChanged || Math.floor(second / size) !== Math.floor(previousSecond / size)) {
        stepCounts[step] += 1;
      }
    }
  }
  if (countTimeSteps) {
    for (let step = 0; step < TIME_STEPS_SECONDS.length; step += 1) {
      if (stepCounts[step] <= targetTicks) return { kind: 'time', stepSeconds: TIME_STEPS_SECONDS[step] };
    }
  }
  // Keep the finer boundaries for pixel spacing when the coarser level would leave too few dates.
  const minimumDateLabels = Math.min(3, targetTicks);
  if (days <= targetTicks || months < minimumDateLabels) return { kind: 'day' };
  if (months <= targetTicks || years < minimumDateLabels) return { kind: 'month' };
  return { kind: 'year' };
}

/**
 * The time axis of an intraday chart. The first bar of a day is a major tick
 * labelled with its date; between them come time labels at a round step that
 * fits the width. Wider date ranges use months or years when enough of those
 * boundaries are visible, otherwise the pixel gap spaces out the finer dates.
 */
export function niceIntradayXTicks(
  bars: OHLCBar[],
  viewport: Viewport,
  scaleX: ScaleX,
  canvasWidth: number,
  minGapPx = 80,
): IntradayAxisTick[] {
  const start = Math.max(Math.floor(viewport.startIndex), 0);
  const end = Math.min(Math.ceil(viewport.endIndex) - 1, bars.length - 1);
  if (bars.length === 0 || end < start) return [];

  const targetTicks = Math.max(2, Math.floor(canvasWidth / minGapPx));
  const level = pickLevel(bars, start, end, targetTicks);
  const candidates: IntradayAxisTick[] = [];
  for (let index = Math.max(start, 1); index <= end; index += 1) {
    const date = bars[index].date;
    const previous = bars[index - 1].date;
    const dayChanged = !sameDay(date, previous);
    if (dayChanged) {
      const yearChanged = !sameYear(date, previous);
      const monthChanged = !sameMonth(date, previous);
      if (level.kind === 'year' && !yearChanged) continue;
      if (level.kind === 'month' && !monthChanged) continue;
      const label = level.kind === 'year'
        ? date.slice(0, 4)
        : level.kind === 'month'
          ? (yearChanged ? date.slice(0, 4) : monthName(date))
          : formatIntradayDayLabel(date);
      candidates.push({ index, label, isMajor: true, isYear: yearChanged });
      continue;
    }
    if (level.kind !== 'time') continue;
    const size = level.stepSeconds;
    const second = intradaySecondOfDay(date);
    if (Math.floor(second / size) !== Math.floor(intradaySecondOfDay(previous) / size)) {
      // Seconds are written only where a label does not fall on a whole minute.
      candidates.push({ index, label: formatIntradayTimeLabel(date, size < 60 && second % 60 !== 0), isMajor: false });
    }
  }

  // Dates win over times when two labels would touch.
  const gap = minGapPx * 0.75;
  const placedPixels: number[] = [];
  const isFree = (pixel: number) => placedPixels.every((placed) => Math.abs(placed - pixel) >= gap);
  const accepted: IntradayAxisTick[] = [];
  for (const wantMajor of [true, false]) {
    for (const tick of candidates) {
      if (tick.isMajor !== wantMajor) continue;
      const pixel = scaleX.toPixel(tick.index);
      if (pixel < 0 || pixel > canvasWidth || !isFree(pixel)) continue;
      placedPixels.push(pixel);
      accepted.push(tick);
    }
  }

  if (accepted.length === 0) {
    // One day or less in view and no round time inside it: say where we are.
    const date = bars[start].date;
    return [{ index: start, label: formatIntradayDayLabel(date), isMajor: true, isContext: true }];
  }
  return accepted.sort((left, right) => left.index - right.index);
}
