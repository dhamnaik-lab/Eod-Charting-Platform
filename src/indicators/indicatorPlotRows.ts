import type { DrawingLineStyle, IndicatorPlotSettings, OverlayIndicator, PlotStyle } from '@/engine/types';

/**
 * What each indicator draws, one row per line, column set, fill, dot set or mark set.
 *
 * The settings window shows these rows, and `indicatorPresentation.ts` applies what was set on them.
 * `indicatorPlotRows.test.ts` builds every indicator and checks that each drawn part has its row and
 * that each control of a row changes the drawing, so no control can do nothing.
 */

export type IndicatorPlotRowType = 'line' | 'histogram' | 'band' | 'points' | 'markers' | 'zones';

export interface IndicatorPlotRowColor {
  id: string;
  label: string;
  /** The color the indicator's builder draws with when none is set. It also tells the states of a plot apart. */
  value: string;
  /** The indicator's own field that holds this color, if it has one. */
  key?: string;
  /** Where the color is kept in the plot's settings. Others are kept in `colors`, by their id. */
  slot?: 'color' | 'secondaryColor' | 'positiveColor' | 'negativeColor';
  /** Follows another color of this row at half its strength until it is set itself. */
  fadeOf?: string;
}

export interface IndicatorPlotRow {
  /** Id in `presentation.plots`. */
  id: string;
  type: IndicatorPlotRowType;
  label: string;
  /** Key of the drawn series. A `*` at the end stands for any ending; those series are told apart by color. */
  key: string;
  /** The first color is the main one. A plot that changes color by state has one per state. */
  colors: IndicatorPlotRowColor[];
  lineWidth?: number;
  lineStyle?: DrawingLineStyle;
  /** How the values are drawn when no plot type was chosen. Omitted means a line. */
  plotStyle?: PlotStyle;
  /** Not drawn until it is ticked. */
  hidden?: boolean;
  /** The color field also colors other rows, so a change here is kept with the plot. */
  shared?: boolean;
}

type RowExtras = Partial<Pick<IndicatorPlotRow, 'type' | 'key' | 'lineStyle' | 'lineWidth' | 'plotStyle' | 'hidden' | 'shared'>>;

function lineRow(
  id: string,
  label: string,
  color: string,
  colorKey: string | undefined,
  lineWidth: number,
  extras: RowExtras = {},
): IndicatorPlotRow {
  return {
    id,
    type: 'line',
    label,
    key: id,
    colors: [{ id: 'color', label: 'Color', value: color, key: colorKey, slot: 'color' }],
    lineWidth,
    ...extras,
  };
}

function statesRow(
  id: string,
  type: IndicatorPlotRowType,
  label: string,
  colors: IndicatorPlotRowColor[],
  extras: RowExtras = {},
): IndicatorPlotRow {
  return { id, type, label, key: id, colors, ...extras };
}

function bandRow(id: string, label: string, color: string, colorKey: string | undefined, extras: RowExtras = {}): IndicatorPlotRow {
  return {
    id,
    type: 'band',
    label,
    key: id,
    colors: [{ id: 'color', label: 'Color', value: color, key: colorKey, slot: 'color' }],
    ...extras,
  };
}

