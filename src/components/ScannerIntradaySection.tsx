// The Intraday section of the Scanner (scanner roadmap, part 7b).
//
// Runs the scan of stored 5 and 15 minute bars and the live scan of a running
// feed, and lists what they found. The rules and texts are in
// features/scanner/intradayScan.ts, the results in intradayScanStore.ts, which
// keeps them while the window is closed. This file only draws them. The alerts
// from the live scan are the third view, see IntradayAlertsPanel.tsx.

import React, { useEffect, useMemo, useReducer, useState } from 'react';
import { shallow } from 'zustand/shallow';
import { IntradayAlertsPanel } from '@/components/IntradayAlertsPanel';
import { IntradayRuleChoice } from '@/components/IntradayRuleChoice';
import {
  attentionButtonStyle,
  buttonStyle,
  chartCellStyle,
  checksStyle,
  checkStyle,
  chosenButtonStyle,
  dimStyle,
  errorStyle,
  fieldsStyle,
  fieldStyle,
  inputStyle,
  linkButtonStyle,
  lockedInputStyle,
  newCellStyle,
  notesStyle,
  numberHeadStyle,
  numberStyle,
  panelStyle,
  rowStyle,
  sectionStyle,
  sortButtonStyle,
  tableStyle,
  tableWrapStyle,
  tdStyle,
  thStyle,
  toggleStyle,
  withdrawnStyle,
  wrongStyle,
} from '@/components/scannerIntradayStyles';
import { ScannerWarningsSection } from '@/components/ScannerWarningsSection';
import {
  changeIntradayAlertSettings,
  clearIntradayAlerts,
  loadIntradayAlerts,
  setIntradayAlertsView,
  useIntradayAlertStore,
} from '@/features/alerts/intradayAlertStore';
import type { IntradayAlert } from '@/features/alerts/intradayAlerts';
import { createIntradayMatchOpener } from '@/features/charts/openIntradayMatch';
import { liveFeedStateLabel } from '@/features/intraday/liveFeed';
import { intradaySettingsForExchange, onIntradayViewSettingsChanged } from '@/features/intraday/intradayViewSettings';
import {
  DEFAULT_INTRADAY_SORT,
  INTRADAY_SCAN_LIMITS,
  INTRADAY_SCAN_TIME_FRAMES,
  intradayBarText,
  intradayExchangesText,
  intradayMatchKey,
  intradayPriceText,
  intradayRuleLabel,
  intradayScanInput,
  intradayScanMinutes,
  intradayScanTimeFrameOf,
  intradayScanWarnings,
  intradayWarningsText,
  isWithinLimits,
  sharedTimeZoneText,
  sortIntradayRows,
  type IntradayScanSettings,
  type IntradayScanSymbols,
  type IntradaySort,
  type IntradaySortColumn,
  type NumberLimits,
} from '@/features/scanner/intradayScan';
import {
  cancelStoredScan,
  connectIntradayScans,
  runStoredScan,
  startLiveScan,
  stopLiveScan,
  useIntradayScanStore,
  type IntradayScanStore,
  type LiveRowState,
} from '@/features/scanner/intradayScanStore';
import { ownIntradayRules, type OwnIntradayRule } from '@/features/scanner/ownSignalRules';
import { openChartIndicators } from '@/features/signals/signalIndicators';
import type { InstrumentKey, IntradayScanMatch, IntradayScanTimeFrame, Watchlist } from '@/platform';
import { getDesktopApi } from '@/platform/desktop';
import { getActiveChartTab, useChartStore } from '@/store/chartStore';
import { useUiStore } from '@/store/uiStore';

/** Rows drawn at once. A whole day of many symbols can hold thousands of matches. */
export const INTRADAY_ROWS_SHOWN = 500;

const showIntradayMatch = createIntradayMatchOpener(useChartStore);

interface IntradayRow {
  match: IntradayScanMatch;
  /** Only in a live scan. */
  state: LiveRowState | null;
}

const ROW_STATE_LABELS: Record<LiveRowState, string> = { start: 'At start', new: 'New', withdrawn: 'Withdrawn' };

export interface ScannerIntradaySectionProps {
  settings: IntradayScanSettings;
  onSettingsChange: (settings: IntradayScanSettings) => void;
}

