/**
 * NS-01 / P0-D — Versioned transport contract for the native (Rust) EOD scanner.
 *
 * Canonical location inside `src/platform/*` so the platform bridge never depends
 * upward on `src/features/*`, `src/plugins/*`, `src/components/*`, or `src/engine/*`.
 *
 * This module is pure TypeScript: it declares the wire format, validates it at the
 * boundary, and negotiates capability. It performs no I/O and is not wired to the
 * desktop bridge. Native execution is enabled by default for eligible raw bounded
 * runs (WP-08), while `createNativeScannerCapabilitiesV1` fails closed to
 * `defaultEnabled: false` until the desktop shell advertises support; TypeScript
 * remains the manual opt-out and automatic whole-run fallback.
 *
 * Bar convention (documented once, used everywhere):
 * - The evaluation series is the bounded window of *completed* bars ending at the
 *   as-of date. The final element of the window is `Close[0]`.
 * - `Close[k]` means "k completed bars before the evaluation bar", i.e. the existing
 *   `ref(close, k)` semantics. `k` must be a non-negative integer < the bar count.
 * - No negative or future references exist, and no rule may read past `asOfDate`.
 */

export const NATIVE_SCAN_SCHEMA_VERSION = 1 as const;
export const NATIVE_SCAN_CONTRACT_VERSION = 'eod-native-scan-contract-v1' as const;
export const NATIVE_SCAN_EVENT_VERSION = 1 as const;

export const NATIVE_CUSTOM_SIGNAL_VERSION = 1 as const;
export const NATIVE_CUSTOM_SIGNAL_LIMITS = {
  maxRules: 32,
  maxPossibleResults: 4096,
  maxEventBatchSize: 100,
  maxRuleIdBytes: 128,
  maxLabelBytes: 256,
} as const;

export type NativeCustomSignalCapabilitiesV1 = typeof NATIVE_CUSTOM_SIGNAL_LIMITS & {
  evaluatorVersion: typeof NATIVE_CUSTOM_SIGNAL_VERSION;
};

export type NativeCustomSignalOhlcSource =
  | 'close'
  | 'open'
  | 'high'
  | 'low'
  | 'hl2'
  | 'hlc3'
  | 'ohlc4';

export type NativeCustomSignalConditionType =
  | 'crosses_above'
  | 'crosses_below'
  | 'greater_than'
  | 'less_than';

export type NativeCustomSignalMarkerShape =
  | 'arrow_up'
  | 'arrow_down'
  | 'circle'
  | 'square'
  | 'cross';

export type NativeCustomSignalMarkerPosition = 'above_bar' | 'below_bar' | 'on_series';

export type NativeCustomSignalBindingV1 =
  | { kind: 'constant'; value: number }
  | { kind: 'indicator'; plot: 'ema20' | 'sma50' | 'sma200' | 'rsi14' }
  | { kind: 'ohlc'; source: NativeCustomSignalOhlcSource };

export interface NativeCustomSignalRule {
  id: string;
  label: string;
  conditionType: NativeCustomSignalConditionType;
  shape?: NativeCustomSignalMarkerShape;
  position?: NativeCustomSignalMarkerPosition;
  seriesA: NativeCustomSignalBindingV1;
  seriesB: NativeCustomSignalBindingV1;
}

export function isNativeCustomSignalCapability(
  value: unknown,
): value is NativeCustomSignalCapabilitiesV1 {
  if (typeof value !== 'object' || value === null) return false;
  const descriptor = value as Partial<NativeCustomSignalCapabilitiesV1>;
  return (
    descriptor.evaluatorVersion === NATIVE_CUSTOM_SIGNAL_VERSION &&
    descriptor.maxRules === NATIVE_CUSTOM_SIGNAL_LIMITS.maxRules &&
    descriptor.maxPossibleResults === NATIVE_CUSTOM_SIGNAL_LIMITS.maxPossibleResults &&
    descriptor.maxEventBatchSize === NATIVE_CUSTOM_SIGNAL_LIMITS.maxEventBatchSize &&
    descriptor.maxRuleIdBytes === NATIVE_CUSTOM_SIGNAL_LIMITS.maxRuleIdBytes &&
    descriptor.maxLabelBytes === NATIVE_CUSTOM_SIGNAL_LIMITS.maxLabelBytes
  );
}

/** Bounded validation limits; the Rust validator enforces the same numbers. */
export const NATIVE_SCAN_LIMITS = {
  maxAstDepth: 24,
  maxAstNodes: 512,
  maxRules: 120,
  maxIndicatorPeriod: 400,
  maxLookback: 2000,
  maxLookbackBars: 5000,
  maxExplicitTargets: 5000,
  maxIdLength: 128,
  maxPatternRuleLookbackBars: 260,
} as const;

export type NativePriceBasis = 'raw' | 'adjusted';
export const NATIVE_CANONICAL_ADJUSTED_BASIS_KEY = 'split_bonus_demerger_rights_v1' as const;

export type NativeOhlcvField = 'open' | 'high' | 'low' | 'close' | 'volume';

export type NativeArithmeticOperator = 'add' | 'sub' | 'mul' | 'div';
export type NativeComparisonOperator = 'gt' | 'gte' | 'lt' | 'lte' | 'eq' | 'neq';
export type NativeLogicalOperator = 'and' | 'or';
export type NativeBinaryOperator =
  | NativeArithmeticOperator
  | NativeComparisonOperator
  | NativeLogicalOperator;

export type NativeIndicatorName = 'sma' | 'ema' | 'rsi' | 'atr' | 'volumeSma';

/**
 * All 98 built-in pattern IDs with accepted, fixture-backed Rust parity
 * (54 chart patterns + 44 TradingView candlestick patterns).
 * Everything else stays on the TypeScript path; it is never silently dropped.
 */
export const NATIVE_SUPPORTED_CANDLESTICK_PATTERN_IDS = [
  'candle_doji',
  'candle_dragonfly_doji_bullish',
  'candle_gravestone_doji_bearish',
  'candle_doji_star_bullish',
  'candle_doji_star_bearish',
  'candle_hammer_bullish',
  'candle_inverted_hammer_bullish',
  'candle_hanging_man_bearish',
  'candle_shooting_star_bearish',
  'candle_marubozu_white_bullish',
  'candle_marubozu_black_bearish',
  'candle_spinning_top_white',
  'candle_spinning_top_black',
  'candle_long_lower_shadow_bullish',
  'candle_long_upper_shadow_bearish',
  'candle_engulfing_bullish',
  'candle_engulfing_bearish',
  'candle_harami_bullish',
  'candle_harami_bearish',
  'candle_harami_cross_bullish',
  'candle_harami_cross_bearish',
  'candle_piercing_bullish',
  'candle_dark_cloud_cover_bearish',
  'candle_tweezer_bottom_bullish',
  'candle_tweezer_top_bearish',
  'candle_kicking_bullish',
  'candle_kicking_bearish',
  'candle_rising_window_bullish',
  'candle_falling_window_bearish',
  'candle_on_neck_bearish',
  'candle_morning_star_bullish',
  'candle_evening_star_bearish',
  'candle_morning_doji_star_bullish',
  'candle_evening_doji_star_bearish',
  'candle_abandoned_baby_bullish',
  'candle_abandoned_baby_bearish',
  'candle_three_white_soldiers_bullish',
  'candle_three_black_crows_bearish',
  'candle_tri_star_bullish',
  'candle_tri_star_bearish',
  'candle_rising_three_methods_bullish',
  'candle_falling_three_methods_bearish',
  'candle_upside_tasuki_gap_bullish',
  'candle_downside_tasuki_gap_bearish',
] as const;

