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
  await api.renewLiveSymbols('E:\\Live', true);
  await api.loadPastPrices({ databasePath: 'E:\\Live', exchange: 'NSE', symbol: 'X' });
  await api.saveAllPricesToday('E:\\Live');
  await api.setSavingHours({ databasePath: 'E:\\Live', exchange: 'NSE', hours: { startMinute: 555, endMinute: 945 } });
  await api.setDatabaseTimeZone('E:\\Live', 330);
  await api.getSymbolManager();
  await api.loadBrokerSymbols('E:\\Live');
  await api.searchBrokerSymbols({ databasePath: 'E:\\Live', text: 'nifty', kind: 'index', exchange: null });
  await api.addBrokerSymbols({ databasePath: 'E:\\Live', codes: ['NSE|1'], watchlistId: 3 });
  await api.decideBrokerSymbol({ databasePath: 'E:\\Live', exchange: 'NSE', symbol: 'X', decision: 'yes', code: 'NSE|1' });
  await api.getSymbolDeletePreview({ databasePath: 'E:\\Live', exchange: 'NSE', symbol: 'X' });
  await api.deleteDatabaseSymbol({ databasePath: 'E:\\Live', exchange: 'NSE', symbol: 'X', confirmSymbol: 'x' });
  await api.getLiveSymbolPrices();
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
    ['renew_live_symbols', { input: { databasePath: 'E:\\Live', linksChanged: true } }],
    ['load_past_prices', { input: { databasePath: 'E:\\Live', exchange: 'NSE', symbol: 'X' } }],
    ['save_all_prices_today', { input: { databasePath: 'E:\\Live' } }],
    ['set_saving_hours', {
      input: { databasePath: 'E:\\Live', exchange: 'NSE', hours: { startMinute: 555, endMinute: 945 } },
    }],
    ['set_database_time_zone', { input: { databasePath: 'E:\\Live', utcOffsetMinutes: 330 } }],
    ['get_symbol_manager', undefined],
    ['load_broker_symbols', { input: { databasePath: 'E:\\Live' } }],
    ['search_broker_symbols', { input: { databasePath: 'E:\\Live', text: 'nifty', kind: 'index', exchange: null } }],
    ['add_broker_symbols', { input: { databasePath: 'E:\\Live', codes: ['NSE|1'], watchlistId: 3 } }],
    ['decide_broker_symbol', {
      input: { databasePath: 'E:\\Live', exchange: 'NSE', symbol: 'X', decision: 'yes', code: 'NSE|1' },
    }],
    ['get_symbol_delete_preview', { input: { databasePath: 'E:\\Live', exchange: 'NSE', symbol: 'X' } }],
    ['delete_database_symbol', {
      input: { databasePath: 'E:\\Live', exchange: 'NSE', symbol: 'X', confirmSymbol: 'x' },
    }],
    ['get_live_symbol_prices', undefined],
    ['disconnect_broker', undefined],
  ]);
});