export const INDICATOR_PLOT_ROWS: Record<OverlayIndicator['kind'], IndicatorPlotRow[]> = {
  SMA: [lineRow('sma', 'SMA', '#4a9edd', 'color', 1.8)],
  EMA: [lineRow('ema', 'EMA', '#26a69a', 'color', 1.8)],
  WMA: [lineRow('wma', 'WMA', '#7a8cff', 'color', 1.8)],
  WEMA: [lineRow('wema', 'WEMA', '#70c1ff', 'color', 1.8)],
  DEMA: [lineRow('dema', 'DEMA', '#ff9f43', 'color', 1.8)],
  TEMA: [lineRow('tema', 'TEMA', '#ff6b6b', 'color', 1.8)],
  LSMA: [lineRow('lsma', 'LSMA', '#FF6D00', 'color', 1.8)],
  VWMA: [lineRow('vwma', 'VWMA', '#2962FF', 'color', 1.8)],
  MCGINLEY: [lineRow('mcginley', 'McGinley', '#2962FF', 'color', 1.8)],
  ALLIGATOR: [
    lineRow('jaw', 'Jaw', '#2962FF', 'jawColor', 1.5),
    lineRow('teeth', 'Teeth', '#E91E63', 'teethColor', 1.5),
    lineRow('lips', 'Lips', '#66BB6A', 'lipsColor', 1.5),
  ],
  MA_CROSS: [
    lineRow('fast', 'Fast average', '#FF6D00', 'fastColor', 1.5),
    lineRow('slow', 'Slow average', '#43A047', 'slowColor', 1.5),
    lineRow('cross', 'Cross marks', '#2962FF', 'crossColor', 1, { type: 'markers' }),
  ],
  MA_RIBBON: [
    lineRow('ma1', 'Average 1', '#f6c309', 'color1', 1.2),
    lineRow('ma2', 'Average 2', '#fb9800', 'color2', 1.2),
    lineRow('ma3', 'Average 3', '#fb6500', 'color3', 1.2),
    lineRow('ma4', 'Average 4', '#f60c0c', 'color4', 1.2),
  ],
  VWAP: [lineRow('vwap', 'VWAP', '#e0aaff', 'color', 1.8)],
  BOLL: [
    lineRow('basis', 'Middle', '#ef5350', 'color', 1, { key: 'boll-mid', shared: true }),
    lineRow('upper', 'Upper', '#ef5350', 'color', 1, { key: 'boll-upper', hidden: true, shared: true }),
    lineRow('lower', 'Lower', '#ef5350', 'color', 1, { key: 'boll-lower', hidden: true, shared: true }),
    bandRow('band', 'Fill', '#ef5350', 'color', { shared: true }),
  ],
  PSAR: [lineRow('points', 'Dots', '#ffd166', 'color', 1.8, { type: 'points' })],
  SUPERTREND: [
    statesRow('line', 'line', 'Line', [
      { id: 'up', label: 'Up', value: '#22c55e', key: 'upColor', slot: 'color' },
      { id: 'down', label: 'Down', value: '#ef4444', key: 'downColor', slot: 'secondaryColor' },
    ], { key: 'st', lineWidth: 2 }),
  ],
  RSI: [lineRow('rsi', 'RSI', '#6a9bcc', 'color', 1.8)],
  MACD: [
    lineRow('macd', 'MACD', '#6a9bcc', 'color', 1.8, { key: 'macd-main' }),
    lineRow('signal', 'Signal', '#ffd166', 'signalColor', 1.4, { key: 'macd-sig' }),
    statesRow('histogram', 'histogram', 'Histogram', [
      { id: 'up', label: 'Up', value: 'rgba(38, 166, 154, 0.75)', key: 'histogramPositiveColor', slot: 'positiveColor' },
      { id: 'down', label: 'Down', value: 'rgba(239, 83, 80, 0.75)', key: 'histogramNegativeColor', slot: 'negativeColor' },
    ], { key: 'macd-hist' }),
  ],
  STOCH: [
    lineRow('stoch-k', '%K', '#7bd389', 'color', 1.6),
    lineRow('stoch-d', '%D', '#ff9f1c', 'signalColor', 1.6),
  ],
  ROC: [lineRow('roc', 'ROC', '#7a8cff', 'color', 1.8)],
  CCI: [lineRow('cci', 'CCI', '#ff7b72', 'color', 1.8)],
  WILLR: [lineRow('willr', 'W%R', '#8ecae6', 'color', 1.8)],
  MOM: [lineRow('mom', 'MOM', '#ffd6a5', 'color', 1.8)],
  ATR: [lineRow('atr', 'ATR', '#ffa94d', 'color', 1.8)],
  ADX: [
    lineRow('adx', 'ADX', '#6a9bcc', 'color', 1.8),
    lineRow('plusDI', '+DI', '#7bd389', 'plusColor', 1.4, { key: 'adx-plus' }),
    lineRow('minusDI', '-DI', '#ff7b72', 'minusColor', 1.4, { key: 'adx-minus' }),
  ],
  AROON: [
    lineRow('aroon-up', 'Up', '#7bd389', 'upColor', 1.6),
    lineRow('aroon-down', 'Down', '#ff7b72', 'downColor', 1.6),
  ],
  MFI: [lineRow('mfi', 'MFI', '#b084f5', 'color', 1.8)],
  OBV: [lineRow('obv', 'OBV', '#9bf6ff', 'color', 1.8)],
  CMF: [lineRow('cmf', 'CMF', '#a9def9', 'color', 1.8)],
  KAMA: [lineRow('kama', 'KAMA', '#ff9f43', 'color', 1.8)],
  ULTIMATE: [lineRow('ultimate', 'UO', '#00b4d8', 'color', 1.8)],
  HMA: [lineRow('hma', 'HMA', '#00d2ff', 'color', 1.8)],
  ALMA: [lineRow('alma', 'ALMA', '#833ab4', 'color', 1.8)],
  BOP: [lineRow('bop', 'BOP', '#ff0080', 'color', 1.6)],
  CMO: [lineRow('cmo', 'CMO', '#f9d423', 'color', 1.8)],
  AVGPRICE: [lineRow('avgprice', 'AVGPRICE', '#ff7b72', 'color', 1.8)],
  MEDPRICE: [lineRow('medprice', 'MEDPRICE', '#7bdff2', 'color', 1.8)],
  TYPPRICE: [lineRow('typprice', 'TYPPRICE', '#b084f5', 'color', 1.8)],
  WCLPRICE: [lineRow('wclprice', 'WCLPRICE', '#f4d35e', 'color', 1.8)],
  TRIX: [lineRow('trix', 'TRIX', '#00b4d8', 'color', 1.8)],
  APO: [lineRow('apo', 'APO', '#26a69a', 'color', 1.8)],
  PPO: [lineRow('ppo', 'PPO', '#ff9f43', 'color', 1.8)],
  DPO: [lineRow('dpo', 'DPO', '#ef5350', 'color', 1.8)],
  AO: [
    statesRow('ao-hist', 'histogram', 'Columns', [
      { id: 'up', label: 'Up', value: '#009688', key: 'positiveColor' },
      { id: 'down', label: 'Down', value: '#F44336', key: 'negativeColor' },
    ]),
  ],
  TSI: [
    lineRow('tsi', 'TSI', '#2962FF', 'color', 1.8),
    lineRow('signal', 'Signal', '#E91E63', 'signalColor', 1.4),
  ],
  CRSI: [lineRow('crsi', 'CRSI', '#2962FF', 'color', 1.8)],
  RVI: [
    lineRow('rvi', 'RVI', '#008000', 'color', 1.8),
    lineRow('signal', 'Signal', '#FF0000', 'signalColor', 1.4),
  ],
  FISHER: [
    lineRow('fisher', 'Fisher', '#2962FF', 'color', 1.8),
    lineRow('trigger', 'Trigger', '#FF6D00', 'signalColor', 1.4),
  ],
  SMI_ERGODIC: [
    lineRow('smi', 'SMI', '#2962FF', 'color', 1.8),
    lineRow('signal', 'Signal', '#FF6D00', 'signalColor', 1.4),
  ],
  SMI_ERGODIC_OSC: [
    statesRow('smi-osc-hist', 'histogram', 'Columns', [
      { id: 'up', label: 'Up', value: '#26a69a', key: 'positiveColor' },
      { id: 'down', label: 'Down', value: '#FF5252', key: 'negativeColor' },
    ]),
  ],
  PRING_SPECIAL_K: [lineRow('special_k', 'Special K', '#2962FF', 'color', 1.8)],
  RCI: [
    lineRow('rci', 'RCI', '#2962FF', 'color', 1.8),
    lineRow('signal', 'Signal', '#E2CC00', 'signalColor', 1.4),
  ],
  WOODIES_CCI: [
    lineRow('wcci-main', 'CCI', '#F44336', 'cciColor', 1.6),
    lineRow('wcci-turbo', 'Turbo', '#009688', 'turboColor', 1.4),
    statesRow('wcci-hist', 'histogram', 'Columns', [
      { id: 'up', label: 'Up', value: '#009688', key: 'histogramPositiveColor' },
      { id: 'down', label: 'Down', value: '#F44336', key: 'histogramNegativeColor' },
    ]),
  ],
  ICHIMOKU: [
    lineRow('conversion', 'Conversion', '#00d2ff', 'conversionColor', 1.2, { key: 'tenkan' }),
    lineRow('base', 'Base', '#ff4d6d', 'baseColor', 1.2, { key: 'kijun' }),
    lineRow('spanA', 'Span A', '#00b4d8', undefined, 0.8, { key: 'senA' }),
    lineRow('spanB', 'Span B', '#ff4d6d', undefined, 0.8, { key: 'senB' }),
    lineRow('lagging', 'Lagging', '#ff9f43', 'laggingColor', 1, { key: 'chikou' }),
    statesRow('cloud', 'band', 'Cloud', [
      { id: 'up', label: 'Up', value: 'rgba(38, 166, 154, 0.2)', key: 'cloudUpColor', slot: 'color' },
      { id: 'down', label: 'Down', value: 'rgba(239, 83, 80, 0.2)', key: 'cloudDownColor', slot: 'secondaryColor' },
    ]),
  ],
  KELTNER: [
    lineRow('mid', 'Middle', '#00b4d8', 'color', 1, { shared: true }),
    lineRow('upper', 'Upper', '#00b4d8', 'color', 1, { hidden: true, shared: true }),
    lineRow('lower', 'Lower', '#00b4d8', 'color', 1, { hidden: true, shared: true }),
    bandRow('band', 'Fill', '#00b4d8', 'color', { shared: true }),
  ],
  ENVELOPE: [
    lineRow('basis', 'Middle', '#FF6D00', 'basisColor', 1.4),
    lineRow('upper', 'Upper', '#2962FF', 'upperColor', 1.2),
    lineRow('lower', 'Lower', '#2962FF', 'lowerColor', 1.2),
    bandRow('band', 'Fill', '#2196F3', undefined, { hidden: true }),
  ],
  HV: [lineRow('hv', 'HV', '#2962FF', 'color', 1.8)],
  STDEV: [lineRow('stdev', 'StDev', '#2962FF', 'color', 1.8)],
  RVI_VOL: [
    lineRow('rvi_vol', 'RVI (Vol)', '#7E57C2', 'color', 1.8),
    lineRow('signal', 'Signal', '#E2CC00', 'signalColor', 1.4),
  ],
  CHANDE_KROLL: [
    lineRow('stopLong', 'Long stop', '#2962FF', 'longColor', 1.4),
    lineRow('stopShort', 'Short stop', '#FF6D00', 'shortColor', 1.4),
  ],
  VOLATILITY_STOP: [
    lineRow('longStop', 'Long stop', '#089981', 'longColor', 1.8),
    lineRow('shortStop', 'Short stop', '#F23645', 'shortColor', 1.8),
  ],
  ULCER_INDEX: [lineRow('ulcer', 'Ulcer index', '#E91E63', 'color', 1.8)],
  CHOP: [lineRow('chop', 'CHOP', '#2962FF', 'color', 1.8)],
  CHOP_ZONE: [
    statesRow('chop-zone-hist', 'histogram', 'Columns', [
      { id: 'up4', label: 'Strong rise', value: '#26C6DA' },
      { id: 'up3', label: 'Rise', value: '#43A047' },
      { id: 'up2', label: 'Mild rise', value: '#A5D6A7' },
      { id: 'up1', label: 'Weak rise', value: '#009688' },
      { id: 'flat', label: 'Flat', value: '#FDD835' },
      { id: 'down1', label: 'Weak fall', value: '#FFB74D' },
      { id: 'down2', label: 'Mild fall', value: '#FF6D00' },
      { id: 'down3', label: 'Fall', value: '#E91E63' },
      { id: 'down4', label: 'Strong fall', value: '#D50000' },
    ]),
  ],
  BBTREND: [
    statesRow('bbtrend-hist', 'histogram', 'Columns', [
      { id: 'up', label: 'Up', value: '#089981', key: 'positiveColor' },
      { id: 'upWeak', label: 'Up, weaker', value: '#08998180', fadeOf: 'up' },
      { id: 'down', label: 'Down', value: '#F23645', key: 'negativeColor' },
      { id: 'downWeak', label: 'Down, weaker', value: '#F2364580', fadeOf: 'down' },
    ]),
  ],
  DONCHIAN: [
    lineRow('mid', 'Middle', '#9bf6ff', 'color', 1, { shared: true }),
    lineRow('upper', 'Upper', '#9bf6ff', 'color', 1, { hidden: true, shared: true }),
    lineRow('lower', 'Lower', '#9bf6ff', 'color', 1, { hidden: true, shared: true }),
    bandRow('band', 'Fill', '#9bf6ff', 'color', { shared: true }),
  ],
  ZIGZAG: [lineRow('zigzag', 'ZigZag', '#f9d423', 'color', 2)],
  ELDER_RAY: [
    lineRow('bull', 'Bull power', '#26a69a', 'bullColor', 1.4),
    lineRow('bear', 'Bear power', '#ef5350', 'bearColor', 1.4),
  ],
  COPPOCK: [lineRow('coppock', 'Coppock', '#ab47bc', 'color', 1.8)],
  FORCE_INDEX: [lineRow('fi', 'FI', '#ff9f43', 'color', 1.8)],
  VOL_OSC: [lineRow('vol_osc', 'Volume Osc', '#2962FF', 'color', 1.8)],
  CHAIKIN_OSC: [lineRow('chaikin_osc', 'Chaikin Osc', '#EC407A', 'color', 1.8)],
  KVO: [
    lineRow('kvo', 'KVO', '#2962FF', 'color', 1.8),
    lineRow('signal', 'Signal', '#43A047', 'signalColor', 1.4),
  ],
  PVT: [lineRow('pvt', 'PVT', '#2962FF', 'color', 1.8)],
  PVI: [
    lineRow('pvi', 'PVI', '#2962FF', 'color', 1.8),
    lineRow('signal', 'Signal', '#FF6D00', 'signalColor', 1.4),
  ],
  NVI: [
    lineRow('nvi', 'NVI', '#2962FF', 'color', 1.8),
    lineRow('signal', 'Signal', '#FF6D00', 'signalColor', 1.4),
  ],
  CVD: [
    lineRow('cvd_line', 'CVD', '#2962FF', undefined, 1.8),
    statesRow('cvd_hist', 'histogram', 'Columns', [
      { id: 'up', label: 'Up', value: '#26A69A', key: 'positiveColor' },
      { id: 'down', label: 'Down', value: '#EF5350', key: 'negativeColor' },
    ]),
  ],
  VOLUME_DELTA: [
    statesRow('vol_delta_hist', 'histogram', 'Columns', [
      { id: 'up', label: 'Up', value: '#26A69A', key: 'positiveColor' },
      { id: 'down', label: 'Down', value: '#EF5350', key: 'negativeColor' },
    ]),
  ],
  RVOL: [
    statesRow('rvol_hist', 'histogram', 'Columns', [
      { id: 'normal', label: 'Below 1', value: '#2962FF', key: 'color' },
      { id: 'above', label: '1 to 1.5', value: '#26A69A' },
      { id: 'high', label: 'Above 1.5', value: '#FF6D00' },
    ]),
  ],
  UP_DOWN_VOL: [
    lineRow('delta', 'Delta', '#2962FF', 'deltaColor', 1.8),
    statesRow('up_down_hist', 'histogram', 'Columns', [
      { id: 'up', label: 'Up', value: '#089981', key: 'upColor' },
      { id: 'down', label: 'Down', value: '#F23645', key: 'downColor' },
    ]),
  ],
  NET_VOLUME: [
    statesRow('net_vol_hist', 'histogram', 'Columns', [
      { id: 'up', label: 'Up', value: '#26A69A', key: 'positiveColor' },
      { id: 'down', label: 'Down', value: '#EF5350', key: 'negativeColor' },
    ]),
  ],
  EOM: [lineRow('eom', 'EOM', '#43A047', 'color', 1.8)],
  MASS_INDEX: [lineRow('mass', 'MASS', '#f4d35e', 'color', 1.8)],
  TWAP: [lineRow('twap', 'TWAP', '#DD7A28', 'color', 1.8)],
  ADR: [lineRow('adr', 'ADR', '#2962FF', 'color', 1.8)],
  AUTO_KEY_LEVELS: [
    lineRow('resistance', 'Resistance', '#F23645', 'resistanceColor', 1.2, { key: 'lvl_*' }),
    lineRow('support', 'Support', '#089981', 'supportColor', 1.2, { key: 'lvl_*' }),
  ],
  AUTO_TREND: [
    lineRow('res_trend', 'Resistance', '#F23645', 'resistanceColor', 1.8),
    lineRow('sup_trend', 'Support', '#089981', 'supportColor', 1.8),
  ],
  FRACTALS: [
    lineRow('up_fractal', 'Up', '#089981', 'upColor', 2, { plotStyle: 'circles' }),
    lineRow('down_fractal', 'Down', '#F23645', 'downColor', 2, { plotStyle: 'circles' }),
  ],
  TREND_STRENGTH: [lineRow('trend_strength', 'Strength', '#7E57C2', 'color', 1.8)],
  RCI_RIBBON: [
    lineRow('short_rci', 'Short', '#2962FF', 'shortColor', 1.6),
    lineRow('mid_rci', 'Middle', '#F23645', 'middleColor', 1.6),
    lineRow('long_rci', 'Long', '#089981', 'longColor', 1.6),
  ],
  BB_WIDTH: [lineRow('bb_width', 'Width', '#2962FF', 'color', 1.8)],
  BB_PCT_B: [lineRow('bb_pct_b', '%B', '#2962FF', 'color', 1.8)],
  KST: [
    lineRow('kst', 'KST', '#00d2ff', 'color', 1.8),
    lineRow('kst-sig', 'Signal', '#f9d423', 'signalColor', 1.4),
  ],
  VORTEX: [
    lineRow('vplus', 'VI+', '#00b4d8', 'plusColor', 1.6),
    lineRow('vminus', 'VI-', '#ff4d6d', 'minusColor', 1.6),
  ],
  PATTERN: [
    lineRow('bullish', 'Bullish', '#22c55e', 'bullColor', 1, { type: 'markers' }),
    lineRow('bearish', 'Bearish', '#ef4444', 'bearColor', 1, { type: 'markers' }),
    lineRow('neutral', 'Neutral', '#f59e0b', 'neutralColor', 1, { type: 'markers' }),
  ],
  CPR: [
    lineRow('pivot', 'Pivot', '#00b4d8', 'pivotColor', 1.8),
    lineRow('tc', 'Top', '#26a69a', 'tcColor', 1.4),
    lineRow('bc', 'Bottom', '#ef5350', 'bcColor', 1.4),
  ],
  STOCHRSI: [
    lineRow('k', '%K', '#00d2ff', 'color', 1.8),
    lineRow('d', '%D', '#ff9f43', 'signalColor', 1.4),
  ],
  AVWAP: [lineRow('avwap', 'AVWAP', '#f9d423', 'color', 1.8)],
  UT_BOT: [lineRow('ut_bot', 'UT Bot', '#26A69A', 'color', 2)],
  WADDAH_ATTAR: [
    lineRow('explosion', 'Explosion', '#A0522D', 'explosionColor', 2),
    lineRow('dead_zone', 'Dead zone', '#2962FF', 'deadZoneColor', 1.4),
    statesRow('wae_hist', 'histogram', 'Columns', [
      { id: 'up', label: 'Up', value: '#00E676', key: 'upColor' },
      { id: 'down', label: 'Down', value: '#FF5252', key: 'downColor' },
    ]),
  ],
  SQUEEZE_MOMENTUM: [
    statesRow('sqz_state', 'line', 'Squeeze', [
      { id: 'on', label: 'Squeeze on', value: '#FF9800' },
      { id: 'off', label: 'Squeeze off', value: '#787B86' },
    ], { lineWidth: 1.2, plotStyle: 'circles' }),
    statesRow('sqz_hist', 'histogram', 'Columns', [
      { id: 'up', label: 'Up', value: '#00E676' },
      { id: 'upWeak', label: 'Up, weaker', value: '#26A69A' },
      { id: 'down', label: 'Down', value: '#FF5252' },
      { id: 'downWeak', label: 'Down, weaker', value: '#EF5350' },
    ]),
  ],
  WAVETREND: [
    lineRow('wt1', 'WT1', '#26A69A', 'wt1Color', 1.8),
    lineRow('wt2', 'WT2', '#EF5350', 'wt2Color', 1.4),
  ],
  QQE_MOD: [
    lineRow('secondary_trend', 'Signal', '#FFFFFF', undefined, 1.6),
    statesRow('qqe_hist', 'histogram', 'Columns', [
      { id: 'up', label: 'Up', value: '#00E676' },
      { id: 'upWeak', label: 'Up, weaker', value: '#26A69A' },
      { id: 'down', label: 'Down', value: '#FF5252' },
      { id: 'downWeak', label: 'Down, weaker', value: '#EF5350' },
    ]),
  ],
  CHANDELIER_EXIT: [
    lineRow('long_stop', 'Long stop', '#26A69A', 'longColor', 1.8),
    lineRow('short_stop', 'Short stop', '#EF5350', 'shortColor', 1.8),
  ],
  SSL_CHANNEL: [
    lineRow('ssl_up', 'SSL up', '#26A69A', 'upColor', 2),
    lineRow('ssl_down', 'SSL down', '#EF5350', 'downColor', 2),
  ],
  RIPSTER_EMA_CLOUDS: [
    lineRow('ema_s1', 'Short EMA 1', '#4CAF50', undefined, 1.2),
    lineRow('ema_l1', 'Long EMA 1', '#2E7D32', undefined, 1.2),
    lineRow('ema_s2', 'Short EMA 2', '#2196F3', undefined, 1.2),
    lineRow('ema_l2', 'Long EMA 2', '#1565C0', undefined, 1.2),
    lineRow('ema_s3', 'Short EMA 3', '#FF9800', undefined, 1.4),
    lineRow('ema_l3', 'Long EMA 3', '#E65100', undefined, 1.4),
  ],
  ALPHA_TREND: [
    lineRow('alpha_trend', 'AlphaTrend', '#0022FC', 'color', 2),
    lineRow('alpha_lag', 'Two bars ago', '#FC0400', 'lagColor', 2),
  ],
  VFI: [
    lineRow('vfi', 'VFI', '#26A69A', 'color', 1.8),
    lineRow('signal', 'Signal', '#FF6D00', 'signalColor', 1.4),
  ],
  HALF_TREND: [
    lineRow('half_trend', 'HalfTrend', '#2962FF', 'color', 2),
    lineRow('atr_high', 'ATR high', '#EF5350', 'atrHighColor', 1),
    lineRow('atr_low', 'ATR low', '#26A69A', 'atrLowColor', 1),
  ],
  LINREG_CHANNEL: [
    lineRow('upper', 'Upper', '#EF5350', 'upperColor', 1.8),
    lineRow('middle', 'Middle', '#2962FF', 'middleColor', 1.4),
    lineRow('lower', 'Lower', '#26A69A', 'lowerColor', 1.8),
  ],
  SUPERTREND_AI: [
    statesRow('st_ai', 'line', 'SuperTrend', [
      { id: 'up', label: 'Up', value: '#26A69A', key: 'upColor' },
      { id: 'down', label: 'Down', value: '#EF5350', key: 'downColor' },
    ], { lineWidth: 2 }),
    lineRow('st_ama', 'Average', '#26A69A80', undefined, 1.2),
  ],
  ORDER_BLOCKS: [
    lineRow('bull_top', 'Bullish top', '#26A69A', 'bullColor', 1.8, { shared: true }),
    lineRow('bull_bot', 'Bullish bottom', '#26A69A', 'bullColor', 1.2, { shared: true }),
    lineRow('bear_top', 'Bearish top', '#EF5350', 'bearColor', 1.8, { shared: true }),
    lineRow('bear_bot', 'Bearish bottom', '#EF5350', 'bearColor', 1.2, { shared: true }),
  ],
  FVG: [
    lineRow('bull_avg', 'Bullish', '#089981', 'bullColor', 2),
    lineRow('bear_avg', 'Bearish', '#F23645', 'bearColor', 2),
  ],
  MARKET_CIPHER_B: [
    lineRow('wt1', 'WT1', '#4994EC', 'wt1Color', 1.8),
    lineRow('wt2', 'WT2', '#1F1559', 'wt2Color', 1.4),
    lineRow('mfi', 'MFI', '#3EE145', 'mfiColor', 1.2),
    lineRow('vwap', 'VWAP', '#FFFFFF80', undefined, 1.2),
  ],
  RANGE_FILTER_DW: [
    lineRow('filter', 'Filter', '#2962FF', 'color', 2),
    lineRow('upper', 'Upper', '#26A69A', 'upperColor', 1.2),
    lineRow('lower', 'Lower', '#EF5350', 'lowerColor', 1.2),
  ],
  DONCHIAN_RIBBON: [
    statesRow('dtr_hist', 'histogram', 'Columns', [
      { id: 'up', label: 'Up', value: '#00E676', key: 'bullColor' },
      { id: 'down', label: 'Down', value: '#FF5252', key: 'bearColor' },
      { id: 'flat', label: 'Flat', value: '#787B86' },
    ]),
  ],
  TRENDLINES_BREAKS: [
    lineRow('upper', 'Upper line', '#26A69A', 'upperColor', 1.8),
    lineRow('lower', 'Lower line', '#EF5350', 'lowerColor', 1.8),
  ],
  CM_VIX_FIX: [
    lineRow('bb_upper', 'Upper band', '#FF6D00', undefined, 1.4),
    lineRow('range_high', 'Range high', '#2962FF', undefined, 1.4),
    statesRow('wvf_hist', 'histogram', 'Columns', [
      { id: 'alert', label: 'Alert', value: '#00E676', key: 'alertColor' },
      { id: 'normal', label: 'Normal', value: '#787B86', key: 'color' },
    ]),
  ],
  ICT_MARKET_STRUCTURE: [
    lineRow('swingHigh', 'Swing High', '#ef5350', 'bearColor', 1, { lineStyle: 'dashed', shared: true }),
    lineRow('swingLow', 'Swing Low', '#26a69a', 'bullColor', 1, { lineStyle: 'dashed', shared: true }),
    statesRow('markers', 'markers', 'Signals', [
      { id: 'bull', label: 'Bullish', value: '#26a69a', key: 'bullColor' },
      { id: 'bear', label: 'Bearish', value: '#ef5350', key: 'bearColor' },
      { id: 'choch', label: 'CHoCH', value: '#f4d35e' },
      { id: 'mssBull', label: 'MSS+', value: '#22c55e' },
      { id: 'mssBear', label: 'MSS-', value: '#ef4444' },
    ], { shared: true }),
  ],
  ICT_BOS: [
    lineRow('swingHigh', 'Swing High', '#ef5350', 'bearColor', 1, { lineStyle: 'dotted', shared: true }),
    lineRow('swingLow', 'Swing Low', '#26a69a', 'bullColor', 1, { lineStyle: 'dotted', shared: true }),
    statesRow('markers', 'markers', 'Signals', [
      { id: 'bull', label: 'Bullish', value: '#26a69a', key: 'bullColor' },
      { id: 'bear', label: 'Bearish', value: '#ef5350', key: 'bearColor' },
    ], { shared: true }),
  ],
  ICT_CHOCH: [
    lineRow('swingHigh', 'Swing High', '#ef5350', 'bearColor', 1, { lineStyle: 'dotted', shared: true }),
    lineRow('swingLow', 'Swing Low', '#26a69a', 'bullColor', 1, { lineStyle: 'dotted', shared: true }),
    statesRow('markers', 'markers', 'Signals', [
      { id: 'bull', label: 'Bullish', value: '#26a69a', key: 'bullColor' },
      { id: 'bear', label: 'Bearish', value: '#ef5350', key: 'bearColor' },
    ], { shared: true }),
  ],
  ICT_MSS: [
    lineRow('swingHigh', 'Swing High', '#ef4444', 'bearColor', 1, { lineStyle: 'dashed', shared: true }),
    lineRow('swingLow', 'Swing Low', '#22c55e', 'bullColor', 1, { lineStyle: 'dashed', shared: true }),
    statesRow('markers', 'markers', 'Signals', [
      { id: 'bull', label: 'Bullish', value: '#22c55e', key: 'bullColor' },
      { id: 'bear', label: 'Bearish', value: '#ef4444', key: 'bearColor' },
    ], { shared: true }),
  ],
  ICT_CISD: [
    lineRow('bullOpen', 'CISD Bull Open', '#26a69a', 'bullColor', 1, { lineStyle: 'dotted', shared: true }),
    lineRow('bearOpen', 'CISD Bear Open', '#ef5350', 'bearColor', 1, { lineStyle: 'dotted', shared: true }),
    statesRow('markers', 'markers', 'Signals', [
      { id: 'bull', label: 'Bullish', value: '#26a69a', key: 'bullColor' },
      { id: 'bear', label: 'Bearish', value: '#ef5350', key: 'bearColor' },
    ], { shared: true }),
  ],
  ICT_DISPLACEMENT: [
    statesRow('markers', 'markers', 'Signals', [
      { id: 'bull', label: 'Bullish', value: '#26a69a', key: 'bullColor' },
      { id: 'bear', label: 'Bearish', value: '#ef5350', key: 'bearColor' },
    ]),
  ],
  ICT_LIQUIDITY: [
    lineRow('bsl', 'BSL', '#ef5350', 'bslColor', 1.2, { lineStyle: 'dashed' }),
    lineRow('ssl', 'SSL', '#26a69a', 'sslColor', 1.2, { lineStyle: 'dashed' }),
    lineRow('eqh', 'EQH', '#ff9f43', undefined, 1.2, { lineStyle: 'dotted' }),
    lineRow('eql', 'EQL', '#5dafff', undefined, 1.2, { lineStyle: 'dotted' }),
  ],
  ICT_LIQUIDITY_SWEEP: [
    lineRow('bsl', 'BSL', '#ef5350', 'bearColor', 1, { lineStyle: 'dotted', shared: true }),
    lineRow('ssl', 'SSL', '#26a69a', 'bullColor', 1, { lineStyle: 'dotted', shared: true }),
    statesRow('markers', 'markers', 'Signals', [
      { id: 'bull', label: 'Bullish', value: '#26a69a', key: 'bullColor' },
      { id: 'bear', label: 'Bearish', value: '#ef5350', key: 'bearColor' },
    ], { shared: true }),
  ],
  ICT_LIQUIDITY_RUN: [
    lineRow('bsl', 'BSL', '#ef4444', 'bearColor', 1, { lineStyle: 'dotted', shared: true }),
    lineRow('ssl', 'SSL', '#22c55e', 'bullColor', 1, { lineStyle: 'dotted', shared: true }),
    statesRow('markers', 'markers', 'Signals', [
      { id: 'bull', label: 'Bullish', value: '#22c55e', key: 'bullColor' },
      { id: 'bear', label: 'Bearish', value: '#ef4444', key: 'bearColor' },
    ], { shared: true }),
  ],
  ICT_PREMIUM_DISCOUNT: [
    lineRow('rangeHigh', 'Range High', '#ef5350', undefined, 1, { lineStyle: 'dashed' }),
    lineRow('eq', 'Equilibrium (50%)', '#f4d35e', 'eqColor', 1.3, { lineStyle: 'dashed' }),
    lineRow('rangeLow', 'Range Low', '#26a69a', undefined, 1, { lineStyle: 'dashed' }),
    statesRow('zones', 'zones', 'Zones', [
      { id: 'premium', label: 'Premium', value: 'rgba(239, 83, 80, 0.14)', key: 'premiumColor' },
      { id: 'discount', label: 'Discount', value: 'rgba(38, 166, 154, 0.14)', key: 'discountColor' },
    ]),
  ],
  ICT_IPDA: [
    lineRow('ipdaShortHigh', 'Short High', '#5dafff', 'color', 1.1, { lineStyle: 'dotted', shared: true }),
    lineRow('ipdaShortLow', 'Short Low', '#5dafff', 'color', 1.1, { lineStyle: 'dotted', shared: true }),
    lineRow('ipdaMidHigh', 'Mid High', '#ff9f43', undefined, 1.1, { lineStyle: 'dashed' }),
    lineRow('ipdaMidLow', 'Mid Low', '#ff9f43', undefined, 1.1, { lineStyle: 'dashed' }),
    lineRow('ipdaLongHigh', 'Long High', '#ab47bc', undefined, 1.3),
    lineRow('ipdaLongLow', 'Long Low', '#ab47bc', undefined, 1.3),
  ],
  ICT_DAILY_BIAS: [
    statesRow('biasRef', 'line', 'Prior Close Bias', [
      { id: 'neutral', label: 'Neutral', value: '#94a3b8' },
      { id: 'bull', label: 'Bullish', value: '#26a69a', key: 'bullColor' },
      { id: 'bear', label: 'Bearish', value: '#ef5350', key: 'bearColor' },
    ], { lineWidth: 1.5, shared: true }),
    statesRow('markers', 'markers', 'Signals', [
      { id: 'bull', label: 'Bullish', value: '#26a69a', key: 'bullColor' },
      { id: 'bear', label: 'Bearish', value: '#ef5350', key: 'bearColor' },
    ], { shared: true }),
  ],
  ICT_DOL: [
    statesRow('dol', 'line', 'DOL Target', [
      { id: 'bull', label: 'Bullish', value: '#26a69a', key: 'bullColor' },
      { id: 'bear', label: 'Bearish', value: '#ef5350', key: 'bearColor' },
    ], { lineWidth: 1.4, lineStyle: 'dashed' }),
  ],
  ICT_FVG: [
    lineRow('fvgCe', 'FVG CE (50%)', '#f4d35e', 'ceColor', 1, { lineStyle: 'dashed', shared: true }),
    statesRow('zones', 'zones', 'Zones', [
      { id: 'bull', label: 'Bullish', value: '#26a69a', key: 'bullColor' },
      { id: 'bear', label: 'Bearish', value: '#ef5350', key: 'bearColor' },
      { id: 'ce', label: 'CE (50%)', value: '#f4d35e', key: 'ceColor' },
    ], { shared: true }),
  ],
  ICT_IFVG: [
    statesRow('zones', 'zones', 'Zones', [
      { id: 'bull', label: 'Bullish', value: '#29b6f6', key: 'bullColor' },
      { id: 'bear', label: 'Bearish', value: '#ff7043', key: 'bearColor' },
    ]),
  ],
  ICT_BPR: [
    statesRow('zones', 'zones', 'Zones', [
      { id: 'bull', label: 'Bullish', value: '#66bb6a', key: 'bullColor' },
      { id: 'bear', label: 'Bearish', value: '#ec407a', key: 'bearColor' },
    ]),
  ],
  ICT_VOLUME_IMBALANCE: [
    statesRow('zones', 'zones', 'Zones', [
      { id: 'bull', label: 'Bullish', value: '#4dd0e1', key: 'bullColor' },
      { id: 'bear', label: 'Bearish', value: '#ffb74d', key: 'bearColor' },
    ]),
  ],
  ICT_LIQUIDITY_VOID: [
    statesRow('zones', 'zones', 'Zones', [
      { id: 'bull', label: 'Bullish', value: '#7e57c2', key: 'bullColor' },
      { id: 'bear', label: 'Bearish', value: '#ab47bc', key: 'bearColor' },
    ]),
  ],
  ICT_ORDER_BLOCK: [
    statesRow('zones', 'zones', 'Zones', [
      { id: 'bull', label: 'Bullish', value: '#26a69a', key: 'bullColor' },
      { id: 'bear', label: 'Bearish', value: '#ef5350', key: 'bearColor' },
    ]),
  ],
  ICT_BREAKER_BLOCK: [
    statesRow('zones', 'zones', 'Zones', [
      { id: 'bull', label: 'Bullish', value: '#29b6f6', key: 'bullColor' },
      { id: 'bear', label: 'Bearish', value: '#ff7043', key: 'bearColor' },
    ]),
  ],
  ICT_MITIGATION_BLOCK: [
    statesRow('zones', 'zones', 'Zones', [
      { id: 'bull', label: 'Bullish', value: '#9ccc65', key: 'bullColor' },
      { id: 'bear', label: 'Bearish', value: '#ffa726', key: 'bearColor' },
    ]),
  ],
  ICT_REJECTION_BLOCK: [
    statesRow('zones', 'zones', 'Zones', [
      { id: 'bull', label: 'Bullish', value: '#00acc1', key: 'bullColor' },
      { id: 'bear', label: 'Bearish', value: '#e91e63', key: 'bearColor' },
    ]),
  ],
  ICT_MODEL_2022: [
    lineRow('bslTarget', 'BSL Target', '#26a69a', 'bullColor', 1, { lineStyle: 'dashed', shared: true }),
    lineRow('sslTarget', 'SSL Target', '#ef5350', 'bearColor', 1, { lineStyle: 'dashed', shared: true }),
    statesRow('zones', 'zones', 'Zones', [
      { id: 'bull', label: 'Bullish', value: '#26a69a', key: 'bullColor' },
      { id: 'bear', label: 'Bearish', value: '#ef5350', key: 'bearColor' },
      { id: 'mid', label: 'Midline', value: '#f4d35e' },
    ], { shared: true }),
    statesRow('markers', 'markers', 'Signals', [
      { id: 'bull', label: 'Bullish', value: '#26a69a', key: 'bullColor' },
      { id: 'bear', label: 'Bearish', value: '#ef5350', key: 'bearColor' },
    ], { shared: true }),
  ],
  ICT_TURTLE_SOUP: [
    lineRow('refHigh', 'Prior High', '#ef5350', 'bearColor', 1, { lineStyle: 'dashed', shared: true }),
    lineRow('refLow', 'Prior Low', '#26a69a', 'bullColor', 1, { lineStyle: 'dashed', shared: true }),
    statesRow('markers', 'markers', 'Signals', [
      { id: 'bull', label: 'Bullish', value: '#26a69a', key: 'bullColor' },
      { id: 'bear', label: 'Bearish', value: '#ef5350', key: 'bearColor' },
    ], { shared: true }),
  ],
  ICT_POWER_OF_THREE: [
    statesRow('zones', 'zones', 'Zones', [
      { id: 'bull', label: 'Bullish', value: '#26a69a', key: 'bullColor' },
      { id: 'bear', label: 'Bearish', value: '#ef5350', key: 'bearColor' },
    ], { shared: true }),
    statesRow('markers', 'markers', 'Signals', [
      { id: 'bull', label: 'Bullish', value: '#26a69a', key: 'bullColor' },
      { id: 'bear', label: 'Bearish', value: '#ef5350', key: 'bearColor' },
    ], { shared: true }),
  ],
  ICT_OTE: [
    statesRow('zones', 'zones', 'Zones', [
      { id: 'bull', label: 'Bullish', value: '#26a69a', key: 'bullColor' },
      { id: 'bear', label: 'Bearish', value: '#ef5350', key: 'bearColor' },
      { id: 'sweet', label: '70.5% Sweet Spot', value: '#f4d35e', key: 'sweetSpotColor' },
    ], { shared: true }),
    statesRow('markers', 'markers', 'Signals', [
      { id: 'bull', label: 'Bullish', value: '#26a69a', key: 'bullColor' },
      { id: 'bear', label: 'Bearish', value: '#ef5350', key: 'bearColor' },
    ], { shared: true }),
  ],
  ICT_UNICORN: [
    statesRow('zones', 'zones', 'Zones', [
      { id: 'bull', label: 'Bullish', value: '#ab47bc', key: 'bullColor' },
      { id: 'bear', label: 'Bearish', value: '#ec407a', key: 'bearColor' },
    ], { shared: true }),
    statesRow('markers', 'markers', 'Signals', [
      { id: 'bull', label: 'Bullish', value: '#ab47bc', key: 'bullColor' },
      { id: 'bear', label: 'Bearish', value: '#ec407a', key: 'bearColor' },
    ], { shared: true }),
  ],
  ICT_MMBM: [
    lineRow('htfEq', 'HTF Eq (50%)', '#f4d35e', undefined, 1, { lineStyle: 'dashed' }),
    statesRow('zones', 'zones', 'Zones', [
      { id: 'bull', label: 'MMBM', value: '#26a69a', key: 'bullColor' },
    ], { shared: true }),
    statesRow('markers', 'markers', 'Signals', [
      { id: 'bull', label: 'MMBM', value: '#26a69a', key: 'bullColor' },
    ], { shared: true }),
  ],
  ICT_MMSM: [
    lineRow('htfEq', 'HTF Eq (50%)', '#f4d35e', undefined, 1, { lineStyle: 'dashed' }),
    statesRow('zones', 'zones', 'Zones', [
      { id: 'bear', label: 'MMSM', value: '#ef5350', key: 'bearColor' },
    ], { shared: true }),
    statesRow('markers', 'markers', 'Signals', [
      { id: 'bear', label: 'MMSM', value: '#ef5350', key: 'bearColor' },
    ], { shared: true }),
  ],
  ICT_SMT_DIVERGENCE: [
    statesRow('smt_level', 'line', 'SMT Pivot Level', [
      { id: 'bull', label: 'Bullish', value: '#26a69a', key: 'bullColor' },
      { id: 'bear', label: 'Bearish', value: '#ef5350', key: 'bearColor' },
    ], { lineWidth: 2, plotStyle: 'circles', shared: true }),
    statesRow('markers', 'markers', 'Signals', [
      { id: 'bull', label: 'Bullish', value: '#26a69a', key: 'bullColor' },
      { id: 'bear', label: 'Bearish', value: '#ef5350', key: 'bearColor' },
    ], { shared: true }),
  ],
  CUSTOM: [lineRow('custom', 'Formula', '#ffffff', 'color', 1.8)],
};

