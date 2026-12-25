import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readSignalLevel, RuleEditorForm } from '@/components/SignalSettingsDialog';
import type { ChartSignalRule, OverlayIndicator, SignalTarget } from '@/engine/types';
import { compileNativeCustomSignalRules } from '@/features/scanner/nativeCustomSignals';
import {
  openChartIndicators,
  rememberSignalIndicators,
  signalIndicatorName,
  signalIndicatorNames,
} from '@/features/signals/signalIndicators';
import { normalizeSignalRules, resetSignalRulesForTests, restoreSignalRules, saveSignalRules } from '@/features/signals/signalRules';
import { useUiStore } from '@/store/uiStore';

// Scanner part 7c: how the Signals window names indicators, and what a saved rule remembers of them.

const platform = vi.hoisted(() => ({ saved: {} as Record<string, unknown> }));
vi.mock('@/platform', async (importOriginal) => {
  const api = {
    getAppProfileSettings: async () => structuredClone(platform.saved),
    saveAppProfileSettings: async (next: Record<string, unknown>) => { platform.saved = JSON.parse(JSON.stringify(next)); },
  };
  return { ...await importOriginal<object>(), getDesktopApi: () => api, requireDesktopApi: () => api };
});

const indicator = (id: string, part: object): OverlayIndicator => ({ id, color: '#fff', placement: 'overlay', ...part }) as OverlayIndicator;
const EMA9 = indicator('0b0f5b1e-ema', { kind: 'EMA', period: 9 });
const RSI14 = indicator('7c-rsi', { kind: 'RSI', period: 14, placement: 'pane', source: 'close' });
const MACD = indicator('9d-macd', { kind: 'MACD', placement: 'pane', fastPeriod: 12, slowPeriod: 26, signalPeriod: 9 });
const rule = (seriesA: SignalTarget, seriesB: SignalTarget = { staticValue: 60 }): ChartSignalRule =>
  ({ id: 'r1', label: 'Mine', enabled: true, conditionType: 'crosses_above', seriesA, seriesB });

describe('the name of an indicator', () => {
  it('is what the user knows it by, without an id', () => {
    expect([EMA9, RSI14, MACD].map(signalIndicatorName)).toEqual(['EMA 9', 'RSI 14', 'MACD (12, 26, 9)']);
    expect(signalIndicatorName({ ...EMA9, source: 'high' } as OverlayIndicator)).toBe('EMA 9 of High');
    expect(signalIndicatorName({ ...EMA9, sourceIndicatorId: 'x' })).toBe('EMA 9 of another indicator');
    expect(signalIndicatorName(indicator('v', { kind: 'VWAP' }))).toBe('VWAP');
  });

  it('gets a number when a chart has two alike', () => {
    expect([...signalIndicatorNames([EMA9, RSI14, { ...EMA9, id: 'second' }])]).toEqual([
      ['0b0f5b1e-ema', 'EMA 9'], ['7c-rsi', 'RSI 14'], ['second', 'EMA 9 (2)'],
    ]);
  });
});

it('the indicators of the active chart come first, as a copied chart has the same ids', () => {
  const copy = { ...EMA9, period: 21 } as OverlayIndicator;
  const chartTabs = [{ id: 'one', indicators: [EMA9] }, { id: 'two', indicators: [copy, RSI14] }];
  expect(openChartIndicators({ chartTabs, activeChartTabId: 'two' })).toEqual([copy, RSI14, EMA9]);
  expect(openChartIndicators({ chartTabs, activeChartTabId: 'one' })[0]).toBe(EMA9);
});

describe('what a rule remembers', () => {
  const remembered = (target: SignalTarget, indicators: OverlayIndicator[]) => rememberSignalIndicators([rule(target)], indicators)[0]!.seriesA;

  it('is what its indicator is when the rule is saved', () => {
    const target = { indicatorId: EMA9.id };
    expect(remembered(target, [RSI14, EMA9])).toEqual({ ...target, indicator: { kind: 'EMA', period: 9 } });
    const old = { ...target, indicator: { kind: 'EMA', period: 5 } };
    expect(remembered(old, [EMA9]).indicator).toEqual({ kind: 'EMA', period: 9 });
    // Its chart is closed: what was known stays.
    expect(remembered(old, [])).toEqual(old);
    expect(remembered({ indicatorId: RSI14.id }, [RSI14]).indicator).toEqual({ kind: 'RSI', period: 14, source: 'close' });
    expect(remembered({ source: 'high' }, [EMA9])).toEqual({ source: 'high' });
  });

  it('is nothing when the indicator is more than its kind, period and price', () => {
    for (const more of [{ offset: 3 }, { timeframe: 'W' as const }, { sourceIndicatorId: 'x' }]) {
      const target = { indicatorId: EMA9.id, indicator: { kind: 'EMA', period: 9 } };
      expect(remembered(target, [{ ...EMA9, ...more }])).toEqual({ indicatorId: EMA9.id });
    }
  });

  it('does not change the rule for the chart and the Daily Scan', () => {
    const [saved] = rememberSignalIndicators([rule({ indicatorId: 'rsi_14' })], [{ ...RSI14, id: 'rsi_14' }]);
    expect(saved!.seriesA.indicator).toBeDefined();
    expect(compileNativeCustomSignalRules([saved!])).toEqual(compileNativeCustomSignalRules([rule({ indicatorId: 'rsi_14' })]));
  });
});

