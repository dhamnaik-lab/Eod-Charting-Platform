import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildRenderableIndicators } from '@/engine/Indicators';
import { evaluateSignalRules } from '@/engine/Signals';
import type { ChartSignalRule, OHLCBar, OverlayIndicator, SignalTarget } from '@/engine/types';
import { MAX_OWN_RULES, OWN_RULE_PREFIX, ownIntradayRules } from '@/features/scanner/ownSignalRules';

// Scanner part 7c: the user's own signal rules, as the scan of intraday bars takes them.

const average = (kind: 'EMA' | 'SMA' | 'RSI', period: number, part: Partial<OverlayIndicator> = {}): OverlayIndicator =>
  ({ id: `${kind}-${period}`, kind, period, color: '#fff', placement: kind === 'RSI' ? 'pane' : 'overlay', ...part }) as OverlayIndicator;
const on = (indicator: OverlayIndicator): SignalTarget => ({ indicatorId: indicator.id });
const rule = (seriesA: SignalTarget, seriesB: SignalTarget, part: Partial<ChartSignalRule> = {}): ChartSignalRule =>
  ({ id: 'r1', label: 'Mine', enabled: true, conditionType: 'crosses_above', seriesA, seriesB, ...part });
const EMA9 = average('EMA', 9);
const EMA21 = average('EMA', 21);
const RSI14 = average('RSI', 14);
const only = (one: ChartSignalRule, indicators: OverlayIndicator[] = [EMA9, EMA21, RSI14]) => ownIntradayRules([one], indicators)[0]!;

describe('an own rule for a scan', () => {
  it('is written out with the period and the price of its indicators', () => {
    const own = only(rule(on(EMA9), on(EMA21)));
    expect(own).toEqual({
      id: 'own:r1', label: 'Mine', hint: 'EMA 9 goes above EMA 21. It matches on the bar on which that happens.', refusal: null,
      definition: {
        id: 'own:r1', label: 'Mine', conditionType: 'crosses_above',
        seriesA: { kind: 'ema', period: 9, source: 'close' }, seriesB: { kind: 'ema', period: 21, source: 'close' },
      },
    });
    expect(only(rule(on(RSI14), { staticValue: 60 }, { conditionType: 'less_than' }))).toMatchObject({
      hint: expect.stringContaining('RSI 14 goes below 60.'),
      definition: { seriesA: { kind: 'rsi', period: 14, source: 'close' }, seriesB: { kind: 'constant', value: 60 } },
    });
    expect(only(rule({}, { source: 'hl2' })).definition)
      .toMatchObject({ seriesA: { kind: 'ohlc', source: 'close' }, seriesB: { kind: 'ohlc', source: 'hl2' } });
    const high = average('SMA', 30, { source: 'high' });
    expect(only(rule({ source: 'low' }, on(high)), [high]).definition?.seriesB).toEqual({ kind: 'sma', period: 30, source: 'high' });
  });

  it('is there whether the chart draws it or not', () => {
    expect(only(rule(on(EMA9), on(EMA21), { enabled: false })).refusal).toBeNull();
  });

  it('uses the indicator as it is on a chart, and the remembered one when it is on none', () => {
    const remembered = { indicatorId: 'EMA-9', indicator: { kind: 'EMA', period: 5, source: 'open' as const } };
    expect(only(rule(remembered, {})).definition?.seriesA).toEqual({ kind: 'ema', period: 9, source: 'close' });
    const gone = only(rule(remembered, {}), []);
    expect(gone.definition?.seriesA).toEqual({ kind: 'ema', period: 5, source: 'open' });
    expect(gone.hint).toContain('EMA 5 of Open goes above Close.');
    const forgotten = only(rule(on(EMA9), {}), []);
    expect(forgotten).toMatchObject({ definition: null, label: 'Mine' });
    expect(forgotten.refusal).toContain('Its indicator is on no open chart.');
  });

  it('says why it cannot be scanned', () => {
    const macd = { id: 'm', kind: 'MACD', placement: 'pane', fastPeriod: 12, slowPeriod: 26, signalPeriod: 9 } as OverlayIndicator;
    const reasonOf = (indicator: OverlayIndicator, target: SignalTarget = on(indicator)) => {
      const own = only(rule({}, target), [indicator]);
      expect(own.definition).toBeNull();
      expect(own.hint).toBe(own.refusal);
      return own.refusal;
    };
    expect(reasonOf(macd)).toBe('It uses MACD (12, 26, 9). A scan of intraday bars calculates only EMA, SMA and RSI.');
    expect(reasonOf(average('EMA', 9, { offset: 3 }))).toBe('It uses EMA 9 moved by 3 bars.');
    expect(reasonOf(average('EMA', 9, { timeframe: 'W' }))).toBe('It uses EMA 9 with a time frame of its own.');
    expect(reasonOf(average('EMA', 9, { sourceIndicatorId: 'RSI-14' }))).toContain('It uses EMA 9 of another indicator.');
    expect(reasonOf(average('EMA', 201))).toBe('It uses EMA 201. A scan of intraday bars calculates EMA 1 to 200.');
    expect(reasonOf(average('RSI', 101))).toContain('calculates RSI 1 to 100.');
    expect(reasonOf(average('SMA', 9.5))).toContain('calculates SMA 1 to 200.');
    expect(reasonOf(EMA9, { indicatorId: 'EMA-9', plotKey: 'signal' })).toContain('a line that EMA 9 does not have');
    // No move is no reason, and neither is the name of the only line.
    expect(only(rule({}, { indicatorId: 'EMA-9', plotKey: 'ema' }), [average('EMA', 9, { offset: 0 })]).refusal).toBeNull();
    // What is remembered is checked too.
    expect(only(rule({}, { indicatorId: 'x', indicator: { kind: 'MACD' } }), []).refusal).toContain('It uses MACD.');
  });

  it('is called by what it does when it has no name, and a name that is too long is refused', () => {
    expect(only(rule({}, { staticValue: 1500 }, { label: ' ' })).label).toBe('Close goes above 1500');
    expect(only(rule({}, {}, { label: 'é'.repeat(128) })).refusal).toBeNull();
    expect(only(rule({}, {}, { label: 'é'.repeat(129) })).refusal).toContain('too long');
  });
});

