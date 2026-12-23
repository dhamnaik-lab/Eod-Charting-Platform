export const CHART_GAP_CATEGORY_ID = 'chart_patterns_gap';
export const CHART_GAP_CATEGORY_NAME = 'Chart Patterns - Gaps';
export const CHART_REVERSAL_CATEGORY_ID = 'chart_patterns_reversal';
export const CHART_REVERSAL_CATEGORY_NAME = 'Chart Patterns - Reversals';
export const CHART_COMPLEX_CATEGORY_ID = 'chart_patterns_complex';
export const CHART_COMPLEX_CATEGORY_NAME = 'Chart Patterns - Complex Bases';
export const CHART_STRUCTURE_CATEGORY_ID = 'chart_patterns_structure';
export const CHART_STRUCTURE_CATEGORY_NAME = 'Chart Patterns - Structures';
export const MIN_GAP_PCT = 0.25;
export const LEVEL_TOLERANCE_PCT = 3;
export const REVERSAL_LOOKBACK_BARS = 180;
export const STRUCTURE_LOOKBACK_BARS = 120;
export const CUP_HANDLE_LOOKBACK_BARS = 160;
// SCN-3: base lengths tried by Cup and Handle, VCP and Base on Base.
// Mirrored in Rust `native_scanner::chart_patterns`.
export const CUP_RANGE_MIN_BARS = 30;
export const CUP_RANGE_MIN_DEPTH_PCT = 10;
// SCN-3, Windows check 12: a cup is round. Between its rims no close in the middle 60% of the
// cup comes back within 15% of the depth from the rim, and at least 55% of the closes are in
// the deeper half. A straight V has 50% there, a spike about 3%, a smooth cup 62% or more.
export const CUP_MID_RETURN_DEPTH_SHARE = 0.15;
export const CUP_MIN_DEEP_CLOSES_PCT = 55;
export const VCP_MIN_BASE_BARS = 24;
export const VCP_MAX_BASE_BARS = 60;
export const VCP_MAX_FIRST_HIGH_GAP = 0.03;
export const VCP_MIN_BARS_BETWEEN_HIGHS = 5;
export const BASE_ON_BASE_MIN_FIRST_BARS = 25;
export const BASE_ON_BASE_MAX_FIRST_BARS = 50;
export const MAJOR_BASE_MIN_BARS = 260;
export const MAJOR_BASE_LOOKBACK_BARS = 500;
export const MAJOR_BASE_MIN_SPAN_BARS = 120;
export const MAJOR_BASE_MAX_SPAN_BARS = 460;
export const MAJOR_PIVOT_SCALES = [5, 10, 20];
// MED01: medium comparable-pivot pass (Double/Triple Top and Bottom), tried only after the
// short and major passes found nothing. Mirrored in Rust `native_scanner::chart_patterns`.
export const MEDIUM_REVERSAL_MIN_BARS = 60;
export const MEDIUM_REVERSAL_LOOKBACK_BARS = 240;
export const MEDIUM_REVERSAL_MIN_SPAN_BARS = 20;
export const MEDIUM_REVERSAL_MAX_SPAN_BARS = 140;
export const MEDIUM_REVERSAL_MIN_PIVOT_SPACING_BARS = 10;
export const MEDIUM_REVERSAL_MAX_BREAKOUT_BARS = 25;
export const MEDIUM_PIVOT_SCALES = [5, 10];
// MW01: medium wedge pass, tried only when the short 17-bar wedge pass found nothing.
// Mirrored in Rust `native_scanner::chart_patterns`.
export const MEDIUM_WEDGE_MIN_BARS = 31;
export const MEDIUM_WEDGE_LOOKBACK_BARS = 160;
export const MEDIUM_WEDGE_MIN_LINE_SPAN_BARS = 30;
export const MEDIUM_WEDGE_MAX_GAP_RATIO = 0.6;
export const MEDIUM_WEDGE_MAX_APEX_MULTIPLE = 1.5;