export type NativeSupportedCandlestickPatternId =
  (typeof NATIVE_SUPPORTED_CANDLESTICK_PATTERN_IDS)[number];

export const NATIVE_SUPPORTED_PATTERN_IDS = [
  'chart_common_gap',
  'chart_breakaway_gap',
  'chart_runaway_gap',
  'chart_exhaustion_gap',
  'chart_island_reversal_top',
  'chart_island_reversal_bottom',
  'chart_double_bottom',
  'chart_double_top',
  'chart_triple_bottom',
  'chart_triple_top',
  'chart_v_bottom',
  'chart_spike_top',
  'chart_horn_bottom',
  'chart_horn_top',
  'chart_bump_run_bottom',
  'chart_bump_run_top',
  'chart_blow_off_top',
  'chart_rectangle_range',
  'chart_ascending_triangle',
  'chart_descending_triangle',
  'chart_symmetrical_triangle',
  'chart_falling_wedge_bottom',
  'chart_rising_wedge_top',
  'chart_diamond_bottom',
  'chart_diamond_top',
  'chart_diamond_pattern',
  'chart_broadening_bottom',
  'chart_broadening_formation',
  'chart_rising_three_methods',
  'chart_falling_three_methods',
  'chart_mat_hold_bullish',
  'chart_mat_hold_bearish',
  'chart_bull_flag',
  'chart_bear_flag',
  'chart_bull_pennant',
  'chart_bear_pennant',
  'chart_rising_channel',
  'chart_falling_channel',
  'chart_high_tight_flag',
  'chart_coil_volatility_squeeze',
  'chart_three_rising_valleys',
  'chart_three_falling_peaks',
  'chart_measured_move_up',
  'chart_measured_move_down',
  'chart_head_shoulders',
  'chart_inverse_head_shoulders',
  'chart_complex_head_shoulders',
  'chart_cup_handle',
  'chart_inverted_cup_handle',
  'chart_rounding_bottom',
  'chart_adam_eve_bottom',
  'chart_adam_eve_top',
  'chart_scallop_handle',
  'chart_rounding_top',
  'chart_vcp_volatility_contraction',
  'chart_base_on_base',
  'chart_breakout_retest',
  'chart_flat_base',
  'chart_tight_consolidation',
  'chart_failed_breakout',
  'chart_failed_breakdown',
  ...NATIVE_SUPPORTED_CANDLESTICK_PATTERN_IDS,
] as const;

export type NativeSupportedPatternId = (typeof NATIVE_SUPPORTED_PATTERN_IDS)[number];

export const NATIVE_SUPPORTED_PATTERN_NAMES: Record<NativeSupportedPatternId, string> = {
  chart_common_gap: 'Common Gap',
  chart_breakaway_gap: 'Breakaway Gap',
  chart_runaway_gap: 'Runaway Gap',
  chart_exhaustion_gap: 'Exhaustion Gap',
  chart_island_reversal_top: 'Island Reversal (Top)',
  chart_island_reversal_bottom: 'Island Reversal (Bottom)',
  chart_double_bottom: 'Double Bottom (W)',
  chart_double_top: 'Double Top (M)',
  chart_triple_bottom: 'Triple Bottom',
  chart_triple_top: 'Triple Top',
  chart_v_bottom: 'V-Bottom',
  chart_spike_top: 'Spike Top (V-Top)',
  chart_horn_bottom: 'Horn Bottom',
  chart_horn_top: 'Horn Top',
  chart_bump_run_bottom: 'Bump-and-Run Bottom',
  chart_bump_run_top: 'Bump-and-Run Top',
  chart_blow_off_top: 'Blow-off Top',
  chart_rectangle_range: 'Rectangle / Range',
  chart_ascending_triangle: 'Ascending Triangle',
  chart_descending_triangle: 'Descending Triangle',
  chart_symmetrical_triangle: 'Symmetrical Triangle',
  chart_falling_wedge_bottom: 'Falling Wedge (Bottom)',
  chart_rising_wedge_top: 'Rising Wedge (Top)',
  chart_diamond_bottom: 'Diamond Bottom',
  chart_diamond_top: 'Diamond Top',
  chart_diamond_pattern: 'Diamond Pattern',
  chart_broadening_bottom: 'Broadening Bottom',
  chart_broadening_formation: 'Broadening Formation',
  chart_rising_three_methods: 'Rising Three Methods',
  chart_falling_three_methods: 'Falling Three Methods',
  chart_mat_hold_bullish: 'Mat Hold (Bullish)',
  chart_mat_hold_bearish: 'Mat Hold (Bearish)',
  chart_bull_flag: 'Bull Flag',
  chart_bear_flag: 'Bear Flag',
  chart_bull_pennant: 'Bull Pennant',
  chart_bear_pennant: 'Bear Pennant',
  chart_rising_channel: 'Rising Channel',
  chart_falling_channel: 'Falling Channel',
  chart_high_tight_flag: 'High Tight Flag',
  chart_coil_volatility_squeeze: 'Coil / Volatility Squeeze',
  chart_three_rising_valleys: 'Three Rising Valleys',
  chart_three_falling_peaks: 'Three Falling Peaks',
  chart_measured_move_up: 'Measured Move Up',
  chart_measured_move_down: 'Measured Move Down',
  chart_head_shoulders: 'Head & Shoulders',
  chart_inverse_head_shoulders: 'Inv. Head & Shoulders',
  chart_complex_head_shoulders: 'Complex H&S',
  chart_cup_handle: 'Cup and Handle',
  chart_inverted_cup_handle: 'Inverted Cup & Handle',
  chart_rounding_bottom: 'Rounding Bottom',
  chart_adam_eve_bottom: 'Adam & Eve Bottom',
  chart_adam_eve_top: 'Adam & Eve Top',
  chart_scallop_handle: 'Scallop & Handle',
  chart_rounding_top: 'Rounding Top (Arch)',
  chart_vcp_volatility_contraction: 'VCP (Volatility Contraction)',
  chart_base_on_base: 'Base-on-Base',
  chart_breakout_retest: 'Breakout-Retest',
  chart_flat_base: 'Flat Base',
  chart_tight_consolidation: 'Tight Consolidation',
  chart_failed_breakout: 'Failed Breakout (Bull Trap)',
  chart_failed_breakdown: 'Failed Breakdown (Bear Trap)',
  candle_doji: 'Doji',
  candle_dragonfly_doji_bullish: 'Dragonfly Doji - Bullish',
  candle_gravestone_doji_bearish: 'Gravestone Doji - Bearish',
  candle_doji_star_bullish: 'Doji Star - Bullish',
  candle_doji_star_bearish: 'Doji Star - Bearish',
  candle_hammer_bullish: 'Hammer - Bullish',
  candle_inverted_hammer_bullish: 'Inverted Hammer - Bullish',
  candle_hanging_man_bearish: 'Hanging Man - Bearish',
  candle_shooting_star_bearish: 'Shooting Star - Bearish',
  candle_marubozu_white_bullish: 'Marubozu White - Bullish',
  candle_marubozu_black_bearish: 'Marubozu Black - Bearish',
  candle_spinning_top_white: 'Spinning Top White',
  candle_spinning_top_black: 'Spinning Top Black',
  candle_long_lower_shadow_bullish: 'Long Lower Shadow - Bullish',
  candle_long_upper_shadow_bearish: 'Long Upper Shadow - Bearish',
  candle_engulfing_bullish: 'Engulfing - Bullish',
  candle_engulfing_bearish: 'Engulfing - Bearish',
  candle_harami_bullish: 'Harami - Bullish',
  candle_harami_bearish: 'Harami - Bearish',
  candle_harami_cross_bullish: 'Harami Cross - Bullish',
  candle_harami_cross_bearish: 'Harami Cross - Bearish',
  candle_piercing_bullish: 'Piercing Line - Bullish',
  candle_dark_cloud_cover_bearish: 'Dark Cloud Cover - Bearish',
  candle_tweezer_bottom_bullish: 'Tweezer Bottom - Bullish',
  candle_tweezer_top_bearish: 'Tweezer Top - Bearish',
  candle_kicking_bullish: 'Kicking - Bullish',
  candle_kicking_bearish: 'Kicking - Bearish',
  candle_rising_window_bullish: 'Rising Window - Bullish',
  candle_falling_window_bearish: 'Falling Window - Bearish',
  candle_on_neck_bearish: 'On Neck - Bearish',
  candle_morning_star_bullish: 'Morning Star - Bullish',
  candle_evening_star_bearish: 'Evening Star - Bearish',
  candle_morning_doji_star_bullish: 'Morning Doji Star - Bullish',
  candle_evening_doji_star_bearish: 'Evening Doji Star - Bearish',
  candle_abandoned_baby_bullish: 'Abandoned Baby - Bullish',
  candle_abandoned_baby_bearish: 'Abandoned Baby - Bearish',
  candle_three_white_soldiers_bullish: 'Three White Soldiers - Bullish',
  candle_three_black_crows_bearish: 'Three Black Crows - Bearish',
  candle_tri_star_bullish: 'Tri-Star - Bullish',
  candle_tri_star_bearish: 'Tri-Star - Bearish',
  candle_rising_three_methods_bullish: 'Rising Three Methods - Bullish',
  candle_falling_three_methods_bearish: 'Falling Three Methods - Bearish',
  candle_upside_tasuki_gap_bullish: 'Upside Tasuki Gap - Bullish',
  candle_downside_tasuki_gap_bearish: 'Downside Tasuki Gap - Bearish',
};

