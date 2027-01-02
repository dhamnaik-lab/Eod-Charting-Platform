import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildRenderableIndicators } from '@/engine/Indicators';
import { evaluateSignalRules } from '@/engine/Signals';
import type { ChartSignalRule, OHLCBar, OverlayIndicator, SignalTarget } from '@/engine/types';
import { compileNativeScannerExpression } from '@/features/scanner/nativeScanAst';
import { ownIntradayRules } from '@/features/scanner/ownSignalRules';
import { evaluateCustomFormulaDefinition } from '@/modules/formulaEngine/customFormulaEngine';
import { listOf } from '@/indicators/seriesValues';

// Backtester plan, phase B1, step 5. The bars on which the chart marks a signal rule are the
// bars on which the Backtester's engine sees an entry, and the numbers inside a formula are
// those the chart draws for it. TypeScript writes both down here, and
// src-tauri-shell/src/backtester/tests/parity.rs reads them.

const fixturePath = resolve(process.cwd(), 'src/features/scanner/fixtures/backtesterSignalParityFixtures.v1.json');

const indicator = (kind: 'EMA' | 'SMA' | 'RSI', period: number, source: 'close' | 'high' = 'close'): OverlayIndicator =>
  ({ id: `${kind}-${period}-${source}`, kind, period, source, color: '#fff', placement: kind === 'RSI' ? 'pane' : 'overlay' }) as OverlayIndicator;
const EMA9 = indicator('EMA', 9);
const EMA21 = indicator('EMA', 21);
const SMA50 = indicator('SMA', 50);
const HIGH20 = indicator('SMA', 20, 'high');
const RSI14 = indicator('RSI', 14);
const INDICATORS = [EMA9, EMA21, SMA50, HIGH20, RSI14];
const of = (one: OverlayIndicator): SignalTarget => ({ indicatorId: one.id });

/** Made-up daily bars in hundredths: date, open, high, low, close. One bar in 25 is locked. */
function madeUpBars(count: number): number[][] {
  let seed = 25_122_026;
  const random = (below: number) => {
    seed = (Math.imul(seed, 1_103_515_245) + 12_345) >>> 0;
    return Math.floor((seed / 2 ** 32) * below);
  };
  const day = new Date(Date.UTC(2024, 0, 1));
  let close = 50_000;
  return Array.from({ length: count }, () => {
    while (day.getUTCDay() % 6 === 0) day.setUTCDate(day.getUTCDate() + 1);
    const date = Number(day.toISOString().slice(0, 10).replaceAll('-', ''));
    day.setUTCDate(day.getUTCDate() + 1);
    const open = close + random(301) - 150;
    if (random(25) === 0) {
      close = open;
      return [date, open, open, open, open];
    }
    close = open + random(1_201) - 600;
    return [date, open, Math.max(open, close) + 1 + random(250), Math.min(open, close) - 1 - random(250), close];
  });
}

/** Wilder's RSI with all its decimals. */
function unroundedRsi(closes: number[], period: number): Array<number | null> {
  let [gain, loss] = [0, 0];
  return closes.map((close, index) => {
    if (index === 0) return null;
    const change = close - closes[index - 1]!;
    const [up, down] = [Math.max(change, 0), Math.max(-change, 0)];
    if (index <= period) {
      gain += up / period;
      loss += down / period;
      return index === period ? 100 - 100 / (1 + gain / loss) : null;
    }
    gain = (gain * (period - 1) + up) / period;
    loss = (loss * (period - 1) + down) / period;
    return 100 - 100 / (1 + gain / loss);
  });
}

/** Formulas that give a number. A backtest compares them, so each value has to be right. */
const FORMULAS = ['sma(close, 20)', 'ema(close, 9)', 'rsi(close, 14)', 'ema(sma(high, 5), 21) - low', '(close - ref(close, 1)) / close * 100'];

describe('the entries of a backtest', () => {
  const bars = madeUpBars(500);
  const ohlc = bars.map(([date, open, high, low, close], index): OHLCBar =>
    ({ timestamp: index, date: String(date), open: open! / 100, high: high! / 100, low: low! / 100, close: close! / 100, volume: 1_000 }));
  const calculated = buildRenderableIndicators(ohlc, INDICATORS);

  /** An RSI the chart shows on a bar on which it rose, and which was a hair more before it was
   * rounded. The rule that compares with exactly this number matches on the next bar. One that
   * saw more decimals would match on this one already. */
  function shownRsi(): number {
    const values = listOf(calculated.panes.find((pane) => pane.indicator.id === RSI14.id)!.lines[0]!.values);
    const exact = unroundedRsi(ohlc.map((bar) => bar.close), 14);
    const bar = values.findIndex((value, index) => index > 200 && value !== null
      && values[index - 1]! < value && values[index + 1]! > value && exact[index]! > value + 0.002);
    return values[bar]!;
  }

  it('are on the bars the chart marks (recorded for Rust)', () => {
    const pairs: Array<[string, ChartSignalRule['conditionType'], SignalTarget, SignalTarget]> = [
      ['EMA 9 crosses above EMA 21', 'crosses_above', of(EMA9), of(EMA21)],
      ['Close crosses below SMA 50', 'crosses_below', {}, of(SMA50)],
      ['Close is greater than SMA 20 of High', 'greater_than', {}, of(HIGH20)],
      ['RSI 14 crosses above 60', 'crosses_above', of(RSI14), { staticValue: 60 }],
      ['RSI 14 is less than 40', 'less_than', of(RSI14), { staticValue: 40 }],
      ['RSI 14 crosses above a number it showed', 'crosses_above', of(RSI14), { staticValue: shownRsi() }],
    ];
    const rules = pairs.map(([label, conditionType, seriesA, seriesB], index): ChartSignalRule =>
      ({ id: `r${index}`, label, enabled: true, conditionType, seriesA, seriesB }));
    const marks = evaluateSignalRules(ohlc, calculated, rules);
    const cases = ownIntradayRules(rules, INDICATORS).map(({ definition, refusal }, index) => {
      expect(refusal).toBeNull();
      const signalBars = marks.filter((mark) => mark.ruleId === rules[index]!.id).map((mark) => mark.barIndex);
      expect(signalBars.length).toBeGreaterThanOrEqual(5);
      return { rule: definition, signalBars };
    });

    const formulas = FORMULAS.map((formula) => {
      const { expression, errors } = compileNativeScannerExpression(formula);
      expect(errors).toEqual([]);
      const { plots } = evaluateCustomFormulaDefinition(`VALUE = ${formula}`, ohlc);
      const values = plots[0]!.values.map((value) => (value === null ? null : Number(value.toFixed(10))));
      expect(values.filter((value) => value !== null).length).toBeGreaterThan(450);
      return { formula, expression, values };
    });

    if (process.env.GENERATE_BACKTESTER_FIXTURES === '1') {
      const lines = (items: unknown[]) => items.map((item) => `    ${JSON.stringify(item)}`).join(',\n');
      writeFileSync(fixturePath, `{\n  "version": 1,\n  "bars": [\n${lines(bars)}\n  ],\n  "cases": [\n${lines(cases)}\n  ],\n  "formulas": [\n${lines(formulas)}\n  ]\n}\n`, 'utf8');
    }
    expect(JSON.parse(readFileSync(fixturePath, 'utf8'))).toEqual({ version: 1, bars, cases, formulas });
  });
});
