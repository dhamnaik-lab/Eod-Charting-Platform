// H-20: which prices a chart shows, and its drawings on them. See drawingPriceBasis.ts.

import { pcDayNumber } from '@/engine/barTimes';
import { isIntradayChartTimeframe } from '@/engine/chartTimeframeKind';
import type { ChartDrawing } from '@/engine/types';
import type { ChartTabState } from '@/store/chartStoreTypes';
import type { DesktopApi, EodDataResult } from '@/platform';
import {
  PLAIN_PRICES,
  buildPriceFactors,
  drawingsOnPrices,
  type PriceBasisContext,
  type PriceFactors,
} from '@/features/charts/drawingPriceBasis';
import { setScopedDrawings } from '@/features/charts/drawingScopeService';
import { drawingRemapOptionsForExchange } from '@/features/charts/drawingTimeframeAnchorService';

type PriceChart = Pick<ChartTabState, 'instrument' | 'timeframe' | 'displayBars' | 'rawBars' | 'priceFactors' | 'loadedAdjusted'>;

/** The scale of the prices on the chart, or null while it is not known. Intraday prices are never adjusted. */
export function priceFactorsOfChart(tab: PriceChart): PriceFactors | null {
  if (isIntradayChartTimeframe(tab.timeframe) || tab.loadedAdjusted === false) return PLAIN_PRICES;
  return tab.rawBars?.length ? tab.priceFactors ?? null : null;
}

function priceBasisContext(tab: PriceChart): PriceBasisContext {
  const { tradingDayOf } = drawingRemapOptionsForExchange(tab.instrument?.exchange, tab.timeframe);
  // A bar that is still live is only among the bars shown. Those of a week or a month have the day they begin.
  const days = [tab.rawBars, tab.displayBars].flatMap((bars) => {
    const last = bars?.[bars.length - 1];
    return last ? [last.dayKey ?? pcDayNumber(last.timestamp)] : [];
  });
  return {
    lastDay: days.length > 0 ? Math.max(...days) : null,
    dayOf: (timestamp, drawing) => (drawing.intradayAnchors && tradingDayOf ? tradingDayOf(timestamp) : pcDayNumber(timestamp)),
  };
}

/** The drawings as this chart shows them. The same list when its scale is not known or nothing changes. */
export function drawingsForChartPrices(tab: PriceChart, drawings: ChartDrawing[]): ChartDrawing[] {
  const factors = drawings.length > 0 ? priceFactorsOfChart(tab) : null;
  return factors ? drawingsOnPrices(drawings, factors, priceBasisContext(tab)) : drawings;
}

/** The chart with its drawings on its prices. The same tab when nothing changes. */
export function withDrawingsOnPrices(tab: ChartTabState): ChartTabState {
  const drawings = drawingsForChartPrices(tab, tab.drawings);
  if (drawings === tab.drawings) return tab;
  return { ...tab, drawings, drawingScopes: setScopedDrawings(tab.drawingScopes, tab.instrument, drawings) };
}

/** True for a chart whose scale has to be read. A drawing can be made on it at any time, and must know the scale then. */
export function needsPriceFactors(tab: ChartTabState): boolean {
  return tab.rawBars?.length > 0 && tab.loadedAdjusted === true && !tab.priceFactors;
}

/** A read of daily bars with the scale of its prices, once that is known. */
export type ScaledEodResult = EodDataResult & { priceFactors?: PriceFactors };

/** What a read says about its own prices. Null: the plain prices have to be read too. */
export function priceFactorsOfResult(result: ScaledEodResult): PriceFactors | null {
  // The app does not adjust daily bars that a broker sends, or that are built from intraday data.
  return !result.adjusted || result.builtDaily ? PLAIN_PRICES : result.priceFactors ?? null;
}

/** The scale of adjusted daily bars, from the plain closes of the same symbol. Null when these cannot be read. */
export async function readPriceFactors(
  api: Pick<DesktopApi, 'getEodData'> | null | undefined,
  instrument: { symbol: string; exchange: string },
  databasePath: string | null,
  bars: ReadonlyArray<{ date: string; close: number }>,
  resolveIdentity?: boolean,
): Promise<PriceFactors | null> {
  try {
    const plain = await api?.getEodData?.({
      symbol: instrument.symbol,
      exchange: instrument.exchange,
      adjusted: false,
      includeDividendAdjustments: false,
      includeRightsAdjustments: false,
      databasePath,
      ...(resolveIdentity === undefined ? {} : { resolveIdentity }),
    });
    return plain?.bars.length ? buildPriceFactors(bars, plain.bars) : null;
  } catch {
    return null;
  }
}