export interface NativeNumberExprV1 {
  kind: 'number';
  value: number;
}

export interface NativeFieldExprV1 {
  kind: 'field';
  field: NativeOhlcvField;
  lookback: number;
}

export interface NativeBinaryExprV1 {
  kind: 'binary';
  op: NativeBinaryOperator;
  left: NativeExprV1;
  right: NativeExprV1;
}

export interface NativeIndicatorExprV1 {
  kind: 'indicator';
  name: NativeIndicatorName;
  period: number;
  input?: NativeExprV1;
}

export interface NativeCrossExprV1 {
  kind: 'crossover' | 'crossunder';
  left: NativeExprV1;
  right: NativeExprV1;
}

export interface NativePatternExprV1 {
  kind: 'pattern';
  id: NativeSupportedPatternId;
}

export interface NativeAbsExprV1 {
  kind: 'abs';
  input: NativeExprV1;
}

export interface NativeExtremaExprV1 {
  kind: 'min' | 'max';
  args: NativeExprV1[];
}

export interface NativeRollingExprV1 {
  kind: 'highest' | 'lowest';
  period: number;
  input: NativeExprV1;
}

export interface NativeShiftExprV1 {
  kind: 'ref' | 'change';
  lookback: number;
  input: NativeExprV1;
}

export type NativeChartIndicatorExprV1 =
  | { kind: 'chartIndicator'; name: 'wilderAtr'; period: number }
  | { kind: 'chartIndicator'; name: 'macd' | 'macdsignal' | 'macdhist'; input: NativeExprV1; fastPeriod: number; slowPeriod: number; signalPeriod: number }
  | { kind: 'chartIndicator'; name: 'bbupper' | 'bbmiddle' | 'bblower'; input: NativeExprV1; period: number; stdDev: number }
  | { kind: 'chartIndicator'; name: 'adx' | 'plusdi' | 'minusdi'; period: number }
  | { kind: 'chartIndicator'; name: 'supertrend' | 'supertrenddir'; period: number; multiplier: number }
  | { kind: 'chartIndicator'; name: 'stochk' | 'stochd'; period: number; smoothK: number; signalPeriod: number }
  | { kind: 'chartIndicator'; name: 'vwap' | 'obv' }
  | { kind: 'chartIndicator'; name: 'donchianupper' | 'donchianmid' | 'donchianlower'; period: number }
  | { kind: 'chartIndicator'; name: 'roc'; input: NativeExprV1; period: number }
  | {
    kind: 'chartIndicator';
    name:
      | 'ict_ms_bias'
      | 'ict_bos'
      | 'ict_choch'
      | 'ict_bsl'
      | 'ict_ssl'
      | 'ict_sweep'
      | 'ict_eq'
      | 'ict_pd_zone'
      | 'ict_dol';
    leftLen: number;
    rightLen: number;
  }
  | { kind: 'chartIndicator'; name: 'ict_mss' | 'ict_liq_run'; leftLen: number; rightLen: number; atrMult: number }
  | { kind: 'chartIndicator'; name: 'ict_eqh_level' | 'ict_eql_level'; leftLen: number; rightLen: number; atrTol: number }
  | { kind: 'chartIndicator'; name: 'ict_cisd'; minRun: number }
  | { kind: 'chartIndicator'; name: 'ict_disp'; atrPeriod: number; atrMult: number; minBodyRatio: number }
  | { kind: 'chartIndicator'; name: 'ict_ipda_high' | 'ict_ipda_low'; lookback: number }
  | { kind: 'chartIndicator'; name: 'ict_daily_bias' }
  | {
    kind: 'chartIndicator';
    name: 'ict_fvg_dir' | 'ict_fvg_retest' | 'ict_fvg_ce' | 'ict_ifvg' | 'ict_bpr' | 'ict_bpr_retest';
    atrMult: number;
  }
  | { kind: 'chartIndicator'; name: 'ict_vol_imb' }
  | { kind: 'chartIndicator'; name: 'ict_liq_void'; atrMult: number; minBars: number }
  | {
    kind: 'chartIndicator';
    name: 'ict_ob_retest' | 'ict_breaker_retest' | 'ict_mitigation_retest';
    leftLen: number;
    rightLen: number;
    atrMult: number;
  }
  | {
    kind: 'chartIndicator';
    name: 'ict_rejection_retest';
    leftLen: number;
    rightLen: number;
    wickRatio: number;
  }
  | {
    kind: 'chartIndicator';
    name: 'ict_2022_signal' | 'ict_unicorn_signal';
    leftLen: number;
    rightLen: number;
    atrMult: number;
  }
  | { kind: 'chartIndicator'; name: 'ict_turtle_soup'; lookback: number; maxBars: number }
  | { kind: 'chartIndicator'; name: 'ict_po3_signal'; accumBars: number }
  | {
    kind: 'chartIndicator';
    name: 'ict_ote_signal';
    leftLen: number;
    rightLen: number;
    fibLow: number;
    fibHigh: number;
  }
  | {
    kind: 'chartIndicator';
    name: 'ict_mmbm_signal' | 'ict_mmsm_signal';
    leftLen: number;
    rightLen: number;
    htfMult: number;
  }
  | {
    kind: 'chartIndicator';
    name: 'ict_smt_div';
    leftLen: number;
    rightLen: number;
  };

