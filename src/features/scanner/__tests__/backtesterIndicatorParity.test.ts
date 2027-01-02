import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildRenderableIndicators } from '@/engine/Indicators';
import type { OHLCBar, OverlayIndicator } from '@/engine/types';
import { formulaExpression } from '@/features/backtester/strategyFormula';
import { compileNativeScannerExpression } from '@/features/scanner/nativeScanAst';
import { calculateSupertrend } from '@/indicators/standard/trend/supertrend';
import {
  computeWilderAtr,
  detectSwings,
  displacementDirections,
  priorDayLevelsPerBar,
  simulateFvgZoneLifecycle,
} from '@/indicators/ict/core';
import {
  ICT_DEFAULT_ATR_PERIOD,
  ICT_DEFAULT_BODY_ATR_MULT,
  ICT_DEFAULT_MIN_BODY_RATIO,
  ICT_MAX_ACTIVE_ZONES_PER_SIDE,
} from '@/indicators/ict/types';
import { computeCisdSeries, computeMarketStructureSeries } from '@/indicators/ict/market-structure';
import { computeLiquiditySeries } from '@/indicators/ict/liquidity';
import {
  computeDailyBiasSeries,
  computeDolSeries,
  computeIpdaSeries,
  computePremiumDiscountSeries,
} from '@/indicators/ict/range-pricing';
import {
  computeImbalanceSuite,
  computeLiquidityVoidSeries,
  computeVolumeImbalanceSeries,
} from '@/indicators/ict/imbalances';
import { computeBlockSuite, computeRejectionBlockSeries } from '@/indicators/ict/blocks';
import { computeModel2022Series } from '@/indicators/ict/models/ict-2022';
import { computeTurtleSoupSeries } from '@/indicators/ict/models/turtle-soup';
import { computePo3Series } from '@/indicators/ict/models/power-of-three';
import { computeOteSeries } from '@/indicators/ict/models/ote';
import { computeUnicornSeries } from '@/indicators/ict/models/unicorn';
import { computeMmxmSeries } from '@/indicators/ict/models/mmxm';
import { computeSmtDivergenceSeries } from '@/indicators/ict/smt-divergence';
import { evaluateCustomFormulaDefinition } from '@/modules/formulaEngine/customFormulaEngine';
import { listOf, type SeriesValues } from '@/indicators/seriesValues';

// Phase B7 proof fixture: writes bar-by-bar values from the chart's own functions and the
// custom formula engine on 420 made-up bars (two parameter sets each) plus a 100-bar set
// with equal highs and lows. Rust reads this fixture in `backtester/tests/parity.rs` and
// checks every bar to 1e-9 (relative for |v| > 1), including exact first known bar.

const fixturePath = resolve(
  process.cwd(),
  'src/features/scanner/fixtures/backtesterIndicatorParityFixtures.v1.json',
);

function madeUpBars(count: number): number[][] {
  let seed = 27_122_026;
  const random = (below: number) => {
    seed = (Math.imul(seed, 1_103_515_245) + 12_345) >>> 0;
    return Math.floor((seed / 2 ** 32) * below);
  };
  const day = new Date(Date.UTC(2023, 0, 2));
  let close = 40_000;
  return Array.from({ length: count }, () => {
    while (day.getUTCDay() % 6 === 0) day.setUTCDate(day.getUTCDate() + 1);
    const date = Number(day.toISOString().slice(0, 10).replaceAll('-', ''));
    day.setUTCDate(day.getUTCDate() + 1);
    const open = close + random(401) - 200;
    if (random(20) === 0) {
      close = open;
      return [date, open, open, open, open];
    }
    close = Math.max(5_000, open + random(1_401) - 700);
    return [date, open, Math.max(open, close) + 1 + random(300), Math.min(open, close) - 1 - random(300), close];
  });
}

/** 100 bars with equal highs and lows on every bar (locked-price days + a constant stretch). */
function equalHighLowBars(count: number): number[][] {
  const day = new Date(Date.UTC(2024, 0, 1));
  let price = 20_000;
  return Array.from({ length: count }, (_, i) => {
    while (day.getUTCDay() % 6 === 0) day.setUTCDate(day.getUTCDate() + 1);
    const date = Number(day.toISOString().slice(0, 10).replaceAll('-', ''));
    day.setUTCDate(day.getUTCDate() + 1);
    // First 35 bars are completely flat (constant close) to test zero-range edge cases;
    // then prices move while keeping open == high == low == close on every bar.
    if (i >= 35) {
      const delta = i % 7 < 4 ? 120 : -95;
      price = Math.max(5_000, price + delta);
    }
    return [date, price, price, price, price];
  });
}

function toOhlc(raw: number[][]): OHLCBar[] {
  return raw.map(([date, open, high, low, close], index) => ({
    timestamp: index,
    date: String(date),
    open: open! / 100,
    high: high! / 100,
    low: low! / 100,
    close: close! / 100,
    volume: 1_000 + (index % 17) * 250,
  }));
}

