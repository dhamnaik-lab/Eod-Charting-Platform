import {
  CUP_HANDLE_LOOKBACK_BARS,
  REVERSAL_LOOKBACK_BARS,
} from '@/features/chartPatterns/constants';
import { chartPatternScannerDefinitions } from '@/features/chartPatterns/definitions';
import {
  buildAscendingTriangleGeometry,
  buildBaseOnBaseGeometry,
  buildBreakoutRetestGeometry,
  buildFlatBaseGeometry,
  buildTightConsolidationGeometry,
  buildFailedBreakGeometry,
  buildBroadeningGeometry,
  buildContinuationGeometry,
  buildCupHandleGeometry,
  buildDescendingTriangleGeometry,
  buildDiamondGeometry,
  buildDoubleReversalGeometry,
  buildHeadShouldersGeometry,
  buildSymmetricalTriangleGeometry,
  buildTripleReversalGeometry,
  buildVcpGeometry,
  buildWedgeGeometry,
} from '@/features/chartPatterns/geometry';
import {
  classifyPreBreakoutProximity,
} from '@/features/chartPatterns/lifecycle';
import {
  computeAtrAt,
  findLocalPivots,
  hasDownTrend,
  hasUpTrend,
  highestHigh,
  linearSlope,
  lowestLow,
  round,
} from '@/features/chartPatterns/primitives';
import {
  findCupHandleOfAnyLength,
  isRoundedCup,
  latestBaseOnBaseSetup,
  latestBreakoutRetestSetup,
  latestFlatBaseSetup,
  latestTightConsolidationSetup,
  latestFailedBreakSetup,
  latestBroadeningSetup,
  latestComparablePivotSetup,
  latestDiamondSetup,
  latestSymmetricalTriangleSetup,
  latestTriangleSetup,
  latestVcpSetup,
  type CupHandleSetup,
  latestWedgeSetup,
} from '@/features/chartPatterns/setups';
import {
  averagePivotPrice,
  createChartPatternResult,
  indexOfHighestHigh,
  indexOfLowestLow,
  movePct,
  pivotsComparable,
  pivotsHaveSpacing,
} from '@/features/chartPatterns/shared';
import type {
  EodBar,
  ScannerContext,
  ScannerDefinition,
  ScannerResult,
  ScannerRunTarget,
} from '@/features/scanner/types';

/**
 * ACP-05A — Latest-bar Developing & Near-Breakout chart-pattern detector.
 *
 * Evaluates intact pre-breakout formations on the latest bar only (`bars.slice(-260)`),
 * reusing the exact structural setup validators from `setups.ts` and geometry builders from
 * `geometry.ts`. Never mutates the 54 confirmed detectors or `NS-R3` parity fixtures.
 */

export const MAX_DEVELOPING_BREAKOUT_DISTANCE_PCT = 15;
const DEVELOPING_WINDOW_BARS = 520;

export interface DetectDevelopingPatternsInput {
  target: ScannerRunTarget;
  bars: readonly EodBar[];
  scannerIds: readonly string[];
  /** Optional confirmed results already detected; suppresses same-scanner duplicates on the latest bar. */
  existingConfirmed?: readonly ScannerResult[];
}

const DEFINITION_BY_ID = new Map<string, ScannerDefinition>(
  chartPatternScannerDefinitions.map((definition) => [definition.id, definition]),
);

export function detectDevelopingChartPatterns(
  input: DetectDevelopingPatternsInput,
): ScannerResult[] {
  const { target, bars, scannerIds, existingConfirmed = [] } = input;
  if (bars.length < 20 || scannerIds.length === 0) return [];

  const windowBars = bars.slice(-DEVELOPING_WINDOW_BARS) as EodBar[];
  const latest = windowBars[windowBars.length - 1]!;
  const atr = resolveLatestAtr(windowBars);
  const confirmedOnLatest = new Set(
    existingConfirmed
      .filter((r) => r.date === latest.date || r.history?.lastMatchedDate === latest.date)
      .map((r) => r.scannerId),
  );

  const context: ScannerContext = {
    symbol: target.symbol,
    exchange: target.exchange,
    instrument: { exchange: target.exchange, symbol: target.symbol },
    bars: windowBars,
  };

  const results: ScannerResult[] = [];
  const seenIds = new Set<string>();

  for (const scannerId of scannerIds) {
    if (seenIds.has(scannerId) || confirmedOnLatest.has(scannerId)) continue;
    const definition = DEFINITION_BY_ID.get(scannerId);
    if (!definition?.chartPattern) continue;
    seenIds.add(scannerId);

    const candidate = evaluateDevelopingScanner(context, definition, atr);
    if (candidate) {
      results.push(candidate);
    }
  }

  return results;
}

