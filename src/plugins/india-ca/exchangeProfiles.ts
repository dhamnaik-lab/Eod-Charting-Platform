import type { ExchangeProfileContribution, PluginBar } from '@/plugins/types';

/** The futures of the indices are monthly: two last days are at most five weeks apart. */
const MONTHLY_FUTURES_DAYS = 35;

const NIFTY = { exchange: 'NSE_INDEX', symbol: 'NIFTY' };

/** The engine refuses it too: MARKET_RULES in the crate of this plugin. */
const DAILY_SHORT_REFUSAL = 'Daily shorting of NSE/BSE cash equities is blocked by default. Use an intraday timeframe or acknowledge theoretical/F&O proxy shorting.';

/** The same on every Indian exchange. */
const INDIA = {
  currencySymbol: '₹',
  numberLocale: 'en-IN',
  volumeUnitScheme: 'indian',
  timezone: 'Asia/Kolkata',
  timezoneLabel: 'IST',
  priceDecimals: 2,
  benchmark: NIFTY,
} as const;

const EQUITY_EVENT_TYPES = ['SPLIT', 'BONUS', 'DIVIDEND', 'RIGHTS', 'DEMERGER', 'SYMBOL_CHANGE', 'NAME_CHANGE'] as const;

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
    ...INDIA,
    defaultSeriesFilters: ['EQ', 'BE', 'BZ', 'SM', 'ST', 'SZ'],
    defaultScannerSeriesFilter: 'nseEquity',
    corporateActionEventTypes: EQUITY_EVENT_TYPES,
    dailyShortRefusal: DAILY_SHORT_REFUSAL,
    suppressPrevCloseFallback: false,
    // Imports from AmiBroker can have these indices under the name of the share market.
    indexFutures: {
      exchange: 'NFO',
      onlySymbols: ['NIFTY', 'BANKNIFTY', 'FINNIFTY', 'MIDCPNIFTY'],
      mostDaysAhead: MONTHLY_FUTURES_DAYS,
    },
  },
  NSE_INDEX: {
    exchange: 'NSE_INDEX',
    label: 'NSE Indices',
    ...INDIA,
    defaultSeriesFilters: [],
    suppressPrevCloseFallback: true,
    indexFutures: { exchange: 'NFO', mostDaysAhead: MONTHLY_FUTURES_DAYS },
  },
  BSE: {
    exchange: 'BSE',
    label: 'BSE India',
    ...INDIA,
    defaultSeriesFilters: ['A', 'B', 'EQ', 'M', 'MT', 'T', 'X', 'XT'],
    excludedSearchSymbolSuffixes: ['#'],
    suppressPrevCloseFallback: false,
    settlementCloseNote: bseSettlementCloseNote,
    corporateActionEventTypes: EQUITY_EVENT_TYPES,
    dailyShortRefusal: DAILY_SHORT_REFUSAL,
  },
  BSE_INDEX: {
    exchange: 'BSE_INDEX',
    label: 'BSE Indices',
    ...INDIA,
    defaultSeriesFilters: [],
    suppressPrevCloseFallback: false,
    indexFutures: { exchange: 'BFO', mostDaysAhead: MONTHLY_FUTURES_DAYS },
  },
  MCX: {
    exchange: 'MCX',
    label: 'Multi Commodity Exchange of India',
    ...INDIA,
    defaultSeriesFilters: [],
    suppressPrevCloseFallback: false,
  },
  NFO: { ...INDIA, exchange: 'NFO', label: 'NSE Futures and Options' },
  BFO: { ...INDIA, exchange: 'BFO', label: 'BSE Futures and Options' },
  // No database holds the tick size of a currency pair, but its prices have four decimals.
  CDS: { ...INDIA, exchange: 'CDS', label: 'NSE Currency Derivatives', priceDecimals: 4 },
  BCD: { ...INDIA, exchange: 'BCD', label: 'BSE Currency Derivatives', priceDecimals: 4 },
};
