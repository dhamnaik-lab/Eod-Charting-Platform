import { describe, expect, it } from 'vitest';
import type { ChartSignalRule, OverlayIndicator } from '@/engine/types';
import {
  BACKTEST_FORMULA_CHIPS,
  BACKTEST_FORMULA_FUNCTIONS,
  formulaConditions,
  formulaExpression,
} from '@/features/backtester/strategyFormula';
import { inPlainWords } from '@/features/backtester/formatBacktest';
import {
  BACKTEST_STARTER_TEMPLATES,
  INDIA_COST_PRESETS,
  buildBacktestRequest,
  isSameStrategy,
  newStrategy,
  parseTypedNumber,
  strategyFromRequest,
  type BacktestRunInput,
  type BacktestStrategy,
} from '@/features/backtester/strategyRequest';
import { compileNativeScannerExpression } from '@/features/scanner/nativeScanAst';
import { ownIntradayRules } from '@/features/scanner/ownSignalRules';

const run: BacktestRunInput = { runId: 'run', scope: { kind: 'chart', target: { exchange: 'NSE', symbol: 'TCS' } }, fromDate: '', toDate: '' };
const rule = { id: 'own:r1', label: 'Close over 100', conditionType: 'crosses_above' as const, seriesA: { kind: 'ohlc' as const, source: 'close' as const }, seriesB: { kind: 'constant' as const, value: 100 } };
const strategy = (patch: Partial<BacktestStrategy> = {}): BacktestStrategy => ({ ...newStrategy('s1'), entry: { kind: 'signalRule', ruleId: 'own:r1', rule }, ...patch });
const refusalsOf = (patch: Partial<BacktestStrategy>, ofRun: Partial<typeof run> = {}) =>
  buildBacktestRequest(strategy(patch), { ...run, ...ofRun }).refusals.map(({ field, message }) => `${field}: ${message}`);
const compiled = (text: string) => compileNativeScannerExpression(text).expression;

