import { useEffect, useState, type Dispatch, type SetStateAction } from 'react';
import { getDesktopApi, type SymbolExchangeFilter } from '@/platform';
import { useMarketMoversStore } from './marketMoversStore';
import type { MarketMoversFilterSettings } from './marketMoversTypes';
import { marketMoversStyles } from './marketMoversStyles';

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

export function resolveMarketMoversExchangeSelection(
  availableExchanges: readonly string[],
  selectedExchange: SymbolExchangeFilter,
): SymbolExchangeFilter {
  if (selectedExchange === 'all') return 'all';
  const trimmed = selectedExchange.trim().toUpperCase().replace(/-/g, '_');
  if (!trimmed) return 'all';
  return availableExchanges.includes(trimmed) ? trimmed : 'all';
}

export function buildMarketMoversExchangeOptions(
  availableExchanges: readonly string[],
  _selectedExchange?: SymbolExchangeFilter,
): string[] {
  return Array.from(
    new Set(
      availableExchanges
        .map((item) => item.trim().toUpperCase().replace(/-/g, '_'))
        .filter((item) => Boolean(item) && item !== 'ALL'),
    ),
  );
}

export function formatMarketMoversAllExchangesLabel(
  availableExchanges: readonly string[],
): string {
  if (availableExchanges.length === 2) {
    return `${availableExchanges[0]} + ${availableExchanges[1]}`;
  }
  if (availableExchanges.length > 2) {
    return `All Exchanges (${availableExchanges.length})`;
  }
  return 'All Exchanges';
}

export function formatMarketMoversExchangeLabel(
  exchange: SymbolExchangeFilter,
  availableExchanges: readonly string[] = [],
): string {
  return exchange === 'all'
    ? formatMarketMoversAllExchangesLabel(availableExchanges)
    : exchange;
}

export function useMarketMoversExchanges(activeDatabasePath?: string | null): string[] {
  const [availableExchanges, setAvailableExchanges] = useState<string[]>([]);

  useEffect(() => {
    let active = true;
    const api = getDesktopApi() as { listExchanges?: () => Promise<string[]> } | null;
    if (typeof api?.listExchanges === 'function') {
      void api
        .listExchanges()
        .then((exchanges) => {
          if (!active) return;
          const cleaned = buildMarketMoversExchangeOptions(exchanges ?? []);
          setAvailableExchanges(cleaned);
          if (cleaned.length > 0 || Boolean(activeDatabasePath)) {
            const currentExchange = useMarketMoversStore.getState().settings.exchange;
            if (currentExchange !== 'all' && !cleaned.includes(currentExchange)) {
              useMarketMoversStore.getState().setSettings({ exchange: 'all' });
            }
          }
        })
        .catch(() => {
          if (active) setAvailableExchanges([]);
        });
    } else {
      setAvailableExchanges([]);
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
