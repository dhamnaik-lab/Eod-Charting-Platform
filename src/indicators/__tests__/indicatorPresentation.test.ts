import { describe, expect, it, vi } from 'vitest';
import type { IndicatorPresentationSettings, OHLCBar, OverlayIndicator } from '@/engine/types';
import type { RenderableOverlay, RenderablePane } from '@/indicators/base';
import { evaluateSignalRules } from '@/engine/Signals';
import { createIndicatorFromCatalogId, createIndicatorFromKind, INDICATOR_CATALOG } from '@/indicators/catalog';
import { indicatorPlotRows } from '@/indicators/indicatorPlotRows';
import { bandFillOpacity } from '@/indicators/indicatorPresentation';
import { withPlotColor } from '@/indicators/indicatorSettingsDraft';
import {
  indicatorLegendTitle,
  indicatorMainColor,
  isIndicatorShownOnTimeframe,
  movingAverageOf,
  nextCustomLevelId,
  signalLineKeyOf,
} from '@/indicators/indicatorPresentation';
import { buildRenderableIndicators, INDICATOR_REGISTRY } from '@/indicators/registry';
import { getEligibleStudySourceChoices } from '@/indicators/studySourceChoices';
import { listOf } from '@/indicators/seriesValues';

const BARS: OHLCBar[] = Array.from({ length: 160 }, (_, index) => {
  const close = 100 + Math.sin(index / 6) * 12 + index * 0.1;
  const date = new Date(Date.UTC(2025, 0, 1) + index * 86_400_000);
  return {
    date: date.toISOString().slice(0, 10),
    timestamp: date.getTime(),
    open: close - 0.8,
    high: close + 1.5 + (index % 5) * 0.4,
    low: close - 1.7,
    close,
    volume: 1000 + index * 3,
  };
});

type Built = RenderableOverlay & RenderablePane;

function indicatorOf(kind: Parameters<typeof createIndicatorFromKind>[0], presentation?: IndicatorPresentationSettings, extra: object = {}): OverlayIndicator {
  return { ...createIndicatorFromKind(kind), id: kind.toLowerCase(), ...extra, ...(presentation ? { presentation } : {}) } as OverlayIndicator;
}

function draw(indicators: OverlayIndicator[], timeframe?: string): Built[] {
  const bundle = buildRenderableIndicators(BARS, indicators, { timeframe });
  return [...bundle.overlays, ...bundle.panes] as Built[];
}