describe('the request of a strategy', () => {
  it('has the defaults of the plan and leaves out what is empty', () => {
    expect(buildBacktestRequest(strategy(), run)).toEqual({
      refusals: [],
      request: { version: 1, runId: 'run', targets: [{ exchange: 'NSE', symbol: 'TCS' }], entry: { kind: 'signalRule', rule }, rules: { costPctPerSide: 0.1, tradeAmount: 100_000 } },
    });
  });

  it('carries every field that is filled in', () => {
    const { request } = buildBacktestRequest(strategy({
      exit: { kind: 'formula', formula: 'OUT = close < sma(close, 20)', condition: 'OUT' },
      stopLossPct: 5, targetPct: 12.5, maxHoldingBars: 30, costPctPerSide: 0, tradeAmount: 50_000,
    }), { ...run, fromDate: '2015-01-01', toDate: '2024-12-31' });
    expect(request).toMatchObject({
      fromDate: 20150101, toDate: 20241231,
      exit: { kind: 'expression', expression: compiled('close < sma(close, 20)') },
      rules: { stopLossPct: 5, targetPct: 12.5, maxHoldingBars: 30, costPctPerSide: 0, tradeAmount: 50_000 },
    });
  });

  it('is refused with every reason, each at its field', () => {
    const { request, refusals } = buildBacktestRequest(
      { ...newStrategy('s1'), exit: { kind: 'formula', formula: '', condition: '' }, stopLossPct: 100, targetPct: 0, maxHoldingBars: 1.5, costPctPerSide: null, tradeAmount: Number.NaN },
      { ...run, scope: { kind: 'chart', target: null }, fromDate: '2024-02-01', toDate: '2024-01-01', minAverageTurnover: 0 },
    );
    expect(request).toBeNull();
    expect(refusals.map(({ field }) => field)).toEqual([
      'entry.rule', 'exit.expression', 'rules.stopLossPct', 'rules.targetPct', 'rules.maxHoldingBars', 'rules.costPctPerSide', 'rules.tradeAmount', 'filters.minAverageTurnover', 'targets', 'fromDate',
    ]);
    expect(refusals.every(({ message }) => /[a-z].*\.$/.test(message))).toBe(true);
  });

  it('builds watchlist and exchange universe requests and refuses more than 5,000 watchlist symbols', () => {
    const exchangeReq = buildBacktestRequest(strategy(), {
      ...run,
      scope: { kind: 'exchange', exchange: 'NSE', seriesIn: ['EQ', 'BE'] },
      minAverageTurnover: 2_500_000,
    });
    expect(exchangeReq.refusals).toEqual([]);
    expect(exchangeReq.request).toMatchObject({
      universe: { exchange: 'NSE', seriesIn: ['EQ', 'BE'] },
      filters: { minAverageTurnover: 2_500_000 },
    });
    expect(exchangeReq.request?.universe?.includeInactive).toBeUndefined();
    expect(exchangeReq.request?.targets).toBeUndefined();

    const inclReq = buildBacktestRequest(strategy(), {
      ...run,
      scope: { kind: 'exchange', exchange: 'NSE', seriesIn: ['EQ'], includeInactive: true },
    });
    expect(inclReq.refusals).toEqual([]);
    expect(inclReq.request?.universe).toEqual({ exchange: 'NSE', seriesIn: ['EQ'], includeInactive: true });

    const tooMany = Array.from({ length: 5_001 }, (_, i) => ({ exchange: 'NSE', symbol: `S${i}` }));
    const refused = buildBacktestRequest(strategy(), {
      ...run,
      scope: { kind: 'watchlists', watchlistIds: [1], watchlistNames: ['Huge'], targets: tooMany },
    });
    expect(refused.request).toBeNull();
    expect(refused.refusals[0]?.field).toBe('targets');
    expect(refused.refusals[0]?.message).toContain('5,001');
  });

  it('never leaves out a stop that was typed wrong', () => {
    expect(refusalsOf({ stopLossPct: parseTypedNumber('5 %') })).toEqual(['rules.stopLossPct: This is not a number.']);
    expect(refusalsOf({ stopLossPct: parseTypedNumber('-5') })).toEqual(['rules.stopLossPct: The stop must be above 0% and below 100%.']);
    expect(refusalsOf({ stopLossPct: parseTypedNumber(' ') })).toEqual([]);
  });

  it('refuses a rule that has no copy, because it cannot be calculated', () => {
    expect(refusalsOf({ entry: { kind: 'signalRule', ruleId: 'own:x', rule: null } })).toEqual(['entry.rule: This signal rule cannot be used in a backtest.']);
  });

  it('builds a pattern entry request and refuses empty pattern or pattern as exit (phase B4)', () => {
    const built = buildBacktestRequest(strategy({ entry: { kind: 'pattern', id: 'chart_double_bottom' } }), run);
    expect(built.refusals).toEqual([]);
    expect(built.request?.entry).toEqual({ kind: 'pattern', id: 'chart_double_bottom' });
    expect(built.request?.rules.includeDividends).toBeUndefined();
    const withDivs = buildBacktestRequest(strategy({ includeDividends: true }), run);
    expect(withDivs.refusals).toEqual([]);
    expect(withDivs.request?.rules.includeDividends).toBe(true);
    expect(refusalsOf({ entry: { kind: 'pattern', id: '' } })).toEqual(['entry.id: Choose a pattern.']);
    expect(refusalsOf({ exit: { kind: 'pattern', id: 'chart_double_bottom' } })).toEqual([
      'exit.id: A pattern can be used only as an entry, not as an exit.',
    ]);
  });

  it('builds intraday requests with squareOffMinute and refuses exchange, patterns, dividends, and turnover filter (phase B5)', () => {
    const ok = buildBacktestRequest(strategy(), { ...run, timeFrame: '5m', squareOffMinute: 915 });
    expect(ok.refusals).toEqual([]);
    expect(ok.request).toMatchObject({ timeFrame: '5m', squareOffMinute: 915 });

    const refused = buildBacktestRequest(
      strategy({ entry: { kind: 'pattern', id: 'candle_hammer_bullish' }, includeDividends: true }),
      {
        ...run,
        scope: { kind: 'exchange', exchange: 'NSE', seriesIn: ['EQ'] },
        minAverageTurnover: 1_000_000,
        timeFrame: '5m',
        squareOffMinute: null,
      },
    );
    expect(refused.request).toBeNull();
    expect(refused.refusals.map((r) => r.field)).toEqual(
      expect.arrayContaining(['squareOffMinute', 'universe.exchange', 'entry.id', 'rules.includeDividends', 'filters.minAverageTurnover']),
    );
  });

  it('reconstructs an unsaved strategy from a saved run request and warns on formula expressions (phase B6)', () => {
    const req = buildBacktestRequest(
      strategy({
        entry: { kind: 'pattern', id: 'chart_double_bottom' },
        exit: { kind: 'signalRule', ruleId: 'own:r1', rule },
        stopLossPct: 4,
        targetPct: 12,
        maxHoldingBars: 20,
        includeDividends: true,
      }),
      run,
    ).request!;
    const fromPattern = strategyFromRequest(req, 'fresh-1', 'Saved pattern run');
    expect(fromPattern.warnings).toEqual([]);
    expect(fromPattern.strategy).toMatchObject({
      id: 'fresh-1',
      name: 'Saved pattern run',
      entry: { kind: 'pattern', id: 'chart_double_bottom' },
      exit: { kind: 'signalRule', ruleId: 'own:r1', rule },
      stopLossPct: 4,
      targetPct: 12,
      maxHoldingBars: 20,
      includeDividends: true,
    });

    const formulaReq = buildBacktestRequest(
      strategy({ entry: { kind: 'formula', formula: 'BUY = close > sma(close, 20)', condition: 'BUY' } }),
      run,
    ).request!;
    const fromFormula = strategyFromRequest(formulaReq, 'fresh-2', 'Saved formula run');
    expect(fromFormula.warnings).toHaveLength(1);
    expect(fromFormula.warnings[0]).toContain('entry formula');
    expect(fromFormula.strategy.entry).toEqual({ kind: 'formula', formula: '', condition: '' });
  });

  it('reads the numbers people type', () => {
    expect(['1,00,000', '100,000', '0.1', '.5', '5.', '', '0,10', '1,0', 'abc', '1e5', '1 000'].map(parseTypedNumber))
      .toEqual([100_000, 100_000, 0.1, 0.5, 5, null, Number.NaN, Number.NaN, Number.NaN, Number.NaN, Number.NaN]);
  });
});

