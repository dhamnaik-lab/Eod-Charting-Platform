import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  cancelBacktest,
  compareSavedBacktestRuns,
  exportBacktestTearsheetHtml,
  exportBacktestTradesCsv,
  getBacktestAnalytics,
  getSavedBacktestAnalytics,
  isBacktestRunning,
  pageBacktestSymbols,
  pageBacktestTrades,
  startBacktest,
  subscribeToBacktest,
  type BacktestEventHandlers,
} from '@/platform/backtesterBridge';
import type { BacktestRequest } from '@/platform/backtesterContract';

const desktop = vi.hoisted(() => ({
  invoke: vi.fn(),
  listeners: new Map<string, (event: { payload: unknown }) => void>(),
  failOn: '',
}));
vi.mock('@/platform/tauriDesktop', async (importOriginal) => ({
  ...await importOriginal<object>(),
  getTauriCore: async () => ({ invoke: desktop.invoke }),
  getNativeTauriEvent: async () => ({
    listen: async (name: string, handle: (event: { payload: unknown }) => void) => {
      if (name === desktop.failOn) throw new Error('no events here');
      desktop.listeners.set(name, handle);
      return () => desktop.listeners.delete(name);
    },
  }),
}));

const request = { version: 1, runId: 'run', targets: [] } as unknown as BacktestRequest;
const handlers = () => ({
  onProgress: vi.fn<BacktestEventHandlers['onProgress']>(),
  onComplete: vi.fn<BacktestEventHandlers['onComplete']>(),
  onError: vi.fn<BacktestEventHandlers['onError']>(),
});
const send = (name: string, payload: object) => desktop.listeners.get(name)?.({ payload });

beforeEach(() => {
  desktop.invoke.mockReset();
  desktop.listeners.clear();
  desktop.failOn = '';
});

describe('the calls to the engine', () => {
  it('use the names and arguments of its commands', async () => {
    desktop.invoke.mockResolvedValue({});
    await startBacktest(request);
    await cancelBacktest('run');
    await cancelBacktest('run', true);
    await pageBacktestSymbols({ runId: 'run', filter: 'tested', sortBy: 'totalProfit', direction: 'desc', offset: 0, limit: 200 });
    await pageBacktestTrades({ runId: 'run', target: { exchange: 'NSE', symbol: 'TCS' }, offset: 0, limit: 10 });
    await getBacktestAnalytics({ runId: 'run' });
    await getSavedBacktestAnalytics({ expectedDatabasePath: 'E:/db', savedRunId: 'saved-1' });
    await exportBacktestTradesCsv({ expectedDatabasePath: 'E:/db', runId: 'run', strategyName: 'S', scopeText: 'NSE:TCS', suggestedFileName: 's.csv' });
    await exportBacktestTearsheetHtml({ expectedDatabasePath: 'E:/db', savedRunId: 'saved-1', strategyName: 'S', scopeText: 'NSE:TCS', suggestedFileName: 's.html' });
    await compareSavedBacktestRuns({ expectedDatabasePath: 'E:/db', runA: { kind: 'saved', savedRunId: 'a' }, runB: { kind: 'current', runId: 'run' } });
    expect(desktop.invoke.mock.calls).toEqual([
      ['start_backtest', { request }],
      ['cancel_backtest', { payload: { runId: 'run', discard: false } }],
      ['cancel_backtest', { payload: { runId: 'run', discard: true } }],
      ['page_backtest_symbols', { request: { runId: 'run', filter: 'tested', sortBy: 'totalProfit', direction: 'desc', offset: 0, limit: 200 } }],
      ['page_backtest_trades', { request: { runId: 'run', target: { exchange: 'NSE', symbol: 'TCS' }, offset: 0, limit: 10 } }],
      ['get_backtest_analytics', { request: { runId: 'run' } }],
      ['get_saved_backtest_analytics', { input: { expectedDatabasePath: 'E:/db', savedRunId: 'saved-1' } }],
      ['export_backtest_trades_csv', { input: { expectedDatabasePath: 'E:/db', runId: 'run', strategyName: 'S', scopeText: 'NSE:TCS', suggestedFileName: 's.csv' } }],
      ['export_backtest_tearsheet_html', { input: { expectedDatabasePath: 'E:/db', savedRunId: 'saved-1', strategyName: 'S', scopeText: 'NSE:TCS', suggestedFileName: 's.html' } }],
      ['compare_saved_backtest_runs', { input: { expectedDatabasePath: 'E:/db', runA: { kind: 'saved', savedRunId: 'a' }, runB: { kind: 'current', runId: 'run' } } }],
    ]);
  });

  it('throw the errors of the engine as they are, and any other as a text', async () => {
    const refused = { code: 'backtest-refused', message: 'No.', refusals: [{ field: 'entry.rule', code: 'x', message: 'Why.' }] };
    desktop.invoke.mockRejectedValueOnce(refused).mockRejectedValueOnce(new Error('gone')).mockRejectedValueOnce('text');
    await expect(startBacktest(request)).rejects.toEqual(refused);
    await expect(startBacktest(request)).rejects.toEqual({ code: 'backtest-bridge-error', message: 'gone' });
    await expect(startBacktest(request)).rejects.toEqual({ code: 'backtest-bridge-error', message: 'text' });
  });

  it('say whether a backtest is running, and no when that cannot be asked', async () => {
    desktop.invoke.mockResolvedValueOnce({ running: 'backtest' }).mockResolvedValueOnce({ running: 'scan' }).mockResolvedValueOnce({}).mockRejectedValueOnce('gone');
    expect([await isBacktestRunning(), await isBacktestRunning(), await isBacktestRunning(), await isBacktestRunning()]).toEqual([true, false, false, false]);
  });
});

