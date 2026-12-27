// The Live window (UX-09): everything about a running feed in one place.
//
// Shows how the feed stands, starts and stops it, opens its symbols on charts
// and starts the live scan. A broker is chosen and connected in Database
// Settings. Nothing runs until a button is pressed.

import { useEffect, useState, type CSSProperties } from 'react';
import { FloatingWindow } from '@/components/FloatingWindow';
import {
  buttonsStyle,
  buttonStyle,
  errorStyle,
  hintStyle,
  rowStyle,
  sectionLabelStyle,
  sectionStyle,
} from '@/components/intradaySectionStyles';
import { LiveFeedSection } from '@/components/LiveFeedSection';
import { isIntradayChartTimeframe } from '@/engine/chartTimeframeKind';
import { readAppSettings } from '@/features/app/appSettingsService';
import { instrumentKeyOf, openInstrumentInNewTab } from '@/features/charts/openInNewTab';
import { useRunningFeedStore, type RunningFeed } from '@/features/intraday/liveFeedStore';
import { intradayScanInput, normalizeIntradayScanSettings } from '@/features/scanner/intradayScan';
import {
  connectIntradayScans,
  liveStatusText,
  startLiveScan,
  stopLiveScan,
  useIntradayScanStore,
  type IntradayScanStore,
} from '@/features/scanner/intradayScanStore';
import { ownIntradayRules } from '@/features/scanner/ownSignalRules';
import { openChartIndicators } from '@/features/signals/signalIndicators';
import { getDesktopApi, type InstrumentKey } from '@/platform';
import { getActiveChartTab, useChartStore } from '@/store/chartStore';
import { useUiStore } from '@/store/uiStore';
import { useWindowStore } from '@/store/windowStore';

export const LIVE_WINDOW_ID = 'live-feed';

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function LiveWindow() {
  const dialog = useUiStore((state) => state.liveWindow);
  const closeDialog = useUiStore((state) => state.closeLiveWindow);
  const openIntradaySettings = useUiStore((state) => state.openIntradaySettingsDialog);
  const openDatabaseSettings = useUiStore((state) => state.openDatabaseSettingsDialog);
  const openScanner = useUiStore((state) => state.openScannerWindow);
  const registerWindow = useWindowStore((state) => state.registerWindow);
  const openWindow = useWindowStore((state) => state.openWindow);
  const focusWindow = useWindowStore((state) => state.focusWindow);
  const closeWindow = useWindowStore((state) => state.closeWindow);
  const feed = useRunningFeedStore((state) => state.feed);
  const scan = useIntradayScanStore();
  const chartInstrument = useChartStore(
    (state) => getActiveChartTab(state.chartTabs, state.activeChartTabId)?.instrument ?? null,
  );
  const [message, setMessage] = useState<string | null>(null);
  const api = getDesktopApi();

  useEffect(() => {
    registerWindow({
      id: LIVE_WINDOW_ID,
      title: 'Live Feed and Replay',
      bounds: { x: 220, y: 90, width: 600, height: 640 },
      minWidth: 440,
      minHeight: 360,
    });
  }, [registerWindow]);

  useEffect(() => {
    if (dialog.open && dialog.openRequestCount > 0) {
      openWindow(LIVE_WINDOW_ID);
      focusWindow(LIVE_WINDOW_ID);
      setMessage(null);
    }
  }, [dialog.open, dialog.openRequestCount, openWindow, focusWindow]);

  useEffect(() => {
    if (api && dialog.open) connectIntradayScans(api);
  }, [api, dialog.open]);

  const openChart = (instrument: InstrumentKey) => {
    const store = useChartStore.getState();
    const shown = getActiveChartTab(store.chartTabs, store.activeChartTabId)?.timeframe ?? 'D';
    // A daily chart does not show the prices as they come.
    openInstrumentInNewTab(store, instrument, isIntradayChartTimeframe(shown) ? undefined : '5m')
      .catch((error: unknown) => setMessage(messageOf(error)));
  };

  const startScan = async () => {
    if (!api) return;
    setMessage(null);
    try {
      // The rules and the time frame that the Scanner was left with.
      const saved = normalizeIntradayScanSettings((await readAppSettings()).scannerWorkspace.current.intraday);
      const charts = useChartStore.getState();
      const request = intradayScanInput({ ...saved, mode: 'live' }, {
        activeInstrument: chartInstrument,
        watchlists: charts.snapshot?.watchlists ?? [],
        ownRules: ownIntradayRules(useUiStore.getState().signalRules, openChartIndicators(charts)),
      });
      if (!request.ok) {
        setMessage(request.error);
        return;
      }
      setMessage(request.notScanned ?? null);
      await startLiveScan(api, request.input, charts.snapshot?.activeDatabasePath ?? null);
    } catch (error) {
      setMessage(messageOf(error));
    }
  };

  return (
    <FloatingWindow
      id={LIVE_WINDOW_ID}
      onClose={() => {
        closeWindow(LIVE_WINDOW_ID);
        closeDialog();
      }}
    >
      <div style={bodyStyle}>
        {!api ? <div style={errorStyle} role="alert">A live feed needs the desktop app.</div> : null}
        <LiveFeedSection
          api={api}
          initialExchange={chartInstrument?.exchange ?? ''}
          initialSymbol={chartInstrument?.symbol ?? ''}
        />
        <LiveWindowActions
          feed={feed}
          scan={scan}
          message={message}
          onOpenChart={openChart}
          onStartScan={() => void startScan()}
          onStopScan={() => { if (api) void stopLiveScan(api); }}
          onOpenScanner={() => openScanner('intraday')}
          onOpenDatabaseSettings={openDatabaseSettings}
          onOpenIntradaySettings={openIntradaySettings}
        />
      </div>
    </FloatingWindow>
  );
}

