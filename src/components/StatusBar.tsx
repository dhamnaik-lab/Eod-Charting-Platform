import { useEffect, useState } from 'react';
import { getActiveChartTab, useChartStore } from '@/store/chartStore';
import { countVisibleBars } from '@/engine/ScaleManager';
import { formatVisibleDateRange } from '@/features/charts/chartScrollbarModel';
import { formatTimeForExchange } from '@/plugins/exchangeProfiles';
import { NotificationCenterButton } from './NotificationCenterButton';
import { DrawingToolStatusChip } from './DrawingToolStatusChip';
import { StatusBarDataStatus } from './ChartDataStatusTag';
import { DataSourceStatus } from '@/features/dataSource/DataSourceStatus';
import { databaseNameOf } from '@/features/dataSource/dataSourceTexts';

export function StatusBar() {
  const snapshot = useChartStore((state) => state.snapshot);
  const activeTab = useChartStore((state) => getActiveChartTab(state.chartTabs, state.activeChartTabId));
  const isDatabaseTransitioning = useChartStore((state) => state.isDatabaseTransitioning);
  const databaseTransitionMessage = useChartStore((state) => state.databaseTransitionMessage);
  const importProgress = useChartStore((state) => state.importProgress);
  const downloadProgress = useChartStore((state) => state.downloadProgress);
  const workspaceAutosaveError = useChartStore((state) => state.workspaceAutosaveError);
  const visibleBarCount = activeTab ? countVisibleBars(activeTab.viewport, activeTab.displayBars.length) : 0;
  const visibleDateRangeLabel = activeTab
    ? formatVisibleDateRange(activeTab.displayBars, activeTab.viewport, visibleBarCount)
    : null;

  const dbName = isDatabaseTransitioning
    ? (databaseTransitionMessage ?? 'Opening DB...')
    : !snapshot?.activeDatabasePath
      ? snapshot?.dbStats?.dbName ?? 'No DB'
      // The name of the folder, as everywhere: the name inside a database is the same in a copy.
      : snapshot.dbStats ? databaseNameOf(snapshot.activeDatabasePath) : 'Loading DB...';

  const dbStatusColor = isDatabaseTransitioning
    ? 'var(--yellow-text)'
    : snapshot?.dbStats?.dbName
      ? 'var(--green)'
      : 'var(--text-mute)';

  return (
    <div style={statusBarStyle}>
      <span className="eod-status-item" style={badgeStyle}>
        <span style={{ ...dotStyle, background: dbStatusColor }} />
        <span style={{ fontWeight: 600, color: 'var(--text)' }}>{dbName}</span>
      </span>

      <DataSourceStatus />

      <span
        className="eod-status-item"
        style={{ ...badgeStyle, minWidth: 0, overflow: 'hidden' }}
        title="Dates of the daily prices in this database"
      >
        <span style={{ color: 'var(--text-dim)', fontSize: 'var(--chrome-font)' }}>Range</span>
        <span style={{ fontFamily: 'var(--font-mono)', color: 'var(--text)', fontSize: 'var(--chrome-font)' }}>
          {snapshot?.dbStats?.dateFrom ?? '-'} – {snapshot?.dbStats?.dateTo ?? '-'}
        </span>
      </span>

      {importProgress.running ? (
        <span style={progressBadgeStyle}>
          Import {importProgress.progress}% {importProgress.message}
        </span>
      ) : null}

      {downloadProgress.running ? (
        <span style={progressBadgeStyle}>
          Download {downloadProgress.progress}%
        </span>
      ) : null}

      {downloadProgress.error ? (
        <span style={errorBadgeStyle}>
          Download Error: {downloadProgress.error}
        </span>
      ) : null}

      {workspaceAutosaveError ? (
        <span style={errorBadgeStyle} role="status" title={workspaceAutosaveError}>
          Workspace save failed — retrying
        </span>
      ) : null}

      <DrawingToolStatusChip />

      <div style={{ marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: 2 }}>
        {activeTab?.instrument ? (
          <span className="eod-status-item" style={badgeStyle}>
            <span style={exchangeTagStyle}>{activeTab.instrument.exchange}</span>
            <span style={{ fontWeight: 600, color: 'var(--text)', fontFamily: 'var(--font-mono)' }}>
              {activeTab.instrument.symbol}
            </span>
          </span>
        ) : (
          <span className="eod-status-item" style={badgeStyle}>
            <span style={{ color: 'var(--text-dim)' }}>No Symbol</span>
          </span>
        )}

        <StatusBarDataStatus tab={activeTab} />

        <span className="eod-status-item" style={badgeStyle}>
          <span style={{ fontFamily: 'var(--font-mono)', fontVariantNumeric: 'tabular-nums', color: 'var(--text)' }}>
            {visibleBarCount}
          </span>
          <span style={{ color: 'var(--text-dim)', fontSize: 'var(--chrome-font)' }}>{visibleBarCount === 1 ? 'bar' : 'bars'}</span>
        </span>

        {visibleDateRangeLabel ? (
          <span className="eod-status-item" style={badgeStyle} title="Visible chart date range">
            <span style={{ fontFamily: 'var(--font-mono)', fontVariantNumeric: 'tabular-nums', color: 'var(--text)', fontSize: 'var(--chrome-font)' }}>
              {visibleDateRangeLabel}
            </span>
          </span>
        ) : null}

        <ExchangeClock exchange={activeTab?.instrument?.exchange} />
        <NotificationCenterButton />
      </div>
    </div>
  );
}

function ExchangeClock({ exchange }: { exchange: string | null | undefined }) {
  const [clock, setClock] = useState(() => new Date());
  useEffect(() => {
    const timer = window.setInterval(() => setClock(new Date()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  const { timeText, timezoneLabel } = formatTimeForExchange(clock, exchange ?? null);

  return (
    <span className="eod-status-item" style={badgeStyle}>
      <span style={{ fontFamily: 'var(--font-mono)', color: 'var(--text)' }}>
        {timeText}
      </span>
      <span style={{ fontSize: 'var(--chrome-font)', color: 'var(--text-mute)', fontWeight: 600 }}>
        {timezoneLabel}
      </span>
    </span>
  );
}

const statusBarStyle: React.CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 2,
  height: 'var(--control-h)',
  padding: '0 8px',
  borderTop: '1px solid var(--border)',
  background: 'var(--bg2)',
  color: 'var(--text-dim)',
  fontSize: 'var(--chrome-font)',
  overflow: 'hidden',
  whiteSpace: 'nowrap',
};

const badgeStyle: React.CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 5,
  padding: '1px 8px',
  borderRadius: 3,
  border: '1px solid transparent',
  background: 'transparent',
  lineHeight: '18px',
};

const dotStyle: React.CSSProperties = {
  width: 6,
  height: 6,
  borderRadius: '50%',
  flexShrink: 0,
};

const exchangeTagStyle: React.CSSProperties = {
  padding: '0 3px',
  borderRadius: 2,
  background: 'var(--accent-soft)',
  color: 'var(--accent-text)',
  fontSize: 'var(--chrome-font)',
  fontWeight: 700,
  lineHeight: '14px',
};

const progressBadgeStyle: React.CSSProperties = {
  ...badgeStyle,
  borderColor: 'var(--accent)',
  background: 'var(--accent-faint)',
  color: 'var(--accent-text)',
  fontSize: 'var(--chrome-font)',
};

const errorBadgeStyle: React.CSSProperties = {
  ...badgeStyle,
  borderColor: 'var(--red)',
  background: 'rgba(239, 68, 68, 0.1)',
  color: 'var(--red-text)',
  fontSize: 'var(--chrome-font)',
};
