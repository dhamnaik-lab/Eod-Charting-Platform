import { performance } from 'node:perf_hooks';
import { ATR } from 'technicalindicators';
import { describe, expect, it, vi } from 'vitest';
import { drawOverlayZones } from '@/engine/Renderer';
import type { OHLCBar, ScaleX, ScaleY, Viewport } from '@/engine/types';
import type { RenderableZone } from '@/indicators/base';
import {
  computeWilderAtr,
  detectDisplacement,
  detectSwings,
  displacementDirections,
  extractSessionLevels,
  priorDayLevelsPerBar,
  pushActiveZone,
  simulateFvgZoneLifecycle,
  updateZones,
} from '@/indicators/ict/core';
import { ICT_MAX_ACTIVE_ZONES_PER_SIDE, type IctZone } from '@/indicators/ict/types';

function makeBar(index: number, open: number, high: number, low: number, close: number, date = '2026-01-05', extra: Partial<OHLCBar> = {}): OHLCBar {
  return {
    date,
    timestamp: index * 60_000,
    open,
    high,
    low,
    close,
    volume: 1000,
    ...extra,
  };
}

function makeWalkBars(count: number, intraday: boolean): OHLCBar[] {
  let seed = 1337;
  const rand = () => {
    seed = (Math.imul(seed, 1_664_525) + 1_013_904_223) >>> 0;
    return seed / 4_294_967_296;
  };
  let price = 1000;
  return Array.from({ length: count }, (_, i) => {
    const day = Math.floor(i / 75);
    const ts = intraday
      ? Date.UTC(2026, 0, 5 + day, 3, 45) + (i % 75) * 300_000
      : Date.UTC(2025, 0, 1 + i);
    const iso = new Date(ts).toISOString();
    const open = price;
    const close = Math.max(50, open + (rand() - 0.49) * (intraday ? 8 : 25));
    const high = Math.max(open, close) + rand() * (intraday ? 4 : 10);
    const low = Math.min(open, close) - rand() * (intraday ? 4 : 10);
    price = close;
    return {
      date: intraday ? iso.slice(0, 19) : iso.slice(0, 10),
      timestamp: ts,
      open,
      high,
      low,
      close,
      volume: 10_000 + Math.floor(rand() * 5_000),
      ...(intraday ? { dayKey: Math.floor(ts / 86_400_000), sessionKey: 555 } : {}),
    };
  });
}

