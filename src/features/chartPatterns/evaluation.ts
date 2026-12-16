import { chartPatternScannerDefinitions, runChartPatternScanner } from '@/features/chartPatterns';
import type {
  ScannerContext,
  ScannerDefinition,
  ScannerResult,
  ScannerRunTarget,
} from '@/features/scanner/types';

const MIN_HISTORICAL_ENDPOINT_BARS = 20;
const MAX_PATTERN_WINDOW_BARS = 520;
export const CHART_PATTERN_HISTORY_WINDOW_BARS = MAX_PATTERN_WINDOW_BARS;
export const TOOLBAR_CHART_PATTERN_MIN_BARS = MIN_HISTORICAL_ENDPOINT_BARS;
export const TOOLBAR_CHART_PATTERN_CONTEXT_BARS = MAX_PATTERN_WINDOW_BARS;
export const TOOLBAR_CHART_PATTERN_STORAGE_KEY = 'eod-chart.toolbar-chart-patterns.ids.v1';
export const TOOLBAR_CHART_PATTERN_DEFAULT_MIN_SCORE = 0;

const UNCONFIRMED_NEUTRAL_PATTERN_IDS = new Set([
  'chart_rectangle_range',
  'chart_diamond_pattern',
  'chart_broadening_formation',
  'chart_coil_volatility_squeeze',
]);

export const DEFAULT_TOOLBAR_CHART_PATTERN_IDS: string[] = chartPatternScannerDefinitions
  .filter((definition) => {
    const family = definition.chartPattern?.family;
    const isCandleMicro = definition.id.includes('mat_hold') || definition.id.includes('three_methods');
    return (
      family !== 'gap' &&
      definition.scannerType !== 'gap' &&
      !isCandleMicro &&
      !UNCONFIRMED_NEUTRAL_PATTERN_IDS.has(definition.id)
    );
  })
  .map((definition) => definition.id);

export type ScannerExecutionMode = 'responsive' | 'fast';

export interface ToolbarChartPatternSelection {
  scannerIds: string[];
  minScore: number;
}

export interface ToolbarChartPatternEvaluationInput {
  target: ScannerRunTarget;
  bars: ScannerContext['bars'];
  scannerIds: string[];
  minScore: number;
  executionMode: ScannerExecutionMode;
  shouldCancel?: () => boolean;
  /**
   * P1 "Current setups": evaluate only the latest bar (the Daily Scan's check) instead of
   * every historical endpoint. The caller passes the bar window (the last 800 bars).
   */
  latestBarOnly?: boolean;
}

export interface ToolbarChartPatternEvaluationOutput {
  results: ScannerResult[];
  cancelled: boolean;
}

export interface ChartPatternEvaluationProgress {
  completed: number;
  total: number;
  resultCount: number;
}

export interface ChartPatternEvaluationInput {
  target: ScannerRunTarget;
  bars: ScannerContext['bars'];
  scannerIds: string[];
  evaluateHistory: boolean;
  executionMode: ScannerExecutionMode;
  shouldCancel?: () => boolean;
  onProgress?: (progress: ChartPatternEvaluationProgress) => void;
}

export interface ChartPatternEvaluationOutput {
  latestResults: ScannerResult[];
  historicalResults: ScannerResult[];
  cancelled: boolean;
}

export function getChartPatternDefinitions(scannerIds: string[]): ScannerDefinition[] {
  const selectedIds = new Set(scannerIds);
  return chartPatternScannerDefinitions.filter((definition) => selectedIds.has(definition.id));
}

export function evaluateChartPatternDefinitions(
  context: ScannerContext,
  definitions: ScannerDefinition[],
): ScannerResult[] {
  return definitions.flatMap((definition) => {
    const result = runChartPatternScanner(context, definition);
    return result?.matched ? [result] : [];
  });
}

export function sortToolbarChartPatternResults(results: ScannerResult[]): ScannerResult[] {
  return [...results].sort(
    (first, second) =>
      second.date.localeCompare(first.date) ||
      first.scannerId.localeCompare(second.scannerId) ||
      (first.direction ?? '').localeCompare(second.direction ?? ''),
  );
}

