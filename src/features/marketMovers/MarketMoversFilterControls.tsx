import { useEffect, useState, type Dispatch, type SetStateAction } from 'react';
import { getDesktopApi, type SymbolExchangeFilter } from '@/platform';
import type { MarketMoversFilterSettings } from './marketMoversTypes';
import { marketMoversStyles } from './marketMoversStyles';

export const DEFAULT_MARKET_MOVERS_EXCHANGES = ['NSE', 'BSE'] as const;

type FilterCriteria = Pick<
  MarketMoversFilterSettings,
  'minPrice' | 'minVolume' | 'excludeCorporateActionWarnings'
>;

export function normalizeMarketMoversFilterDraft(draft: MarketMoversFilterSettings): FilterCriteria {
  return {
    minPrice: Math.max(0, Number(draft.minPrice) || 0),
    minVolume: Math.max(0, Math.floor(Number(draft.minVolume) || 0)),
    excludeCorporateActionWarnings: draft.excludeCorporateActionWarnings,
  };
}

export function buildMarketMoversExchangeOptions(
  availableExchanges: readonly string[],
  selectedExchange: SymbolExchangeFilter,
): string[] {
  const base =
    availableExchanges.length > 0
      ? [...availableExchanges]
      : [...DEFAULT_MARKET_MOVERS_EXCHANGES];
  if (selectedExchange !== 'all') {
    const trimmed = selectedExchange.trim();
    if (trimmed && !base.includes(trimmed)) {
      base.push(trimmed);
    }
  }
  return base;
}

export function formatMarketMoversAllExchangesLabel(
  availableExchanges: readonly string[],
): string {
  const unique =
    availableExchanges.length > 0
      ? availableExchanges
      : DEFAULT_MARKET_MOVERS_EXCHANGES;
  if (unique.length === 2) {
    return `${unique[0]} + ${unique[1]}`;
  }
  if (unique.length > 2) {
    return `All Exchanges (${unique.length})`;
  }
  return 'All Exchanges';
}

export function formatMarketMoversExchangeLabel(
  exchange: SymbolExchangeFilter,
  availableExchanges: readonly string[] = DEFAULT_MARKET_MOVERS_EXCHANGES,
): string {
  return exchange === 'all'
    ? formatMarketMoversAllExchangesLabel(availableExchanges)
    : exchange;
}

export function useMarketMoversExchanges(activeDatabasePath?: string | null): string[] {
  const [availableExchanges, setAvailableExchanges] = useState<string[]>([
    ...DEFAULT_MARKET_MOVERS_EXCHANGES,
  ]);

  useEffect(() => {
    let active = true;
    const api = getDesktopApi() as { listExchanges?: () => Promise<string[]> } | null;
    if (typeof api?.listExchanges === 'function') {
      void api
        .listExchanges()
        .then((exchanges) => {
          if (!active) return;
          const cleaned = Array.from(
            new Set(
              (exchanges ?? [])
                .map((item) => item.trim().toUpperCase().replace(/-/g, '_'))
                .filter((item) => Boolean(item) && item !== 'ALL'),
            ),
          );
          setAvailableExchanges(
            cleaned.length > 0 ? cleaned : [...DEFAULT_MARKET_MOVERS_EXCHANGES],
          );
        })
        .catch(() => {
          if (active) setAvailableExchanges([...DEFAULT_MARKET_MOVERS_EXCHANGES]);
        });
    } else {
      setAvailableExchanges([...DEFAULT_MARKET_MOVERS_EXCHANGES]);
    }
    return () => {
      active = false;
    };
  }, [activeDatabasePath]);

  return availableExchanges;
}

interface MarketMoversFilterControlsProps {
  draftSettings: MarketMoversFilterSettings;
  onDraftSettingsChange: Dispatch<SetStateAction<MarketMoversFilterSettings>>;
  onCancel: () => void;
  onApply: () => void;
}

export function MarketMoversFilterControls({
  draftSettings,
  onDraftSettingsChange,
  onCancel,
  onApply,
}: MarketMoversFilterControlsProps) {
  return (
    <>
      <strong>Market Movers Filters</strong>
      <label style={marketMoversStyles.filterLabel}>
        Minimum close price
        <input
          type="number"
          min={0}
          value={draftSettings.minPrice}
          onChange={(event) =>
            onDraftSettingsChange((current) => ({
              ...current,
              minPrice: Number(event.target.value),
            }))
          }
          style={marketMoversStyles.numberInput}
        />
      </label>
      <label style={marketMoversStyles.filterLabel}>
        Minimum volume
        <input
          type="number"
          min={0}
          value={draftSettings.minVolume}
          onChange={(event) =>
            onDraftSettingsChange((current) => ({
              ...current,
              minVolume: Number(event.target.value),
            }))
          }
          style={marketMoversStyles.numberInput}
        />
      </label>
      <label style={{ ...marketMoversStyles.filterLabel, flexDirection: 'row' }}>
        <input
          type="checkbox"
          checked={draftSettings.excludeCorporateActionWarnings}
          onChange={(event) =>
            onDraftSettingsChange((current) => ({
              ...current,
              excludeCorporateActionWarnings: event.target.checked,
            }))
          }
        />
        Exclude warned corporate actions
      </label>
      <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 6 }}>
        <button type="button" style={marketMoversStyles.iconButton} onClick={onCancel}>
          Cancel
        </button>
        <button type="button" style={marketMoversStyles.primaryButton} onClick={onApply}>
          Apply
        </button>
      </div>
    </>
  );
}
