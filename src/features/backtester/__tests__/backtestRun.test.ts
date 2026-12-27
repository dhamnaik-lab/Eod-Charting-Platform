import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DATABASE_CHANGED_MESSAGE, discardOnDatabaseChange, readTradesOf, useBacktestRun } from '@/features/backtester/backtestRun';
import type { BacktestScope } from '@/features/backtester/runScope';
import type { BacktestEventHandlers } from '@/platform/backtesterBridge';
import type { BacktestCompleteEvent, BacktestRequest, BacktestSymbolResult, BacktestTradeRow } from '@/platform';
import { useUiStore } from '@/store/uiStore';

const engine = vi.hoisted(() => ({
  start: vi.fn(), cancel: vi.fn(), page: vi.fn(), pageSymbols: vi.fn(), analytics: vi.fn(), stop: vi.fn(),
  heard: null as BacktestEventHandlers | null,
  subscribe: vi.fn(),
}));
vi.mock('@/platform', async (importOriginal) => ({
  ...await importOriginal<object>(),
  startBacktest: engine.start,
  cancelBacktest: engine.cancel,
  pageBacktestSymbols: engine.pageSymbols,
  pageBacktestTrades: engine.page,
  getBacktestAnalytics: engine.analytics,
  subscribeToBacktest: engine.subscribe,
}));

const target = { exchange: 'NSE', symbol: 'TCS' };
const scope: BacktestScope = { kind: 'chart', target };
const request = (runId: string) => ({ version: 1, runId, targets: [target] }) as unknown as BacktestRequest;
const started = { notes: ['A note.'] };
const complete = (patch: Partial<BacktestCompleteEvent> = {}) =>
  ({ cancelled: false, notes: ['A note.', 'Another.'], keptTrades: 0, figures: { closedTrades: 0 }, ...patch }) as BacktestCompleteEvent;
const trades = (count: number, from = 0) => Array.from({ length: count }, (_, index) => ({ entryDate: from + index }) as BacktestTradeRow);
const symbolsPage = (count: number, total = count, from = 0) => ({
  runId: 'one',
  total,
  offset: from,
  cancelled: false,
  symbols: Array.from({ length: count }, (_, index) => ({ exchange: 'NSE', symbol: `S${from + index}` }) as BacktestSymbolResult),
});
const state = () => useBacktestRun.getState();
const start = (runId: string) => state().start(request(runId), 'E:\\DB', 'EMA cross', scope);

beforeEach(() => {
  vi.resetAllMocks();
  engine.start.mockResolvedValue(started);
  engine.cancel.mockResolvedValue({});
  engine.pageSymbols.mockResolvedValue(symbolsPage(1));
  engine.analytics.mockResolvedValue({ runId: 'one', closedTrades: 0, equityCurve: [], drawdownCurve: [], maxDrawdown: 0, monthlyReturns: [], returnHistogram: [], maeMfePoints: [], maeMfeTotalCount: 0, maeMfeSampled: false, tradesCut: false, cancelled: false, isIntraday: false });
  engine.subscribe.mockImplementation(async (_runId: string, handlers: BacktestEventHandlers) => {
    engine.heard = handlers;
    return engine.stop;
  });
  useBacktestRun.setState({ run: null, error: null });
  useUiStore.setState({ backtestChartOverlay: null });
});