function cleanValues(values: SeriesValues): Array<number | null> {
  return listOf(values).map((v) => (typeof v === 'number' && Number.isFinite(v) ? Number(v.toFixed(12)) : null));
}

function compileExt(formula: string) {
  const res = compileNativeScannerExpression(formula, { allowBacktesterExt: true });
  expect(res.errors, formula).toEqual([]);
  return res.expression!;
}

interface ParityCase {
  name: string;
  formula: string;
  expression: unknown;
  values: Array<number | null>;
}

function buildCases(ohlc: OHLCBar[]): ParityCase[] {
  const cases: ParityCase[] = [];

  // 1. Formula functions (via customFormulaEngine).
  const formulaItems: Array<[string, string]> = [
    ['highest_10', 'highest(high, 10)'],
    ['highest_25', 'highest(high, 25)'],
    ['lowest_10', 'lowest(low, 10)'],
    ['lowest_25', 'lowest(low, 25)'],
    ['change_1', 'change(close)'],
    ['change_5', 'change(close, 5)'],
    ['abs_body', 'abs(close - open)'],
    ['abs_change', 'abs(change(close, 3))'],
    ['min_2', 'min(open, close)'],
    ['min_3', 'min(open, close, sma(close, 5))'],
    ['max_2', 'max(open, close)'],
    ['max_3', 'max(open, close, sma(close, 5))'],
    ['ref_sma_0', 'ref(sma(close, 10), 0)'],
    ['ref_sma_4', 'ref(sma(close, 10), 4)'],
  ];
  for (const [name, formula] of formulaItems) {
    const { plots } = evaluateCustomFormulaDefinition(`VALUE = ${formula}`, ohlc);
    cases.push({
      name,
      formula,
      expression: compileExt(formula),
      values: cleanValues(plots[0]!.values),
    });
  }

  // 2. Chart indicators (via buildRenderableIndicators & calculateSupertrend).
  const ind = (spec: Record<string, unknown>): OverlayIndicator => spec as unknown as OverlayIndicator;

  // ATR (two parameter sets)
  for (const period of [14, 7]) {
    const bundle = buildRenderableIndicators(ohlc, [
      ind({ id: `atr-${period}`, kind: 'ATR', period, color: '#fff', placement: 'pane' }),
    ]);
    const values = bundle.panes[0]!.lines[0]!.values;
    const formula = `atr(${period})`;
    cases.push({ name: `atr_${period}`, formula, expression: compileExt(formula), values: cleanValues(values) });
  }

  // MACD (two parameter sets)
  for (const [fast, slow, sig] of [[12, 26, 9], [5, 13, 4]] as const) {
    const bundle = buildRenderableIndicators(ohlc, [
      ind({
        id: `macd-${fast}-${slow}-${sig}`,
        kind: 'MACD',
        fastPeriod: fast,
        slowPeriod: slow,
        signalPeriod: sig,
        source: 'close',
        color: '#fff',
        signalColor: '#f00',
        histogramPositiveColor: '#0f0',
        histogramNegativeColor: '#f00',
        placement: 'pane',
      }),
    ]);
    const pane = bundle.panes[0]!;
    const macdLine = pane.lines.find((l) => l.key === 'macd-main')!.values;
    const signalLine = pane.lines.find((l) => l.key === 'macd-sig')!.values;
    const histLine = pane.histogram!.values;
    const args = `close, ${fast}, ${slow}, ${sig}`;
    cases.push(
      { name: `macd_${fast}_${slow}_${sig}`, formula: `macd(${args})`, expression: compileExt(`macd(${args})`), values: cleanValues(macdLine) },
      { name: `macdsignal_${fast}_${slow}_${sig}`, formula: `macdsignal(${args})`, expression: compileExt(`macdsignal(${args})`), values: cleanValues(signalLine) },
      { name: `macdhist_${fast}_${slow}_${sig}`, formula: `macdhist(${args})`, expression: compileExt(`macdhist(${args})`), values: cleanValues(histLine) },
    );
  }

  // Bollinger Bands (two parameter sets)
  for (const [period, stdDev] of [[20, 2], [10, 1.5]] as const) {
    const bundle = buildRenderableIndicators(ohlc, [
      ind({ id: `boll-${period}-${stdDev}`, kind: 'BOLL', period, stdDev, source: 'close', color: '#fff', placement: 'overlay' }),
    ]);
    const overlay = bundle.overlays[0]!;
    const middle = overlay.lines.find((l) => l.key === 'boll-mid')!.values;
    const upper = overlay.band!.upper;
    const lower = overlay.band!.lower;
    const args = `close, ${period}, ${stdDev}`;
    cases.push(
      { name: `bbupper_${period}_${stdDev}`, formula: `bbupper(${args})`, expression: compileExt(`bbupper(${args})`), values: cleanValues(upper) },
      { name: `bbmiddle_${period}_${stdDev}`, formula: `bbmiddle(${args})`, expression: compileExt(`bbmiddle(${args})`), values: cleanValues(middle) },
      { name: `bblower_${period}_${stdDev}`, formula: `bblower(${args})`, expression: compileExt(`bblower(${args})`), values: cleanValues(lower) },
    );
  }

  // ADX + +DI + -DI (two parameter sets)
  for (const period of [14, 7]) {
    const bundle = buildRenderableIndicators(ohlc, [
      ind({ id: `adx-${period}`, kind: 'ADX', period, color: '#fff', plusColor: '#0f0', minusColor: '#f00', placement: 'pane' }),
    ]);
    const pane = bundle.panes[0]!;
    const adx = pane.lines.find((l) => l.key === 'adx')!.values;
    const plus = pane.lines.find((l) => l.key === 'adx-plus')!.values;
    const minus = pane.lines.find((l) => l.key === 'adx-minus')!.values;
    cases.push(
      { name: `adx_${period}`, formula: `adx(${period})`, expression: compileExt(`adx(${period})`), values: cleanValues(adx) },
      { name: `plusdi_${period}`, formula: `plusdi(${period})`, expression: compileExt(`plusdi(${period})`), values: cleanValues(plus) },
      { name: `minusdi_${period}`, formula: `minusdi(${period})`, expression: compileExt(`minusdi(${period})`), values: cleanValues(minus) },
    );
  }

  // Supertrend + SupertrendDir (two parameter sets)
  for (const [period, mult] of [[10, 3], [7, 2.5]] as const) {
    const { supertrendUp, supertrendDown } = calculateSupertrend(ohlc, period, mult);
    const valueSeries = supertrendUp.map((up, i) => up ?? supertrendDown[i] ?? null);
    const dirSeries = supertrendUp.map((up, i) => (up !== null ? 1 : supertrendDown[i] !== null ? -1 : null));
    cases.push(
      { name: `supertrend_${period}_${mult}`, formula: `supertrend(${period}, ${mult})`, expression: compileExt(`supertrend(${period}, ${mult})`), values: cleanValues(valueSeries) },
      { name: `supertrenddir_${period}_${mult}`, formula: `supertrenddir(${period}, ${mult})`, expression: compileExt(`supertrenddir(${period}, ${mult})`), values: cleanValues(dirSeries) },
    );
  }

  // Stochastic %K and %D (two parameter sets)
  for (const [period, smoothK, signalPeriod] of [[14, 3, 3], [5, 1, 3]] as const) {
    const bundle = buildRenderableIndicators(ohlc, [
      ind({ id: `stoch-${period}-${smoothK}-${signalPeriod}`, kind: 'STOCH', period, smoothK, signalPeriod, color: '#fff', signalColor: '#f00', placement: 'pane' }),
    ]);
    const pane = bundle.panes[0]!;
    const k = pane.lines.find((l) => l.key === 'stoch-k')!.values;
    const d = pane.lines.find((l) => l.key === 'stoch-d')!.values;
    const args = `${period}, ${smoothK}, ${signalPeriod}`;
    cases.push(
      { name: `stochk_${period}_${smoothK}_${signalPeriod}`, formula: `stochk(${args})`, expression: compileExt(`stochk(${args})`), values: cleanValues(k) },
      { name: `stochd_${period}_${smoothK}_${signalPeriod}`, formula: `stochd(${args})`, expression: compileExt(`stochd(${args})`), values: cleanValues(d) },
    );
  }

  // Phase V6: VWAP, Donchian Channels, ROC, OBV.
  const vwapBundle = buildRenderableIndicators(ohlc, [
    ind({ id: 'vwap-1', kind: 'VWAP', color: '#fff', placement: 'overlay' }),
  ]);
  cases.push({
    name: 'vwap',
    formula: 'vwap()',
    expression: compileExt('vwap()'),
    values: cleanValues(vwapBundle.overlays[0]!.lines[0]!.values),
  });

  for (const period of [20, 10]) {
    const donBundle = buildRenderableIndicators(ohlc, [
      ind({ id: `don-${period}`, kind: 'DONCHIAN', period, color: '#fff', placement: 'overlay' }),
    ]);
    const don = donBundle.overlays[0]!;
    const mid = don.lines.find((l) => l.key === 'mid')!.values;
    cases.push(
      { name: `donchianupper_${period}`, formula: `donchianupper(${period})`, expression: compileExt(`donchianupper(${period})`), values: cleanValues(don.band!.upper) },
      { name: `donchianmid_${period}`, formula: `donchianmid(${period})`, expression: compileExt(`donchianmid(${period})`), values: cleanValues(mid) },
      { name: `donchianlower_${period}`, formula: `donchianlower(${period})`, expression: compileExt(`donchianlower(${period})`), values: cleanValues(don.band!.lower) },
    );
  }

  for (const period of [12, 5]) {
    const rocBundle = buildRenderableIndicators(ohlc, [
      ind({ id: `roc-${period}`, kind: 'ROC', period, source: 'close', color: '#fff', placement: 'pane' }),
    ]);
    cases.push({
      name: `roc_${period}`,
      formula: `roc(close, ${period})`,
      expression: compileExt(`roc(close, ${period})`),
      values: cleanValues(rocBundle.panes[0]!.lines[0]!.values),
    });
  }

  const obvBundle = buildRenderableIndicators(ohlc, [
    ind({ id: 'obv-1', kind: 'OBV', color: '#fff', placement: 'pane' }),
  ]);
  cases.push({
    name: 'obv',
    formula: 'obv()',
    expression: compileExt('obv()'),
    values: cleanValues(obvBundle.panes[0]!.lines[0]!.values),
  });

  return cases;
}

