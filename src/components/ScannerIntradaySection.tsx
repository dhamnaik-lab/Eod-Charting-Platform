// The Intraday section of the Scanner (scanner roadmap, part 7b).
//
// Runs the scan of stored 5 and 15 minute bars and the live scan of a running
// feed, and lists what they found. The rules and texts are in
// features/scanner/intradayScan.ts, the results in intradayScanStore.ts, which
// keeps them while the window is closed. This file only draws them.

import React, { useEffect, useMemo, useReducer, useState } from 'react';
import { ScannerWarningsSection } from '@/components/ScannerWarningsSection';
import { createIntradayMatchOpener } from '@/features/charts/openIntradayMatch';
import { liveFeedStateLabel } from '@/features/intraday/liveFeed';
import { intradaySettingsForExchange, onIntradayViewSettingsChanged } from '@/features/intraday/intradayViewSettings';
import {
  DEFAULT_INTRADAY_SORT,
  INTRADAY_SCAN_LIMITS,
  INTRADAY_SCAN_RULES,
  INTRADAY_SCAN_TIME_FRAMES,
  intradayBarText,
  intradayExchangesText,
  intradayMatchKey,
  intradayRuleLabel,
  intradayScanInput,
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
  const api = getDesktopApi();
  const databasePath = useChartStore((state) => state.snapshot?.activeDatabasePath ?? null);
  const watchlists = useChartStore((state) => state.snapshot?.watchlists);
  const activeInstrument = useChartStore((state) => {
    const tab = getActiveChartTab(state.chartTabs, state.activeChartTabId);
    return tab?.instrument ?? tab?.requestedInstrument ?? null;
  });
  const addToast = useChartStore((state) => state.addToast);
  const openIntradaySettings = useUiStore((state) => state.openIntradaySettingsDialog);
  const [message, setMessage] = useState<string | null>(null);
  // Bar times are written again when the market time zone is changed.
  const [, readSettingsAgain] = useReducer((count: number) => count + 1, 0);
  useEffect(() => onIntradayViewSettingsChanged(readSettingsAgain), []);
  useEffect(() => {
    if (api) connectIntradayScans(api);
  }, [api]);

  const start = () => {
    if (!api) return;
    const request = intradayScanInput(settings, { activeInstrument, watchlists: watchlists ?? [] });
    setMessage(request.ok ? null : request.error);
    if (!request.ok) return;
    void (settings.mode === 'live' ? startLiveScan : runStoredScan)(api, request.input, databasePath);
  };
  const stop = () => {
    if (api) void (settings.mode === 'live' ? stopLiveScan : cancelStoredScan)(api);
  };
  const show = async (match: IntradayScanMatch) => {
    const name = `${match.exchange}:${match.symbol}`;
    const opening = `Opening ${name} on the chart...`;
    setMessage(opening);
    try {
      const result = await showIntradayMatch(match);
      if (result.status === 'shown') {
        const offset = intradaySettingsForExchange(match.exchange).marketUtcOffsetMinutes;
        setMessage(`Showing ${intradayRuleLabel(match.ruleId)} on ${name}, ${match.timeFrame} bar ${intradayBarText(match, offset)}.`);
      }
      if (result.status === 'failed') setMessage(`${name}: ${result.message}`);
      // Something else was opened meanwhile, and its own message stays.
      if (result.status === 'replaced') setMessage((now) => (now === opening ? null : now));
    } catch (error) {
      setMessage(`${name}: ${error instanceof Error ? error.message : String(error)}`);
    }
  };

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
      activeInstrument={activeInstrument}
      message={message}
      marketOffsetOf={(exchange) => intradaySettingsForExchange(exchange).marketUtcOffsetMinutes}
      onStart={start}
      onStop={stop}
      onShow={(match) => void show(match)}
      onOpenIntradaySettings={openIntradaySettings}
      onCopyNotes={(text) =>
        navigator.clipboard.writeText(text).then(
          () => addToast('Notes copied.', 'success', 'Scanner'),
          () => addToast('The notes could not be copied.', 'error', 'Scanner'),
        )}
    />
  );
}

