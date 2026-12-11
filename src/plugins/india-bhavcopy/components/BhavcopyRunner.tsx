import type { Dispatch, SetStateAction } from 'react';
import type { BatchDownloadConfig, DownloadMode } from '@/platform';
import {
  checkboxGroupStyle,
  checkboxLabelStyle,
  checkboxStyle,
  dateInputStyle,
  dateRangeStyle,
  inputGroupStyle,
  labelStyle,
  leftPanelStyle,
  modeHintStyle,
  modeRangeInfoStyle,
  modeSelectRowStyle,
  modeSelectStyle,
  sectionStyle,
  sectionTitleStyle,
  secondaryButtonStyle,
  workersHintStyle,
  workersInputStyle,
  workersStyle,
} from './BhavcopyDownloadWindow.styles';

interface BhavcopyRunnerProps {
  config: BatchDownloadConfig;
  isDownloading: boolean;
  handleExchangeToggle: (exchange: keyof BatchDownloadConfig['exchanges']) => void;
  handleWorkersChange: (workers: number) => void;
  handleModeChange: (mode: DownloadMode) => void;
  updateConfig: (updater: (previous: BatchDownloadConfig) => BatchDownloadConfig) => void;
  setConfig: Dispatch<SetStateAction<BatchDownloadConfig>>;
  openSettings: () => void;
}

export function BhavcopyRunner({
  config,
  isDownloading,
  handleExchangeToggle,
  handleWorkersChange,
  handleModeChange,
  updateConfig,
  setConfig,
  openSettings,
}: BhavcopyRunnerProps) {
  return (
    <>
          <div style={{ ...leftPanelStyle, width: 360, flex: '0 0 360px' }}>
          <div style={sectionStyle}>
            <div style={sectionTitleStyle}>Exchanges</div>
            <div style={checkboxGroupStyle}>
              <label style={checkboxLabelStyle}>
                <input
                  type="checkbox"
                  checked={config.exchanges.nse}
                  onChange={() => handleExchangeToggle('nse')}
                  disabled={isDownloading}
                  style={checkboxStyle}
                />
                NSE Equity
              </label>
              <label style={checkboxLabelStyle}>
                <input
                  type="checkbox"
                  checked={config.exchanges.bse}
                  onChange={() => handleExchangeToggle('bse')}
                  disabled={isDownloading}
                  style={checkboxStyle}
                />
                BSE Equity
              </label>
              <label style={checkboxLabelStyle}>
                <input
                  type="checkbox"
                  checked={config.exchanges.nseIndex}
                  onChange={() => handleExchangeToggle('nseIndex')}
                  disabled={isDownloading}
                  style={checkboxStyle}
                />
                NSE Indices
              </label>
              <label style={checkboxLabelStyle}>
                <input
                  type="checkbox"
                  checked={config.exchanges.bseIndex}
                  onChange={() => handleExchangeToggle('bseIndex')}
                  disabled={isDownloading}
                  style={checkboxStyle}
                />
                BSE Index
              </label>
            </div>
          </div>

          <div style={sectionStyle}>
            <div style={sectionTitleStyle}>Mode</div>
            {config.exchanges.nseIndex ? (
              <div style={modeHintStyle}>
                Daily archives first. For supported indices, historical fallback checks missing dates
                in ranges up to 366 days. See the download log for the supported list. Coverage
                varies by index and date. Existing prices are preserved.
              </div>
            ) : null}
            <div style={modeSelectRowStyle}>
              <select
                value={config.mode}
                onChange={(e) => handleModeChange(e.target.value as DownloadMode)}
                style={modeSelectStyle}
                disabled={isDownloading}
              >
                <option value="range">Date Range</option>
                <option value="update">Update</option>
                <option value="fullHistory">Full History</option>
              </select>
              <div style={modeHintStyle}>{getDownloadModeHint(config.mode)}</div>
            </div>
          </div>

          <div style={sectionStyle}>
            <div style={sectionTitleStyle}>Date Range</div>
            {config.mode === 'range' ? (
              <div style={dateRangeStyle}>
                <div style={inputGroupStyle}>
                  <label style={labelStyle}>Start</label>
                  <input
                    type="date"
                    value={config.startDate}
                    onChange={(e) => updateConfig((previous) => ({ ...previous, startDate: e.target.value }))}
                    style={dateInputStyle}
                    disabled={isDownloading}
                  />
                </div>
                <div style={inputGroupStyle}>
                  <label style={labelStyle}>End</label>
                  <input
                    type="date"
                    value={config.endDate}
                    onChange={(e) => updateConfig((previous) => ({ ...previous, endDate: e.target.value }))}
                    style={dateInputStyle}
                    disabled={isDownloading}
                  />
                </div>
              </div>
            ) : (
              <div style={modeRangeInfoStyle}>
                {config.mode === 'update'
                  ? 'Resolved automatically from the active database up to today.'
                  : 'Resolved automatically from exchange baseline dates up to today.'}
              </div>
            )}
          </div>

          <div style={sectionStyle}>
            <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={config.forceRedownload ?? false}
                onChange={(e) =>
                  setConfig((prev) => ({ ...prev, forceRedownload: e.target.checked }))
                }
                disabled={isDownloading || config.mode !== 'range'}
              />
              <span style={config.mode === 'range' ? undefined : { opacity: 0.6 }}>
                Re-download existing dates (repair)
                <span style={workersHintStyle}>
                  {config.mode === 'range'
                    ? ' — replaces stored bars with the source rows'
                    : ' — Date Range only'}
                </span>
              </span>
            </label>
          </div>

          <div style={sectionStyle}>
            <div style={sectionTitleStyle}>Workers</div>
            <div style={workersStyle}>
              <input
                type="number"
                min="1"
                max="10"
                value={config.workers}
                onChange={(e) => handleWorkersChange(Math.max(1, Math.min(10, parseInt(e.target.value) || 1)))}
                style={workersInputStyle}
                disabled={isDownloading}
              />
              <span style={workersHintStyle}>(1-10 parallel)</span>
            </div>
          </div>

          <div style={sectionStyle}>
            <button
              style={{ ...secondaryButtonStyle, width: '100%', fontSize: 12 }}
              onClick={openSettings}
              disabled={isDownloading}
            >
              Source URL Settings
            </button>
          </div>

          </div>
    </>
  );
}

export function getDownloadModeHint(mode: DownloadMode): string {
  switch (mode) {
    case 'update':
      return 'Starts after the latest imported date in the active database for each selected exchange.';
    case 'fullHistory':
      return 'Uses built-in exchange baseline dates. Older BSE Index dates may be skipped if archives are unavailable.';
    default:
      return 'Downloads only the selected manual date range.';
  }
}
