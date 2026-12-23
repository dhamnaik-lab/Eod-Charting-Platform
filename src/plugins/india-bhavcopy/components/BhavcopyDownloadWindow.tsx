import { useEffect, useState } from 'react';
import {
  getDesktopApi,
  type BatchDownloadConfig,
  type BhavcopySettings,
  type DownloadMode,
} from '@/platform';
import { useBhavcopyStore } from '@/plugins/india-bhavcopy/bhavcopyStore';
import { activitySummaryText } from '@/plugins/india-bhavcopy/bhavcopy/activityLog';
import { useChartStore } from '@/store/chartStore';
import type { PluginWindowComponentProps } from '@/plugins/types';
import { useUiStore } from '@/store/uiStore';
import { useWindowStore } from '@/store/windowStore';
import { FloatingWindow } from '@/components/FloatingWindow';
import { DialogFooter, DialogShell } from '@/components/common/DialogShell';
import {
  contentStyle,
  primaryButtonStyle,
  progressBarContainerStyle,
  progressBarFillStyle,
  resultsSummaryStyle,
  secondaryButtonStyle,
  statusBadgeErrorStyle,
  statusBadgeRunningStyle,
  statusBadgeStyle,
  statusBadgeSuccessStyle,
  statusDotStyle,
  tabButtonStyle,
  tabRowStyle,
  windowBodyStyle,
} from './BhavcopyDownloadWindow.styles';
import { BhavcopyActivity } from './BhavcopyActivity';
import { BhavcopyRunner, getDownloadModeHint } from './BhavcopyRunner';
import { OfficialHolidays } from './OfficialHolidays';
import { getErrorMessage } from './formatError';
import { BhavcopySourceSettingsDialog } from './BhavcopySourceSettingsDialog';
import { localDownloadDate } from '@/plugins/india-bhavcopy/bhavcopy/bseHistoryDownload';
import { beginDownloadRun, dismissDownloadRun, finishDownloadRun } from '@/plugins/india-bhavcopy/bhavcopy/downloadRunState';

type DownloadConfig = BatchDownloadConfig;
const BHAVCOPY_WINDOW_ID = 'bhavcopy-download';

function getDefaultDateRange() {
  const todayIso = localDownloadDate();
  return {
    startDate: todayIso,
    endDate: todayIso,
  };
}

function formatExchangeLabel(value: string): string {
  switch (value.toUpperCase()) {
    case 'NSE':
      return 'NSE';
    case 'BSE':
      return 'BSE';
    case 'NSEINDEX':
    case 'NSE_INDEX':
      return 'NSE Indices';
    case 'BSEINDEX':
    case 'BSE_INDEX':
      return 'BSE Index';
    default:
      return value
        .replace(/_/g, ' ')
        .replace(/([a-z])([A-Z])/g, '$1 $2')
        .replace(/\s+/g, ' ')
        .trim();
  }
}

function getDownloadModeLabel(mode: DownloadMode): string {
  switch (mode) {
    case 'update':
      return 'Update';
    case 'fullHistory':
      return 'Full History';
    default:
      return 'Date Range';
  }
}

