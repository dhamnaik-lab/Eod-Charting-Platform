import { beforeEach, expect, it, vi } from 'vitest';
import { onIntradayImported, type IntradayImportEvent } from '@/features/intraday/intradayImportEvents';
import { chartDataStatus } from '@/features/intraday/chartDataStatus';
import type { BrokerFeedStatus, BrokerOverview, DataSourceOverview, InstrumentKey, PastPricesStatus } from '@/platform';
import { useDataSourceStore } from '../dataSourceStore';
import { pastPricesText } from '../dataSourceTexts';
import { followPastPrices, usePastPricesStore } from '../pastPrices';

const LIVE_DB = { path: 'E:\\Data\\Live One', name: 'Live One' };
const SOURCE: DataSourceOverview = {
  database: LIVE_DB, broker: 'sample', brokerName: 'Sample', watchlist: { id: 3, name: 'My Live' }, confirmed: true,
  feedDatabase: LIVE_DB, savingHours: {}, timeZoneMinutes: 330,
};
const brokers = (phase: BrokerFeedStatus['phase']) => ({ feed: { broker: 'sample', phase } }) as unknown as BrokerOverview;
const PAST: PastPricesStatus = {
  databasePath: LIVE_DB.path, loading: true, symbolsDone: 7, symbolsTotal: 16, changed: [], problemCount: 0, problems: [],
};
const chart = (symbol: string): InstrumentKey => ({ exchange: 'NSE', symbol });

function follow(first: InstrumentKey[]) {
  const state = { shown: first, all: first, tell: (_: PastPricesStatus) => {}, change: () => {} };
  const loadPastPrices = vi.fn(async () => true);
  const stop = followPastPrices(
    { loadPastPrices, onPastPrices: (callback) => { state.tell = callback; return () => {}; } },
    { onScreen: () => state.shown, all: () => state.all, subscribe: (changed) => { state.change = changed; return () => {}; } },
  );
  return { state, loadPastPrices, stop };
}

beforeEach(() => {
  useDataSourceStore.setState({ source: null, brokers: null });
  usePastPricesStore.setState({ past: null });
});

it('asks once for each symbol on screen while the broker is connected here', () => {
  const { state, loadPastPrices, stop } = follow([chart('ABC')]);
  expect(loadPastPrices).not.toHaveBeenCalled();
  useDataSourceStore.setState({ source: SOURCE, brokers: brokers('connecting') });
  expect(loadPastPrices).not.toHaveBeenCalled();
  useDataSourceStore.setState({ brokers: brokers('connected') });
  state.shown = [chart('ABC'), chart('XYZ')];
  state.change();
  state.change();
  expect(loadPastPrices.mock.calls).toEqual([
    [{ databasePath: LIVE_DB.path, exchange: 'NSE', symbol: 'ABC' }],
    [{ databasePath: LIVE_DB.path, exchange: 'NSE', symbol: 'XYZ' }],
  ]);
  // After the end of the connection and a new one, once more. A break of the line is not the end.
  useDataSourceStore.setState({ brokers: brokers('waiting') });
  useDataSourceStore.setState({ brokers: brokers('connected') });
  expect(loadPastPrices).toHaveBeenCalledTimes(2);
  useDataSourceStore.setState({ brokers: brokers('ended') });
  useDataSourceStore.setState({ brokers: brokers('connected') });
  expect(loadPastPrices).toHaveBeenCalledTimes(4);
  stop();
});

it('has only the charts read again whose bars came', () => {
  useDataSourceStore.setState({ source: SOURCE, brokers: brokers('connected') });
  const heard: IntradayImportEvent[] = [];
  const stopHearing = onIntradayImported((event) => heard.push(event));
  const { state, stop } = follow([chart('ABC')]);
  state.tell({ ...PAST, changed: [chart('OTHER')] });
  expect(heard).toEqual([]);
  state.tell({ ...PAST, changed: [chart('ABC'), chart('OTHER')] });
  expect(heard).toEqual([{ newestTicksOnly: false, symbols: new Set(['NSE:ABC']) }]);
  // Once more at the end, for the lists of symbols, and then no more.
  state.tell({ ...PAST, loading: false });
  state.tell({ ...PAST, loading: false });
  expect(heard).toHaveLength(2);
  expect(heard[1].symbols?.size).toBe(0);
  // Bars of another database do not touch these charts.
  state.tell({ ...PAST, databasePath: 'E:\\Other', changed: [chart('ABC')] });
  expect(heard).toHaveLength(2);
  stop();
  stopHearing();
});

it('has the chart of an index read again when bars of its future came', () => {
  useDataSourceStore.setState({ source: SOURCE, brokers: brokers('connected') });
  const heard: IntradayImportEvent[] = [];
  const stopHearing = onIntradayImported((event) => heard.push(event));
  const { state, stop } = follow([{ exchange: 'NSE_INDEX', symbol: 'NIFTY' }, chart('ABC')]);
  state.tell({ ...PAST, changed: [{ exchange: 'NFO', symbol: 'BANKNIFTY-25JAN2027-FUT' }] });
  expect(heard).toEqual([]);
  state.tell({ ...PAST, changed: [{ exchange: 'NFO', symbol: 'NIFTY-25JAN2027-FUT' }] });
  expect(heard).toEqual([{ newestTicksOnly: false, symbols: new Set(['NSE_INDEX:NIFTY']) }]);
  stop();
  stopHearing();
});

it('says how far it is, and what could not be loaded', () => {
  const text = (change: Partial<PastPricesStatus>) => pastPricesText({ ...PAST, ...change }, LIVE_DB.path);
  expect(text({})).toBe('Loading past data: 7 of 16 symbols');
  expect(text({ loading: false })).toBe('Past data is loaded.');
  expect(text({ loading: false, problemCount: 1 })).toContain('1 problem.');
  expect(text({ symbolsTotal: 0 })).toBe('');
  expect(pastPricesText(PAST, 'E:\\Other')).toBe('');
  expect(pastPricesText(null, LIVE_DB.path)).toBe('');
});

it('names the broker whose daily bars a chart shows', () => {
  const status = (adjusted: boolean | null) => chartDataStatus({
    instrument: chart('ABC'), timeframe: 'D', bars: [{ date: '2026-12-28' }], dailyBars: [{ date: '2026-12-28' }],
    feed: null, databasePath: LIVE_DB.path, today: '2026-12-29',
    brokerDays: adjusted === null ? null : { brokerName: 'Definedge', adjusted },
  });
  expect(status(true)?.label).toBe('Daily bars of Definedge, adjusted');
  expect(status(false)?.label).toBe('Daily bars of Definedge');
  expect(status(null)?.label).toBe('End of day');
});
