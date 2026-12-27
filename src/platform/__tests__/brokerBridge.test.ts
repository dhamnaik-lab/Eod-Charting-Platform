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
  await api.removeBroker('sample');
  await api.startBrokerLogin('sample');
  await api.answerBrokerLogin(7, { pin: '1' });
  await api.waitForBrokerBrowser(7);
  await api.endBrokerLogin(null);
  await api.logOutBroker('sample');
  await api.forgetBrokerLogin('sample');
  await api.getDataSource();
  await api.setDataSource({ databasePath: 'E:\\Live', broker: 'sample', watchlist: { id: 3, name: 'My Scanner' } });
  await api.setDataSource({ databasePath: 'E:\\Live', broker: null, watchlist: null });
  await api.connectDataSource('E:\\Live');
  await api.disconnectBroker();
  expect(mock.invoke.mock.calls).toEqual([
    ['get_brokers', undefined],
    ['pick_broker_folder', undefined],
    ['approve_broker', { input: { fingerprint: 'ab' } }],
    ['remove_broker', { input: { id: 'sample' } }],
    ['start_broker_login', { input: { id: 'sample' } }],
    ['answer_broker_login', { input: { login: 7, values: { pin: '1' } } }],
    ['wait_for_broker_browser', { input: { login: 7 } }],
    ['end_broker_login', { input: { login: null } }],
    ['log_out_broker', { input: { id: 'sample' } }],
    ['forget_broker_login', { input: { id: 'sample' } }],
    ['get_data_source', undefined],
    ['set_data_source', { input: { databasePath: 'E:\\Live', broker: 'sample', watchlist: { id: 3, name: 'My Scanner' } } }],
    ['set_data_source', { input: { databasePath: 'E:\\Live', broker: null, watchlist: null } }],
    ['connect_data_source', { input: { databasePath: 'E:\\Live' } }],
    ['disconnect_broker', undefined],
  ]);
});