describe('a run', () => {
  it('listens before it starts, and ends with its figures, first symbol page, and first trades', async () => {
    engine.pageSymbols.mockResolvedValue({ runId: 'one', total: 1, offset: 0, cancelled: false, symbols: [{ exchange: 'NSE', symbol: 'TCS' }] });
    engine.page.mockResolvedValue({ trades: trades(2), total: 2 });
    await start('one');
    expect(engine.subscribe.mock.invocationCallOrder[0]).toBeLessThan(engine.start.mock.invocationCallOrder[0]!);
    engine.heard!.onProgress({ completed: 0, total: 1 } as never);
    expect(state().run).toMatchObject({ phase: 'running', progress: { completed: 0, total: 1 }, notes: ['A note.'], scope });
    engine.heard!.onComplete(complete({ keptTrades: 2 }));
    await vi.waitFor(() => expect(state().run?.trades).toHaveLength(2));
    await vi.waitFor(() => expect(state().run?.symbols).toHaveLength(1));
    expect(state().run).toMatchObject({ phase: 'ended', symbols: [{ exchange: 'NSE', symbol: 'TCS' }], symbolTotal: 1, notes: ['A note.', 'Another.'], tradeTotal: 2 });
    expect(engine.stop).toHaveBeenCalled();
  });

  it('pages symbols and re-queries when filter or sort changes', async () => {
    engine.pageSymbols
      .mockResolvedValueOnce(symbolsPage(200, 3_000, 0))
      .mockResolvedValueOnce(symbolsPage(200, 3_000, 200))
      .mockResolvedValueOnce(symbolsPage(50, 50, 0));
    await start('one');
    engine.heard!.onComplete(complete());
    await vi.waitFor(() => expect(state().run?.symbols).toHaveLength(200));
    expect(state().run?.symbolTotal).toBe(3_000);
    await state().loadMoreSymbols();
    expect(state().run?.symbols).toHaveLength(400);
    expect(engine.pageSymbols).toHaveBeenLastCalledWith({
      runId: 'one', filter: 'all', sortBy: 'listOrder', direction: 'asc', offset: 200, limit: 200,
    });
    await state().setSymbolQuery({ filter: 'tested', sortBy: 'totalProfit', direction: 'desc' });
    expect(state().run?.symbols).toHaveLength(50);
    expect(engine.pageSymbols).toHaveBeenLastCalledWith({
      runId: 'one', filter: 'tested', sortBy: 'totalProfit', direction: 'desc', offset: 0, limit: 200,
    });
  });

  it('keeps the notes of its end when that comes before the answer to the start', async () => {
    engine.start.mockImplementation(async () => { engine.heard!.onComplete(complete()); return started; });
    await start('fast');
    expect(state().run).toMatchObject({ phase: 'ended', notes: ['A note.', 'Another.'] });
  });

  it('shows why it was refused, and stops listening', async () => {
    const refused = { code: 'backtest-refused', message: 'No.', refusals: [{ field: 'entry.rule', code: 'x', message: 'Why.' }] };
    engine.start.mockRejectedValue(refused);
    await start('one');
    expect(state()).toMatchObject({ run: null, error: refused });
    expect(engine.stop).toHaveBeenCalled();
  });

  it('does not start when its events cannot be heard', async () => {
    engine.subscribe.mockRejectedValue({ code: 'backtest-bridge-error', message: 'no events' });
    await start('one');
    expect(engine.start).not.toHaveBeenCalled();
    expect(state()).toMatchObject({ run: null, error: { message: 'no events' } });
  });

  it('leaves the last result and its marks when the next one is refused', async () => {
    await start('one');
    engine.heard!.onComplete(complete());
    await vi.waitFor(() => expect(state().run?.symbolsLoading).toBe(false));
    const { run } = state();
    const marks = { runId: 'one', instrument: target, databasePath: 'E:\\DB', trades: [] };
    useUiStore.setState({ backtestChartOverlay: marks });
    engine.start.mockRejectedValue({ code: 'busy', message: 'The Scanner is running a scan.' });
    await start('two');
    expect(state()).toMatchObject({ run, error: { message: 'The Scanner is running a scan.' } });
    expect(useUiStore.getState().backtestChartOverlay).toBe(marks);
    state().discard();
    expect(engine.cancel).toHaveBeenLastCalledWith('one', true);
  });

  it('lets go of the last result too when the window closes during a start that is refused', async () => {
    await start('one');
    engine.heard!.onComplete(complete());
    let refuse: (reason: unknown) => void = () => undefined;
    engine.start.mockReturnValue(new Promise((_resolve, reject) => { refuse = reject; }));
    const starting = start('two');
    await vi.waitFor(() => expect(engine.start).toHaveBeenCalledTimes(2));
    state().discard();
    refuse({ code: 'busy', message: 'x' });
    await starting;
    expect(state()).toMatchObject({ run: null, error: null });
    expect(engine.cancel.mock.calls).toEqual([['two', true], ['one', true]]);
  });

  it('lets go of the last result when the window closes before its events can be heard', async () => {
    await start('one');
    engine.heard!.onComplete(complete());
    let hear: (stop: () => void) => void = () => undefined;
    engine.subscribe.mockReturnValue(new Promise((resolve) => { hear = resolve; }));
    const starting = start('two');
    state().discard();
    hear(engine.stop);
    await starting;
    expect(engine.start).toHaveBeenCalledTimes(1);
    expect(engine.cancel.mock.calls).toEqual([['two', true], ['one', true]]);
  });

  it('can load more trades of the last result after a refused start, and adds no page twice', async () => {
    engine.page.mockResolvedValueOnce({ trades: trades(500), total: 700 });
    await start('one');
    engine.heard!.onComplete(complete({ keptTrades: 700 }));
    await vi.waitFor(() => expect(state().run?.trades).toHaveLength(500));
    let answer: (page: unknown) => void = () => undefined;
    engine.page.mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }));
    const late = state().loadMoreTrades();
    engine.start.mockRejectedValue({ code: 'busy', message: 'x' });
    await start('two');
    expect(state().run).toMatchObject({ runId: 'one', tradesLoading: false });
    engine.page.mockResolvedValue({ trades: trades(200, 500), total: 700 });
    await state().loadMoreTrades();
    answer({ trades: trades(200, 500), total: 700 });
    await late;
    expect(state().run?.trades).toHaveLength(700);
  });

  it('is not started while another one is running', async () => {
    await start('one');
    await start('two');
    expect(engine.start).toHaveBeenCalledTimes(1);
    expect(state().run?.runId).toBe('one');
  });

  it('takes the marks of the last one off the chart', async () => {
    useUiStore.setState({ backtestChartOverlay: { runId: 'old', instrument: target, databasePath: null, trades: [] } });
    await start('one');
    expect(useUiStore.getState().backtestChartOverlay).toBeNull();
  });
});

