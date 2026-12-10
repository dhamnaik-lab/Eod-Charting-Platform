/**
 * Exchange profile registry and market-formatting policy helpers (Phase 1-D).
 *
 * Resolution priority:
 *   1. Active plugin-registered `ExchangeProfileContribution` in `pluginHost`
 *   2. Built-in compatibility profiles for NSE/BSE/MCX (until Phase 3-C moves them into `india-ca`)
 *   3. Market-agnostic generic defaults (`en-US`, metric `K/M/B`, `UTC`)
 */

import { pluginHost } from './hostRuntime';
import type { ExchangeProfileContribution, PluginBar, VolumeUnitScheme } from './types';

export const DEFAULT_GENERIC_EXCHANGE_PROFILE: Readonly<ExchangeProfileContribution> = {
  exchange: '*',
  label: 'Generic Market',
  currencySymbol: '$',
  numberLocale: 'en-US',
  volumeUnitScheme: 'metric',
  timezone: 'UTC',
  timezoneLabel: 'UTC',
  defaultSeriesFilters: [],
  suppressPrevCloseFallback: false,
};

function bseSettlementCloseNote(
  symbol: string,
  bar: PluginBar,
  formatPriceFn?: (value: number) => string,
): string | null {
  if (!symbol.endsWith('#')) {
    return null;
  }
  if (bar.close >= bar.low && bar.close <= bar.high) {
    return null;
  }
  const lowText = formatPriceFn ? formatPriceFn(bar.low) : bar.low.toFixed(2);
  const highText = formatPriceFn ? formatPriceFn(bar.high) : bar.high.toFixed(2);
  return `Trade range ${lowText}–${highText}. BSE publishes the official close separately.`;
}

export const BUILT_IN_INDIA_EXCHANGE_PROFILES: Readonly<Record<string, ExchangeProfileContribution>> = {
  NSE: {
    exchange: 'NSE',
    label: 'National Stock Exchange of India',
    currencySymbol: '₹',
    numberLocale: 'en-IN',
    volumeUnitScheme: 'indian',
    timezone: 'Asia/Kolkata',
    timezoneLabel: 'IST',
    defaultSeriesFilters: ['EQ', 'BE', 'BZ', 'SM', 'ST', 'SZ'],
    suppressPrevCloseFallback: false,
  },
  NSE_INDEX: {
    exchange: 'NSE_INDEX',
    label: 'NSE Indices',
    currencySymbol: '₹',
    numberLocale: 'en-IN',
    volumeUnitScheme: 'indian',
    timezone: 'Asia/Kolkata',
    timezoneLabel: 'IST',
    defaultSeriesFilters: [],
    suppressPrevCloseFallback: true,
  },
  BSE: {
    exchange: 'BSE',
    label: 'BSE India',
    currencySymbol: '₹',
    numberLocale: 'en-IN',
    volumeUnitScheme: 'indian',
    timezone: 'Asia/Kolkata',
    timezoneLabel: 'IST',
    defaultSeriesFilters: [],
    suppressPrevCloseFallback: false,
    settlementCloseNote: bseSettlementCloseNote,
  },
  BSE_INDEX: {
    exchange: 'BSE_INDEX',
    label: 'BSE Indices',
    currencySymbol: '₹',
    numberLocale: 'en-IN',
    volumeUnitScheme: 'indian',
    timezone: 'Asia/Kolkata',
    timezoneLabel: 'IST',
    defaultSeriesFilters: [],
    suppressPrevCloseFallback: false,
  },
  MCX: {
    exchange: 'MCX',
    label: 'Multi Commodity Exchange of India',
    currencySymbol: '₹',
    numberLocale: 'en-IN',
    volumeUnitScheme: 'indian',
    timezone: 'Asia/Kolkata',
    timezoneLabel: 'IST',
    defaultSeriesFilters: [],
    suppressPrevCloseFallback: false,
  },
};

export function normalizeExchangeCode(exchange: string | null | undefined): string {
  return typeof exchange === 'string'
    ? exchange.trim().toUpperCase().replace(/-/g, '_')
    : '';
}

export function resolveExchangeProfile(
  exchange: string | null | undefined,
): ExchangeProfileContribution {
  const normalized = normalizeExchangeCode(exchange);
  if (!normalized) {
    return DEFAULT_GENERIC_EXCHANGE_PROFILE;
  }

  const pluginProfile = pluginHost.getExchangeProfile(normalized);
  if (pluginProfile) {
    return {
      ...DEFAULT_GENERIC_EXCHANGE_PROFILE,
      ...pluginProfile,
      exchange: normalized,
    };
  }

  const builtIn = BUILT_IN_INDIA_EXCHANGE_PROFILES[normalized];
  if (builtIn) {
    return builtIn;
  }

  return {
    ...DEFAULT_GENERIC_EXCHANGE_PROFILE,
    exchange: normalized,
    label: normalized,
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
