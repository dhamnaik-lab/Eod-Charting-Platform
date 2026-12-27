// Settings > Brokers: the installed broker plugins and their logins. Each
// change applies at once. Which broker a database uses, and Connect, are in
// Database > Database Settings.

import { useCallback, useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import {
  buttonsStyle,
  buttonStyle,
  errorStyle,
  hintStyle,
  rowStyle,
  sectionStyle,
} from '@/components/intradaySectionStyles';
import type { BrokerOverview, BrokerReview, BrokerRow, DesktopApi } from '@/platform';
import { BrokerApprovalDialog, BrokerLoginDialog, BrokerQuestionDialog } from './BrokerDialogs';
import { messageOf, type BrokerLoginApi } from './brokerLoginFlow';
import { loginText, logOutText, offersText } from './brokerTexts';

export type BrokersApi = BrokerLoginApi &
  Pick<
    DesktopApi,
    | 'getBrokers'
    | 'pickBrokerFolder'
    | 'approveBroker'
    | 'removeBroker'
    | 'logOutBroker'
    | 'forgetBrokerLogin'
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
}

export function BrokersPage({ api, initialOverview }: BrokersPageProps) {
  const [overview, setOverview] = useState<BrokerOverview | null>(initialOverview ?? null);
  const [open, setOpen] = useState<OpenWindow | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const shown = useRef(true);

  const read = useCallback(async () => {
    if (!api) return;
    const next = await api.getBrokers();
    if (shown.current) setOverview(next);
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
    return () => {
      shown.current = false;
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
      return `${review.manifest.name} is added. Choose it for a database in Database > Database Settings.`;
    });

  return (
    <div style={pageStyle}>
      <div style={hintStyle}>
        A broker is added as a plugin. Which database gets its live prices is chosen in Database &gt; Database Settings,
        and Connect is there too. A broker’s program runs only while you log in or out, and from Connect to Disconnect.
        Changes on this page apply at once, without Save Changes.
      </div>

      {error ? <div style={errorStyle} role="alert">{error}</div> : null}
      {overview && overview.brokers.length === 0 ? <div>No broker is installed.</div> : null}
      {overview?.brokers.map((broker) => (
        <BrokerCard
          key={broker.id}
          broker={broker}
          busy={busy}
          connected={connected && overview.feed?.broker === broker.id}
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
  busy: boolean;
  connected: boolean;
  onLogIn: () => void;
  onLogOut: () => void;
  onForget: () => void;
  onRemove: () => void;
}

function BrokerCard({
  broker,
  busy,
  connected,
  onLogIn,
  onLogOut,
  onForget,
  onRemove,
}: BrokerCardProps) {
  const name = nameOf(broker);
  const usable = broker.problem === null && !busy;
  const kept = broker.login !== 'nothing';
  const offersTrading = broker.manifest?.offers.includes('trading') ?? false;
  return (
    <section style={sectionStyle} aria-label={name}>
      <div style={rowStyle}>
        <span>
          <strong>{name}</strong> {broker.manifest?.version}
          {broker.manifest ? <span style={hintStyle}> · {broker.manifest.publisher}</span> : null}
        </span>
      </div>
      {broker.problem ? <div style={errorStyle} role="alert">{broker.problem}</div> : null}
      {connected ? <div style={hintStyle}>Connected. Choose Disconnect in Database &gt; Database Settings before you log in or out.</div> : null}
      <CardLine label="Login">
        <span>{loginText(broker.login)}</span>
        <span style={buttonsStyle}>
          <button type="button" style={buttonStyle} disabled={!usable || connected} onClick={onLogIn}>Log in…</button>
          {kept ? <button type="button" style={buttonStyle} disabled={!usable || connected} onClick={onLogOut}>Log out</button> : null}
          {kept ? <button type="button" style={buttonStyle} disabled={busy} onClick={onForget}>Forget login…</button> : null}
        </span>
      </CardLine>
      {broker.manifest ? <CardLine label="Offers"><span>{offersText(broker.manifest.offers)}</span></CardLine> : null}
      <CardLine label="Trading API">
        <label style={switchStyle}>
          <input type="checkbox" aria-label={`Trading API of ${name}`} checked={false} disabled readOnly />
          <span style={hintStyle}>
            Not available in this version{offersTrading ? '. This plugin says that it offers trading. It is not used.' : ''}
          </span>
        </label>
      </CardLine>
      <div style={buttonsStyle}>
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
const lineStyle: CSSProperties = {
  display: 'grid',
  gridTemplateColumns: '90px minmax(0, 1fr)',
  gap: 10,
  alignItems: 'center',
};
