// Database > Database Settings: the data source of the open database.
//
// Plan: docs/plans/2026-12-28_IST_DATABASE_SETTINGS_AND_SYMBOL_MANAGER_PLAN.md,
// section 2. As in AmiBroker, a database is local or has one broker. The choice
// is kept in the database, and nothing connects before the user says so.

import { useEffect, useMemo, useState, type CSSProperties, type ReactNode } from 'react';
import { FloatingWindow } from '@/components/FloatingWindow';
import {
  buttonsStyle,
  buttonStyle,
  errorStyle,
  hintStyle,
  inputStyle,
  rowStyle,
} from '@/components/intradaySectionStyles';
import { BrokerLoginDialog } from '@/features/brokers/BrokerDialogs';
import { messageOf } from '@/features/brokers/brokerLoginFlow';
import { brokerStatusLines, loginText, symbolsText } from '@/features/brokers/brokerTexts';
import {
  formatSessionMinute,
  MAX_UTC_OFFSET_MINUTES,
  MIN_UTC_OFFSET_MINUTES,
  UTC_OFFSET_STEP_MINUTES,
} from '@/features/intraday/intradaySettings';
import {
  getDesktopApi,
  type BrokerOverview,
  type BrokerWatchlistChoice,
  type DataSourceOverview,
  type LiveFeedStatus,
  type PastPricesStatus,
  type TradingSession,
  type Watchlist,
} from '@/platform';
import { useChartStore } from '@/store/chartStore';
import { useUiStore } from '@/store/uiStore';
import { useWindowStore } from '@/store/windowStore';
import {
  changeSavingHours,
  changeTimeZone,
  chooseDataSource,
  connectDataSource,
  disconnectDataSource,
  readDataSource,
  saveAllPricesToday,
  useDataSourceStore,
} from './dataSourceStore';
import { usePastPricesStore } from './pastPrices';
import { pastPricesText, savingHoursRows, timeZoneText, typedHours, type SavingHoursRow } from './dataSourceTexts';

export const DATABASE_SETTINGS_WINDOW_ID = 'database-settings';

/** How often the window asks how a connected broker stands. */
const STATUS_EVERY_MS = 2_000;
const NO_WATCHLISTS: Watchlist[] = [];

export function DatabaseSettingsDialog() {
  const dialog = useUiStore((state) => state.databaseSettingsDialog);
  const closeDialog = useUiStore((state) => state.closeDatabaseSettingsDialog);
  const openIntradaySettings = useUiStore((state) => state.openIntradaySettingsDialog);
  const openSettings = useUiStore((state) => state.openSettingsDialog);
  const openSymbolManager = useUiStore((state) => state.openSymbolManagerDialog);
  const registerWindow = useWindowStore((state) => state.registerWindow);
  const openWindow = useWindowStore((state) => state.openWindow);
  const focusWindow = useWindowStore((state) => state.focusWindow);
  const closeWindow = useWindowStore((state) => state.closeWindow);
  const watchlists = useChartStore((state) => state.snapshot?.watchlists ?? NO_WATCHLISTS);
  const { source, brokers, busy, error, note } = useDataSourceStore();
  const past = usePastPricesStore((state) => state.past);
  // The live feed, whichever runs: a broker's or a replay's.
  const [live, setLive] = useState<LiveFeedStatus | null>(null);
  const [login, setLogin] = useState<{ id: string; name: string } | null>(null);
  const api = getDesktopApi();

  useEffect(() => {
    registerWindow({
      id: DATABASE_SETTINGS_WINDOW_ID,
      title: 'Database Settings',
      bounds: { x: 220, y: 110, width: 600, height: 560 },
      minWidth: 420,
      minHeight: 300,
    });
  }, [registerWindow]);

  useEffect(() => {
    if (!dialog.open || dialog.openRequestCount === 0) return;
    openWindow(DATABASE_SETTINGS_WINDOW_ID);
    focusWindow(DATABASE_SETTINGS_WINDOW_ID);
    if (!api) return;
    readDataSource(api).catch((reason: unknown) => useDataSourceStore.setState({ error: messageOf(reason) }));
  }, [api, dialog.open, dialog.openRequestCount, openWindow, focusWindow]);

  useEffect(() => {
    if (!api || !dialog.open) return;
    let shown = true;
    const stopListening = api.onLiveFeedStatus((status) => setLive(status));
    api.getLiveFeed({ version: 1 }).then(
      (feed) => {
        if (shown) setLive(feed.feed);
      },
      () => {
        // The status events still tell how the feed stands.
      },
    );
    return () => {
      shown = false;
      stopListening();
    };
  }, [api, dialog.open]);

  const connected = brokers?.feed != null && brokers.feed.phase !== 'ended';
  useEffect(() => {
    if (!api || !dialog.open || !connected) return;
    const timer = window.setInterval(() => {
      readDataSource(api).catch(() => {
        // The next question may be answered.
      });
    }, STATUS_EVERY_MS);
    return () => window.clearInterval(timer);
  }, [api, dialog.open, connected]);

  if (!dialog.open) return null;

  return (
    <FloatingWindow
      id={DATABASE_SETTINGS_WINDOW_ID}
      onClose={() => {
        closeWindow(DATABASE_SETTINGS_WINDOW_ID);
        closeDialog();
      }}
    >
      {api ? (
        <DatabaseSettingsContent
          source={source}
          brokers={brokers}
          watchlists={watchlists}
          live={live}
          past={past}
          busy={busy}
          error={error}
          note={note}
          onChoose={(broker, watchlist) => void chooseDataSource(api, broker, watchlist)}
          onConnect={() => void connectDataSource(api)}
          onDisconnect={() => void disconnectDataSource(api)}
          onSaveAllToday={() => void saveAllPricesToday(api)}
          onHours={(exchange, hours) => void changeSavingHours(api, exchange, hours)}
          onTimeZone={(minutes) => void changeTimeZone(api, minutes)}
          onLogIn={(id, name) => setLogin({ id, name })}
          onOpenBrokers={() => openSettings('brokers')}
          onOpenSymbolManager={() => openSymbolManager()}
          onOpenIntradaySettings={openIntradaySettings}
        />
      ) : (
        <div style={{ ...bodyStyle, ...hintStyle }}>Database Settings need the desktop app.</div>
      )}
      {api && login ? (
        <BrokerLoginDialog
          api={api}
          brokerId={login.id}
          brokerName={login.name}
          onClosed={() => {
            setLogin(null);
            readDataSource(api).catch((reason: unknown) => useDataSourceStore.setState({ error: messageOf(reason) }));
          }}
        />
      ) : null}
    </FloatingWindow>
  );
}