describe('a formula', () => {
  const formula = '# a comment = 1\r\nLEN = 50 // the period\r\nMA = sma(close, LEN); GAP = close - MA\r\nBUY = crossover(close, MA)\r\nHOLD = GAP > 0';

  it('offers the assignments that give a yes or a no', () => {
    expect(formulaConditions(formula)).toEqual({ conditions: ['BUY', 'HOLD'], refusal: null });
  });

  it('is written out to the one condition that was chosen', () => {
    expect(formulaExpression(formula, 'BUY').expression).toEqual(compiled('crossover(close, sma(close, 50))'));
    expect(formulaExpression(formula, 'hold').expression).toEqual(compiled('(close - sma(close, 50)) > 0'));
  });

  it('keeps the order of its operations when a name is written out', () => {
    expect(formulaExpression('A = close + open\nR = A * 2 > 10', 'R').expression).toEqual(compiled('(close + open) * 2 > 10'));
  });

  it('takes a name for the line above that gave it, also when a price has that name', () => {
    expect(formulaExpression('Close = open\nR = close > 5', 'R').expression).toEqual(compiled('open > 5'));
    expect(formulaExpression('sma = 3\nR = sma(close, sma) > 5', 'R').expression).toEqual(compiled('sma(close, 3) > 5'));
  });

  it.each([
    ['', '', 'Type a formula'],
    ['A = close', '', 'boolean assignment'],
    ['R = close > 1', '', 'Choose which condition'],
    ['R = close > 1', 'S', 'no condition named S'],
    ['R = close > bogusfn(close)', 'R', 'Supported functions:'],
    ['R = close > ichimoku(close)', 'R', 'changes past values'],
    ['R = close > zigzag(close)', 'R', 'changes past values'],
    ['R = close > fractals(close)', 'R', 'changes past values'],
    ['R = close > auto_key_levels(close)', 'R', 'changes past values'],
    ['R = close > auto_trend(close)', 'R', 'changes past values'],
    ['R = close > ref(close, -1)', 'R', 'cannot look forward'],
    ['R = close >', 'R', 'line 1'],
  ])('%j with %j is refused in plain words', (text, condition, reason) => {
    const { expression, refusal } = formulaExpression(text, condition);
    expect(expression).toBeNull();
    expect(refusal).toContain(reason);
  });

  it('supports and/or, new functions, ref of any series, and the six chart indicators (phase B7)', () => {
    const joined = formulaExpression('BUY = close > sma(close, 50) and rsi(close, 14) < 40', 'BUY');
    expect(joined.refusal).toBeNull();
    expect(joined.expression).toEqual(
      compileNativeScannerExpression('close > sma(close, 50) and rsi(close, 14) < 40', { allowBacktesterExt: true }).expression,
    );
    expect(formulaExpression('BUY = close > open || high > ref(sma(high, 10), 2)', 'BUY').refusal).toBeNull();
    expect(formulaExpression('BUY = close > highest(high, 20) and atr(14) > 1', 'BUY').refusal).toBeNull();
    expect(formulaExpression('BUY = macd(close, 12, 26, 9) > macdsignal(close, 12, 26, 9) and adx(14) > 20', 'BUY').refusal).toBeNull();
    expect(formulaExpression('BUY = supertrenddir(10, 3) == 1 and stochk(14, 3, 3) < 80', 'BUY').refusal).toBeNull();
    expect(formulaExpression('BUY = close > bbupper(close, 20, 2) and abs(change(close, 2)) > min(1, max(0.5, 0.2))', 'BUY').refusal).toBeNull();
  });

  it('has an end when names double it again and again', () => {
    const lines = ['A0 = close', ...Array.from({ length: 40 }, (_, index) => `A${index + 1} = A${index} + A${index}`), 'R = A40 > 1'];
    expect(formulaExpression(lines.join('\n'), 'R').refusal).toBe('The formula is too long for a backtest.');
  });
});