/** The rows of an indicator. Undefined for a plugin's indicator, whose rows come from what it draws. */
export function indicatorPlotRows(kind: string): IndicatorPlotRow[] | undefined {
  return (INDICATOR_PLOT_ROWS as Record<string, IndicatorPlotRow[] | undefined>)[kind];
}

/** Rows for an indicator that a plugin added: one per line it draws. */
export function plotRowsFromLines(
  lines: ReadonlyArray<{ key: string; label: string; color: string; lineWidth?: number; lineStyle?: DrawingLineStyle }>,
): IndicatorPlotRow[] {
  return lines.map((line) => lineRow(line.key, line.label, line.color, undefined, line.lineWidth ?? 1.8, { lineStyle: line.lineStyle }));
}

export interface IndicatorLevelDefault {
  id: string;
  label: string;
  value: number;
  /** The indicator's own input that holds this level's value. */
  key?: string;
}

/** The levels an indicator draws by itself, in the order its builder gives them. */
const INDICATOR_LEVEL_VALUES: Partial<Record<OverlayIndicator['kind'], number[]>> = {
  ROC: [0], WILLR: [-80, -20], MOM: [0], ADX: [25], AROON: [50], MFI: [20, 80], CMF: [0, 0.1, -0.1],
  ULTIMATE: [30, 50, 70], BOP: [0], CMO: [-50, 0, 50], TRIX: [0], APO: [0], PPO: [0], DPO: [0], AO: [0],
  TSI: [0], CRSI: [30, 50, 70], RVI: [0], FISHER: [-1.5, 0, 1.5], SMI_ERGODIC: [0], SMI_ERGODIC_OSC: [0],
  PRING_SPECIAL_K: [0], RCI: [-80, 0, 80], WOODIES_CCI: [-100, 0, 100], RVI_VOL: [20, 50, 80],
  CHOP: [38.2, 50, 61.8], BBTREND: [0], ELDER_RAY: [0], COPPOCK: [0], FORCE_INDEX: [0], VOL_OSC: [0],
  CHAIKIN_OSC: [0], KVO: [0], CVD: [0], VOLUME_DELTA: [0], RVOL: [1, 2], UP_DOWN_VOL: [0], NET_VOLUME: [0],
  EOM: [0], MASS_INDEX: [26.5, 27], TREND_STRENGTH: [-1, 0, 1], RCI_RIBBON: [-80, 0, 80], BB_PCT_B: [0, 0.5, 1],
  KST: [0], VORTEX: [1], STOCHRSI: [80, 20], WADDAH_ATTAR: [0], SQUEEZE_MOMENTUM: [0], QQE_MOD: [0], VFI: [0],
  MARKET_CIPHER_B: [60, 53, 0, -53, -60], DONCHIAN_RIBBON: [0], CM_VIX_FIX: [0], CUSTOM: [0],
};