export interface DatabaseSettingsContentProps {
  source: DataSourceOverview | null;
  brokers: BrokerOverview | null;
  watchlists: Watchlist[];
  live: LiveFeedStatus | null;
  past?: PastPricesStatus | null;
  busy: boolean;
  error: string | null;
  note: string;
  onChoose: (broker: string | null, watchlist: BrokerWatchlistChoice | null) => void;
  onConnect: () => void;
  onDisconnect: () => void;
  onSaveAllToday: () => void;
  /** `null` for the hours of the broker. */
  onHours: (exchange: string, hours: TradingSession | null) => void;
  onTimeZone: (minutes: number) => void;
  onLogIn: (id: string, name: string) => void;
  onOpenBrokers: () => void;
  onOpenSymbolManager: () => void;
  onOpenIntradaySettings: () => void;
}

/** The window without its connections, so that tests can draw every state. */
export function DatabaseSettingsContent({
  source,
  brokers,
  watchlists,
  live,
  past = null,
  busy,
  error,
  note,
  onChoose,
  onConnect,
  onDisconnect,
  onSaveAllToday,
  onHours,
  onTimeZone,
  onLogIn,
  onOpenBrokers,
  onOpenSymbolManager,
  onOpenIntradaySettings,
}: DatabaseSettingsContentProps) {
  const database = source?.database ?? null;
  const problem = error ? <div style={errorStyle} role="alert">{error}</div> : null;
  if (!source || !brokers || !database) {
    return (
      <div style={bodyStyle}>
        {problem}
        <div>{source && !database ? 'No database is open. Open one, or make a new one, in the Database menu.' : 'Reading…'}</div>
      </div>
    );
  }

  const usable = brokers.brokers.filter((one) => one.manifest?.offers.includes('livePrices') ?? false);
  const broker = brokers.brokers.find((one) => one.id === source.broker) ?? null;
  const name = source.brokerName ?? source.broker ?? '';
  const feedDatabase = source.feedDatabase;
  const feedHere = feedDatabase !== null && feedDatabase.path === database.path;
  const brokerFeed = brokers.feed !== null && brokers.feed.phase !== 'ended' ? brokers.feed : null;
  const locked = busy || feedHere;
  // Another list can have the same number after the first one was deleted.
  const picked = source.watchlist;
  const list = picked === null
    ? null
    : watchlists.find((one) => one.id === picked.id && one.name === picked.name) ?? null;
  const allowed = broker?.maxSymbols ?? null;
  const tooMany = list !== null && allowed !== null && list.items.length > allowed;
  const feedRuns = feedDatabase !== null || brokerFeed !== null;
  const canConnect = !busy && !feedRuns && broker !== null && broker.problem === null
    && source.confirmed && list !== null && list.items.length > 0 && !tooMany;
  // The status of this database's broker: while it is connected here, and why it ended.
  const own = brokers.feed !== null && brokers.feed.broker === source.broker
    && (brokerFeed === null || feedHere || feedDatabase === null) ? brokers.feed : null;
  const hoursKnown = typeof broker?.utcOffsetMinutes === 'number';
  const otherClock = hoursKnown && source.timeZoneMinutes !== broker.utcOffsetMinutes;
  const rows = savingHoursRows(list?.items.map((one) => one.exchange) ?? [], source.savingHours, broker?.tradingHours ?? []);
  const pastText = own ? pastPricesText(past, database.path) : '';
  const status = own ? brokerStatusLines(own, live !== null && live.feedName === own.name ? live : null) : [];
  // Right below the first line, which says how the connection stands.
  if (pastText) status.splice(1, 0, pastText);

  return (
    <div style={frameStyle}>
      <div style={bodyStyle}>
        <Line label="Database">
          <strong title={database.path}>{database.name}</strong>
        </Line>

        <Line label="Data source">
          <select
            aria-label="Data source"
            style={selectStyle}
            value={source.broker ?? ''}
            disabled={locked}
            onChange={(event) => onChoose(event.target.value || null, event.target.value ? picked : null)}
          >
            <option value="">Local (no live prices)</option>
            {usable.map((one) => <option key={one.id} value={one.id}>{one.manifest?.name ?? one.id}</option>)}
            {source.broker !== null && !usable.some((one) => one.id === source.broker) ? (
              <option value={source.broker}>{name} (not installed)</option>
            ) : null}
          </select>
          <button type="button" style={buttonStyle} onClick={onOpenBrokers}>
            {usable.length === 0 ? 'Add a broker…' : 'Brokers…'}
          </button>
        </Line>

        {source.broker === null ? (
          <div style={hintStyle}>
            A local database gets no live prices. Imports and end-of-day downloads work as always.
          </div>
        ) : null}

        {!source.confirmed ? (
          <div style={errorStyle} role="alert">
            This database was copied or moved. Is it the one that should get the live prices of {name}?
            <div style={{ ...buttonsStyle, marginTop: 8 }}>
              <button type="button" style={buttonStyle} disabled={locked} onClick={() => onChoose(source.broker, picked)}>
                Yes, use {name} here
              </button>
              <button type="button" style={buttonStyle} disabled={locked} onClick={() => onChoose(null, null)}>
                No, make it local
              </button>
            </div>
          </div>
        ) : null}

        {source.broker !== null ? (
          <>
            <Line label="Live symbols">
              <select
                aria-label="Watchlist of the live symbols"
                style={selectStyle}
                value={list !== null ? String(list.id) : ''}
                disabled={locked || !source.confirmed}
                onChange={(event) => {
                  const next = watchlists.find((one) => String(one.id) === event.target.value);
                  onChoose(source.broker, next ? { id: next.id, name: next.name } : null);
                }}
              >
                <option value="">Pick a watchlist…</option>
                {watchlists.map((one) => <option key={one.id} value={String(one.id)}>{one.name}</option>)}
              </select>
              {list !== null ? <span>{symbolsText(list.items.length, allowed)}</span> : null}
              <button type="button" style={buttonStyle} onClick={onOpenSymbolManager}>Symbol Manager…</button>
            </Line>
            {picked !== null && list === null ? (
              <div style={hintStyle}>The watchlist “{picked.name}” is not there any more. Pick another one.</div>
            ) : null}
            {list !== null && list.items.length === 0 ? (
              <div style={hintStyle}>This watchlist has no symbols. Add some in the Symbol Manager.</div>
            ) : null}
            {tooMany ? (
              <div style={errorStyle} role="alert">
                This watchlist has more symbols than {name} allows. Pick one with at most {allowed?.toLocaleString('en-US')} symbols.
              </div>
            ) : null}
            {broker !== null ? (
              <Line label="Login">
                <span>{loginText(broker.login)}</span>
                <button
                  type="button"
                  style={buttonStyle}
                  disabled={busy || brokerFeed?.broker === broker.id || broker.problem !== null}
                  onClick={() => onLogIn(broker.id, name)}
                >
                  Log in…
                </button>
              </Line>
            ) : (
              <div style={errorStyle} role="alert">{name} is not installed on this PC. Add it with Brokers….</div>
            )}
            {broker?.problem ? <div style={errorStyle} role="alert">{broker.problem}</div> : null}
            <TimeZoneLine
              minutes={source.timeZoneMinutes}
              ofBroker={broker?.utcOffsetMinutes ?? null}
              brokerName={name}
              disabled={busy || !source.confirmed}
              onChange={onTimeZone}
            />
            {rows.length > 0 ? (
              <Line label="Save prices">
                <div style={statusStyle}>
                  {rows.map((row) => (
                    <HoursRow
                      // Typed text goes when other hours count.
                      key={`${row.exchange} ${row.hours?.startMinute} ${row.hours?.endMinute} ${row.own}`}
                      row={row}
                      known={hoursKnown}
                      disabled={!source.confirmed}
                      onSave={(hours) => onHours(row.exchange, hours)}
                    />
                  ))}
                  <span style={hintStyle}>
                    {hoursKnown ? '' : `${name} fills in its hours after Log in or Connect. `}
                    Only prices of today, Monday to Friday. A change counts from the next price on.
                    {otherClock ? ` These hours are on the clock of ${name}, ${timeZoneText(broker?.utcOffsetMinutes ?? 0)}.` : ''}
                  </span>
                </div>
              </Line>
            ) : null}
            {status.length > 0 ? (
              <Line label="Status">
                <div role="status" aria-live="polite" style={statusStyle}>
                  {status.map((line, index) => (
                    <span key={index} style={index === 0 ? undefined : hintStyle}>{line}</span>
                  ))}
                  {pastText && past !== null && past.problems.length > 0 ? (
                    <details>
                      <summary style={hintStyle}>Past data that could not be loaded</summary>
                      <span style={hintStyle}>
                        {past.problems.join(' ')}
                        {past.problemCount > past.problems.length ? ` And ${past.problemCount - past.problems.length} more.` : ''}
                      </span>
                    </details>
                  ) : null}
                  {own !== null && own.unknownCount > 0 ? (
                    <details>
                      <summary style={hintStyle}>Symbols this broker does not know</summary>
                      <span style={hintStyle}>
                        {own.unknown.join(', ')}
                        {own.unknownCount > own.unknown.length ? ` and ${(own.unknownCount - own.unknown.length).toLocaleString('en-US')} more` : ''}
                      </span>
                    </details>
                  ) : null}
                  {own !== null && own.phase !== 'ended' && feedHere && own.pricesOutsideHours > 0 && !own.savesAllToday ? (
                    <div>
                      <button
                        type="button"
                        style={buttonStyle}
                        disabled={busy}
                        title="For a special session, such as Muhurat trading or a trading Sunday."
                        onClick={onSaveAllToday}
                      >
                        Save today’s prices anyway
                      </button>
                    </div>
                  ) : null}
                </div>
              </Line>
            ) : null}
          </>
        ) : null}

        {feedHere ? (
          <div style={hintStyle}>
            {brokerFeed ? 'Live prices are saved into this database.' : 'A replay is saved into this database.'} Stop it before you change the data source.
          </div>
        ) : null}
        {feedDatabase !== null && !feedHere ? (
          <div style={errorStyle} role="alert">
            {brokerFeed
              ? `${brokerFeed.name} is connected and saves into another database: ${feedDatabase.name}. Disconnect it before you connect here.`
              : `A replay is running and saves into another database: ${feedDatabase.name}. Stop it in Chart > Live Feed and Replay before you connect here.`}
          </div>
        ) : null}
        {problem}
      </div>

      <div style={footerStyle}>
        <button type="button" style={buttonStyle} onClick={onOpenIntradaySettings}>Intraday Settings…</button>
        <span role="status" aria-live="polite" style={hintStyle}>{note}</span>
        <span style={buttonsStyle}>
          {source.broker !== null ? (
            <button type="button" style={buttonStyle} disabled={!canConnect} onClick={onConnect}>Connect</button>
          ) : null}
          {source.broker !== null || brokerFeed !== null ? (
            <button type="button" style={buttonStyle} disabled={busy || brokerFeed === null} onClick={onDisconnect}>
              Disconnect
            </button>
          ) : null}
        </span>
      </div>
    </div>
  );
}

