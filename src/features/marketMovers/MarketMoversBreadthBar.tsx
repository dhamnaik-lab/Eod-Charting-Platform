import { formatNumberForExchange } from '@/plugins/exchangeProfiles';
import type { MarketMoversBreadth, SymbolExchangeFilter } from '@/platform';
import { marketMoversStyles } from './marketMoversStyles';

interface MarketMoversBreadthBarProps {
  breadth: MarketMoversBreadth;
  exchange: SymbolExchangeFilter;
}

/**
 * Compact live advance/decline/unchanged breadth strip reflecting the current
 * post-filter qualifying set (exchange, scope, and numeric thresholds).
 */
export function MarketMoversBreadthBar({ breadth, exchange }: MarketMoversBreadthBarProps) {
  const { advances, declines, unchanged } = breadth;
  const total = advances + declines + unchanged;
  const advPct = total > 0 ? (advances / total) * 100 : 0;
  const unchPct = total > 0 ? (unchanged / total) * 100 : 0;
  const decPct = total > 0 ? (declines / total) * 100 : 0;

  return (
    <div
      style={marketMoversStyles.breadthBarContainer}
      role="status"
      aria-label={`Market breadth: ${advances} advances, ${declines} declines, ${unchanged} unchanged`}
    >
      <div style={marketMoversStyles.breadthCountsRow}>
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, minWidth: 0 }}>
          <span style={{ color: 'var(--green-text)', fontWeight: 600 }}>
            ▲ {formatNumberForExchange(advances, exchange)}
          </span>
          <span style={{ color: 'var(--text-mute)' }}>·</span>
          <span style={{ color: 'var(--red-text)', fontWeight: 600 }}>
            ▼ {formatNumberForExchange(declines, exchange)}
          </span>
          <span style={{ color: 'var(--text-mute)' }}>·</span>
          <span style={{ color: 'var(--text-mute)' }}>
            = {formatNumberForExchange(unchanged, exchange)}
          </span>
        </span>
        <span style={{ color: 'var(--text-dim)', fontWeight: 600, whiteSpace: 'nowrap' }}>
          {advPct.toFixed(0)}% adv
        </span>
      </div>
      <div style={marketMoversStyles.breadthTrack} aria-hidden="true">
        {advPct > 0 ? (
          <div style={{ width: `${advPct}%`, backgroundColor: 'var(--green)', height: '100%' }} />
        ) : null}
        {unchPct > 0 ? (
          <div
            style={{ width: `${unchPct}%`, backgroundColor: 'var(--border2)', height: '100%' }}
          />
        ) : null}
        {decPct > 0 ? (
          <div style={{ width: `${decPct}%`, backgroundColor: 'var(--red)', height: '100%' }} />
        ) : null}
      </div>
    </div>
  );
}