export function ScannerIntradaySection({ settings, onSettingsChange }: ScannerIntradaySectionProps) {
  const scan = useIntradayScanStore();
  const alerts = useIntradayAlertStore();
  const api = getDesktopApi();
  const databasePath = useChartStore((state) => state.snapshot?.activeDatabasePath ?? null);
  const watchlists = useChartStore((state) => state.snapshot?.watchlists);
  const activeInstrument = useChartStore((state) => {
    const tab = getActiveChartTab(state.chartTabs, state.activeChartTabId);
    return tab?.instrument ?? tab?.requestedInstrument ?? null;
  });
  const addToast = useChartStore((state) => state.addToast);
  const openIntradaySettings = useUiStore((state) => state.openIntradaySettingsDialog);
  const signalRules = useUiStore((state) => state.signalRules);
  // The store tells every move of the mouse on a chart. Only another indicator counts here.
  const indicators = useChartStore(openChartIndicators, shallow);
  const ownRules = useMemo(() => ownIntradayRules(signalRules, indicators), [signalRules, indicators]);
  const [message, setMessage] = useState<string | null>(null);
  // Bar times are written again when the market time zone is changed.
  const [, readSettingsAgain] = useReducer((count: number) => count + 1, 0);
  useEffect(() => onIntradayViewSettingsChanged(readSettingsAgain), []);
  useEffect(() => {
    if (api) connectIntradayScans(api);
  }, [api]);
  useEffect(() => {
    if (alerts.viewOpen) void loadIntradayAlerts();
  }, [alerts.viewOpen]);

  const start = () => {
    if (!api) return;
    const request = intradayScanInput(settings, { activeInstrument, watchlists: watchlists ?? [], ownRules });
    setMessage(request.ok ? request.notScanned ?? null : request.error);
    if (!request.ok) return;
    void (settings.mode === 'live' ? startLiveScan : runStoredScan)(api, request.input, databasePath);
  };
  const stop = () => {
    if (api) void (settings.mode === 'live' ? stopLiveScan : cancelStoredScan)(api);
  };
  const show = async (match: Omit<IntradayAlert, 'close' | 'givenAt'>) => {
    const name = `${match.exchange}:${match.symbol}`;
    const opening = `Opening ${name} on the chart...`;
    setMessage(opening);
    try {
      const result = await showIntradayMatch(match);
      if (result.status === 'shown') {
        const offset = intradaySettingsForExchange(match.exchange).marketUtcOffsetMinutes;
        setMessage(`Showing ${intradayRuleLabel(match.ruleId, match.ruleLabel)} on ${name}, ${match.timeFrame} bar ${intradayBarText(match, offset)}.`);
      }
      if (result.status === 'failed') setMessage(`${name}: ${result.message}`);
      // Something else was opened meanwhile, and its own message stays.
      if (result.status === 'replaced') setMessage((now) => (now === opening ? null : now));
    } catch (error) {
      setMessage(`${name}: ${error instanceof Error ? error.message : String(error)}`);
    }
  };

  const marketOffsetOf = (exchange: string) => intradaySettingsForExchange(exchange).marketUtcOffsetMinutes;

  return (
    <IntradayScanPanel
      scan={scan}
      settings={settings}
      onSettingsChange={(next) => {
        setMessage(null);
        onSettingsChange(next);
      }}
      databasePath={databasePath}
      watchlists={watchlists ?? []}
      ownRules={ownRules}
      activeInstrument={activeInstrument}
      message={message}
      marketOffsetOf={marketOffsetOf}
      onStart={start}
      onStop={stop}
      onShow={(match) => void show(match)}
      onOpenIntradaySettings={openIntradaySettings}
      onCopyNotes={(text) =>
        navigator.clipboard.writeText(text).then(
          () => addToast('Notes copied.', 'success', 'Scanner'),
          () => addToast('The notes could not be copied.', 'error', 'Scanner'),
        )}
      onAlertsOpen={(open) => {
        setMessage(null);
        setIntradayAlertsView(open);
      }}
      alerts={alerts.viewOpen ? (
        <IntradayAlertsPanel
          alerts={alerts}
          live={scan.live}
          databasePath={databasePath}
          watchlists={watchlists ?? []}
          ownRules={ownRules}
          marketOffsetOf={marketOffsetOf}
          onChange={(part) => void changeIntradayAlertSettings(part)}
          onClear={() => void clearIntradayAlerts()}
          onShow={(alert) => void show(alert)}
        />
      ) : null}
    />
  );
}

