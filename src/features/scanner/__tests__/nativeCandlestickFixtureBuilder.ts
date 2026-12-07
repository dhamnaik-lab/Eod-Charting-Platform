import {
  candlestickScannerDefinitions,
  evaluateCandlestickScannerDefinitions,
} from '@/plugins/scanner/candlestickScanners';
import type { EodBar, ScannerResult } from '@/plugins/scanner/types';

export interface CandlestickParityFixtureBar {
  date: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export interface CandlestickParityFixtureExpectedMatch {
  scannerId: string;
  scannerName: string;
  categoryId: string;
  categoryName: string;
  date: string;
  direction: 'bullish' | 'bearish' | 'neutral';
  score: number;
  reasons: string[];
  values: {
    close: number;
    body_pct: number;
    candles: number;
    pattern_label: string;
  };
  history?: {
    firstMatchedDate: string;
    lastMatchedDate: string;
    matchCount: number;
  };
}

export interface CandlestickParityFixtureScenario {
  id: string;
  exchange: string;
  symbol: string;
  evaluateHistory: boolean;
  scannerIds: string[];
  bars: CandlestickParityFixtureBar[];
  expectedMatches: CandlestickParityFixtureExpectedMatch[];
}

export interface CandlestickParityFixtureBundleV1 {
  version: 1;
  patternCount: number;
  coveredPatternIds: string[];
  scenarios: CandlestickParityFixtureScenario[];
}

const ALL_44_IDS = candlestickScannerDefinitions.map((d) => d.id);
const FIXED_GENERATED_AT = '2026-12-07T00:00:00.000Z';

function isoDate(dayIndex: number): string {
  const base = Date.UTC(2025, 0, 1 + dayIndex);
  return new Date(base).toISOString().slice(0, 10);
}

function makeBars(
  tuples: Array<[open: number, high: number, low: number, close: number, volume?: number]>,
  symbol = 'TEST',
): EodBar[] {
  return tuples.map(([open, high, low, close, volume = 100000], idx) => ({
    symbol,
    date: isoDate(idx),
    open,
    high,
    low,
    close,
    volume,
  }));
}

/** Builds a clean 55-bar downtrend with medium bodies (~4.0) so EMA(14) ~ 4.0 and 50-SMA slopes down. */
function downTrendBase(count = 55, start = 300): Array<[number, number, number, number]> {
  const out: Array<[number, number, number, number]> = [];
  for (let i = 0; i < count; i += 1) {
    const o = start - i * 2.0;
    const c = o - 4.0;
    out.push([o, o + 1.0, c - 1.0, c]);
  }
  return out;
}

/** Builds a clean 55-bar uptrend with medium bodies (~4.0) so EMA(14) ~ 4.0 and 50-SMA slopes up. */
function upTrendBase(count = 55, start = 100): Array<[number, number, number, number]> {
  const out: Array<[number, number, number, number]> = [];
  for (let i = 0; i < count; i += 1) {
    const o = start + i * 2.0;
    const c = o + 4.0;
    out.push([o, c + 1.0, o - 1.0, c]);
  }
  return out;
}

function mapResult(r: ScannerResult): CandlestickParityFixtureExpectedMatch {
  return {
    scannerId: r.scannerId,
    scannerName: r.scannerName,
    categoryId: r.categoryId,
    categoryName: r.categoryName,
    date: r.date,
    direction: (r.direction ?? 'neutral') as 'bullish' | 'bearish' | 'neutral',
    score: r.score ?? 70,
    reasons: r.reasons ?? [],
    values: {
      close: Number(r.values?.close ?? 0),
      body_pct: Number(r.values?.body_pct ?? 0),
      candles: Number(r.values?.candles ?? 1),
      pattern_label: String(r.values?.pattern_label ?? ''),
    },
    ...(r.history ? { history: { ...r.history } } : {}),
  };
}

function scenario(
  id: string,
  tuples: Array<[number, number, number, number]>,
  options?: { evaluateHistory?: boolean; scannerIds?: string[]; symbol?: string; exchange?: string },
): CandlestickParityFixtureScenario {
  const symbol = options?.symbol ?? 'CNDL';
  const exchange = options?.exchange ?? 'NSE';
  const evaluateHistory = options?.evaluateHistory ?? false;
  const scannerIds = options?.scannerIds ?? ALL_44_IDS;
  const bars = makeBars(tuples, symbol);
  const output = evaluateCandlestickScannerDefinitions(
    { symbol, exchange, bars },
    scannerIds,
    { evaluateHistory, generatedAt: FIXED_GENERATED_AT },
  );
  const raw = evaluateHistory ? output.historicalResults : output.latestResults;
  return {
    id,
    exchange,
    symbol,
    evaluateHistory,
    scannerIds,
    bars: bars.map(({ date, open, high, low, close, volume }) => ({
      date,
      open,
      high,
      low,
      close,
      volume,
    })),
    expectedMatches: raw.map(mapResult),
  };
}

export function buildCandlestickParityFixtureBundle(): CandlestickParityFixtureBundleV1 {
  const dn = downTrendBase(55, 300); // last bar: o=192, h=193, l=187, c=188 (body=4, downTrend=1)
  const up = upTrendBase(55, 100);   // last bar: o=208, h=213, l=207, c=212 (body=4, upTrend=1)

  const scenarios: CandlestickParityFixtureScenario[] = [
    // --- Single-candle patterns ---
    scenario('doji_balanced', [...dn, [186, 190, 182, 186]]),
    scenario('dragonfly_doji_bullish', [...dn, [186, 186, 176, 186]]),
    scenario('gravestone_doji_bearish', [...up, [214, 224, 214, 214]]),
    scenario('doji_star_bullish', [...dn, [188, 189, 177, 178], [174, 176, 172, 174]]),
    scenario('doji_star_bearish', [...up, [212, 223, 211, 222], [226, 228, 224, 226]]),
    // Hammer + Long Lower Shadow (downtrend)
    scenario('hammer_and_long_lower_shadow_bullish', [...dn, [187, 188, 180, 188]]),
    // Inverted Hammer (downtrend)
    scenario('inverted_hammer_bullish', [...dn, [187, 196, 186, 186]]),
    // Hanging Man (uptrend)
    scenario('hanging_man_bearish', [...up, [213, 214, 206, 214]]),
    // Shooting Star + Long Upper Shadow (uptrend)
    scenario('shooting_star_and_long_upper_shadow_bearish', [...up, [213, 222, 212, 212]]),
    // Marubozu White & Black
    scenario('marubozu_white_bullish', [...up, [212, 222, 212, 222]]),
    scenario('marubozu_black_bearish', [...dn, [188, 188, 178, 178]]),
    // Spinning Tops White & Black
    scenario('spinning_top_white', [...up, [212, 217, 208, 213]]),
    scenario('spinning_top_black', [...dn, [188, 192, 183, 187]]),

    // --- Two-candle patterns ---
    scenario('engulfing_bullish', [...dn, [188, 189, 186, 187], [186, 196, 185, 195]]),
    scenario('engulfing_bearish', [...up, [212, 214, 211, 213], [214, 215, 204, 205]]),
    scenario('harami_bullish', [...dn, [190, 191, 177, 178], [182, 184, 181, 183]]),
    scenario('harami_bearish', [...up, [210, 223, 209, 222], [218, 219, 216, 217]]),
    scenario('harami_cross_bullish', [...dn, [190, 191, 177, 178], [184, 186, 182, 184]]),
    scenario('harami_cross_bearish', [...up, [210, 223, 209, 222], [216, 218, 214, 216]]),
    scenario('piercing_bullish', [...dn, [190, 191, 179, 180], [178, 189, 177, 188]]),
    scenario('dark_cloud_cover_bearish', [...up, [210, 221, 209, 220], [222, 223, 211, 212]]),
    scenario('tweezer_bottom_bullish', [...dn, [188, 189, 182, 183], [184, 189, 182, 188]]),
    scenario('tweezer_top_bearish', [...up, [212, 218, 211, 217], [216, 218, 211, 212]]),
    scenario('kicking_bullish', [...dn, [188, 188, 180, 180], [190, 198, 190, 198]]),
    scenario('kicking_bearish', [...up, [212, 220, 212, 220], [210, 210, 202, 202]]),
    scenario('rising_window_bullish', [...up, [215, 220, 214, 219]]),
    scenario('falling_window_bearish', [...dn, [185, 186, 180, 181]]),
    scenario('on_neck_bearish', [...dn, [190, 191, 179, 180], [175, 180, 174, 179]]),

    // --- Multi-candle patterns ---
    scenario('morning_star_bullish', [...dn, [190, 191, 177, 178], [177, 178, 175, 176], [177, 189, 176, 188]]),
    scenario('evening_star_bearish', [...up, [210, 223, 209, 222], [223, 225, 222, 224], [223, 224, 211, 212]]),
    scenario('morning_doji_star_bullish', [...dn, [190, 191, 177, 178], [174, 176, 172, 174], [176, 189, 175, 188]]),
    scenario('evening_doji_star_bearish', [...up, [210, 223, 209, 222], [226, 228, 224, 226], [224, 225, 211, 212]]),
    scenario('abandoned_baby_bullish', [...dn, [190, 191, 178, 180], [174, 176, 172, 174], [178, 188, 177, 187]]),
    scenario('abandoned_baby_bearish', [...up, [210, 222, 209, 220], [226, 228, 224, 226], [222, 223, 212, 213]]),
    scenario('three_white_soldiers_bullish', [...dn, [184, 191, 183, 190], [186, 195, 185, 194], [190, 201, 189, 200]]),
    scenario('three_black_crows_bearish', [...up, [216, 217, 209, 210], [214, 215, 205, 206], [210, 211, 199, 200]]),
    scenario('tri_star_bullish', [...dn, [186, 188, 184, 186], [182, 184, 180, 182], [184, 186, 182, 184]]),
    scenario('tri_star_bearish', [...up, [214, 216, 212, 214], [218, 220, 216, 218], [216, 218, 214, 216]]),
    scenario('rising_three_methods_bullish', [
      ...up,
      [212, 225, 211, 224], // i-4 long white
      [222, 223, 219, 221], // i-3 small black inside
      [221, 222, 218, 220], // i-2 small inside
      [220, 221, 217, 219], // i-1 small inside
      [218, 232, 217, 231], // i long white > i-4.close
    ]),
    scenario('falling_three_methods_bearish', [
      ...dn,
      [188, 189, 175, 176], // i-4 long black
      [178, 181, 177, 179], // i-3 small white inside
      [179, 182, 178, 180], // i-2 small inside
      [180, 183, 179, 181], // i-1 small inside
      [182, 183, 168, 169], // i long black < i-4.close
    ]),
    scenario('upside_tasuki_gap_bullish', [
      ...up,
      [212, 223, 211, 222], // i-2 long white
      [225, 232, 224, 231], // i-1 gap-up white (open > i-2.close)
      [228, 229, 223, 224], // i black opens inside i-1 body, closes in gap (222 < 224 < 225)
    ]),
    scenario('downside_tasuki_gap_bearish', [
      ...dn,
      [188, 189, 177, 178], // i-2 long black
      [175, 176, 168, 169], // i-1 gap-down black (open < i-2.close)
      [172, 177, 171, 176], // i white opens inside i-1 body, closes in gap (175 < 176 < 178)
    ]),

    // --- Boundary & Edge Cases ---
    // n = 10 (< 14 EMA seed + 5-bar fallback trend)
    scenario('short_n10_ema_seed_hammer', [
      ...downTrendBase(9, 150),
      [131, 132, 124, 132],
    ]),
    // n = 30 (14 <= n < 50: full EMA(14) + 5-bar fallback trend)
    scenario('mid_n30_fallback_trend_shooting_star', [
      ...upTrendBase(29, 100),
      [161, 170, 160, 160],
    ]),
    // Quiet negative case (identical medium candles, no patterns)
    scenario(
      'quiet_negative_zero_matches',
      Array.from({ length: 30 }, () => [100, 104, 96, 102] as [number, number, number, number]),
    ),
    // Historical scan with consecutive Doji run (tests HistoricalGroups matchCount=3)
    scenario(
      'historical_grouped_consecutive_doji',
      [
        ...downTrendBase(24, 200),
        [150, 154, 146, 150],
        [150, 154, 146, 150],
        [150, 154, 146, 150],
        [150, 162, 149, 161],
      ],
      {
        evaluateHistory: true,
        scannerIds: ['candle_doji', 'candle_marubozu_white_bullish', 'candle_engulfing_bullish'],
      },
    ),
  ];

  const covered = new Set<string>();
  for (const s of scenarios) {
    for (const m of s.expectedMatches) {
      covered.add(m.scannerId);
    }
  }

  return {
    version: 1,
    patternCount: ALL_44_IDS.length,
    coveredPatternIds: ALL_44_IDS.filter((id) => covered.has(id)),
    scenarios,
  };
}