/** The one time zone of the database. Its charts show it, and its days go by it. */
function TimeZoneLine({ minutes, ofBroker, brokerName, disabled, onChange }: {
  minutes: number | null;
  ofBroker: number | null;
  brokerName: string;
  disabled: boolean;
  onChange: (minutes: number) => void;
}) {
  const choices = useMemo(() => {
    const all: number[] = [];
    for (let one = MIN_UTC_OFFSET_MINUTES; one <= MAX_UTC_OFFSET_MINUTES; one += UTC_OFFSET_STEP_MINUTES) all.push(one);
    return all;
  }, []);
  return (
    <Line label="Time zone">
      <select
        aria-label="Time zone of the database"
        title="The charts of this database show this time."
        style={selectStyle}
        value={minutes ?? ''}
        disabled={disabled}
        onChange={(event) => onChange(Number(event.target.value))}
      >
        {minutes === null ? <option value="" disabled>{brokerName} fills it in</option> : null}
        {choices.map((one) => <option key={one} value={one}>{timeZoneText(one)}</option>)}
      </select>
      {ofBroker !== null && ofBroker === minutes ? <span style={hintStyle}>as {brokerName}</span> : null}
      {ofBroker !== null && ofBroker !== minutes ? (
        <button type="button" style={buttonStyle} disabled={disabled} onClick={() => onChange(ofBroker)}>
          Use {timeZoneText(ofBroker)}
        </button>
      ) : null}
    </Line>
  );
}

