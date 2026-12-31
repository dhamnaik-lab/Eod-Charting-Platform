import { describe, expect, it } from 'vitest';
import type { OHLCBar, OverlayIndicator } from '@/engine/types';
import { formulaExpression } from '@/features/backtester/strategyFormula';
import { INDICATOR_CATALOG, createIndicatorFromCatalogId } from '@/indicators/catalog';
import { computeBlockSuite, computeRejectionBlockSeries } from '@/indicators/ict/blocks';
import {
  computeImbalanceSuite,
  computeLiquidityVoidSeries,
  computeVolumeImbalanceSeries,
} from '@/indicators/ict/imbalances';
import { buildRenderableIndicators } from '@/indicators/registry';

const ICT_PHASE2_IDS = [
  'ict_fvg',
  'ict_ifvg',
  'ict_bpr',
  'ict_volume_imbalance',
  'ict_liquidity_void',
  'ict_order_block',
  'ict_breaker_block',
  'ict_mitigation_block',
  'ict_rejection_block',
] as const;

function makeBars(count: number, intraday: boolean): OHLCBar[] {
  let seed = 20261231;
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
    const jump = i % 17 === 0 ? 16 : i % 21 === 0 ? -16 : (rand() - 0.49) * 8;
    close = Math.max(50, open + jump);
    return {
      date: intraday ? iso.slice(0, 19) : iso.slice(0, 10),
      timestamp: ts,
      open,
      high: Math.max(open, close) + rand() * 3,
      low: Math.min(open, close) - rand() * 3,
      close,
      volume: 10_000 + (i % 11) * 1_000,
      ...(intraday ? { dayKey: Math.floor(ts / 86_400_000), sessionKey: 555 } : {}),
    };
  });
}

function bar(i: number, open: number, high: number, low: number, close: number): OHLCBar {
  return {
    date: `2026-01-${String((i % 28) + 1).padStart(2, '0')}`,
    timestamp: (i + 1) * 86_400_000,
    open,
    high,
    low,
    close,
    volume: 1000,
  };
}

function flatWarmup(count: number, price = 100): OHLCBar[] {
  return Array.from({ length: count }, (_, i) => bar(i, price, price + 1, price - 1, price));
}