export interface IntradayScanPanelProps {
  scan: IntradayScanStore;
  settings: IntradayScanSettings;
  onSettingsChange: (settings: IntradayScanSettings) => void;
  databasePath: string | null;
  watchlists: readonly Watchlist[];
  activeInstrument: InstrumentKey | null;
  message: string | null;
  /** The market time zone of an exchange name, in minutes ahead of UTC. */
  marketOffsetOf: (exchange: string) => number;
  onStart: () => void;
  onStop: () => void;
  onShow: (match: IntradayScanMatch) => void;
  onOpenIntradaySettings: () => void;
  onCopyNotes: (text: string) => void;
}

/** The section without its connections, so that tests can draw every state. */
export function IntradayScanPanel({
  scan,
  settings,
  onSettingsChange,
  databasePath,
  watchlists,
  activeInstrument,
  message,
  marketOffsetOf,
  onStart,
  onStop,
  onShow,
  onOpenIntradaySettings,
  onCopyNotes,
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

  return (
    <div style={sectionStyle} data-testid="scanner-intraday-section">
      <div style={rowStyle}>
        <div style={toggleStyle} role="group" aria-label="What to scan">
          <button type="button" aria-pressed={!isLive} style={isLive ? buttonStyle : chosenButtonStyle} onClick={() => change({ mode: 'stored' })}>
            Stored
          </button>
          <button type="button" aria-pressed={isLive} style={isLive ? chosenButtonStyle : buttonStyle} onClick={() => change({ mode: 'live' })}>
            Live{liveBusy ? ' ●' : ''}
          </button>
        </div>
        <span style={dimStyle}>
          {isLive
            ? 'Scans the symbols of the running feed again after each of its saves, about once a minute.'
            : 'Scans the stored intraday bars of the latest trading day.'}
        </span>
      </div>

      <div style={panelStyle}>
        <div style={fieldsStyle}>
          <label style={fieldStyle}>
            <span>Time frame</span>
            <select
              aria-label="Intraday time frame"
              value={settings.timeFrame}
              disabled={busy}
              onChange={(event) => change({ timeFrame: event.target.value as IntradayScanTimeFrame })}
              style={inputStyle}
            >
              {INTRADAY_SCAN_TIME_FRAMES.map((timeFrame) => <option key={timeFrame} value={timeFrame}>{timeFrame}</option>)}
            </select>
          </label>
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
        <div style={checksStyle} role="group" aria-label="Rules">
          {INTRADAY_SCAN_RULES.map((rule) => (
            <label key={rule.id} style={checkStyle} title={rule.hint}>
              <input
                type="checkbox"
                checked={settings.rules.includes(rule.id)}
                disabled={busy}
                onChange={(event) => change({
                  rules: INTRADAY_SCAN_RULES.map(({ id }) => id).filter(
                    (id) => (id === rule.id ? event.target.checked : settings.rules.includes(id)),
                  ),
                })}
              />
              {rule.label}
            </label>
          ))}
        </div>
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
                  <td style={tdStyle}>{intradayRuleLabel(match.ruleId)}</td>
                  <td
                    style={numberStyle}
                    title={match.spikeFiltered ? 'The spike filter left a trade out of this bar.' : undefined}
                  >
                    {priceText(match.close)}{match.spikeFiltered ? ' *' : ''}
                  </td>
                  <td style={numberStyle}>{match.level === null ? '-' : priceText(match.level)}</td>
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

function priceText(price: number): string {
  // VWAP is an average. Its further decimals tell something only at a low price.
  return price.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: Math.abs(price) < 100 ? 4 : 2 });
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

const sectionStyle: React.CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  flex: 1,
  minHeight: 0,
  overflowY: 'auto',
  gap: 10,
  color: 'var(--text)',
  fontSize: 12,
};

const panelStyle: React.CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  flexShrink: 0,
  gap: 10,
  padding: 10,
  border: '1px solid var(--border2)',
  borderRadius: 4,
};

const rowStyle: React.CSSProperties = {
  display: 'flex',
  flexWrap: 'wrap',
  flexShrink: 0,
  alignItems: 'center',
  gap: 10,
};