/** The hours of one exchange. They are kept when the user leaves the line or presses Enter. */
function HoursRow({ row, known, disabled, onSave }: {
  row: SavingHoursRow;
  /** Whether the broker has said its hours already. */
  known: boolean;
  disabled: boolean;
  onSave: (hours: TradingSession | null) => void;
}) {
  const [start, setStart] = useState(row.hours ? formatSessionMinute(row.hours.startMinute) : '');
  const [end, setEnd] = useState(row.hours ? formatSessionMinute(row.hours.endMinute) : '');
  const [problem, setProblem] = useState<string | null>(null);
  const keep = () => {
    const typed = typedHours(row, start, end);
    setProblem(typed.kind === 'wrong' ? typed.message : null);
    if (typed.kind === 'save') onSave(typed.hours);
  };
  const field = (label: string, value: string, change: (text: string) => void) => (
    <input
      type="text"
      aria-label={`${row.exchange} ${label}`}
      style={timeStyle}
      value={value}
      placeholder="09:15"
      disabled={disabled}
      onChange={(event) => change(event.target.value)}
      onKeyDown={(event) => { if (event.key === 'Enter') keep(); }}
    />
  );
  const nextDay = row.hours !== null && row.hours.endMinute !== 0 && row.hours.endMinute < row.hours.startMinute;
  return (
    <div
      style={hoursRowStyle}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) keep();
      }}
    >
      <span style={exchangeStyle}>{row.exchange}</span>
      {field('from', start, setStart)}
      <span>to</span>
      {field('to', end, setEnd)}
      {nextDay ? <span style={hintStyle}>the next day</span> : null}
      {row.own ? (
        <>
          <span style={hintStyle}>changed</span>
          <button type="button" style={buttonStyle} disabled={disabled} onClick={() => onSave(null)}>
            {row.ofBroker ? `Use ${row.ofBroker}` : 'Undo'}
          </button>
        </>
      ) : null}
      {!row.own && known && row.hours === null ? <span style={hintStyle}>{row.ofBroker || 'every price of the day'}</span> : null}
      {problem ? <span style={errorStyle} role="alert">{problem}</span> : null}
    </div>
  );
}

