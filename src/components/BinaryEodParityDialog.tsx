import {
  describeIncompleteAdjustedStore,
  formatAdjustedRefreshSummary,
  formatAdjustedSyncSummary,
} from './adjustedEodCoverage';
import { useState, useMemo, useEffect, useCallback } from 'react';
import {
  getDesktopApi,
  type AdjustedEodStatus,
  type AdjustedEodSyncReport,
  type DuplicateDateRepairReport,
  type ParityIssue,
  type ParityIssueType,
  type ValidationReport,
} from '@/platform';

/** Typed by the user before Apply rewrites any price file. */
export const DUPLICATE_REPAIR_CONFIRM_TEXT = 'REPAIR';
import { getActiveChartTab, useChartStore } from '@/store/chartStore';
import { useUiStore } from '@/store/uiStore';
import { useWindowStore } from '@/store/windowStore';
import { FloatingWindow } from '@/components/FloatingWindow';

export function BinaryEodParityDialog() {
  const api = getDesktopApi();
  const BINARY_PARITY_WINDOW_ID = 'binary-parity-audit';

  const snapshot = useChartStore((state) => state.snapshot);
  const activeInstrumentExchange = useChartStore(
    (state) => getActiveChartTab(state.chartTabs, state.activeChartTabId)?.instrument?.exchange ?? '',
  );
  const binaryEodParityOpen = useUiStore((state) => state.binaryEodParityOpen);
  const openRequestCount = useUiStore((state) => state.binaryEodParityOpenRequestCount);
  const closeBinaryEodParity = useUiStore((state) => state.closeBinaryEodParity);

  const registerWindow = useWindowStore((state) => state.registerWindow);
  const openWindow = useWindowStore((state) => state.openWindow);
  const focusWindow = useWindowStore((state) => state.focusWindow);
  const closeWindow = useWindowStore((state) => state.closeWindow);

  const [scope, setScope] = useState<'global' | 'exchange' | 'symbol'>('global');
  const [exchange, setExchange] = useState(() => activeInstrumentExchange.trim().toUpperCase());
  const [symbol, setSymbol] = useState('');
  const [report, setReport] = useState<ValidationReport | null>(null);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  const [repairReport, setRepairReport] = useState<DuplicateDateRepairReport | null>(null);
  const [repairConfirm, setRepairConfirm] = useState('');
  const [repairStatus, setRepairStatus] = useState('');
  const [canPreviewDuplicateRepair, setCanPreviewDuplicateRepair] = useState(false);
  const [adjustedStatus, setAdjustedStatus] = useState<AdjustedEodStatus | null>(null);
  const [adjustedSyncReport, setAdjustedSyncReport] = useState<AdjustedEodSyncReport | null>(null);
  const [adjustedStatusText, setAdjustedStatusText] = useState('');
  const [adjustedRefreshRunning, setAdjustedRefreshRunning] = useState(false);

  useEffect(() => {
    let active = true;
    void api?.getRuntimeCapabilities?.().then((capabilities) => {
      if (active) {
        setCanPreviewDuplicateRepair(capabilities.plugins.some((plugin) => plugin.id === 'india-ca')
          && !capabilities.degradedPlugins.includes('india-ca'));
      }
    }).catch(() => {
      if (active) setCanPreviewDuplicateRepair(false);
    });
    return () => { active = false; };
  }, [api]);

  useEffect(() => {
    if (!binaryEodParityOpen) {
      return;
    }
    const activeExch = activeInstrumentExchange.trim().toUpperCase();
    if (activeExch) {
      setExchange((current) => current.trim() ? current : activeExch);
      return;
    }
    if (typeof api?.listExchanges !== 'function') {
      return;
    }
    let active = true;
    void api.listExchanges()
      .then((exchanges) => {
        if (!active) return;
        const first = (exchanges ?? [])
          .map((item) => item.trim().toUpperCase())
          .find(Boolean) ?? '';
        if (first) {
          setExchange((current) => current.trim() ? current : first);
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [api, binaryEodParityOpen, activeInstrumentExchange, snapshot?.activeDatabasePath]);

  useEffect(() => {
    registerWindow({
      id: BINARY_PARITY_WINDOW_ID,
      title: 'Binary EOD Parity Audit',
      bounds: {
        x: 150,
        y: 80,
        width: 900,
        height: 600,
      },
      minWidth: 700,
      minHeight: 400,
    });
  }, [registerWindow]);

  useEffect(() => {
    if (binaryEodParityOpen) {
      openWindow(BINARY_PARITY_WINDOW_ID);
      focusWindow(BINARY_PARITY_WINDOW_ID);
    } else {
      closeWindow(BINARY_PARITY_WINDOW_ID);
    }
  }, [binaryEodParityOpen, openWindow, focusWindow, closeWindow]);

  useEffect(() => {
    if (binaryEodParityOpen && openRequestCount > 0) {
      openWindow(BINARY_PARITY_WINDOW_ID);
      focusWindow(BINARY_PARITY_WINDOW_ID);
    }
  }, [openRequestCount, binaryEodParityOpen, openWindow, focusWindow]);

  const handleClose = () => {
    closeWindow(BINARY_PARITY_WINDOW_ID);
    closeBinaryEodParity();
  };

  const runValidation = async () => {
    if (!api) {
      return;
    }
    setBusy(true);
    setStatus('Running parity validation...');
    setReport(null);
    try {
      const result = await api.validateBinaryParity({
        scope,
        exchange: scope !== 'global' ? exchange.trim().toUpperCase() : null,
        symbol: scope === 'symbol' ? symbol.trim().toUpperCase() : null,
        quickCheck: true,
      });
      setReport(result);
      setStatus(
        result.issuesFound === 0
          ? `Validated ${result.symbolsProcessed} symbols. No issues found.`
          : `Validation finished in ${result.durationMs}ms. Found ${result.issuesFound} issues across ${result.symbolsProcessed} symbols.`,
      );
    } catch (error) {
      setStatus(error instanceof Error ? error.message : 'Validation failed.');
    } finally {
      setBusy(false);
    }
  };

  const previewDuplicateRepair = async () => {
    if (!api) {
      return;
    }
    setBusy(true);
    setRepairConfirm('');
    setRepairStatus('Checking price files for dates stored more than once...');
    try {
      const result = await api.previewLegacyDuplicateDateRepair();
      setRepairReport(result);
      setRepairStatus(
        result.files.length === 0
          ? `Checked ${result.filesScanned} files. No dates are stored twice.`
          : `Preview: ${result.files.length} files, ${result.totalDuplicateDates} dates, ${result.totalRemovedRows} rows to remove. Nothing changed yet.`,
      );
    } catch (error) {
      setRepairStatus(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  };

  const applyDuplicateRepair = async () => {
    if (!api || !repairReport || repairReport.applied || repairReport.files.length === 0) {
      return;
    }
    if (repairConfirm.trim() !== DUPLICATE_REPAIR_CONFIRM_TEXT) {
      return;
    }
    setBusy(true);
    setRepairStatus('Repairing price files...');
    try {
      const result = await api.applyLegacyDuplicateDateRepair({
        expectedFiles: repairReport.files.length,
        expectedRemovedRows: repairReport.totalRemovedRows,
      });
      setRepairReport(result);
      setRepairConfirm('');
      setRepairStatus(
        `Repaired ${result.filesWritten} files; removed ${result.totalRemovedRows} rows; sidecar rows ${result.sidecarRowsPublished}.` +
          (result.warnings.length > 0 ? ` ${result.warnings.join(' ')}` : ''),
      );
    } catch (error) {
      setRepairStatus(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  };

  const copyRepairReportToClipboard = () => {
    if (!repairReport) {
      return;
    }
    void navigator.clipboard.writeText(JSON.stringify(repairReport, null, 2));
    setRepairStatus('Repair report JSON (with every removed row) copied to clipboard.');
  };

  const canApplyRepair =
    Boolean(repairReport) &&
    !repairReport?.applied &&
    (repairReport?.files.length ?? 0) > 0 &&
    repairConfirm.trim() === DUPLICATE_REPAIR_CONFIRM_TEXT;

  const copyReportToClipboard = () => {
    if (!report) {
      return;
    }
    void navigator.clipboard.writeText(JSON.stringify(report, null, 2));
    setStatus('Report JSON copied to clipboard.');
  };

  const visibleIssues = useMemo(() => {
    if (!report) {
      return [];
    }
    return report.issues.slice(0, 500); // Limit rendering for performance
  }, [report]);

  const issueCounts = useMemo(() => {
    if (!report) {
      return null;
    }
    const counts: Record<string, number> = {};
    for (const issue of report.issues) {
      counts[issue.issueType] = (counts[issue.issueType] || 0) + 1;
    }
    return counts;
  }, [report]);

  const hasDatabase = Boolean(snapshot?.activeDatabasePath);

  const loadAdjustedEodStatus = useCallback(async () => {
    if (!api || !hasDatabase) {
      return;
    }
    try {
      const next = await api.getAdjustedEodStatus();
      setAdjustedStatus(next);
    } catch (error) {
      setAdjustedStatusText(error instanceof Error ? error.message : String(error));
    }
  }, [api, hasDatabase]);

  useEffect(() => {
    if (binaryEodParityOpen && hasDatabase) {
      void loadAdjustedEodStatus();
    } else if (!hasDatabase) {
      setAdjustedStatus(null);
      setAdjustedSyncReport(null);
      setAdjustedStatusText('');
    }
  }, [binaryEodParityOpen, hasDatabase, snapshot?.activeDatabasePath, loadAdjustedEodStatus]);

  // The refresh after a daily update runs in the background and reports every
  // half second, so a window opened midway picks it up.
  useEffect(() => api?.onAdjustedEodRefresh?.((event) => {
    setAdjustedRefreshRunning(event.state === 'running');
    setAdjustedStatusText(event.message);
    if (event.state !== 'running') {
      void loadAdjustedEodStatus();
    }
  }), [api, loadAdjustedEodStatus]);

  const runAdjustedEodSync = async (rebuild: boolean) => {
    if (!api) {
      return;
    }
    setBusy(true);
    setAdjustedStatusText(rebuild ? 'Rebuilding Adjusted EOD store...' : 'Syncing Adjusted EOD store...');
    try {
      const syncResult = rebuild
        ? await api.rebuildAdjustedEodStore()
        : await api.syncAdjustedEodStore();
      setAdjustedSyncReport(syncResult);
      setAdjustedStatusText(
        formatAdjustedSyncSummary(syncResult, rebuild) +
          (syncResult.errors.length > 0 ? ` (${syncResult.errors.length} errors)` : ''),
      );
      await loadAdjustedEodStatus();
    } catch (error) {
      setAdjustedStatusText(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  };

  // CA-03B: retry failed refreshes only. No approval is read or repeated.
  const retryAdjustedEodRefresh = async () => {
    if (!api) {
      return;
    }
    setBusy(true);
    setAdjustedStatusText('Retrying Adjusted EOD refresh...');
    try {
      const refreshResult = await api.retryAdjustedEodRefresh(null);
      setAdjustedStatusText(formatAdjustedRefreshSummary(refreshResult));
      await loadAdjustedEodStatus();
    } catch (error) {
      setAdjustedStatusText(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  };

  const formatAdjustedSizeMb = (bytes: number) => `${(bytes / (1024 * 1024)).toFixed(2)} MB`;

  if (!binaryEodParityOpen) {
    return null;
  }

  return (
    <FloatingWindow id={BINARY_PARITY_WINDOW_ID} onClose={handleClose}>
      <div style={modalBodyStyle}>
          <div style={auditControlsStyle}>
            <div style={utilityFormGridStyle}>
              <div style={utilityFieldLabelStyle}>Scope:</div>
              <select
                value={scope}
                onChange={(e) => setScope(e.target.value as 'global' | 'exchange' | 'symbol')}
                style={utilityInputStyle}
                disabled={busy}
              >
                <option value="global">Global (All Symbols)</option>
                <option value="exchange">Exchange</option>
                <option value="symbol">Single Symbol</option>
              </select>

              {scope !== 'global' ? (
                <>
                  <div style={utilityFieldLabelStyle}>Exchange:</div>
                  <input
                    value={exchange}
                    onChange={(e) => setExchange(e.target.value)}
                    style={utilityInputStyle}
                    placeholder="Exchange"
                    disabled={busy}
                  />
                </>
              ) : null}

              {scope === 'symbol' ? (
                <>
                  <div style={utilityFieldLabelStyle}>Symbol:</div>
                  <input
                    value={symbol}
                    onChange={(e) => setSymbol(e.target.value)}
                    style={utilityInputStyle}
                    placeholder="Symbol (e.g. AAPL, BTCUSD, RELIANCE)"
                    disabled={busy}
                  />
                </>
              ) : null}
            </div>

            <div style={actionRowStyle}>
              <button
                type="button"
                style={primaryButtonStyle}
                onClick={() => void runValidation()}
                disabled={busy || !hasDatabase}
              >
                {busy ? 'Running...' : 'Run Validation'}
              </button>
              {report ? (
                <button type="button" style={modalButtonStyle} onClick={copyReportToClipboard}>
                  Copy JSON
                </button>
              ) : null}
            </div>
          </div>

          <div style={utilityStatusStyle}>{status || 'Select scope and run validation to check SQLite vs Binary parity.'}</div>

          {canPreviewDuplicateRepair ? <div style={repairPanelStyle} aria-label="Legacy duplicate dates">
            <div style={repairTitleStyle}>Legacy duplicate dates</div>
            <div style={repairHelpStyle}>
              Preview lists price files that store a date more than once. Apply keeps one row per date
              (the row that continues the previous close) and rewrites each file whole. Back up the
              database first.
            </div>
            <div style={actionRowStyle}>
              <button
                type="button"
                style={modalButtonStyle}
                onClick={() => void previewDuplicateRepair()}
                disabled={busy || !hasDatabase}
              >
                Preview repair
              </button>
              <input
                value={repairConfirm}
                onChange={(e) => setRepairConfirm(e.target.value)}
                style={{ ...utilityInputStyle, width: 160 }}
                placeholder={`Type ${DUPLICATE_REPAIR_CONFIRM_TEXT}`}
                aria-label="Type REPAIR to confirm"
                disabled={busy || !repairReport || repairReport.applied || repairReport.files.length === 0}
              />
              <button
                type="button"
                style={primaryButtonStyle}
                onClick={() => void applyDuplicateRepair()}
                disabled={busy || !canApplyRepair}
              >
                Apply repair
              </button>
              {repairReport ? (
                <button type="button" style={modalButtonStyle} onClick={copyRepairReportToClipboard}>
                  Copy repair JSON
                </button>
              ) : null}
            </div>
            {repairStatus ? <div style={utilityStatusStyle}>{repairStatus}</div> : null}
            {repairReport && repairReport.files.length > 0 ? (
              <div style={repairListStyle}>
                {repairReport.files.slice(0, 200).map((file) => (
                  <div key={`${file.exchange}:${file.symbol}`} style={repairRowStyle}>
                    <span style={{ fontWeight: 600 }}>{file.exchange}:{file.symbol}</span>
                    <span>{file.duplicateDates} dates</span>
                    <span>-{file.removedRows} rows</span>
                    <span>
                      {file.recordsBefore} → {file.recordsAfter}
                    </span>
                  </div>
                ))}
              </div>
            ) : null}
          </div> : null}

          <div style={repairPanelStyle} aria-label="Adjusted EOD Store">
            <div style={repairTitleStyle}>Adjusted EOD Store (eod_adjusted/)</div>
            <div style={repairHelpStyle}>
              Derived pre-adjusted binary mirror ({adjustedStatus?.basisLabel ?? 'Split + Bonus + Demerger + Rights'})
              built from immutable raw eod_data/ and approved SQLite Corporate Actions for external
              research/backtesting and fast adjusted reads.
            </div>
            <div style={actionRowStyle}>
              <button
                type="button"
                style={modalButtonStyle}
                onClick={() => void loadAdjustedEodStatus()}
                disabled={busy || !hasDatabase}
              >
                Refresh status
              </button>
              <button
                type="button"
                style={primaryButtonStyle}
                onClick={() => void runAdjustedEodSync(false)}
                disabled={busy || adjustedRefreshRunning || !hasDatabase}
              >
                Sync Stale / Missing
              </button>
              <button
                type="button"
                style={modalButtonStyle}
                onClick={() => void runAdjustedEodSync(true)}
                disabled={busy || adjustedRefreshRunning || !hasDatabase}
              >
                Full Rebuild
              </button>
            </div>
            {adjustedStatus ? (
              <div style={summaryPanelStyle}>
                <div style={summaryItemStyle}>
                  <span style={summaryLabelStyle}>Instruments:</span>
                  <span style={summaryValueStyle}>{adjustedStatus.totalInstruments}</span>
                </div>
                <div style={summaryItemStyle}>
                  <span style={summaryLabelStyle}>Synced:</span>
                  <span style={{ ...summaryValueStyle, color: 'var(--green)' }}>
                    {adjustedStatus.syncedCount}
                  </span>
                </div>
                <div style={summaryItemStyle}>
                  <span style={summaryLabelStyle}>Stale:</span>
                  <span
                    style={{
                      ...summaryValueStyle,
                      color: adjustedStatus.staleCount > 0 ? 'var(--yellow-text, #b45309)' : 'var(--text)',
                    }}
                  >
                    {adjustedStatus.staleCount}
                  </span>
                </div>
                <div style={summaryItemStyle}>
                  <span style={summaryLabelStyle}>Missing:</span>
                  <span style={summaryValueStyle}>{adjustedStatus.missingCount}</span>
                </div>
                <div style={summaryItemStyle}>
                  <span style={summaryLabelStyle}>Orphans:</span>
                  <span style={summaryValueStyle}>{adjustedStatus.orphanCount}</span>
                </div>
                <div style={summaryItemStyle}>
                  <span style={summaryLabelStyle}>Size:</span>
                  <span style={summaryValueStyle}>{formatAdjustedSizeMb(adjustedStatus.totalBytes)}</span>
                </div>
              </div>
            ) : null}
            {adjustedStatus && describeIncompleteAdjustedStore(adjustedStatus) ? (
              <div style={utilityStatusStyle} role="status" aria-label="Adjusted coverage incomplete">
                {describeIncompleteAdjustedStore(adjustedStatus)}
                {(adjustedStatus.pendingRefresh?.length ?? 0) > 0 ? (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void retryAdjustedEodRefresh()}
                    style={{ marginLeft: 8 }}
                  >
                    Retry refresh
                  </button>
                ) : null}
              </div>
            ) : null}
            {adjustedStatusText ? <div style={utilityStatusStyle}>{adjustedStatusText}</div> : null}
            {adjustedSyncReport && adjustedSyncReport.errors.length > 0 ? (
              <div style={repairListStyle}>
                {adjustedSyncReport.errors.slice(0, 50).map((err, index) => (
                  <div key={`adj-err-${index}`} style={{ padding: '4px 10px', fontSize: 12, color: 'var(--red)' }}>
                    {err}
                  </div>
                ))}
              </div>
            ) : null}
          </div>

          {report ? (
            <div style={reportContainerStyle}>
              <div style={summaryPanelStyle}>
                <div style={summaryItemStyle}>
                  <span style={summaryLabelStyle}>Symbols Checked:</span>
                  <span style={summaryValueStyle}>{report.symbolsProcessed}</span>
                </div>
                <div style={summaryItemStyle}>
                  <span style={summaryLabelStyle}>Issues Found:</span>
                  <span style={{ ...summaryValueStyle, color: report.issuesFound > 0 ? 'var(--red)' : 'var(--green)' }}>
                    {report.issuesFound}
                  </span>
                </div>
                {issueCounts && Object.keys(issueCounts).length > 0 ? (
                  <div style={issueBreakdownStyle}>
                    {Object.entries(issueCounts).map(([type, count]) => (
                      <div key={type} style={breakdownTagStyle}>
                        {type}: {count}
                      </div>
                    ))}
                  </div>
                ) : null}
              </div>

              {report.issues.length > 0 ? (
                <div style={tableFrameStyle}>
                  <div style={tableHeaderStyle}>
                    <span>Exch</span>
                    <span>Symbol</span>
                    <span>Issue</span>
                    <span>SQL Count</span>
                    <span>Bin Count</span>
                    <span>SQL Range</span>
                    <span>Bin Range</span>
                  </div>
                  <div style={tableBodyStyle}>
                    {visibleIssues.map((issue: ParityIssue, idx: number) => (
                      <div key={`${issue.exchange}:${issue.symbol}:${idx}`} style={tableRowStyle}>
                        <span>{issue.exchange}</span>
                        <span style={{ fontWeight: 600 }}>{issue.symbol}</span>
                        <span style={issueTypeStyle(issue.issueType)}>{issue.issueType}</span>
                        <span>{issue.sqliteCount}</span>
                        <span>{issue.binaryCount}</span>
                        <span style={dateRangeStyle}>{formatRange(issue.sqliteFirstDate, issue.sqliteLastDate)}</span>
                        <span style={dateRangeStyle}>{formatRange(issue.binaryFirstDate, issue.binaryLastDate)}</span>
                      </div>
                    ))}
                    {report.issues.length > 500 ? (
                      <div style={truncatedMessageStyle}>... and {report.issues.length - 500} more issues (truncated for display)</div>
                    ) : null}
                  </div>
                </div>
              ) : null}
            </div>
          ) : null}
        </div>
    </FloatingWindow>
  );
}

function formatRange(start: string | null | undefined, end: string | null | undefined): string {
  if (!start && !end) return '-';
  return `${start?.slice(2) || '?'}..${end?.slice(2) || '?'}`;
}

function issueTypeStyle(type: ParityIssueType): React.CSSProperties {
  switch (type) {
    case 'BINARY_MISSING':
      return { color: 'var(--yellow-text)' };
    case 'FILE_CORRUPT':
      return { color: 'var(--red-text)', fontWeight: 700 };
    case 'COUNT_MISMATCH':
    case 'DATE_RANGE_MISMATCH':
      return { color: 'var(--red-text)' };
    default:
      return {};
  }
}

const modalBodyStyle: React.CSSProperties = {
  padding: 16,
  minHeight: 0,
  display: 'flex',
  flexDirection: 'column',
  gap: 12,
  flex: 1,
};

const auditControlsStyle: React.CSSProperties = {
  display: 'flex',
  justifyContent: 'space-between',
  alignItems: 'flex-start',
  gap: 20,
};

const utilityFormGridStyle: React.CSSProperties = {
  display: 'grid',
  gridTemplateColumns: '80px 200px',
  gap: '8px 12px',
  alignItems: 'center',
};

const utilityFieldLabelStyle: React.CSSProperties = {
  color: 'var(--text)',
  fontSize: 13,
};

const utilityInputStyle: React.CSSProperties = {
  height: 30,
  border: '1px solid var(--border2)',
  borderRadius: 4,
  background: 'var(--control-bg)',
  color: 'var(--text)',
  padding: '0 10px',
  fontSize: 13,
};

const actionRowStyle: React.CSSProperties = {
  display: 'flex',
  gap: 8,
};

const modalButtonStyle: React.CSSProperties = {
  height: 34,
  minWidth: 92,
  border: '1px solid var(--border2)',
  borderRadius: 4,
  background: 'var(--control-bg)',
  color: 'var(--text)',
  cursor: 'pointer',
  fontSize: 14,
};

const primaryButtonStyle: React.CSSProperties = {
  ...modalButtonStyle,
  borderColor: 'var(--accent)',
  background: 'var(--accent)',
  color: 'var(--accent-contrast)',
  fontWeight: 600,
};

const utilityStatusStyle: React.CSSProperties = {
  minHeight: 34,
  padding: '8px 12px',
  border: '1px solid var(--border)',
  background: 'var(--control-bg)',
  color: 'var(--text-dim)',
  fontSize: 12,
  borderRadius: 4,
};

const reportContainerStyle: React.CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 12,
  flex: 1,
  minHeight: 0,
};

const summaryPanelStyle: React.CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 24,
  padding: '10px 16px',
  background: 'var(--bg3)',
  borderRadius: 6,
  border: '1px solid var(--border)',
};

const summaryItemStyle: React.CSSProperties = {
  display: 'flex',
  gap: 8,
  fontSize: 13,
};

const summaryLabelStyle: React.CSSProperties = {
  color: 'var(--text-dim)',
};

const summaryValueStyle: React.CSSProperties = {
  color: 'var(--text)',
  fontWeight: 600,
};

const issueBreakdownStyle: React.CSSProperties = {
  display: 'flex',
  gap: 8,
  flexWrap: 'wrap',
};

const breakdownTagStyle: React.CSSProperties = {
  fontSize: 11,
  padding: '2px 8px',
  background: 'var(--control-bg)',
  borderRadius: 4,
  color: 'var(--text-dim)',
  border: '1px solid var(--border)',
};

const tableFrameStyle: React.CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  minHeight: 0,
  flex: 1,
  border: '1px solid var(--border)',
  background: 'var(--bg)',
  borderRadius: 4,
};

const tableHeaderStyle: React.CSSProperties = {
  display: 'grid',
  gridTemplateColumns: '60px 120px 180px 80px 80px 1fr 1fr',
  gap: 8,
  alignItems: 'center',
  minHeight: 34,
  padding: '0 12px',
  borderBottom: '1px solid var(--border)',
  color: 'var(--text-dim)',
  fontSize: 11,
  textTransform: 'uppercase',
  letterSpacing: '0.04em',
  fontWeight: 700,
};

const tableBodyStyle: React.CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  minHeight: 0,
  overflowY: 'auto',
  flex: 1,
};

const tableRowStyle: React.CSSProperties = {
  display: 'grid',
  gridTemplateColumns: '60px 120px 180px 80px 80px 1fr 1fr',
  gap: 8,
  alignItems: 'center',
  minHeight: 32,
  padding: '0 12px',
  borderBottom: '1px solid var(--border)',
  color: 'var(--text)',
  fontSize: 12,
};

const dateRangeStyle: React.CSSProperties = {
  fontSize: 11,
  color: 'var(--text-dim)',
  fontFamily: 'monospace',
};

const repairPanelStyle: React.CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 8,
  padding: '10px 12px',
  border: '1px solid var(--border)',
  borderRadius: 6,
  background: 'var(--bg3)',
  color: 'var(--text)',
};

const repairTitleStyle: React.CSSProperties = {
  fontSize: 13,
  fontWeight: 700,
  color: 'var(--text)',
};

const repairHelpStyle: React.CSSProperties = {
  fontSize: 12,
  color: 'var(--text-dim)',
};

const repairListStyle: React.CSSProperties = {
  maxHeight: 160,
  overflowY: 'auto',
  border: '1px solid var(--border)',
  borderRadius: 4,
  background: 'var(--bg)',
};

const repairRowStyle: React.CSSProperties = {
  display: 'grid',
  gridTemplateColumns: '200px 100px 100px 1fr',
  gap: 8,
  padding: '4px 10px',
  fontSize: 12,
  color: 'var(--text)',
  borderBottom: '1px solid var(--border)',
};

const truncatedMessageStyle: React.CSSProperties = {
  padding: 12,
  textAlign: 'center',
  color: 'var(--text-dim)',
  fontSize: 12,
  fontStyle: 'italic',
};