function evaluateDevelopingScanner(
  context: ScannerContext,
  definition: ScannerDefinition,
  atr: number,
): ScannerResult | null {
  const { bars } = context;
  const latest = bars[bars.length - 1]!;

  switch (definition.id) {
    case 'chart_ascending_triangle': {
      const setup = latestTriangleSetup(bars, 'ascending');
      if (!setup) return null;
      const floor = setup.lowPivots[setup.lowPivots.length - 1]!.price;
      if (!isIntactPreBreakout(latest.close, setup.resistance, floor, 'bullish')) return null;
      return buildDevelopingResult(context, definition, 'bullish', 70, setup.resistance, atr, {
        resistanceLevel: setup.resistance,
        supportLevel: floor,
        patternStartDate: setup.baseBars[0]!.date,
        pivots: setup.lowPivots,
        geometry: buildAscendingTriangleGeometry(setup),
      }, {
        resistance: setup.resistance,
        support_slope: round(setup.lowSlope, 4),
        resistance_touches: setup.resistanceTouches,
      });
    }

    case 'chart_descending_triangle': {
      const setup = latestTriangleSetup(bars, 'descending');
      if (!setup) return null;
      const ceiling = setup.highPivots[setup.highPivots.length - 1]!.price;
      if (!isIntactPreBreakout(latest.close, setup.support, ceiling, 'bearish')) return null;
      return buildDevelopingResult(context, definition, 'bearish', 70, setup.support, atr, {
        supportLevel: setup.support,
        resistanceLevel: ceiling,
        patternStartDate: setup.baseBars[0]!.date,
        pivots: setup.highPivots,
        geometry: buildDescendingTriangleGeometry(setup),
      }, {
        support: setup.support,
        resistance_slope: round(setup.highSlope, 4),
        support_touches: setup.supportTouches,
      });
    }

    case 'chart_symmetrical_triangle': {
      const setup = latestSymmetricalTriangleSetup(bars);
      if (!setup) return null;
      if (latest.close >= setup.upperLevel || latest.close <= setup.lowerLevel) return null;
      const distUp = setup.upperLevel - latest.close;
      const distDown = latest.close - setup.lowerLevel;
      const bullishBias = distUp <= distDown;
      const trigger = bullishBias ? setup.upperLevel : setup.lowerLevel;
      const invalidation = bullishBias ? setup.lowerLevel : setup.upperLevel;
      if (!isIntactPreBreakout(latest.close, trigger, invalidation, bullishBias ? 'bullish' : 'bearish')) {
        return null;
      }
      return buildDevelopingResult(
        context,
        definition,
        bullishBias ? 'bullish' : 'bearish',
        66,
        trigger,
        atr,
        {
          supportLevel: setup.lowerLevel,
          resistanceLevel: setup.upperLevel,
          patternStartDate: setup.baseBars[0]!.date,
          pivots: [...setup.highPivots, ...setup.lowPivots].sort((a, b) => a.index - b.index),
          geometry: buildSymmetricalTriangleGeometry(setup),
        },
        {
          upper_level: setup.upperLevel,
          lower_level: setup.lowerLevel,
          high_slope: round(setup.highSlope, 4),
          low_slope: round(setup.lowSlope, 4),
        },
      );
    }

    case 'chart_falling_wedge_bottom': {
      const setup = latestWedgeSetup(bars, 'falling');
      if (!setup) return null;
      if (!isIntactPreBreakout(latest.close, setup.upperLevel, setup.lowerLevel, 'bullish')) return null;
      return buildDevelopingResult(context, definition, 'bullish', 68, setup.upperLevel, atr, {
        supportLevel: setup.lowerLevel,
        resistanceLevel: setup.upperLevel,
        patternStartDate: setup.baseBars[0]!.date,
        geometry: buildWedgeGeometry(setup, definition.name, setup.upperLevel),
      }, {
        upper_level: setup.upperLevel,
        lower_level: setup.lowerLevel,
        range_ratio: setup.rangeRatio,
      });
    }

    case 'chart_rising_wedge_top': {
      const setup = latestWedgeSetup(bars, 'rising');
      if (!setup) return null;
      if (!isIntactPreBreakout(latest.close, setup.lowerLevel, setup.upperLevel, 'bearish')) return null;
      return buildDevelopingResult(context, definition, 'bearish', 68, setup.lowerLevel, atr, {
        supportLevel: setup.lowerLevel,
        resistanceLevel: setup.upperLevel,
        patternStartDate: setup.baseBars[0]!.date,
        geometry: buildWedgeGeometry(setup, definition.name, setup.lowerLevel),
      }, {
        upper_level: setup.upperLevel,
        lower_level: setup.lowerLevel,
        range_ratio: setup.rangeRatio,
      });
    }

    case 'chart_double_bottom': {
      const setup = latestComparablePivotSetup(bars, 'low', 2);
      if (!setup) return null;
      const [firstLow, secondLow] = setup.pivots;
      const neckline = highestHigh(setup.patternBars.slice(firstLow.index + 1, secondLow.index));
      const support = round((firstLow.price + secondLow.price) / 2, 4);
      if (neckline === null || !hasDownTrend(setup.patternBars.slice(0, firstLow.index + 1), 5)) return null;
      if (!isIntactPreBreakout(latest.close, neckline, Math.min(firstLow.price, secondLow.price), 'bullish')) return null;
      return buildDevelopingResult(context, definition, 'bullish', 70, neckline, atr, {
        necklineLevel: neckline,
        supportLevel: support,
        patternStartDate: firstLow.date,
        pivots: setup.pivots,
        geometry: buildDoubleReversalGeometry(setup, neckline, 'bottom', definition.name),
      }, {
        first_low: firstLow.price,
        second_low: secondLow.price,
        neckline,
      });
    }

    case 'chart_double_top': {
      const setup = latestComparablePivotSetup(bars, 'high', 2);
      if (!setup) return null;
      const [firstHigh, secondHigh] = setup.pivots;
      const support = lowestLow(setup.patternBars.slice(firstHigh.index + 1, secondHigh.index));
      const resistance = round((firstHigh.price + secondHigh.price) / 2, 4);
      if (support === null || !hasUpTrend(setup.patternBars.slice(0, firstHigh.index + 1), 5)) return null;
      if (!isIntactPreBreakout(latest.close, support, Math.max(firstHigh.price, secondHigh.price), 'bearish')) return null;
      return buildDevelopingResult(context, definition, 'bearish', 70, support, atr, {
        supportLevel: support,
        resistanceLevel: resistance,
        patternStartDate: firstHigh.date,
        pivots: setup.pivots,
        geometry: buildDoubleReversalGeometry(setup, support, 'top', definition.name),
      }, {
        first_high: firstHigh.price,
        second_high: secondHigh.price,
        support,
      });
    }

    case 'chart_triple_bottom': {
      const setup = latestComparablePivotSetup(bars, 'low', 3);
      if (!setup) return null;
      const [firstLow, , thirdLow] = setup.pivots;
      const neckline = highestHigh(setup.patternBars.slice(firstLow.index + 1, thirdLow.index));
      const support = round(averagePivotPrice(setup.pivots), 4);
      const minLow = Math.min(...setup.pivots.map((p) => p.price));
      if (neckline === null || !hasDownTrend(setup.patternBars.slice(0, firstLow.index + 1), 5)) return null;
      if (!isIntactPreBreakout(latest.close, neckline, minLow, 'bullish')) return null;
      return buildDevelopingResult(context, definition, 'bullish', 74, neckline, atr, {
        necklineLevel: neckline,
        supportLevel: support,
        patternStartDate: firstLow.date,
        pivots: setup.pivots,
        geometry: buildTripleReversalGeometry(setup, neckline, 'bottom', definition.name),
      }, {
        support,
        neckline,
      });
    }

    case 'chart_triple_top': {
      const setup = latestComparablePivotSetup(bars, 'high', 3);
      if (!setup) return null;
      const [firstHigh, , thirdHigh] = setup.pivots;
      const support = lowestLow(setup.patternBars.slice(firstHigh.index + 1, thirdHigh.index));
      const resistance = round(averagePivotPrice(setup.pivots), 4);
      const maxHigh = Math.max(...setup.pivots.map((p) => p.price));
      if (support === null || !hasUpTrend(setup.patternBars.slice(0, firstHigh.index + 1), 5)) return null;
      if (!isIntactPreBreakout(latest.close, support, maxHigh, 'bearish')) return null;
      return buildDevelopingResult(context, definition, 'bearish', 74, support, atr, {
        supportLevel: support,
        resistanceLevel: resistance,
        patternStartDate: firstHigh.date,
        pivots: setup.pivots,
        geometry: buildTripleReversalGeometry(setup, support, 'top', definition.name),
      }, {
        resistance,
        support,
      });
    }

    case 'chart_head_shoulders': {
      const setup = latestDevelopingHeadShouldersSetup(bars, 'top');
      if (!setup) return null;
      if (!isIntactPreBreakout(latest.close, setup.neckline, setup.head.price, 'bearish')) return null;
      return buildDevelopingResult(context, definition, 'bearish', 75, setup.neckline, atr, {
        necklineLevel: setup.neckline,
        resistanceLevel: setup.head.price,
        patternStartDate: setup.leftShoulder.date,
        pivots: [setup.leftShoulder, setup.head, setup.rightShoulder],
        geometry: buildHeadShouldersGeometry(setup, definition.name, latest.date),
      }, {
        left_shoulder: setup.leftShoulder.price,
        head: setup.head.price,
        right_shoulder: setup.rightShoulder.price,
        neckline: setup.neckline,
      });
    }

    case 'chart_inverse_head_shoulders': {
      const setup = latestDevelopingHeadShouldersSetup(bars, 'bottom');
      if (!setup) return null;
      if (!isIntactPreBreakout(latest.close, setup.neckline, setup.head.price, 'bullish')) return null;
      return buildDevelopingResult(context, definition, 'bullish', 75, setup.neckline, atr, {
        necklineLevel: setup.neckline,
        supportLevel: setup.head.price,
        patternStartDate: setup.leftShoulder.date,
        pivots: [setup.leftShoulder, setup.head, setup.rightShoulder],
        geometry: buildHeadShouldersGeometry(setup, definition.name, latest.date),
      }, {
        left_shoulder: setup.leftShoulder.price,
        head: setup.head.price,
        right_shoulder: setup.rightShoulder.price,
        neckline: setup.neckline,
      });
    }

    case 'chart_bull_flag':
    case 'chart_bull_pennant': {
      const shape = definition.id === 'chart_bull_flag' ? 'flag' : 'pennant';
      const setup = latestDevelopingContinuationSetup(bars, 'bullish', shape);
      if (!setup) return null;
      const floor = lowestLow(setup.consolidationBars) ?? setup.consolidationBars[0]!.low;
      if (!isIntactPreBreakout(latest.close, setup.breakoutLevel, floor, 'bullish')) return null;
      return buildDevelopingResult(context, definition, 'bullish', 68, setup.breakoutLevel, atr, {
        resistanceLevel: setup.breakoutLevel,
        supportLevel: floor,
        patternStartDate: setup.poleBars[0]!.date,
        geometry: buildContinuationGeometry(setup, shape, definition.name),
      }, {
        pole_move_pct: setup.poleMovePct,
        breakout_level: setup.breakoutLevel,
      });
    }

    case 'chart_bear_flag':
    case 'chart_bear_pennant': {
      const shape = definition.id === 'chart_bear_flag' ? 'flag' : 'pennant';
      const setup = latestDevelopingContinuationSetup(bars, 'bearish', shape);
      if (!setup) return null;
      const ceiling = highestHigh(setup.consolidationBars) ?? setup.consolidationBars[0]!.high;
      if (!isIntactPreBreakout(latest.close, setup.breakoutLevel, ceiling, 'bearish')) return null;
      return buildDevelopingResult(context, definition, 'bearish', 68, setup.breakoutLevel, atr, {
        supportLevel: setup.breakoutLevel,
        resistanceLevel: ceiling,
        patternStartDate: setup.poleBars[0]!.date,
        geometry: buildContinuationGeometry(setup, shape, definition.name),
      }, {
        pole_move_pct: setup.poleMovePct,
        breakout_level: setup.breakoutLevel,
      });
    }

    case 'chart_cup_handle': {
      const setup = latestDevelopingCupHandleSetup(bars, 'bullish');
      if (!setup) return null;
      if (!isIntactPreBreakout(latest.close, setup.rimLevel, setup.cupExtreme, 'bullish')) return null;
      return buildDevelopingResult(context, definition, 'bullish', 72, setup.rimLevel, atr, {
        resistanceLevel: setup.rimLevel,
        supportLevel: setup.cupExtreme,
        patternStartDate: setup.patternBars[0]!.date,
        geometry: buildCupHandleGeometry(setup, 'bullish', definition.name),
      }, {
        rim_level: setup.rimLevel,
        cup_low: setup.cupExtreme,
        handle_pullback_pct: setup.handlePullbackPct,
      });
    }

    case 'chart_inverted_cup_handle': {
      const setup = latestDevelopingCupHandleSetup(bars, 'bearish');
      if (!setup) return null;
      if (!isIntactPreBreakout(latest.close, setup.rimLevel, setup.cupExtreme, 'bearish')) return null;
      return buildDevelopingResult(context, definition, 'bearish', 72, setup.rimLevel, atr, {
        supportLevel: setup.rimLevel,
        resistanceLevel: setup.cupExtreme,
        patternStartDate: setup.patternBars[0]!.date,
        geometry: buildCupHandleGeometry(setup, 'bearish', definition.name),
      }, {
        rim_level: setup.rimLevel,
        cup_high: setup.cupExtreme,
        handle_pullback_pct: setup.handlePullbackPct,
      });
    }

    case 'chart_diamond_bottom': {
      const setup = latestDiamondSetup(bars);
      if (!setup) return null;
      if (!isIntactPreBreakout(latest.close, setup.resistance, setup.support, 'bullish')) return null;
      return buildDevelopingResult(context, definition, 'bullish', 66, setup.resistance, atr, {
        supportLevel: setup.support,
        resistanceLevel: setup.resistance,
        patternStartDate: setup.baseBars[0]!.date,
        geometry: buildDiamondGeometry(setup, definition.name),
      }, {
        support: setup.support,
        resistance: setup.resistance,
      });
    }

    case 'chart_diamond_top': {
      const setup = latestDiamondSetup(bars);
      if (!setup) return null;
      if (!isIntactPreBreakout(latest.close, setup.support, setup.resistance, 'bearish')) return null;
      return buildDevelopingResult(context, definition, 'bearish', 66, setup.support, atr, {
        supportLevel: setup.support,
        resistanceLevel: setup.resistance,
        patternStartDate: setup.baseBars[0]!.date,
        geometry: buildDiamondGeometry(setup, definition.name),
      }, {
        support: setup.support,
        resistance: setup.resistance,
      });
    }

    case 'chart_broadening_bottom': {
      const setup = latestBroadeningSetup(bars);
      if (!setup) return null;
      if (!isIntactPreBreakout(latest.close, setup.resistance, setup.support, 'bullish')) return null;
      return buildDevelopingResult(context, definition, 'bullish', 64, setup.resistance, atr, {
        supportLevel: setup.support,
        resistanceLevel: setup.resistance,
        patternStartDate: setup.baseBars[0]!.date,
        geometry: buildBroadeningGeometry(setup, definition.name),
      }, {
        support: setup.support,
        resistance: setup.resistance,
      });
    }

    case 'chart_vcp_volatility_contraction': {
      const setup = latestVcpSetup(bars, false);
      if (!setup) return null;
      const distPct = ((setup.pivotLevel - latest.close) / latest.close) * 100;
      if (distPct < 0 || distPct > MAX_DEVELOPING_BREAKOUT_DISTANCE_PCT) return null;
      const [s1, s2, s3] = setup.stages;
      return buildDevelopingResult(context, definition, 'bullish', 76, setup.pivotLevel, atr, {
        supportLevel: setup.finalLow,
        resistanceLevel: setup.pivotLevel,
        patternStartDate: setup.patternBars[0].date,
        pivots: [
          { index: s1.lowIndex, date: s1.lowDate, price: s1.low, kind: 'low' },
          { index: s2.lowIndex, date: s2.lowDate, price: s2.low, kind: 'low' },
          { index: s3.lowIndex, date: s3.lowDate, price: s3.low, kind: 'low' },
        ],
        geometry: buildVcpGeometry(setup, definition.name),
      }, {
        pivot_level: setup.pivotLevel,
        stage1_depth_pct: s1.depthPct,
        stage2_depth_pct: s2.depthPct,
        stage3_depth_pct: s3.depthPct,
      });
    }

    case 'chart_base_on_base': {
      const setup = latestBaseOnBaseSetup(bars, false);
      if (!setup) return null;
      const distPct = ((setup.base2High - latest.close) / latest.close) * 100;
      if (distPct < 0 || distPct > MAX_DEVELOPING_BREAKOUT_DISTANCE_PCT) return null;
      return buildDevelopingResult(context, definition, 'bullish', 74, setup.base2High, atr, {
        supportLevel: setup.base2Low,
        resistanceLevel: setup.base2High,
        patternStartDate: setup.base1StartDate,
        geometry: buildBaseOnBaseGeometry(setup, definition.name),
      }, {
        base1_high: setup.base1High,
        base2_high: setup.base2High,
        base2_low: setup.base2Low,
        advance_pct: setup.advancePct,
      });
    }

    case 'chart_breakout_retest': {
      const setup = latestBreakoutRetestSetup(bars, false);
      if (!setup) return null;
      const distPct = ((setup.triggerHigh - latest.close) / latest.close) * 100;
      if (distPct < 0 || distPct > MAX_DEVELOPING_BREAKOUT_DISTANCE_PCT) return null;
      return buildDevelopingResult(context, definition, 'bullish', 75, setup.triggerHigh, atr, {
        supportLevel: setup.retestLow,
        resistanceLevel: setup.resistance,
        patternStartDate: setup.baseStartDate,
        pivots: [
          { index: setup.breakoutIndex, date: setup.breakoutDate, price: setup.breakoutPrice, kind: 'high' },
          { index: setup.retestIndex, date: setup.retestDate, price: setup.retestLow, kind: 'low' },
        ],
        geometry: buildBreakoutRetestGeometry(setup, definition.name),
      }, {
        resistance: setup.resistance,
        breakout_price: setup.breakoutPrice,
        retest_low: setup.retestLow,
      });
    }

    case 'chart_flat_base': {
      const setup = latestFlatBaseSetup(bars, false);
      if (!setup) return null;
      const distPct = ((setup.baseHigh - latest.close) / latest.close) * 100;
      if (distPct < 0 || distPct > MAX_DEVELOPING_BREAKOUT_DISTANCE_PCT) return null;
      return buildDevelopingResult(context, definition, 'bullish', 72, setup.baseHigh, atr, {
        supportLevel: setup.baseLow,
        resistanceLevel: setup.baseHigh,
        patternStartDate: setup.baseStartDate,
        geometry: buildFlatBaseGeometry(setup, definition.name),
      }, {
        base_high: setup.baseHigh,
        base_low: setup.baseLow,
        depth_pct: setup.depthPct,
        base_bars: setup.baseBarCount,
        prior_advance_pct: setup.priorAdvancePct,
      });
    }

    case 'chart_tight_consolidation': {
      const setup = latestTightConsolidationSetup(bars, false);
      if (!setup) return null;
      return buildDevelopingResult(context, definition, 'bullish', 72, setup.rangeHigh, atr, {
        supportLevel: setup.rangeLow,
        resistanceLevel: setup.rangeHigh,
        patternStartDate: setup.startDate,
        geometry: buildTightConsolidationGeometry(setup, definition.name),
      }, {
        range_high: setup.rangeHigh,
        range_low: setup.rangeLow,
        width_pct: setup.widthPct,
        range_bars: setup.barCount,
        contraction_ratio: setup.contractionRatio,
      });
    }

    case 'chart_failed_breakout': {
      // Developing: the breakout is live but stalling within 1% above resistance.
      const setup = latestFailedBreakSetup(bars, 'breakout', false);
      if (!setup) return null;
      return buildDevelopingResult(context, definition, 'bearish', 68, round(setup.level * 0.99, 4), atr, {
        supportLevel: setup.rangeLow,
        resistanceLevel: setup.trapExtreme,
        patternStartDate: setup.rangeStartDate,
        pivots: [
          { index: setup.breakIndex, date: setup.breakDate, price: setup.breakPrice, kind: 'high' },
          { index: setup.trapIndex, date: setup.trapDate, price: setup.trapExtreme, kind: 'high' },
        ],
        geometry: buildFailedBreakGeometry(setup, definition.name),
      }, {
        resistance: setup.level,
        breakout_price: setup.breakPrice,
        trap_high: setup.trapExtreme,
      });
    }

    case 'chart_failed_breakdown': {
      // Developing: the breakdown is live but stalling within 1% below support.
      const setup = latestFailedBreakSetup(bars, 'breakdown', false);
      if (!setup) return null;
      return buildDevelopingResult(context, definition, 'bullish', 68, round(setup.level * 1.01, 4), atr, {
        supportLevel: setup.trapExtreme,
        resistanceLevel: setup.rangeHigh,
        patternStartDate: setup.rangeStartDate,
        pivots: [
          { index: setup.breakIndex, date: setup.breakDate, price: setup.breakPrice, kind: 'low' },
          { index: setup.trapIndex, date: setup.trapDate, price: setup.trapExtreme, kind: 'low' },
        ],
        geometry: buildFailedBreakGeometry(setup, definition.name),
      }, {
        support: setup.level,
        breakdown_price: setup.breakPrice,
        trap_low: setup.trapExtreme,
      });
    }

    default:
      return null;
  }
}

