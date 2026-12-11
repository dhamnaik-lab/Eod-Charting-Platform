import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { useBhavcopyStore, type LogEntry } from '../bhavcopyStore';
import {
  copyButtonStyle,
  emptyLogStyle,
  logAreaStyle,
  logCountStyle,
  logEntryErrorStyle,
  logEntryStyle,
  logEntryWarningStyle,
  logHeaderStyle,
  logTitleStyle,
  progressFillStyle,
  rightPanelStyle,
  statFailedValueStyle,
  statLabelStyle,
  statSkippedValueStyle,
  statStyle,
  statSuccessValueStyle,
  statValueStyle,
} from './BhavcopyDownloadWindow.styles';

type LogFilter = 'all' | LogEntry['level'];

function logLevelText(level: LogEntry['level'], message = '') {
  switch (level) {
    case 'incomplete':
      return 'INCOMPLETE';
    case 'success':
      return 'SUCCESS';
    case 'error':
      return 'ERROR';
    case 'warning':
      // A calendar skip and a genuine source miss both arrive as warnings, but
      // labelling a miss "SKIP" hides work that still needs attention.
      if (message.startsWith('No data available')) return 'NO DATA';
      if (message.startsWith('Exchange holiday') || message.startsWith('Weekend (')) return 'SKIP';
      return 'WARN';
    default:
      return 'INFO';
  }
}

function filterLabel(filter: LogFilter) {
  switch (filter) {
    case 'incomplete':
      return 'Incomplete';
    case 'success':
      return 'Success';
    case 'warning':
      return 'Skip / Warn';
    case 'error':
      return 'Fail';
    case 'info':
      return 'Info';
    default:
      return 'All';
  }
}

