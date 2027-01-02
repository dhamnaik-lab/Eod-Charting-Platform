// Backtester: run scope helpers for the active chart, watchlists, and exchange universes.
// Pure request/display helpers: no price, indicator, signal, trade, or figure calculation.

import { intradaySettingsForExchange } from '@/features/intraday/intradayViewSettings';
import type { BacktestTarget, Watchlist } from '@/platform';
import {
  BUILT_IN_INDIA_EXCHANGE_PROFILES,
  normalizeExchangeCode,
  resolveExchangeProfile,
} from '@/plugins/exchangeProfiles';

export const MAX_WATCHLIST_TARGETS = 5_000;
export const INTRADAY_TIMEFRAMES = ['1m', '3m', '5m', '15m', '30m', '1h', '2h', '4h'] as const;

/** Decision E8: 15 minutes before the end of the exchange's day session, or `null` if none is set. */
export function defaultSquareOffMinuteForExchange(exchange: string | null | undefined): number | null {
  const { daySession } = intradaySettingsForExchange(exchange);
  if (daySession.startMinute === daySession.endMinute) return null;
  const endMinute = daySession.endMinute === 0 ? 1_440 : daySession.endMinute;
  return (endMinute - 15 + 1_440) % 1_440;
}

export const LIST_STUDY_WARNING = 'A study of trades, not of a portfolio. Each symbol is tested on its own.';
export const WATCHLIST_SURVIVORSHIP_WARNING =
  "This list was chosen today. A list of today's good shares tests better on the past than it would have traded.";
export const EXCHANGE_STOPPED_WARNING =
  'Shares that stopped trading are left out. That makes results look better than they were.';
export const EXCHANGE_STOPPED_INCLUDED_WARNING =
  'Shares that stopped trading are included as far as this database has them.';
export const EXCHANGE_SERIES_WARNING = "Today's series is used for all past years.";

export type BacktestScope =
  | { kind: 'chart'; target: BacktestTarget | null }
  | { kind: 'watchlists'; watchlistIds: number[]; watchlistNames: string[]; targets: BacktestTarget[] }
  | { kind: 'exchange'; exchange: string; seriesIn: string[] | null; includeInactive?: boolean };

/**
 * Joins the chosen watchlists, keeps every exchange, and removes duplicates by `exchange:symbol`
 * (case-insensitive), preserving first-seen order.
 */
export function resolveWatchlistTargets(
  watchlists: readonly Watchlist[],
  selectedIds: readonly number[],
): { targets: BacktestTarget[]; names: string[] } {
  const byId = new Map<number, Watchlist>();
  for (const list of watchlists) byId.set(list.id, list);

  const seen = new Set<string>();
  const targets: BacktestTarget[] = [];
  const names: string[] = [];

  for (const id of selectedIds) {
    const list = byId.get(id);
    if (!list) continue;
    names.push(list.name);
    for (const item of list.items) {
      const exchange = item.exchange.trim();
      const symbol = item.symbol.trim();
      if (!exchange || !symbol) continue;
      const key = `${exchange.toUpperCase()}:${symbol.toUpperCase()}`;
      if (seen.has(key)) continue;
      seen.add(key);
      targets.push({ exchange, symbol });
    }
  }

  return { targets, names };
}

/** The exchanges that a scope has symbols of, in capitals, each once. */
export function scopeExchanges(scope: BacktestScope): string[] {
  const names = scope.kind === 'exchange' ? [scope.exchange]
    : scope.kind === 'watchlists' ? scope.targets.map((target) => target.exchange)
      : scope.target ? [scope.target.exchange] : [];
  return [...new Set(names.map(normalizeExchangeCode).filter(Boolean))];
}

/**
 * The exchange in the text of a saved run's scope, as `describeScope` wrote it. None for watchlists,
 * whose text names the lists only.
 */
export function exchangeOfScopeText(text: string): string | undefined {
  return /^([A-Z0-9_]+)(?::| \()/.exec(text)?.[1];
}

/** Default series filters for an exchange from its exchange profile (decision E2). */
export function defaultSeriesForExchange(exchange: string): string[] {
  const normalized = normalizeExchangeCode(exchange);
  if (!normalized) return [];
  const profile = resolveExchangeProfile(normalized);
  if (profile.defaultSeriesFilters && profile.defaultSeriesFilters.length > 0) {
    return [...profile.defaultSeriesFilters];
  }
  const builtIn = BUILT_IN_INDIA_EXCHANGE_PROFILES[normalized];
  return builtIn?.defaultSeriesFilters ? [...builtIn.defaultSeriesFilters] : [];
}

/** Parses comma- or space-separated series codes into deduplicated uppercase codes. */
export function parseSeriesInput(text: string): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const part of text.split(/[\s,]+/)) {
    const code = part.trim().toUpperCase();
    if (!code || seen.has(code)) continue;
    seen.add(code);
    result.push(code);
  }
  return result;
}

/** Warnings required on a result for its scope (plan section 4.5). */
export function scopeWarnings(scope: BacktestScope): string[] {
  if (scope.kind === 'chart') return [];
  if (scope.kind === 'watchlists') {
    return [LIST_STUDY_WARNING, WATCHLIST_SURVIVORSHIP_WARNING];
  }
  const warnings = [
    LIST_STUDY_WARNING,
    scope.includeInactive ? EXCHANGE_STOPPED_INCLUDED_WARNING : EXCHANGE_STOPPED_WARNING,
  ];
  if (scope.seriesIn && scope.seriesIn.length > 0) {
    warnings.push(EXCHANGE_SERIES_WARNING);
  }
  return warnings;
}

/** Human-readable scope summary for the result heading. */
export function describeScope(scope: BacktestScope): string {
  if (scope.kind === 'chart') {
    return scope.target ? `${scope.target.exchange}:${scope.target.symbol}` : 'no symbol';
  }
  if (scope.kind === 'watchlists') {
    const names = scope.watchlistNames.length > 0 ? scope.watchlistNames.join(', ') : 'watchlists';
    return `watchlists (${names})`;
  }
  const series = scope.seriesIn && scope.seriesIn.length > 0 ? scope.seriesIn.join(', ') : 'all series';
  const inactive = scope.includeInactive ? ', including stopped' : '';
  return `${scope.exchange} (${series}${inactive})`;
}