function buildDevelopingResult(
  context: ScannerContext,
  definition: ScannerDefinition,
  direction: 'bullish' | 'bearish',
  confidence: number,
  triggerLevel: number,
  atr: number,
  details: Partial<NonNullable<ScannerResult['chartPattern']>>,
  values: ScannerResult['values'],
): ScannerResult {
  const latest = context.bars[context.bars.length - 1]!;
  const proximity = classifyPreBreakoutProximity(latest.close, triggerLevel, atr);
  const stageLabel = proximity.stage === 'near-breakout' ? 'Near breakout' : 'Developing';
  const result = createChartPatternResult(
    context,
    definition,
    direction,
    confidence,
    [
      `${stageLabel}: ${proximity.distancePct}% (${proximity.distanceAtr} ATR) from trigger (${round(triggerLevel, 4)})`,
    ],
    {
      ...values,
      breakout_distance_pct: proximity.distancePct,
      breakout_distance_atr: proximity.distanceAtr,
    },
    {
      ...details,
      breakoutLevel: triggerLevel,
      lifecycle: {
        stage: proximity.stage,
        asOfDate: latest.date,
        breakoutDistancePct: proximity.distancePct,
        breakoutDistanceAtr: proximity.distanceAtr,
      },
    },
  );
  return {
    ...result,
    history: {
      firstMatchedDate: latest.date,
      lastMatchedDate: latest.date,
      matchCount: 1,
    },
  };
}

