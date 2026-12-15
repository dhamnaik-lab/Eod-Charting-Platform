import type { ScannerHandler } from '@/features/scanner/types';
import { latestHeadShouldersSetup, latestCupHandleSetup, latestRoundingSetup, latestAdamEveSetup, latestScallopHandleSetup, latestComplexHeadShouldersSetup, latestVcpSetup, latestBaseOnBaseSetup, latestBreakoutRetestSetup, latestFlatBaseSetup, latestTightConsolidationSetup, latestFailedBreakSetup } from '@/features/chartPatterns/setups';
import { buildScallopHandleGeometry, buildCupHandleGeometry, buildRoundingGeometry, buildAdamEveGeometry, buildComplexHeadShouldersGeometry, buildHeadShouldersGeometry, buildVcpGeometry, buildBaseOnBaseGeometry, buildBreakoutRetestGeometry, buildFlatBaseGeometry, buildTightConsolidationGeometry, buildFailedBreakGeometry } from '@/features/chartPatterns/geometry';
import { createChartPatternResult } from '@/features/chartPatterns/shared';

export const complexBasesHandlers: Record<string, ScannerHandler> = {
  chart_head_shoulders: (context, definition) => {
    const setup = latestHeadShouldersSetup(context.bars, 'top');
    if (!setup) return null;

    return createChartPatternResult(
      context,
      definition,
      'bearish',
      82,
      [`Head (${setup.head.price}) is above both shoulders and close broke neckline (${setup.neckline})`],
      {
        left_shoulder: setup.leftShoulder.price,
        head: setup.head.price,
        right_shoulder: setup.rightShoulder.price,
        neckline: setup.neckline,
      },
      {
        breakoutLevel: setup.neckline,
        necklineLevel: setup.neckline,
        resistanceLevel: setup.head.price,
        patternStartDate: setup.leftShoulder.date,
        pivots: [setup.leftShoulder, setup.head, setup.rightShoulder],
        geometry: buildHeadShouldersGeometry(
          setup,
          definition.name,
          context.bars[context.bars.length - 1].date,
        ),
      },
    );
  },
  chart_inverse_head_shoulders: (context, definition) => {
    const setup = latestHeadShouldersSetup(context.bars, 'bottom');
    if (!setup) return null;

    return createChartPatternResult(
      context,
      definition,
      'bullish',
      82,
      [`Head (${setup.head.price}) is below both shoulders and close broke neckline (${setup.neckline})`],
      {
        left_shoulder: setup.leftShoulder.price,
        head: setup.head.price,
        right_shoulder: setup.rightShoulder.price,
        neckline: setup.neckline,
      },
      {
        breakoutLevel: setup.neckline,
        necklineLevel: setup.neckline,
        supportLevel: setup.head.price,
        patternStartDate: setup.leftShoulder.date,
        pivots: [setup.leftShoulder, setup.head, setup.rightShoulder],
        geometry: buildHeadShouldersGeometry(
          setup,
          definition.name,
          context.bars[context.bars.length - 1].date,
        ),
      },
    );
  },
  chart_complex_head_shoulders: (context, definition) => {
    const setup =
      latestComplexHeadShouldersSetup(context.bars, 'top') ??
      latestComplexHeadShouldersSetup(context.bars, 'bottom');
    if (!setup) return null;

    return createChartPatternResult(
      context,
      definition,
      setup.direction,
      76,
      [`Complex H&S ${setup.direction === 'bearish' ? 'top' : 'bottom'} broke neckline (${setup.neckline})`],
      {
        head: setup.head.price,
        neckline: setup.neckline,
        pivot_count: setup.pivots.length,
      },
      {
        breakoutLevel: setup.neckline,
        necklineLevel: setup.neckline,
        supportLevel: setup.direction === 'bearish' ? setup.neckline : setup.head.price,
        resistanceLevel: setup.direction === 'bearish' ? setup.head.price : setup.neckline,
        patternStartDate: setup.pivots[0].date,
        pivots: setup.pivots,
        geometry: buildComplexHeadShouldersGeometry(
          setup,
          definition.name,
          context.bars[context.bars.length - 1].date,
        ),
      },
    );
  },
  chart_cup_handle: (context, definition) => {
    const setup = latestCupHandleSetup(context.bars, 'bullish');
    if (!setup) return null;

    return createChartPatternResult(
      context,
      definition,
      'bullish',
      78,
      [`Rounded base recovered toward rim (${setup.rimLevel}) and broke out after shallow handle`],
      {
        rim_level: setup.rimLevel,
        cup_low: setup.cupExtreme,
        handle_pullback_pct: setup.handlePullbackPct,
      },
      {
        breakoutLevel: setup.rimLevel,
        resistanceLevel: setup.rimLevel,
        supportLevel: setup.cupExtreme,
        patternStartDate: setup.patternBars[0].date,
        geometry: buildCupHandleGeometry(setup, 'bullish', definition.name),
      },
    );
  },
  chart_inverted_cup_handle: (context, definition) => {
    const setup = latestCupHandleSetup(context.bars, 'bearish');
    if (!setup) return null;

    return createChartPatternResult(
      context,
      definition,
      'bearish',
      78,
      [`Inverted rounded base returned toward rim (${setup.rimLevel}) and broke down after handle bounce`],
      {
        rim_level: setup.rimLevel,
        cup_high: setup.cupExtreme,
        handle_pullback_pct: setup.handlePullbackPct,
      },
      {
        breakoutLevel: setup.rimLevel,
        supportLevel: setup.rimLevel,
        resistanceLevel: setup.cupExtreme,
        patternStartDate: setup.patternBars[0].date,
        geometry: buildCupHandleGeometry(setup, 'bearish', definition.name),
      },
    );
  },
  chart_rounding_bottom: (context, definition) => {
    const setup = latestRoundingSetup(context.bars, 'bottom');
    if (!setup) return null;

    return createChartPatternResult(
      context,
      definition,
      'bullish',
      70,
      [`Gradual rounded bottom recovered above rim level (${setup.rimLevel})`],
      {
        rim_level: setup.rimLevel,
        bowl_low: setup.extreme,
      },
      {
        breakoutLevel: setup.rimLevel,
        resistanceLevel: setup.rimLevel,
        supportLevel: setup.extreme,
        patternStartDate: setup.patternBars[0].date,
        geometry: buildRoundingGeometry(setup, 'bottom', definition.name),
      },
    );
  },
  chart_adam_eve_bottom: (context, definition) => {
    const setup = latestAdamEveSetup(context.bars, 'bottom');
    if (!setup) return null;

    return createChartPatternResult(
      context,
      definition,
      'bullish',
      74,
      [`Sharp Adam low (${setup.adam.price}) and rounded Eve low (${setup.eve.price}) broke neckline (${setup.neckline})`],
      {
        adam_low: setup.adam.price,
        eve_low: setup.eve.price,
        neckline: setup.neckline,
      },
      {
        breakoutLevel: setup.neckline,
        necklineLevel: setup.neckline,
        supportLevel: Math.min(setup.adam.price, setup.eve.price),
        patternStartDate: setup.adam.date,
        pivots: [setup.adam, setup.eve],
        geometry: buildAdamEveGeometry(setup, 'bottom', definition.name, context.bars[context.bars.length - 1].date),
      },
    );
  },
  chart_adam_eve_top: (context, definition) => {
    const setup = latestAdamEveSetup(context.bars, 'top');
    if (!setup) return null;

    return createChartPatternResult(
      context,
      definition,
      'bearish',
      74,
      [`Sharp Adam high (${setup.adam.price}) and rounded Eve high (${setup.eve.price}) broke support (${setup.neckline})`],
      {
        adam_high: setup.adam.price,
        eve_high: setup.eve.price,
        support: setup.neckline,
      },
      {
        breakoutLevel: setup.neckline,
        necklineLevel: setup.neckline,
        resistanceLevel: Math.max(setup.adam.price, setup.eve.price),
        patternStartDate: setup.adam.date,
        pivots: [setup.adam, setup.eve],
        geometry: buildAdamEveGeometry(setup, 'top', definition.name, context.bars[context.bars.length - 1].date),
      },
    );
  },
  chart_scallop_handle: (context, definition) => {
    const setup = latestScallopHandleSetup(context.bars);
    if (!setup) return null;

    return createChartPatternResult(
      context,
      definition,
      'bullish',
      72,
      [`Rising scallop recovered ${setup.advancePct}% and broke above handle high (${setup.breakoutLevel})`],
      {
        scallop_low: setup.scallopLow,
        right_rim: setup.rightRim,
        advance_pct: setup.advancePct,
        handle_pullback_pct: setup.handlePullbackPct,
      },
      {
        breakoutLevel: setup.breakoutLevel,
        resistanceLevel: setup.breakoutLevel,
        supportLevel: setup.scallopLow,
        patternStartDate: setup.patternBars[0].date,
        geometry: buildScallopHandleGeometry(setup, definition.name),
      },
    );
  },
  chart_rounding_top: (context, definition) => {
    const setup = latestRoundingSetup(context.bars, 'top');
    if (!setup) return null;

    return createChartPatternResult(
      context,
      definition,
      'bearish',
      70,
      [`Gradual rounded top broke below rim level (${setup.rimLevel})`],
      {
        rim_level: setup.rimLevel,
        arch_high: setup.extreme,
      },
      {
        breakoutLevel: setup.rimLevel,
        supportLevel: setup.rimLevel,
        resistanceLevel: setup.extreme,
        patternStartDate: setup.patternBars[0].date,
        geometry: buildRoundingGeometry(setup, 'top', definition.name),
      },
    );
  },
  chart_vcp_volatility_contraction: (context, definition) => {
    const setup = latestVcpSetup(context.bars, true);
    if (!setup) return null;
    const [s1, s2, s3] = setup.stages;

    return createChartPatternResult(
      context,
      definition,
      'bullish',
      84,
      [`VCP contracted ${s1.depthPct}% -> ${s2.depthPct}% -> ${s3.depthPct}% and broke above pivot (${setup.pivotLevel})`],
      {
        pivot_level: setup.pivotLevel,
        stage1_depth_pct: s1.depthPct,
        stage2_depth_pct: s2.depthPct,
        stage3_depth_pct: s3.depthPct,
        vol_ratio: setup.volumeContractionRatio,
      },
      {
        breakoutLevel: setup.pivotLevel,
        resistanceLevel: setup.pivotLevel,
        supportLevel: setup.finalLow,
        patternStartDate: setup.patternBars[0].date,
        pivots: [
          { index: s1.lowIndex, date: s1.lowDate, price: s1.low, kind: 'low' },
          { index: s2.lowIndex, date: s2.lowDate, price: s2.low, kind: 'low' },
          { index: s3.lowIndex, date: s3.lowDate, price: s3.low, kind: 'low' },
        ],
        geometry: buildVcpGeometry(setup, definition.name),
      },
    );
  },
  chart_base_on_base: (context, definition) => {
    const setup = latestBaseOnBaseSetup(context.bars, true);
    if (!setup) return null;

    return createChartPatternResult(
      context,
      definition,
      'bullish',
      80,
      [`Upper base (${setup.base2Low}-${setup.base2High}) held above Base 1 (${setup.base1High}) and broke out`],
      {
        base1_high: setup.base1High,
        base2_high: setup.base2High,
        base2_low: setup.base2Low,
        advance_pct: setup.advancePct,
      },
      {
        breakoutLevel: setup.base2High,
        resistanceLevel: setup.base2High,
        supportLevel: setup.base2Low,
        patternStartDate: setup.base1StartDate,
        geometry: buildBaseOnBaseGeometry(setup, definition.name),
      },
    );
  },
  chart_breakout_retest: (context, definition) => {
    const setup = latestBreakoutRetestSetup(context.bars, true);
    if (!setup) return null;

    return createChartPatternResult(
      context,
      definition,
      'bullish',
      82,
      [`Broke above resistance (${setup.resistance}), retested support (${setup.retestLow}), and resumed higher`],
      {
        resistance: setup.resistance,
        breakout_price: setup.breakoutPrice,
        retest_low: setup.retestLow,
      },
      {
        breakoutLevel: setup.resistance,
        resistanceLevel: setup.resistance,
        supportLevel: setup.retestLow,
        patternStartDate: setup.baseStartDate,
        pivots: [
          { index: setup.breakoutIndex, date: setup.breakoutDate, price: setup.breakoutPrice, kind: 'high' },
          { index: setup.retestIndex, date: setup.retestDate, price: setup.retestLow, kind: 'low' },
        ],
        geometry: buildBreakoutRetestGeometry(setup, definition.name),
      },
    );
  },
  chart_flat_base: (context, definition) => {
    const setup = latestFlatBaseSetup(context.bars, true);
    if (!setup) return null;

    return createChartPatternResult(
      context,
      definition,
      'bullish',
      80,
      [`Flat base (${setup.baseBarCount} bars, ${setup.depthPct}% deep) after a ${setup.priorAdvancePct}% advance broke above base high (${setup.baseHigh})`],
      {
        base_high: setup.baseHigh,
        base_low: setup.baseLow,
        depth_pct: setup.depthPct,
        base_bars: setup.baseBarCount,
        prior_advance_pct: setup.priorAdvancePct,
      },
      {
        breakoutLevel: setup.baseHigh,
        resistanceLevel: setup.baseHigh,
        supportLevel: setup.baseLow,
        patternStartDate: setup.baseStartDate,
        geometry: buildFlatBaseGeometry(setup, definition.name),
      },
    );
  },
  chart_tight_consolidation: (context, definition) => {
    const setup = latestTightConsolidationSetup(context.bars, true);
    if (!setup) return null;

    return createChartPatternResult(
      context,
      definition,
      'bullish',
      78,
      [`Tight ${setup.barCount}-bar range (${setup.widthPct}% wide, true range at ${setup.contractionRatio}x of prior) broke above range high (${setup.rangeHigh})`],
      {
        range_high: setup.rangeHigh,
        range_low: setup.rangeLow,
        width_pct: setup.widthPct,
        range_bars: setup.barCount,
        contraction_ratio: setup.contractionRatio,
      },
      {
        breakoutLevel: setup.rangeHigh,
        resistanceLevel: setup.rangeHigh,
        supportLevel: setup.rangeLow,
        patternStartDate: setup.startDate,
        geometry: buildTightConsolidationGeometry(setup, definition.name),
      },
    );
  },
  chart_failed_breakout: (context, definition) => {
    const setup = latestFailedBreakSetup(context.bars, 'breakout', true);
    if (!setup) return null;

    return createChartPatternResult(
      context,
      definition,
      'bearish',
      80,
      [`Breakout above resistance (${setup.level}) failed within ${setup.barsToFailure} bar(s); close fell back inside the range below trap high (${setup.trapExtreme})`],
      {
        resistance: setup.level,
        breakout_price: setup.breakPrice,
        trap_high: setup.trapExtreme,
        bars_to_failure: setup.barsToFailure,
      },
      {
        breakoutLevel: setup.level,
        resistanceLevel: setup.trapExtreme,
        supportLevel: setup.rangeLow,
        patternStartDate: setup.rangeStartDate,
        pivots: [
          { index: setup.breakIndex, date: setup.breakDate, price: setup.breakPrice, kind: 'high' },
          { index: setup.trapIndex, date: setup.trapDate, price: setup.trapExtreme, kind: 'high' },
        ],
        geometry: buildFailedBreakGeometry(setup, definition.name),
      },
    );
  },
  chart_failed_breakdown: (context, definition) => {
    const setup = latestFailedBreakSetup(context.bars, 'breakdown', true);
    if (!setup) return null;

    return createChartPatternResult(
      context,
      definition,
      'bullish',
      80,
      [`Breakdown below support (${setup.level}) failed within ${setup.barsToFailure} bar(s); close reclaimed the range above trap low (${setup.trapExtreme})`],
      {
        support: setup.level,
        breakdown_price: setup.breakPrice,
        trap_low: setup.trapExtreme,
        bars_to_failure: setup.barsToFailure,
      },
      {
        breakoutLevel: setup.level,
        supportLevel: setup.trapExtreme,
        resistanceLevel: setup.rangeHigh,
        patternStartDate: setup.rangeStartDate,
        pivots: [
          { index: setup.breakIndex, date: setup.breakDate, price: setup.breakPrice, kind: 'low' },
          { index: setup.trapIndex, date: setup.trapDate, price: setup.trapExtreme, kind: 'low' },
        ],
        geometry: buildFailedBreakGeometry(setup, definition.name),
      },
    );
  },
};