export type NativeExprV1 =
  | NativeNumberExprV1
  | NativeFieldExprV1
  | NativeBinaryExprV1
  | NativeIndicatorExprV1
  | NativeCrossExprV1
  | NativePatternExprV1
  | NativeAbsExprV1
  | NativeExtremaExprV1
  | NativeRollingExprV1
  | NativeShiftExprV1
  | NativeChartIndicatorExprV1;

export interface NativeScanRuleV1 {
  id: string;
  expression: NativeExprV1;
}

export interface NativeExplicitTargetsUniverseV1 {
  source: 'explicitTargets';
  targets: Array<{ exchange: string; symbol: string }>;
}

/**
 * `activeNseEq` means exactly NSE series `EQ`. It is intentionally narrower than the
 * existing UI `nseEquity` option (EQ/BE/BZ/SM/ST/SZ) and never replaces it.
 */
export interface NativeActiveNseEqUniverseV1 {
  source: 'activeNseEq';
}

export interface NativeActiveBseUniverseV1 {
  source: 'activeBse';
}

export interface NativeExchangeFilterUniverseV1 {
  source: 'exchangeFilter';
  exchange: string;
  seriesIn?: string[];
  activeOnly?: boolean;
}

export type NativeScanUniverseV1 =
  | NativeExplicitTargetsUniverseV1
  | NativeActiveNseEqUniverseV1
  | NativeActiveBseUniverseV1
  | NativeExchangeFilterUniverseV1;

export interface NativeScanEvaluationV1 {
  /** Inclusive last bar date (`YYYY-MM-DD`). Omitted means "latest available". */
  asOfDate?: string | null;
  lookbackBars?: number | null;
  evaluateHistory: boolean;
  /** Raw is the compatibility-preserving default, matching `adjusted: false`. */
  priceBasis: NativePriceBasis;
  includeDividendAdjustments?: boolean;
  includeRightsAdjustments?: boolean;
}

export interface NativeScanRequestV1 {
  schemaVersion: typeof NATIVE_SCAN_SCHEMA_VERSION;
  requestedRunId: string;
  universe: NativeScanUniverseV1;
  evaluation: NativeScanEvaluationV1;
  rules: NativeScanRuleV1[];
}

export type NativeCustomSignalRequestV1 = Omit<NativeScanRequestV1, 'rules'> & {
  customSignals: {
    evaluatorVersion: typeof NATIVE_CUSTOM_SIGNAL_VERSION;
    databaseIdentity: string;
    rules: NativeCustomSignalRule[];
  };
};

export type NativeTargetOutcomeStatus = 'match' | 'no-match' | 'skipped' | 'error';

export interface NativeScanDiagnosticV1 {
  code: string;
  message: string;
  target?: { exchange: string; symbol: string } | null;
  ruleId?: string | null;
}

export interface NativeScanCountsV1 {
  targets: number;
  matched: number;
  noMatch: number;
  skipped: number;
  failed: number;
}

/**
 * Accepted chart-pattern details carried by a native match (P0-02).
 *
 * Field names and semantics mirror `ChartPatternResultDetailsV1` in
 * `src-tauri-shell/src/scanner_contract.rs`, so a native result can be converted into the
 * existing `ScannerResult` without dropping identity, levels or geometry.
 */
export interface NativeScanPatternDetailsV1 {
  family: string;
  confidence: number;
  patternStartDate?: string | null;
  patternEndDate: string;
  breakoutLevel?: number | null;
  supportLevel?: number | null;
  resistanceLevel?: number | null;
  necklineLevel?: number | null;
  targetPrice?: number | null;
  stopLossPrice?: number | null;
  potentialGainPct?: number | null;
  riskRewardRatio?: number | null;
  pivots?: Array<{ index: number; date: string; price: number; kind: string }> | null;
  /** Accepted overlay geometry, passed through untouched. */
  geometry?: unknown;
}

export interface NativeScanMatchV1 {
  exchange: string;
  symbol: string;
  ruleId: string;
  date: string;
  value?: number;
  /** Optional accepted metadata; absent means "not produced", never "neutral". */
  scannerName?: string;
  categoryId?: string;
  categoryName?: string;
  direction?: 'bullish' | 'bearish' | 'neutral';
  score?: number;
  reasons?: string[];
  values?: Record<string, number | string | boolean | null>;
  source?: string;
  pattern?: NativeScanPatternDetailsV1;
  /**
   * Grouped historical summary for consecutive pattern matches, matching `history` on the
   * accepted `ScannerResult`. Native historical runs group exactly like the TypeScript
   * evaluation, so counts and history annotations cannot diverge when the backend is
   * switched.
   */
  history?: NativeScanMatchHistoryV1;
}

export interface NativeScanMatchHistoryV1 {
  firstMatchedDate: string;
  lastMatchedDate: string;
  matchCount: number;
}

export interface NativeScanProgressEventV1 {
  eventVersion: typeof NATIVE_SCAN_EVENT_VERSION;
  runId: string;
  /** Strictly increasing per run; ordering guard for stale/late events. */
  sequence: number;
  databaseIdentity: string;
  completed: number;
  total: number;
  currentTarget?: { exchange: string; symbol: string } | null;
  counts: NativeScanCountsV1;
}

export interface NativeScanMatchBatchEventV1 {
  eventVersion: typeof NATIVE_SCAN_EVENT_VERSION;
  runId: string;
  sequence: number;
  databaseIdentity: string;
  matches: NativeScanMatchV1[];
}

export interface NativeNumericRuleHistoryCoverageV1 {
  ruleId: string;
  firstEvaluatedDate: string;
  lastEvaluatedDate: string;
  evaluatedEndpointCount: number;
  /** Eligible endpoints omitted by the numeric cap within the loaded input. */
  omittedEligibleEndpointCount: number;
}

export interface NativeNumericHistoryCoverageV1 {
  exchange: string;
  symbol: string;
  inputFirstDate: string;
  inputLastDate: string;
  inputBarCount: number;
  /** The input filled the requested read window. Older bars may exist. */
  olderInputUnknown: boolean;
  rules: NativeNumericRuleHistoryCoverageV1[];
}

export interface NativeScanStepTimesV1 {
  readMs: number;
  rulesMs: number;
  alertsMs: number;
}