export function BhavcopyActivity({ active }: { active: boolean }) {
  const [logFilter, setLogFilter] = useState<LogFilter>('all');
  const [detailedLogs, setDetailedLogs] = useState(false);
  const [copySuccess, setCopySuccess] = useState(false);
  const [autoScroll, setAutoScroll] = useState(true);
  const logAreaRef = useRef<HTMLDivElement>(null);
  const logs = useBhavcopyStore((state) => state.logs);
  const activityLines = useBhavcopyStore((state) => state.activityLines);
  const totalLogEntries = useBhavcopyStore((state) => state.totalLogEntries);
  const activitySummary = useBhavcopyStore((state) => state.activitySummary);
  const runSummary = useBhavcopyStore((state) => state.runSummary);
  const downloadProgress = useBhavcopyStore((state) => state.downloadProgress);
  const normalSummary = activitySummary;
  const { skippedCount, successCount, failedCount, partialCount } = normalSummary ?? runSummary;
  const pendingCount = normalSummary?.pendingCount ?? 0;
  const existingCount = normalSummary?.existingCount ?? 0;
  const isDownloading = useBhavcopyStore((state) => state.activeBatch !== null);

  const visibleLogs = useMemo(() => {
    if (detailedLogs) return logs.filter((log) => !log.normalOnly);
    // Failed/legacy runs without a terminal report retain original diagnostics.
    if (!isDownloading && !activitySummary) return logs.filter((log) => !log.normalOnly);
    const normal = logs.filter((log) => !log.detailOnly);
    return [
      ...normal.filter((log) => !log.category),
      ...activityLines,
      ...normal.filter((log) => log.category === 'summary'),
      ...normal.filter((log) => log.category === 'durability'),
    ];
  }, [detailedLogs, isDownloading, activitySummary, activityLines, logs]);
  const filteredLogs = useMemo(() => {
    if (logFilter === 'all') return visibleLogs;
    return visibleLogs.filter((log) => log.level === logFilter || (logFilter === 'warning' && log.label === 'SKIP'));
  }, [logFilter, visibleLogs]);
  const logCountLabel = detailedLogs && totalLogEntries > logs.length
    ? `${filteredLogs.length} shown / ${totalLogEntries} recorded entries`
    : filteredLogs.length === visibleLogs.length ? `${visibleLogs.length} entries`
      : `${filteredLogs.length} shown / ${visibleLogs.length} entries`;

  useEffect(() => {
    if (!active || !autoScroll) return;
    const container = logAreaRef.current;
    if (!container) return;
    container.scrollTop = container.scrollHeight;
  }, [active, autoScroll, filteredLogs.length]);

  const copyLogToClipboard = () => {
    if (filteredLogs.length === 0) return;
    const logText = filteredLogs.map((log) => `[${log.time}] ${log.label ?? logLevelText(log.level, log.message)}: ${log.message}`).join('\n');
    navigator.clipboard.writeText(logText).then(() => {
      setCopySuccess(true);
      window.setTimeout(() => setCopySuccess(false), 2000);
    }).catch((error) => {
      console.error('Failed to copy:', error);
    });
  };

  return (
          <div style={rightPanelStyle}>
            <div style={logHeaderStyle}>
              <span style={logTitleStyle}>Activity Log</span>
              <div style={inlineLogHeaderActionsStyle}>
                <div style={compactProgressTrackStyle}>
                  <div style={{ ...progressFillStyle, width: `${downloadProgress.progress}%` }} />
                </div>
                <div style={statStyle}>
                  <span style={{ ...statValueStyle, ...(successCount > 0 ? statSuccessValueStyle : null) }}>{successCount}</span>
                  <span style={statLabelStyle}>Success</span>
                </div>
                <div style={statStyle}>
                  <span style={{ ...statValueStyle, ...(skippedCount > 0 ? statSkippedValueStyle : null) }}>{skippedCount}</span>
                  <span style={statLabelStyle}>Skip</span>
                </div>
                {normalSummary && existingCount > 0 && <div style={statStyle}><span style={statValueStyle}>{existingCount}</span><span style={statLabelStyle}>Existing</span></div>}
                {pendingCount > 0 && <div style={statStyle}><span style={statValueStyle}>{pendingCount}</span><span style={statLabelStyle}>Pending</span></div>}
                {partialCount > 0 && (
                  <div style={statStyle}>
                    <span style={{ ...statValueStyle, ...statSkippedValueStyle }}>{partialCount}</span>
                    <span style={statLabelStyle}>Incomplete</span>
                  </div>
                )}
                <div style={statStyle}>
                  <span style={{ ...statValueStyle, ...(failedCount > 0 ? statFailedValueStyle : null) }}>{failedCount}</span>
                  <span style={statLabelStyle}>Fail</span>
                </div>
                <span style={logCountStyle}>{logCountLabel}</span>
              </div>
            </div>

            <div style={inlineLogToolbarStyle}>
              <div style={filterGroupStyle}>
                {(['all', 'info', 'success', 'warning', 'incomplete', 'error'] as const).map((item) => (
                  <button
                    key={item}
                    type="button"
                    style={filterButtonStyle(logFilter === item)}
                    onClick={() => setLogFilter(item)}
                  >
                    {filterLabel(item)}
                  </button>
                ))}
              </div>
              <div style={logToolbarActionsStyle}>
                <label style={autoScrollLabelStyle}>
                  <input type="checkbox" checked={detailedLogs} onChange={(event) => setDetailedLogs(event.target.checked)} />
                  Detailed Logs
                </label>
                <label style={autoScrollLabelStyle}>
                  <input
                    type="checkbox"
                    checked={autoScroll}
                    onChange={(event) => setAutoScroll(event.target.checked)}
                  />
                  Auto-scroll
                </label>
                <button
                  type="button"
                  style={{ ...copyButtonStyle, opacity: filteredLogs.length === 0 ? 0.5 : 1 }}
                  onClick={copyLogToClipboard}
                  disabled={filteredLogs.length === 0}
                >
                  {copySuccess ? 'Copied' : 'Copy Log'}
                </button>
              </div>
            </div>

            <div ref={logAreaRef} style={logAreaStyle}>
              {filteredLogs.length === 0 ? (
                <div style={emptyLogStyle}>No log entries for {filterLabel(logFilter).toLowerCase()}.</div>
              ) : (
                filteredLogs.map((log, index) => (
                  <div
                    key={`${log.time}-${index}`}
                    style={{
                      ...logEntryStyle,
                      ...(log.level === 'error' ? logEntryErrorStyle : null),
                      ...(log.level === 'warning' || log.level === 'incomplete' ? logEntryWarningStyle : null),
                    }}
                  >
                    [{log.time}] {log.label ?? logLevelText(log.level, log.message)}: {log.message}
                  </div>
                ))
              )}
            </div>
          </div>
  );
}

const inlineLogHeaderActionsStyle: CSSProperties = {
  display: 'flex',
  gap: 8,
  alignItems: 'center',
  flexWrap: 'wrap',
  justifyContent: 'flex-end',
};

const compactProgressTrackStyle: CSSProperties = {
  width: 90,
  height: 4,
  backgroundColor: 'var(--bg)',
  borderRadius: 2,
  overflow: 'hidden',
};

const inlineLogToolbarStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: 10,
  marginBottom: 8,
  flexWrap: 'wrap',
};

const filterGroupStyle: CSSProperties = {
  display: 'flex',
  gap: 4,
  flexWrap: 'wrap',
};

const filterButtonStyle = (active: boolean): CSSProperties => ({
  height: 28,
  padding: '0 10px',
  border: `1px solid ${active ? 'var(--accent)' : 'var(--border2)'}`,
  borderRadius: 6,
  backgroundColor: active ? 'var(--accent-soft)' : 'var(--control-bg)',
  color: active ? 'var(--text)' : 'var(--text-dim)',
  fontSize: 11,
  cursor: 'pointer',
});

const logToolbarActionsStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 8,
  flexWrap: 'wrap',
};

const autoScrollLabelStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 6,
  color: 'var(--text-dim)',
  fontSize: 11,
};
