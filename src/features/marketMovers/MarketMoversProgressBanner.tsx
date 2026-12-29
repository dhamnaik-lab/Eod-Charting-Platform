import { formatNumberForExchange } from '@/plugins/exchangeProfiles';
import type { SymbolExchangeFilter } from '@/platform';
import { useMarketMoversProgress } from './useDailyMarketMovers';
import { marketMoversStyles } from './marketMoversStyles';

interface MarketMoversProgressBannerProps {
  exchange: SymbolExchangeFilter;
  onCancel: () => void;
  compact?: boolean;
}

/**
 * Isolated subscriber for scan progress events so progress ticks only re-render
 * this lightweight banner instead of the full movers panel or table.
 */
export function MarketMoversProgressBanner({
  exchange,
  onCancel,
  compact = false,
}: MarketMoversProgressBannerProps) {
  const progress = useMarketMoversProgress();
  const scanned = progress?.scanned ?? 0;
  const total = progress?.total ?? 0;
  const progressText =
    total > 0
      ? ` (${formatNumberForExchange(scanned, exchange)}/${formatNumberForExchange(total, exchange)})`
      : '';

  if (compact) {
    return (
      <div style={marketMoversStyles.statusBanner}>
        <span>
          {scanned > 0 && total > 0 && scanned >= total
            ? 'Finalizing rankings…'
            : `Scanning market${progressText}…`}
        </span>
        <button type="button" style={marketMoversStyles.iconButton} onClick={onCancel}>
          Cancel
        </button>
      </div>
    );
  }

  return (
    <div style={marketMoversStyles.statusBanner}>
      <span>
        Updating in background — previous results remain available.
        {total > 0
          ? ` ${formatNumberForExchange(scanned, exchange)}/${formatNumberForExchange(total, exchange)} processed.`
          : ''}
      </span>
      <button type="button" style={marketMoversStyles.iconButton} onClick={onCancel}>
        Cancel
      </button>
    </div>
  );
}
