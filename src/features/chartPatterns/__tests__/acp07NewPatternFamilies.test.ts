import { describe, expect, it } from 'vitest';
import {
  chartPatternScannerDefinitions,
  runChartPatternScanner,
} from '@/features/chartPatterns';
import { detectDevelopingChartPatterns } from '@/features/chartPatterns/developingPatterns';
import { scoreChartPatternResult } from '@/features/chartPatterns/qualityScoring';
import { NATIVE_SUPPORTED_PATTERN_IDS } from '@/platform/nativeScanContract';
import type { EodBar } from '@/features/scanner/types';

function makeDate(index: number): string {
  return new Date(Date.UTC(2025, 0, 1 + index)).toISOString().slice(0, 10);
}

/**
 * Deterministic 52-bar VCP:
 * - Bars 0..14: prior uptrend from 70 -> 100 (+42.9%)
 * - Bars 15..26 (T1): contraction 100 -> 86 -> 100 (~14% depth, vol 160k)
 * - Bars 27..38 (T2): contraction 100 -> 91.5 -> 100 (~8.5% depth, vol 120k)
 * - Bars 39..50 (T3): tight contraction 100 -> 95.5 -> 99.2 (~4.5% depth, vol 75k)
 * - Bar 51: breakout bar (or developing bar when `breakout = false`)
 */
export function makeVcpBars(breakout = true): EodBar[] {
  const bars: EodBar[] = [];
  for (let i = 0; i < 52; i += 1) {
    let open: number;
    let high: number;
    let low: number;
    let close: number;
    let volume: number;
    if (i < 15) {
      close = 70 + (30 * i) / 14;
      open = close - 0.5;
      high = close + 0.6;
      low = close - 0.8;
      volume = 150_000;
    } else if (i < 27) {
      const t = (i - 15) / 11;
      close = 99 - 13 * Math.sin(Math.PI * t);
      open = close - 0.2;
      high = i === 15 || i === 26 ? 100 : close + 0.5;
      low = i === 21 ? 86 : close - 0.5;
      volume = 160_000;
    } else if (i < 39) {
      const t = (i - 27) / 11;
      close = 99 - 7.5 * Math.sin(Math.PI * t);
      open = close - 0.2;
      high = i === 27 || i === 38 ? 100 : close + 0.4;
      low = i === 33 ? 91.5 : close - 0.4;
      volume = 120_000;
    } else if (i < 51) {
      const t = (i - 39) / 11;
      close = 99.2 - 3.5 * Math.sin(Math.PI * t);
      open = close - 0.15;
      high = i === 50 ? 99.6 : close + 0.3;
      low = i === 45 ? 95.5 : close - 0.3;
      volume = 75_000;
    } else if (breakout) {
      open = 99.4;
      high = 104.5;
      low = 99.2;
      close = 103.8;
      volume = 280_000;
    } else {
      open = 98.8;
      high = 99.7;
      low = 98.4;
      close = 99.3;
      volume = 70_000;
    }
    bars.push({
      symbol: 'ACP07',
      date: makeDate(i),
      open: Number(open.toFixed(4)),
      high: Number(high.toFixed(4)),
      low: Number(low.toFixed(4)),
      close: Number(close.toFixed(4)),
      volume,
    });
  }
  return bars;
}

/**
 * Deterministic 52-bar Base-on-Base:
 * - Bars 0..26 (Base 1): tight range 96..104
 * - Bars 27..36 (Advance): rally from 104 -> 118
 * - Bars 37..50 (Base 2): tight upper base 114..120 (low 114 >= 104 * 0.97)
 * - Bar 51: breakout above 120 (or developing close at 119.2)
 */