function isIntactPreBreakout(
  close: number,
  triggerLevel: number,
  invalidationLevel: number,
  direction: 'bullish' | 'bearish',
): boolean {
  if (!Number.isFinite(close) || close <= 0 || !Number.isFinite(triggerLevel) || triggerLevel <= 0) {
    return false;
  }
  if (direction === 'bullish') {
    if (close >= triggerLevel || close <= invalidationLevel) return false;
  } else {
    if (close <= triggerLevel || close >= invalidationLevel) return false;
  }
  const distancePct = (Math.abs(triggerLevel - close) / close) * 100;
  return distancePct <= MAX_DEVELOPING_BREAKOUT_DISTANCE_PCT;
}

function latestDevelopingHeadShouldersSetup(bars: EodBar[], kind: 'top' | 'bottom') {
  if (bars.length < 16) return null;
  const patternBars = bars.slice(-REVERSAL_LOOKBACK_BARS);
  const pivotSource = patternBars.slice(0, -1);
  const pivots = findLocalPivots(pivotSource, 2);
  const pivotKind = kind === 'top' ? 'high' : 'low';
  const candidates = pivots.filter((pivot) => pivot.kind === pivotKind).slice(-3);
  if (candidates.length !== 3 || !pivotsHaveSpacing(candidates, 3)) return null;
  const [leftShoulder, head, rightShoulder] = candidates;
  if (!pivotsComparable([leftShoulder, rightShoulder], 6)) return null;

  const time1 = head.index - leftShoulder.index;
  const time2 = rightShoulder.index - head.index;
  if (time1 > 0 && time2 > 0) {
    const symmetry = time1 / time2;
    if (symmetry < 0.35 || symmetry > 2.8) return null;
  }

  if (kind === 'top') {
    if (!(head.price > leftShoulder.price * 1.04 && head.price > rightShoulder.price * 1.04)) return null;
    const neck1Idx = leftShoulder.index + 1 + indexOfLowestLow(patternBars.slice(leftShoulder.index + 1, head.index));
    const neck2Idx = head.index + 1 + indexOfLowestLow(patternBars.slice(head.index + 1, rightShoulder.index));
    const neck1Bar = patternBars[neck1Idx];
    const neck2Bar = patternBars[neck2Idx];
    const trough1 = neck1Bar ? { index: neck1Idx, date: neck1Bar.date, price: neck1Bar.low, kind: 'low' as const } : undefined;
    const trough2 = neck2Bar ? { index: neck2Idx, date: neck2Bar.date, price: neck2Bar.low, kind: 'low' as const } : undefined;
    const slope = trough1 && trough2 ? (linearSlope([{ x: trough1.index, y: trough1.price }, { x: trough2.index, y: trough2.price }]) ?? 0) : 0;
    const projected = trough1 ? round(trough1.price + slope * (patternBars.length - 1 - trough1.index), 4) : 0;
    const avgNeck = trough1 && trough2 ? round((trough1.price + trough2.price) / 2, 4) : 0;
    const neckline = Number.isFinite(projected) && projected > 0 ? projected : avgNeck;
    const headHeight = head.price - (avgNeck > 0 ? avgNeck : neckline);
    if (headHeight <= 0 || neckline <= 0 || Math.abs(leftShoulder.price - rightShoulder.price) / headHeight > 0.35) return null;
    return { leftShoulder, trough1, head, trough2, rightShoulder, neckline };
  }

  if (!(head.price < leftShoulder.price * 0.96 && head.price < rightShoulder.price * 0.96)) return null;
  const neck1Idx = leftShoulder.index + 1 + indexOfHighestHigh(patternBars.slice(leftShoulder.index + 1, head.index));
  const neck2Idx = head.index + 1 + indexOfHighestHigh(patternBars.slice(head.index + 1, rightShoulder.index));
  const neck1Bar = patternBars[neck1Idx];
  const neck2Bar = patternBars[neck2Idx];
  const trough1 = neck1Bar ? { index: neck1Idx, date: neck1Bar.date, price: neck1Bar.high, kind: 'high' as const } : undefined;
  const trough2 = neck2Bar ? { index: neck2Idx, date: neck2Bar.date, price: neck2Bar.high, kind: 'high' as const } : undefined;
  const slope = trough1 && trough2 ? (linearSlope([{ x: trough1.index, y: trough1.price }, { x: trough2.index, y: trough2.price }]) ?? 0) : 0;
  const projected = trough1 ? round(trough1.price + slope * (patternBars.length - 1 - trough1.index), 4) : 0;
  const avgNeck = trough1 && trough2 ? round((trough1.price + trough2.price) / 2, 4) : 0;
  const neckline = Number.isFinite(projected) && projected > 0 ? projected : avgNeck;
  const headDepth = (avgNeck > 0 ? avgNeck : neckline) - head.price;
  if (headDepth <= 0 || neckline <= 0 || Math.abs(leftShoulder.price - rightShoulder.price) / headDepth > 0.35) return null;
  return { leftShoulder, trough1, head, trough2, rightShoulder, neckline };
}