export interface NativeScanCompleteEventV1 {
  eventVersion: typeof NATIVE_SCAN_EVENT_VERSION;
  runId: string;
  sequence: number;
  databaseIdentity: string;
  cancelled: boolean;
  durationMs: number;
  counts: NativeScanCountsV1;
  /** Workers the run actually used, not the requested count (P1-08). */
  workersUsed?: number;
  /** Time per step, added up over the workers. Left out by older executables. */
  stepTimes?: NativeScanStepTimesV1;
  diagnostics: NativeScanDiagnosticV1[];
  /** Number of would-be emitted result records for a custom-signal run. */
  customSignalResultCount?: number;
  /** Present only for targets with completed numeric history in an uncancelled run. */
  numericHistoryCoverage?: NativeNumericHistoryCoverageV1[];
  /** Present only when bar-level alert rules triggered in an uncancelled run. */
  barAlertHits?: NativeBarAlertHitV1[];
  /**
   * Targets whose adjusted prices were calculated from the raw prices, because their adjusted
   * file was missing, out of date or damaged. They were scanned like the others.
   */
  calculatedAdjustedTargets?: Array<{ exchange: string; symbol: string }>;
}

export interface NativeScanErrorEventV1 {
  eventVersion: typeof NATIVE_SCAN_EVENT_VERSION;
  runId: string;
  sequence: number;
  databaseIdentity: string;
  code: string;
  message: string;
  counts: NativeScanCountsV1;
  diagnostics: NativeScanDiagnosticV1[];
}

export interface NativeScanStartAckV1 {
  accepted: true;
  runId: string;
  schemaVersion: typeof NATIVE_SCAN_SCHEMA_VERSION;
  databaseIdentity: string;
  workerCount: number;
  totalTargets: number;
}

export interface NativeScanCancelAckV1 {
  runId: string;
  cancelRequested: boolean;
  /** True when the run was already finished/unknown, so cancel was a no-op. */
  alreadyFinished: boolean;
}

export const NATIVE_SIGNAL_PRESET_IDS = [
  'signal_golden_cross',
  'signal_death_cross',
  'signal_rsi_oversold_bounce',
  'signal_rsi_overbought_drop',
] as const;
export const NATIVE_SIGNAL_PRESET_EVALUATOR_VERSION = 1 as const;

export type NativeSignalPresetId = typeof NATIVE_SIGNAL_PRESET_IDS[number];

export function isNativeSignalPresetId(id: string): id is NativeSignalPresetId {
  return (NATIVE_SIGNAL_PRESET_IDS as readonly string[]).includes(id);
}

export interface NativeSignalPresetCapabilitiesV1 {
  evaluatorVersion: 1;
  supportedIds: readonly string[];
}

export const NATIVE_BAR_ALERT_EVALUATOR_VERSION = 1 as const;
export const NATIVE_BAR_ALERT_LIMITS = {
  maxRules: 128,
  maxHits: 4096,
  maxRuleIdBytes: 128,
  maxSymbolBytes: 64,
  maxIndicatorPeriod: 500,
} as const;

export interface NativeBarAlertCapabilitiesV1 {
  evaluatorVersion: 1;
  maxRules: number;
  maxHits: number;
  alertOnly?: boolean;
}

export function isNativeBarAlertCapability(value: unknown): value is NativeBarAlertCapabilitiesV1 {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Partial<NativeBarAlertCapabilitiesV1>;
  return (
    candidate.evaluatorVersion === NATIVE_BAR_ALERT_EVALUATOR_VERSION &&
    typeof candidate.maxRules === 'number' &&
    Number.isInteger(candidate.maxRules) &&
    candidate.maxRules > 0 &&
    typeof candidate.maxHits === 'number' &&
    Number.isInteger(candidate.maxHits) &&
    candidate.maxHits > 0
  );
}

export type NativeBarAlertConditionV1 =
  | {
      kind: 'price';
      field: 'open' | 'high' | 'low' | 'close' | 'volume' | 'changePercent';
      operator: 'above' | 'below' | 'crosses_above' | 'crosses_below';
      value: number;
    }
  | {
      kind: 'indicator';
      left: string;
      right: string | null;
      operator: 'above' | 'below' | 'crosses_above' | 'crosses_below';
      value: number | null;
    }
  | {
      kind: 'drawing';
      drawingKind: 'hline' | 'trendline' | 'ray';
      operator: 'crosses' | 'crosses_above' | 'crosses_below';
      price: number | null;
      startIndex: number | null;
      startDate: string | null;
      startPrice: number | null;
      endIndex: number | null;
      endDate: string | null;
      endPrice: number | null;
      /** The line is straight on a log scale. Left out for a regular one. */
      logScale?: boolean;
    };

export interface NativeBarAlertRuleV1 {
  id: string;
  scope: 'current-chart' | 'any-scanned-symbol';
  exchange: string | null;
  symbol: string | null;
  condition: NativeBarAlertConditionV1;
}

export interface NativeBarAlertBatchV1 {
  evaluatorVersion: typeof NATIVE_BAR_ALERT_EVALUATOR_VERSION;
  rules: NativeBarAlertRuleV1[];
}

export interface NativeBarAlertHitV1 {
  ruleId: string;
  exchange: string;
  symbol: string;
  date: string;
  triggerValue: number;
}

export interface NativeScannerCapabilitiesV1 {
  contractVersion: typeof NATIVE_SCAN_CONTRACT_VERSION;
  schemaVersion: typeof NATIVE_SCAN_SCHEMA_VERSION;
  defaultEnabled: boolean;
  workerCount: number;
  supportedPatternIds: readonly string[];
  supportedIndicatorNames: readonly NativeIndicatorName[];
  signalPresets?: NativeSignalPresetCapabilitiesV1;
  customSignals?: NativeCustomSignalCapabilitiesV1;
  barAlerts?: NativeBarAlertCapabilitiesV1;
  customSignalSelection?: string;
  adjustedBasisKey?: string;
  supportedUniverseSources: readonly NativeScanUniverseV1['source'][];
  maxLimits: { readonly [K in keyof typeof NATIVE_SCAN_LIMITS]: number };
}

export interface NativeScanValidationIssue {
  path: string;
  code: string;
  message: string;
}

export type NativeScanValidationResult =
  | { ok: true; request: NativeScanRequestV1 }
  | { ok: false; issues: NativeScanValidationIssue[] };

const JSON_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const ID_PATTERN = /^[A-Za-z0-9_.:-]+$/;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function checkInteger(
  value: unknown,
  path: string,
  minimum: number,
  maximum: number,
  issues: NativeScanValidationIssue[],
): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || !Number.isInteger(value)) {
    issues.push({ path, code: 'not-an-integer', message: `${path} must be a finite integer.` });
    return null;
  }
  if (value < minimum || value > maximum) {
    issues.push({
      path,
      code: 'out-of-range',
      message: `${path} must be between ${minimum} and ${maximum}; received ${value}.`,
    });
    return null;
  }
  return value;
}

function checkIdentifier(
  value: unknown,
  path: string,
  issues: NativeScanValidationIssue[],
): string | null {
  if (typeof value !== 'string' || value.trim().length === 0) {
    issues.push({ path, code: 'missing-identifier', message: `${path} must be a non-empty string.` });
    return null;
  }
  if (value.length > NATIVE_SCAN_LIMITS.maxIdLength || !ID_PATTERN.test(value)) {
    issues.push({
      path,
      code: 'invalid-identifier',
      message: `${path} must match ${ID_PATTERN.source} and be at most ${NATIVE_SCAN_LIMITS.maxIdLength} characters.`,
    });
    return null;
  }
  return value;
}