describe('the reasons a signal rule cannot be used', () => {
  const macd = { id: 'm', kind: 'MACD', placement: 'pane', color: '#fff', fastPeriod: 12, slowPeriod: 26, signalPeriod: 9 } as unknown as OverlayIndicator;
  const rules: ChartSignalRule[] = [{ id: 'r', label: 'M', enabled: true, conditionType: 'crosses_above', seriesA: { indicatorId: 'm' }, seriesB: { staticValue: 0 } }];

  it('name the Backtester here and the intraday scan there', () => {
    expect(ownIntradayRules(rules, [macd], 'The Backtester')[0]!.refusal).toMatch(/The Backtester calculates only EMA, SMA and RSI\.$/);
    expect(ownIntradayRules(rules, [macd])[0]!.refusal).toMatch(/A scan of intraday bars calculates only EMA, SMA and RSI\.$/);
  });
});

describe('the smaller cases', () => {
  it('a comment can hold && or a word of the formula language, and && joins conditions in B7', () => {
    expect(formulaExpression('# buy when a && b\nBUY = close > open // or later', 'BUY').refusal).toBeNull();
    expect(formulaExpression('BUY = close > open && close > 5', 'BUY').refusal).toBeNull();
  });

  it('ref() supports both prices and computed series, and refuses negative lookback', () => {
    expect(formulaExpression('BUY = close > ref(sma(close, 5), 1)', 'BUY').refusal).toBeNull();
    expect(formulaExpression('BUY = close > ref(close, 1)', 'BUY').refusal).toBeNull();
    expect(formulaExpression('BUY = close > ref(sma(close, 5), -1)', 'BUY').refusal).toContain('cannot look forward');
  });

  it('a text that is no number is a change of an empty field', () => {
    const empty = newStrategy('s');
    expect(isSameStrategy(empty, { ...empty })).toBe(true);
    expect(isSameStrategy(empty, { ...empty, stopLossPct: Number.NaN })).toBe(false);
  });

  it('a formula that is too deep for the engine is refused in plain words', () => {
    expect(inPlainWords({ field: 'entry.expression.left', code: 'max-depth', message: 'entry.expression.left exceeds the maximum AST depth of 24.' }).message)
      .toBe('This formula is too long for the engine. Use fewer steps in one condition.');
    expect(inPlainWords({ field: 'rules', code: 'x', message: 'As it is.' }).message).toBe('As it is.');
  });
});