describe('the events of a run', () => {
  it('leave out another run, another version and what comes out of order', async () => {
    const heard = handlers();
    await subscribeToBacktest('run', heard);
    const good = { version: 1, runId: 'run', sequence: 1 };
    send('backtest:progress', { ...good, runId: 'other' });
    send('backtest:progress', { ...good, version: 2 });
    send('backtest:progress', good);
    send('backtest:progress', good);
    send('backtest:complete', { ...good, sequence: 3 });
    send('backtest:error', { ...good, sequence: 2 });
    expect(heard.onProgress.mock.calls).toEqual([[good]]);
    expect(heard.onComplete).toHaveBeenCalledTimes(1);
    expect(heard.onError).not.toHaveBeenCalled();
  });

  it('stop once, and can be stopped again', async () => {
    const heard = handlers();
    const stop = await subscribeToBacktest('run', heard);
    const late = desktop.listeners.get('backtest:complete')!;
    stop();
    stop();
    late({ payload: { version: 1, runId: 'run', sequence: 1 } });
    expect(desktop.listeners.size).toBe(0);
    expect(heard.onComplete).not.toHaveBeenCalled();
  });

  it('cannot be half listened to', async () => {
    desktop.failOn = 'backtest:complete';
    await expect(subscribeToBacktest('run', handlers())).rejects.toMatchObject({ message: 'no events here' });
    expect(desktop.listeners.size).toBe(0);
  });
});

/** `name: type` of each field, by the name of the Rust struct. */
function rustStructs(source: string): Map<string, string[]> {
  const camel = (name: string) => name.replace(/_([a-z])/g, (_, letter: string) => letter.toUpperCase());
  return new Map([...source.matchAll(/pub struct (\w+) \{([\s\S]*?)\n\}/g)].map(([, name, body]) =>
    [name!, [...body!.matchAll(/^ {4}pub (\w+):/gm)].map(([, field]) => camel(field!))]));
}

function typescriptInterface(source: string, name: string): string[] {
  const match = new RegExp(`interface ${name}(?: extends (\\w+))? \\{([\\s\\S]*?)\\n\\}`).exec(source);
  if (!match) throw new Error(`${name} is missing`);
  return [...(match[1] ? typescriptInterface(source, match[1]) : []), ...[...match[2]!.matchAll(/^ {2}(\w+)\??:/gm)].map(([, field]) => field!)];
}