/**
 * Target symbols only (`universe.targets[i].symbol`). Real exchange symbols contain `&`
 * (`M&M`, `J&KBANK`) and single internal spaces (`NIFTY 50`). The pattern forbids leading,
 * trailing and repeated spaces; the extra checks mirror the Rust `is_target_symbol` and
 * stay inside what the storage layer's `validate_component` accepts.
 */
const TARGET_SYMBOL_PATTERN = /^[A-Za-z0-9_.:&-]+(?: [A-Za-z0-9_.:&-]+)*$/;
const RESERVED_DEVICE_STEM_PATTERN = /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/;

function isNativeScanTargetSymbol(value: string): boolean {
  if (value.length > NATIVE_SCAN_LIMITS.maxIdLength || !TARGET_SYMBOL_PATTERN.test(value)) return false;
  if (value.endsWith('.') || value.includes('..')) return false;
  const stem = value.split('.')[0].trimEnd().toUpperCase();
  return !RESERVED_DEVICE_STEM_PATTERN.test(stem);
}

function checkTargetSymbol(
  value: unknown,
  path: string,
  issues: NativeScanValidationIssue[],
): string | null {
  if (typeof value !== 'string' || value.trim().length === 0) {
    issues.push({ path, code: 'missing-identifier', message: `${path} must be a non-empty string.` });
    return null;
  }
  if (!isNativeScanTargetSymbol(value)) {
    issues.push({
      path,
      code: 'invalid-identifier',
      message: `${path} must be a valid exchange symbol of at most ${NATIVE_SCAN_LIMITS.maxIdLength} characters.`,
    });
    return null;
  }
  return value;
}

function checkIsoDate(
  value: unknown,
  path: string,
  issues: NativeScanValidationIssue[],
): string | null {
  if (typeof value !== 'string' || !JSON_DATE_PATTERN.test(value)) {
    issues.push({ path, code: 'invalid-date', message: `${path} must be a YYYY-MM-DD date.` });
    return null;
  }
  const [year, month, day] = value.split('-').map((part) => Number(part));
  const parsed = new Date(Date.UTC(year!, month! - 1, day!));
  if (
    parsed.getUTCFullYear() !== year ||
    parsed.getUTCMonth() !== month! - 1 ||
    parsed.getUTCDate() !== day
  ) {
    issues.push({ path, code: 'invalid-date', message: `${path} is not a real calendar date.` });
    return null;
  }
  return value;
}

interface AstWalkState {
  nodes: number;
  issues: NativeScanValidationIssue[];
}

function requireObject(
  value: unknown,
  path: string,
  issues: NativeScanValidationIssue[],
): Record<string, unknown> | null {
  if (!isPlainObject(value)) {
    issues.push({ path, code: 'not-an-object', message: `${path} must be an object.` });
    return null;
  }
  return value;
}

function rejectUnknownKeys(
  value: Record<string, unknown>,
  allowed: readonly string[],
  path: string,
  issues: NativeScanValidationIssue[],
): void {
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) {
      issues.push({
        path: `${path}.${key}`,
        code: 'unknown-field',
        message: `${path} contains unsupported field "${key}".`,
      });
    }
  }
}

function walkExpr(
  value: unknown,
  path: string,
  depth: number,
  state: AstWalkState,
): NativeExprV1 | null {
  if (depth > NATIVE_SCAN_LIMITS.maxAstDepth) {
    state.issues.push({
      path,
      code: 'max-depth',
      message: `${path} exceeds the maximum AST depth of ${NATIVE_SCAN_LIMITS.maxAstDepth}.`,
    });
    return null;
  }
  state.nodes += 1;
  if (state.nodes > NATIVE_SCAN_LIMITS.maxAstNodes) {
    state.issues.push({
      path,
      code: 'max-nodes',
      message: `${path} exceeds the maximum AST node count of ${NATIVE_SCAN_LIMITS.maxAstNodes}.`,
    });
    return null;
  }

  const expr = requireObject(value, path, state.issues);
  if (!expr) return null;

  switch (expr.kind) {
    case 'number': {
      rejectUnknownKeys(expr, ['kind', 'value'], path, state.issues);
      const numeric = expr.value;
      if (typeof numeric !== 'number' || !Number.isFinite(numeric)) {
        state.issues.push({
          path: `${path}.value`,
          code: 'non-finite-number',
          message: `${path}.value must be a finite number.`,
        });
        return null;
      }
      return { kind: 'number', value: numeric };
    }
    case 'field': {
      rejectUnknownKeys(expr, ['kind', 'field', 'lookback'], path, state.issues);
      const fields: NativeOhlcvField[] = ['open', 'high', 'low', 'close', 'volume'];
      if (typeof expr.field !== 'string' || !fields.includes(expr.field as NativeOhlcvField)) {
        state.issues.push({
          path: `${path}.field`,
          code: 'unsupported-field',
          message: `${path}.field must be one of ${fields.join(', ')}.`,
        });
        return null;
      }
      const lookback = checkInteger(
        expr.lookback,
        `${path}.lookback`,
        0,
        NATIVE_SCAN_LIMITS.maxLookback,
        state.issues,
      );
      if (lookback === null) return null;
      return { kind: 'field', field: expr.field as NativeOhlcvField, lookback };
    }
    case 'binary': {
      rejectUnknownKeys(expr, ['kind', 'op', 'left', 'right'], path, state.issues);
      const operators: NativeBinaryOperator[] = [
        'add', 'sub', 'mul', 'div',
        'gt', 'gte', 'lt', 'lte', 'eq', 'neq',
        'and', 'or',
      ];
      if (typeof expr.op !== 'string' || !operators.includes(expr.op as NativeBinaryOperator)) {
        state.issues.push({
          path: `${path}.op`,
          code: 'unsupported-operator',
          message: `${path}.op must be one of ${operators.join(', ')}.`,
        });
        return null;
      }
      const left = walkExpr(expr.left, `${path}.left`, depth + 1, state);
      const right = walkExpr(expr.right, `${path}.right`, depth + 1, state);
      if (!left || !right) return null;
      return { kind: 'binary', op: expr.op as NativeBinaryOperator, left, right };
    }
    case 'indicator': {
      rejectUnknownKeys(expr, ['kind', 'name', 'period', 'input'], path, state.issues);
      const names: NativeIndicatorName[] = ['sma', 'ema', 'rsi', 'atr', 'volumeSma'];
      if (typeof expr.name !== 'string' || !names.includes(expr.name as NativeIndicatorName)) {
        state.issues.push({
          path: `${path}.name`,
          code: 'unsupported-indicator',
          message: `${path}.name must be one of ${names.join(', ')}.`,
        });
        return null;
      }
      const period = checkInteger(
        expr.period,
        `${path}.period`,
        2,
        NATIVE_SCAN_LIMITS.maxIndicatorPeriod,
        state.issues,
      );
      if (period === null) return null;
      const name = expr.name as NativeIndicatorName;
      // ATR consumes whole bars; volumeSma consumes volume. Only sma/ema/rsi take input.
      const acceptsInput = name === 'sma' || name === 'ema' || name === 'rsi';
      if (expr.input !== undefined && !acceptsInput) {
        state.issues.push({
          path: `${path}.input`,
          code: 'unsupported-input',
          message: `${path}.input is not supported for the ${name} indicator.`,
        });
        return null;
      }
      const input = acceptsInput && expr.input !== undefined
        ? walkExpr(expr.input, `${path}.input`, depth + 1, state)
        : undefined;
      if (acceptsInput && expr.input !== undefined && !input) return null;
      return input
        ? { kind: 'indicator', name, period, input }
        : { kind: 'indicator', name, period };
    }
    case 'crossover':
    case 'crossunder': {
      rejectUnknownKeys(expr, ['kind', 'left', 'right'], path, state.issues);
      const left = walkExpr(expr.left, `${path}.left`, depth + 1, state);
      const right = walkExpr(expr.right, `${path}.right`, depth + 1, state);
      if (!left || !right) return null;
      return { kind: expr.kind, left, right };
    }
    case 'pattern': {
      rejectUnknownKeys(expr, ['kind', 'id'], path, state.issues);
      if (
        typeof expr.id !== 'string' ||
        !(NATIVE_SUPPORTED_PATTERN_IDS as readonly string[]).includes(expr.id)
      ) {
        state.issues.push({
          path: `${path}.id`,
          code: 'unsupported-pattern',
          message: `${path}.id must be one of ${NATIVE_SUPPORTED_PATTERN_IDS.join(', ')}; other patterns stay on the TypeScript path.`,
        });
        return null;
      }
      return { kind: 'pattern', id: expr.id as NativeSupportedPatternId };
    }
    default:
      state.issues.push({
        path: `${path}.kind`,
        code: 'unsupported-node',
        message: `${path} has unsupported AST node kind "${String(expr.kind)}".`,
      });
      return null;
  }
}