function Line({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div style={lineStyle}>
      <span style={hintStyle}>{label}</span>
      <div style={lineContentStyle}>{children}</div>
    </div>
  );
}

// Only the part above the buttons scrolls, so Connect and Disconnect are always seen.
const frameStyle: CSSProperties = { display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0 };
const footerStyle: CSSProperties = {
  ...rowStyle,
  flexShrink: 0,
  padding: '10px 14px',
  borderTop: '1px solid var(--border2)',
};

const bodyStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 12,
  padding: 14,
  flex: '1 1 auto',
  minHeight: 0,
  boxSizing: 'border-box',
  overflowY: 'auto',
};

const lineStyle: CSSProperties = {
  display: 'grid',
  gridTemplateColumns: '100px minmax(0, 1fr)',
  alignItems: 'baseline',
  gap: 10,
};

const lineContentStyle: CSSProperties = { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8, minWidth: 0 };
const selectStyle: CSSProperties = { ...inputStyle, minWidth: 200, maxWidth: 280 };
const statusStyle: CSSProperties = { display: 'flex', flexDirection: 'column', gap: 4 };
const hoursRowStyle: CSSProperties = { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8 };
const exchangeStyle: CSSProperties = { minWidth: 90 };
const timeStyle: CSSProperties = { ...inputStyle, width: 62, textAlign: 'center' };
