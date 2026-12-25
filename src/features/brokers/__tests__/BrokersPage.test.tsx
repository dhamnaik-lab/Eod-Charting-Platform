import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { dispatchMenuCommand } from '@/features/app/menuCommandRouter';
import { getUiStoreState } from '@/store/uiStore';
import type { BrokerLoginStep, BrokerOverview, BrokerReview, BrokerRow } from '@/platform';
import { BrokerApprovalDialog, BrokerLoginContent } from '../BrokerDialogs';
import { BrokersPage } from '../BrokersPage';
import { doneText, fingerprintText, logOutText } from '../brokerTexts';

// The page as it is drawn. Clicks are not driven here: the login is in
// brokerLoginFlow.test.ts, and what the buttons do is tested in Rust, in
// crates/eod-broker-host and broker-plugins/sample-broker.

const MANIFEST = {
  id: 'sample', name: 'Sample broker', version: '1.1.0', publisher: 'Tests', contractVersion: 1,
  offers: ['symbols', 'livePrices'] as const,
};
const BROKER: BrokerRow = {
  id: 'sample', manifest: { ...MANIFEST, offers: [...MANIFEST.offers] }, fingerprint: 'ab'.repeat(32),
  enabled: true, problem: null, login: 'nothing',
};

const draw = (overview?: Partial<BrokerOverview>) =>
  renderToStaticMarkup(
    <BrokersPage
      api={{} as never}
      initialOverview={{ on: true, savesLogins: true, brokers: [BROKER], ...overview }}
    />,
  );
const tag = (markup: string, pattern: string) => new RegExp(pattern).exec(markup)?.[0] ?? 'not there';
const button = (markup: string, label: string) => tag(markup, `<button[^>]*>${label}</button>`);
const box = (markup: string, label: string) => tag(markup, `<input[^>]*aria-label="${label}"[^>]*>`);

describe('Settings > Brokers', () => {
  it('is empty and switched off at first', () => {
    const markup = draw({ on: false, brokers: [] });
    expect(markup).toContain('No broker is installed.');
    expect(tag(markup, '<input type="checkbox"[^>]*>')).not.toContain('checked');
    expect(button(markup, 'Add broker plugin…')).not.toContain('disabled');
    expect(markup).not.toContain('Log in');
  });

  it('shows a broker, and the Trading API off and locked', () => {
    const markup = draw();
    expect(markup).toContain('Sample broker');
    expect(markup).toContain('Symbol search, live prices');
    expect(markup).toContain('Not logged in');
    expect(button(markup, 'Log in…')).not.toContain('disabled');
    expect(button(markup, 'Log out')).toBe('not there');
    const trading = box(markup, 'Trading API of Sample broker');
    expect(trading).toContain('disabled');
    expect(trading).not.toContain('checked');
    expect(markup).toContain('Not available in this version');
    // Not in this step.
    expect(markup).not.toMatch(/>Connect<|Use for live prices/);
  });

  it('lets nobody log in while a switch is off, but forget a login', () => {
    for (const overview of [
      { on: false, brokers: [{ ...BROKER, login: 'saved' as const }] },
      { on: true, brokers: [{ ...BROKER, login: 'saved' as const, enabled: false }] },
    ]) {
      const markup = draw(overview);
      expect(button(markup, 'Log in…')).toContain('disabled');
      expect(button(markup, 'Log out')).toContain('disabled');
      expect(button(markup, 'Forget login…')).not.toContain('disabled');
      expect(markup).toContain('encrypted for your Windows user');
    }
  });

  it('names a problem, and such a broker can only be removed', () => {
    const markup = draw({ brokers: [{ ...BROKER, manifest: null, enabled: false, problem: 'Its files have changed.' }] });
    expect(markup).toContain('role="alert">Its files have changed.</div>');
    expect(box(markup, 'Enable sample')).toContain('disabled');
    expect(button(markup, 'Remove…')).not.toContain('disabled');
  });

  it('says where a login is not saved', () => {
    expect(draw()).not.toContain('a login is not saved');
    expect(draw({ savesLogins: false })).toContain('a login is not saved');
  });

  it('is opened by the menu', () => {
    dispatchMenuCommand('menu:openSettings', 'brokers', {} as never);
    expect(getUiStoreState().settingsDialogRequestedSection).toBe('brokers');
  });
});

