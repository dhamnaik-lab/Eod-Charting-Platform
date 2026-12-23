import type { DesktopApi, InstrumentKey, Watchlist } from '@/platform';
import { resolveExchangeProfile } from '@/plugins/exchangeProfiles';
import type { ScannerRunTarget } from './types';

export const DEFAULT_LOOKBACK_BARS = 800;
export const MIN_LOOKBACK_BARS = 20;
export const DEFAULT_MAX_SYMBOLS = 500;

export type ScannerLookbackBars = number | null;
export type ScannerSearchMode = 'latest' | 'historical';
export const DEFAULT_SCANNER_SEARCH_MODE: ScannerSearchMode = 'latest';
export const SCANNER_LOOKBACK_PRESETS = [250, 800, 2000] as const;
export type ScannerLookbackPresetValue = '250' | '800' | '2000' | 'custom' | 'all';

export function parseLookbackBars(value: string, fallback = DEFAULT_LOOKBACK_BARS): number {
  return parsePositiveInteger(value, fallback, MIN_LOOKBACK_BARS);
}

export function parseLookbackDraft(value: string): number | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed)) return null;
  const rounded = Math.round(parsed);
  return rounded >= MIN_LOOKBACK_BARS ? rounded : null;
}

export function parseLookbackSelection(
  mode: 'all' | 'custom',
  value: string,
  fallback = DEFAULT_LOOKBACK_BARS,
): ScannerLookbackBars {
  return mode === 'all' ? null : parseLookbackBars(value, fallback);
}

export function getLookbackPresetValue(lookbackBars: ScannerLookbackBars): ScannerLookbackPresetValue {
  if (lookbackBars === null) return 'all';
  if (lookbackBars === 250) return '250';
  if (lookbackBars === 800) return '800';
  if (lookbackBars === 2000) return '2000';
  return 'custom';
}

export function parseLookbackPresetSelection(
  preset: string,
  currentInput: string,
  fallback = DEFAULT_LOOKBACK_BARS,
): ScannerLookbackBars {
  if (preset === 'all') return null;
  if (preset === '250' || preset === '800' || preset === '2000') {
    return Number(preset);
  }
  return parseLookbackBars(currentInput, fallback);
}

export function isHistoricalSearchMode(mode: ScannerSearchMode): boolean {
  return mode === 'historical';
}

export function resolveScannerSearchMode(
  value: unknown,
  lookbackBars: ScannerLookbackBars,
  fallback: ScannerSearchMode = DEFAULT_SCANNER_SEARCH_MODE,
): ScannerSearchMode {
  if (value === 'latest' || value === 'historical') {
    return value;
  }
  // Legacy workspaces saved before ACP-02C coupled All history (lookbackBars === null)
  // directly to historical evaluation; preserve that intent when migrating.
  if (value === undefined && lookbackBars === null) {
    return 'historical';
  }
  return fallback;
}

export function estimateHistoricalEndpointsForLookback(
  sampleBarCount: number,
  lookbackBars: ScannerLookbackBars,
  targetCount: number,
): number {
  if (sampleBarCount <= 0 || targetCount <= 0) return 0;
  const boundedBars = lookbackBars === null ? sampleBarCount : Math.min(sampleBarCount, lookbackBars);
  return Math.max(0, boundedBars - (MIN_LOOKBACK_BARS - 1)) * targetCount;
}

export function parsePositiveInteger(value: string, fallback: number, minimum = 1): number {
  if (value.trim() === '') return fallback;
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(minimum, Math.round(parsed));
}

export async function resolveScannerTargets(
  api: Pick<DesktopApi, 'listSymbols'>,
  options: {
    exchange: string;
    universeSource: 'active-chart' | 'symbol-list' | 'watchlists';
    activeInstrument: InstrumentKey | null;
    selectedWatchlists: Watchlist[];
    maxSymbols: number;
  },
): Promise<ScannerRunTarget[]> {
  if (options.universeSource === 'active-chart') {
    return options.activeInstrument ? [options.activeInstrument] : [];
  }

  if (!options.exchange.trim()) throw new Error('Select an exchange before running this scan.');

  if (options.universeSource === 'watchlists') {
    const mergedTargets = new Map<string, ScannerRunTarget>();
    options.selectedWatchlists.forEach((watchlist) => {
      watchlist.items
        .filter((item) => item.exchange === options.exchange)
        .forEach((item) => {
          const key = `${item.exchange}:${item.symbol}`;
          if (!mergedTargets.has(key)) {
            mergedTargets.set(key, { symbol: item.symbol, exchange: item.exchange, name: item.name });
          }
        });
    });
    return [...mergedTargets.values()];
  }

  const symbols = await api.listSymbols({
    exchange: options.exchange,
    limit: options.maxSymbols,
    seriesFilter: resolveExchangeProfile(options.exchange).defaultScannerSeriesFilter ?? 'all',
  });
  return symbols.map((item) => ({ symbol: item.symbol, exchange: item.exchange, name: item.name }));
}
