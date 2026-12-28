import type { CSSProperties } from 'react';
import { chartDataStatus, type ChartDataStatus, type ChartDataStatusKind } from '@/features/intraday/chartDataStatus';
import { useRunningFeedStore } from '@/features/intraday/liveFeedStore';
import { resolveExchangeProfile } from '@/plugins/exchangeProfiles';
import { useChartStore } from '@/store/chartStore';
import type { ChartTabState } from '@/store/chartStoreTypes';
import { useUiStore } from '@/store/uiStore';

// UX-03: says how fresh the prices of a chart are, in the status bar and beside
// the symbol on an intraday chart. The word always stands with the color.

const TONES: Record<ChartDataStatusKind, string> = {
  live: 'var(--green-text)',
  delayed: 'var(--yellow-text)',
  stale: 'var(--red-text)',
  replay: 'var(--accent-text)',
  unknownFeed: 'var(--yellow-text)',
  stored: 'var(--text-dim)',
  endOfDay: 'var(--text-dim)',
};

/** Today on the clock of an exchange, as `YYYY-MM-DD`. */
function todayAt(exchange: string | undefined): string {
  const now = new Date();
  try {
    return now.toLocaleDateString('en-CA', { timeZone: resolveExchangeProfile(exchange).timezone ?? 'UTC' });
  } catch {
    return now.toISOString().slice(0, 10);
  }
}

function useChartDataStatus(tab: ChartTabState | null | undefined): ChartDataStatus | null {
  const feed = useRunningFeedStore((state) => state.feed);
  const databasePath = useChartStore((state) => state.snapshot?.activeDatabasePath ?? null);
  if (!tab) return null;
  return chartDataStatus({
    instrument: tab.instrument,
    timeframe: tab.timeframe,
    bars: tab.displayBars,
    dailyBars: tab.rawBars ?? [],
    feed,
    databasePath,
    brokerDays: tab.brokerDays,
    today: todayAt(tab.instrument?.exchange),
  });
}

/** In the status bar, for the active chart. On an intraday chart a click opens the Live window (UX-09). */
export function StatusBarDataStatus({ tab }: { tab: ChartTabState | null | undefined }) {
  const status = useChartDataStatus(tab);
  const openLiveWindow = useUiStore((state) => state.openLiveWindow);
  if (!status) return null;
  const content = (
    <>
      <span aria-hidden="true" style={{ ...dotStyle, background: TONES[status.kind] }} />
      <span style={{ color: TONES[status.kind], fontWeight: 600 }}>{status.label}</span>
      <span style={newestStyle}>{status.newest}</span>
    </>
  );
  const tooltip = `${status.explanation} Newest bar: ${status.newest}.`;
  if (status.kind === 'endOfDay') {
    return <span className="eod-status-item" data-data-status={status.kind} style={itemStyle} title={tooltip}>{content}</span>;
  }
  return (
    <button
      type="button"
      className="eod-status-item"
      data-data-status={status.kind}
      style={{ ...itemStyle, ...buttonStyle }}
      title={`${tooltip} Click to open the Live window.`}
      onClick={() => openLiveWindow()}
    >
      {content}
    </button>
  );
}

/** Beside the symbol on an intraday chart. A daily chart says nothing here, as before. */
export function ChartLegendDataStatus({ tab }: { tab: ChartTabState | null | undefined }) {
  const status = useChartDataStatus(tab);
  if (!status || status.kind === 'endOfDay') return null;
  return (
    <span
      data-data-status={status.kind}
      style={{ ...legendTagStyle, color: TONES[status.kind] }}
      title={`${status.explanation} Newest bar: ${status.newest}.`}
    >
      {status.label}
    </span>
  );
}

const itemStyle: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 5,
  flexShrink: 0,
  padding: '1px 8px',
  borderRadius: 3,
  border: '1px solid transparent',
  background: 'transparent',
  lineHeight: '18px',
};

const buttonStyle: CSSProperties = {
  color: 'inherit',
  font: 'inherit',
  lineHeight: '18px',
  cursor: 'pointer',
};

const dotStyle: CSSProperties = { width: 6, height: 6, borderRadius: '50%', flexShrink: 0 };

const newestStyle: CSSProperties = {
  color: 'var(--text)',
  fontFamily: 'var(--font-mono)',
  fontSize: 'var(--chrome-font)',
  fontVariantNumeric: 'tabular-nums',
};

const legendTagStyle: CSSProperties = {
  flex: '0 0 auto',
  padding: '0 5px',
  border: '1px solid currentColor',
  borderRadius: 3,
  fontSize: 'var(--chrome-font)',
  fontWeight: 700,
  lineHeight: '14px',
  pointerEvents: 'auto',
  textShadow: 'none',
};