const toggleStyle: React.CSSProperties = { display: 'flex', gap: 6 };

const fieldsStyle: React.CSSProperties = {
  display: 'grid',
  gridTemplateColumns: 'repeat(auto-fill, minmax(150px, 1fr))',
  gap: 10,
};

const fieldStyle: React.CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 4,
  minWidth: 0,
  color: 'var(--text-dim)',
};

const checksStyle: React.CSSProperties = {
  display: 'flex',
  flexWrap: 'wrap',
  gap: '6px 16px',
  maxHeight: 120,
  overflowY: 'auto',
};

const checkStyle: React.CSSProperties = { display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer' };

const inputStyle: React.CSSProperties = {
  height: 30,
  minWidth: 0,
  border: '1px solid var(--border2)',
  background: 'var(--bg3)',
  color: 'var(--text)',
  borderRadius: 4,
  padding: '0 8px',
};

const lockedInputStyle: React.CSSProperties = { ...inputStyle, opacity: 0.6 };

const buttonStyle: React.CSSProperties = {
  height: 30,
  padding: '0 12px',
  background: 'var(--bg3)',
  color: 'var(--text)',
  border: '1px solid var(--border2)',
  borderRadius: 4,
  cursor: 'pointer',
};

const chosenButtonStyle: React.CSSProperties = {
  ...buttonStyle,
  background: 'var(--control-bg-hover)',
  border: '1px solid var(--accent)',
  fontWeight: 700,
};

const attentionButtonStyle: React.CSSProperties = { ...buttonStyle, color: 'var(--red-text)' };

const linkButtonStyle: React.CSSProperties = {
  background: 'transparent',
  color: 'var(--accent-text)',
  border: '1px solid var(--border2)',
  borderRadius: 4,
  padding: '3px 8px',
  cursor: 'pointer',
  fontWeight: 700,
};

const dimStyle: React.CSSProperties = { color: 'var(--text-dim)' };

const wrongStyle: React.CSSProperties = { color: 'var(--red-text)' };

const errorStyle: React.CSSProperties = {
  flexShrink: 0,
  border: '1px solid var(--red-text)',
  borderRadius: 4,
  padding: 8,
  color: 'var(--red-text)',
  overflowWrap: 'anywhere',
};

const notesStyle: React.CSSProperties = { display: 'flex', flexShrink: 0, maxHeight: 220 };

const tableWrapStyle: React.CSSProperties = {
  flex: '1 0 200px',
  minHeight: 200,
  overflow: 'auto',
  border: '1px solid var(--border)',
  // The color of the header and of the Chart column, which stay in sight.
  background: 'var(--bg2)',
};

const tableStyle: React.CSSProperties = { width: '100%', borderCollapse: 'collapse', fontSize: 12 };

const thStyle: React.CSSProperties = {
  position: 'sticky',
  top: 0,
  background: 'var(--bg2)',
  borderBottom: '1px solid var(--border)',
  padding: '6px 6px',
  textAlign: 'left',
  whiteSpace: 'nowrap',
};

const sortButtonStyle: React.CSSProperties = {
  padding: 0,
  background: 'transparent',
  color: 'inherit',
  border: 'none',
  font: 'inherit',
  cursor: 'pointer',
};

const tdStyle: React.CSSProperties = {
  borderBottom: '1px solid var(--border)',
  padding: '5px 6px',
  whiteSpace: 'nowrap',
};

/** Stays in sight when the window is too narrow for every column. */
const chartCellStyle: React.CSSProperties = { ...tdStyle, position: 'sticky', right: 0, background: 'var(--bg2)' };

const numberHeadStyle: React.CSSProperties = { ...thStyle, textAlign: 'right' };

const numberStyle: React.CSSProperties = { ...tdStyle, textAlign: 'right', fontVariantNumeric: 'tabular-nums' };

const newCellStyle: React.CSSProperties = { ...tdStyle, color: 'var(--accent-text)', fontWeight: 700 };

const withdrawnStyle: React.CSSProperties = { color: 'var(--text-dim)', textDecoration: 'line-through' };