describe('how an indicator is drawn', () => {
  it('adds an average to a one-line indicator, with a row and settings of its own', () => {
    const [rsi] = draw([indicatorOf('RSI', { smoothing: { type: 'SMA', length: 9 }, plots: { smoothing: { color: '#010203', lineWidth: 3 } } })]);
    expect(rsi.lines.map((line) => line.key)).toEqual(['rsi', 'smoothing']);
    expect(rsi.lines[1]).toMatchObject({ label: 'SMA 9', color: '#010203', lineWidth: 3 });
    const last = listOf(rsi.lines[0].values).slice(-9) as number[];
    expect(listOf(rsi.lines[1].values).at(-1)).toBeCloseTo(last.reduce((sum, value) => sum + value, 0) / 9, 10);
    const [hidden] = draw([indicatorOf('RSI', { smoothing: { type: 'EMA', length: 9 }, plots: { smoothing: { visible: false } } })]);
    expect(hidden.lines).toHaveLength(1);
    expect(draw([indicatorOf('MACD', { smoothing: { type: 'EMA', length: 9 } })])[0].lines).toHaveLength(2);
  });

  it('averages only over bars that have values, and starts again after a gap', () => {
    const values = [null, 1, 2, 3, null, 10, 20, 30, 40];
    expect(movingAverageOf(values, 'SMA', 2)).toEqual([null, null, 1.5, 2.5, null, null, 15, 25, 35]);
    expect(movingAverageOf(values, 'WMA', 2)).toEqual([null, null, 5 / 3, 8 / 3, null, null, 50 / 3, 80 / 3, 110 / 3]);
    expect(movingAverageOf(values, 'EMA', 3)).toEqual([null, null, null, 2, null, null, null, 20, 30]);
  });

  it('moves lines, fills, dots and columns by the shift, and nothing else', () => {
    const [plain] = draw([indicatorOf('BOLL')]);
    const [moved] = draw([indicatorOf('BOLL', { shift: 4 })]);
    expect(listOf(moved.lines[0].values)[60]).toBe(listOf(plain.lines[0].values)[56]);
    expect(listOf(moved.band!.upper)[60]).toBe(listOf(plain.band!.upper)[56]);
    const [macd] = draw([indicatorOf('MACD')]);
    const [macdMoved] = draw([indicatorOf('MACD', { shift: -3 })]);
    expect(listOf(macdMoved.histogram!.values)[80]).toBe(listOf(macd.histogram!.values)[83]);
    const [dots] = draw([indicatorOf('PSAR')]);
    expect(listOf(draw([indicatorOf('PSAR', { shift: 2 })])[0].points!.values)[80]).toBe(listOf(dots.points!.values)[78]);
  });

  it('fills between the highest and the lowest shown level', () => {
    const fill = { visible: true, color: '#102030', opacity: 0.25 };
    expect(draw([indicatorOf('RSI', { levelFill: fill })])[0].levelFill).toEqual({ from: 30, to: 70, color: 'rgba(16, 32, 48, 0.25)' });
    const widened = indicatorOf('RSI', { levelFill: fill, levels: [{ id: 'custom-1', value: 85 }, { id: 'oversold', value: 25 }] });
    expect(draw([widened])[0].levelFill).toMatchObject({ from: 25, to: 85 });
    expect(draw([indicatorOf('RSI', { levelFill: { ...fill, visible: false } })])[0].levelFill).toBeUndefined();
    const oneLeft = indicatorOf('RSI', { levelFill: fill, levels: [{ id: 'oversold', visible: false }] });
    expect(draw([oneLeft])[0].levelFill).toBeUndefined();
  });

  it('does not bring back level settings that the old window saved without any effect', () => {
    const saved = indicatorOf('CRSI', { levels: [{ id: 'oversold', value: 5 }, { id: 'overbought', visible: false }] });
    expect(draw([saved])[0].referenceLines).toEqual([30, 50, 70]);
  });

  it('gives a new level an id that no level has', () => {
    expect(nextCustomLevelId([])).toBe('custom-1');
    expect(nextCustomLevelId([{ id: 'oversold' }, { id: 'custom-1' }, { id: 'custom-7' }])).toBe('custom-8');
  });

  it('leaves an indicator away from the time frames it is hidden on, and still feeds others with it', () => {
    const rsi = indicatorOf('RSI', { timeframes: { minutes: false, D: true } });
    expect(isIndicatorShownOnTimeframe(rsi, '5m')).toBe(false);
    expect(isIndicatorShownOnTimeframe(rsi, '2h')).toBe(true);
    expect(isIndicatorShownOnTimeframe(rsi, 'D')).toBe(true);
    const average = indicatorOf('SMA', undefined, { sourceIndicatorId: 'rsi', sourcePlotKey: 'rsi', placement: 'pane' });
    const bundle = buildRenderableIndicators(BARS, [rsi, average], { timeframe: '5m' });
    expect(bundle.panes.map((pane) => pane.indicator.id)).toEqual(['sma']);
    expect(bundle.diagnostics).toBeUndefined();
    expect(draw([rsi, average], 'D')).toHaveLength(2);
  });

  it('keeps a hidden line as the source of another indicator and offers it as one', () => {
    const boll = indicatorOf('BOLL', { plots: { basis: { visible: false } } });
    const average = indicatorOf('EMA', undefined, { period: 5, sourceIndicatorId: 'boll', sourcePlotKey: 'boll-upper' });
    const [drawnBoll, drawnAverage] = draw([boll, average]);
    expect(drawnBoll.lines).toEqual([]);
    expect(listOf(drawnAverage.lines[0].values).filter((value) => value !== null).length).toBeGreaterThan(100);
    const keys = getEligibleStudySourceChoices(BARS, [boll, average], average).map((choice) => choice.plotKey);
    expect(keys).toEqual(['boll-mid', 'boll-upper', 'boll-lower']);
  });

  it('writes the legend title with the parts that are switched on', () => {
    expect(indicatorLegendTitle(indicatorOf('RSI'))).toBe('RSI(14)');
    expect(indicatorLegendTitle(indicatorOf('RSI', { legendInputs: false }))).toBe('RSI');
    expect(indicatorLegendTitle(indicatorOf('RSI', { legendName: false }))).toBe('14');
    expect(indicatorLegendTitle(indicatorOf('RSI', { legendName: false, legendInputs: false }))).toBe('');
    expect(indicatorLegendTitle(indicatorOf('RVI_VOL', { legendInputs: false }))).toBe('RVI(Vol)');
    const [rsi] = draw([indicatorOf('RSI', { legendInputs: false, decimals: 0, scaleValue: false })]);
    expect(rsi).toMatchObject({ title: 'RSI', decimals: 0, scaleValue: false });
    expect(rsi.lines[0].label).toBe('RSI');
  });

  it('reads an old plot type and opacity only where the chart followed them', () => {
    const old = { plotStyle: 'histogram' as const, opacity: 0.2, lineWidth: 3 };
    const lineOf = (kind: Parameters<typeof createIndicatorFromKind>[0], id: string, settings: object) =>
      [...draw([indicatorOf(kind, { plots: { [id]: settings } })])][0].lines.find((line) => line.key === id || id === 'line')!;
    for (const [kind, id] of [['ADX', 'adx'], ['BOLL', 'boll-mid'], ['ICHIMOKU', indicatorPlotRows('ICHIMOKU')![0].key], ['MACD', 'macd-main']] as const) {
      const row = indicatorPlotRows(kind)!.find((item) => item.key === id)!;
      const line = [...draw([indicatorOf(kind, { plots: { [row.id]: old } })])][0].lines.find((item) => item.key === id)!;
      expect([line.lineWidth, line.plotStyle, line.opacity], kind).toEqual([3, undefined, undefined]);
      const chosen = [...draw([indicatorOf(kind, { plots: { [row.id]: { ...old, plotType: 'area' } } })])][0].lines.find((item) => item.key === id)!;
      expect(chosen.plotStyle, kind).toBe('area');
    }
    // Supertrend followed both, but drew columns and areas as a line.
    expect(lineOf('SUPERTREND', 'line', old)).toMatchObject({ opacity: 0.2, lineWidth: 3 });
    expect(lineOf('SUPERTREND', 'line', old).plotStyle).not.toBe('histogram');
    expect(lineOf('SUPERTREND', 'line', { plotStyle: 'stepline' }).plotStyle).toBe('stepline');
  });

  it('gives fills their real opacity, also with a color that has one of its own', () => {
    expect(draw([indicatorOf('BOLL')])[0].band).toMatchObject({ color: '#ef5350', opacity: 0.13, visible: true });
    expect(draw([indicatorOf('BOLL', undefined, { color: 'rgba(1, 2, 3, 0.4)' })])[0].band).toMatchObject({ opacity: 0.4 });
    expect(draw([indicatorOf('BOLL', { plots: { band: { fillOpacity: 0.6 } } })])[0].band).toMatchObject({ opacity: 0.6 });
    // The old slider changed nothing, so what it saved must not suddenly cover the candles.
    expect(draw([indicatorOf('BOLL', { plots: { band: { opacity: 1 } } })])[0].band).toMatchObject({ opacity: 0.13 });
  });

  it('gives the cloud two colors, and one when the old window saved one', () => {
    expect(draw([indicatorOf('ICHIMOKU')])[0].band).toMatchObject({
      color: 'rgba(38, 166, 154, 0.2)', opacity: 0.2, downColor: 'rgba(239, 83, 80, 0.2)', downOpacity: 0.2,
    });
    expect(draw([indicatorOf('ICHIMOKU', { plots: { cloud: { color: '#112233' } } })])[0].band).toMatchObject({
      color: '#112233', downColor: '#112233', opacity: 0.13, downOpacity: 0.13,
    });
  });

  it('shows the color of the first shown line in lists', () => {
    expect(indicatorMainColor(indicatorOf('SMA', undefined, { color: '#abcdef' }))).toBe('#abcdef');
    expect(indicatorMainColor(indicatorOf('BOLL', { plots: { basis: { color: '#00ff00' } } }))).toBe('#00ff00');
    expect(indicatorMainColor(indicatorOf('MACD', { plots: { macd: { visible: false } } }))).toBe('#ffd166');
    expect(indicatorMainColor(indicatorOf('SUPERTREND', { plots: { up: { color: '#0a0b0c' } } }))).toBe('#0a0b0c');
  });

  it('does not calculate again when only the drawing changes', () => {
    const build = vi.spyOn(INDICATOR_REGISTRY, 'EMA');
    try {
      const ema = indicatorOf('EMA', undefined, { period: 23 });
      draw([ema]);
      expect(build).toHaveBeenCalledTimes(1);
      const [red] = draw([{ ...ema, color: '#ff0000' } as OverlayIndicator]);
      const [wide] = draw([{ ...ema, presentation: { plots: { ema: { lineWidth: 4 } }, shift: 1 } } as OverlayIndicator]);
      expect(red.lines[0].color).toBe('#ff0000');
      expect(wide.lines[0].lineWidth).toBe(4);
      expect(build).toHaveBeenCalledTimes(1);
      draw([{ ...ema, period: 24 } as OverlayIndicator]);
      expect(build).toHaveBeenCalledTimes(2);
    } finally {
      build.mockRestore();
    }
  });
});