export function makeBaseOnBaseBars(breakout = true): EodBar[] {
  const bars: EodBar[] = [];
  for (let i = 0; i < 52; i += 1) {
    let open: number;
    let high: number;
    let low: number;
    let close: number;
    let volume = 110_000;
    if (i < 27) {
      close = 100 + Math.sin(i * 0.7) * 3;
      open = close - 0.3;
      high = Math.min(104, close + 0.9);
      low = Math.max(96, close - 0.9);
    } else if (i < 37) {
      close = 104 + ((i - 26) * 14) / 10;
      open = close - 0.8;
      high = close + 0.7;
      low = close - 0.9;
      volume = 170_000;
    } else if (i < 51) {
      close = 117 + Math.sin((i - 37) * 0.8) * 2;
      open = close - 0.25;
      high = Math.min(120, close + 0.7);
      low = Math.max(114, close - 0.7);
      volume = 85_000;
    } else if (breakout) {
      open = 119.2;
      high = 124.5;
      low = 119;
      close = 123.6;
      volume = 260_000;
    } else {
      open = 118.4;
      high = 119.8;
      low = 118;
      close = 119.2;
      volume = 80_000;
    }
    bars.push({
      symbol: 'ACP07',
      date: makeDate(i),
      open: Number(open.toFixed(4)),
      high: Number(high.toFixed(4)),
      low: Number(low.toFixed(4)),
      close: Number(close.toFixed(4)),
      volume,
    });
  }
  return bars;
}

/**
 * Deterministic 35-bar Breakout-Retest:
 * - Bars 0..29 (Prior Base): range 92..100 with repeated resistance touches at 100
 * - Bar 30 (Breakout): closes at 104 above 100 resistance
 * - Bars 31..33 (Pullback / Retest): dips to 100.5 (within 2% of 100) and holds >= 99.5
 * - Bar 34 (Bounce): bullish candle closing above bar 33 high & resistance (or developing retest)
 */
export function makeBreakoutRetestBars(breakout = true): EodBar[] {
  const bars: EodBar[] = [];
  for (let i = 0; i < 35; i += 1) {
    let open: number;
    let high: number;
    let low: number;
    let close: number;
    let volume = 100_000;
    if (i < 30) {
      close = 96 + Math.sin(i * 0.6) * 2.5;
      open = close - 0.25;
      high = i === 8 || i === 18 || i === 26 ? 100 : Math.min(99.2, close + 0.7);
      low = Math.max(92, close - 0.7);
      if (i === 29) {
        close = 99.2;
        high = 99.8;
      }
    } else if (i === 30) {
      open = 99.6;
      high = 105;
      low = 99.4;
      close = 104;
      volume = 250_000;
    } else if (i === 31) {
      open = 103.8;
      high = 104.2;
      low = 102;
      close = 102.5;
      volume = 90_000;
    } else if (i === 32) {
      open = 102.4;
      high = 102.8;
      low = 100.5;
      close = 101.2;
      volume = 80_000;
    } else if (i === 33) {
      open = 101.1;
      high = 102;
      low = 100.6;
      close = 101.6;
      volume = 85_000;
    } else if (breakout) {
      open = 101.7;
      high = 106.2;
      low = 101.5;
      close = 105.5;
      volume = 240_000;
    } else {
      open = 101.5;
      high = 102.2;
      low = 100.4;
      close = 101.3;
      volume = 82_000;
    }
    bars.push({
      symbol: 'ACP07',
      date: makeDate(i),
      open: Number(open.toFixed(4)),
      high: Number(high.toFixed(4)),
      low: Number(low.toFixed(4)),
      close: Number(close.toFixed(4)),
      volume,
    });
  }
  return bars;
}