describe('a cancel', () => {
  it('that comes before the run is let in is sent again after the answer to the start', async () => {
    let letIn: (value: unknown) => void = () => undefined;
    engine.start.mockReturnValue(new Promise((resolve) => { letIn = resolve; }));
    const starting = start('one');
    await vi.waitFor(() => expect(engine.start).toHaveBeenCalled());
    state().cancel();
    expect(engine.cancel).toHaveBeenCalledTimes(1);
    letIn(started);
    await starting;
    expect(engine.cancel.mock.calls).toEqual([['one', false], ['one', false]]);
    engine.heard!.onComplete(complete({ cancelled: true }));
    expect(state().run).toMatchObject({ phase: 'ended', complete: { cancelled: true } });
  });

  it('is not sent again when none was asked for', async () => {
    await start('one');
    expect(engine.cancel).not.toHaveBeenCalled();
  });
});

describe('a run that is let go', () => {
  it('is let go in the engine too, also when the window closes before the run is let in', async () => {
    let letIn: (value: unknown) => void = () => undefined;
    engine.start.mockReturnValue(new Promise((resolve) => { letIn = resolve; }));
    const starting = start('one');
    await vi.waitFor(() => expect(engine.start).toHaveBeenCalled());
    state().discard();
    letIn(started);
    await starting;
    expect(engine.cancel.mock.calls).toEqual([['one', true], ['one', true]]);
    expect(engine.stop).toHaveBeenCalled();
    engine.heard!.onComplete(complete({ keptTrades: 5 }));
    expect(state()).toMatchObject({ run: null, error: null });
    expect(engine.page).not.toHaveBeenCalled();
  });

  it('is let go when another database becomes active, with its marks, and says so', async () => {
    let tell: (chart: { snapshot: { activeDatabasePath: string | null } | null }) => void = () => undefined;
    const stopWatching = vi.fn();
    const charts = { getState: () => ({}), subscribe: (listener: typeof tell) => { tell = listener; return stopWatching; } };
    expect(discardOnDatabaseChange(charts)).toBe(stopWatching);
    await start('one');
    useUiStore.setState({ backtestChartOverlay: { runId: 'one', instrument: target, databasePath: 'E:\\DB', trades: [] } });
    tell({ snapshot: { activeDatabasePath: 'E:\\DB' } });
    expect(state().run?.runId).toBe('one');
    tell({ snapshot: { activeDatabasePath: 'E:\\OTHER' } });
    expect(state()).toMatchObject({ run: null, error: { message: DATABASE_CHANGED_MESSAGE } });
    expect(engine.cancel).toHaveBeenCalledWith('one', true);
    expect(useUiStore.getState().backtestChartOverlay).toBeNull();
    engine.heard!.onComplete(complete());
    expect(state().run).toBeNull();
  });

  it('is let go when the engine says that the database changed', async () => {
    await start('one');
    engine.heard!.onError({ code: 'backtest-database-changed', message: 'x' } as never);
    expect(state()).toMatchObject({ run: null, error: { message: DATABASE_CHANGED_MESSAGE } });
  });
});

describe('the trades', () => {
  it('come page after page, and a page that fails can be asked for again', async () => {
    engine.page.mockResolvedValueOnce({ trades: trades(500), total: 700 });
    await start('one');
    engine.heard!.onComplete(complete({ keptTrades: 700 }));
    await vi.waitFor(() => expect(state().run?.trades).toHaveLength(500));
    engine.page.mockRejectedValueOnce({ code: 'x', message: 'busy' });
    await state().loadMoreTrades();
    expect(state().run).toMatchObject({ tradesError: 'busy', tradesLoading: false });
    engine.page.mockResolvedValueOnce({ trades: trades(200, 500), total: 700 });
    await state().loadMoreTrades();
    expect(engine.page).toHaveBeenLastCalledWith({
      runId: 'one',
      filter: { kind: 'all' },
      sortBy: 'chronological',
      direction: 'asc',
      offset: 500,
      limit: 500,
    });
    expect(state().run).toMatchObject({ tradesError: '' });
    expect(state().run?.trades.map(({ entryDate }) => entryDate)).toEqual(trades(700).map(({ entryDate }) => entryDate));
    await state().loadMoreTrades();
    expect(engine.page).toHaveBeenCalledTimes(3);
  });

  it('of one symbol are read to the end for the chart', async () => {
    engine.page.mockResolvedValueOnce({ trades: trades(1_000), total: 1_500 }).mockResolvedValueOnce({ trades: trades(500, 1_000), total: 1_500 });
    expect(await readTradesOf('one', target)).toHaveLength(1_500);
    expect(engine.page).toHaveBeenLastCalledWith({ runId: 'one', target, offset: 1_000, limit: 1_000 });
  });
});
