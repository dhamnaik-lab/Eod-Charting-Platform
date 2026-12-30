import { describe, expect, it } from 'vitest';
import type { OHLCBar, OverlayIndicator } from '@/engine/types';
import { formulaExpression } from '@/features/backtester/strategyFormula';
import { INDICATOR_CATALOG, createIndicatorFromCatalogId, getIndicatorSubcategory } from '@/indicators/catalog';
import { computeModel2022Series } from '@/indicators/ict/models/ict-2022';
import { computeMmxmSeries } from '@/indicators/ict/models/mmxm';
import { computeOteSeries } from '@/indicators/ict/models/ote';
import { computePo3Series } from '@/indicators/ict/models/power-of-three';
import { computeTurtleSoupSeries } from '@/indicators/ict/models/turtle-soup';
import { computeUnicornSeries } from '@/indicators/ict/models/unicorn';
import { buildRenderableIndicators } from '@/indicators/registry';

const ICT_PHASE3_IDS = [
  'ict_model_2022',
  'ict_turtle_soup',
  'ict_power_of_three',
  'ict_ote',
  'ict_unicorn',
  'ict_mmbm',
  'ict_mmsm',
] as const;

function makeBars(count: number, intraday: boolean, barsPerDay = 75): OHLCBar[] {
  let seed = 20261232;
  const rand = () => {
    seed = (Math.imul(seed, 1_664_525) + 1_013_904_223) >>> 0;
    return seed / 4_294_967_296;
  };
  let close = 250;
  return Array.from({ length: count }, (_, i) => {
    const day = Math.floor(i / barsPerDay);
    const ts = intraday
      ? Date.UTC(2026, 0, 5 + day, 3, 45) + (i % barsPerDay) * 300_000
      : Date.UTC(2025, 0, 1 + i);
    const iso = new Date(ts).toISOString();
    const open = close;
    const jump = i % 17 === 0 ? 18 : i % 23 === 0 ? -18 : (rand() - 0.49) * 8;
    close = Math.max(50, open + jump);
    return {
      date: intraday ? iso.slice(0, 19) : iso.slice(0, 10),
      timestamp: ts,
      open,
      high: Math.max(open, close) + rand() * 3.5,
      low: Math.min(open, close) - rand() * 3.5,
      close,
      volume: 10_000 + (i % 13) * 1_000,
      ...(intraday ? { dayKey: Math.floor(ts / 86_400_000), sessionKey: 555 } : {}),
    };
  });
}

function bar(i: number, open: number, high: number, low: number, close: number, extra: Partial<OHLCBar> = {}): OHLCBar {
  return {
    date: `2026-01-${String((i % 28) + 1).padStart(2, '0')}`,
    timestamp: (i + 1) * 86_400_000,
    open,
    high,
    low,
    close,
    volume: 1000,
    ...extra,
  };
}

function flatWarmup(count: number, price = 100): OHLCBar[] {
  return Array.from({ length: count }, (_, i) => bar(i, price, price + 1, price - 1, price));
}

