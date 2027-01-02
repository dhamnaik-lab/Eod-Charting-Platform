/**
 * Exchange profile registry and market-formatting policy helpers (Phase 1-D).
 *
 * Resolution priority:
 *   1. Active plugin-registered `ExchangeProfileContribution` in `pluginHost`
 *   2. Browser-only compatibility profiles for NSE/BSE/MCX
 *   3. Market-agnostic generic defaults (`en-US`, metric `K/M/B`, `UTC`)
 */

import { pluginHost } from './hostRuntime';
import { hasDesktopApi } from '@/platform';
import { BUILT_IN_INDIA_EXCHANGE_PROFILES } from './india-ca/exchangeProfiles';

export { BUILT_IN_INDIA_EXCHANGE_PROFILES };
import type { ExchangeProfileContribution, VolumeUnitScheme } from './types';

export const DEFAULT_GENERIC_EXCHANGE_PROFILE: Readonly<ExchangeProfileContribution> = {
  exchange: '*',
  label: 'Generic Market',
  currencySymbol: '$',
  numberLocale: 'en-US',
  volumeUnitScheme: 'metric',
  timezone: 'UTC',
  timezoneLabel: 'UTC',
  defaultSeriesFilters: [],
  excludedSearchSymbolSuffixes: [],
  defaultScannerSeriesFilter: 'all',
  suppressPrevCloseFallback: false,
};

export function normalizeExchangeCode(exchange: string | null | undefined): string {
  return typeof exchange === 'string'
    ? exchange.trim().toUpperCase().replace(/-/g, '_')
    : '';
}

/** What a plugin says of an exchange, without the generic defaults. Undefined for one that none knows. */
export function findExchangeProfile(
  exchange: string | null | undefined,
): ExchangeProfileContribution | undefined {
  const normalized = normalizeExchangeCode(exchange);
  if (!normalized) return undefined;
  return pluginHost.getExchangeProfile(normalized)
    ?? (hasDesktopApi() ? undefined : BUILT_IN_INDIA_EXCHANGE_PROFILES[normalized]);
}

export function resolveExchangeProfile(
  exchange: string | null | undefined,
): ExchangeProfileContribution {
  const normalized = normalizeExchangeCode(exchange);
  if (!normalized) {
    return DEFAULT_GENERIC_EXCHANGE_PROFILE;
  }
  return {
    ...DEFAULT_GENERIC_EXCHANGE_PROFILE,
    label: normalized,
    ...findExchangeProfile(normalized),
    exchange: normalized,
  };
}

/** How amounts of money are written. Without a sign where no plugin knows the currency, or there are several. */
export interface MoneyStyle {
  sign: string;
  locale: string;
  volumeUnitScheme: VolumeUnitScheme;
}

/** The money of some exchanges together, such as those of a backtest. */
export function moneyStyleOf(exchanges: readonly string[]): MoneyStyle {
  const signs = new Set(exchanges.map((exchange) => findExchangeProfile(exchange)?.currencySymbol ?? ''));
  const { numberLocale, volumeUnitScheme } = resolveExchangeProfile(exchanges[0]);
  return {
    sign: signs.size === 1 ? [...signs][0]! : '',
    locale: numberLocale ?? 'en-US',
    volumeUnitScheme: volumeUnitScheme ?? 'metric',
  };
}

export function formatVolumeWithScheme(
  volume: number,
  scheme: VolumeUnitScheme = 'metric',
): string {
  if (!Number.isFinite(volume)) {
    return '—';
  }
  if (scheme === 'indian') {
    if (volume >= 10_000_000) return `${(volume / 10_000_000).toFixed(2)} Cr`;
    if (volume >= 100_000) return `${(volume / 100_000).toFixed(2)} L`;
    if (volume >= 1_000) return `${(volume / 1_000).toFixed(1)}K`;
    return `${volume}`;
  }
  if (volume >= 1_000_000_000) return `${(volume / 1_000_000_000).toFixed(2)}B`;
  if (volume >= 1_000_000) return `${(volume / 1_000_000).toFixed(2)}M`;
  if (volume >= 1_000) return `${(volume / 1_000).toFixed(1)}K`;
  return `${volume}`;
}

export function formatNumberForExchange(
  value: number,
  exchange: string | null | undefined,
): string {
  const profile = resolveExchangeProfile(exchange);
  const locale = profile.numberLocale ?? 'en-US';
  try {
    return value.toLocaleString(locale);
  } catch {
    return value.toLocaleString('en-US');
  }
}

export function formatPriceForExchange(
  value: number,
  exchange: string | null | undefined,
  decimals = 2,
): string {
  if (!Number.isFinite(value)) {
    return '—';
  }
  const profile = resolveExchangeProfile(exchange);
  const currency = profile.currencySymbol ?? '';
  return `${currency}${value.toFixed(decimals)}`;
}

export function formatMarketDateForExchange(
  date: Date,
  exchange?: string | null,
): string {
  const timeZone = resolveExchangeProfile(exchange).timezone ?? 'UTC';
  const formatWithZone = (zone: string) => {
    const parts = new Intl.DateTimeFormat('en', {
      timeZone: zone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(date);
    return ['year', 'month', 'day']
      .map((type) => parts.find((part) => part.type === type)?.value)
      .join('-');
  };
  try {
    return formatWithZone(timeZone);
  } catch {
    return formatWithZone('UTC');
  }
}

export function formatTimeForExchange(
  date: Date,
  exchange: string | null | undefined,
): { timeText: string; timezoneLabel: string } {
  const profile = resolveExchangeProfile(exchange);
  const locale = profile.numberLocale ?? 'en-US';
  const timeZone = profile.timezone ?? 'UTC';
  const timezoneLabel = profile.timezoneLabel ?? timeZone;
  try {
    const timeText = date.toLocaleTimeString(locale, {
      hour12: false,
      timeZone,
    });
    return { timeText, timezoneLabel };
  } catch {
    return {
      timeText: date.toLocaleTimeString('en-US', { hour12: false, timeZone: 'UTC' }),
      timezoneLabel: 'UTC',
    };
  }
}