export interface LiveWindowActionsProps {
  feed: RunningFeed | null;
  scan: IntradayScanStore;
  message: string | null;
  onOpenChart: (instrument: InstrumentKey) => void;
  onStartScan: () => void;
  onStopScan: () => void;
  onOpenScanner: () => void;
  onOpenDatabaseSettings: () => void;
  onOpenIntradaySettings: () => void;
}

/** What can be done with the feed. Without its connections, so that tests can draw every state. */
export function LiveWindowActions({
  feed,
  scan,
  message,
  onOpenChart,
  onStartScan,
  onStopScan,
  onOpenScanner,
  onOpenDatabaseSettings,
  onOpenIntradaySettings,
}: LiveWindowActionsProps) {
  const instruments = (feed?.symbols ?? []).map(instrumentKeyOf).filter((item): item is InstrumentKey => item !== null);
  const more = feed ? feed.symbolCount - feed.symbols.length : 0;
  const { live } = scan;
  const scanBusy = live.status !== 'idle' && live.status !== 'ended';
  return (
    <>
      <div style={sectionStyle}>
        <div style={sectionLabelStyle}>Charts of the feed</div>
        {instruments.length > 0 ? (
          <>
            <div style={buttonsRowStyle} role="group" aria-label="Open a chart of the feed">
              {instruments.map((item) => (
                <button
                  key={`${item.exchange}:${item.symbol}`}
                  type="button"
                  style={buttonStyle}
                  title={`Open ${item.exchange}:${item.symbol} in a new chart tab`}
                  onClick={() => onOpenChart(item)}
                >
                  Open {item.symbol}
                </button>
              ))}
            </div>
            {more > 0 ? <span style={hintStyle}>{more.toLocaleString('en-US')} more in the Symbols list.</span> : null}
          </>
        ) : (
          <span style={hintStyle}>The symbols of a running feed are listed here, each with a button for its chart.</span>
        )}
      </div>

      <div style={sectionStyle}>
        <div style={sectionLabelStyle}>Live scan</div>
        <div style={rowStyle}>
          <span role="status" aria-label="Live scan">{liveStatusText(scan)}</span>
          <span style={buttonsStyle}>
            <button type="button" style={buttonStyle} disabled={!feed || scanBusy} onClick={onStartScan}>
              Start live scan
            </button>
            <button type="button" style={buttonStyle} disabled={live.status !== 'running'} onClick={onStopScan}>
              Stop live scan
            </button>
            <button type="button" style={buttonStyle} onClick={onOpenScanner}>Open Scanner</button>
          </span>
        </div>
        <span style={hintStyle}>
          Scans the symbols of the feed after each of its saves, with the rules and the time frame chosen in
          Scanner &gt; Intraday. Its matches are listed there.
        </span>
        {live.error ? <div style={errorStyle} role="alert">{live.error}</div> : null}
        {message ? <div style={hintStyle} role="status">{message}</div> : null}
      </div>

      <div style={sectionStyle}>
        <div style={sectionLabelStyle}>More</div>
        <div style={buttonsRowStyle}>
          <button type="button" style={buttonStyle} onClick={onOpenDatabaseSettings}>Database Settings</button>
          <button type="button" style={buttonStyle} onClick={onOpenIntradaySettings}>Intraday Settings</button>
        </div>
      </div>
    </>
  );
}

const bodyStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 12,
  padding: 14,
  height: '100%',
  overflowY: 'auto',
  color: 'var(--text)',
  fontSize: 12,
};

const buttonsRowStyle: CSSProperties = { display: 'flex', flexWrap: 'wrap', gap: 8 };