describe('Phase ICT-2 indicators and formulas', () => {
  it('registers all 9 ICT-2 indicators under smart_money_patterns without touching legacy ORDER_BLOCKS/FVG', () => {
    const ids = new Set(INDICATOR_CATALOG.map((item) => item.id));
    for (const id of ICT_PHASE2_IDS) {
      expect(ids.has(id), id).toBe(true);
    }
    expect(ids.has('order_blocks')).toBe(true);
    expect(ids.has('fvg')).toBe(true);
  });

  it('builds every ICT-2 overlay cleanly on daily and 5m intraday bars with CE midlines on ICT_FVG', () => {
    for (const intraday of [false, true]) {
      const bars = makeBars(300, intraday);
      const indicators = ICT_PHASE2_IDS.map((id) => createIndicatorFromCatalogId(id) as OverlayIndicator);
      const bundle = buildRenderableIndicators(bars, indicators);
      expect(bundle.diagnostics ?? []).toEqual([]);
      expect(bundle.overlays).toHaveLength(ICT_PHASE2_IDS.length);

      for (const overlay of bundle.overlays) {
        for (const z of overlay.zones ?? []) {
          expect(z.endIndex).toBeGreaterThanOrEqual(z.startIndex);
          expect(z.top).toBeGreaterThanOrEqual(z.bottom);
        }
      }

      const fvgOverlay = bundle.overlays.find((o) => o.indicator.kind === 'ICT_FVG');
      expect(fvgOverlay?.zones?.length ?? 0).toBeGreaterThan(0);
      for (const z of fvgOverlay?.zones ?? []) {
        expect(z.midlinePrice).toBeCloseTo((z.top + z.bottom) * 0.5, 9);
        expect(z.midlineColor).toBeTruthy();
      }
    }
  });

  it('detects FVG + CE midline, IFVG flip on close-through, and BPR overlap causally', () => {
    const bars = flatWarmup(16, 100);
    // Bar 16: bullish FVG vs bar 14 (high=101); low=109 -> [101, 109], CE=105
    bars.push(bar(16, 110, 114, 109, 113));
    // Bar 17: retest of bull FVG (low=107 <= 109, close=111 >= 101 and > CE 105 so it stays active)
    bars.push(bar(17, 112, 113, 107, 111));
    // Bar 18: bear FVG vs bar 16 (low=109); high=107 -> [107, 109] overlapping still-active bull FVG [101, 109] => BPR [107, 109]
    bars.push(bar(18, 106, 107, 105.5, 106.5));
    // Bar 19: retest of bear BPR [107, 109] (high=108 >= 107, close=106.5 <= 109)
    bars.push(bar(19, 106, 108, 105.5, 106.5));
    // Bar 20: close below bull FVG bottom (99 < 101) -> inverts bull FVG into bear IFVG
    bars.push(bar(20, 105, 106, 98, 99));

    const suite = computeImbalanceSuite(bars, 0.25, 50, 'close');
    expect(suite.fvgDir[16]).toBe(1);
    expect(suite.fvgCe[16]).toBeCloseTo(105, 9);
    expect(suite.fvgRetest[17]).toBe(1);
    expect(suite.fvgZones.some((z) => z.startIndex === 16 && z.bottom === 101 && z.top === 109)).toBe(true);
    expect(suite.bprDir[18]).toBe(-1);
    expect(suite.bprZones.some((z) => z.startIndex === 18 && z.bottom === 107 && z.top === 109)).toBe(true);
    expect(suite.bprRetest[19]).toBe(-1);
    expect(suite.ifvgDir[20]).toBe(-1);
    expect(suite.ifvgZones.some((z) => z.startIndex === 20 && z.direction === -1)).toBe(true);
  });

  it('detects Volume Imbalance only when bodies gap while wicks overlap', () => {
    const bars = [
      bar(0, 100, 106, 99, 102), // body [100, 102], high=106
      bar(1, 105, 110, 104, 108), // body [105, 108], low=104 <= 106 => bull VI [102, 105]
      bar(2, 115, 120, 114, 118), // body [115, 118], low=114 > 110 => full gap, NOT VI
      bar(3, 112, 116, 109, 110), // body [110, 112], high=116 >= 114 => bear VI [112, 115]
    ];
    const vi = computeVolumeImbalanceSeries(bars);
    expect(vi.volImb).toEqual([0, 1, 0, -1]);
    expect(vi.zones.map((z) => [z.startIndex, z.direction, z.bottom, z.top])).toEqual([
      [1, 1, 102, 105],
      [3, -1, 112, 115],
    ]);
  });

  it('detects Liquidity Void strictly when consecutive impulse streak hits minBars', () => {
    const bars = flatWarmup(15, 100);
    // Wilder ATR at bar 14 is 2.0; 1.2 * ATR = 2.4
    bars.push(bar(15, 100, 106, 99.5, 105)); // streak 1
    bars.push(bar(16, 105, 111, 104.5, 110)); // streak 2
    bars.push(bar(17, 110, 116, 109.5, 115)); // streak 3 -> emits void at bar 17
    bars.push(bar(18, 115, 122, 114.5, 121)); // streak 4 -> signal stays +1, no duplicate zone
    const lv = computeLiquidityVoidSeries(bars, 1.2, 3, 'close');
    expect(lv.liqVoid.slice(15)).toEqual([0, 0, 1, 1]);
    expect(lv.zones.filter((z) => z.zoneType === 'VOID')).toHaveLength(1);
    expect(lv.zones[0]?.startIndex).toBe(17);
  });

  it('classifies failed Order Blocks as Breaker (after sweep) vs Mitigation (no sweep)', () => {
    // 1. Mitigation Block: OB created on displacement break, then fails with displacement WITHOUT prior BSL sweep
    const mitBars = flatWarmup(15, 100);
    mitBars.push(bar(15, 100, 101, 99, 100));
    mitBars.push(bar(16, 100, 104, 99, 103)); // swing high candidate (104)
    mitBars.push(bar(17, 103, 103, 100, 101));
    mitBars.push(bar(18, 101, 102, 99, 99.5)); // confirm swing high 104 at bar 18 (rightLen=2), also opposing bear candle
    mitBars.push(bar(19, 99.5, 107, 99, 106.5)); // disp bull break > 104 -> emits bull OB [99, 102] at bar 19
    // Bar 20: fails below OB bottom 99 with bearish displacement, NO BSL sweep at/after bar 19
    mitBars.push(bar(20, 106, 106.2, 94, 94.5));
    const mitSuite = computeBlockSuite(mitBars, 2, 2, 1.2, 'close');
    expect(mitSuite.obZones.some((z) => z.startIndex === 19 && z.direction === 1)).toBe(true);
    expect(mitSuite.mitigationZones.some((z) => z.startIndex === 20 && z.direction === -1)).toBe(true);
    expect(mitSuite.breakerZones).toHaveLength(0);

    // 2. Breaker Block: same OB setup, plus a confirmed swing high swept by bar 20 before displacement failure
    const brkBars = flatWarmup(15, 100);
    brkBars.push(bar(15, 100, 101, 99, 100));
    brkBars.push(bar(16, 100, 104, 99, 103)); // swing high 104
    brkBars.push(bar(17, 103, 103, 100, 101));
    brkBars.push(bar(18, 101, 102, 99, 99.5)); // confirm SH 104 at 18
    brkBars.push(bar(19, 99.5, 107, 99, 106.5)); // bull OB [99, 102] at 19
    brkBars.push(bar(20, 106.5, 112, 106, 107)); // swing high 112
    brkBars.push(bar(21, 107, 108, 105, 106));
    brkBars.push(bar(22, 106, 107, 104, 105)); // confirm SH 112 at 22
    brkBars.push(bar(23, 105, 113, 104, 106)); // BSL sweep above 112, close <= 112 (sweep = -1 at bar 23!)
    brkBars.push(bar(24, 106, 106.2, 93, 93.5)); // bear disp close < 99 -> Breaker Block at bar 24!
    const brkSuite = computeBlockSuite(brkBars, 2, 2, 1.2, 'close');
    expect(brkSuite.obZones.some((z) => z.startIndex === 19 && z.direction === 1)).toBe(true);
    expect(brkSuite.breakerZones.some((z) => z.startIndex === 24 && z.direction === -1)).toBe(true);
  });

  it('detects Rejection Block strictly on pivot confirmation bar with body-to-wick bounds', () => {
    const bars = [
      bar(0, 100, 102, 99, 101),
      bar(1, 101, 103, 100, 102),
      bar(2, 102, 112, 101, 104), // swing high 112, body [102, 104] (2), upper wick 8 >= 1.5*2
      bar(3, 104, 105, 102, 103),
      bar(4, 103, 104, 101, 102), // confirmIndex = 4 -> emits RB [104, 112]
      bar(5, 102, 106, 101, 103), // retests RB [104, 112] without inverting
    ];
    const rb = computeRejectionBlockSeries(bars, 2, 2, 1.5, 'close');
    expect(rb.zones).toHaveLength(1);
    expect(rb.zones[0]).toMatchObject({
      startIndex: 4,
      direction: -1,
      bottom: 104,
      top: 112,
    });
    expect(rb.rejectionRetest[5]).toBe(-1);
  });

  it('compiles Phase ICT-2 Backtester formula compositions cleanly', () => {
    const res = formulaExpression(
      'BUY = ict_fvg_retest(0.25) == 1 and ict_ob_retest(5, 2, 1.2) == 1 and close >= ict_fvg_ce(0.25)',
      'BUY',
    );
    expect(res.refusal).toBeNull();
    expect(res.expression).not.toBeNull();
  });
});