async function evaluateChartPatternHistory({
  target,
  bars,
  definitions,
  executionMode,
  shouldCancel,
  onProgress,
  responsiveYieldInterval,
}: {
  target: ScannerRunTarget;
  bars: ScannerContext['bars'];
  definitions: ScannerDefinition[];
  executionMode: ScannerExecutionMode;
  shouldCancel?: () => boolean;
  onProgress?: (progress: ChartPatternEvaluationProgress) => void;
  responsiveYieldInterval: number;
}): Promise<{ historicalResults: ScannerResult[]; cancelled: boolean }> {
  if (definitions.length === 0 || bars.length < MIN_HISTORICAL_ENDPOINT_BARS) {
    return { historicalResults: [], cancelled: false };
  }

  const completedGroups: ScannerResult[] = [];
  const activeGroups = new Map<string, ScannerResult>();
  const historyTotal = Math.max(0, bars.length - MIN_HISTORICAL_ENDPOINT_BARS + 1);

  for (let endIndex = MIN_HISTORICAL_ENDPOINT_BARS; endIndex <= bars.length; endIndex += 1) {
    if (shouldCancel?.()) {
      completedGroups.push(...activeGroups.values());
      return { historicalResults: completedGroups, cancelled: true };
    }

    const windowStart = Math.max(0, endIndex - MAX_PATTERN_WINDOW_BARS);
    const endpointContext: ScannerContext = {
      symbol: target.symbol,
      exchange: target.exchange,
      instrument: target,
      bars: bars.slice(windowStart, endIndex),
    };
    const matches = evaluateChartPatternDefinitions(endpointContext, definitions);
    const activeKeys = new Set<string>();

    matches.forEach((match) => {
      const key = historicalMatchKey(match);
      activeKeys.add(key);
      const active = activeGroups.get(key);
      if (active?.history) {
        active.history.lastMatchedDate = match.date;
        active.history.matchCount += 1;
        return;
      }
      activeGroups.set(key, {
        ...match,
        history: {
          firstMatchedDate: match.date,
          lastMatchedDate: match.date,
          matchCount: 1,
        },
      });
    });

    activeGroups.forEach((group, key) => {
      if (!activeKeys.has(key)) {
        completedGroups.push(group);
        activeGroups.delete(key);
      }
    });

    const historyCompleted = endIndex - MIN_HISTORICAL_ENDPOINT_BARS + 1;
    if (historyCompleted % 50 === 0 || historyCompleted === historyTotal) {
      onProgress?.({
        completed: historyCompleted,
        total: historyTotal,
        resultCount: completedGroups.length + activeGroups.size,
      });
    }
    if (executionMode === 'responsive' && historyCompleted % responsiveYieldInterval === 0) {
      await yieldToEventLoop();
    }
  }

  completedGroups.push(...activeGroups.values());
  return { historicalResults: completedGroups, cancelled: false };
}

export async function evaluateChartPatterns({
  target,
  bars,
  scannerIds,
  evaluateHistory,
  executionMode,
  shouldCancel,
  onProgress,
}: ChartPatternEvaluationInput): Promise<ChartPatternEvaluationOutput> {
  const definitions = getChartPatternDefinitions(scannerIds);
  const context: ScannerContext = {
    symbol: target.symbol,
    exchange: target.exchange,
    instrument: target,
    bars,
  };
  const latestResults = evaluateChartPatternDefinitions(context, definitions);

  if (!evaluateHistory || definitions.length === 0) {
    return { latestResults, historicalResults: [], cancelled: false };
  }

  const { historicalResults, cancelled } = await evaluateChartPatternHistory({
    target,
    bars,
    definitions,
    executionMode,
    shouldCancel,
    onProgress,
    responsiveYieldInterval: 150,
  });
  return { latestResults, historicalResults, cancelled };
}