/**
 * Validates an untrusted value as a `NativeScanRequestV1`.
 *
 * Rejects unknown fields, non-finite numbers, oversized/deep ASTs, unsupported
 * pattern ids, negative lookbacks and malformed dates *before* any scan work.
 */
export function validateNativeScanRequestV1(value: unknown): NativeScanValidationResult {
  return validateNativeScanEnvelope(value, false);
}

export function validateNativeCustomSignalEnvelope(
  envelope: Omit<NativeScanRequestV1, 'rules'>,
): NativeScanValidationResult {
  return validateNativeScanEnvelope({ ...envelope, rules: [] }, true);
}

function validateNativeScanEnvelope(value: unknown, allowEmptyRules: boolean): NativeScanValidationResult {
  const issues: NativeScanValidationIssue[] = [];
  const root = requireObject(value, 'request', issues);
  if (!root) return { ok: false, issues };

  rejectUnknownKeys(
    root,
    ['schemaVersion', 'requestedRunId', 'universe', 'evaluation', 'rules'],
    'request',
    issues,
  );

  if (root.schemaVersion !== NATIVE_SCAN_SCHEMA_VERSION) {
    issues.push({
      path: 'request.schemaVersion',
      code: 'unsupported-schema',
      message: `request.schemaVersion must be ${NATIVE_SCAN_SCHEMA_VERSION}.`,
    });
  }

  const requestedRunId = checkIdentifier(root.requestedRunId, 'request.requestedRunId', issues);

  // -- universe -------------------------------------------------------------
  const universeValue = requireObject(root.universe, 'request.universe', issues);
  let universe: NativeScanUniverseV1 | null = null;
  if (universeValue) {
    const source = universeValue.source;
    if (source === 'explicitTargets') {
      rejectUnknownKeys(universeValue, ['source', 'targets'], 'request.universe', issues);
      const rawTargets = universeValue.targets;
      if (!Array.isArray(rawTargets) || rawTargets.length === 0) {
        issues.push({
          path: 'request.universe.targets',
          code: 'missing-targets',
          message: 'request.universe.targets must be a non-empty array for explicitTargets.',
        });
      } else if (rawTargets.length > NATIVE_SCAN_LIMITS.maxExplicitTargets) {
        issues.push({
          path: 'request.universe.targets',
          code: 'too-many-targets',
          message: `request.universe.targets must contain at most ${NATIVE_SCAN_LIMITS.maxExplicitTargets} entries.`,
        });
      } else {
        const seen = new Set<string>();
        const targets: Array<{ exchange: string; symbol: string }> = [];
        rawTargets.forEach((entry, index) => {
          const path = `request.universe.targets[${index}]`;
          const target = requireObject(entry, path, issues);
          if (!target) return;
          rejectUnknownKeys(target, ['exchange', 'symbol'], path, issues);
          const exchange = checkIdentifier(target.exchange, `${path}.exchange`, issues);
          const symbol = checkTargetSymbol(target.symbol, `${path}.symbol`, issues);
          if (!exchange || !symbol) return;
          const key = `${exchange.toUpperCase()}:${symbol.toUpperCase()}`;
          if (seen.has(key)) {
            issues.push({
              path,
              code: 'duplicate-target',
              message: `${path} duplicates ${exchange}:${symbol}.`,
            });
            return;
          }
          seen.add(key);
          targets.push({ exchange, symbol });
        });
        if (targets.length > 0) universe = { source: 'explicitTargets', targets };
      }
    } else if (source === 'activeNseEq' || source === 'activeBse') {
      rejectUnknownKeys(universeValue, ['source'], 'request.universe', issues);
      universe = { source };
    } else if (source === 'exchangeFilter') {
      rejectUnknownKeys(
        universeValue,
        ['source', 'exchange', 'seriesIn', 'activeOnly'],
        'request.universe',
        issues,
      );
      const exchange = checkIdentifier(
        universeValue.exchange,
        'request.universe.exchange',
        issues,
      );
      let seriesIn: string[] | undefined;
      if (universeValue.seriesIn !== undefined && universeValue.seriesIn !== null) {
        if (!Array.isArray(universeValue.seriesIn)) {
          issues.push({
            path: 'request.universe.seriesIn',
            code: 'not-an-array',
            message: 'request.universe.seriesIn must be an array of strings.',
          });
        } else {
          const parsedSeries: string[] = [];
          universeValue.seriesIn.forEach((entry, index) => {
            const item = checkIdentifier(
              entry,
              `request.universe.seriesIn[${index}]`,
              issues,
            );
            if (item !== null) {
              parsedSeries.push(item.toUpperCase());
            }
          });
          seriesIn = parsedSeries;
        }
      }
      let activeOnly: boolean | undefined;
      if (universeValue.activeOnly !== undefined && universeValue.activeOnly !== null) {
        if (typeof universeValue.activeOnly !== 'boolean') {
          issues.push({
            path: 'request.universe.activeOnly',
            code: 'not-a-boolean',
            message: 'request.universe.activeOnly must be a boolean.',
          });
        } else {
          activeOnly = universeValue.activeOnly;
        }
      }
      if (exchange) {
        universe = {
          source: 'exchangeFilter',
          exchange: exchange.trim().toUpperCase().replace(/-/g, '_'),
          ...(seriesIn !== undefined ? { seriesIn } : {}),
          ...(activeOnly !== undefined ? { activeOnly } : {}),
        };
      }
    } else {
      issues.push({
        path: 'request.universe.source',
        code: 'unsupported-universe',
        message: 'request.universe.source must be explicitTargets, activeNseEq, activeBse or exchangeFilter.',
      });
    }
  }

  // -- evaluation -----------------------------------------------------------
  const evaluationValue = requireObject(root.evaluation, 'request.evaluation', issues);
  let evaluation: NativeScanEvaluationV1 | null = null;
  if (evaluationValue) {
    rejectUnknownKeys(
      evaluationValue,
      [
        'asOfDate',
        'lookbackBars',
        'evaluateHistory',
        'priceBasis',
        'includeDividendAdjustments',
        'includeRightsAdjustments',
      ],
      'request.evaluation',
      issues,
    );
    const rawAsOf = evaluationValue.asOfDate;
    const asOfDate = rawAsOf === undefined || rawAsOf === null
      ? null
      : checkIsoDate(rawAsOf, 'request.evaluation.asOfDate', issues);
    const rawLookback = evaluationValue.lookbackBars;
    const lookbackBars = rawLookback === undefined || rawLookback === null
      ? null
      : checkInteger(
          rawLookback,
          'request.evaluation.lookbackBars',
          1,
          NATIVE_SCAN_LIMITS.maxLookbackBars,
          issues,
        );
    if (typeof evaluationValue.evaluateHistory !== 'boolean') {
      issues.push({
        path: 'request.evaluation.evaluateHistory',
        code: 'not-a-boolean',
        message: 'request.evaluation.evaluateHistory must be a boolean.',
      });
    }
    const priceBasis = evaluationValue.priceBasis;
    if (priceBasis !== 'raw' && priceBasis !== 'adjusted') {
      issues.push({
        path: 'request.evaluation.priceBasis',
        code: 'unsupported-price-basis',
        message: 'request.evaluation.priceBasis must be "raw" or "adjusted".',
      });
    }
    for (const flag of ['includeDividendAdjustments', 'includeRightsAdjustments'] as const) {
      const raw = evaluationValue[flag];
      if (raw !== undefined && typeof raw !== 'boolean') {
        issues.push({
          path: `request.evaluation.${flag}`,
          code: 'not-a-boolean',
          message: `request.evaluation.${flag} must be a boolean when present.`,
        });
      }
    }
    const includeDividend = evaluationValue.includeDividendAdjustments === true;
    const includeRights = evaluationValue.includeRightsAdjustments === true;
    if (priceBasis === 'raw' && (includeDividend || includeRights)) {
      issues.push({
        path: 'request.evaluation.priceBasis',
        code: 'basis-flag-conflict',
        message: 'Dividend/rights adjustments require priceBasis "adjusted".',
      });
    }
    if (
      asOfDate !== undefined &&
      typeof evaluationValue.evaluateHistory === 'boolean' &&
      (priceBasis === 'raw' || priceBasis === 'adjusted')
    ) {
      evaluation = {
        asOfDate,
        lookbackBars,
        evaluateHistory: evaluationValue.evaluateHistory,
        priceBasis,
        ...(includeDividend ? { includeDividendAdjustments: true } : {}),
        ...(includeRights ? { includeRightsAdjustments: true } : {}),
      };
    }
  }

  // -- rules ----------------------------------------------------------------
  const rawRules = root.rules;
  let rules: NativeScanRuleV1[] | null = null;
  if (!Array.isArray(rawRules) || (!allowEmptyRules && rawRules.length === 0)) {
    issues.push({
      path: 'request.rules',
      code: 'missing-rules',
      message: 'request.rules must be a non-empty array.',
    });
  } else if (rawRules.length > NATIVE_SCAN_LIMITS.maxRules) {
    issues.push({
      path: 'request.rules',
      code: 'too-many-rules',
      message: `request.rules must contain at most ${NATIVE_SCAN_LIMITS.maxRules} entries.`,
    });
  } else {
    const state: AstWalkState = { nodes: 0, issues };
    const seenRuleIds = new Set<string>();
    const parsedRules: NativeScanRuleV1[] = [];
    rawRules.forEach((entry, index) => {
      const path = `request.rules[${index}]`;
      const rule = requireObject(entry, path, issues);
      if (!rule) return;
      rejectUnknownKeys(rule, ['id', 'expression'], path, issues);
      const id = checkIdentifier(rule.id, `${path}.id`, issues);
      if (id === null) return;
      if (seenRuleIds.has(id)) {
        issues.push({ path: `${path}.id`, code: 'duplicate-rule', message: `${path}.id "${id}" is duplicated.` });
        return;
      }
      seenRuleIds.add(id);
      const expression = walkExpr(rule.expression, `${path}.expression`, 1, state);
      if (!expression) return;
      parsedRules.push({ id, expression });
    });
    if (parsedRules.length === rawRules.length) rules = parsedRules;
  }

  if (issues.length > 0) return { ok: false, issues };
  return {
    ok: true,
    request: {
      schemaVersion: NATIVE_SCAN_SCHEMA_VERSION,
      requestedRunId: requestedRunId!,
      universe: universe!,
      evaluation: evaluation!,
      rules: rules!,
    },
  };
}