describe('inputs that changed nothing before', () => {
  const histogramColors = (indicator: OverlayIndicator) => draw([indicator])[0].histogram!.colorValues;

  it('QQE Mod: the first QQE and its band choose the strong columns', () => {
    const base = histogramColors(indicatorOf('QQE_MOD'));
    for (const change of [
      { rsiLengthPrimary: 14 }, { rsiSmoothingPrimary: 12 }, { qqeFactorPrimary: 0.6 },
      { bollingerLength: 8 }, { bollingerMultiplier: 3 },
    ]) {
      expect(histogramColors(indicatorOf('QQE_MOD', undefined, change)), JSON.stringify(change)).not.toEqual(base);
    }
  });

  it('Squeeze Momentum: the band and channel settings move the dots on the zero line', () => {
    const dots = (change: object) => {
      const line = draw([indicatorOf('SQUEEZE_MOMENTUM', undefined, change)])[0].lines[0];
      expect(line).toMatchObject({ key: 'sqz_state', plotStyle: 'circles', readout: false });
      return line.colorValues;
    };
    const base = dots({});
    expect(new Set(base)).toEqual(new Set([null, '#787B86']));
    expect(dots({ bbMult: 0.5 })).not.toEqual(base);
    expect(dots({ kcMult: 4 })).not.toEqual(base);
    expect(dots({ bbLength: 6, kcMult: 2.4 })).not.toEqual(dots({ kcMult: 2.4 }));
  });

  it('McGinley: the factor sets the pace, and the usual factor keeps the line as it was', () => {
    const line = (k: number) => draw([indicatorOf('MCGINLEY', undefined, { k })])[0].lines[0].values as number[];
    const usual = line(0.6);
    let expected = BARS[0].close;
    for (let index = 1; index < BARS.length; index += 1) {
      const close = BARS[index].close;
      expected += (close - expected) / (14 * (close / expected) ** 4);
    }
    expect(usual.at(-1)).toBeCloseTo(expected, 8);
    const distance = (values: number[]) => values.reduce((sum, value, index) => sum + Math.abs(value - BARS[index].close), 0);
    expect(distance(line(0.3))).toBeLessThan(distance(usual));
    expect(distance(line(1.2))).toBeGreaterThan(distance(usual));
  });

  it('SuperTrend AI takes the down color in a fall', () => {
    const line = draw([indicatorOf('SUPERTREND_AI', undefined, { downColor: '#00000f' })])[0].lines[0];
    expect(new Set(line.colorValues?.filter(Boolean))).toEqual(new Set(['#26A69A', '#00000f']));
  });

  it('an average of another kind moves the middle of the bands and keeps their width', () => {
    const [sma] = draw([indicatorOf('BOLL')]);
    const [ema] = draw([indicatorOf('BOLL', undefined, { maType: 'EMA' })]);
    const width = (built: Built) => (listOf(built.band!.upper).at(-1) as number) - (listOf(built.band!.lower).at(-1) as number);
    expect(listOf(ema.lines[0].values).at(-1)).not.toBeCloseTo(listOf(sma.lines[0].values).at(-1) as number, 3);
    expect(width(ema)).toBeCloseTo(width(sma), 8);
  });

  it.each(['STOCHRSI', 'KAMA', 'HMA', 'CMO', 'TRIX', 'DPO', 'COPPOCK', 'ALMA', 'APO', 'PPO', 'MA_CROSS', 'MA_RIBBON'] as const)(
    '%s reads the price it is told to', (kind) => {
      const last = (source: string) => listOf(draw([indicatorOf(kind, undefined, { source, period4: 60 })])[0].lines[0].values).slice(-20);
      expect(last('high')).not.toEqual(last('close'));
    });
});