const NAMED_LEVELS: Partial<Record<OverlayIndicator['kind'], IndicatorLevelDefault[]>> = {
  RSI: [{ id: 'oversold', label: 'Oversold', value: 30 }, { id: 'overbought', label: 'Overbought', value: 70 }],
  STOCH: [{ id: 'oversold', label: 'Oversold', value: 20 }, { id: 'overbought', label: 'Overbought', value: 80 }],
  CCI: [{ id: 'lower', label: 'Lower', value: -100 }, { id: 'upper', label: 'Upper', value: 100 }],
};

export function indicatorLevelId(index: number): string {
  return `level-${index}`;
}

export function indicatorLevelDefaults(indicator: OverlayIndicator): IndicatorLevelDefault[] {
  if (indicator.placement !== 'pane') return [];
  const named = NAMED_LEVELS[indicator.kind];
  if (named) return named;
  if (indicator.kind === 'WAVETREND') {
    return [
      { id: indicatorLevelId(0), label: 'Overbought', value: indicator.obLevel1 ?? 60, key: 'obLevel1' },
      { id: indicatorLevelId(1), label: '', value: 53 },
      { id: indicatorLevelId(2), label: '', value: 0 },
      { id: indicatorLevelId(3), label: '', value: -53 },
      { id: indicatorLevelId(4), label: 'Oversold', value: indicator.osLevel1 ?? -60, key: 'osLevel1' },
    ];
  }
  const values = INDICATOR_LEVEL_VALUES[indicator.kind] ?? [];
  return values.map((value, index) => ({ id: indicatorLevelId(index), label: '', value }));
}