describe('backtester B7 indicator and formula parity fixture', () => {
  it('writes and verifies bar-by-bar values for every function and indicator on normal and equal-high-low bars', () => {
    const normalRaw = madeUpBars(420);
    const equalRaw = equalHighLowBars(100);
    const normalCases = buildCases(toOhlc(normalRaw));
    const equalCases = buildCases(toOhlc(equalRaw));

    // Also include the plan's exact end-to-end formula condition:
    const planFormula = formulaExpression('BUY = close > sma(close, 50) and rsi(close, 14) < 40', 'BUY');
    expect(planFormula.refusal).toBeNull();

    const payload = {
      version: 1,
      normalBars: normalRaw,
      normalCases,
      equalHighLowBars: equalRaw,
      equalHighLowCases: equalCases,
      planBuyExpression: planFormula.expression,
    };

    if (process.env.GENERATE_BACKTESTER_FIXTURES === '1' || !existsSync(fixturePath)) {
      writeFileSync(fixturePath, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
    }
    expect(JSON.parse(readFileSync(fixturePath, 'utf8'))).toEqual(payload);
  });

  it('keeps the Scanner parser refusing every new backtester function by default', () => {
    for (const expr of [
      'highest(high, 20) > close',
      'lowest(low, 20) < close',
      'change(close, 5) > 0',
      'abs(close - open) > 1',
      'min(open, close) > 10',
      'max(open, close) > 10',
      'ref(sma(close, 10), 1) > 10',
      'macd(close, 12, 26, 9) > 0',
      'macdsignal(close, 12, 26, 9) > 0',
      'macdhist(close, 12, 26, 9) > 0',
      'bbupper(close, 20, 2) > close',
      'bbmiddle(close, 20, 2) > close',
      'bblower(close, 20, 2) < close',
      'adx(14) > 25',
      'plusdi(14) > minusdi(14)',
      'supertrend(10, 3) < close',
      'supertrenddir(10, 3) == 1',
      'stochk(14, 3, 3) < 20',
      'stochd(14, 3, 3) < 20',
      'vwap() < close',
      'donchianupper(20) > close',
      'donchianmid(20) > close',
      'donchianlower(20) < close',
      'roc(close, 12) > 0',
      'obv() > 0',
    ]) {
      const res = compileNativeScannerExpression(expr);
      expect(res.ok, `Scanner must refuse: ${expr}`).toBe(false);
    }
    // Scanner's own ATR node stays `{ kind: 'indicator', name: 'atr' }`, NOT chartIndicator!
    const scannerAtr = compileNativeScannerExpression('atr(14) > 2');
    expect(scannerAtr.ok).toBe(true);
    expect(scannerAtr.expression).toMatchObject({ left: { kind: 'indicator', name: 'atr', period: 14 } });

    // Backtester's ATR node uses the separate chartIndicator node.
    const backtesterAtr = compileNativeScannerExpression('atr(14) > 2', { allowBacktesterExt: true });
    expect(backtesterAtr.ok).toBe(true);
    expect(backtesterAtr.expression).toMatchObject({ left: { kind: 'chartIndicator', name: 'wilderAtr', period: 14 } });
  });
});

const ictFixturePath = resolve(
  process.cwd(),
  'src/features/scanner/fixtures/backtesterIctParityFixtures.v1.json',
);

interface IctFixtureBar {
  date: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

function makeIctDailyBars(count: number): IctFixtureBar[] {
  let seed = 30_122_026;
  const rand = () => {
    seed = (Math.imul(seed, 1_103_515_245) + 12_345) >>> 0;
    return seed / 2 ** 32;
  };
  const day = new Date(Date.UTC(2024, 0, 2));
  let close = 200;
  return Array.from({ length: count }, (_, i) => {
    while (day.getUTCDay() % 6 === 0) day.setUTCDate(day.getUTCDate() + 1);
    const date = Number(day.toISOString().slice(0, 10).replaceAll('-', ''));
    day.setUTCDate(day.getUTCDate() + 1);
    // Inject flat range + tie peaks to exercise swing tie-breaking and zero-range guards.
    if (i >= 40 && i < 46) {
      return { date, open: close, high: close, low: close, close, volume: 10_000 };
    }
    const open = Number((close + (rand() - 0.5) * 4).toFixed(2));
    const delta = i % 15 === 0 ? 12 : i % 17 === 0 ? -12 : (rand() - 0.49) * 8;
    close = Number(Math.max(50, open + delta).toFixed(2));
    const wickUp = i === 61 || i === 62 ? 6 : rand() * 3;
    const high = Number((Math.max(open, close) + wickUp).toFixed(2));
    const low = Number((Math.min(open, close) - rand() * 3).toFixed(2));
    return { date, open, high, low, close, volume: 10_000 + (i % 19) * 500 };
  });
}

function makeIctIntradayBars(days: number, barsPerDay: number): IctFixtureBar[] {
  let seed = 55_122_026;
  const rand = () => {
    seed = (Math.imul(seed, 1_664_525) + 1_013_904_223) >>> 0;
    return seed / 2 ** 32;
  };
  const out: IctFixtureBar[] = [];
  let close = 500;
  const startDay = new Date(Date.UTC(2026, 0, 5));
  for (let d = 0; d < days; d += 1) {
    const day = new Date(startDay.getTime() + d * 86_400_000);
    const date = Number(day.toISOString().slice(0, 10).replaceAll('-', ''));
    for (let b = 0; b < barsPerDay; b += 1) {
      const open = Number((close + (rand() - 0.5) * 1.5).toFixed(2));
      const jump = b === 12 ? 7 : b === 38 ? -7 : (rand() - 0.495) * 3.5;
      close = Number(Math.max(100, open + jump).toFixed(2));
      const high = Number((Math.max(open, close) + rand() * 1.2).toFixed(2));
      const low = Number((Math.min(open, close) - rand() * 1.2).toFixed(2));
      out.push({ date, open, high, low, close, volume: 5_000 + (b % 11) * 300 });
    }
  }
  return out;
}

function toIctOhlc(raw: IctFixtureBar[], intraday: boolean): OHLCBar[] {
  return raw.map((bar, index) => {
    const y = Math.floor(bar.date / 10_000);
    const m = Math.floor((bar.date % 10_000) / 100);
    const d = bar.date % 100;
    const dayMs = Date.UTC(y, m - 1, d);
    const dayKey = Math.floor(dayMs / 86_400_000);
    const isoDate = `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    return {
      date: intraday ? `${isoDate}T03:45:00` : isoDate,
      timestamp: dayMs + index * 300_000,
      open: bar.open,
      high: bar.high,
      low: bar.low,
      close: bar.close,
      volume: bar.volume,
      ...(intraday ? { dayKey, sessionKey: 555 } : {}),
    };
  });
}

function computeIctSuite(raw: IctFixtureBar[], intraday: boolean) {
  const ohlc = toIctOhlc(raw, intraday);
  const atr = computeWilderAtr(ohlc, ICT_DEFAULT_ATR_PERIOD);
  const swings5_2 = detectSwings(ohlc, 5, 2);
  const swings2_2 = detectSwings(ohlc, 2, 2);
  const displacement = displacementDirections(
    ohlc,
    atr,
    ICT_DEFAULT_BODY_ATR_MULT,
    ICT_DEFAULT_MIN_BODY_RATIO,
  );
  const pdl = priorDayLevelsPerBar(ohlc);
  const fvgZonesClose = simulateFvgZoneLifecycle(ohlc, atr, 0.25, 'close', ICT_MAX_ACTIVE_ZONES_PER_SIDE);
  const fvgZonesWick = simulateFvgZoneLifecycle(ohlc, atr, 0.25, 'wick', ICT_MAX_ACTIVE_ZONES_PER_SIDE);

  // Prefix-cut invariance sanity across 10+ cuts
  for (let cut = 30; cut < ohlc.length; cut += 19) {
    const prefix = ohlc.slice(0, cut);
    const pAtr = computeWilderAtr(prefix, ICT_DEFAULT_ATR_PERIOD);
    expect(pAtr).toEqual(atr.slice(0, cut));
    expect(detectSwings(prefix, 5, 2)).toEqual(swings5_2.filter((p) => p.confirmIndex < cut));
    expect(displacementDirections(prefix, pAtr, ICT_DEFAULT_BODY_ATR_MULT, ICT_DEFAULT_MIN_BODY_RATIO))
      .toEqual(displacement.slice(0, cut));
    const pPdl = priorDayLevelsPerBar(prefix);
    expect(pPdl.high).toEqual(pdl.high.slice(0, cut));
    expect(pPdl.low).toEqual(pdl.low.slice(0, cut));
    expect(pPdl.close).toEqual(pdl.close.slice(0, cut));
  }

  const ms = computeMarketStructureSeries(ohlc, 5, 2, 1.2);
  const cisd = computeCisdSeries(ohlc, 2);
  const disp = displacementDirections(ohlc, atr, 1.2, 0.65);
  const liq = computeLiquiditySeries(ohlc, 5, 2, 0.25, 1.2);
  const pd = computePremiumDiscountSeries(ohlc, 5, 2);
  const ipda20 = computeIpdaSeries(ohlc, 20);
  const dailyBias = computeDailyBiasSeries(ohlc);
  const dol = computeDolSeries(ohlc, 5, 2);

  const imb = computeImbalanceSuite(ohlc, 0.25, 50, 'close');
  const vi = computeVolumeImbalanceSeries(ohlc, 'close');
  const lv = computeLiquidityVoidSeries(ohlc, 1.2, 3, 'close');
  const blocks = computeBlockSuite(ohlc, 5, 2, 1.2, 'close');
  const rb = computeRejectionBlockSeries(ohlc, 5, 2, 1.5, 'close');

  const m2022 = computeModel2022Series(ohlc, 5, 2, 1.2);
  const tsoup = computeTurtleSoupSeries(ohlc, 20, 3);
  const po3 = computePo3Series(ohlc, 6);
  const ote = computeOteSeries(ohlc, 5, 2, 0.62, 0.79);
  const uni = computeUnicornSeries(ohlc, 5, 2, 1.2);
  const mmxm = computeMmxmSeries(ohlc, 5, 2, 4);

  // Build deterministic peer series with phase-shifted swings (ensures both +1 and -1 SMT signals)
  // and intentional missing bars (every 17th daily / 19th intraday) to lock zero forward-fill parity.
  const dropEvery = intraday ? 19 : 17;
  const waveAmp = intraday ? 8 : 20;
  const peerBars: IctFixtureBar[] = [];
  const peerOhlc: OHLCBar[] = [];
  const primaryTimestamps = ohlc.map((b) => b.timestamp);
  const peerTimestamps: number[] = [];
  for (let i = 0; i < raw.length; i += 1) {
    if (i > 0 && i % dropEvery === 0) continue;
    const src = raw[i]!;
    const shiftRaw = Number((Math.sin(i * 0.37) * waveAmp).toFixed(2));
    const minLow = Math.max(10, src.low + shiftRaw);
    const shift = Number((minLow - src.low).toFixed(2));
    const peerRaw: IctFixtureBar = {
      date: src.date,
      open: Number((src.open + shift).toFixed(2)),
      high: Number((src.high + shift).toFixed(2)),
      low: Number((src.low + shift).toFixed(2)),
      close: Number((src.close + shift).toFixed(2)),
      volume: src.volume,
    };
    peerBars.push(peerRaw);
    const srcOhlc = ohlc[i]!;
    peerOhlc.push({
      ...srcOhlc,
      open: peerRaw.open,
      high: peerRaw.high,
      low: peerRaw.low,
      close: peerRaw.close,
    });
    peerTimestamps.push(srcOhlc.timestamp);
  }
  const smt5_2 = computeSmtDivergenceSeries(ohlc, peerOhlc, 5, 2);
  const smt3_1 = computeSmtDivergenceSeries(ohlc, peerOhlc, 3, 1);
  expect(smt5_2.signal.includes(1) && smt5_2.signal.includes(-1)).toBe(true);
  expect(smt3_1.signal.includes(1) && smt3_1.signal.includes(-1)).toBe(true);

  const phase1Cases: ParityCase[] = [
    ['ict_ms_bias_5_2', 'ict_ms_bias(5, 2)', ms.msBias],
    ['ict_bos_5_2', 'ict_bos(5, 2)', ms.bos],
    ['ict_choch_5_2', 'ict_choch(5, 2)', ms.choch],
    ['ict_mss_5_2_1.2', 'ict_mss(5, 2, 1.2)', ms.mss],
    ['ict_cisd_2', 'ict_cisd(2)', cisd.cisd],
    ['ict_disp_14_1.2_0.65', 'ict_disp(14, 1.2, 0.65)', disp],
    ['ict_bsl_5_2', 'ict_bsl(5, 2)', liq.bsl],
    ['ict_ssl_5_2', 'ict_ssl(5, 2)', liq.ssl],
    ['ict_eqh_level_5_2_0.25', 'ict_eqh_level(5, 2, 0.25)', liq.eqh],
    ['ict_eql_level_5_2_0.25', 'ict_eql_level(5, 2, 0.25)', liq.eql],
    ['ict_sweep_5_2', 'ict_sweep(5, 2)', liq.sweep],
    ['ict_liq_run_5_2_1.2', 'ict_liq_run(5, 2, 1.2)', liq.liqRun],
    ['ict_eq_5_2', 'ict_eq(5, 2)', pd.eq],
    ['ict_pd_zone_5_2', 'ict_pd_zone(5, 2)', pd.pdZone],
    ['ict_ipda_high_20', 'ict_ipda_high(20)', ipda20.high],
    ['ict_ipda_low_20', 'ict_ipda_low(20)', ipda20.low],
    ['ict_daily_bias', 'ict_daily_bias()', dailyBias],
    ['ict_dol_5_2', 'ict_dol(5, 2)', dol],
  ].map(([name, formula, values]) => ({
    name: name as string,
    formula: formula as string,
    expression: compileExt(formula as string),
    values: (values as ReadonlyArray<number | null>).map((v) => (v !== null && Number.isFinite(v) ? v : null)),
  }));

  const phase2Cases: ParityCase[] = [
    ['ict_fvg_dir_0.25', 'ict_fvg_dir(0.25)', imb.fvgDir],
    ['ict_fvg_retest_0.25', 'ict_fvg_retest(0.25)', imb.fvgRetest],
    ['ict_fvg_ce_0.25', 'ict_fvg_ce(0.25)', imb.fvgCe],
    ['ict_ifvg_0.25', 'ict_ifvg(0.25)', imb.ifvgDir],
    ['ict_bpr_0.25', 'ict_bpr(0.25)', imb.bprDir],
    ['ict_bpr_retest_0.25', 'ict_bpr_retest(0.25)', imb.bprRetest],
    ['ict_vol_imb', 'ict_vol_imb()', vi.volImb],
    ['ict_liq_void_1.2_3', 'ict_liq_void(1.2, 3)', lv.liqVoid],
    ['ict_ob_retest_5_2_1.2', 'ict_ob_retest(5, 2, 1.2)', blocks.obRetest],
    ['ict_breaker_retest_5_2_1.2', 'ict_breaker_retest(5, 2, 1.2)', blocks.breakerRetest],
    ['ict_mitigation_retest_5_2_1.2', 'ict_mitigation_retest(5, 2, 1.2)', blocks.mitigationRetest],
    ['ict_rejection_retest_5_2_1.5', 'ict_rejection_retest(5, 2, 1.5)', rb.rejectionRetest],
  ].map(([name, formula, values]) => ({
    name: name as string,
    formula: formula as string,
    expression: compileExt(formula as string),
    values: (values as ReadonlyArray<number | null>).map((v) => (v !== null && Number.isFinite(v) ? v : null)),
  }));

  const phase3Cases: ParityCase[] = [
    ['ict_2022_signal_5_2_1.2', 'ict_2022_signal(5, 2, 1.2)', m2022.signal],
    ['ict_turtle_soup_20_3', 'ict_turtle_soup(20, 3)', tsoup.signal],
    ['ict_po3_signal_6', 'ict_po3_signal(6)', po3.signal],
    ['ict_ote_signal_5_2_0.62_0.79', 'ict_ote_signal(5, 2, 0.62, 0.79)', ote.signal],
    ['ict_unicorn_signal_5_2_1.2', 'ict_unicorn_signal(5, 2, 1.2)', uni.signal],
    ['ict_mmbm_signal_5_2_4', 'ict_mmbm_signal(5, 2, 4)', mmxm.mmbm],
    ['ict_mmsm_signal_5_2_4', 'ict_mmsm_signal(5, 2, 4)', mmxm.mmsm],
  ].map(([name, formula, values]) => ({
    name: name as string,
    formula: formula as string,
    expression: compileExt(formula as string),
    values: (values as ReadonlyArray<number | null>).map((v) => (v !== null && Number.isFinite(v) ? v : null)),
  }));

  const phase4Cases: ParityCase[] = [
    ['ict_smt_div_5_2', 'ict_smt_div(5, 2)', smt5_2.signal],
    ['ict_smt_div_3_1', 'ict_smt_div(3, 1)', smt3_1.signal],
  ].map(([name, formula, values]) => ({
    name: name as string,
    formula: formula as string,
    expression: compileExt(formula as string),
    values: (values as ReadonlyArray<number | null>).map((v) => (v !== null && Number.isFinite(v) ? v : null)),
  }));

  return {
    atr14: atr.map((v) => (v !== null && Number.isFinite(v) ? v : null)),
    swings5_2,
    swings2_2,
    displacement,
    priorDayHigh: pdl.high,
    priorDayLow: pdl.low,
    priorDayClose: pdl.close,
    fvgZonesClose,
    fvgZonesWick,
    phase1Cases,
    phase2Cases,
    phase3Cases,
    peerBars,
    primaryTimestamps,
    peerTimestamps,
    phase4Cases,
  };
}

describe('ICT-0B causal core parity fixture', () => {
  it('writes and verifies daily and 5m intraday causal core outputs shared with Rust ict_core.rs', () => {
    const dailyBars = makeIctDailyBars(240);
    const intraday5mBars = makeIctIntradayBars(3, 75);
    const payload = {
      version: 1,
      dailyBars,
      daily: computeIctSuite(dailyBars, false),
      intraday5mBars,
      intraday5m: computeIctSuite(intraday5mBars, true),
    };

    if (process.env.GENERATE_BACKTESTER_FIXTURES === '1' || !existsSync(ictFixturePath)) {
      writeFileSync(ictFixturePath, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
    }
    expect(JSON.parse(readFileSync(ictFixturePath, 'utf8'))).toEqual(payload);
  });

  it('keeps the Scanner parser refusing all 38 Phase ICT-1, ICT-2, ICT-3 & ICT-4 functions and validates parameter bounds', () => {
    const ictFormulas = [
      'ict_ms_bias(5, 2) == 1',
      'ict_bos(5, 2) == 1',
      'ict_choch(5, 2) == -1',
      'ict_mss(5, 2, 1.2) == 1',
      'ict_cisd(2) == 1',
      'ict_disp(14, 1.2, 0.65) == 1',
      'ict_bsl(5, 2) > close',
      'ict_ssl(5, 2) < close',
      'ict_eqh_level(5, 2, 0.25) > close',
      'ict_eql_level(5, 2, 0.25) < close',
      'ict_sweep(5, 2) == 1',
      'ict_liq_run(5, 2, 1.2) == 1',
      'ict_eq(5, 2) > close',
      'ict_pd_zone(5, 2) == -1',
      'ict_ipda_high(20) > close',
      'ict_ipda_low(20) < close',
      'ict_daily_bias() == 1',
      'ict_dol(5, 2) > close',
      'ict_fvg_dir(0.25) == 1',
      'ict_fvg_retest(0.25) == 1',
      'ict_fvg_ce(0.25) > close',
      'ict_ifvg(0.25) == 1',
      'ict_bpr(0.25) == 1',
      'ict_bpr_retest(0.25) == 1',
      'ict_vol_imb() == 1',
      'ict_liq_void(1.2, 3) == 1',
      'ict_ob_retest(5, 2, 1.2) == 1',
      'ict_breaker_retest(5, 2, 1.2) == 1',
      'ict_mitigation_retest(5, 2, 1.2) == 1',
      'ict_rejection_retest(5, 2, 1.5) == 1',
      'ict_2022_signal(5, 2, 1.2) == 1',
      'ict_turtle_soup(20, 3) == 1',
      'ict_po3_signal(6) == 1',
      'ict_ote_signal(5, 2, 0.62, 0.79) == 1',
      'ict_unicorn_signal(5, 2, 1.2) == 1',
      'ict_mmbm_signal(5, 2, 4) == 1',
      'ict_mmsm_signal(5, 2, 4) == -1',
      'ict_smt_div(5, 2) == 1',
    ];
    for (const formula of ictFormulas) {
      expect(compileNativeScannerExpression(formula).ok, `Scanner must refuse: ${formula}`).toBe(false);
      expect(compileNativeScannerExpression(formula, { allowBacktesterExt: true }).ok, `Backtester must accept: ${formula}`).toBe(true);
    }

    const outOfBounds = [
      'ict_bos(0, 2) == 1',
      'ict_bos(51, 2) == 1',
      'ict_mss(5, 2, 0.05) == 1',
      'ict_mss(5, 2, 11) == 1',
      'ict_cisd(0) == 1',
      'ict_cisd(21) == 1',
      'ict_disp(201, 1.2, 0.65) == 1',
      'ict_disp(14, 1.2, 1.1) == 1',
      'ict_eqh_level(5, 2, 0) > 0',
      'ict_eql_level(5, 2, 5.1) > 0',
      'ict_ipda_high(4) > 0',
      'ict_ipda_low(201) > 0',
      'ict_fvg_dir(-0.1) == 1',
      'ict_fvg_retest(10.5) == 1',
      'ict_fvg_ce(11) > 0',
      'ict_ifvg(-1) == 1',
      'ict_bpr(10.1) == 1',
      'ict_bpr_retest(-0.5) == 1',
      'ict_liq_void(0.05, 3) == 1',
      'ict_liq_void(1.2, 0) == 1',
      'ict_liq_void(1.2, 21) == 1',
      'ict_ob_retest(0, 2, 1.2) == 1',
      'ict_breaker_retest(5, 2, 0.05) == 1',
      'ict_mitigation_retest(5, 51, 1.2) == 1',
      'ict_rejection_retest(5, 2, 0.05) == 1',
      'ict_rejection_retest(5, 2, 10.5) == 1',
      'ict_2022_signal(0, 2, 1.2) == 1',
      'ict_2022_signal(5, 2, 0.05) == 1',
      'ict_turtle_soup(4, 3) == 1',
      'ict_turtle_soup(201, 3) == 1',
      'ict_turtle_soup(20, 0) == 1',
      'ict_turtle_soup(20, 11) == 1',
      'ict_po3_signal(1) == 1',
      'ict_po3_signal(51) == 1',
      'ict_ote_signal(5, 2, 0.4, 0.79) == 1',
      'ict_ote_signal(5, 2, 0.62, 0.99) == 1',
      'ict_ote_signal(5, 2, 0.79, 0.62) == 1',
      'ict_ote_signal(5, 2, 0.7, 0.7) == 1',
      'ict_unicorn_signal(5, 51, 1.2) == 1',
      'ict_mmbm_signal(5, 2, 1) == 1',
      'ict_mmsm_signal(5, 2, 21) == -1',
      'ict_smt_div(0, 2) == 1',
      'ict_smt_div(51, 2) == 1',
      'ict_smt_div(5, 0) == 1',
      'ict_smt_div(5, 51) == 1',
    ];
    for (const formula of outOfBounds) {
      expect(compileNativeScannerExpression(formula, { allowBacktesterExt: true }).ok, `Must refuse OOB: ${formula}`).toBe(false);
    }
  });
});
