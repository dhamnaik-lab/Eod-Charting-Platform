import type { OverlayIndicator } from '@/engine/types';

/**
 * The inputs of each indicator, as the settings window shows them. Colors, lines and levels are not
 * here: they come from `indicatorPlotRows.ts`, the same for every indicator.
 */

export type IndicatorKind = OverlayIndicator['kind'];

type IndicatorVariant<K extends IndicatorKind> = Extract<OverlayIndicator, { kind: K }>;
type IndicatorValueKey<K extends IndicatorKind, V> = {
  [P in keyof IndicatorVariant<K>]-?: NonNullable<IndicatorVariant<K>[P]> extends V ? P : never;
}[keyof IndicatorVariant<K>] & string;

export interface IndicatorFieldDefinition {
  id: string;
  label: string;
  key?: string;
  kind: 'number' | 'text' | 'source' | 'choice' | 'toggle' | 'date' | 'patterns';
  step?: string;
  min?: number;
  max?: number;
  placeholder?: string;
  options?: Array<{ value: string; label: string }>;
  /** What the indicator does while the field was never set. */
  defaultValue?: string | boolean;
}

// Compile-time only: a field's key must belong to that indicator and hold that kind of value, so a
// field that the indicator does not know cannot be shown.
type ValidIndicatorFieldForKind<K extends IndicatorKind> =
  | (IndicatorFieldDefinition & { kind: 'number'; key: IndicatorValueKey<K, number> })
  | (IndicatorFieldDefinition & { kind: 'text'; key: IndicatorValueKey<K, string> })
  | (IndicatorFieldDefinition & { kind: 'choice'; key: IndicatorValueKey<K, string> })
  | (IndicatorFieldDefinition & { kind: 'toggle'; key: IndicatorValueKey<K, boolean> })
  | (K extends 'AVWAP' ? IndicatorFieldDefinition & { kind: 'date'; key: 'anchorDate' } : never)
  | ('source' extends keyof IndicatorVariant<K>
      ? IndicatorFieldDefinition & { kind: 'source'; key: 'source' }
      : never)
  | (K extends 'PATTERN'
      ? IndicatorFieldDefinition & { kind: 'patterns' }
      : never);

type ValidIndicatorInputs = { [K in IndicatorKind]: ValidIndicatorFieldForKind<K>[] };

// Type-only regression checks. A misleading field must fail even when its name exists on some
// *other* indicator or has the wrong value type.
type AssertInputCondition<Condition extends true> = Condition;
type IsInputOf<K extends IndicatorKind, FieldKind extends IndicatorFieldDefinition['kind'], Key extends string> =
  Key extends Extract<ValidIndicatorFieldForKind<K>, { kind: FieldKind }>['key'] ? true : false;
export type InputFieldContractChecks = [
  AssertInputCondition<IsInputOf<'STDEV', 'source', 'source'> extends false ? true : false>,
  AssertInputCondition<IsInputOf<'TWAP', 'number', 'period'> extends false ? true : false>,
  AssertInputCondition<IsInputOf<'CPR', 'number', 'pivotColor'> extends false ? true : false>,
  AssertInputCondition<IsInputOf<'AVWAP', 'source', 'source'> extends false ? true : false>,
  AssertInputCondition<IsInputOf<'RSI', 'choice', 'maType'> extends false ? true : false>,
  AssertInputCondition<IsInputOf<'STOCHRSI', 'number', 'rsiPeriod'> extends true ? true : false>,
  AssertInputCondition<IsInputOf<'TWAP', 'source', 'source'> extends true ? true : false>,
  AssertInputCondition<IsInputOf<'BOLL', 'choice', 'maType'> extends true ? true : false>,
];

const numberField = <Key extends string>(
  key: Key, label: string, step = '1', min?: number, max?: number,
): IndicatorFieldDefinition & { key: Key; kind: 'number' } => ({ id: key, key, label, kind: 'number', step, min, max });