describe('saved rules', () => {
  beforeEach(() => {
    platform.saved = { eodAlertRules: [], eodAlertHistory: [] };
    useUiStore.setState({ signalRules: [] });
    resetSignalRulesForTests();
  });

  it('come back with what they remember', async () => {
    await saveSignalRules([rule({ indicatorId: EMA9.id })], [EMA9]);
    const expected = [{ ...rule({ indicatorId: EMA9.id }), seriesA: { indicatorId: EMA9.id, indicator: { kind: 'EMA', period: 9 } } }];
    expect(useUiStore.getState().signalRules).toEqual(expected);
    useUiStore.setState({ signalRules: [] });
    resetSignalRulesForTests();
    await restoreSignalRules();
    expect(useUiStore.getState().signalRules).toEqual(expected);
  });

  it('from before load unchanged, and a damaged memory costs only the memory', () => {
    const before = [rule({ indicatorId: EMA9.id }), { ...rule({ source: 'open' }), id: 'r2' }];
    expect(normalizeSignalRules(JSON.parse(JSON.stringify(before)))).toEqual(before);
    for (const damaged of [5, 'EMA', [], {}, { kind: 4 }, { kind: 'EMA', period: '9' }, { kind: 'EMA', source: 'volume' }, { kind: 'EMA', source: 'toString' }]) {
      expect(normalizeSignalRules([rule({ indicatorId: 'x', indicator: damaged as never })])).toEqual([rule({ indicatorId: 'x' })]);
    }
    // A field that only a later version knows is left alone in the rule and dropped from the memory.
    expect(normalizeSignalRules([rule({ indicatorId: 'x', indicator: { kind: 'EMA', period: 9, later: 1 } as never })])[0]!.seriesA.indicator)
      .toEqual({ kind: 'EMA', period: 9 });
  });
});

describe('the editor of a rule', () => {
  const draw = (one: ChartSignalRule, allIndicators: OverlayIndicator[] = [EMA9, RSI14, MACD]) =>
    renderToStaticMarkup(<RuleEditorForm rule={one} allIndicators={allIndicators} onSave={() => undefined} onCancel={() => undefined} />);

  it('names the indicators, and no id is in sight', () => {
    const html = draw(rule({ indicatorId: EMA9.id }));
    expect(html).toContain(`<option value="ind:${EMA9.id}" selected="">EMA 9</option>`);
    for (const name of ['RSI 14', 'MACD (12, 26, 9)']) expect(html).toContain(`>${name}</option>`);
    expect(html).not.toContain(`(${EMA9.id})`);
  });

  it('shows an indicator that is not on this chart, and does not call it Close', () => {
    const known = draw(rule({ indicatorId: 'gone', indicator: { kind: 'SMA', period: 30, source: 'high' } }));
    expect(known).toContain('<option value="ind:gone" selected="">SMA 30 of High (not on this chart)</option>');
    expect(draw(rule({ indicatorId: 'gone' }), [])).toContain('selected="">An indicator that is not on this chart</option>');
  });

  it('takes any number as a level', () => {
    const html = draw(rule({}, { staticValue: 1500.5 }));
    expect(html).toContain('<option value="static:other" selected="">Other level...</option>');
    expect(html).toMatch(/<input type="number" step="any" aria-invalid="false"[^>]* value="1500.5"/);
    expect(draw(rule({}, { staticValue: 70 }))).toContain('<option value="static:70" selected="">70 (Overbought)</option>');
    expect(draw(rule({}, { source: 'open' }))).not.toContain('type="number"');
    expect(['60', ' 1500.5 ', '-3', '0', '1e3'].map(readSignalLevel)).toEqual([60, 1500.5, -3, 0, 1000]);
    expect(['', ' ', '-', 'abc', '1,5', 'Infinity'].map(readSignalLevel)).toEqual([null, null, null, null, null, null]);
  });
});
