import { describe, expect, it } from 'vitest';
import type { OHLCBar, OverlayIndicator } from '@/engine/types';
import { formulaExpression } from '@/features/backtester/strategyFormula';
import { INDICATOR_CATALOG, createIndicatorFromCatalogId } from '@/indicators/catalog';
import { computeCisdSeries } from '@/indicators/ict/market-structure';
import { computeDailyBiasSeries, computeDolSeries, computePremiumDiscountSeries } from '@/indicators/ict/range-pricing';
import { buildRenderableIndicators } from '@/indicators/registry';

const ICT_PHASE1_IDS = [
  'ict_market_structure',
  'ict_bos',
  'ict_choch',
  'ict_mss',
  'ict_cisd',
  'ict_displacement',
  'ict_liquidity',
  'ict_liquidity_sweep',
  'ict_liquidity_run',
  'ict_premium_discount',
  'ict_ipda',
  'ict_daily_bias',
  'ict_dol',
] as const;

function makeBars(count: number, intraday: boolean): OHLCBar[] {
  let seed = 20261230;
  const rand = () => {
    seed = (Math.imul(seed, 1_664_525) + 1_013_904_223) >>> 0;
    return seed / 4_294_967_296;
  };
  let close = 250;
  return Array.from({ length: count }, (_, i) => {
    const day = Math.floor(i / 75);
    const ts = intraday
      ? Date.UTC(2026, 0, 5 + day, 3, 45) + (i % 75) * 300_000
      : Date.UTC(2025, 0, 1 + i);
    const iso = new Date(ts).toISOString();
    const open = close;
    const jump = i % 19 === 0 ? 14 : i % 23 === 0 ? -14 : (rand() - 0.49) * 8;
    close = Math.max(50, open + jump);
    return {
      date: intraday ? iso.slice(0, 19) : iso.slice(0, 10),
      timestamp: ts,
      open,
      high: Math.max(open, close) + rand() * 3,
      low: Math.min(open, close) - rand() * 3,
      close,
      volume: 10_000 + (i % 13) * 1_000,
      ...(intraday ? { dayKey: Math.floor(ts / 86_400_000), sessionKey: 555 } : {}),
    };
  });
}

describe('Phase ICT-1 indicators and formulas', () => {
  it('registers all 13 ICT-1 indicators under smart_money_patterns without touching legacy ORDER_BLOCKS/FVG', () => {
    const ids = new Set(INDICATOR_CATALOG.map((item) => item.id));
    for (const id of ICT_PHASE1_IDS) {
      expect(ids.has(id), id).toBe(true);
    }
    expect(ids.has('order_blocks')).toBe(true);
    expect(ids.has('fvg')).toBe(true);
  });

  it('builds every ICT-1 overlay cleanly on daily and 5m intraday bars', () => {
    for (const intraday of [false, true]) {
      const bars = makeBars(260, intraday);
      const indicators = ICT_PHASE1_IDS.map((id) => createIndicatorFromCatalogId(id) as OverlayIndicator);
      const bundle = buildRenderableIndicators(bars, indicators);
      expect(bundle.diagnostics ?? []).toEqual([]);
      expect(bundle.overlays).toHaveLength(ICT_PHASE1_IDS.length);

      const pdOverlay = bundle.overlays.find((o) => o.indicator.kind === 'ICT_PREMIUM_DISCOUNT');
      expect(pdOverlay?.zones?.length ?? 0).toBeGreaterThan(0);
      for (const z of pdOverlay?.zones ?? []) {
        expect(z.endIndex).toBeGreaterThanOrEqual(z.startIndex);
        expect(z.top).toBeGreaterThanOrEqual(z.bottom);
      }
    }
  });

  it('detects CISD flip strictly on closing bar after a consecutive opposing run', () => {
    const bars: OHLCBar[] = [
      { date: '2026-01-01', timestamp: 1, open: 110, high: 111, low: 104, close: 105, volume: 100 },
      { date: '2026-01-02', timestamp: 2, open: 105, high: 106, low: 99, close: 100, volume: 100 }, // 2nd bear -> activeBearRunOpen = 110
      { date: '2026-01-03', timestamp: 3, open: 100, high: 108, low: 99, close: 107, volume: 100 }, // below 110 -> no CISD
      { date: '2026-01-04', timestamp: 4, open: 107, high: 113, low: 106, close: 112, volume: 100 }, // closes > 110 -> CISD +1
    ];
    const res = computeCisdSeries(bars, 2);
    expect(res.cisd).toEqual([0, 0, 0, 1]);
  });

  it('computes Daily Bias, Premium/Discount, and DOL causally without lookahead', () => {
    const bars = makeBars(240, true);
    const bias = computeDailyBiasSeries(bars);
    // Day 0 has zero completed prior days -> bias must be 0 on bars 0..74
    expect(bias.slice(0, 75).every((b) => b === 0)).toBe(true);
    const pd = computePremiumDiscountSeries(bars, 5, 2);
    const dol = computeDolSeries(bars, 5, 2);
    expect(pd.eq.some((v) => v !== null)).toBe(true);
    expect(dol.some((v) => v !== null)).toBe(true);
  });

  it('compiles Phase ICT-1 Backtester formula compositions cleanly', () => {
    const res = formulaExpression(
      'BUY = ict_mss(5, 2, 1.2) == 1 and close < ict_eq(5, 2) and ict_daily_bias() >= 0',
      'BUY',
    );
    expect(res.refusal).toBeNull();
    expect(res.expression).not.toBeNull();
  });
});
