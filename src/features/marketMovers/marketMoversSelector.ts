import { MAX_CHARTS_IN_TAB } from '@/features/workspace/chartGroups';
import { formatVolumeWithScheme, resolveExchangeProfile } from '@/plugins/exchangeProfiles';
import type {
  MarketMoverSummaryRow,
  MarketMoversSummaryResult,
  SymbolExchangeFilter,
} from '@/platform';
import {
  EXTREME_MOVE_THRESHOLD_PERCENT,
  type MarketMoversFilterSettings,
  type MarketMoversTab,
  type MarketMoversView,
  type NormalizedMoverRecord,
} from './marketMoversTypes';

const VOLUME_SURGE_MIN_RATIO = 1.5;

function normalizeExchangeKey(exchange: string): string {
  return exchange.trim().toUpperCase().replace(/-/g, '_');
}

function normalizeSeriesSet(values: readonly string[] | null | undefined): Set<string> | null {
  if (!values || values.length === 0) return null;
  const cleaned = values.map((v) => v.trim().toUpperCase()).filter(Boolean);
  return cleaned.length > 0 ? new Set(cleaned) : null;
}

function rowToRecord(row: MarketMoverSummaryRow): NormalizedMoverRecord {
  return {
    symbol: row.symbol,
    exchange: row.exchange,
    name: row.name,
    series: row.series,
    isIndex: row.isIndex,
    isBuiltDaily: row.isBuiltDaily,
    tradingDate: row.tradingDate,
    close: row.close,
    previousClose: row.previousClose,
    absoluteChange: row.absoluteChange,
    changePercent: row.changePercent,
    volume: row.volume,
    turnover: row.turnover,
    averageVolume20: row.averageVolume20,
    volumeRatio20: row.volumeRatio20,
    change5dPercent: row.change5dPercent,
    change20dPercent: row.change20dPercent,
    high52w: row.high52w ?? null,
    low52w: row.low52w ?? null,
    is52wHigh: Boolean(row.is52wHigh),
    is52wLow: Boolean(row.is52wLow),
    isExtremeMove: Math.abs(row.changePercent) >= EXTREME_MOVE_THRESHOLD_PERCENT,
  };
}

function emptyView(): MarketMoversView {
  return {
    gainers: [],
    losers: [],
    volumeSurge: [],
    mostActive: [],
    highs52w: [],
    lows52w: [],
    breadth: { advances: 0, declines: 0, unchanged: 0 },
    qualifyingSymbolCount: 0,
    excludedSymbolCount: 0,
    exclusionReasonCounts: {
      exchange: 0,
      universeScope: 0,
      series: 0,
      searchQuery: 0,
      minPrice: 0,
      maxPrice: 0,
      minVolume: 0,
      minTurnover: 0,
      extremeMove: 0,
    },
  };
}

/**
 * Pure synchronous client-side filter and ranking selector over the compact
 * Rust summary DTO. Runs in < 5 ms on thousands of symbols with zero IPC.
 */