export interface IntradayScanPanelProps {
  scan: IntradayScanStore;
  settings: IntradayScanSettings;
  onSettingsChange: (settings: IntradayScanSettings) => void;
  databasePath: string | null;
  watchlists: readonly Watchlist[];
  /** The rules of the Signals window. */
  ownRules: readonly OwnIntradayRule[];
  activeInstrument: InstrumentKey | null;
  message: string | null;
  /** The market time zone of an exchange name, in minutes ahead of UTC. */
  marketOffsetOf: (exchange: string) => number;
  onStart: () => void;
  onStop: () => void;
  onShow: (match: IntradayScanMatch) => void;
  onOpenIntradaySettings: () => void;
  onCopyNotes: (text: string) => void;
  onAlertsOpen: (open: boolean) => void;
  /** The alerts, when they are shown and not a scan. */
  alerts: React.ReactNode;
}

/** The section without its connections, so that tests can draw every state. */
export function IntradayScanPanel({
  scan,
  settings,
  onSettingsChange,
  databasePath,
  watchlists,
  ownRules,
  activeInstrument,
  message,
  marketOffsetOf,
  onStart,
  onStop,
  onShow,
  onOpenIntradaySettings,
  onCopyNotes,
  onAlertsOpen,
  alerts,
}: IntradayScanPanelProps) {
  const { stored, live, feed } = scan;
  const isLive = settings.mode === 'live';
  const change = (part: Partial<IntradayScanSettings>) => onSettingsChange({ ...settings, ...part });
  const liveBusy = live.status !== 'idle' && live.status !== 'ended';
  const busy = isLive ? liveBusy : stored.running;
  const feedRuns = feed?.running ?? false;
  const error = isLive ? live.error : stored.error;
  const source = isLive ? live.latest : stored.report;
  const resultsPath = isLive ? live.databasePath : stored.databasePath;
  const otherDatabase = source !== null && resultsPath !== null && resultsPath !== databasePath;

  const rows = useMemo<IntradayRow[]>(
    () => (isLive ? [...live.rows.values()] : (stored.report?.matches ?? []).map((match) => ({ match, state: null }))),
    [isLive, live.rows, stored.report],
  );
  const notes = useMemo(() => (source ? intradayScanWarnings(source) : null), [source]);

  const view = alerts ? 'alerts' : settings.mode;
  const viewButton = (name: typeof view, label: string, open: () => void) => (
    <button type="button" aria-pressed={view === name} style={view === name ? chosenButtonStyle : buttonStyle} onClick={open}>
      {label}
    </button>
  );
  const openScan = (mode: IntradayScanSettings['mode']) => {
    onAlertsOpen(false);
    if (mode !== settings.mode) change({ mode });
  };
  const views = (
    <div style={rowStyle}>
      <div style={toggleStyle} role="group" aria-label="What to show">
        {viewButton('stored', 'Stored', () => openScan('stored'))}
        {viewButton('live', `Live${liveBusy ? ' ●' : ''}`, () => openScan('live'))}
        {viewButton('alerts', 'Alerts', () => onAlertsOpen(true))}
      </div>
      <span style={dimStyle}>
        {alerts
          ? 'Tells you about new matches of the live scan. Daily alerts are in the section Alerts.'
          : isLive
            ? 'Scans the symbols of the running feed again after each of its saves, about once a minute.'
            : 'Scans the stored intraday bars of the latest trading day.'}
      </span>
    </div>
  );
  if (alerts) {
    return (
      <div style={sectionStyle} data-testid="scanner-intraday-section">
        {views}
        {message ? <div style={dimStyle} role="status">{message}</div> : null}
        {alerts}
      </div>
    );
  }

  return (
    <div style={sectionStyle} data-testid="scanner-intraday-section">
      {views}

      <div style={panelStyle}>
        <div style={fieldsStyle}>
          <TimeFrameField value={settings.timeFrame} disabled={busy} onChange={(timeFrame) => change({ timeFrame })} />
          {isLive ? null : (
            <>
              <label style={fieldStyle}>
                <span>Symbols</span>
                <select
                  aria-label="Symbols to scan"
                  value={settings.symbols}
                  disabled={busy}
                  onChange={(event) => change({ symbols: event.target.value as IntradayScanSymbols })}
                  style={inputStyle}
                >
                  <option value="all">All with intraday data</option>
                  <option value="active-chart">
                    {activeInstrument ? `Active chart: ${activeInstrument.exchange}:${activeInstrument.symbol}` : 'Active chart'}
                  </option>
                  <option value="watchlists">Watchlists</option>
                </select>
              </label>
              <label style={fieldStyle}>
                <span>Look at</span>
                <select
                  aria-label="Bars to look at"
                  value={settings.withinBars === null ? 'day' : 'bars'}
                  disabled={busy}
                  onChange={(event) => change({ withinBars: event.target.value === 'day' ? null : 3 })}
                  style={inputStyle}
                >
                  <option value="day">Whole day</option>
                  <option value="bars">Newest bars only</option>
                </select>
              </label>
              {settings.withinBars === null ? null : (
                <NumberField
                  label="Newest bars"
                  value={settings.withinBars}
                  limits={INTRADAY_SCAN_LIMITS.withinBars}
                  disabled={busy}
                  onChange={(withinBars) => change({ withinBars })}
                />
              )}
            </>
          )}
          <NumberField
            label="Opening range, minutes"
            value={settings.openingRangeMinutes}
            limits={INTRADAY_SCAN_LIMITS.openingRangeMinutes}
            disabled={busy}
            onChange={(openingRangeMinutes) => change({ openingRangeMinutes })}
          />
          <NumberField
            label="Volume, times the average"
            value={settings.volumeFactorPercent}
            limits={INTRADAY_SCAN_LIMITS.volumeFactorPercent}
            perUnit={100}
            disabled={busy}
            onChange={(volumeFactorPercent) => change({ volumeFactorPercent })}
          />
          <NumberField
            label="Volume average, bars"
            value={settings.volumeAverageBars}
            limits={INTRADAY_SCAN_LIMITS.volumeAverageBars}
            disabled={busy}
            onChange={(volumeAverageBars) => change({ volumeAverageBars })}
          />
        </div>
        {!isLive && settings.symbols === 'watchlists' ? (
          <div style={checksStyle} role="group" aria-label="Watchlists to scan">
            {watchlists.length === 0 ? <span style={dimStyle}>There is no watchlist yet.</span> : null}
            {watchlists.map((watchlist) => (
              <label key={watchlist.id} style={checkStyle}>
                <input
                  type="checkbox"
                  checked={settings.watchlistIds.includes(watchlist.id)}
                  disabled={busy}
                  onChange={(event) => change({
                    watchlistIds: event.target.checked
                      ? [...settings.watchlistIds, watchlist.id]
                      : settings.watchlistIds.filter((id) => id !== watchlist.id),
                  })}
                />
                {watchlist.name} ({watchlist.items.length})
              </label>
            ))}
          </div>
        ) : null}
        <IntradayRuleChoice
          label="Rules"
          chosen={settings.rules}
          ownRules={ownRules}
          disabled={busy}
          onChange={(rules) => change({ rules })}
        />
        {isLive ? (
          <>
            <div style={rowStyle}>
              <span role="status" aria-label="Feed">
                Feed: {feedRuns && feed
                  ? `${liveFeedStateLabel(feed.state)}, ${feed.name ?? 'live feed'}, ${feed.symbolCount} ${feed.symbolCount === 1 ? 'symbol' : 'symbols'}`
                  : 'none is running. Start a replay first.'}
              </span>
              <button type="button" style={buttonStyle} onClick={onOpenIntradaySettings}>Open Intraday Settings</button>
            </div>
            <span style={dimStyle}>
              For a replay, use 10× speed. If the day was replayed before under the same exchange name, delete that copy
              first, or the first pass already shows the whole day.
            </span>
          </>
        ) : null}
        <div style={rowStyle}>
          <button type="button" style={chosenButtonStyle} disabled={busy || (isLive && !feedRuns)} onClick={onStart}>
            {isLive ? 'Start live scan' : 'Scan'}
          </button>
          <button
            type="button"
            style={buttonStyle}
            // After a refused start a live scan of an earlier window can still run.
            disabled={isLive ? live.status !== 'running' && live.error === null : !stored.running || stored.stopping}
            onClick={onStop}
          >
            {isLive ? 'Stop' : 'Cancel'}
          </button>
          <span role="status" aria-label="Scan">{isLive ? liveStatusText(scan) : storedStatusText(scan)}</span>
        </div>
      </div>

      {error ? <div style={errorStyle} role="alert">{error}</div> : null}
      {message ? <div style={dimStyle} role="status">{message}</div> : null}
      {otherDatabase ? (
        <div style={errorStyle} role="alert">
          These results are from another database. Open that database again to show them on the chart: {resultsPath}
        </div>
      ) : null}
      {isLive && live.incomplete ? (
        <div style={errorStyle} role="alert">
          Some matches are missing here, because an update was not received. Stop the live scan and start it again.
        </div>
      ) : null}

      {source ? (
        <IntradayResults
          key={settings.mode}
          rows={rows}
          isLive={isLive}
          summary={summaryText(scan, isLive, marketOffsetOf)}
          notes={notes}
          canShow={!otherDatabase}
          marketOffsetOf={marketOffsetOf}
          onShow={onShow}
          onCopyNotes={onCopyNotes}
        />
      ) : null}
    </div>
  );
}