export function resolveToolbarChartPatternSelection(
  storage: Pick<Storage, 'getItem'> | null =
    typeof window !== 'undefined' ? (window.localStorage ?? null) : null,
): ToolbarChartPatternSelection {
  let selectedIds: Set<string> | null = null;
  if (storage) {
    try {
      const raw = storage.getItem(TOOLBAR_CHART_PATTERN_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          selectedIds = new Set(parsed.filter((id): id is string => typeof id === 'string'));
        }
      }
    } catch {
      // Ignore unavailable or malformed localStorage values and fall back to default macro patterns.
    }
  }
  const scannerIds = selectedIds
    ? chartPatternScannerDefinitions
        .filter((definition) => selectedIds.has(definition.id))
        .map((definition) => definition.id)
    : [...DEFAULT_TOOLBAR_CHART_PATTERN_IDS];
  return { scannerIds, minScore: TOOLBAR_CHART_PATTERN_DEFAULT_MIN_SCORE };
}

export function clusterToolbarChartPatternResults(
  results: ScannerResult[],
  bars: ScannerContext['bars'],
): ScannerResult[] {
  if (results.length <= 1) return results;
  const barIndexByDate = new Map<string, number>();
  for (let index = 0; index < bars.length; index += 1) {
    const date = bars[index]!.date;
    if (!barIndexByDate.has(date)) {
      barIndexByDate.set(date, index);
    }
  }

  const sorted = [...results].sort((a, b) => a.date.localeCompare(b.date));
  const clustered: ScannerResult[] = [];
  const clusteredBarIndices: number[] = [];

  for (const current of sorted) {
    const currentIdx = barIndexByDate.get(current.date) ?? -1;
    let existingIndex = -1;
    for (let index = 0; index < clustered.length; index += 1) {
      const candidate = clustered[index]!;
      if (
        candidate.scannerId !== current.scannerId &&
        candidate.chartPattern?.family !== current.chartPattern?.family
      ) {
        continue;
      }
      if (Math.abs(currentIdx - clusteredBarIndices[index]!) <= 12) {
        existingIndex = index;
        break;
      }
    }

    if (existingIndex >= 0) {
      if ((current.score ?? 0) > (clustered[existingIndex]!.score ?? 0)) {
        clustered[existingIndex] = current;
        clusteredBarIndices[existingIndex] = currentIdx;
      }
    } else {
      clustered.push(current);
      clusteredBarIndices.push(currentIdx);
    }
  }

  return clustered;
}

export async function evaluateToolbarChartPatterns({
  target,
  bars,
  scannerIds,
  minScore,
  executionMode,
  shouldCancel,
  latestBarOnly = false,
}: ToolbarChartPatternEvaluationInput): Promise<ToolbarChartPatternEvaluationOutput> {
  const definitions = getChartPatternDefinitions(scannerIds);
  if (shouldCancel?.()) {
    return { results: [], cancelled: true };
  }
  if (definitions.length === 0 || bars.length < TOOLBAR_CHART_PATTERN_MIN_BARS) {
    return { results: [], cancelled: false };
  }

  if (latestBarOnly) {
    const context: ScannerContext = { symbol: target.symbol, exchange: target.exchange, instrument: target, bars };
    const latest = evaluateChartPatternDefinitions(context, definitions).filter(
      (result) => result.matched && Boolean(result.chartPattern) && (result.score ?? 0) >= minScore,
    );
    return { results: sortToolbarChartPatternResults(latest), cancelled: false };
  }

  // ACP-02: evaluate the Toolbar using the exact same 260-bar rolling window and
  // consecutive-run HistoricalGroups semantics as Scanner Window and Native Rust.
  const { historicalResults, cancelled } = await evaluateChartPatternHistory({
    target,
    bars,
    definitions,
    executionMode,
    shouldCancel,
    responsiveYieldInterval: 50,
  });

  if (cancelled || shouldCancel?.()) {
    return { results: [], cancelled: true };
  }

  const filtered = historicalResults.filter(
    (result) => result.matched && Boolean(result.chartPattern) && (result.score ?? 0) >= minScore,
  );
  return {
    results: sortToolbarChartPatternResults(filtered),
    cancelled: false,
  };
}

function historicalMatchKey(result: ScannerResult): string {
  return `${result.scannerId}:${result.direction ?? ''}`;
}

function yieldToEventLoop(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}