describe('ICT-0B causal core', () => {
  it('detectSwings confirms strictly at pivotIndex + rightLen, resolves ties to earliest bar, and skips flat ranges', () => {
    const flat = Array.from({ length: 12 }, (_, i) => makeBar(i, 100, 100, 100, 100));
    expect(detectSwings(flat, 2, 2)).toEqual([]);

    // Tie peak at indices 2 and 3 (high = 120) with leftLen=2, rightLen=2:
    // index 2 must win and confirm at index 4; index 3 must NOT emit a second pivot.
    const highs = [100, 110, 120, 120, 112, 105, 100, 108, 102, 100];
    const bars = highs.map((h, i) => makeBar(i, h - 2, h, h - 5, h - 1));
    const pivots = detectSwings(bars, 2, 2).filter((p) => p.kind === 'high');
    expect(pivots).toEqual([
      { kind: 'high', pivotIndex: 2, confirmIndex: 4, price: 120 },
      { kind: 'high', pivotIndex: 7, confirmIndex: 9, price: 108 },
    ]);

    // Prefix-cut invariance on daily and 5m bars
    for (const intraday of [false, true]) {
      const series = makeWalkBars(180, intraday);
      const full = detectSwings(series, 5, 2);
      for (const cut of [40, 75, 113, 150, 179]) {
        const prefix = detectSwings(series.slice(0, cut), 5, 2);
        expect(prefix).toEqual(full.filter((p) => p.confirmIndex < cut));
      }
    }
  });

  it('computeWilderAtr matches technicalindicators ATR within 1e-9 and starts at index period', () => {
    const bars = makeWalkBars(120, false);
    const ours = computeWilderAtr(bars, 14);
    const theirs = ATR.calculate({
      high: bars.map((b) => b.high),
      low: bars.map((b) => b.low),
      close: bars.map((b) => b.close),
      period: 14,
    });
    for (let i = 0; i < 14; i += 1) expect(ours[i]).toBeNull();
    expect(ours[14]).not.toBeNull();
    for (let i = 0; i < theirs.length; i += 1) {
      const a = ours[i + 14]!;
      const b = theirs[i]!;
      expect(Math.abs(a - b)).toBeLessThanOrEqual(1e-9 * Math.max(1, Math.abs(a), Math.abs(b)));
    }
  });

  it('detectDisplacement handles thresholds, zero-range bars, and null ATR warmup', () => {
    const bars = [
      makeBar(0, 100, 100, 100, 100), // null ATR
      makeBar(1, 100, 100, 100, 100), // zero range & body
      makeBar(2, 100, 115, 99, 114), // bullish: body=14, range=16, ratio=0.875 >= 0.65, 14 >= 12
      makeBar(3, 114, 115, 99, 100), // bearish: body=14, range=16
      makeBar(4, 100, 120, 80, 113), // body=13 >= 12 but ratio=0.325 < 0.65 -> rejected
    ];
    const atr: Array<number | null> = [null, 10, 10, 10, 10];
    const events = detectDisplacement(bars, atr, 1.2, 0.65);
    expect(events.map((e) => [e.index, e.direction])).toEqual([
      [2, 1],
      [3, -1],
    ]);
    expect(displacementDirections(bars, atr, 1.2, 0.65)).toEqual([0, 0, 1, -1, 0]);
  });

  it('extractSessionLevels respects olderBarsNotLoaded and daily date boundaries', () => {
    const daily = [
      makeBar(0, 100, 110, 95, 105, '2026-01-01'),
      makeBar(1, 105, 120, 101, 118, '2026-01-02'),
      makeBar(2, 118, 122, 112, 115, '2026-01-03'),
    ];
    const dailyPdl = priorDayLevelsPerBar(daily);
    expect(dailyPdl.high).toEqual([null, 110, 120]);
    expect(dailyPdl.low).toEqual([null, 95, 101]);
    expect(dailyPdl.close).toEqual([null, 105, 118]);

    // Intraday where day 1 is marked olderBarsNotLoaded: day 2 must NOT inherit incomplete day 1.
    const intraday = [
      makeBar(0, 100, 105, 98, 102, '2026-01-05T03:45:00', { dayKey: 20458, sessionKey: 555, olderBarsNotLoaded: true }),
      makeBar(1, 102, 108, 101, 106, '2026-01-05T03:50:00', { dayKey: 20458, sessionKey: 555 }),
      makeBar(2, 106, 112, 104, 110, '2026-01-06T03:45:00', { dayKey: 20459, sessionKey: 555 }),
      makeBar(3, 110, 115, 109, 114, '2026-01-06T03:50:00', { dayKey: 20459, sessionKey: 555 }),
      makeBar(4, 114, 116, 111, 113, '2026-01-07T03:45:00', { dayKey: 20460, sessionKey: 555 }),
    ];
    const levels = extractSessionLevels(intraday);
    expect(levels[0].complete).toBe(false);
    expect(levels[1].prevDayHigh).toBeNull();
    expect(levels[2].prevDayHigh).toBe(115);
    expect(levels[2].prevDayLow).toBe(104);
    expect(levels[2].prevDayClose).toBe(114);
  });

  it('updateZones handles close vs wick mitigation, inversion freezing endIndex, and 32-zone FIFO cap', () => {
    const mkZone = (id: string, dir: 1 | -1, start: number): IctZone => ({
      id,
      zoneType: 'FVG',
      direction: dir,
      startIndex: start,
      endIndex: start,
      top: 110,
      bottom: 100,
      midline: 105,
      state: 'active',
      mitigatedIndex: null,
      invertedIndex: null,
    });

    // Wick touch (low=109 <= top=110, close=111 > midline=105) mitigates in 'wick' mode, NOT 'close' mode
    const closeActive = [mkZone('z1', 1, 0)];
    expect(updateZones(closeActive, makeBar(1, 112, 113, 109, 111), 1, 'close')).toEqual([]);
    expect(closeActive[0].endIndex).toBe(1);
    const wickActive = [mkZone('z1', 1, 0)];
    const wickDone = updateZones(wickActive, makeBar(1, 112, 113, 109, 111), 1, 'wick');
    expect(wickDone[0]).toMatchObject({ state: 'mitigated', endIndex: 1, mitigatedIndex: 1 });
    expect(wickActive).toEqual([]);

    // Close below bottom inverts bullish zone and freezes endIndex
    const invActive = [mkZone('z2', 1, 0)];
    const invDone = updateZones(invActive, makeBar(2, 104, 105, 97, 98), 2, 'close');
    expect(invDone[0]).toMatchObject({ state: 'inverted', endIndex: 2, invertedIndex: 2 });

    // 32-zone hard cap per side (FIFO eviction)
    const active: IctZone[] = [];
    const evicted: string[] = [];
    for (let i = 0; i < 40; i += 1) {
      const evBull = pushActiveZone(active, mkZone(`bull-${i}`, 1, i), ICT_MAX_ACTIVE_ZONES_PER_SIDE);
      if (evBull) evicted.push(evBull.id);
      pushActiveZone(active, mkZone(`bear-${i}`, -1, i), ICT_MAX_ACTIVE_ZONES_PER_SIDE);
    }
    expect(active.filter((z) => z.direction === 1)).toHaveLength(32);
    expect(active.filter((z) => z.direction === -1)).toHaveLength(32);
    expect(evicted).toEqual(Array.from({ length: 8 }, (_, i) => `bull-${i}`));

    // simulateFvgZoneLifecycle keeps confirmation-bar causality
    const walk = makeWalkBars(100, false);
    const atr = computeWilderAtr(walk, 14);
    const zones = simulateFvgZoneLifecycle(walk, atr, 0.25, 'close', 32);
    for (const z of zones) {
      expect(z.startIndex).toBeGreaterThanOrEqual(2);
      expect(z.endIndex).toBeGreaterThanOrEqual(z.startIndex);
    }
  });
});

