import { describe, expect, it } from 'vitest';
import type { ChartIndicator, OHLCBar, OverlayIndicator } from '@/engine/types';
import type { RenderableOverlay, RenderablePane } from '@/indicators/base';
import { INDICATOR_CATALOG, createIndicatorFromCatalogId } from '@/indicators/catalog';
import { buildRenderableIndicators } from '@/indicators/registry';
import { listOf } from '@/indicators/seriesValues';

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

function makePeerBars(primary: readonly OHLCBar[]): OHLCBar[] {
  return primary.map((bar, index) => {
    const shift = Math.sin(index * 0.37) * 10;
    const minLow = Math.max(1, bar.low + shift);
    const delta = minLow - bar.low;
    return {
      ...bar,
      open: bar.open + delta,
      high: bar.high + delta,
      low: bar.low + delta,
      close: bar.close + delta,
    };
  });
}

function build(
  bars: OHLCBar[],
  indicator: OverlayIndicator,
  compareSeriesMap?: Map<string, OHLCBar[]>,
): RenderableOverlay | RenderablePane {
  const bundle = buildRenderableIndicators(bars, [indicator], { compareSeriesMap });
  const [renderable] = [...bundle.overlays, ...bundle.panes];
  if (!renderable) throw new Error(`${indicator.kind} gave no output: ${JSON.stringify(bundle.diagnostics)}`);
  return renderable;
}

/** Everything the indicator says about each bar, as named series. */
function seriesOf(renderable: RenderableOverlay | RenderablePane, length: number): Series {
  const series: Series = new Map();
  for (const line of renderable.lines) {
    series.set(line.key, listOf(line.values));
    if (line.colorValues) series.set(`${line.key} colour`, line.colorValues);
  }
  if ('histogram' in renderable && renderable.histogram) {
    series.set(renderable.histogram.key, listOf(renderable.histogram.values));
    if (renderable.histogram.colorValues) series.set(`${renderable.histogram.key} colour`, renderable.histogram.colorValues);
  }
  if ('band' in renderable && renderable.band) {
    series.set('band upper', listOf(renderable.band.upper));
    series.set('band lower', listOf(renderable.band.lower));
  }
  if ('points' in renderable && renderable.points) series.set('points', listOf(renderable.points.values));
  if ('markers' in renderable && renderable.markers) {
    const labels: Array<string | null> = Array(length).fill(null);
    for (const marker of renderable.markers) {
      labels[marker.index] = [labels[marker.index], `${marker.key} ${marker.position}`].filter(Boolean).join(', ');
    }
    series.set('markers', labels);
  }
  if ('zones' in renderable && renderable.zones) {
    const createdBuckets: string[][] = Array.from({ length }, () => []);
    const endedBuckets: string[][] = Array.from({ length }, () => []);
    for (const zone of renderable.zones) {
      if (zone.startIndex >= 0 && zone.startIndex < length) {
        const mid = zone.midlinePrice !== undefined ? zone.midlinePrice.toFixed(9) : '';
        createdBuckets[zone.startIndex].push(`${zone.id}|${zone.top.toFixed(9)}|${zone.bottom.toFixed(9)}|${mid}`);
      }
      if (zone.state !== 'active' && zone.endIndex >= 0 && zone.endIndex < length) {
        endedBuckets[zone.endIndex].push(`${zone.id}|${zone.state}`);
      }
    }
    series.set(
      'zones created',
      createdBuckets.map((items) => (items.length ? items.sort().join(', ') : null)),
    );
    series.set(
      'zones ended',
      endedBuckets.map((items) => (items.length ? items.sort().join(', ') : null)),
    );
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
  const peer = indicator.kind === 'ICT_SMT_DIVERGENCE' ? makePeerBars(bars) : null;
  const fullPeerMap = peer ? new Map<string, OHLCBar[]>([['NSE:PEER', peer]]) : undefined;
  const whole = seriesOf(build(bars, indicator, fullPeerMap), bars.length);
  for (const cut of CUTS) {
    const cutPeerMap = peer ? new Map<string, OHLCBar[]>([['NSE:PEER', peer.slice(0, cut)]]) : undefined;
    const known = seriesOf(build(bars.slice(0, cut), indicator, cutPeerMap), cut);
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

it('emits a graceful unavailable diagnostic when ICT_SMT_DIVERGENCE has no compare symbol', () => {
  const bars = makeBars(false);
  const smt = createIndicatorFromCatalogId('ict_smt_divergence') as OverlayIndicator;
  const bundle = buildRenderableIndicators(bars, [smt]);
  expect(bundle.overlays).toEqual([]);
  expect(bundle.diagnostics).toHaveLength(1);
  expect(bundle.diagnostics![0]!.severity).toBe('unavailable');
  expect(bundle.diagnostics![0]!.message).toContain('compare symbol');
});

describe('zone prefix stability checks', () => {
  const dummyIndicator = createIndicatorFromCatalogId(catalog[0].id) as OverlayIndicator;
  const makeOverlay = (zones: NonNullable<RenderableOverlay['zones']>): RenderableOverlay => ({
    indicator: dummyIndicator,
    title: 'Zone Test',
    lines: [],
    zones,
  });

  function firstZoneMismatch(
    known: RenderableOverlay,
    whole: RenderableOverlay,
    cut: number,
    wholeLen: number,
  ): string | null {
    const sKnown = seriesOf(known, cut);
    const sWhole = seriesOf(whole, wholeLen);
    for (const name of ['zones created', 'zones ended']) {
      for (let i = cut - 1; i >= 0; i -= 1) {
        const before = sKnown.get(name)?.[i];
        const after = sWhole.get(name)?.[i];
        if (!isSame(before, after)) return `${name} at ${i}: ${before} vs ${after}`;
      }
    }
    return null;
  }

  it('accepts a causal zone active at cut and mitigated later', () => {
    const known = makeOverlay([
      { id: 'fvg-bull-10', startIndex: 10, endIndex: 19, top: 105, bottom: 100, midlinePrice: 102.5, fillColor: '#0f03', state: 'active' },
    ]);
    const whole = makeOverlay([
      { id: 'fvg-bull-10', startIndex: 10, endIndex: 25, top: 105, bottom: 100, midlinePrice: 102.5, fillColor: '#0f03', state: 'mitigated' },
    ]);
    expect(firstZoneMismatch(known, whole, 20, 40)).toBeNull();
  });

  it('catches retroactive zone creation, price change, and mitigation', () => {
    const empty = makeOverlay([]);
    const retroCreated = makeOverlay([
      { id: 'fvg-bull-10', startIndex: 10, endIndex: 39, top: 105, bottom: 100, fillColor: '#0f03', state: 'active' },
    ]);
    expect(firstZoneMismatch(empty, retroCreated, 20, 40)).toContain('zones created at 10');

    const known = makeOverlay([
      { id: 'fvg-bull-10', startIndex: 10, endIndex: 19, top: 105, bottom: 100, fillColor: '#0f03', state: 'active' },
    ]);
    const alteredBounds = makeOverlay([
      { id: 'fvg-bull-10', startIndex: 10, endIndex: 19, top: 106, bottom: 100, fillColor: '#0f03', state: 'active' },
    ]);
    expect(firstZoneMismatch(known, alteredBounds, 20, 40)).toContain('zones created at 10');

    const retroMitigated = makeOverlay([
      { id: 'fvg-bull-10', startIndex: 10, endIndex: 15, top: 105, bottom: 100, fillColor: '#0f03', state: 'mitigated' },
    ]);
    expect(firstZoneMismatch(known, retroMitigated, 20, 40)).toContain('zones ended at 15');
  });
});