describe('V5 starter templates, formula chips, regime and price filters', () => {
  it('every starter template builds a valid request with zero refusals', () => {
    expect(BACKTEST_STARTER_TEMPLATES.length).toBeGreaterThanOrEqual(12);
    const ids = new Set(BACKTEST_STARTER_TEMPLATES.map((t) => t.id));
    for (const ictId of [
      'ict-model-2022',
      'ict-turtle-soup-model',
      'ict-power-of-three',
      'ict-ote-pullback',
      'ict-unicorn-model',
      'ict-mmbm',
      'ict-mmsm',
    ]) {
      expect(ids.has(ictId), ictId).toBe(true);
    }
    const intradayRun: BacktestRunInput = { ...run, timeFrame: '5m', squareOffMinute: 915 };
    for (const template of BACKTEST_STARTER_TEMPLATES) {
      const strategy = template.create(template.id);
      if (strategy.side === 'short') {
        // Preserves F6 daily NSE/BSE cash-shorting guardrail while running cleanly intraday.
        const dailyBuilt = buildBacktestRequest(strategy, run);
        expect(dailyBuilt.refusals.some((r) => r.field === 'rules.allowDailyCashShort'), template.name).toBe(true);
        const intradayBuilt = buildBacktestRequest(strategy, intradayRun);
        expect(intradayBuilt.refusals, `${template.name} (intraday)`).toEqual([]);
        expect(intradayBuilt.request, `${template.name} (intraday)`).not.toBeNull();
      } else {
        const built = buildBacktestRequest(strategy, run);
        expect(built.refusals, template.name).toEqual([]);
        expect(built.request, template.name).not.toBeNull();
      }
    }
  });

  it('every formula chip is non-empty and matches BACKTEST_FORMULA_FUNCTIONS', () => {
    expect(BACKTEST_FORMULA_CHIPS.length).toBe(BACKTEST_FORMULA_FUNCTIONS.length);
    const fnSet = new Set(BACKTEST_FORMULA_FUNCTIONS);
    for (const chip of BACKTEST_FORMULA_CHIPS) {
      expect(fnSet.has(chip.label), chip.label).toBe(true);
      expect(chip.snippet.trim().length, chip.label).toBeGreaterThan(0);
      expect(chip.description.trim().length, chip.label).toBeGreaterThan(0);
    }
  });

  it('validates and attaches regime, minClosePrice, and maxClosePrice filters', () => {
    const ok = buildBacktestRequest(strategy(), {
      ...run,
      minClosePrice: 50,
      maxClosePrice: 5000,
      regimeEnabled: true,
      regimeExchange: 'nse',
      regimeSymbol: 'nifty',
      regimeFormula: 'close > sma(close, 200)',
    });
    expect(ok.refusals).toEqual([]);
    expect(ok.request?.filters).toEqual({
      minClosePrice: 50,
      maxClosePrice: 5000,
      regime: {
        benchmark: { exchange: 'NSE', symbol: 'NIFTY' },
        expression: compileNativeScannerExpression('close > sma(close, 200)', { allowBacktesterExt: true }).expression,
      },
    });

    const bad = buildBacktestRequest(strategy(), {
      ...run,
      minClosePrice: 500,
      maxClosePrice: 100,
      regimeEnabled: true,
      regimeExchange: '',
      regimeSymbol: 'NIFTY',
      regimeFormula: 'sma(close, 20)',
    });
    expect(bad.request).toBeNull();
    expect(bad.refusals.map((r) => r.field)).toEqual(
      expect.arrayContaining(['filters.maxClosePrice', 'filters.regime.benchmark', 'filters.regime.expression']),
    );
  });

  it('enforces V6 short-side F6 guardrail and Both shortEntry requirement', () => {
    const refusedDaily = buildBacktestRequest(strategy({ side: 'short' }), run);
    expect(refusedDaily.request).toBeNull();
    expect(refusedDaily.refusals.map((r) => r.field)).toContain('rules.allowDailyCashShort');

    const okDaily = buildBacktestRequest(strategy({ side: 'short', allowDailyCashShort: true }), run);
    expect(okDaily.refusals).toEqual([]);
    expect(okDaily.request?.rules.side).toBe('short');
    expect(okDaily.request?.rules.allowDailyCashShort).toBe(true);

    const okIntraday = buildBacktestRequest(strategy({ side: 'short' }), { ...run, timeFrame: '5m', squareOffMinute: 915 });
    expect(okIntraday.refusals).toEqual([]);

    const missingShort = buildBacktestRequest(strategy({ side: 'both', allowDailyCashShort: true }), run);
    expect(missingShort.refusals.map((r) => r.field)).toContain('shortEntry');
  });

  it('builds Short only requests from shortEntry without requiring or leaking hidden entry/exit', () => {
    const shortEntry = { kind: 'formula' as const, formula: 'SHORT = crossunder(close, sma(close, 20))', condition: 'SHORT' };
    const shortExit = { kind: 'formula' as const, formula: 'COVER = crossover(close, sma(close, 20))', condition: 'COVER' };

    const dailyBuilt = buildBacktestRequest(
      { ...newStrategy('short-daily'), side: 'short', shortEntry, shortExit, allowDailyCashShort: true },
      run,
    );
    expect(dailyBuilt.refusals).toEqual([]);
    expect(dailyBuilt.request?.entry).toEqual(dailyBuilt.request?.shortEntry);
    expect(dailyBuilt.request?.exit).toBeUndefined();
    expect(dailyBuilt.request?.shortExit).toBeDefined();

    const intradayBuilt = buildBacktestRequest(
      { ...newStrategy('short-5m'), side: 'short', shortEntry, shortExit },
      { ...run, timeFrame: '5m', squareOffMinute: 915 },
    );
    expect(intradayBuilt.refusals).toEqual([]);
    expect(intradayBuilt.request?.entry).toEqual(intradayBuilt.request?.shortEntry);
    expect(intradayBuilt.request?.exit).toBeUndefined();

    const missingNewShort = buildBacktestRequest({ ...newStrategy('short-empty'), side: 'short', allowDailyCashShort: true }, run);
    expect(missingNewShort.request).toBeNull();
    expect(missingNewShort.refusals.map((r) => r.field)).toEqual(['shortEntry']);

    const switchedFromLong = buildBacktestRequest(
      strategy({
        side: 'short',
        exit: { kind: 'formula', formula: 'SELL = close < open', condition: 'SELL' },
        shortEntry,
        allowDailyCashShort: true,
      }),
      run,
    );
    expect(switchedFromLong.refusals).toEqual([]);
    expect(switchedFromLong.request?.entry).toEqual(switchedFromLong.request?.shortEntry);
    expect(switchedFromLong.request?.exit).toBeUndefined();

    const intradayPatternShort = buildBacktestRequest(
      { ...newStrategy('short-pat'), side: 'short', shortEntry: { kind: 'pattern', id: 'chart_double_bottom' } },
      { ...run, timeFrame: '5m', squareOffMinute: 915 },
    );
    expect(intradayPatternShort.request).toBeNull();
    expect(intradayPatternShort.refusals.map((r) => r.field)).toContain('shortEntry.id');

    const restored = strategyFromRequest(dailyBuilt.request!, 'restored', 'Short test');
    expect(restored.strategy.entry).toEqual({ kind: 'signalRule', ruleId: '', rule: null });
    expect(restored.warnings.filter((w) => w.includes('entry formula'))).toHaveLength(1);
  });

  it('emits secondarySymbol, refuses partial peer input, compiles ict_smt_div, and preserves F6 daily short refusal', () => {
    const smtFormula = { kind: 'formula' as const, formula: 'SMT = ict_smt_div(5, 2) == 1', condition: 'SMT' };
    expect(BACKTEST_FORMULA_FUNCTIONS).toContain('ict_smt_div');
    expect(BACKTEST_FORMULA_CHIPS.some((c) => c.label === 'ict_smt_div')).toBe(true);

    const built = buildBacktestRequest(
      strategy({ entry: smtFormula }),
      { ...run, secondaryExchange: ' nse ', secondarySymbol: ' banknifty ' },
    );
    expect(built.refusals).toEqual([]);
    expect(built.request?.secondarySymbol).toEqual({ exchange: 'NSE', symbol: 'BANKNIFTY' });

    const partial = buildBacktestRequest(
      strategy({ entry: smtFormula }),
      { ...run, secondaryExchange: 'NSE', secondarySymbol: '' },
    );
    expect(partial.request).toBeNull();
    expect(partial.refusals.map((r) => r.field)).toEqual(['secondarySymbol']);

    const shortDaily = buildBacktestRequest(
      { ...newStrategy('smt-short'), side: 'short', shortEntry: { kind: 'formula', formula: 'SMT = ict_smt_div(5, 2) == -1', condition: 'SMT' } },
      { ...run, secondaryExchange: 'NSE', secondarySymbol: 'BANKNIFTY' },
    );
    expect(shortDaily.request).toBeNull();
    expect(shortDaily.refusals.map((r) => r.field)).toContain('rules.allowDailyCashShort');
  });

  it('includes Phase ICT-0A starter templates that compile and build valid daily and 5m intraday requests', () => {
    const ids = BACKTEST_STARTER_TEMPLATES.map((tpl) => tpl.id);
    expect(new Set(ids).size).toBe(ids.length);

    const expectedIctIds = [
      'ict-turtle-soup-20',
      'ict-displacement-momentum',
      'ict-3bar-fvg-impulse',
      'ict-ipda-20-60-discount-reclaim',
    ];
    for (const id of expectedIctIds) {
      const tpl = BACKTEST_STARTER_TEMPLATES.find((item) => item.id === id);
      expect(tpl, id).toBeDefined();
      const draft = tpl!.create(tpl!.id);
      expect(draft.entry.kind, `${id} entry`).toBe('formula');
      expect(draft.exit?.kind, `${id} exit`).toBe('formula');
      if (draft.entry.kind === 'formula') {
        expect(formulaConditions(draft.entry.formula), `${id} entry conditions`).toMatchObject({ refusal: null });
        expect(formulaExpression(draft.entry.formula, draft.entry.condition).refusal, `${id} entry expression`).toBeNull();
      }
      if (draft.exit?.kind === 'formula') {
        expect(formulaConditions(draft.exit.formula), `${id} exit conditions`).toMatchObject({ refusal: null });
        expect(formulaExpression(draft.exit.formula, draft.exit.condition).refusal, `${id} exit expression`).toBeNull();
      }

      const daily = buildBacktestRequest(draft, run);
      expect(daily.refusals, `${id} daily`).toEqual([]);
      expect(daily.request?.entry.kind, `${id} daily entry`).toBe('expression');
      expect(daily.request?.exit?.kind, `${id} daily exit`).toBe('expression');

      const intraday = buildBacktestRequest(
        { ...draft, costPreset: 'nseIntraday', costModel: INDIA_COST_PRESETS.nseIntraday },
        { ...run, timeFrame: '5m', squareOffMinute: 915 },
      );
      expect(intraday.refusals, `${id} 5m`).toEqual([]);
      expect(intraday.request?.timeFrame, `${id} 5m tf`).toBe('5m');
      expect(intraday.request?.squareOffMinute, `${id} 5m sq`).toBe(915);
      expect(intraday.request?.rules.costModel?.kind, `${id} 5m costModel`).toBe('itemized');

      const delivery = buildBacktestRequest(
        { ...draft, costPreset: 'nseDelivery', costModel: INDIA_COST_PRESETS.nseDelivery },
        run,
      );
      expect(delivery.refusals, `${id} delivery`).toEqual([]);
      expect(delivery.request?.rules.costModel?.kind, `${id} delivery costModel`).toBe('itemized');
    }
  });
});