describe('the approval window', () => {
  const REVIEW: BrokerReview = { manifest: BROKER.manifest!, fingerprint: '0123456789abcdef', files: 2, replaces: null };
  const approval = (review: BrokerReview) =>
    renderToStaticMarkup(<BrokerApprovalDialog review={review} busy={false} onApprove={() => {}} onClose={() => {}} />);

  it('shows what is approved, and warns', () => {
    const markup = approval(REVIEW);
    for (const text of ['Sample broker', '1.1.0', 'Tests', 'Symbol search, live prices', '01234567 89abcdef']) {
      expect(markup).toContain(text);
    }
    expect(markup).toContain('same rights on this PC as you have');
    expect(markup).not.toContain('takes the place');
  });

  it('says that new files get the login that is kept', () => {
    const replaces = { manifest: BROKER.manifest, sameFiles: false, login: 'saved' as const };
    expect(approval({ ...REVIEW, replaces })).toMatch(/takes the place of Sample broker 1\.1\.0 by Tests.*gets the login/);
    expect(approval({ ...REVIEW, replaces: { ...replaces, login: 'nothing' } })).not.toContain('gets the login');
    expect(approval({ ...REVIEW, replaces: { ...replaces, sameFiles: true } })).toContain('approved before');
  });
});

describe('the login window', () => {
  const content = (step: BrokerLoginStep | null, more = {}) =>
    renderToStaticMarkup(
      <BrokerLoginContent view={{ busy: false, step, notes: [], over: null, ...more }} onAnswer={() => {}} onClose={() => {}} />,
    );
  const fields = [
    { name: 'user', label: 'User name', secret: false },
    { name: 'pin', label: 'PIN', secret: true },
  ];

  it('draws the fields of the broker, and hides a secret one', () => {
    const markup = content({ kind: 'form', fields, help: 'Any PIN.', problem: 'Wrong PIN.' });
    expect(markup).toMatch(/User name<\/span><input type="text"[^>]*autoComplete="off"/i);
    expect(markup).toMatch(/PIN<\/span><input type="password"/);
    expect(markup).toContain('Any PIN.');
    expect(markup).toContain('role="alert">Wrong PIN.</div>');
    expect(button(markup, 'Log in')).toContain('type="submit"');
  });

  it('asks, waits for the browser, and ends', () => {
    expect(content({ kind: 'question', fields: [fields[1]] })).toContain('>Continue</button>');
    expect(content({ kind: 'browser', host: 'login.example.com' }, { busy: true })).toContain('login.example.com');
    expect(content({ kind: 'form', fields: [], help: '', problem: 'No.' })).toContain('>Try again</button>');
    const over = content(null, { over: 'The program has ended.' });
    expect(over).toContain('role="alert">The program has ended.</div>');
    expect(over).toContain('>Close</button>');
  });
});

it('the texts say what is kept', () => {
  expect(doneText({ kind: 'done', endsAtUs: null, kept: 'nothing', problem: null })).toContain('will ask again');
  expect(doneText({ kind: 'done', endsAtUs: null, kept: 'nothing', problem: 'Not saved.' })).toBe('You are logged in.');
  expect(logOutText('X', { wasLoggedIn: true, kept: 'nothing', problem: null })).toBe('You are logged out of X.');
  expect(logOutText('X', { wasLoggedIn: false, kept: 'saved', problem: null })).toContain('Forget login');
  expect(fingerprintText('')).toBe('');
});
