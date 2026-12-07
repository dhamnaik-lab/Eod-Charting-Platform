import { computeCandleProps } from '@/engine/candlestick/candleProps';
import {
  CANDLESTICK_PATTERN_DEFINITIONS,
  type PatternDefinition,
} from '@/engine/candlestick/definitions';
import type { OHLCBar } from '@/engine/types';
import type {
  ScannerContext,
  ScannerDefinition,
  ScannerResult,
} from '@/plugins/scanner/types';

export const CANDLESTICK_SCANNER_CATEGORY_ID = 'candlestick_patterns';
export const CANDLESTICK_SCANNER_CATEGORY_NAME = 'Candlestick Patterns';
export const CANDLESTICK_SCANNER_ID_PREFIX = 'candle_';
export const CANDLESTICK_HISTORY_ENDPOINT_START = 20;

export function toCandlestickScannerId(patternId: string): string {
  return `${CANDLESTICK_SCANNER_ID_PREFIX}${patternId}`;
}

export function candlestickScoreForCandles(candles: number): number {
  if (candles >= 3) return 85;
  if (candles === 2) return 78;
  return 70;
}

export function minimumBarsForCandlestickPattern(candles: number): number {
  return Math.max(2, candles);
}

const candlestickDefinitionByScannerId: ReadonlyMap<string, PatternDefinition> = new Map(
  CANDLESTICK_PATTERN_DEFINITIONS.map((definition) => [
    toCandlestickScannerId(definition.id),
    definition,
  ]),
);

export const candlestickScannerDefinitions: ScannerDefinition[] =
  CANDLESTICK_PATTERN_DEFINITIONS.map((definition) => ({
    id: toCandlestickScannerId(definition.id),
    name: definition.name,
    categoryId: CANDLESTICK_SCANNER_CATEGORY_ID,
    categoryName: CANDLESTICK_SCANNER_CATEGORY_NAME,
    priority: definition.candles >= 3 ? 1 : 2,
    scannerType: 'pattern',
    description: definition.tooltip,
    logicText: `${definition.candles}-candle ${definition.direction} candlestick pattern (${definition.shortLabel})${definition.needsTrend ? '; trend-filtered' : ''}.`,
    requiredData: ['ohlcv'],
    suggestedOutputColumns: ['close', 'body_pct', 'candles', 'pattern_label'],
    eodSafetyNotes: 'Uses confirmed EOD bars with 14-EMA body size and 50-SMA trend context.',
    implementationStatus: 'ready_for_engine',
  }));

export function isCandlestickScannerId(scannerId: string): boolean {
  return candlestickDefinitionByScannerId.has(scannerId);
}

export function getCandlestickPatternDefinitionByScannerId(
  scannerId: string,
): PatternDefinition | undefined {
  return candlestickDefinitionByScannerId.get(scannerId);
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function toOhlcBars(context: ScannerContext): OHLCBar[] {
  return context.bars.map((bar, index) => ({
    timestamp: index,
    date: bar.date,
    open: bar.open,
    high: bar.high,
    low: bar.low,
    close: bar.close,
    volume: bar.volume,
  }));
}

function buildCandlestickResult(
  context: ScannerContext,
  definition: PatternDefinition,
  body: number,
  range: number,
  index: number,
  generatedAt: string,
): ScannerResult {
  const bar = context.bars[index]!;
  const bodyPct = range > 0 ? round2((body / range) * 100) : 0;
  return {
    symbol: context.symbol,
    exchange: context.exchange,
    scannerId: toCandlestickScannerId(definition.id),
    scannerName: definition.name,
    categoryId: CANDLESTICK_SCANNER_CATEGORY_ID,
    categoryName: CANDLESTICK_SCANNER_CATEGORY_NAME,
    date: bar.date,
    matched: true,
    direction: definition.direction,
    score: candlestickScoreForCandles(definition.candles),
    reasons: [definition.tooltip],
    values: {
      close: round2(bar.close),
      body_pct: bodyPct,
      candles: definition.candles,
      pattern_label: definition.shortLabel,
    },
    warnings: [],
    generatedAt,
  };
}

export interface CandlestickScannerEvaluationOutput {
  latestResults: ScannerResult[];
  historicalResults: ScannerResult[];
}

export function evaluateCandlestickScannerDefinitions(
  context: ScannerContext,
  scannerIds: readonly string[],
  options?: {
    evaluateHistory?: boolean;
    generatedAt?: string;
  },
): CandlestickScannerEvaluationOutput {
  const selected: PatternDefinition[] = [];
  const seen = new Set<string>();
  for (const scannerId of scannerIds) {
    if (seen.has(scannerId)) continue;
    const definition = candlestickDefinitionByScannerId.get(scannerId);
    if (definition) {
      seen.add(scannerId);
      selected.push(definition);
    }
  }
  if (selected.length === 0 || context.bars.length < 2) {
    return { latestResults: [], historicalResults: [] };
  }

  const generatedAt = options?.generatedAt ?? new Date().toISOString();
  const ohlcBars = toOhlcBars(context);
  const props = computeCandleProps(ohlcBars);
  const lastIndex = context.bars.length - 1;

  const latestResults: ScannerResult[] = [];
  for (const definition of selected) {
    const required = minimumBarsForCandlestickPattern(definition.candles);
    if (context.bars.length < required) continue;
    if (definition.detect(props, lastIndex, ohlcBars)) {
      latestResults.push(
        buildCandlestickResult(
          context,
          definition,
          props.body[lastIndex]!,
          props.range[lastIndex]!,
          lastIndex,
          generatedAt,
        ),
      );
    }
  }

  if (!options?.evaluateHistory) {
    return { latestResults, historicalResults: latestResults };
  }

  const historicalResults: ScannerResult[] = [];
  const activeRuns = new Map<string, number>();

  for (let index = CANDLESTICK_HISTORY_ENDPOINT_START - 1; index < context.bars.length; index += 1) {
    const endpointKeys = new Set<string>();
    for (const definition of selected) {
      const required = Math.max(
        CANDLESTICK_HISTORY_ENDPOINT_START,
        minimumBarsForCandlestickPattern(definition.candles),
      );
      if (index + 1 < required) continue;
      if (!definition.detect(props, index, ohlcBars)) continue;

      const scannerId = toCandlestickScannerId(definition.id);
      const key = `${scannerId}:${definition.direction}`;
      endpointKeys.add(key);

      const existingPos = activeRuns.get(key);
      if (existingPos !== undefined) {
        const group = historicalResults[existingPos]!;
        if (group.history) {
          group.history.lastMatchedDate = context.bars[index]!.date;
          group.history.matchCount += 1;
        }
      } else {
        const matched = buildCandlestickResult(
          context,
          definition,
          props.body[index]!,
          props.range[index]!,
          index,
          generatedAt,
        );
        matched.history = {
          firstMatchedDate: matched.date,
          lastMatchedDate: matched.date,
          matchCount: 1,
        };
        activeRuns.set(key, historicalResults.length);
        historicalResults.push(matched);
      }
    }

    for (const key of Array.from(activeRuns.keys())) {
      if (!endpointKeys.has(key)) {
        activeRuns.delete(key);
      }
    }
  }

  return { latestResults, historicalResults };
}
