import { useEffect, useState, type Dispatch, type SetStateAction } from 'react';
import { getDesktopApi, type MarketMoversBasis, type SymbolExchangeFilter } from '@/platform';
import { useMarketMoversStore } from './marketMoversStore';
import type { MarketMoversFilterSettings } from './marketMoversTypes';
import { marketMoversStyles } from './marketMoversStyles';

export interface MarketMoversFilterDraft {
  minPrice: string;
  maxPrice: string;
  minVolume: string;
  minTurnover: string;
  seriesText: string;
  hideExtremeMoves: boolean;
}

export function createMarketMoversFilterDraft(
  settings: MarketMoversFilterSettings,
): MarketMoversFilterDraft {
  return {
    minPrice: String(settings.minPrice),
    maxPrice: settings.maxPrice === null ? '' : String(settings.maxPrice),
    minVolume: String(settings.minVolume),
    minTurnover: String(settings.minTurnover),
    seriesText: settings.series ? settings.series.join(', ') : '',
    hideExtremeMoves: settings.hideExtremeMoves,
  };
}

type NormalizedFilterCriteria = Pick<
  MarketMoversFilterSettings,
  'minPrice' | 'maxPrice' | 'minVolume' | 'minTurnover' | 'series' | 'hideExtremeMoves'
>;

function parseNonNegativeNumber(raw: string, fallback = 0): number {
  const trimmed = raw.trim();
  if (!trimmed) return fallback;
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
}

export function normalizeMarketMoversFilterDraft(
  draft: MarketMoversFilterDraft,
): NormalizedFilterCriteria {
  const maxTrimmed = draft.maxPrice.trim();
  const parsedMax = maxTrimmed ? Number(maxTrimmed) : NaN;
  const series = draft.seriesText
    .split(',')
    .map((s) => s.trim().toUpperCase())
    .filter(Boolean);
  return {
    minPrice: parseNonNegativeNumber(draft.minPrice, 0),
    maxPrice: Number.isFinite(parsedMax) && parsedMax >= 0 ? parsedMax : null,
    minVolume: Math.floor(parseNonNegativeNumber(draft.minVolume, 0)),
    minTurnover: parseNonNegativeNumber(draft.minTurnover, 0),
    series: series.length > 0 ? Array.from(new Set(series)) : null,
    hideExtremeMoves: draft.hideExtremeMoves,
  };
}

export function clampFloatingPosition(
  x: number,
  y: number,
  width: number,
  height: number,
  viewportWidth: number,
  viewportHeight: number,
  margin = 8,
): { left: number; top: number } {
  const maxLeft = Math.max(margin, viewportWidth - width - margin);
  const maxTop = Math.max(margin, viewportHeight - height - margin);
  return {
    left: Math.max(margin, Math.min(maxLeft, x)),
    top: Math.max(margin, Math.min(maxTop, y)),
  };
}

export function resolveMarketMoversExchangeSelection(
  availableExchanges: readonly string[],
  selectedExchange: SymbolExchangeFilter,
): SymbolExchangeFilter {
  if (selectedExchange === 'all') return 'all';
  const trimmed = selectedExchange.trim().toUpperCase().replace(/-/g, '_');
  if (!trimmed) return 'all';
  if (availableExchanges.length === 0) return trimmed;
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
          // Safe exchange sync: never wipe saved localStorage exchange on empty/transient results.
          if (cleaned.length > 0) {
            const currentExchange = useMarketMoversStore.getState().settings.exchange;
            if (currentExchange !== 'all' && !cleaned.includes(currentExchange)) {
              useMarketMoversStore.getState().setSettings({ exchange: 'all' });
            }
          }
        })
        .catch(() => {
          // Preserve existing selection on transient errors.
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

interface BasisToggleProps {
  basis: MarketMoversBasis;
  onChange: (basis: MarketMoversBasis) => void;
  disabled?: boolean;
}

export function MarketMoversBasisToggle({ basis, onChange, disabled }: BasisToggleProps) {
  return (
    <div style={marketMoversStyles.basisToggle} role="group" aria-label="Price basis">
      <button
        type="button"
        disabled={disabled}
        aria-pressed={basis === 'adjusted'}
        style={{
          ...marketMoversStyles.basisButton,
          ...(basis === 'adjusted' ? marketMoversStyles.basisButtonActive : null),
        }}
        title="Canonical Adjusted EOD (Split + Bonus + Demerger + Rights)"
        onClick={() => onChange('adjusted')}
      >
        Adj
      </button>
      <button
        type="button"
        disabled={disabled}
        aria-pressed={basis === 'raw'}
        style={{
          ...marketMoversStyles.basisButton,
          ...(basis === 'raw' ? marketMoversStyles.basisButtonActive : null),
        }}
        title="Raw unadjusted EOD bars"
        onClick={() => onChange('raw')}
      >
        Raw
      </button>
    </div>
  );
}

interface MarketMoversFilterControlsProps {
  draft: MarketMoversFilterDraft;
  onDraftChange: Dispatch<SetStateAction<MarketMoversFilterDraft>>;
  onCancel: () => void;
  onApply: () => void;
}

export function MarketMoversFilterControls({
  draft,
  onDraftChange,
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
          inputMode="decimal"
          min={0}
          value={draft.minPrice}
          onChange={(event) =>
            onDraftChange((current) => ({ ...current, minPrice: event.target.value }))
          }
          style={{ ...marketMoversStyles.numberInput, width: '100%', boxSizing: 'border-box' }}
        />
      </label>
      <label style={marketMoversStyles.filterLabel}>
        Maximum close price (blank = no max)
        <input
          type="number"
          inputMode="decimal"
          min={0}
          placeholder="Any"
          value={draft.maxPrice}
          onChange={(event) =>
            onDraftChange((current) => ({ ...current, maxPrice: event.target.value }))
          }
          style={{ ...marketMoversStyles.numberInput, width: '100%', boxSizing: 'border-box' }}
        />
      </label>
      <label style={marketMoversStyles.filterLabel}>
        Minimum volume (bypassed for indices)
        <input
          type="number"
          inputMode="numeric"
          min={0}
          value={draft.minVolume}
          onChange={(event) =>
            onDraftChange((current) => ({ ...current, minVolume: event.target.value }))
          }
          style={{ ...marketMoversStyles.numberInput, width: '100%', boxSizing: 'border-box' }}
        />
      </label>
      <label style={marketMoversStyles.filterLabel}>
        Minimum turnover
        <input
          type="number"
          inputMode="decimal"
          min={0}
          value={draft.minTurnover}
          onChange={(event) =>
            onDraftChange((current) => ({ ...current, minTurnover: event.target.value }))
          }
          style={{ ...marketMoversStyles.numberInput, width: '100%', boxSizing: 'border-box' }}
        />
      </label>
      <label style={marketMoversStyles.filterLabel}>
        Series (comma-separated, blank = default)
        <input
          type="text"
          placeholder="Profile default"
          value={draft.seriesText}
          onChange={(event) =>
            onDraftChange((current) => ({ ...current, seriesText: event.target.value }))
          }
          style={marketMoversStyles.searchInput}
        />
      </label>
      <label style={{ ...marketMoversStyles.filterLabel, flexDirection: 'row', alignItems: 'center' }}>
        <input
          type="checkbox"
          checked={draft.hideExtremeMoves}
          onChange={(event) =>
            onDraftChange((current) => ({ ...current, hideExtremeMoves: event.target.checked }))
          }
        />
        Hide extreme moves (&gt;= 50%)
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