function latestDevelopingContinuationSetup(
  bars: EodBar[],
  direction: 'bullish' | 'bearish',
  shape: 'flag' | 'pennant',
) {
  if (bars.length < 13) return null;
  const latest = bars[bars.length - 1]!;
  const patternBars = bars.slice(-18);
  const source = patternBars.slice(0, -1);
  const poleBars = source.slice(0, 7);
  const consolidationBars = source.slice(7);
  if (poleBars.length < 5 || consolidationBars.length < 5) return null;

  const poleMovePct = movePct(poleBars);
  if (direction === 'bullish' && poleMovePct < 8) return null;
  if (direction === 'bearish' && poleMovePct > -8) return null;

  const closeSlope = linearSlope(consolidationBars.map((bar) => bar.close));
  const highSlope = linearSlope(consolidationBars.map((bar) => bar.high));
  const lowSlope = linearSlope(consolidationBars.map((bar) => bar.low));
  if (closeSlope === null || highSlope === null || lowSlope === null) return null;

  const high = highestHigh(consolidationBars);
  const low = lowestLow(consolidationBars);
  if (high === null || low === null) return null;
  const poleHeight = Math.abs(poleBars[poleBars.length - 1]!.close - poleBars[0]!.close);
  if (poleHeight <= 0 || high - low > poleHeight * 0.8) return null;

  if (shape === 'flag') {
    if (direction === 'bullish' && closeSlope > 0) return null;
    if (direction === 'bearish' && closeSlope < 0) return null;
  } else if (!(highSlope < 0 && lowSlope > 0)) {
    return null;
  }

  return {
    poleBars,
    consolidationBars,
    latest,
    poleMovePct: round(poleMovePct, 2),
    breakoutLevel: direction === 'bullish' ? high : low,
    closeSlope,
    highSlope,
    lowSlope,
  };
}