describe('ACP-07: VCP, Base-on-Base, and Breakout-Retest pattern families', () => {
  it('registers all 3 new families in chartPatternScannerDefinitions and NATIVE_SUPPORTED_PATTERN_IDS', () => {
    const newIds = [
      'chart_vcp_volatility_contraction',
      'chart_base_on_base',
      'chart_breakout_retest',
    ];
    for (const id of newIds) {
      expect(chartPatternScannerDefinitions.some((d) => d.id === id)).toBe(true);
      expect((NATIVE_SUPPORTED_PATTERN_IDS as readonly string[]).includes(id)).toBe(true);
    }
  });

  it('detects confirmed VCP with contraction zones, trendLines, target projection, and developing support', () => {
    const def = chartPatternScannerDefinitions.find((d) => d.id === 'chart_vcp_volatility_contraction')!;
    const bars = makeVcpBars(true);
    const res = runChartPatternScanner(
      { symbol: 'ACP07', exchange: 'NSE', instrument: { exchange: 'NSE', symbol: 'ACP07' }, bars },
      def,
    );
    expect(res?.matched).toBe(true);
    expect(res?.direction).toBe('bullish');
    expect(res?.chartPattern?.breakoutLevel).toBe(100.6);
    expect(res?.chartPattern?.geometry?.zones).toHaveLength(3);
    expect(res?.chartPattern?.geometry?.trendLines).toHaveLength(2);
    expect(res?.chartPattern?.geometry?.targetProjection?.targetPrice).toBeGreaterThan(100);

    // Causal quality score stability
    const scored = scoreChartPatternResult(res!, bars);
    expect(scored.chartPattern?.qualityScore).toBeTypeOf('number');

    // Developing pre-breakout VCP
    const devBars = makeVcpBars(false);
    const developing = detectDevelopingChartPatterns({
      target: { exchange: 'NSE', symbol: 'ACP07' },
      bars: devBars,
      scannerIds: ['chart_vcp_volatility_contraction'],
    });
    expect(developing).toHaveLength(1);
    expect(developing[0]?.chartPattern?.lifecycle?.stage).toBe('near-breakout');
  });

  it('detects confirmed Base-on-Base with stacked base zones and developing support', () => {
    const def = chartPatternScannerDefinitions.find((d) => d.id === 'chart_base_on_base')!;
    const bars = makeBaseOnBaseBars(true);
    const res = runChartPatternScanner(
      { symbol: 'ACP07', exchange: 'NSE', instrument: { exchange: 'NSE', symbol: 'ACP07' }, bars },
      def,
    );
    expect(res?.matched).toBe(true);
    expect(res?.direction).toBe('bullish');
    expect(res?.chartPattern?.geometry?.zones).toHaveLength(2);
    expect(res?.chartPattern?.breakoutLevel).toBeGreaterThanOrEqual(119);

    const devBars = makeBaseOnBaseBars(false);
    const developing = detectDevelopingChartPatterns({
      target: { exchange: 'NSE', symbol: 'ACP07' },
      bars: devBars,
      scannerIds: ['chart_base_on_base'],
    });
    expect(developing).toHaveLength(1);
    expect(developing[0]?.chartPattern?.lifecycle?.stage).toBe('near-breakout');
  });

  it('detects confirmed Breakout-Retest with polarity line, BO/RT markers, and developing support', () => {
    const def = chartPatternScannerDefinitions.find((d) => d.id === 'chart_breakout_retest')!;
    const bars = makeBreakoutRetestBars(true);
    const res = runChartPatternScanner(
      { symbol: 'ACP07', exchange: 'NSE', instrument: { exchange: 'NSE', symbol: 'ACP07' }, bars },
      def,
    );
    expect(res?.matched).toBe(true);
    expect(res?.direction).toBe('bullish');
    expect(res?.chartPattern?.breakoutLevel).toBe(100);
    expect(res?.chartPattern?.geometry?.pivotMarkers).toHaveLength(2);
    expect(res?.chartPattern?.geometry?.zones).toHaveLength(1);

    const devBars = makeBreakoutRetestBars(false);
    const developing = detectDevelopingChartPatterns({
      target: { exchange: 'NSE', symbol: 'ACP07' },
      bars: devBars,
      scannerIds: ['chart_breakout_retest'],
    });
    expect(developing).toHaveLength(1);
    expect(['developing', 'near-breakout']).toContain(developing[0]?.chartPattern?.lifecycle?.stage);
  });
});