function count(value: number, one: string, many: string): string {
  return `${value.toLocaleString('en-US')} ${value === 1 ? one : many}`;
}

function storedStatusText({ stored }: IntradayScanStore): string {
  if (stored.stopping) return 'Stopping...';
  if (!stored.running) return '';
  return stored.progress ? `Scanning ${stored.progress.done.toLocaleString('en-US')} of ${count(stored.progress.total, 'symbol', 'symbols')}...` : 'Scanning...';
}

function liveStatusText({ live }: IntradayScanStore): string {
  switch (live.status) {
    case 'idle':
      return 'No live scan is running.';
    case 'starting':
      return 'Starting...';
    case 'running':
      return live.latest ? `Running. Pass ${live.latest.pass}.` : 'Running. The first pass comes in a moment.';
    case 'stopping':
      return 'Stopping...';
    case 'ended':
      if (live.error) return 'No live scan is running.';
      return live.latest?.last ? 'The feed has ended, and the last pass is done.' : 'The live scan was stopped. The feed goes on.';
  }
}

function summaryText(scan: IntradayScanStore, isLive: boolean, offsetOf: (exchange: string) => number): string {
  const { latest, rows } = scan.live;
  const { report } = scan.stored;
  if (isLive && latest) {
    const states = { start: 0, new: 0, withdrawn: 0 };
    for (const row of rows.values()) states[row.state] += 1;
    const parts = [
      `${latest.timeFrame} bars`,
      `${states.start.toLocaleString('en-US')} at start, ${states.new.toLocaleString('en-US')} new, ${states.withdrawn.toLocaleString('en-US')} withdrawn`,
      `${latest.scanned.toLocaleString('en-US')} of ${count(latest.targets, 'symbol', 'symbols')} scanned`,
    ];
    if (latest.exchanges.length > 0) parts.push(intradayExchangesText(latest.exchanges, offsetOf));
    return `${parts.join('. ')}.`;
  }
  if (!report) return '';
  if (report.targets === 0) return 'No symbol has intraday data. Import ticks or 1-minute bars with File > Import Data.';
  const parts = [
    `${report.timeFrame} bars`,
    count(report.matches.length, 'match', 'matches'),
    `${report.scanned.toLocaleString('en-US')} of ${count(report.targets, 'symbol', 'symbols')} scanned`,
  ];
  if (report.exchanges.length > 0) parts.push(intradayExchangesText(report.exchanges, offsetOf));
  if (report.matchesLeftOut > 0) {
    parts.push(`Only the newest matches are here, ${report.matchesLeftOut.toLocaleString('en-US')} older ones were left out. Choose fewer rules, or the newest bars only`);
  }
  if (report.cancelled) parts.push('Stopped before the end, so symbols are missing');
  return `${parts.join('. ')}.`;
}