describe('a signal rule that names an indicator and no line of it', () => {
  // The Signals window saves only the indicator. The rule read the last line that the chart showed.
  const LAST_SHOWN_LINE: Record<string, string | null> = {'sma': 'sma', 'ema': 'ema', 'wma': 'wma', 'wema': 'wema', 'dema': 'dema', 'tema': 'tema', 'lsma': 'lsma', 'vwma': 'vwma', 'mcginley': 'mcginley', 'alligator': 'lips', 'ma_cross': 'slow', 'ma_ribbon': 'ma4', 'vwap': 'vwap', 'boll': 'boll-mid', 'psar': null, 'supertrend': 'st', 'rsi': 'rsi', 'macd': 'macd-sig', 'stoch': 'stoch-d', 'roc': 'roc', 'cci': 'cci', 'willr': 'willr', 'mom': 'mom', 'atr': 'atr', 'adx': 'adx-minus', 'aroon': 'aroon-down', 'mfi': 'mfi', 'obv': 'obv', 'cmf': 'cmf', 'kama': 'kama', 'ultimate': 'ultimate', 'hma': 'hma', 'alma': 'alma', 'bop': 'bop', 'cmo': 'cmo', 'avgprice': 'avgprice', 'medprice': 'medprice', 'typprice': 'typprice', 'wclprice': 'wclprice', 'trix': 'trix', 'apo': 'apo', 'ppo': 'ppo', 'dpo': 'dpo', 'ao': null, 'tsi': 'signal', 'crsi': 'crsi', 'rvi': 'signal', 'fisher': 'trigger', 'smi_ergodic': 'signal', 'smi_ergodic_osc': null, 'pring_special_k': 'special_k', 'rci': 'signal', 'woodies_cci': 'wcci-turbo', 'ichimoku': 'chikou', 'keltner': 'mid', 'envelope': 'lower', 'hv': 'hv', 'stdev': 'stdev', 'rvi_vol': 'signal', 'chande_kroll': 'stopShort', 'volatility_stop': 'shortStop', 'ulcer_index': 'ulcer', 'chop': 'chop', 'chop_zone': null, 'bbtrend': null, 'donchian': 'mid', 'zigzag': 'zigzag', 'elder_ray': 'bear', 'coppock': 'coppock', 'force_index': 'fi', 'vol_osc': 'vol_osc', 'chaikin_osc': 'chaikin_osc', 'kvo': 'signal', 'pvt': 'pvt', 'pvi': 'signal', 'nvi': 'signal', 'cvd': 'cvd_line', 'volume_delta': null, 'rvol': null, 'up_down_vol': 'delta', 'net_volume': null, 'eom': 'eom', 'mass_index': 'mass', 'twap': 'twap', 'adr': 'adr', 'auto_key_levels': 'lvl_5', 'auto_trend': 'sup_trend', 'fractals': 'down_fractal', 'trend_strength': 'trend_strength', 'rci_ribbon': 'long_rci', 'bb_width': 'bb_width', 'bb_pct_b': 'bb_pct_b', 'kst': 'kst-sig', 'vortex': 'vminus', 'patterns': null, 'cpr': 'bc', 'stochrsi': 'd', 'avwap': 'avwap', 'ut_bot': 'ut_bot', 'waddah_attar': 'dead_zone', 'squeeze_momentum': null, 'wavetrend': 'wt2', 'qqe_mod': 'secondary_trend', 'chandelier_exit': 'short_stop', 'ssl_channel': 'ssl_down', 'ripster_ema_clouds': 'ema_l3', 'alpha_trend': 'alpha_lag', 'vfi': 'signal', 'half_trend': 'atr_low', 'linreg_channel': 'lower', 'supertrend_ai': 'st_ama', 'order_blocks': 'bear_bot', 'fvg': 'bear_avg', 'market_cipher_b': 'vwap', 'range_filter_dw': 'lower', 'donchian_ribbon': null, 'trendlines_breaks': 'lower', 'cm_vix_fix': 'range_high', 'ict_market_structure': 'swingLow', 'ict_bos': 'swingLow', 'ict_choch': 'swingLow', 'ict_mss': 'swingLow', 'ict_cisd': 'bearOpen', 'ict_displacement': null, 'ict_liquidity': 'eql', 'ict_liquidity_sweep': 'ssl', 'ict_liquidity_run': 'ssl', 'ict_premium_discount': 'rangeLow', 'ict_ipda': 'ipdaLongLow', 'ict_daily_bias': 'biasRef', 'ict_dol': 'dol', 'ict_fvg': 'fvgCe', 'ict_ifvg': null, 'ict_bpr': null, 'ict_volume_imbalance': null, 'ict_liquidity_void': null, 'ict_order_block': null, 'ict_breaker_block': null, 'ict_mitigation_block': null, 'ict_rejection_block': null, 'ict_model_2022': 'sslTarget', 'ict_turtle_soup': 'refLow', 'ict_power_of_three': null, 'ict_ote': null, 'ict_unicorn': null, 'ict_mmbm': 'htfEq', 'ict_mmsm': 'htfEq', 'ict_smt_divergence': 'smt_level'};

  /** The line whose values the rule compares: a rule with that line by name gives the same marks. */
  const lineOfRule = (indicator: OverlayIndicator): string | undefined => {
    const bundle = buildRenderableIndicators(BARS, [indicator], { presented: false });
    const marksOf = (plotKey?: string) => JSON.stringify(evaluateSignalRules(BARS, bundle, [{
      id: 'r', name: 'r', enabled: true, conditionType: 'crosses_above',
      seriesA: { type: 'price', source: 'close' }, seriesB: { type: 'indicator', indicatorId: indicator.id, ...(plotKey ? { plotKey } : {}) },
    } as never], [indicator]));
    const lines = [...bundle.overlays, ...bundle.panes][0].lines;
    const marks = marksOf();
    // The last of the lines with these marks, since lines far from the price give none.
    return lines.filter((line) => marksOf(line.key) === marks).at(-1)?.key;
  };

  it.each([['BOLL', 'boll-mid'], ['KELTNER', 'mid'], ['DONCHIAN', 'mid']] as const)('reads the middle line of %s, not a band that starts hidden', (kind, key) => {
    expect(lineOfRule(indicatorOf(kind))).toBe(key);
  });

  it('reads the line that the version before read, for every indicator', () => {
    const read = Object.fromEntries(INDICATOR_CATALOG.map((item) => {
      const indicator = { ...createIndicatorFromCatalogId(item.id), id: 'x' } as OverlayIndicator;
      const compareSeriesMap = item.kind === 'ICT_SMT_DIVERGENCE'
        ? new Map([['NSE:PEER', BARS]])
        : undefined;
      const bundle = buildRenderableIndicators(BARS, [indicator], { presented: false, compareSeriesMap });
      return [item.id, signalLineKeyOf(indicator, [...bundle.overlays, ...bundle.panes][0].lines) ?? null];
    }));
    expect(read).toEqual(LAST_SHOWN_LINE);
  });

  it('passes over a line that the user hid, unless every line is hidden', () => {
    const hide = (...ids: string[]) => ({ plots: Object.fromEntries(ids.map((id) => [id, { visible: false }])) });
    const keyOf = (indicator: OverlayIndicator) => {
      const bundle = buildRenderableIndicators(BARS, [indicator], { presented: false });
      return signalLineKeyOf(indicator, [...bundle.overlays, ...bundle.panes][0].lines);
    };
    expect(keyOf(indicatorOf('MACD'))).toBe('macd-sig');
    expect(keyOf(indicatorOf('MACD', hide('signal')))).toBe('macd-main');
    expect(keyOf(indicatorOf('ADX', hide('plusDI', 'minusDI')))).toBe('adx');
    expect(keyOf(indicatorOf('MACD', hide('macd', 'signal', 'histogram')))).toBe('macd-sig');
  });
});

describe('a new color for a fill', () => {
  it('leaves its opacity, also when that came from the color before', () => {
    const cloud = indicatorPlotRows('ICHIMOKU')!.find((row) => row.type === 'band')!;
    const blue = withPlotColor(indicatorOf('ICHIMOKU'), cloud, cloud.colors[0], '#0000ff');
    expect(draw([blue])[0].band).toMatchObject({ color: '#0000ff', opacity: 0.2, downOpacity: 0.2 });
    // Nothing is written where the opacity stays by itself.
    const band = indicatorPlotRows('BOLL')!.find((row) => row.type === 'band')!;
    const red = withPlotColor(indicatorOf('BOLL'), band, band.colors[0], '#ff0000');
    expect(red.presentation?.plots?.[band.id]).not.toHaveProperty('fillOpacity');
    expect(bandFillOpacity(undefined, '#ff0000')).toBe(0.13);
  });
});