describe('the types of the contract', () => {
  const read = (path: string) => readFileSync(resolve(process.cwd(), path), 'utf8');
  const rust = rustStructs(read('src-tauri-shell/src/backtester/contract.rs'));
  const typescript = read('src/platform/backtesterContract.ts');
  const pairs = {
    BacktestRequestV1: 'BacktestRequest', TargetV1: 'BacktestTarget', BacktestUniverseV1: 'BacktestUniverse', EntryFiltersV1: 'BacktestEntryFilters',
    TradeRulesV1: 'BacktestTradeRules', RefusalV1: 'BacktestRefusal',
    BacktestErrorV1: 'BacktestError', BacktestStartedV1: 'BacktestStarted', BacktestCancelledV1: 'BacktestCancelled',
    BacktestCapabilitiesV1: 'BacktestCapabilities', FiguresV1: 'BacktestFigures', RatesV1: 'BacktestRates', BuyAndHoldV1: 'BacktestBuyAndHold',
    BuyAndHoldBaselineV1: 'BacktestBuyAndHoldBaseline', SameDaysBaselineV1: 'BacktestSameDaysBaseline', BaselinesV1: 'BacktestBaselines',
    SymbolResultV1: 'BacktestSymbolResult', BacktestProgressEventV1: 'BacktestProgressEvent',
    BacktestCompleteEventV1: 'BacktestCompleteEvent', BacktestErrorEventV1: 'BacktestErrorEvent', TradeV1: 'BacktestTrade',
    TradePageRequestV1: 'BacktestTradePageRequest', TradePageV1: 'BacktestTradePage',
    SymbolPageRequestV1: 'BacktestSymbolPageRequest', SymbolPageV1: 'BacktestSymbolPage',
    SaveBacktestRunInputV1: 'SaveBacktestRunInput', SavedRunsDatabaseInputV1: 'SavedRunsDatabaseInput',
    OpenSavedBacktestRunInputV1: 'OpenSavedBacktestRunInput', RenameSavedBacktestRunInputV1: 'RenameSavedBacktestRunInput',
    DeleteSavedBacktestRunInputV1: 'DeleteSavedBacktestRunInput', SavedSymbolPageRequestV1: 'SavedSymbolPageRequest',
    SavedTradePageRequestV1: 'SavedTradePageRequest', SavedBacktestRunSummaryV1: 'SavedBacktestRunSummary',
    OpenedSavedBacktestRunV1: 'OpenedSavedBacktestRun', SavedRunDeletedV1: 'SavedRunDeleted',
    ExitBreakdownEntryV1: 'BacktestExitBreakdownEntry', CurvePointV1: 'BacktestCurvePoint',
    MonthlyProfitV1: 'BacktestMonthlyProfit', HistogramBinV1: 'BacktestHistogramBin',
    MaeMfePointV1: 'BacktestMaeMfePoint', BacktestAnalyticsV1: 'BacktestAnalytics',
    BacktestAnalyticsRequestV1: 'BacktestAnalyticsRequest', SavedBacktestAnalyticsInputV1: 'SavedBacktestAnalyticsInput',
    ExportBacktestInputV1: 'ExportBacktestInput', ExportBacktestResultV1: 'ExportBacktestResult',
    CompareBacktestRunsInputV1: 'CompareBacktestRunsInput', CompareRunSideV1: 'CompareRunSide',
    CompareDeltasV1: 'CompareDeltas', BacktestComparisonV1: 'BacktestComparison',
  };

  it.each(Object.entries(pairs))('%s has the fields of %s', (theirs, ours) => {
    expect(rust.get(theirs)?.length).toBeGreaterThan(0);
    expect(typescriptInterface(typescript, ours).sort()).toEqual([...rust.get(theirs)!].sort());
  });
});