/** Capabilities the UI negotiates before offering the native backend. */
export function createNativeScannerCapabilitiesV1(
  workerCount = 0,
): NativeScannerCapabilitiesV1 {
  return {
    contractVersion: NATIVE_SCAN_CONTRACT_VERSION,
    schemaVersion: NATIVE_SCAN_SCHEMA_VERSION,
    defaultEnabled: false,
    workerCount,
    supportedPatternIds: [...NATIVE_SUPPORTED_PATTERN_IDS],
    supportedIndicatorNames: ['sma', 'ema', 'rsi', 'atr', 'volumeSma'],
    supportedUniverseSources: ['explicitTargets', 'activeNseEq', 'activeBse', 'exchangeFilter'],
    maxLimits: NATIVE_SCAN_LIMITS,
  };
}

/**
 * Splits a requested scanner-id list into the native-supported subset and the rest.
 * The remainder must stay on the TypeScript path; it is never mapped to "nothing".
 */
export function splitNativeSupportedScannerIds(scannerIds: readonly string[]): {
  native: string[];
  remaining: string[];
} {
  const supported = new Set<string>(NATIVE_SUPPORTED_PATTERN_IDS);
  const native: string[] = [];
  const remaining: string[] = [];
  for (const id of scannerIds) {
    if (supported.has(id)) native.push(id);
    else remaining.push(id);
  }
  return { native, remaining };
}

/**
 * A rule expression is "pure math" when it contains no `pattern` node, so it is
 * independent of the chart-pattern worker and can be compiled by the TS AST compiler.
 */
export function isPureMathNativeExpression(expression: NativeExprV1): boolean {
  switch (expression.kind) {
    case 'number':
    case 'field':
      return true;
    case 'binary':
      return (
        isPureMathNativeExpression(expression.left) &&
        isPureMathNativeExpression(expression.right)
      );
    case 'indicator':
      return expression.input === undefined || isPureMathNativeExpression(expression.input);
    case 'crossover':
    case 'crossunder':
      return (
        isPureMathNativeExpression(expression.left) &&
        isPureMathNativeExpression(expression.right)
      );
    case 'pattern':
      return false;
    case 'abs':
    case 'highest':
    case 'lowest':
    case 'ref':
    case 'change':
      return isPureMathNativeExpression(expression.input);
    case 'min':
    case 'max':
      return expression.args.every(isPureMathNativeExpression);
    case 'chartIndicator':
      return !('input' in expression) || isPureMathNativeExpression(expression.input);
  }
}
