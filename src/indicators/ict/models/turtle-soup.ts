import type { ChartIndicator, OHLCBar } from '@/engine/types';
import {
  buildLineSeries,
  type IndicatorBuilder,
  type RenderableMarker,
} from '../../base';
import { getCompactIndicatorDisplayLabel } from '../../catalog';

export interface TurtleSoupSeries {
  signal: Array<-1 | 0 | 1>;
  refHigh: Array<number | null>;
  refLow: Array<number | null>;
}

/**
 * Causal ICT Turtle Soup model: sweeps a prior `lookback`-bar extreme and
 * reclaims back inside the range within `maxBars` bars.
 */
export function computeTurtleSoupSeries(
  bars: readonly OHLCBar[],
  lookback = 20,
  maxBars = 3,
): TurtleSoupSeries {
  const n = bars.length;
  const signal: Array<-1 | 0 | 1> = new Array(n).fill(0);
  const refHigh: Array<number | null> = new Array(n).fill(null);
  const refLow: Array<number | null> = new Array(n).fill(null);
  const lb = Math.max(1, Math.floor(lookback));
  const window = Math.max(1, Math.floor(maxBars));
  if (n <= lb) return { signal, refHigh, refLow };

  let bullSweepLevel: number | null = null;
  let bullAge = 0;
  let bearSweepLevel: number | null = null;
  let bearAge = 0;

  for (let i = lb; i < n; i += 1) {
    let prevHigh = Number.NEGATIVE_INFINITY;
    let prevLow = Number.POSITIVE_INFINITY;
    for (let j = i - lb; j < i; j += 1) {
      if (bars[j].high > prevHigh) prevHigh = bars[j].high;
      if (bars[j].low < prevLow) prevLow = bars[j].low;
    }
    refHigh[i] = prevHigh;
    refLow[i] = prevLow;

    const bar = bars[i];
    let bullSig = false;
    let bearSig = false;

    if (bullSweepLevel !== null) {
      bullAge += 1;
      if (bullAge <= window && bar.close > bullSweepLevel) {
        bullSig = true;
        bullSweepLevel = null;
      } else if (bullAge >= window) {
        bullSweepLevel = null;
      }
    }

    if (bearSweepLevel !== null) {
      bearAge += 1;
      if (bearAge <= window && bar.close < bearSweepLevel) {
        bearSig = true;
        bearSweepLevel = null;
      } else if (bearAge >= window) {
        bearSweepLevel = null;
      }
    }

    if (bar.low < prevLow) {
      if (bar.close > prevLow) {
        bullSig = true;
        bullSweepLevel = null;
      } else if (window > 1) {
        bullSweepLevel = prevLow;
        bullAge = 1;
      }
    }

    if (bar.high > prevHigh) {
      if (bar.close < prevHigh) {
        bearSig = true;
        bearSweepLevel = null;
      } else if (window > 1) {
        bearSweepLevel = prevHigh;
        bearAge = 1;
      }
    }

    if (bullSig && !bearSig) {
      signal[i] = 1;
    } else if (bearSig && !bullSig) {
      signal[i] = -1;
    } else if (bullSig && bearSig) {
      signal[i] = bar.close >= bar.open ? 1 : -1;
    }
  }

  return { signal, refHigh, refLow };
}

export const buildICT_TURTLE_SOUP: IndicatorBuilder<
  Extract<ChartIndicator, { kind: 'ICT_TURTLE_SOUP' }>
> = (bars, indicator) => {
  const bullColor = indicator.bullColor ?? '#26a69a';
  const bearColor = indicator.bearColor ?? '#ef5350';
  const series = computeTurtleSoupSeries(bars, indicator.lookback, indicator.maxBars);
  const markers: RenderableMarker[] = [];
  for (let i = 0; i < series.signal.length; i += 1) {
    if (series.signal[i] === 1) {
      markers.push({
        key: `ts-b-${i}`,
        index: i,
        label: 'TS B',
        position: 'below',
        color: bullColor,
        title: 'Turtle Soup Bullish Reclaim',
      });
    } else if (series.signal[i] === -1) {
      markers.push({
        key: `ts-s-${i}`,
        index: i,
        label: 'TS S',
        position: 'above',
        color: bearColor,
        title: 'Turtle Soup Bearish Reclaim',
      });
    }
  }
  return {
    indicator,
    title: getCompactIndicatorDisplayLabel(indicator),
    lines: [
      buildLineSeries('refHigh', 'Prior High', series.refHigh, bars.length, bearColor, 1, 'dashed'),
      buildLineSeries('refLow', 'Prior Low', series.refLow, bars.length, bullColor, 1, 'dashed'),
    ],
    markers,
  };
};