it('the backend has the same limits and the same start of an id', () => {
  const rust = (path: string) => readFileSync(resolve(process.cwd(), 'src-tauri-shell/src', path), 'utf8');
  const own = rust('database/intraday_scan_own_signals.rs');
  expect(own).toContain(`OWN_RULE_PREFIX: &str = "${OWN_RULE_PREFIX}";`);
  expect(own).toContain('MAX_AVERAGE_PERIOD: usize = 200;');
  expect(own).toContain('MAX_RSI_PERIOD: usize = 100;');
  const daily = rust('native_scanner/custom_signals.rs');
  expect(daily).toContain(`MAX_CUSTOM_SIGNAL_RULES: usize = ${MAX_OWN_RULES};`);
  expect(daily).toContain('MAX_RULE_ID_BYTES: usize = 128;');
  expect(daily).toContain('MAX_LABEL_BYTES: usize = 256;');
});

describe('the marks of a chart', () => {
  const fixturePath = resolve(__dirname, '../fixtures/ownSignalRulesOnAChart.v1.json');

  /** A made-up walk in hundredths: open, high, low and close of each bar. */
  function walk(count: number): number[][] {
    let seed = 20_261_225;
    const random = (below: number) => {
      seed = (Math.imul(seed, 1_103_515_245) + 12_345) >>> 0;
      return Math.floor((seed / 2 ** 32) * below);
    };
    let close = 20_000;
    return Array.from({ length: count }, () => {
      const open = close;
      close += random(161) - 80;
      return [open, Math.max(open, close) + random(40), Math.min(open, close) - random(40), close];
    });
  }

  it('are on the bars on which the backend finds a match (recorded for Rust)', () => {
    const indicators = [
      EMA9, EMA21, average('EMA', 1), average('EMA', 200, { source: 'hl2' }), average('SMA', 1), average('SMA', 30, { source: 'high' }),
      average('SMA', 200), average('RSI', 1), average('RSI', 7, { source: 'ohlc4' }), RSI14, average('RSI', 100),
    ];
    const target = (id: string): SignalTarget => ({ indicatorId: id });
    const pairs: Array<[SignalTarget, SignalTarget]> = [
      [target('EMA-9'), target('EMA-21')], [{}, target('EMA-200')], [{ source: 'low' }, target('SMA-30')], [{ source: 'hlc3' }, target('SMA-200')],
      [target('RSI-14'), { staticValue: 60 }], [target('RSI-7'), target('RSI-14')], [target('RSI-100'), { staticValue: 50.25 }],
      [target('RSI-1'), { staticValue: 50 }], [target('EMA-1'), target('SMA-1')], [{ source: 'open' }, { staticValue: 199.5 }],
      [target('EMA-21'), target('SMA-200')], [{ source: 'high' }, target('EMA-1')],
    ];
    const conditions = ['crosses_above', 'crosses_below', 'greater_than', 'less_than'] as const;
    const rules = pairs.map(([seriesA, seriesB], index) =>
      rule(seriesA, seriesB, { id: `r${index}`, label: `Rule ${index}`, conditionType: conditions[index % 4]! }));
    const bars = walk(600);
    const ohlc = bars.map(([open, high, low, close], index): OHLCBar =>
      ({ timestamp: index, date: '2026-10-01', open: open! / 100, high: high! / 100, low: low! / 100, close: close! / 100, volume: 1 }));
    const marks = evaluateSignalRules(ohlc, buildRenderableIndicators(ohlc, indicators), rules);
    const cases = ownIntradayRules(rules, indicators).map(({ definition, refusal }, index) => {
      expect(refusal).toBeNull();
      return { rule: definition, bars: marks.filter((mark) => mark.ruleId === rules[index]!.id).map((mark) => mark.barIndex) };
    });
    expect(cases.filter((one) => one.bars.length > 0).length).toBeGreaterThanOrEqual(10);
    if (process.env.GENERATE_OWN_SIGNAL_FIXTURES === '1') {
      const lines = (items: unknown[]) => items.map((item) => `    ${JSON.stringify(item)}`).join(',\n');
      writeFileSync(fixturePath, `{\n  "version": 1,\n  "bars": [\n${lines(bars)}\n  ],\n  "cases": [\n${lines(cases)}\n  ]\n}\n`, 'utf8');
    }
    expect(JSON.parse(readFileSync(fixturePath, 'utf8'))).toEqual({ version: 1, bars, cases });
  });
});