const textField = <Key extends string>(
  key: Key, label: string, placeholder?: string,
): IndicatorFieldDefinition & { key: Key; kind: 'text' } => ({ id: key, key, label, kind: 'text', placeholder });

const mitigationModeField = (): IndicatorFieldDefinition & { key: 'mitigationMode'; kind: 'choice' } => ({
  id: 'mitigationMode',
  key: 'mitigationMode',
  label: 'Mitigation',
  kind: 'choice',
  options: [
    { value: 'close', label: 'Close' },
    { value: 'wick', label: 'Wick' },
  ],
  defaultValue: 'close',
});

const sourceField = (): IndicatorFieldDefinition & { key: 'source'; kind: 'source' } => ({
  id: 'source', key: 'source', label: 'Source', kind: 'source',
});

const averageField = (): IndicatorFieldDefinition & { key: 'maType'; kind: 'choice' } => ({
  id: 'maType',
  key: 'maType',
  label: 'Average',
  kind: 'choice',
  options: [
    { value: 'SMA', label: 'SMA' },
    { value: 'EMA', label: 'EMA' },
    { value: 'WMA', label: 'WMA' },
  ],
  defaultValue: 'SMA',
});

const toggleField = <Key extends string>(
  key: Key, label: string, defaultValue: boolean,
): IndicatorFieldDefinition & { key: Key; kind: 'toggle' } => ({ id: key, key, label, kind: 'toggle', defaultValue });

const patternsField = (): IndicatorFieldDefinition & { kind: 'patterns' } => ({ id: 'patterns', label: 'Patterns', kind: 'patterns' });

const periodInput = numberField('period', 'Period');
const supertrendPeriodInput = numberField('period', 'ATR Period', '1', 1, 500);
const supertrendMultiplierInput = numberField('multiplier', 'Factor', '0.1', 0.1, 20);
const fastSlowInputs = [numberField('fastPeriod', 'Fast Period'), numberField('slowPeriod', 'Slow Period')];

