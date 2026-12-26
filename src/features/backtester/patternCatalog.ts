// Backtester: bullish-capable native patterns for the Pattern entry selector (phase B4).
// Uses the Scanner's own names and takes every id from `NATIVE_SUPPORTED_PATTERN_IDS`.
// Leaves out patterns that can only be bearish or neutral.

import { listBuiltInScannerDefinitions } from '@/features/scanner/catalog';
import { NATIVE_SUPPORTED_PATTERN_IDS } from '@/features/scanner/nativeScanContract';
import { getCandlestickPatternDefinitionByScannerId } from '@/plugins/scanner/candlestickScanners';

export interface BacktestPatternOption {
  id: string;
  name: string;
  category: string;
  isCandlestick: boolean;
}

/** Bilateral chart patterns whose Rust detector can emit a bullish breakout result. */
const BILATERAL_BULLISH_CHART_IDS: ReadonlySet<string> = new Set([
  'chart_symmetrical_triangle',
  'chart_complex_head_shoulders',
]);

function buildBullishPatterns(): BacktestPatternOption[] {
  const byId = new Map(listBuiltInScannerDefinitions().map((definition) => [definition.id, definition]));
  const options: BacktestPatternOption[] = [];
  for (const id of NATIVE_SUPPORTED_PATTERN_IDS) {
    const definition = byId.get(id);
    if (!definition) continue;
    const isCandlestick = id.startsWith('candle_');
    if (isCandlestick) {
      const candle = getCandlestickPatternDefinitionByScannerId(id);
      if (candle?.direction !== 'bullish') continue;
    } else {
      const signalDirection = definition.chartPattern?.signalDirection;
      if (signalDirection !== 'bullish' && !BILATERAL_BULLISH_CHART_IDS.has(id)) continue;
    }
    options.push({
      id,
      name: definition.name,
      category: definition.categoryName,
      isCandlestick,
    });
  }
  return options;
}

export const BACKTEST_BULLISH_PATTERNS: readonly BacktestPatternOption[] = buildBullishPatterns();

export function filterBacktestPatterns(query: string): readonly BacktestPatternOption[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return BACKTEST_BULLISH_PATTERNS;
  return BACKTEST_BULLISH_PATTERNS.filter(
    (item) =>
      item.name.toLowerCase().includes(needle)
      || item.category.toLowerCase().includes(needle)
      || item.id.toLowerCase().includes(needle),
  );
}
