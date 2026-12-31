import {
  barHoldsEarlierDay,
  dateLikeBars,
  pcDayNumber,
  pcMidnightOfDay,
  placeOfDay,
  placeOfMoment,
  timeOfBarIndex,
  type BarCalendar,
} from '@/engine/barTimes';
import { MAX_BARS_AHEAD } from '@/features/charts/drawingTimeframeAnchorService';
import { isIntradayBarSeries, isRenkoBarSeries } from '@/engine/drawingAnchorBars';
import type { OHLCBar } from '@/engine/types';

const MS_PER_DAY = 86_400_000;

/** The places of a chart by their date, as a date field writes them. */
export interface BarDates {
  type: 'date' | 'datetime-local';
  /** Shows the seconds too, where bars are shorter than a minute. */
  withSeconds: boolean;
  /** The date of a bar number, also of one after the newest bar. Empty when it is not known. */
  dateOf: (index: number) => string;
  /** The bar that holds this date, or null when the chart has no place for it. */
  barOf: (date: string) => number | null;
}

/**
 * Null where a date does not tell which bar is meant, so that a bar number has to: on Renko bricks,
 * and on tick and range bars, of which several can have one time.
 */
export function barDatesOf(bars: readonly OHLCBar[], calendar: BarCalendar = {}): BarDates | null {
  if (!bars.length || isRenkoBarSeries(bars) || /[tr]$/.test(calendar.timeframe ?? '')) return null;
  const isIntraday = isIntradayBarSeries(bars);
  const withSeconds = /s$/.test(calendar.timeframe ?? '');
  const length = !isIntraday ? 10 : withSeconds ? 19 : 16;
  /** From the clock of the chart to the time of the bars. */
  const clock = isIntraday ? Date.parse(`${bars[0].date.slice(0, 19).replace(' ', 'T')}Z`) - bars[0].timestamp : 0;

  return {
    type: isIntraday ? 'datetime-local' : 'date',
    withSeconds,
    dateOf: (index) => (dateLikeBars(bars, timeOfBarIndex(bars, index, calendar)) ?? '').slice(0, length).replace(' ', 'T'),
    barOf: (date) => {
      const written = Date.parse(isIntraday ? `${date.length === 16 ? `${date}:00` : date}Z` : date);
      if (!Number.isFinite(written)) return null;
      const time = isIntraday ? written - clock : pcMidnightOfDay(written / MS_PER_DAY);
      const last = bars.length - 1;
      if (time < bars[0].timestamp || time > bars[last].timestamp) {
        const day = pcDayNumber(time);
        // The week or the month of the first bar can hold an earlier day, and that of the last one a later day.
        if (barHoldsEarlierDay(bars, 0, day, calendar)) return 0;
        const place = isIntraday ? placeOfMoment(bars, time, calendar) : placeOfDay(bars, day, calendar);
        return place.known && place.index >= 0 && place.index <= last + MAX_BARS_AHEAD ? Math.round(place.index) : null;
      }
      let [low, high] = [0, last];
      while (low < high) {
        const middle = Math.ceil((low + high) / 2);
        if (bars[middle].timestamp <= time) low = middle;
        else high = middle - 1;
      }
      return low < last && bars[low].timestamp < time && barHoldsEarlierDay(bars, low + 1, pcDayNumber(time), calendar) ? low + 1 : low;
    },
  };
}