const INDICATOR_INPUTS: ValidIndicatorInputs = {
  STOCHRSI: [
    numberField('rsiPeriod', 'RSI Period', '1', 1),
    numberField('stochPeriod', 'Stochastic Period', '1', 1),
    numberField('kPeriod', '%K Smoothing', '1', 1),
    numberField('dPeriod', '%D Smoothing', '1', 1),
    sourceField(),
  ],
  CPR: [],
  AVWAP: [{ id: 'anchorDate', key: 'anchorDate', label: 'Starts on', kind: 'date' }],
  SMA: [periodInput, sourceField()],
  EMA: [periodInput, sourceField()],
  WMA: [periodInput, sourceField()],
  WEMA: [periodInput, sourceField()],
  DEMA: [periodInput, sourceField()],
  TEMA: [periodInput, sourceField()],
  RSI: [periodInput, sourceField()],
  ROC: [periodInput, sourceField()],
  MOM: [periodInput, sourceField()],
  CCI: [periodInput],
  WILLR: [periodInput],
  ATR: [periodInput],
  MFI: [periodInput],
  CMF: [periodInput],
  KAMA: [periodInput, sourceField()],
  HMA: [periodInput, sourceField()],
  CMO: [periodInput, sourceField()],
  TRIX: [periodInput, sourceField()],
  DPO: [periodInput, sourceField()],
  DONCHIAN: [periodInput],
  FORCE_INDEX: [periodInput],
  LSMA: [periodInput, numberField('offset', 'Offset', '1'), sourceField()],
  VWMA: [periodInput, sourceField()],
  MCGINLEY: [periodInput, numberField('k', 'K Factor', '0.1'), sourceField()],
  ALLIGATOR: [
    numberField('jawPeriod', 'Jaw Period'),
    numberField('jawOffset', 'Jaw Offset'),
    numberField('teethPeriod', 'Teeth Period'),
    numberField('teethOffset', 'Teeth Offset'),
    numberField('lipsPeriod', 'Lips Period'),
    numberField('lipsOffset', 'Lips Offset'),
  ],
  MA_CROSS: [numberField('fastPeriod', 'Fast Period'), numberField('slowPeriod', 'Slow Period'), sourceField(), averageField()],
  MA_RIBBON: [
    numberField('period1', 'MA 1 Period'),
    numberField('period2', 'MA 2 Period'),
    numberField('period3', 'MA 3 Period'),
    numberField('period4', 'MA 4 Period'),
    sourceField(),
    averageField(),
  ],
  AO: fastSlowInputs,
  TSI: [numberField('longLength', 'Long Length'), numberField('shortLength', 'Short Length'), numberField('signalLength', 'Signal Length')],
  CRSI: [numberField('rsiLength', 'RSI Length'), numberField('upDownLength', 'UpDown Length'), numberField('rocLength', 'ROC Length')],
  RVI: [numberField('length', 'Length')],
  FISHER: [periodInput],
  SMI_ERGODIC: [numberField('longLength', 'Long Length'), numberField('shortLength', 'Short Length'), numberField('signalLength', 'Signal Length')],
  SMI_ERGODIC_OSC: [numberField('longLength', 'Long Length'), numberField('shortLength', 'Short Length'), numberField('signalLength', 'Signal Length')],
  PRING_SPECIAL_K: [],
  RCI: [periodInput, numberField('signalPeriod', 'Signal Period')],
  WOODIES_CCI: [numberField('cciPeriod', 'CCI Period'), numberField('turboPeriod', 'Turbo Period')],
  ENVELOPE: [periodInput, numberField('percent', 'Percent (%)', '0.5'), sourceField(), toggleField('exponential', 'Exponential', false)],
  HV: [periodInput, numberField('annual', 'Annual Days')],
  STDEV: [periodInput],
  RVI_VOL: [periodInput, numberField('signalPeriod', 'Signal Period')],
  CHANDE_KROLL: [
    numberField('atrPeriod', 'ATR Period (p)'),
    numberField('atrMultiplier', 'ATR Multiplier (x)', '0.5'),
    numberField('stopPeriod', 'Stop Length (q)'),
  ],
  VOLATILITY_STOP: [periodInput, numberField('multiplier', 'ATR Factor', '0.25')],
  ULCER_INDEX: [periodInput],
  CHOP: [periodInput],
  CHOP_ZONE: [numberField('period', 'Period')],
  BBTREND: [
    numberField('shortPeriod', 'Short BB Length'),
    numberField('longPeriod', 'Long BB Length'),
    numberField('stdDev', 'StdDev Multiplier', '0.1'),
  ],
  VOL_OSC: fastSlowInputs,
  CHAIKIN_OSC: fastSlowInputs,
  KVO: [...fastSlowInputs, numberField('signalPeriod', 'Signal Period')],
  PVT: [],
  PVI: [numberField('signalPeriod', 'Signal Period')],
  NVI: [numberField('signalPeriod', 'Signal Period')],
  CVD: [],
  VOLUME_DELTA: [],
  RVOL: [periodInput],
  UP_DOWN_VOL: [],
  NET_VOLUME: [],
  EOM: [periodInput, numberField('divisor', 'Divisor', '1000')],
  TWAP: [sourceField()],
  ADR: [periodInput],
  AUTO_KEY_LEVELS: [numberField('pivotLength', 'Pivot Length'), numberField('maxLevels', 'Max Levels')],
  AUTO_TREND: [numberField('pivotLength', 'Pivot Length')],
  FRACTALS: [numberField('periods', 'Periods (n)')],
  TREND_STRENGTH: [periodInput],
  RCI_RIBBON: [
    numberField('shortLength', 'Short Length'),
    numberField('middleLength', 'Middle Length'),
    numberField('longLength', 'Long Length'),
  ],
  BB_WIDTH: [periodInput, numberField('stdDev', 'StdDev', '0.1')],
  BB_PCT_B: [periodInput, numberField('stdDev', 'StdDev', '0.1')],
  PATTERN: [patternsField()],
  SUPERTREND: [supertrendPeriodInput, supertrendMultiplierInput],
  VORTEX: [periodInput],
  KELTNER: [periodInput, numberField('multiplier', 'Multiplier', '0.1')],
  ZIGZAG: [numberField('deviation', 'Deviation (%)', '0.5')],
  ICHIMOKU: [
    numberField('conversionPeriod', 'Conversion Period'),
    numberField('basePeriod', 'Base Period'),
    numberField('spanBPeriod', 'Span B Period'),
    numberField('laggingPeriod', 'Lagging Period'),
  ],
  ELDER_RAY: [periodInput],
  COPPOCK: [
    numberField('wmaPeriod', 'WMA Period'),
    numberField('rocFast', 'ROC Fast'),
    numberField('rocSlow', 'ROC Slow'),
    sourceField(),
  ],
  MASS_INDEX: [numberField('emaPeriod', 'EMA Period'), numberField('sumPeriod', 'Sum Period')],
  KST: [
    numberField('roc1', 'ROC 1'),
    numberField('s1', 'SM 1'),
    numberField('roc2', 'ROC 2'),
    numberField('s2', 'SM 2'),
    numberField('roc3', 'ROC 3'),
    numberField('s3', 'SM 3'),
    numberField('roc4', 'ROC 4'),
    numberField('s4', 'SM 4'),
    numberField('sig', 'Signal Period'),
  ],
  VWAP: [],
  OBV: [],
  BOP: [],
  AVGPRICE: [],
  MEDPRICE: [],
  TYPPRICE: [],
  WCLPRICE: [],
  AROON: [periodInput],
  BOLL: [periodInput, numberField('stdDev', 'Std Dev', '0.1'), sourceField(), averageField()],
  PSAR: [numberField('step', 'Step', '0.01'), numberField('max', 'Max', '0.01')],
  MACD: [...fastSlowInputs, numberField('signalPeriod', 'Signal Period'), sourceField()],
  STOCH: [
    numberField('period', '%K Length', '1', 1),
    numberField('smoothK', '%K Smoothing', '1', 1),
    numberField('signalPeriod', '%D Smoothing', '1', 1),
  ],
  ADX: [periodInput],
  ALMA: [periodInput, numberField('sigma', 'Sigma', '0.1'), numberField('offset', 'Offset', '0.05'), sourceField()],
  APO: [...fastSlowInputs, sourceField()],
  PPO: [...fastSlowInputs, sourceField()],
  ULTIMATE: [
    numberField('shortPeriod', 'Short Period'),
    numberField('medPeriod', 'Medium Period'),
    numberField('longPeriod', 'Long Period'),
  ],
  UT_BOT: [numberField('keyValue', 'Key Value (Sensitivity)', '0.1', 0.1), numberField('atrPeriod', 'ATR Period', '1', 1)],
  WADDAH_ATTAR: [
    numberField('sensitivity', 'Sensitivity', '1', 1),
    numberField('fastLength', 'Fast EMA Length', '1', 1),
    numberField('slowLength', 'Slow EMA Length', '1', 1),
    numberField('channelLength', 'BB Channel Length', '1', 1),
    numberField('bbMult', 'BB Stdev Multiplier', '0.1', 0.1),
  ],
  SQUEEZE_MOMENTUM: [
    numberField('bbLength', 'BB Length', '1', 1),
    numberField('bbMult', 'BB Multiplier', '0.1', 0.1),
    numberField('kcLength', 'KC Length', '1', 1),
    numberField('kcMult', 'KC Multiplier', '0.1', 0.1),
  ],
  WAVETREND: [
    numberField('channelLength', 'Channel Length', '1', 1),
    numberField('averageLength', 'Average Length', '1', 1),
    numberField('obLevel1', 'Overbought Level', '1'),
    numberField('osLevel1', 'Oversold Level', '1'),
  ],
  QQE_MOD: [
    numberField('rsiLengthPrimary', 'Primary RSI Length', '1', 1),
    numberField('rsiSmoothingPrimary', 'Primary RSI Smoothing', '1', 1),
    numberField('qqeFactorPrimary', 'Primary QQE Factor', '0.01', 0.01),
    numberField('rsiLengthSecondary', 'Secondary RSI Length', '1', 1),
    numberField('rsiSmoothingSecondary', 'Secondary RSI Smoothing', '1', 1),
    numberField('qqeFactorSecondary', 'Secondary QQE Factor', '0.01', 0.01),
    numberField('bollingerLength', 'BB Length', '1', 1),
    numberField('bollingerMultiplier', 'BB Multiplier', '0.01', 0.01),
  ],
  CHANDELIER_EXIT: [
    numberField('atrPeriod', 'ATR Period', '1', 1),
    numberField('atrMult', 'ATR Multiplier', '0.1', 0.1),
    toggleField('useClose', 'Use closes', true),
  ],
  SSL_CHANNEL: [numberField('period', 'Period', '1', 1)],
  RIPSTER_EMA_CLOUDS: [
    sourceField(),
    numberField('shortLen1', 'Short EMA 1', '1', 1),
    numberField('longLen1', 'Long EMA 1', '1', 1),
    numberField('shortLen2', 'Short EMA 2', '1', 1),
    numberField('longLen2', 'Long EMA 2', '1', 1),
    numberField('shortLen3', 'Short EMA 3', '1', 1),
    numberField('longLen3', 'Long EMA 3', '1', 1),
  ],
  ALPHA_TREND: [
    numberField('coeff', 'Multiplier', '0.1', 0.1),
    numberField('period', 'Common Period', '1', 1),
    toggleField('useRSI', 'Use RSI', false),
  ],
  VFI: [
    numberField('length', 'VFI Length', '1', 1),
    numberField('coef', 'Coefficient', '0.01', 0.01),
    numberField('vcoef', 'Max Vol Cutoff', '0.1', 0.1),
    numberField('signalLength', 'Signal Length', '1', 1),
  ],
  HALF_TREND: [
    numberField('amplitude', 'Amplitude', '1', 1),
    numberField('channelDeviation', 'Channel Deviation', '1', 0),
  ],
  LINREG_CHANNEL: [numberField('length', 'Length', '1', 1)],
  SUPERTREND_AI: [
    numberField('atrLen', 'ATR Length', '1', 1),
    numberField('minFactor', 'Min Factor', '0.1', 0.1),
    numberField('maxFactor', 'Max Factor', '0.1', 0.1),
    numberField('factorStep', 'Factor Step', '0.1', 0.1),
    numberField('perfAlpha', 'Performance Memory', '1', 2),
  ],
  ORDER_BLOCKS: [numberField('sensitivity', 'Sensitivity', '1', 1)],
  FVG: [
    numberField('lookback', 'FVG Lookback', '1', 1),
    numberField('atrMultiplier', 'ATR Multiplier', '0.05', 0.05),
  ],
  MARKET_CIPHER_B: [
    numberField('wtChannelLen', 'Channel Length', '1', 1),
    numberField('wtAvgLen', 'Average Length', '1', 1),
    numberField('wtMALen', 'MA Length', '1', 1),
    numberField('rsiMFIPeriod', 'MFI Period', '1', 1),
    numberField('rsiMFIMult', 'MFI Multiplier', '1', 1),
  ],
  RANGE_FILTER_DW: [
    numberField('period', 'Period', '1', 1),
    numberField('mult', 'Multiplier', '0.1', 0.1),
  ],
  DONCHIAN_RIBBON: [numberField('dlen', 'Donchian Length', '1', 10)],
  TRENDLINES_BREAKS: [
    numberField('length', 'Swing Lookback', '1', 1),
    numberField('mult', 'Slope Multiplier', '0.1', 0.1),
  ],
  CM_VIX_FIX: [
    numberField('length', 'WVF Length', '1', 1),
    numberField('bbLen', 'Bollinger Length', '1', 1),
    numberField('bbMult', 'Bollinger Multiplier', '0.1', 0.1),
    numberField('lookbackPct', 'Percentile Lookback', '1', 1),
    numberField('pctHighest', 'Percentile Multiplier', '0.01', 0.01, 1.0),
  ],
  ICT_MARKET_STRUCTURE: [
    numberField('leftLen', 'Pivot Left Bars', '1', 1, 50),
    numberField('rightLen', 'Pivot Right Bars', '1', 1, 50),
    numberField('atrMult', 'Displacement ATR Mult', '0.1', 0.1, 10),
  ],
  ICT_BOS: [
    numberField('leftLen', 'Pivot Left Bars', '1', 1, 50),
    numberField('rightLen', 'Pivot Right Bars', '1', 1, 50),
  ],
  ICT_CHOCH: [
    numberField('leftLen', 'Pivot Left Bars', '1', 1, 50),
    numberField('rightLen', 'Pivot Right Bars', '1', 1, 50),
  ],
  ICT_MSS: [
    numberField('leftLen', 'Pivot Left Bars', '1', 1, 50),
    numberField('rightLen', 'Pivot Right Bars', '1', 1, 50),
    numberField('atrMult', 'Displacement ATR Mult', '0.1', 0.1, 10),
  ],
  ICT_CISD: [numberField('minRun', 'Min Delivery Run Bars', '1', 1, 20)],
  ICT_DISPLACEMENT: [
    numberField('atrPeriod', 'ATR Period', '1', 1, 200),
    numberField('atrMult', 'Body ATR Mult', '0.1', 0.1, 10),
    numberField('minBodyRatio', 'Min Body Ratio', '0.05', 0.1, 1),
  ],
  ICT_LIQUIDITY: [
    numberField('leftLen', 'Pivot Left Bars', '1', 1, 50),
    numberField('rightLen', 'Pivot Right Bars', '1', 1, 50),
    numberField('atrTol', 'EQH/EQL ATR Tolerance', '0.05', 0.01, 5),
  ],
  ICT_LIQUIDITY_SWEEP: [
    numberField('leftLen', 'Pivot Left Bars', '1', 1, 50),
    numberField('rightLen', 'Pivot Right Bars', '1', 1, 50),
  ],
  ICT_LIQUIDITY_RUN: [
    numberField('leftLen', 'Pivot Left Bars', '1', 1, 50),
    numberField('rightLen', 'Pivot Right Bars', '1', 1, 50),
    numberField('atrMult', 'Displacement ATR Mult', '0.1', 0.1, 10),
  ],
  ICT_PREMIUM_DISCOUNT: [
    numberField('leftLen', 'Pivot Left Bars', '1', 1, 50),
    numberField('rightLen', 'Pivot Right Bars', '1', 1, 50),
  ],
  ICT_IPDA: [
    numberField('shortLen', 'Short Lookback', '1', 2, 200),
    numberField('midLen', 'Mid Lookback', '1', 5, 300),
    numberField('longLen', 'Long Lookback', '1', 10, 500),
  ],
  ICT_DAILY_BIAS: [],
  ICT_DOL: [
    numberField('leftLen', 'Pivot Left Bars', '1', 1, 50),
    numberField('rightLen', 'Pivot Right Bars', '1', 1, 50),
  ],
  ICT_FVG: [
    numberField('atrMult', 'Min Gap ATR Mult', '0.05', 0, 10),
    mitigationModeField(),
  ],
  ICT_IFVG: [
    numberField('atrMult', 'Min Gap ATR Mult', '0.05', 0, 10),
    mitigationModeField(),
  ],
  ICT_BPR: [
    numberField('atrMult', 'Min Gap ATR Mult', '0.05', 0, 10),
    numberField('maxAgeBars', 'Max Overlap Age Bars', '1', 1, 200),
    mitigationModeField(),
  ],
  ICT_VOLUME_IMBALANCE: [mitigationModeField()],
  ICT_LIQUIDITY_VOID: [
    numberField('atrMult', 'Displacement ATR Mult', '0.1', 0.1, 10),
    numberField('minBars', 'Min Void Bars', '1', 1, 20),
    mitigationModeField(),
  ],
  ICT_ORDER_BLOCK: [
    numberField('leftLen', 'Pivot Left Bars', '1', 1, 50),
    numberField('rightLen', 'Pivot Right Bars', '1', 1, 50),
    numberField('atrMult', 'Displacement ATR Mult', '0.1', 0.1, 10),
    mitigationModeField(),
  ],
  ICT_BREAKER_BLOCK: [
    numberField('leftLen', 'Pivot Left Bars', '1', 1, 50),
    numberField('rightLen', 'Pivot Right Bars', '1', 1, 50),
    numberField('atrMult', 'Displacement ATR Mult', '0.1', 0.1, 10),
    mitigationModeField(),
  ],
  ICT_MITIGATION_BLOCK: [
    numberField('leftLen', 'Pivot Left Bars', '1', 1, 50),
    numberField('rightLen', 'Pivot Right Bars', '1', 1, 50),
    numberField('atrMult', 'Displacement ATR Mult', '0.1', 0.1, 10),
    mitigationModeField(),
  ],
  ICT_REJECTION_BLOCK: [
    numberField('leftLen', 'Pivot Left Bars', '1', 1, 50),
    numberField('rightLen', 'Pivot Right Bars', '1', 1, 50),
    numberField('wickRatio', 'Min Wick/Body Ratio', '0.1', 0.1, 10),
    mitigationModeField(),
  ],
  ICT_MODEL_2022: [
    numberField('leftLen', 'Pivot Left Bars', '1', 1, 50),
    numberField('rightLen', 'Pivot Right Bars', '1', 1, 50),
    numberField('atrMult', 'Displacement ATR Mult', '0.1', 0.1, 10),
  ],
  ICT_TURTLE_SOUP: [
    numberField('lookback', 'Lookback Bars', '1', 5, 200),
    numberField('maxBars', 'Max Reclaim Bars', '1', 1, 10),
  ],
  ICT_POWER_OF_THREE: [numberField('accumBars', 'Accumulation Bars', '1', 2, 50)],
  ICT_OTE: [
    numberField('leftLen', 'Pivot Left Bars', '1', 1, 50),
    numberField('rightLen', 'Pivot Right Bars', '1', 1, 50),
    numberField('fibLow', 'Fib Low', '0.01', 0.5, 0.85),
    numberField('fibHigh', 'Fib High', '0.01', 0.55, 0.95),
  ],
  ICT_UNICORN: [
    numberField('leftLen', 'Pivot Left Bars', '1', 1, 50),
    numberField('rightLen', 'Pivot Right Bars', '1', 1, 50),
    numberField('atrMult', 'Displacement ATR Mult', '0.1', 0.1, 10),
  ],
  ICT_MMBM: [
    numberField('leftLen', 'Pivot Left Bars', '1', 1, 50),
    numberField('rightLen', 'Pivot Right Bars', '1', 1, 50),
    numberField('htfMult', 'HTF Bucket Multiplier', '1', 2, 20),
  ],
  ICT_MMSM: [
    numberField('leftLen', 'Pivot Left Bars', '1', 1, 50),
    numberField('rightLen', 'Pivot Right Bars', '1', 1, 50),
    numberField('htfMult', 'HTF Bucket Multiplier', '1', 2, 20),
  ],
  ICT_SMT_DIVERGENCE: [
    numberField('leftLen', 'Pivot Left Bars', '1', 1, 50),
    numberField('rightLen', 'Pivot Right Bars', '1', 1, 50),
    textField('compareSymbol', 'Compare Symbol (optional)', 'First attached compare symbol'),
  ],
  CUSTOM: [],
};

/** The inputs of an indicator. An indicator that a plugin added has none here. */
export function indicatorInputFields(kind: string): IndicatorFieldDefinition[] {
  return (INDICATOR_INPUTS as Record<string, IndicatorFieldDefinition[] | undefined>)[kind] ?? [];
}