/** An average can be drawn with an indicator that has one line in a pane of its own. */
export function canSmoothIndicator(indicator: OverlayIndicator): boolean {
  if (indicator.placement !== 'pane' || indicator.kind === 'CUSTOM') return false;
  const rows = indicatorPlotRows(indicator.kind);
  return rows?.length === 1 && rows[0].type === 'line';
}

export const SMOOTHING_ROW: IndicatorPlotRow = lineRow('smoothing', 'Smoothing', '#EF9F27', undefined, 1.4);

/** Every row of an indicator, with the one of its average while one is chosen. */
export function indicatorPlotRowsWithSmoothing(indicator: OverlayIndicator): IndicatorPlotRow[] {
  const rows = indicatorPlotRows(indicator.kind) ?? [];
  return canSmoothIndicator(indicator) && indicator.presentation?.smoothing ? [...rows, SMOOTHING_ROW] : rows;
}

/** Here an older window offered a plot type and an opacity that the chart did not follow. */
const KINDS_WITH_IDLE_SETTINGS = new Set<string>(['ADX', 'BOLL', 'ICHIMOKU', 'MACD']);

/** Saved settings without those that never changed the chart: they must not change it now. */
function readPlotSettings(kind: string, saved: IndicatorPlotSettings | undefined): IndicatorPlotSettings | undefined {
  if (!saved || (saved.plotType === undefined && saved.plotStyle === undefined && saved.opacity === undefined)) return saved;
  const { plotType, plotStyle, opacity, ...rest } = saved;
  const wasIdle = KINDS_WITH_IDLE_SETTINGS.has(kind);
  // Columns and areas were drawn as a plain line everywhere.
  const older = wasIdle || plotStyle === 'histogram' || plotStyle === 'area' ? undefined : plotStyle;
  const style = plotType ?? older;
  return {
    ...rest,
    ...(style === undefined ? {} : { plotStyle: style }),
    ...(opacity === undefined || wasIdle ? {} : { opacity }),
  };
}

/** The plot settings of a row. The oldest Supertrend settings were kept under `up` and `down`. */
export function plotSettingsOf(indicator: OverlayIndicator, row: IndicatorPlotRow): IndicatorPlotSettings | undefined {
  return readPlotSettings(indicator.kind, savedPlotSettingsOf(indicator, row));
}

function savedPlotSettingsOf(indicator: OverlayIndicator, row: IndicatorPlotRow): IndicatorPlotSettings | undefined {
  const plots = indicator.presentation?.plots;
  const own = plots?.[row.id];
  if (indicator.kind !== 'SUPERTREND' || row.id !== 'line' || (!plots?.up && !plots?.down)) return own;
  return {
    color: plots.up?.color,
    secondaryColor: plots.down?.color,
    lineWidth: plots.up?.lineWidth,
    lineStyle: plots.up?.lineStyle,
    plotStyle: plots.up?.plotStyle,
    opacity: plots.up?.opacity,
    ...own,
  };
}
