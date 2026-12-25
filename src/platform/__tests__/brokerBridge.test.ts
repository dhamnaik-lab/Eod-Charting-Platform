import { afterEach, expect, it, vi } from 'vitest';

// Broker section, steps 3 and 4: the renderer side of the page Settings > Brokers.

const mock = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: mock.invoke }));
afterEach(() => { vi.unstubAllGlobals(); vi.resetAllMocks(); vi.resetModules(); });

it('sends each broker command with its contract', async () => {
  vi.stubGlobal('window', { __TAURI_INTERNALS__: {} });
  const api = (await import('../tauriDesktop')).getTauriDesktopApi()!;
  await api.getBrokers();
  await api.pickBrokerFolder();
  await api.approveBroker('ab');
  await api.setBrokersOn(true);
  await api.setBrokerEnabled('sample', true);
  await api.removeBroker('sample');
  await api.startBrokerLogin('sample');
  await api.answerBrokerLogin(7, { pin: '1' });
  await api.waitForBrokerBrowser(7);
  await api.endBrokerLogin(null);
  await api.logOutBroker('sample');
  await api.forgetBrokerLogin('sample');
  await api.useBrokerForLivePrices('sample', true);
  await api.setBrokerWatchlist('sample', { id: 3, name: 'My Scanner' });
  await api.setBrokerWatchlist('sample', null);
  await api.connectBroker('sample');
  await api.disconnectBroker();
  expect(mock.invoke.mock.calls).toEqual([
    ['get_brokers', undefined],
    ['pick_broker_folder', undefined],
    ['approve_broker', { input: { fingerprint: 'ab' } }],
    ['set_brokers_on', { input: { on: true } }],
    ['set_broker_enabled', { input: { id: 'sample', enabled: true } }],
    ['remove_broker', { input: { id: 'sample' } }],
    ['start_broker_login', { input: { id: 'sample' } }],
    ['answer_broker_login', { input: { login: 7, values: { pin: '1' } } }],
    ['wait_for_broker_browser', { input: { login: 7 } }],
    ['end_broker_login', { input: { login: null } }],
    ['log_out_broker', { input: { id: 'sample' } }],
    ['forget_broker_login', { input: { id: 'sample' } }],
    ['use_broker_for_live_prices', { input: { id: 'sample', used: true } }],
    ['set_broker_watchlist', { input: { id: 'sample', watchlist: { id: 3, name: 'My Scanner' } } }],
    ['set_broker_watchlist', { input: { id: 'sample', watchlist: null } }],
    ['connect_broker', { input: { id: 'sample' } }],
    ['disconnect_broker', undefined],
  ]);
});
