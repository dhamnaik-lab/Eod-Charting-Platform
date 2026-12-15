/**
 * ACP-10 — Chart-pattern lifecycle stage transitions on the latest completed bar.
 *
 * A transition is derived from bars alone: the stage a pattern had as of the previous
 * completed bar versus the stage it has as of the latest one. It never depends on when the
 * user last scanned, and it never looks past the latest bar, so a transition is reported
 * on exactly one bar: the bar on which it happened.
 */

import { detectDevelopingChartPatterns } from '@/features/chartPatterns/developingPatterns';
import {
  evaluatePatternLifecycle,
  isDevelopingLifecycleStage,
} from '@/features/chartPatterns/lifecycle';
import type { ChartPatternLifecycleStage } from '@/features/chartPatterns/types';
import type { EodBar, ScannerResult, ScannerRunTarget } from '@/features/scanner/types';

export interface PatternStageTransition {
  exchange: string;
  symbol: string;
  scannerId: string;
  scannerName: string;
  /** The latest completed bar: the bar on which the stage changed. */
  date: string;
  /** The date the pattern itself was detected (its breakout or candidate date). */
  patternDate: string;
  fromStage: ChartPatternLifecycleStage;
  toStage: ChartPatternLifecycleStage;
}

export interface DetectPatternStageTransitionsInput {
  target: ScannerRunTarget;
  /** Completed bars for the symbol, oldest first; the last one is the evaluation bar. */
  bars: readonly EodBar[];
  /** Results already enriched with their lifecycle as of the last bar. */
  results: readonly ScannerResult[];
}

/** Developing-stage detection needs at least this many bars as of the previous bar. */
const MIN_PREVIOUS_BARS = 20;

function withoutLifecycle(result: ScannerResult): ScannerResult {
  if (!result.chartPattern?.lifecycle) return result;
  const { lifecycle: _lifecycle, ...pattern } = result.chartPattern;
  return { ...result, chartPattern: pattern };
}

export function detectPatternStageTransitions(
  input: DetectPatternStageTransitionsInput,
): PatternStageTransition[] {
  const { target, bars, results } = input;
  if (bars.length < 2) return [];
  const latest = bars[bars.length - 1]!;
  const previous = bars[bars.length - 2]!;
  const previousBars = bars.slice(0, -1);

  // Stage as of the previous bar for patterns that had not broken out yet, per scanner.
  let previousDevelopingStages: Map<string, ChartPatternLifecycleStage> | null = null;
  const previousDevelopingStage = (scannerId: string): ChartPatternLifecycleStage | undefined => {
    if (!previousDevelopingStages) {
      previousDevelopingStages = new Map();
      const scannerIds = [
        ...new Set(
          results
            .filter((result) => result.chartPattern && result.date === latest.date)
            .map((result) => result.scannerId),
        ),
      ];
      if (scannerIds.length > 0 && previousBars.length >= MIN_PREVIOUS_BARS) {
        const candidates = detectDevelopingChartPatterns({
          target,
          bars: previousBars,
          scannerIds,
        });
        for (const candidate of candidates) {
          const stage = candidate.chartPattern?.lifecycle?.stage;
          if (stage) previousDevelopingStages.set(candidate.scannerId, stage);
        }
      }
    }
    return previousDevelopingStages.get(scannerId);
  };

  const transitions: PatternStageTransition[] = [];
  const seen = new Set<string>();
  for (const result of results) {
    const toStage = result.chartPattern?.lifecycle?.stage;
    if (!result.chartPattern || !toStage) continue;
    if (result.chartPattern.lifecycle?.asOfDate !== latest.date) continue;
    if (result.date > latest.date) continue;

    let fromStage: ChartPatternLifecycleStage | undefined;
    if (result.date === latest.date) {
      // Detected on the latest bar: a developing candidate, or a breakout confirmed today.
      fromStage = previousDevelopingStage(result.scannerId);
    } else if (!isDevelopingLifecycleStage(toStage)) {
      // Confirmed earlier: replay its lifecycle as of the previous bar.
      fromStage = evaluatePatternLifecycle(withoutLifecycle(result), bars, {
        asOfDate: previous.date,
      }).chartPattern?.lifecycle?.stage;
    }
    if (!fromStage || fromStage === toStage) continue;

    const key = `${result.scannerId}|${result.date}|${fromStage}|${toStage}`;
    if (seen.has(key)) continue;
    seen.add(key);
    transitions.push({
      exchange: result.exchange,
      symbol: result.symbol,
      scannerId: result.scannerId,
      scannerName: result.scannerName,
      date: latest.date,
      patternDate: result.date,
      fromStage,
      toStage,
    });
  }
  return transitions;
}