describe('Phase ICT-3 flagship execution models', () => {
  it('registers all 7 ICT-3 models under strategies without touching legacy ORDER_BLOCKS/FVG', () => {
    const byId = new Map(INDICATOR_CATALOG.map((item) => [item.id, item]));
    for (const id of ICT_PHASE3_IDS) {
      const item = byId.get(id);
      expect(item, id).toBeDefined();
      expect(getIndicatorSubcategory(item!.kind, item!.placement), id).toBe('strategies');
    }
    expect(byId.has('order_blocks')).toBe(true);
    expect(byId.has('fvg')).toBe(true);
  });

  it('builds every ICT-3 overlay cleanly on daily and 5m intraday bars with 70.5% sweet spot on ICT_OTE', () => {
    for (const intraday of [false, true]) {
      const bars = makeBars(340, intraday);
      const indicators = ICT_PHASE3_IDS.map((id) => createIndicatorFromCatalogId(id) as OverlayIndicator);
      const bundle = buildRenderableIndicators(bars, indicators);
      expect(bundle.diagnostics ?? []).toEqual([]);
      expect(bundle.overlays).toHaveLength(ICT_PHASE3_IDS.length);

      for (const overlay of bundle.overlays) {
        for (const z of overlay.zones ?? []) {
          expect(z.endIndex).toBeGreaterThanOrEqual(z.startIndex);
          expect(z.top).toBeGreaterThanOrEqual(z.bottom);
        }
      }

      const oteOverlay = bundle.overlays.find((o) => o.indicator.kind === 'ICT_OTE');
      for (const z of oteOverlay?.zones ?? []) {
        expect(z.midlinePrice).toBeDefined();
        expect(z.midlineColor).toBeTruthy();
      }
    }
  });

  it('Turtle Soup fires on reclaim within maxBars and ignores reclaim after maxBars', () => {
    const base = Array.from({ length: 6 }, (_, i) => bar(i, 100, 105, 95, 100));
    const within = [
      ...base,
      bar(6, 98, 99, 93, 94), // sweeps below 95, closes below (age 1)
      bar(7, 94, 97, 93.5, 96), // reclaims > 95 (age 2 <= 2) -> fires +1
    ];
    expect(computeTurtleSoupSeries(within, 5, 2).signal[7]).toBe(1);

    const tooLate = [
      ...base,
      bar(6, 98, 99, 93, 94), // age 1
      bar(7, 94, 94.8, 92, 93.5), // age 2 expires pending (new low is 93)
      bar(8, 93.5, 96, 93.2, 95.8), // close > 95, but pending swept level expired on bar 7
    ];
    expect(computeTurtleSoupSeries(tooLate, 5, 2).signal[8]).toBe(0);
  });

  it('Power of Three handles NSE-style intraday, MCX-style extended intraday, incomplete leading day, and daily tight-range fallback', () => {
    // NSE-style 5m intraday (dayKey=100 complete): accum 3 bars [98, 102], sweep low 97, reclaim bull bar
    const nseBars: OHLCBar[] = [
      bar(0, 100, 101, 99, 100, { dayKey: 100, date: '2026-01-05T03:45:00' }),
      bar(1, 100, 102, 98, 101, { dayKey: 100, date: '2026-01-05T03:50:00' }),
      bar(2, 101, 101.5, 98.5, 100, { dayKey: 100, date: '2026-01-05T03:55:00' }), // accum zone [98, 102]
      bar(3, 100, 100.5, 96.5, 99.5, { dayKey: 100, date: '2026-01-05T04:00:00' }), // sweeps < 98, bear close
      bar(4, 99.5, 103, 99, 102.5, { dayKey: 100, date: '2026-01-05T04:05:00' }), // bull reclaim > 98 -> +1
    ];
    const nseRes = computePo3Series(nseBars, 3);
    expect(nseRes.signal).toEqual([0, 0, 0, 0, 1]);
    expect(nseRes.zones.some((z) => z.startIndex === 2 && z.bottom === 98 && z.top === 102)).toBe(true);

    // Incomplete leading day skipped
    const incompleteBars = nseBars.map((b, idx) => (idx === 0 ? { ...b, olderBarsNotLoaded: true } : b));
    expect(computePo3Series(incompleteBars, 3).signal.every((v) => v === 0)).toBe(true);

    // MCX-style longer session runs cleanly across 180 5m bars/day
    const mcxBars = makeBars(360, true, 180);
    const mcxRes = computePo3Series(mcxBars, 6);
    expect(mcxRes.signal.length).toBe(360);
    expect(mcxRes.zones.length).toBeGreaterThanOrEqual(2);

    // Daily tight consolidation fallback
    const dailyBars = flatWarmup(16, 100); // ATR(14) = 2.0; win range = 2.0 <= 6.0
    dailyBars.push(bar(16, 99.5, 101.5, 97.5, 101)); // sweeps < 99, closes > 99 & bull -> +1
    expect(computePo3Series(dailyBars, 4).signal[16]).toBe(1);
  });

  it('ICT 2022, OTE, Unicorn, and MMBM/MMSM run deterministically without diagnostics', () => {
    const bars = makeBars(450, false);
    const m2022 = computeModel2022Series(bars, 3, 2, 1.0);
    const ote = computeOteSeries(bars, 3, 2, 0.62, 0.79);
    const uni = computeUnicornSeries(bars, 3, 2, 1.0);
    const mmxm = computeMmxmSeries(bars, 3, 2, 4);

    // Basic finite/domain checks + deterministic re-run identity
    expect(m2022.signal).toEqual(computeModel2022Series(bars, 3, 2, 1.0).signal);
    expect(ote.signal).toEqual(computeOteSeries(bars, 3, 2, 0.62, 0.79).signal);
    expect(uni.signal).toEqual(computeUnicornSeries(bars, 3, 2, 1.0).signal);
    expect(mmxm.mmbm).toEqual(computeMmxmSeries(bars, 3, 2, 4).mmbm);
    expect(mmxm.mmsm).toEqual(computeMmxmSeries(bars, 3, 2, 4).mmsm);
    expect(ote.zones.length).toBeGreaterThan(0);
    expect(mmxm.htfEq.some((v) => v !== null)).toBe(true);

    // Deterministic OTE check: bull displacement BOS creates 62-79% zone and 70.5% midline
    const oteBars = flatWarmup(15, 100);
    oteBars.push(bar(15, 100, 101, 98, 99)); // SL candidate 98
    oteBars.push(bar(16, 99, 104, 99, 103)); // SH candidate 104
    oteBars.push(bar(17, 103, 103, 99.5, 100));
    oteBars.push(bar(18, 100, 102, 99, 100.5)); // confirm SL 98 & SH 104 at bar 18
    oteBars.push(bar(19, 100.5, 108, 100, 107.5)); // disp bull break > 104 -> OTE anchored [98, 108], span=10 -> [100.1, 101.8], mid=100.95
    oteBars.push(bar(20, 101.5, 103, 100.5, 102.5)); // pullback into [100.1, 101.8] bull close -> +1
    const oteDet = computeOteSeries(oteBars, 2, 2, 0.62, 0.79);
    expect(oteDet.zones.some((z) => z.startIndex === 19 && z.direction === 1)).toBe(true);
    const z19 = oteDet.zones.find((z) => z.startIndex === 19)!;
    expect(z19.bottom).toBeCloseTo(100.1, 9);
    expect(z19.top).toBeCloseTo(101.8, 9);
    expect(z19.midline).toBeCloseTo(100.95, 9);
    expect(oteDet.signal[20]).toBe(1);
  });

  it('compiles Phase ICT-3 Backtester formula compositions cleanly', () => {
    const res = formulaExpression(
      'BUY = ict_2022_signal(5, 2, 1.2) == 1 or ict_unicorn_signal(5, 2, 1.2) == 1 or ict_ote_signal(5, 2, 0.62, 0.79) == 1',
      'BUY',
    );
    expect(res.refusal).toBeNull();
    expect(res.expression).not.toBeNull();
  });
});