export function BhavcopyDownloadWindow({ onClose }: PluginWindowComponentProps) {
  const activeBatch = useBhavcopyStore((state) => state.activeBatch);
  const batchOutcome = useBhavcopyStore((state) => state.batchOutcome);
  const isDownloading = activeBatch !== null;
  const requestingStop = activeBatch?.phase === 'stopQueued' || activeBatch?.phase === 'requestingStop';
  const stopping = activeBatch?.phase === 'stopping';
  const activitySummary = useBhavcopyStore((state) => state.activitySummary);
  const runSummary = useBhavcopyStore((state) => state.runSummary);
  const downloadProgress = useBhavcopyStore((state) => state.downloadProgress);
  const adjustedRefresh = useBhavcopyStore((state) => state.adjustedRefresh);
  const addLog = useBhavcopyStore((state) => state.addLog);
  const clearLogs = useBhavcopyStore((state) => state.clearLogs);
  const reportDownloadResult = useBhavcopyStore((state) => state.reportDownloadResult);

  const bhavcopyOpenRequestCount = useUiStore((state) => state.pluginWindows[BHAVCOPY_WINDOW_ID]?.openRequestCount ?? 0);
  const registerWindow = useWindowStore((state) => state.registerWindow);
  const openWindow = useWindowStore((state) => state.openWindow);
  const focusWindow = useWindowStore((state) => state.focusWindow);
  const closeWindowStore = useWindowStore((state) => state.closeWindow);

  const [config, setConfig] = useState<DownloadConfig>(() => {
    const dateRange = getDefaultDateRange();
    return {
      mode: 'range',
      exchanges: {
        nse: true,
        bse: false,
        nseIndex: false,
        bseIndex: false,
      },
      startDate: dateRange.startDate,
      endDate: dateRange.endDate,
      workers: 2,
      // Compatibility-only API field; new downloads never filter series.
      excludedSeries: [],
      nseEquityUrlOverride: null,
      nseIndexUrlOverride: null,
      bseEquityUrlOverride: null,
      bseIndexUrlOverride: null,
      // Repair-only: re-download and replace bars that already exist.
      forceRedownload: false,
    };
  });
  const [settingsLoaded, setSettingsLoaded] = useState(false);
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [activeTab, setActiveTab] = useState<'bhavcopy' | 'marketHoliday'>('bhavcopy');
  const api = getDesktopApi();

  useEffect(() => {
    registerWindow({
      id: BHAVCOPY_WINDOW_ID,
      title: 'NSE/BSE Bhavcopy Download',
      bounds: {
        x: 80,
        y: 60,
        width: 1220,
        height: 720,
      },
      minWidth: 860,
      minHeight: 520,
    });
  }, [registerWindow]);

  useEffect(() => {
    if (bhavcopyOpenRequestCount > 0) {
      openWindow(BHAVCOPY_WINDOW_ID);
      focusWindow(BHAVCOPY_WINDOW_ID);
    }
  }, [bhavcopyOpenRequestCount, openWindow, focusWindow]);

  useEffect(() => {
    if (!api || settingsLoaded) return;

    const loadSettings = async () => {
      try {
        const settings = await api.getBhavcopySettings();
        const dateRange = getDefaultDateRange();
        setConfig({
          mode: 'range',
          exchanges: settings.exchanges,
          startDate: dateRange.startDate,
          endDate: dateRange.endDate,
          workers: settings.workers,
          excludedSeries: settings.excludedSeries,
          nseEquityUrlOverride: settings.nseEquityUrlOverride,
          nseIndexUrlOverride: settings.nseIndexUrlOverride,
          bseEquityUrlOverride: settings.bseEquityUrlOverride,
          bseIndexUrlOverride: settings.bseIndexUrlOverride,
        });
      } catch (err) {
        console.error('Failed to load settings:', err);
      }
      setSettingsLoaded(true);
    };

    void loadSettings();
  }, [api, settingsLoaded]);

  const saveSettings = (settings: BhavcopySettings) => {
    if (!api) return;
    // AUD-C-06: the backend refuses the whole save when a URL override is not an
    // official https address; say so instead of losing the change silently.
    void api.saveBhavcopySettings(settings).catch((error: unknown) => {
      const reason = error instanceof Error ? error.message : String(error);
      useChartStore.getState().addToast(
        `Bhavcopy settings were not saved: ${reason}`,
        'error',
        'Settings not saved',
      );
    });
  };

  const savePersistedSettings = (nextConfig: DownloadConfig) => {
    saveSettings({
      exchanges: nextConfig.exchanges,
      workers: nextConfig.workers,
      excludedSeries: nextConfig.excludedSeries,
      nseEquityUrlOverride: nextConfig.nseEquityUrlOverride,
      nseIndexUrlOverride: nextConfig.nseIndexUrlOverride,
      bseEquityUrlOverride: nextConfig.bseEquityUrlOverride,
      bseIndexUrlOverride: nextConfig.bseIndexUrlOverride,
    });
  };

  const updateConfig = (
    updater: (previous: DownloadConfig) => DownloadConfig,
    options?: { persistSettings?: boolean },
  ) => {
    setConfig((previous) => {
      const nextConfig = updater(previous);
      if (options?.persistSettings) {
        savePersistedSettings(nextConfig);
      }
      return nextConfig;
    });
  };

  const handleExchangeToggle = (exchange: keyof DownloadConfig['exchanges']) => {
    updateConfig((previous) => ({
      ...previous,
      exchanges: {
        ...previous.exchanges,
        [exchange]: !previous.exchanges[exchange],
      },
    }), { persistSettings: true });
  };

  const handleWorkersChange = (value: number) => {
    updateConfig((previous) => ({
      ...previous,
      workers: value,
    }), { persistSettings: true });
  };

  const handleModeChange = (mode: DownloadMode) => {
    // Repair re-download is a Date Range capability only: every other mode
    // skips dates that are already imported, so the flag would be a no-op.
    updateConfig((previous) => ({
      ...previous,
      mode,
      forceRedownload: mode === 'range' ? previous.forceRedownload : false,
    }));
  };

  // All close/unmount paths dismiss only terminal status. The command and its
  // retained Bhavcopy logs continue to own an active run while this UI is hidden.
  useEffect(() => () => {
    const chart = useChartStore.getState();
    chart.setDownloadProgress(dismissDownloadRun(chart.downloadProgress));
  }, []);

  const windowIsOpen = useWindowStore((state) => state.windows[BHAVCOPY_WINDOW_ID]?.isOpen);
  useEffect(() => {
    if (windowIsOpen === false) {
      const chart = useChartStore.getState();
      chart.setDownloadProgress(dismissDownloadRun(chart.downloadProgress));
    }
  }, [windowIsOpen]);

  const handleDownload = async () => {
    if (!api) {
      addLog('error', 'Desktop API bridge not available');
      return;
    }
    const selectedExchanges = Object.entries(config.exchanges)
      .filter(([, enabled]) => enabled)
      .map(([exchange]) => exchange);
    const selectedExchangeLabels = selectedExchanges.map((exchange) => formatExchangeLabel(exchange));

    if (selectedExchanges.length === 0) {
      addLog('error', 'Please select at least one exchange');
      return;
    }

    if (config.mode === 'range') {
      if (!config.startDate || !config.endDate) {
        addLog('error', 'Please select a valid start and end date');
        return;
      }
      if (config.startDate > config.endDate) {
        addLog('error', 'Start date must be on or before end date');
        return;
      }
    }

    const runId = crypto.randomUUID();
    const batch = useBhavcopyStore.getState();
    if (!batch.startBatch(runId)) return;
    useChartStore.getState().setDownloadProgress(beginDownloadRun());
    addLog('info', `Mode: ${getDownloadModeLabel(config.mode)}`);
    addLog('info', `Starting download for: ${selectedExchangeLabels.join(', ')}`);
    if (config.mode === 'range') {
      addLog('info', `Date range: ${config.startDate} to ${config.endDate}`);
    } else {
      addLog('info', getDownloadModeHint(config.mode));
    }
    addLog('info', `Workers: ${config.workers}`);
    if (config.forceRedownload) {
      addLog('info', 'Repair mode: existing dates in range will be re-imported and their stored bars replaced.');
    }

    let failure: string | null = null;
    let cancelled = false;
    let toastSummary: string | null = null;
    try {
      const response = await api.runTrackedBhavcopyBatch({
        mode: config.mode,
        exchanges: config.exchanges,
        startDate: config.startDate,
        endDate: config.endDate,
        workers: config.workers,
        excludedSeries: config.excludedSeries,
        nseEquityUrlOverride: config.nseEquityUrlOverride,
        nseIndexUrlOverride: config.nseIndexUrlOverride,
        bseEquityUrlOverride: config.bseEquityUrlOverride,
        bseIndexUrlOverride: config.bseIndexUrlOverride,
        forceRedownload: config.forceRedownload ?? false,
      }, runId, () => batch.acknowledgeBatch(runId, api.cancelBhavcopyBatch));
      const { results: result } = response;
      cancelled = response.cancelled;
      // Deduplicate against the current run, including results delivered as events.
      result.forEach(reportDownloadResult);

      const rawSummary = batch.reconcileFinalResults(result);
      const displaySummary = response.activity ? batch.setActivityReport(response.activity) : null;
      const { successCount, skippedCount, partialCount, failedCount: failCount,
        totalRowsInserted: importedRows, calendarSkipCount } = rawSummary;
      const actualDisplayFailures = displaySummary?.failedCount ?? failCount;
      if (actualDisplayFailures > 0) failure = `${actualDisplayFailures} download jobs failed.`;
      toastSummary = `${successCount} success, ${skippedCount} skipped, ${partialCount} incomplete, ${failCount} failed; imported rows: ${importedRows}.`;
      if (response.activity) {
        const presented = new Set(response.activity.entries.map((entry) => `${entry.exchange}::${entry.tradeDate}`));
        const unrepresentedFailure = result.some((entry) => !entry.diagnostic && !entry.success
          && entry.outcome !== 'partialCoverage' && entry.outcome !== 'confirmedAbsent' && entry.outcome !== 'cancelled'
          && !presented.has(`${entry.exchange}::${entry.tradeDate}`));
        if (unrepresentedFailure && !failure) {
          failure = 'An outcome could not be presented; inspect Detailed Logs.';
          addLog('error', failure);
        }
      }
      if (!failure && result.some((entry) => entry.diagnostic && entry.exchange === 'BHAVCOPY' && !entry.success)) {
        failure = 'An import operation failed; inspect the recovery evidence and log.';
      }
      addLog(
        'info',
        `${displaySummary ? `Raw source results (prefiltered dates excluded)${cancelled ? ' — cancelled' : ''}` : cancelled ? 'Download cancelled' : 'Download complete'}: ${successCount} success, ${skippedCount} skipped, ${partialCount} incomplete, ${failCount} failed, ${calendarSkipCount} calendar skips, imported rows: ${importedRows}`,
        displaySummary ? { detailOnly: true, category: 'summary' } : { category: 'summary' },
      );
      if (displaySummary) {
        addLog('info', activitySummaryText(displaySummary, cancelled), { normalOnly: true, category: 'summary' });
        if (!cancelled && response.noNewQuotationWrites === true) {
          addLog('info', 'No new quotation writes in this download — no new checkpoint required', { category: 'durability' });
        }
      }
    } catch (error) {
      failure = getErrorMessage(error);
      addLog('error', failure);
    } finally {
      batch.finishBatch(runId, cancelled ? 'cancelled' : failure ? 'failed' : 'completed');
      const chart = useChartStore.getState();
      const visible = useUiStore.getState().pluginWindows[BHAVCOPY_WINDOW_ID]?.open
        && useWindowStore.getState().windows[BHAVCOPY_WINDOW_ID]?.isOpen;
      chart.setDownloadProgress(finishDownloadRun(chart.downloadProgress, failure, {
        visible: Boolean(visible),
        cancelled,
      }));
      chart.addToast(
        failure ?? toastSummary ?? 'Bhavcopy download finished.',
        cancelled ? 'warning' : failure ? 'error' : 'success',
        cancelled ? 'Bhavcopy download cancelled' : failure ? 'Bhavcopy download failed' : 'Bhavcopy download complete',
        { source: 'bhavcopy' },
      );
    }
  };
  const selectedExchangesCount = Object.values(config.exchanges).filter(Boolean).length;
  const normalSummary = activitySummary;
  const { skippedCount, successCount, failedCount, partialCount, totalRowsInserted, completedCount, calendarSkipCount } = normalSummary ?? runSummary;
  const pendingCount = normalSummary?.pendingCount ?? 0;
  const unresolvedCount = normalSummary?.unresolvedCount ?? 0;
  const existingCount = normalSummary?.existingCount ?? 0;
  const runStatus = stopping ? 'Stopping...' : requestingStop ? 'Requesting stop...'
    : isDownloading ? 'Running' : batchOutcome === 'cancelled' ? 'Cancelled'
    : batchOutcome === 'failed' ? 'Stopped With Errors' : batchOutcome === 'completed'
      ? (partialCount > 0 || pendingCount > 0 || unresolvedCount > 0 ? 'Completed With Unresolved Coverage' : 'Completed') : 'Idle';
  const handleClose = () => {
    // Closing the window stops a running download, the same as Request Stop.
    // The store ignores the call when no batch is active or a stop is already asked.
    if (api && useBhavcopyStore.getState().activeBatch) {
      void useBhavcopyStore.getState().requestBatchStop(api.cancelBhavcopyBatch);
    }
    const chart = useChartStore.getState();
    chart.setDownloadProgress(dismissDownloadRun(chart.downloadProgress));
    closeWindowStore(BHAVCOPY_WINDOW_ID);
    onClose();
  };

  return (
    <>
      <FloatingWindow id={BHAVCOPY_WINDOW_ID} onClose={handleClose}>
      <DialogShell
        scroll={false}
        footer={activeTab === 'bhavcopy' ? (
          <DialogFooter
            status={(
              <div style={{ ...resultsSummaryStyle, flexWrap: 'wrap', alignItems: 'center' }}>
                <div
                  style={{
                    ...statusBadgeStyle,
                    ...(isDownloading ? statusBadgeRunningStyle : batchOutcome === 'failed' || failedCount > 0
                      ? statusBadgeErrorStyle : batchOutcome === 'completed' ? statusBadgeSuccessStyle : null),
                  }}
                >
                  <span style={statusDotStyle} />
                  <span role="status">{runStatus}</span>
                </div>
                {isDownloading && downloadProgress.progress > 0 ? (
                  <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                    <div style={progressBarContainerStyle}>
                      <div style={{ ...progressBarFillStyle, width: `${downloadProgress.progress}%` }} />
                    </div>
                    <span style={{ color: 'var(--text-dim)', fontSize: 12 }}>{downloadProgress.progress}%</span>
                  </div>
                ) : completedCount > 0 || calendarSkipCount > 0 ? (
                  <>
                    <span style={{ color: 'var(--green-text)' }}>
                      Imported {successCount}
                      {partialCount > 0 ? ` (${partialCount} partial)` : ''}
                    </span>
                    <span style={{ color: 'var(--text-dim)' }}>Skipped {skippedCount}</span>
                    {normalSummary && existingCount > 0 && <span style={{ color: 'var(--text-dim)' }}>Existing {existingCount}</span>}
                    {pendingCount > 0 && <span style={{ color: 'var(--text-dim)' }}>Pending {pendingCount}</span>}
                    {unresolvedCount > 0 && <span style={{ color: 'var(--text-dim)' }}>Unresolved {unresolvedCount}</span>}
                    {calendarSkipCount > 0 && <span style={{ color: 'var(--text-dim)' }}>{normalSummary ? 'Of which calendar' : 'Calendar skips'} {calendarSkipCount}</span>}
                    <span style={{ color: 'var(--red-text)' }}>
                      Fail {failedCount}
                    </span>
                    <span style={{ color: 'var(--text-dim)' }}>
                      Rows: {totalRowsInserted}
                    </span>
                  </>
                ) : null}
                {!isDownloading && adjustedRefresh ? (
                  <span
                    aria-label="Adjusted price refresh"
                    style={{ flexBasis: '100%', color: adjustedRefresh.state === 'failed' ? 'var(--red-text)' : 'var(--text-dim)' }}
                  >
                    {adjustedRefresh.message}
                  </span>
                ) : null}
              </div>
            )}
            secondary={(
              <>
                <button
                  style={secondaryButtonStyle}
                  onClick={clearLogs}
                  disabled={isDownloading}
                >
                  Clear
                </button>
                {isDownloading && (
                  <button
                    style={secondaryButtonStyle}
                    onClick={() => api && void useBhavcopyStore.getState().requestBatchStop(api.cancelBhavcopyBatch)}
                    disabled={requestingStop || stopping}
                  >
                    Request Stop
                  </button>
                )}
              </>
            )}
            primary={(
              <button
                style={{
                  ...primaryButtonStyle,
                  opacity: isDownloading || selectedExchangesCount === 0 ? 0.5 : 1,
                  cursor: isDownloading || selectedExchangesCount === 0 ? 'not-allowed' : 'pointer',
                }}
                onClick={handleDownload}
                disabled={isDownloading || selectedExchangesCount === 0}
              >
                {isDownloading ? 'Downloading...' : 'Start Download'}
              </button>
            )}
          />
        ) : undefined}
      >
      <div style={windowBodyStyle}>
        <div style={tabRowStyle} role="tablist" aria-label="Bhavcopy window pages">
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'bhavcopy'}
            style={tabButtonStyle(activeTab === 'bhavcopy')}
            onClick={() => setActiveTab('bhavcopy')}
          >
            Bhavcopy
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'marketHoliday'}
            style={tabButtonStyle(activeTab === 'marketHoliday')}
            onClick={() => {
              if (activeTab === 'marketHoliday') return;
              // Deliberately no data load here: Refresh is the only trigger.
              setActiveTab('marketHoliday');
            }}
          >
            Market Holiday
          </button>
        </div>

        <OfficialHolidays active={activeTab === 'marketHoliday'} />
        <div style={activeTab === 'bhavcopy' ? contentStyle : { display: 'none' }}>
          <BhavcopyRunner
            config={config}
            isDownloading={isDownloading}
            handleExchangeToggle={handleExchangeToggle}
            handleWorkersChange={handleWorkersChange}
            handleModeChange={handleModeChange}
            updateConfig={updateConfig}
            setConfig={setConfig}
            openSettings={() => setIsSettingsOpen(true)}
          />
          <BhavcopyActivity active={activeTab === 'bhavcopy'} />
        </div>

        {isSettingsOpen && (
          <BhavcopySourceSettingsDialog
            initialSettings={config}
            onClose={() => setIsSettingsOpen(false)}
            onSave={(nextSettings) => {
              updateConfig(() => ({
                ...config,
                ...nextSettings
              }), { persistSettings: true });
              addLog('info', 'Source settings updated.');
            }}
          />
        )}
      </div>
      </DialogShell>
      </FloatingWindow>
    </>
  );
}