function latestDevelopingCupHandleSetup(bars: EodBar[], kind: 'bullish' | 'bearish'): CupHandleSetup | null {
  return evalDevelopingCupHandle(bars, kind) ?? findCupHandleOfAnyLength(bars, kind, false);
}

function evalDevelopingCupHandle(bars: EodBar[], kind: 'bullish' | 'bearish'): CupHandleSetup | null {
  if (bars.length < 18) return null;
  const patternBars = bars.slice(-CUP_HANDLE_LOOKBACK_BARS);
  const cupBars = patternBars.slice(0, -5);
  const handleBars = patternBars.slice(-5, -1);
  if (cupBars.length < 12 || handleBars.length < 3) return null;

  const left = cupBars[0]!;
  const right = cupBars[cupBars.length - 1]!;
  const rimLevel = round((left.close + right.close) / 2, 4);
  if (rimLevel <= 0) return null;

  if (kind === 'bullish') {
    const cupLow = lowestLow(cupBars);
    const handleLow = lowestLow(handleBars);
    if (cupLow === null || handleLow === null) return null;
    const cupDepth = rimLevel - cupLow;
    if (cupDepth <= 0 || cupDepth / rimLevel < 0.08 || Math.abs(left.close - right.close) / rimLevel > 0.08) {
      return null;
    }
    if (handleLow < right.close - cupDepth * 0.45) return null;
    if (!isRoundedCup(cupBars, rimLevel, cupLow, kind)) return null;
    return {
      patternBars,
      handleBarCount: 4,
      rimLevel,
      cupExtreme: cupLow,
      handlePullbackPct: round(((right.close - handleLow) / right.close) * 100, 2),
    };
  }

  const cupHigh = highestHigh(cupBars);
  const handleHigh = highestHigh(handleBars);
  if (cupHigh === null || handleHigh === null) return null;
  const cupHeight = cupHigh - rimLevel;
  if (cupHeight <= 0 || cupHeight / rimLevel < 0.08 || Math.abs(left.close - right.close) / rimLevel > 0.08) {
    return null;
  }
  if (handleHigh > right.close + cupHeight * 0.45) return null;
  if (!isRoundedCup(cupBars, rimLevel, cupHigh, kind)) return null;
  return {
    patternBars,
    handleBarCount: 4,
    rimLevel,
    cupExtreme: cupHigh,
    handlePullbackPct: round(((handleHigh - right.close) / right.close) * 100, 2),
  };
}

function resolveLatestAtr(bars: readonly EodBar[]): number {
  const index = bars.length - 1;
  const period = Math.min(14, Math.max(1, index));
  const atr = computeAtrAt(bars as EodBar[], index, period);
  if (atr !== null && Number.isFinite(atr) && atr > 0) return atr;
  const latest = bars[index]!;
  return Math.max(latest.high - latest.low, latest.close * 0.015, 1e-4);
}
