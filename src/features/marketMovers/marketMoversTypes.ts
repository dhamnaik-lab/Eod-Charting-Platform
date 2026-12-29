import type {
  MarketMoversBasis,
  MarketMoversBreadth,
  MarketMoversSummaryResult,
  SymbolExchangeFilter,
} from '@/platform';

export type { MarketMoversBasis, MarketMoversBreadth, MarketMoversSummaryResult };

export type MarketMoversTab = 'gainers' | 'losers' | 'volume' | 'turnover';
export type MarketMoversUniverseScope = 'all-equity' | 'indices' | `watchlist:${string}`;

export const EXTREME_MOVE_THRESHOLD_PERCENT = 50;
export const EXTREME_MOVE_TOOLTIP =
  'Extreme 1-day move — check for unadjusted split/bonus or bad tick';

export interface NormalizedMoverRecord {
  symbol: string;
  exchange: string;
  name: string | null;
  series: string | null;
  isIndex: boolean;
  isBuiltDaily: boolean;
  tradingDate: string;
  close: number;
  previousClose: number;
  absoluteChange: number;
  changePercent: number;
  volume: number;
  turnover: number;
  averageVolume20: number | null;
  volumeRatio20: number | null;
  change5dPercent: number | null;
  change20dPercent: number | null;
  isExtremeMove: boolean;
}

export interface MarketMoversView {
  gainers: NormalizedMoverRecord[];
  losers: NormalizedMoverRecord[];
  volumeSurge: NormalizedMoverRecord[];
  mostActive: NormalizedMoverRecord[];
  breadth: MarketMoversBreadth;
  qualifyingSymbolCount: number;
  excludedSymbolCount: number;
  exclusionReasonCounts: Record<string, number>;
}

export interface MarketMoversFilterSettings {
  exchange: SymbolExchangeFilter;
  universeScope: MarketMoversUniverseScope;
  series: string[] | null;
  resultCount: 5 | 10 | 20;
  minPrice: number;
  maxPrice: number | null;
  minVolume: number;
  minTurnover: number;
  hideExtremeMoves: boolean;
  searchQuery: string;
}

export type MarketMoversStatus = 'idle' | 'loading' | 'ready' | 'empty' | 'stale' | 'error';

export interface MarketMoversProgress {
  scanned: number;
  total: number;
  fetched: number;
  failed: number;
  currentSymbol: string | null;
}
