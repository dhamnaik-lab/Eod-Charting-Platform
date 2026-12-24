import { describe, expect, it } from 'vitest';
import type { ChartIndicator, OHLCBar, OverlayIndicator } from '@/engine/types';
import type { RenderableOverlay, RenderablePane } from '@/indicators/base';
import { INDICATOR_CATALOG, createIndicatorFromCatalogId } from '@/indicators/catalog';
import { buildRenderableIndicators } from '@/indicators/registry';

/**
 * An indicator may not use bars that come later. The test calculates each one
 * on the bars up to a point and on the whole history: everything up to that
 * point must be the same. A signal, a replay or a backtest that reads a value
 * which changes afterwards shows a result nobody could have had.
 *
 * A new indicator that fails here uses later bars. Give the value on the bar
 * where it is known, instead of adding a name to this list.
 */
const CHANGES_PAST_VALUES: Partial<Record<ChartIndicator['kind'], string>> = {
  ICHIMOKU: 'The lagging line is the close of a later bar, drawn further back. The other lines are stable.',
  ZIGZAG: 'The last swing moves until the price turns.',
  FRACTALS: 'A fractal is drawn on its own bar, which is known only some bars later.',
  AUTO_KEY_LEVELS: 'The levels are found again from the newest bars.',
  AUTO_TREND: 'The trend lines are found again from the newest bars.',
  KELTNER: 'Fault, not repaired yet: the channel of a bar uses the average range of the next bar.',
};

const BARS = 420;
const FIVE_MINUTE_BARS_PER_DAY = 75;
/** Uneven steps, so that the points do not all fall on the same place in a day. */
const CUTS = [130, 187, 211, 246, 283, 301, 334, 352, 377, 391, 404, 418];

/** A repeatable random walk with volume. Intraday bars carry their trading day, as the charts' bars do. */
function makeBars(intraday: boolean): OHLCBar[] {
  let seed = 42;
  const random = () => {
    seed = (seed * 1_664_525 + 1_013_904_223) >>> 0;
    return seed / 4_294_967_296;
  };
  const move = intraday ? 0.008 : 0.04;
  const wick = intraday ? 0.002 : 0.01;
  let price = 100;
  return Array.from({ length: BARS }, (_, index) => {
    const open = price;
    const close = open * (1 + (random() - 0.495) * move);
    price = close;
    const day = Math.floor(index / FIVE_MINUTE_BARS_PER_DAY);
    const timestamp = intraday
      ? Date.UTC(2026, 0, 5 + day, 3, 45) + (index % FIVE_MINUTE_BARS_PER_DAY) * 300_000
      : Date.UTC(2024, 0, 1 + index);
    const text = new Date(timestamp).toISOString();
    return {
      date: intraday ? text.slice(0, 19) : text.slice(0, 10),
      timestamp,
      open,
      high: Math.max(open, close) * (1 + random() * wick),
      low: Math.min(open, close) * (1 - random() * wick),
      close,
      volume: Math.round(100_000 * (0.5 + random())),
      ...(intraday ? { dayKey: Math.floor(timestamp / 86_400_000), sessionKey: 1 } : {}),
    };
  });
}

type Series = Map<string, ReadonlyArray<number | string | null>>;

function build(bars: OHLCBar[], indicator: OverlayIndicator): RenderableOverlay | RenderablePane {
  const bundle = buildRenderableIndicators(bars, [indicator]);
  const [renderable] = [...bundle.overlays, ...bundle.panes];
  if (!renderable) throw new Error(`${indicator.kind} gave no output: ${JSON.stringify(bundle.diagnostics)}`);
  return renderable;
}

/** Everything the indicator says about each bar, as named series. */
function seriesOf(renderable: RenderableOverlay | RenderablePane, length: number): Series {
  const series: Series = new Map();
  for (const line of renderable.lines) {
    series.set(line.key, line.values);
    if (line.colorValues) series.set(`${line.key} colour`, line.colorValues);
  }
  if ('histogram' in renderable && renderable.histogram) {
    series.set(renderable.histogram.key, renderable.histogram.values);
    if (renderable.histogram.colorValues) series.set(`${renderable.histogram.key} colour`, renderable.histogram.colorValues);
  }
  if ('band' in renderable && renderable.band) {
    series.set('band upper', renderable.band.upper);
    series.set('band lower', renderable.band.lower);
  }
  if ('points' in renderable && renderable.points) series.set('points', renderable.points.values);
  if ('markers' in renderable && renderable.markers) {
    const labels: Array<string | null> = Array(length).fill(null);
    for (const marker of renderable.markers) {
      labels[marker.index] = [labels[marker.index], `${marker.key} ${marker.position}`].filter(Boolean).join(', ');
    }
    series.set('markers', labels);
  }
  return series;
}

function isSame(a: number | string | null | undefined, b: number | string | null | undefined): boolean {
  if (typeof a === 'number' && typeof b === 'number' && Number.isFinite(a) && Number.isFinite(b)) {
    return Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a), Math.abs(b));
  }
  return (a ?? null) === (b ?? null) || (Number.isNaN(a) && Number.isNaN(b));
}

/** The first value that later bars changed, or null when there is none. */
function findChangedValue(bars: OHLCBar[], indicator: OverlayIndicator): string | null {
  const whole = seriesOf(build(bars, indicator), bars.length);
  for (const cut of CUTS) {
    const known = seriesOf(build(bars.slice(0, cut), indicator), cut);
    for (const name of new Set([...known.keys(), ...whole.keys()])) {
      for (let index = cut - 1; index >= 0; index -= 1) {
        const before = known.get(name)?.[index];
        const after = whole.get(name)?.[index];
        if (!isSame(before, after)) {
          return `${name} at bar ${index}: ${before} with ${cut} bars, ${after} with ${bars.length}`;
        }
      }
    }
  }
  return null;
}

const catalog = INDICATOR_CATALOG.map((item) => ({ id: item.id, kind: item.kind }));

describe.each([
  { name: 'daily bars', bars: makeBars(false) },
  { name: '5-minute bars', bars: makeBars(true) },
])('indicator values on $name do not change when later bars arrive', ({ bars }) => {
  it.each(catalog.filter((item) => !(item.kind in CHANGES_PAST_VALUES)))('$kind', ({ id }) => {
    expect(findChangedValue(bars, createIndicatorFromCatalogId(id) as OverlayIndicator)).toBeNull();
  });

  // An indicator that was repaired must leave the list, or a later fault would pass unseen.
  it.each(catalog.filter((item) => item.kind in CHANGES_PAST_VALUES))('$kind is a known exception', ({ id }) => {
    expect(findChangedValue(bars, createIndicatorFromCatalogId(id) as OverlayIndicator)).not.toBeNull();
  });
});

it('names only indicators that exist as exceptions', () => {
  const kinds = new Set<string>(catalog.map((item) => item.kind));
  expect(Object.keys(CHANGES_PAST_VALUES).filter((kind) => !kinds.has(kind))).toEqual([]);
});