describe('drawOverlayZones renderer', () => {
  function createMockCtx() {
    return {
      save: vi.fn(),
      restore: vi.fn(),
      beginPath: vi.fn(),
      rect: vi.fn(),
      clip: vi.fn(),
      fillRect: vi.fn(),
      strokeRect: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      stroke: vi.fn(),
      fill: vi.fn(),
      closePath: vi.fn(),
      arcTo: vi.fn(),
      quadraticCurveTo: vi.fn(),
      setLineDash: vi.fn(),
      measureText: vi.fn((text: string) => ({ width: text.length * 6 })),
      fillText: vi.fn(),
      fillStyle: '',
      strokeStyle: '',
      lineWidth: 1,
      font: '',
      textAlign: 'left',
      textBaseline: 'top',
    } as unknown as CanvasRenderingContext2D;
  }

  it('culls out-of-viewport zones, draws visible box primitives, and handles 32 zones over 10k bars quickly', () => {
    const ctx = createMockCtx();
    const viewport: Viewport = { startIndex: 9_800, endIndex: 10_000 };
    const scaleX: ScaleX = {
      barWidth: 4,
      barGap: 0,
      bodyWidth: 3,
      toPixel: (index: number) => (index - viewport.startIndex) * 4,
      toIndex: (x: number) => viewport.startIndex + x / 4,
    };
    const scaleY: ScaleY = {
      min: 90,
      max: 130,
      toPixel: (price: number) => 400 - ((price - 90) / 40) * 400,
      toPrice: (y: number) => 90 + ((400 - y) / 400) * 40,
    };

    const offscreen: RenderableZone = {
      id: 'off',
      startIndex: 10,
      endIndex: 50,
      top: 110,
      bottom: 105,
      fillColor: 'rgba(0,255,0,0.2)',
      borderColor: '#00aa00',
      midlinePrice: 107.5,
      label: 'FVG',
      state: 'mitigated',
    };
    const visible: RenderableZone = {
      id: 'vis',
      startIndex: 9_850,
      endIndex: 9_950,
      top: 115,
      bottom: 105,
      fillColor: 'rgba(38,166,154,0.2)',
      borderColor: '#26a69a',
      midlinePrice: 110,
      midlineColor: '#26a69a',
      label: 'FVG',
      state: 'active',
    };

    drawOverlayZones(ctx, [offscreen, visible], viewport, scaleX, scaleY, 800, 400);
    // Only 1 zone fillRect + 1 label pill (no offscreen draw)
    expect(ctx.fillRect).toHaveBeenCalledTimes(1);
    expect(ctx.strokeRect).toHaveBeenCalledTimes(1);
    expect(ctx.setLineDash).toHaveBeenCalledWith([4, 3]);
    expect(ctx.setLineDash).toHaveBeenCalledWith([]);
    expect(ctx.fillText).toHaveBeenCalledWith('FVG', expect.any(Number), expect.any(Number));

    // Perf smoke: 32 overlapping zones across a 10,000-bar chart viewport
    const benchZones: RenderableZone[] = Array.from({ length: 32 }, (_, i) => ({
      id: `bench-${i}`,
      startIndex: Math.max(0, 9_500 + i * 5),
      endIndex: 9_999,
      top: 102 + (i % 20),
      bottom: 98 + (i % 20),
      fillColor: 'rgba(93,175,255,0.12)',
      borderColor: '#5dafff',
      midlinePrice: 100 + (i % 20),
      label: 'FVG',
      state: 'active',
    }));
    const t0 = performance.now();
    for (let frame = 0; frame < 60; frame += 1) {
      drawOverlayZones(ctx, benchZones, viewport, scaleX, scaleY, 800, 400);
    }
    const elapsedMs = performance.now() - t0;
    expect(elapsedMs).toBeLessThan(500);
  });
});