function IntradayResults({
  rows,
  isLive,
  summary,
  notes,
  canShow,
  marketOffsetOf,
  onShow,
  onCopyNotes,
}: {
  rows: IntradayRow[];
  isLive: boolean;
  summary: string;
  notes: ReturnType<typeof intradayScanWarnings> | null;
  canShow: boolean;
  marketOffsetOf: (exchange: string) => number;
  onShow: (match: IntradayScanMatch) => void;
  onCopyNotes: (text: string) => void;
}) {
  const [sort, setSort] = useState<IntradaySort>(DEFAULT_INTRADAY_SORT);
  const [exchange, setExchange] = useState('');
  const [shown, setShown] = useState(INTRADAY_ROWS_SHOWN);
  const [notesOpen, setNotesOpen] = useState(false);
  const exchanges = useMemo(() => [...new Set(rows.map((row) => row.match.exchange))].sort(), [rows]);
  // A chosen exchange can be gone from the next results.
  const chosen = exchanges.includes(exchange) ? exchange : '';
  const listed = useMemo(
    () => sortIntradayRows(chosen ? rows.filter((row) => row.match.exchange === chosen) : rows, sort),
    [rows, chosen, sort],
  );
  const zone = sharedTimeZoneText(chosen ? [chosen] : exchanges, marketOffsetOf);
  const attention = notes?.attention.length ?? 0;
  const noteCount = attention + (notes?.information.length ?? 0);

  const heading = (column: IntradaySortColumn, label: string) => (
    <th style={thStyle} aria-sort={sort.column === column ? (sort.descending ? 'descending' : 'ascending') : 'none'}>
      <button
        type="button"
        style={sortButtonStyle}
        onClick={() => setSort({
          column,
          // The newest bar and the largest volume first; names and rules from the start.
          descending: sort.column === column ? !sort.descending : column === 'bar' || column === 'volume',
        })}
      >
        {label}{sort.column === column ? (sort.descending ? ' ▼' : ' ▲') : ''}
      </button>
    </th>
  );

  return (
    <>
      <div style={rowStyle}>
        <span data-testid="scanner-intraday-summary">{summary}</span>
        {exchanges.length > 1 ? (
          <select aria-label="Exchange to list" value={chosen} onChange={(event) => setExchange(event.target.value)} style={inputStyle}>
            <option value="">All exchanges</option>
            {exchanges.map((name) => <option key={name} value={name}>{name}</option>)}
          </select>
        ) : null}
        {noteCount > 0 ? (
          <button
            type="button"
            style={attention > 0 ? attentionButtonStyle : buttonStyle}
            aria-expanded={notesOpen}
            onClick={() => setNotesOpen(!notesOpen)}
          >
            {attention > 0 ? `⚠ ${attention}` : 'Notes'} {notesOpen ? '▲' : '▼'}
          </button>
        ) : null}
      </div>
      {notesOpen && notes && noteCount > 0 ? (
        <div style={notesStyle}>
          <ScannerWarningsSection warnings={notes} onCopyAll={() => onCopyNotes(intradayWarningsText(notes))} />
        </div>
      ) : null}
      {listed.length === 0 ? (
        <div style={dimStyle}>No bar matches.</div>
      ) : (
        <div style={tableWrapStyle}>
          <table style={tableStyle}>
            <thead>
              <tr>
                {isLive ? <th style={thStyle}>State</th> : null}
                {heading('bar', `Bar (${zone ?? 'market time'})`)}
                {heading('symbol', 'Symbol')}
                {heading('rule', 'Rule')}
                <th style={numberHeadStyle}>Close</th>
                <th style={numberHeadStyle}>Level</th>
                <th style={numberHeadStyle}>Volume</th>
                {heading('volume', 'Volume ×')}
                <th style={{ ...thStyle, right: 0, zIndex: 1 }}>Chart</th>
              </tr>
            </thead>
            <tbody>
              {listed.slice(0, shown).map(({ match, state }) => (
                <tr key={intradayMatchKey(match)} style={state === 'withdrawn' ? withdrawnStyle : undefined}>
                  {isLive && state ? <td style={state === 'new' ? newCellStyle : tdStyle}>{ROW_STATE_LABELS[state]}</td> : null}
                  <td style={tdStyle}>
                    {intradayBarText(match, marketOffsetOf(match.exchange))}
                    {zone === null ? ` ${sharedTimeZoneText([match.exchange], marketOffsetOf)}` : ''}
                  </td>
                  <td style={tdStyle}>{match.exchange}:{match.symbol}</td>
                  <td style={tdStyle}>{intradayRuleLabel(match.ruleId, match.ruleLabel)}</td>
                  <td
                    style={numberStyle}
                    title={match.spikeFiltered ? 'The spike filter left a trade out of this bar.' : undefined}
                  >
                    {intradayPriceText(match.close)}{match.spikeFiltered ? ' *' : ''}
                  </td>
                  <td style={numberStyle}>{match.level === null ? '-' : intradayPriceText(match.level)}</td>
                  <td style={numberStyle}>{match.volume.toLocaleString('en-US')}</td>
                  <td style={numberStyle}>{match.volumeRatio === null ? '-' : `${match.volumeRatio.toFixed(1)}×`}</td>
                  <td style={chartCellStyle}>
                    <button type="button" style={linkButtonStyle} disabled={!canShow} onClick={() => onShow(match)}>Show</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {listed.length > shown ? (
        <div style={rowStyle}>
          <span style={dimStyle}>
            {shown.toLocaleString('en-US')} of {listed.length.toLocaleString('en-US')} matches are listed.
          </span>
          <button type="button" style={buttonStyle} onClick={() => setShown(shown + INTRADAY_ROWS_SHOWN)}>Show more</button>
        </div>
      ) : null}
    </>
  );
}

const OWN_TIME_FRAME = 'own';

/** The time frames of the chart's menu, and a field for any other number of minutes. */
function TimeFrameField({
  value,
  disabled,
  onChange,
}: {
  value: IntradayScanTimeFrame;
  disabled: boolean;
  onChange: (value: IntradayScanTimeFrame) => void;
}) {
  const [asked, setAsked] = useState(false);
  const own = asked || !INTRADAY_SCAN_TIME_FRAMES.includes(value);
  return (
    <>
      <label style={fieldStyle}>
        <span>Time frame</span>
        <select
          aria-label="Intraday time frame"
          value={own ? OWN_TIME_FRAME : value}
          disabled={disabled}
          onChange={(event) => {
            const chosen = event.target.value;
            setAsked(chosen === OWN_TIME_FRAME);
            if (chosen !== OWN_TIME_FRAME) onChange(chosen as IntradayScanTimeFrame);
          }}
          style={inputStyle}
        >
          {INTRADAY_SCAN_TIME_FRAMES.map((timeFrame) => <option key={timeFrame} value={timeFrame}>{timeFrame}</option>)}
          <option value={OWN_TIME_FRAME}>Other...</option>
        </select>
      </label>
      {own ? (
        <NumberField
          label="Minutes per bar"
          value={intradayScanMinutes(value)}
          limits={INTRADAY_SCAN_LIMITS.minutes}
          disabled={disabled}
          onChange={(minutes) => {
            const timeFrame = intradayScanTimeFrameOf(minutes);
            // It stays open when a number is typed that the list has too.
            setAsked(true);
            if (timeFrame) onChange(timeFrame);
          }}
        />
      ) : null}
    </>
  );
}

/** A whole number with limits. What is typed counts once it lies within them. */
function NumberField({
  label,
  value,
  limits,
  perUnit = 1,
  disabled,
  onChange,
}: {
  label: string;
  value: number;
  limits: NumberLimits;
  /** How many of the stored number make one on the screen: 100 for a percentage shown as times. */
  perUnit?: number;
  disabled: boolean;
  onChange: (value: number) => void;
}) {
  const [text, setText] = useState<string | null>(null);
  const read = (typed: string) => (typed.trim() === '' ? NaN : Math.round(Number(typed) * perUnit));
  const wrong = text !== null && !isWithinLimits(read(text), limits);
  return (
    <label style={fieldStyle}>
      <span>{label}</span>
      <input
        type="number"
        aria-label={label}
        aria-invalid={wrong}
        min={limits.min / perUnit}
        max={limits.max / perUnit}
        step={perUnit === 1 ? 1 : 0.1}
        value={text ?? String(value / perUnit)}
        disabled={disabled}
        onChange={(event) => {
          setText(event.target.value);
          const next = read(event.target.value);
          if (isWithinLimits(next, limits) && next !== value) onChange(next);
        }}
        onBlur={() => setText(null)}
        style={disabled ? lockedInputStyle : inputStyle}
      />
      {wrong ? <span style={wrongStyle}>{limits.min / perUnit} to {limits.max / perUnit}</span> : null}
    </label>
  );
}
