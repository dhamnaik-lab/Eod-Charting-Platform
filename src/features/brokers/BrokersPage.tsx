// Settings > Brokers (Broker section, steps 3 and 4): the switches, the
// installed broker plugins, their logins, and the one broker that gives live
// prices. Each change applies at once. Nothing connects by itself: prices
// start when the user presses Connect, also after a restart of the app.

import { useCallback, useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import {
  buttonsStyle,
  buttonStyle,
  errorStyle,
  hintStyle,
  inputStyle,
  rowStyle,
  sectionStyle,
} from '@/components/intradaySectionStyles';
import type {
  BrokerFeedStatus,
  BrokerOverview,
  BrokerReview,
  BrokerRow,
  BrokerWatchlistChoice,
  DesktopApi,
  LiveFeedStatus,
  Watchlist,
} from '@/platform';
import { BrokerApprovalDialog, BrokerLoginDialog, BrokerQuestionDialog } from './BrokerDialogs';
import { messageOf, type BrokerLoginApi } from './brokerLoginFlow';
import { brokerStatusLines, loginText, logOutText, offersText, symbolsText } from './brokerTexts';

export type BrokersApi = BrokerLoginApi &
  Pick<
    DesktopApi,
    | 'getBrokers'
    | 'pickBrokerFolder'
    | 'approveBroker'
    | 'setBrokersOn'
    | 'setBrokerEnabled'
    | 'removeBroker'
    | 'logOutBroker'
    | 'forgetBrokerLogin'
    | 'useBrokerForLivePrices'
    | 'setBrokerWatchlist'
    | 'connectBroker'
    | 'disconnectBroker'
    | 'getWatchlists'
    | 'getLiveFeed'
    | 'onLiveFeedStatus'
  >;

/** How often the page asks how a connected broker stands. */
const STATUS_EVERY_MS = 2_000;

type OpenWindow =
  | { kind: 'approve'; review: BrokerReview }
  | { kind: 'login' | 'remove' | 'forget'; id: string; name: string };

export interface BrokersPageProps {
  api: BrokersApi | null;
  /** What to show before the first read. Given by tests. */
  initialOverview?: BrokerOverview;
  initialWatchlists?: Watchlist[];
  initialLive?: LiveFeedStatus | null;
}

export function BrokersPage({ api, initialOverview, initialWatchlists, initialLive }: BrokersPageProps) {
  const [overview, setOverview] = useState<BrokerOverview | null>(initialOverview ?? null);
  const [watchlists, setWatchlists] = useState<Watchlist[]>(initialWatchlists ?? []);
  // The live feed, whichever runs: a broker's or a replay's.
  const [live, setLive] = useState<LiveFeedStatus | null>(initialLive ?? null);
  const [open, setOpen] = useState<OpenWindow | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const shown = useRef(true);

  const read = useCallback(async () => {
    if (!api) return;
    const next = await api.getBrokers();
    if (shown.current) setOverview(next);
    // Without an open database there is no watchlist, and that is no fault.
    const lists = await api.getWatchlists().catch(() => [] as Watchlist[]);
    if (shown.current) setWatchlists(lists);
  }, [api]);

  useEffect(() => {
    if (!api) return;
    shown.current = true;
    // No login window is open yet. One can be left from before a reload.
    api
      .endBrokerLogin(null)
      .then(read)
      .catch((reason) => {
        if (shown.current) setError(messageOf(reason));
      });
    const stopListening = api.onLiveFeedStatus((status) => {
      if (shown.current) setLive(status);
    });
    api
      .getLiveFeed({ version: 1 })
      .then((feed) => {
        if (shown.current) setLive(feed.feed);
      })
      .catch(() => {
        // The status events still tell how the feed stands.
      });
    return () => {
      shown.current = false;
      stopListening();
    };
  }, [api, read]);

  // While a broker is connected, its status is asked for again and again.
  const connected = overview?.feed != null && overview.feed.phase !== 'ended';
  useEffect(() => {
    if (!api || !connected) return;
    const timer = window.setInterval(() => {
      api
        .getBrokers()
        .then((next) => {
          if (shown.current) setOverview(next);
        })
        .catch(() => {
          // The next question may be answered.
        });
    }, STATUS_EVERY_MS);
    return () => window.clearInterval(timer);
  }, [api, connected]);

  /** Does one thing, and reads the page again whether it worked or not. */
  const run = async (work: () => Promise<string | void>, meanwhile = '') => {
    if (busy) return;
    setBusy(true);
    setError(null);
    setNote(meanwhile);
    let problem: string | null = null;
    try {
      const done = await work();
      if (shown.current) setNote(done ?? '');
    } catch (reason) {
      problem = messageOf(reason);
      if (shown.current) setNote('');
    }
    try {
      await read();
    } catch (reason) {
      problem ??= messageOf(reason);
    }
    if (!shown.current) return;
    setError(problem);
    setBusy(false);
  };

  if (!api) {
    return <div style={hintStyle}>Brokers are only available in the desktop app.</div>;
  }

  const add = () =>
    void run(async () => {
      const review = await api.pickBrokerFolder();
      if (review && shown.current) setOpen({ kind: 'approve', review });
    });

  const approve = (review: BrokerReview) =>
    void run(async () => {
      setOpen(null);
      await api.approveBroker(review.fingerprint);
      return `${review.manifest.name} is added and switched off.`;
    });

  const on = overview?.on ?? false;

  return (
    <div style={pageStyle}>
      <label style={switchStyle}>
        <input
          type="checkbox"
          checked={on}
          disabled={busy || !overview}
          onChange={(event) => {
            const next = event.target.checked;
            void run(() => api.setBrokersOn(next));
          }}
        />
        <strong>Brokers</strong>
      </label>
      <div style={hintStyle}>
        A broker is added as a plugin. Changes on this page apply at once, without Save Changes. Nothing connects by
        itself: a broker’s program runs only while you log in or out, and from Connect to Disconnect.
      </div>

      {error ? <div style={errorStyle} role="alert">{error}</div> : null}
      {overview && overview.brokers.length === 0 ? <div>No broker is installed.</div> : null}
      {overview?.brokers.map((broker) => (
        <BrokerCard
          key={broker.id}
          broker={broker}
          on={on}
          busy={busy}
          used={overview.liveBroker === broker.id}
          feed={overview.feed}
          live={live}
          watchlists={watchlists}
          onEnable={(enabled) => void run(() => api.setBrokerEnabled(broker.id, enabled))}
          onUse={(used) => void run(() => api.useBrokerForLivePrices(broker.id, used))}
          onWatchlist={(watchlist) => void run(() => api.setBrokerWatchlist(broker.id, watchlist))}
          onConnect={() =>
            void run(async () => {
              const feed = await api.connectBroker(broker.id);
              if (shown.current) setLive(feed.feed);
            }, `Connecting ${nameOf(broker)}…`)}
          onDisconnect={() => void run(() => api.disconnectBroker(), `Disconnecting ${nameOf(broker)}…`)}
          onLogIn={() => {
            setError(null);
            setNote('');
            setOpen({ kind: 'login', id: broker.id, name: nameOf(broker) });
          }}
          onLogOut={() =>
            void run(
              async () => logOutText(nameOf(broker), await api.logOutBroker(broker.id)),
              `Waiting for ${nameOf(broker)}…`,
            )}
          onForget={() => setOpen({ kind: 'forget', id: broker.id, name: nameOf(broker) })}
          onRemove={() => setOpen({ kind: 'remove', id: broker.id, name: nameOf(broker) })}
        />
      ))}
      <div style={rowStyle}>
        <button type="button" style={buttonStyle} disabled={busy} onClick={add}>Add broker plugin…</button>
        <span role="status" aria-live="polite" style={hintStyle}>{note}</span>
      </div>
      {overview && !overview.savesLogins ? (
        <div style={hintStyle}>On this system a login is not saved. You are asked for it again after each start.</div>
      ) : null}

      {open?.kind === 'approve' ? (
        <BrokerApprovalDialog
          review={open.review}
          busy={busy}
          onApprove={() => approve(open.review)}
          onClose={() => setOpen(null)}
        />
      ) : null}
      {open?.kind === 'login' ? (
        <BrokerLoginDialog
          api={api}
          brokerId={open.id}
          brokerName={open.name}
          onClosed={() => {
            setOpen(null);
            void run(async () => undefined);
          }}
        />
      ) : null}
      {open?.kind === 'remove' ? (
        <BrokerQuestionDialog
          title={`Remove ${open.name}?`}
          text="Its program, its own files and its saved login are deleted from this PC. The folder you added it from stays."
          confirmLabel="Remove"
          busy={busy}
          onConfirm={() => {
            setOpen(null);
            void run(async () => {
              await api.removeBroker(open.id);
              return `${open.name} is removed.`;
            });
          }}
          onClose={() => setOpen(null)}
        />
      ) : null}
      {open?.kind === 'forget' ? (
        <BrokerQuestionDialog
          title={`Forget the login of ${open.name}?`}
          text="The login is deleted from this PC. The broker is not told, so choose Log out first if the login should end there too."
          confirmLabel="Forget login"
          busy={busy}
          onConfirm={() => {
            setOpen(null);
            void run(async () => {
              await api.forgetBrokerLogin(open.id);
              return `The login of ${open.name} is deleted.`;
            });
          }}
          onClose={() => setOpen(null)}
        />
      ) : null}
    </div>
  );
}

function nameOf(broker: BrokerRow): string {
  return broker.manifest?.name ?? broker.id;
}

interface BrokerCardProps {
  broker: BrokerRow;
  on: boolean;
  busy: boolean;
  /** Whether this broker is the one that gives live prices. */
  used: boolean;
  /** The broker that is connected, or the last one that was. */
  feed: BrokerFeedStatus | null;
  live: LiveFeedStatus | null;
  watchlists: Watchlist[];
  onEnable: (enabled: boolean) => void;
  onUse: (used: boolean) => void;
  onWatchlist: (watchlist: BrokerWatchlistChoice | null) => void;
  onConnect: () => void;
  onDisconnect: () => void;
  onLogIn: () => void;
  onLogOut: () => void;
  onForget: () => void;
  onRemove: () => void;
}

function BrokerCard({
  broker,
  on,
  busy,
  used,
  feed,
  live,
  watchlists,
  onEnable,
  onUse,
  onWatchlist,
  onConnect,
  onDisconnect,
  onLogIn,
  onLogOut,
  onForget,
  onRemove,
}: BrokerCardProps) {
  const name = nameOf(broker);
  const usable = on && broker.enabled && !busy;
  const kept = broker.login !== 'nothing';
  const offersTrading = broker.manifest?.offers.includes('trading') ?? false;
  const offersPrices = broker.manifest?.offers.includes('livePrices') ?? false;
  // The connection of this broker, and whether any broker is connected.
  const own = feed !== null && feed.broker === broker.id ? feed : null;
  const connected = own !== null && own.phase !== 'ended';
  const anyConnected = feed !== null && feed.phase !== 'ended';
  // The picked list as this database has it. Another database can have
  // another list under the same number.
  const picked = broker.watchlist;
  const list = picked === null
    ? null
    : watchlists.find((one) => one.id === picked.id && one.name === picked.name) ?? null;
  const tooMany = list !== null && broker.maxSymbols !== null && list.items.length > broker.maxSymbols;
  const ownLive = own !== null && live !== null && live.feedName === own.name ? live : null;
  const status = own === null ? [] : brokerStatusLines(own, ownLive);
  return (
    <section style={sectionStyle} aria-label={name}>
      <div style={rowStyle}>
        <span>
          <strong>{name}</strong> {broker.manifest?.version}
          {broker.manifest ? <span style={hintStyle}> · {broker.manifest.publisher}</span> : null}
        </span>
        <label style={switchStyle}>
          <input
            type="checkbox"
            aria-label={`Enable ${name}`}
            checked={broker.enabled}
            disabled={busy || broker.problem !== null}
            onChange={(event) => onEnable(event.target.checked)}
          />
          Enabled
        </label>
      </div>
      {broker.problem ? <div style={errorStyle} role="alert">{broker.problem}</div> : null}
      {broker.enabled && !on ? <div style={hintStyle}>It is not used while Brokers is switched off.</div> : null}
      <CardLine label="Login">
        <span>{loginText(broker.login)}</span>
        <span style={buttonsStyle}>
          <button type="button" style={buttonStyle} disabled={!usable || connected} onClick={onLogIn}>Log in…</button>
          {kept ? <button type="button" style={buttonStyle} disabled={!usable || connected} onClick={onLogOut}>Log out</button> : null}
          {kept ? <button type="button" style={buttonStyle} disabled={busy} onClick={onForget}>Forget login…</button> : null}
        </span>
      </CardLine>
      {broker.manifest ? <CardLine label="Offers"><span>{offersText(broker.manifest.offers)}</span></CardLine> : null}
      <CardLine label="Live prices">
        <label style={switchStyle}>
          <input
            type="checkbox"
            aria-label={`Use ${name} for live prices`}
            checked={used}
            disabled={busy || (!used && !offersPrices)}
            onChange={(event) => onUse(event.target.checked)}
          />
          Use for live prices
        </label>
        <span style={hintStyle}>
          {offersPrices ? 'One broker at a time. A replay and a broker never run together.' : 'This plugin offers no live prices.'}
        </span>
      </CardLine>
      {used ? (
        <CardLine label="Symbols">
          <select
            aria-label={`Watchlist for ${name}`}
            style={{ ...inputStyle, maxWidth: 240 }}
            value={list !== null ? String(list.id) : ''}
            disabled={busy || connected}
            onChange={(event) => {
              const next = watchlists.find((one) => String(one.id) === event.target.value);
              onWatchlist(next ? { id: next.id, name: next.name } : null);
            }}
          >
            <option value="">Pick a watchlist…</option>
            {watchlists.map((one) => <option key={one.id} value={String(one.id)}>{one.name}</option>)}
          </select>
          {list !== null ? <span>{symbolsText(list.items.length, broker.maxSymbols)}</span> : null}
          {picked !== null && list === null ? (
            <span style={hintStyle}>“{picked.name}” is not in the open database. Pick a watchlist.</span>
          ) : null}
        </CardLine>
      ) : null}
      {tooMany ? (
        <div style={errorStyle} role="alert">
          This watchlist has more symbols than {name} allows. Pick one with at most {broker.maxSymbols?.toLocaleString('en-US')} symbols.
        </div>
      ) : null}
      {used ? (
        <CardLine label="Status">
          <div style={statusStyle} role="status" aria-live="polite">
            {status.length === 0 ? <span>Not connected</span> : null}
            {status.map((line, index) => (
              <span key={index} style={index === 0 ? undefined : hintStyle}>{line}</span>
            ))}
            {own !== null && own.unknownCount > 0 ? (
              <details>
                <summary style={hintStyle}>Symbols this broker does not know</summary>
                <span style={hintStyle}>
                  {own.unknown.join(', ')}
                  {own.unknownCount > own.unknown.length ? ` and ${(own.unknownCount - own.unknown.length).toLocaleString('en-US')} more` : ''}
                </span>
              </details>
            ) : null}
          </div>
        </CardLine>
      ) : null}
      <CardLine label="Trading API">
        <label style={switchStyle}>
          <input type="checkbox" aria-label={`Trading API of ${name}`} checked={false} disabled readOnly />
          <span style={hintStyle}>
            Not available in this version{offersTrading ? '. This plugin says that it offers trading. It is not used.' : ''}
          </span>
        </label>
      </CardLine>
      <div style={buttonsStyle}>
        {used ? (
          <button
            type="button"
            style={buttonStyle}
            disabled={!usable || anyConnected || list === null || tooMany}
            onClick={onConnect}
          >
            Connect
          </button>
        ) : null}
        {used ? (
          <button type="button" style={buttonStyle} disabled={busy || !connected} onClick={onDisconnect}>Disconnect</button>
        ) : null}
        <button type="button" style={buttonStyle} disabled={busy} onClick={onRemove}>Remove…</button>
      </div>
    </section>
  );
}

function CardLine({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div style={lineStyle}>
      <span style={hintStyle}>{label}</span>
      <span style={{ ...rowStyle, minWidth: 0 }}>{children}</span>
    </div>
  );
}

const pageStyle: CSSProperties = { display: 'flex', flexDirection: 'column', gap: 14, fontSize: 12 };
const switchStyle: CSSProperties = { display: 'inline-flex', alignItems: 'center', gap: 8 };
const statusStyle: CSSProperties = { display: 'flex', flexDirection: 'column', gap: 3, minWidth: 0 };
const lineStyle: CSSProperties = {
  display: 'grid',
  gridTemplateColumns: '90px minmax(0, 1fr)',
  gap: 10,
  alignItems: 'center',
};