export function selectMarketMoversView(
  summary: MarketMoversSummaryResult | null,
  filters: MarketMoversFilterSettings,
  watchlistMemberKeys?: ReadonlySet<string> | null,
): MarketMoversView {
  if (!summary || summary.rows.length === 0) {
    return emptyView();
  }

  const exchangeFilter =
    filters.exchange === 'all' ? 'all' : normalizeExchangeKey(filters.exchange);
  const scope = filters.universeScope;
  const isWatchlistScope = scope.startsWith('watchlist:');
  const explicitSeries = normalizeSeriesSet(filters.series);
  const profileSeriesCache = new Map<string, Set<string> | null>();
  const query = filters.searchQuery.trim().toLowerCase();

  const resolveDefaultSeriesForExchange = (exchange: string): Set<string> | null => {
    if (profileSeriesCache.has(exchange)) {
      return profileSeriesCache.get(exchange) ?? null;
    }
    const defaults = normalizeSeriesSet(resolveExchangeProfile(exchange).defaultSeriesFilters);
    profileSeriesCache.set(exchange, defaults);
    return defaults;
  };

  const exclusionReasonCounts: Record<string, number> = {
    exchange: 0,
    universeScope: 0,
    series: 0,
    searchQuery: 0,
    minPrice: 0,
    maxPrice: 0,
    minVolume: 0,
    minTurnover: 0,
    extremeMove: 0,
  };

  const qualifying: NormalizedMoverRecord[] = [];
  let advances = 0;
  let declines = 0;
  let unchanged = 0;

  for (let i = 0; i < summary.rows.length; i += 1) {
    const row = summary.rows[i];
    const rowExchange = normalizeExchangeKey(row.exchange);

    if (exchangeFilter !== 'all' && rowExchange !== exchangeFilter) {
      exclusionReasonCounts.exchange += 1;
      continue;
    }

    if (scope === 'indices') {
      if (!row.isIndex) {
        exclusionReasonCounts.universeScope += 1;
        continue;
      }
    } else if (scope === 'all-equity') {
      if (row.isIndex) {
        exclusionReasonCounts.universeScope += 1;
        continue;
      }
    } else if (isWatchlistScope) {
      const memberKey = `${rowExchange}:${row.symbol.trim().toUpperCase()}`;
      if (!watchlistMemberKeys?.has(memberKey)) {
        exclusionReasonCounts.universeScope += 1;
        continue;
      }
    }

    if (scope === 'all-equity') {
      const allowedSeries =
        explicitSeries ?? resolveDefaultSeriesForExchange(rowExchange);
      if (allowedSeries) {
        const rowSeries = (row.series ?? '').trim().toUpperCase();
        if (!rowSeries || !allowedSeries.has(rowSeries)) {
          exclusionReasonCounts.series += 1;
          continue;
        }
      }
    } else if (explicitSeries) {
      const rowSeries = (row.series ?? '').trim().toUpperCase();
      if (!rowSeries || !explicitSeries.has(rowSeries)) {
        exclusionReasonCounts.series += 1;
        continue;
      }
    }

    if (query) {
      const matchesSymbol = row.symbol.toLowerCase().includes(query);
      const matchesName = row.name ? row.name.toLowerCase().includes(query) : false;
      if (!matchesSymbol && !matchesName) {
        exclusionReasonCounts.searchQuery += 1;
        continue;
      }
    }

    if (row.close < filters.minPrice) {
      exclusionReasonCounts.minPrice += 1;
      continue;
    }
    if (filters.maxPrice !== null && row.close > filters.maxPrice) {
      exclusionReasonCounts.maxPrice += 1;
      continue;
    }
    // Auto-bypass minimum volume filter for indices (indices commonly report 0 volume).
    if (!row.isIndex && row.volume < filters.minVolume) {
      exclusionReasonCounts.minVolume += 1;
      continue;
    }
    if (!row.isIndex && filters.minTurnover > 0 && row.turnover < filters.minTurnover) {
      exclusionReasonCounts.minTurnover += 1;
      continue;
    }

    const isExtremeMove = Math.abs(row.changePercent) >= EXTREME_MOVE_THRESHOLD_PERCENT;
    if (filters.hideExtremeMoves && isExtremeMove) {
      exclusionReasonCounts.extremeMove += 1;
      continue;
    }

    if (row.changePercent > 0) advances += 1;
    else if (row.changePercent < 0) declines += 1;
    else unchanged += 1;

    qualifying.push(rowToRecord(row));
  }

  const gainers = qualifying
    .filter((record) => record.changePercent > 0)
    .sort(
      (a, b) =>
        b.changePercent - a.changePercent ||
        b.absoluteChange - a.absoluteChange ||
        b.volume - a.volume ||
        a.symbol.localeCompare(b.symbol),
    );

  const losers = qualifying
    .filter((record) => record.changePercent < 0)
    .sort(
      (a, b) =>
        a.changePercent - b.changePercent ||
        Math.abs(b.absoluteChange) - Math.abs(a.absoluteChange) ||
        b.volume - a.volume ||
        a.symbol.localeCompare(b.symbol),
    );

  const volumeSurge = qualifying
    .filter(
      (record) => record.volumeRatio20 !== null && record.volumeRatio20 >= VOLUME_SURGE_MIN_RATIO,
    )
    .sort(
      (a, b) =>
        (b.volumeRatio20 ?? 0) - (a.volumeRatio20 ?? 0) ||
        b.volume - a.volume ||
        Math.abs(b.changePercent) - Math.abs(a.changePercent) ||
        a.symbol.localeCompare(b.symbol),
    );

  const mostActive = qualifying
    .filter((record) => record.turnover > 0)
    .sort(
      (a, b) =>
        b.turnover - a.turnover ||
        b.volume - a.volume ||
        Math.abs(b.changePercent) - Math.abs(a.changePercent) ||
        a.symbol.localeCompare(b.symbol),
    );

  const highs52w = qualifying
    .filter((record) => record.is52wHigh)
    .sort(
      (a, b) =>
        b.changePercent - a.changePercent ||
        b.absoluteChange - a.absoluteChange ||
        b.volume - a.volume ||
        a.symbol.localeCompare(b.symbol),
    );

  const lows52w = qualifying
    .filter((record) => record.is52wLow)
    .sort(
      (a, b) =>
        a.changePercent - b.changePercent ||
        Math.abs(b.absoluteChange) - Math.abs(a.absoluteChange) ||
        b.volume - a.volume ||
        a.symbol.localeCompare(b.symbol),
    );

  const excludedSymbolCount = summary.rows.length - qualifying.length;

  return {
    gainers,
    losers,
    volumeSurge,
    mostActive,
    highs52w,
    lows52w,
    breadth: { advances, declines, unchanged },
    qualifyingSymbolCount: qualifying.length,
    excludedSymbolCount,
    exclusionReasonCounts,
  };
}

/**
 * Formats turnover compactly using the exchange profile currency symbol and
 * volume unit scheme (e.g., `₹45.20 Cr` for NSE, `$12.40M` for NASDAQ/CRYPTO).
 */
export function formatCompactTurnover(turnover: number, exchange: string): string {
  if (!Number.isFinite(turnover)) return '—';
  const profile = resolveExchangeProfile(exchange);
  const currency = profile.currencySymbol ?? '';
  const compact = formatVolumeWithScheme(turnover, profile.volumeUnitScheme ?? 'metric');
  return `${currency}${compact}`;
}

export function buildMoversTabTitle(
  tab: MarketMoversTab,
  exchange: SymbolExchangeFilter,
): string {
  const base =
    tab === 'gainers'
      ? 'Top Gainers'
      : tab === 'losers'
        ? 'Top Losers'
        : tab === 'volume'
          ? 'Volume Surge'
          : tab === 'turnover'
            ? 'Most Active'
            : tab === 'high52w'
              ? '52W Highs'
              : '52W Lows';
  return exchange !== 'all' ? `${base} (${exchange})` : base;
}

export function getOpenAsTabTooltip(
  count: number,
  maxCharts: number = MAX_CHARTS_IN_TAB,
): string {
  if (count === 0) return 'No qualifying symbols to open.';
  if (count > maxCharts) {
    return `Opens the first ${maxCharts} symbols as charts of one new tab`;
  }
  return 'Opens these symbols as charts of one new tab';
}
