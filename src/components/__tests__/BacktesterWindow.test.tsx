import { readdirSync, readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BacktesterResults } from '@/components/BacktesterResults';
import { RunSection, SavedRunsSection, StrategySection } from '@/components/BacktesterWindow';
import type { BacktestRun } from '@/features/backtester/backtestRun';
import { compactMoneyText, dateText, moneyLabel, moneyText, percentText } from '@/features/backtester/formatBacktest';
import {
  EXCHANGE_SERIES_WARNING,
  EXCHANGE_STOPPED_INCLUDED_WARNING,
  EXCHANGE_STOPPED_WARNING,
  LIST_STUDY_WARNING,
  WATCHLIST_SURVIVORSHIP_WARNING,
  describeScope,
  exchangeOfScopeText,
} from '@/features/backtester/runScope';
import { newStrategy, type BacktestStrategy } from '@/features/backtester/strategyRequest';
import { buildAppMenuBar } from '@/features/app/appMenuModel';
import { dispatchMenuCommand, type MenuRouterChartHandle } from '@/features/app/menuCommandRouter';
import type { OwnIntradayRule } from '@/features/scanner/ownSignalRules';
import type { BacktestCompleteEvent, BacktestFigures, BacktestRefusal, BacktestTradeRow } from '@/platform';
import { moneyStyleOf } from '@/plugins/exchangeProfiles';
import { useUiStore } from '@/store/uiStore';

const nothing = vi.fn();
const text = (html: string) => html.replace(/<[^>]+>/g, '|').replace(/\|+/g, '|').replaceAll('&quot;', '"').replaceAll('&#x27;', "'");
const read = (path: string) => readFileSync(path, 'utf8');

const label = 'Adjusted prices (Split + Bonus + Demerger + Rights). Price return, dividends not included.';
const figures: BacktestFigures = {
  closedTrades: 2, openAtEnd: 1, wins: 1, losses: 1, unchanged: 0, entriesWithoutRange: 3, signalsOnLastBar: 0, signalsWhileInPosition: 4,
  exitsThatWaited: 1, waitedBars: 2, totalProfit: -1_234.5, averageBarsHeld: 7.25, barsInPositionPct: 12.5, exitBreakdown: [], rates: null, note: 'too few to judge',
};
const trade: BacktestTradeRow = {
  exchange: 'NSE', symbol: 'TCS', builtBars: false, signalDate: 20260101, entryDate: 20260102, entryPrice: 1_234.5, entryRawPrice: 2_469, exitSignalDate: null,
  exitDate: 20260112, exitPrice: 1_172.78, exitRawPrice: 2_350, exitRawPriceOf: 'close', reason: 'stop', barsHeld: 7, waitedBars: 0, returnPct: -5.19, profit: -5_189.81, dividendCash: null, dividendDuringTrade: true,
};
const run = (patch: Partial<BacktestRun> = {}, complete: Partial<BacktestCompleteEvent> = {}): BacktestRun => ({
  runId: 'run', databasePath: 'E:\\DB', scope: { kind: 'chart', target: { exchange: 'NSE', symbol: 'TCS' } },
  request: { fromDate: 20150101 } as BacktestRun['request'], strategyName: 'EMA cross', phase: 'ended', cancelRequested: false, progress: null, notes: ['A note of the engine.'],
  symbols: [{
    exchange: 'NSE', symbol: 'TCS', status: 'tested', priceLabel: label, builtBars: false, cut: true, stoppedTrading: false, firstDate: 20050103, lastDate: 20260112, testBars: 5_000, tradeCount: 3, entriesUnderTurnover: 0, entriesAfterSquareOff: 0, unclosedDayTrades: 0, unclosedDayValue: 0, tradesWithDividend: 1, dividendsUnpriced: 0, figures,
    buyAndHold: { entryDate: 20050104, entryPrice: 50, lastDate: 20260112, lastClose: 1_200, returnPct: 2_295.2, profit: 2_295_200 },
  }],
  symbolTotal: 1, symbolFilter: 'all', symbolSortBy: 'listOrder', symbolDirection: 'asc', symbolsLoading: false, symbolsError: '',
  complete: {
    cancelled: false, priceLabel: label, notes: [], symbols: { requested: 1, tested: 1, noBars: 0, refused: 0 },
    figures, baselines: { buyAndHold: { averageReturnPct: 2_295.2, symbolCount: 1 }, sameDays: { tradeCount: 2, symbolCount: 1, averageReturnPct: null, note: 'too few to judge' } },
    entriesUnderTurnover: 0, entriesAfterSquareOff: 0, unclosedDayTrades: 0, unclosedDayValue: 0, tradesWithDividend: 1, dividendsUnpriced: 0, calculatedSymbols: 0, builtSymbols: 0, builtSymbolsExcluded: 0, symbolsWithoutBars: 0,
    cutSymbols: 1, inactiveWithoutSeriesSkipped: 0, stoppedTradingTrades: 0, stoppedTradingProfit: 0, tradeCount: 3, keptTrades: 3, tradesCut: false, ...complete,
  } as BacktestCompleteEvent,
  trades: [trade, { ...trade, entryDate: 20260112, reason: 'open-at-end', returnPct: null, profit: null, entryRawPrice: null, dividendDuringTrade: false }], tradeTotal: 3,
  tradeFilter: { kind: 'all' }, tradeSortBy: 'chronological', tradeDirection: 'asc', selectedTradeKey: null,
  tradesLoading: false, tradesError: '',
  analytics: null, analyticsLoading: false, analyticsError: '', ...patch,
});
const results = (patch: Partial<Parameters<typeof BacktesterResults>[0]> = {}) => text(renderToStaticMarkup(
  <BacktesterResults
    run={run()}
    errorText=""
    strategyChanged={false}
    marksShown={false}
    marksNote=""
    onShowOnChart={nothing}
    onHideMarks={nothing}
    onLoadMoreSymbols={nothing}
    onSymbolQuery={nothing}
    onLoadMore={nothing}
    {...patch}
  />,
));

describe('the results', () => {
  it('show the label, the figures and the trades as the engine gave them', () => {
    const shown = results();
    expect(shown).toContain(`|${label}|`);
    expect(shown).toContain('|A note of the engine.|');
    for (const figure of ['Closed trades|2', 'Wins|1', 'Losses|1', 'Still open at the end|1', 'Total profit|-₹1,234.50', 'Average bars held|7.3', 'Bars in a position|12.50%',
      'Entries not filled, one price all day|3', 'Entry signals while in a position|4', 'Exits that had to wait|1 (2 bars in all)', 'Win rate and averages|too few to judge']) {
      expect(shown).toContain(`|${figure}|`);
    }
    expect(shown).toContain('Buy and hold, after the same costs: 2,295.20%, ₹22,95,200.00.');
    expect(shown).toContain('|NSE:TCS|2026-01-02|1,234.50|2,469.00|2026-01-12|1,172.78|2,350.00 (close)|Stop|7|–|–|-5.19%|-₹5,189.81|A dividend was paid during this trade and is not in the return.|');
    expect(shown).toContain('|NSE:TCS|2026-01-12|1,234.50|–|2026-01-12, last bar|1,172.78|2,350.00 (close)|Still open|7|–|–|–|–|');
    expect(shown).toContain('Only the latest 20,000 daily bars were read. Symbols with older bars: 1.');
    expect(shown).toContain('|Showing 2 of 3 trades.|Show more|');
  });

  it('renders V2 trade filter/sort controls and export buttons', () => {
    const shown = results({
      onTradeQuery: nothing,
      onExportCsv: nothing,
      onExportHtml: nothing,
    });
    expect(shown).toContain('Export CSV');
    expect(shown).toContain('Export Tearsheet (HTML)');
    expect(shown).toContain('All trades');
    expect(shown).toContain('MAE %');
    expect(shown).toContain('MFE %');
  });

  it('renders V5 regime and close price filter notes when entries were blocked', () => {
    const shown = results({
      run: run({}, { entriesBlockedByRegime: 12, entriesOutsidePriceFilter: 4, conflictingLongShortSignals: 2 }),
    });
    expect(shown).toContain('Entry signals blocked by market regime filter (including missing benchmark dates): 12.');
    expect(shown).toContain('Entry signals skipped outside close price filter: 4.');
    expect(shown).toContain('Simultaneous long and short entry signals skipped: 2.');
  });

  it('show no rate under 30 trades, and the rates with the range from there on', () => {
    expect(results()).not.toMatch(/Win rate\|60/);
    expect(results()).toContain('Baseline 2 — Same days: too few to judge');
    const rates = { winRatePct: 60, winRateLowPct: 42.32, winRateHighPct: 75.41, averageWinPct: 5, averageLossPct: -3, expectancyPct: 1.8, largestFall: 8_000 };
    const shown = results({
      run: run(
        { symbols: [{ ...run().symbols[0]!, figures: { ...figures, closedTrades: 30, rates, note: undefined } }] },
        {
          figures: { ...figures, closedTrades: 30, rates, note: undefined },
          baselines: {
            buyAndHold: { averageReturnPct: 14.5, symbolCount: 10 },
            sameDays: { tradeCount: 30, symbolCount: 10, averageReturnPct: 0.9 },
          },
        },
      ),
    });
    expect(shown).toContain('|Win rate|60.00% (95% range 42.32% to 75.41%)|');
    expect(shown).toContain('|Expected for each trade|1.80%|Largest fall of the running profit|₹8,000.00|');
    expect(shown).toContain('Baseline 1 — Buy and hold (10 symbols): 14.50%');
    expect(shown).toContain('Baseline 2 — Same days (10 symbols, 30 trades): 0.90% (strategy average: 1.80%)');
    expect(shown).not.toContain('too few to judge');

    const withDividends = results({
      run: run(
        { trades: [{ ...trade, dividendCash: 5.5 }] },
        {
          priceLabel: 'Adjusted prices (Split + Bonus + Demerger + Rights). Dividends included as cash, before tax.',
          figures: { ...figures, closedTrades: 30, rates, note: undefined },
          dividendsUnpriced: 2,
          priceOnlyAverageReturnPct: 1.45,
          baselines: {
            buyAndHold: { averageReturnPct: 14.5, symbolCount: 10 },
            sameDays: { tradeCount: 30, symbolCount: 10, averageReturnPct: 0.9 },
          },
        },
      ),
    });
    expect(withDividends).toContain('Baseline 2 — Same days (10 symbols, 30 trades): 0.90% (strategy average without dividends: 1.45%)');
    expect(withDividends).toContain('Dividends during trades not added (missing raw bar or cash amount): 2.');
    expect(withDividends).toContain('Dividend cash included: 5.50/share.');
  });

  it('draws at most 200 symbol rows at first for a 3,000-symbol run and shows Load more', () => {
    const firstPage = Array.from({ length: 200 }, (_, i) => ({
      ...run().symbols[0]!,
      symbol: `SYM${i}`,
    }));
    const html = renderToStaticMarkup(
      <BacktesterResults
        run={run(
          {
            scope: { kind: 'exchange', exchange: 'NSE', seriesIn: ['EQ'] },
            symbols: firstPage,
            symbolTotal: 3_000,
          },
          { symbols: { requested: 3_000, tested: 3_000, noBars: 0, refused: 0 } },
        )}
        errorText=""
        strategyChanged={false}
        marksShown={false}
        marksNote=""
        onShowOnChart={nothing}
        onHideMarks={nothing}
        onLoadMoreSymbols={nothing}
        onSymbolQuery={nothing}
        onLoadMore={nothing}
      />,
    );
    const symbolsTable = /aria-label="Symbols of this run"[\s\S]*?<tbody>([\s\S]*?)<\/tbody>/.exec(html)![1]!;
    expect(symbolsTable.match(/<tr>/g)?.length).toBe(200);
    expect(text(html)).toContain('Showing 200 of 3,000 symbols.|Load more');
  });

  it('shows the required warnings of section 4.5 for watchlists and exchanges, and hides baselines when cancelled', () => {
    const watchlistHtml = results({
      run: run({ scope: { kind: 'watchlists', watchlistIds: [1], watchlistNames: ['Core'], targets: [{ exchange: 'NSE', symbol: 'TCS' }] } }),
    });
    expect(watchlistHtml).toContain(LIST_STUDY_WARNING);
    expect(watchlistHtml).toContain(WATCHLIST_SURVIVORSHIP_WARNING);

    const exchangeHtml = results({
      run: run({ scope: { kind: 'exchange', exchange: 'NSE', seriesIn: ['EQ'] } }),
    });
    expect(exchangeHtml).toContain(LIST_STUDY_WARNING);
    expect(exchangeHtml).toContain(EXCHANGE_STOPPED_WARNING);
    expect(exchangeHtml).toContain(EXCHANGE_SERIES_WARNING);

    const includedStoppedHtml = results({
      run: run(
        { scope: { kind: 'exchange', exchange: 'NSE', seriesIn: ['EQ'], includeInactive: true } },
        {
          inactiveWithoutSeriesSkipped: 12,
          stoppedTradingTrades: 2,
          stoppedTradingProfit: 5_000,
          totalProfitIfStoppedWorthless: -206_234.5,
        },
      ),
    });
    expect(includedStoppedHtml).toContain(EXCHANGE_STOPPED_INCLUDED_WARNING);
    expect(includedStoppedHtml).toContain('Inactive symbols left out for having no series: 12.');
    expect(includedStoppedHtml).toContain('A share that stopped trading can often not be sold at its last price.');
    expect(includedStoppedHtml).toContain('-₹2,06,234.50');

    const cancelledHtml = results({ run: run({}, { cancelled: true, baselines: null }) });
    expect(cancelledHtml).not.toContain('Baseline 1');
    expect(cancelledHtml).not.toContain('Baseline 2');
  });

  it('say what they are the result of, and that the form is another strategy now', () => {
    expect(results()).toContain('|EMA cross on NSE:TCS, from 2015-01-01 to the last bar|');
    expect(results()).not.toContain('have changed since this run');
    expect(results({ strategyChanged: true })).toContain('The strategy or the dates have changed since this run.');
    expect(results({ errorText: 'The Scanner is running a scan.' })).toContain('|The Scanner is running a scan. Below is the result of the run before.|');
  });

  it('say that a cancelled run is no result', () => {
    expect(results({ run: run({}, { cancelled: true }) })).toContain('It is not a result.');
    expect(results()).not.toContain('It is not a result.');
  });

  it('say why a symbol was not tested', () => {
    const symbol = { ...run().symbols[0]!, status: 'refused' as const, message: 'The bar of 2020-03-02 has a high below its low.', figures: null, buyAndHold: null };
    const shown = results({ run: run({ symbols: [symbol], trades: [] }, { tradeCount: 0, keptTrades: 0 }) });
    expect(shown).toContain('Not tested. The bar of 2020-03-02 has a high below its low.');
    expect(shown).toContain('There were no trades.');
  });

  it('show why nothing is drawn on the chart', () => {
    expect(results({ marksShown: true, marksNote: 'This chart shows Raw prices.' })).toContain('|Hide on chart|This chart shows Raw prices.|');
  });

  it('show how far a run is, and why one ended', () => {
    const running = run({ phase: 'running', complete: null, progress: { completed: 0, total: 1 } });
    expect(results({ run: running })).toContain('Running... 0 of 1');
    expect(results({ run: { ...running, cancelRequested: true } })).toContain('Cancelling...');
    expect(results({ run: null, errorText: 'The Scanner is running a scan.' })).toContain('|The Scanner is running a scan.|');
  });

  it('shows Save run bar for ended non-cancelled live runs, and Saved on banner + newer prices notice + Load its strategy for saved runs (phase B6)', () => {
    const liveHtml = results({
      saveRunName: 'My saved run',
      onSaveRunName: nothing,
      onSaveRun: nothing,
      onLoadSavedStrategy: nothing,
    });
    expect(liveHtml).toContain('|Save run|');
    expect(liveHtml).not.toContain('Saved on ');

    const cancelledHtml = results({
      run: run({}, { cancelled: true }),
      saveRunName: 'My saved run',
      onSaveRunName: nothing,
      onSaveRun: nothing,
    });
    expect(cancelledHtml).not.toContain('|Save run|');

    const savedHtml = results({
      run: run({
        savedRun: {
          id: 'saved-1',
          name: 'EMA cross',
          savedAtUtc: '2026-12-27T05:00:00Z',
          scopeText: 'NSE:TCS',
          lastPriceDate: 20260112,
          databaseHasNewerPrices: true,
          databaseLatestPriceDate: 20260201,
        },
      }),
      onSaveRun: nothing,
      onLoadSavedStrategy: nothing,
    });
    expect(savedHtml).toContain('Saved on 2026-12-27, prices up to 2026-01-12.');
    expect(savedHtml).toContain('This database now holds newer prices (up to 2026-02-01). Run the backtest again to include them.');
    expect(savedHtml).toContain('|Load its strategy|');
    expect(savedHtml).not.toContain('|Save run|');
  });

  it('lists saved runs with Open, Rename, Delete and shows errors for damaged or newer files (phase B6)', () => {
    const listHtml = text(renderToStaticMarkup(
      <SavedRunsSection
        runs={[{
          id: 'sr-1',
          name: 'Weekly NSE study',
          note: '',
          savedAtUtc: '2026-12-27T04:15:00Z',
          scopeText: 'NSE (EQ)',
          engineVersion: 1,
          lastPriceDate: 20261224,
          priceLabel: label,
          tradeCount: 150,
          savedTradesCount: 150,
          savedTradesCut: false,
          closedTrades: 148,
          totalProfit: 45_000,
        }]}
        activeSavedRunId="sr-1"
        errorText=""
        loading={false}
        disabled={false}
        onOpen={nothing}
        onRename={async () => undefined}
        onDelete={nothing}
      />,
    ));
    expect(listHtml).toContain('Weekly NSE study');
    expect(listHtml).toContain('2026-12-27');
    expect(listHtml).toContain('NSE (EQ) · D · 148 closed · ₹45,000.00');
    expect(listHtml).toContain('|Open|Rename|Delete|');

    const errorHtml = text(renderToStaticMarkup(
      <SavedRunsSection
        runs={[]}
        activeSavedRunId={null}
        errorText="The saved backtest runs file is damaged and was left untouched."
        loading={false}
        disabled={false}
        onOpen={nothing}
        onRename={async () => undefined}
        onDelete={nothing}
      />,
    ));
    expect(errorHtml).toContain('The saved backtest runs file is damaged and was left untouched.');
  });

  it('write numbers as text without changing them', () => {
    expect([moneyText(-0.001, moneyStyleOf(['NSE'])), moneyText(null, moneyStyleOf(['NSE'])), percentText(-0.004), percentText(1234.567), dateText(20260112), dateText(null)])
      .toEqual(['₹0.00', '–', '0.00%', '1,234.57%', '2026-01-12', '–']);
  });

  it('write money as the market that is tested does', () => {
    const plain = { sign: '', locale: 'en-US', volumeUnitScheme: 'metric' } as const;
    const dollars = { ...plain, sign: '$' };
    expect(moneyStyleOf(['NSE', 'BSE'])).toEqual({ sign: '₹', locale: 'en-IN', volumeUnitScheme: 'indian' });
    // No plugin knows this one, and a list can hold symbols of several markets.
    expect(moneyStyleOf(['NASDAQ'])).toEqual(plain);
    expect(moneyStyleOf([])).toEqual(plain);
    expect(moneyStyleOf(['NSE', 'NASDAQ']).sign).toBe('');
    expect([moneyText(-1_234_567.5, dollars), moneyText(1_234_567.5, moneyStyleOf(['NSE'])), moneyText(5, plain)])
      .toEqual(['-$1,234,567.50', '₹12,34,567.50', '5.00']);
    const amounts = [25_000_000, -250_000, 2_500, 0];
    expect(amounts.map((amount) => compactMoneyText(amount, moneyStyleOf(['NSE'])))).toEqual(['₹2.50Cr', '-₹2.50L', '₹2.5k', '₹0']);
    expect(amounts.map((amount) => compactMoneyText(amount, dollars))).toEqual(['$25.00M', '-$250.0k', '$2.5k', '$0']);
    expect([moneyLabel('Min close', dollars), moneyLabel('Min close', plain)]).toEqual(['Min close, $', 'Min close']);
  });

  it('find the exchange in the text of a saved run', () => {
    const exchange = { kind: 'exchange', exchange: 'NSE', seriesIn: ['EQ'] } as const;
    expect(exchangeOfScopeText(describeScope({ ...exchange, seriesIn: ['EQ'] }))).toBe('NSE');
    expect(exchangeOfScopeText(describeScope({ kind: 'chart', target: { exchange: 'NSE_INDEX', symbol: 'NIFTY 50' } }))).toBe('NSE_INDEX');
    expect(exchangeOfScopeText(describeScope({ kind: 'watchlists', watchlistIds: [1], watchlistNames: ['BSE: mine'], targets: [] }))).toBeUndefined();
  });
});

const definition = { id: 'own:r1', label: 'EMA up', conditionType: 'crosses_above' as const, seriesA: { kind: 'ema' as const, period: 9, source: 'close' as const }, seriesB: { kind: 'constant' as const, value: 5 } };
const rules: OwnIntradayRule[] = [
  { id: 'own:r1', label: 'EMA up', hint: 'EMA 9 goes above 5.', definition, refusal: null },
  { id: 'own:r2', label: 'MACD up', hint: 'x', definition: null, refusal: 'It uses MACD. The Backtester calculates only EMA, SMA and RSI.' },
];
const form = (patch: Partial<BacktestStrategy> = {}, refusals: BacktestRefusal[] = [], from = rules) => text(renderToStaticMarkup(
  <StrategySection money={moneyStyleOf(['NSE'])} strategy={{ ...newStrategy('s'), ...patch }} strategies={[{ ...newStrategy('t'), name: 'Saved one' }]} rules={from} refusals={refusals} changed
    message={{ text: '', failed: false }} onChange={nothing} onLoad={nothing} onSave={nothing} onDelete={nothing} />,
));

describe('the strategy', () => {
  it('offers the saved ones and the rules, with those that cannot be used and why', () => {
    const shown = form({ entry: { kind: 'signalRule', ruleId: 'own:r2', rule: null } });
    expect(shown).toContain('|New strategy|Saved one|');
    expect(shown).toContain('|EMA up|MACD up (cannot be used)|It uses MACD. The Backtester calculates only EMA, SMA and RSI.|');
  });

  it('keeps its own copy of a rule that was changed or deleted since, and says so', () => {
    const entry = { kind: 'signalRule' as const, ruleId: 'own:r1', rule: definition };
    expect(form({ entry })).toContain('|EMA 9 goes above 5.|');
    expect(form({ entry: { ...entry, rule: { ...definition, seriesB: { kind: 'constant', value: 6 } } } })).toContain('is different now. |Use the rule as it is now|');
    expect(form({ entry }, [], [])).toContain('is no longer in the Signals window.');
  });

  it('offers Pattern as an entry source with a searchable list, and not as an exit source', () => {
    const shown = form({ entry: { kind: 'pattern', id: 'chart_double_bottom' } });
    expect(shown).toContain('Double Bottom (W)');
    expect(shown).not.toContain('Double Top (M)');
    expect(shown).not.toContain('Shooting Star - Bearish');
    const html = renderToStaticMarkup(
      <StrategySection
        money={moneyStyleOf(['NSE'])}
        strategy={{ ...newStrategy('s'), entry: { kind: 'pattern', id: 'chart_double_bottom' } }}
        strategies={[]}
        rules={rules}
        refusals={[]}
        changed={false}
        message={{ text: '', failed: false }}
        onChange={nothing}
        onLoad={nothing}
        onSave={nothing}
        onDelete={nothing}
      />,
    );
    const exitSelect = /aria-label="Sell when: from"[^>]*>([\s\S]*?)<\/select>/.exec(html)![1]!;
    expect(exitSelect).not.toContain('value="pattern"');
  });

  it('lists the supported formula functions in the formula hint (phase B7)', () => {
    const shown = form({ entry: { kind: 'formula', formula: 'BUY = close > sma(close, 50)', condition: 'BUY' } });
    for (const fn of ['atr', 'macd', 'bbupper', 'adx', 'supertrend', 'stochk', 'highest', 'lowest', 'change', 'abs', 'min', 'max', 'ref']) {
      expect(shown).toContain(fn);
    }
  });

  it('shows each reason at its own field', () => {
    const shown = form({}, [
      { field: 'entry.expression.left', code: 'x', message: 'Entry reason.' }, { field: 'rules.stopLossPct', code: 'x', message: 'Stop reason.' }, { field: 'exit.rule', code: 'x', message: 'Exit reason.' },
    ]);
    expect(shown).toMatch(/Buy when\|.*Entry reason\.\|Sell when\|.*Exit reason\.\|Stop, % below entry\|Stop reason\.\|Target/);
  });

  it('renders Short when without "No exit signal" and keeps shortEntry refusal at its field', () => {
    const html = renderToStaticMarkup(
      <StrategySection
        money={moneyStyleOf(['NSE'])}
        strategy={{ ...newStrategy('s'), side: 'short', shortEntry: { kind: 'signalRule', ruleId: '', rule: null } }}
        strategies={[]}
        rules={rules}
        refusals={[{ field: 'shortEntry', code: 'not-ready', message: 'Short entry reason.' }]}
        changed={false}
        message={{ text: '', failed: false }}
        onChange={nothing}
        onLoad={nothing}
        onSave={nothing}
        onDelete={nothing}
      />,
    );
    const shortSelect = /aria-label="Short when: from"[^>]*>([\s\S]*?)<\/select>/.exec(html)![1]!;
    expect(shortSelect).not.toContain('No exit signal');
    expect(html).toContain('Short entry reason.');
  });
});

describe('the run', () => {
  const section = (patch: Partial<Parameters<typeof RunSection>[0]> = {}) => renderToStaticMarkup(
    <RunSection
      scope={{ kind: 'chart', target: { exchange: 'NSE', symbol: 'TCS' } }}
      target={{ exchange: 'NSE', symbol: 'TCS' }}
      watchlists={[]}
      selectedWatchlistIds={[]}
      exchanges={['NSE', 'BSE']}
      exchange="NSE"
      allSeries={false}
      seriesText="EQ, BE"
      includeInactive={false}
      minAverageTurnover={null}
      timeFrame="D"
      squareOffText=""
      dates={{ fromDate: '', toDate: '' }}
      refusals={[]}
      running={false}
      cancelling={false}
      canRun
      onScopeKind={nothing}
      onToggleWatchlist={nothing}
      onExchange={nothing}
      onAllSeries={nothing}
      onSeriesText={nothing}
      onIncludeInactive={nothing}
      onMinAverageTurnover={nothing}
      onTimeFrame={nothing}
      onSquareOffText={nothing}
      onDates={nothing}
      onRun={nothing}
      onCancel={nothing}
      {...patch}
    />,
  );
  const button = (html: string, name: string) => new RegExp(`<button[^>]*>${name}`).exec(html)![0];

  it('is of the symbol of the active chart, and a refused strategy cannot be run', () => {
    expect(text(section())).toContain('NSE:TCS');
    expect(button(section(), 'Run backtest')).not.toContain('disabled');
    expect(button(section({ canRun: false }), 'Run backtest')).toContain('disabled');
    expect(button(section({ running: true }), 'Run backtest')).toContain('disabled');
    expect(button(section({ running: true }), 'Cancel')).not.toContain('disabled');
  });

  it('scrolls its fields and keeps the buttons in place, so that they never squeeze the strategy away', () => {
    const html = section({ onSecondaryExchange: nothing, onSecondarySymbol: nothing });
    const fields = /<section[^>]*><div style="([^"]*)"/.exec(html)![1]!;
    expect(fields).toContain('overflow-y:auto');
    expect(fields).toContain('min-height:0');
    // The buttons stand after the scrolling part, not in it.
    expect(html.slice(html.lastIndexOf('</fieldset>'))).toMatch(/<\/div><div style="[^"]*flex:none[^"]*"><button/);
  });

  it('shows the reasons that belong to no field', () => {
    const shown = text(section({
      target: null,
      canRun: false,
      refusals: [
        { field: 'targets', code: 'x', message: 'Open the chart of a symbol first.' },
        { field: 'entry.rule', code: 'x', message: 'At the field.' },
        { field: 'shortEntry', code: 'x', message: 'At short entry.' },
        { field: 'shortExit', code: 'x', message: 'At short exit.' },
      ],
    }));
    expect(shown).toContain('Open the chart of a symbol first.');
    expect(shown).not.toContain('At the field.');
    expect(shown).not.toContain('At short entry.');
    expect(shown).not.toContain('At short exit.');
  });

  it('renders V5 price filter and market regime filter inputs when handlers are passed', () => {
    const shown = text(section({
      regimeEnabled: true,
      onMinClosePrice: nothing,
      onMaxClosePrice: nothing,
      onRegimeEnabled: nothing,
      onRegimeExchange: nothing,
      onRegimeSymbol: nothing,
      onRegimeFormula: nothing,
    }));
    expect(shown).toContain('Min close, ₹');
    expect(shown).toContain('Max close, ₹');
    expect(shown).toContain('Market regime filter (entry only)');
    expect(shown).toContain('Benchmark symbol');
    expect(shown).toContain('Regime formula');
  });

  it('renders optional secondary peer symbol inputs and keeps secondarySymbol refusal at its field', () => {
    const html = section({
      secondaryExchange: 'NSE',
      secondarySymbol: '',
      refusals: [{ field: 'secondarySymbol', code: 'not-ready', message: 'Enter both exchange and symbol for the secondary peer symbol.' }],
      onSecondaryExchange: nothing,
      onSecondarySymbol: nothing,
    });
    const shown = text(html);
    expect(shown).toContain('Secondary peer symbol (optional)');
    expect(shown).toContain('Secondary exchange');
    expect(shown).toContain('Secondary symbol');
    expect(shown.match(/Enter both exchange and symbol for the secondary peer symbol\./g)).toHaveLength(1);
  });
});

describe('opening the window', () => {
  afterEach(() => useUiStore.setState({ backtesterWindowOpen: false }));

  it('works from the application menu, and closes', () => {
    const flat = (items: readonly unknown[]): Array<Record<string, unknown>> => items.flatMap((item) => {
      const entry = item as Record<string, unknown> & { items?: unknown[] };
      return [entry, ...flat(entry.items ?? [])];
    });
    const state = new Proxy({}, { get: () => false }) as Parameters<typeof buildAppMenuBar>[0];
    const item = flat(buildAppMenuBar(state, [])).find(({ label: name }) => name === 'Backtester');
    expect(item).toMatchObject({ kind: 'command', command: 'menu:openBacktesterWindow' });
    dispatchMenuCommand(item!.command as string, undefined, {} as MenuRouterChartHandle);
    expect(useUiStore.getState().backtesterWindowOpen).toBe(true);
    useUiStore.getState().closeBacktesterWindow();
    expect(useUiStore.getState().backtesterWindowOpen).toBe(false);
  });

  it('works from the native menu and the command palette', () => {
    const main = read('src-tauri-shell/src/main.rs');
    expect(main).toContain('.text(MENU_OPEN_BACKTESTER, "Backtester")');
    expect(main).toContain('MENU_OPEN_BACKTESTER => emit_menu_command(app, "menu:openBacktesterWindow", None)');
    expect(main.match(/MENU_OPEN_BACKTESTER\b/g)).toHaveLength(4);
    expect(read('src/components/CommandPalette.tsx')).toMatch(/name: 'Backtester'.*openBacktesterWindow\(\)/);
    expect(read('src/RootApp.tsx')).toMatch(/backtesterWindowOpen \? \(\s*<LazyToolBoundary name="Backtester">\s*<LazyBacktesterWindow \/>/);
  });
});

describe('the wiring of the window', () => {
  const source = read('src/components/BacktesterWindow.tsx');

  it('lets go of the run when the window closes or another database is active, and asks before it loses a strategy', () => {
    expect(source).toContain('useEffect(() => discardOnDatabaseChange(useChartStore), []);');
    expect(source).toContain('useEffect(() => () => discard(), [discard]);');
    expect(source).toContain('const close = async () => { if (await mayLeave()) onClose(); };');
    expect(source).toContain('<FloatingWindow id={WINDOW_ID} onClose={() => void close()}>');
  });

  it('runs only a request without refusals, and stops saying that it cancels at the end', () => {
    expect(source).toContain('canRun={built.request !== null && refusals.length === 0}');
    expect(source).toContain('if (!built.request || running) return;');
    expect(source).toContain('void start({ ...built.request, runId: crypto.randomUUID() }, databasePath, strategy.name.trim(), scope);');
    expect(source).toContain('cancelling={running && run.cancelRequested}');
    expect(source).toContain('void showRunOnChart(shown).then(setChartError);');
    expect(source).toContain('if (!(await confirm(`Delete the saved run "${summary.name}"?`))) return;');
  });

  it('keeps the results of the last scan when a backtest keeps a scan out', () => {
    const scanner = read('src/components/ScannerWindow.tsx').replaceAll('\r', '');
    const daily = scanner.slice(scanner.indexOf('const handleRun = async'), scanner.indexOf('const handleRunAlertScan = async'));
    const alerts = scanner.slice(scanner.indexOf('const handleRunAlertScan = async'));
    for (const [handler, clears] of [[daily, 'setResults([]);'], [alerts, 'setAlertTriggers([]);']] as const) {
      expect(handler.indexOf('await isKeptOutByBacktest()')).toBeGreaterThan(0);
      expect(handler.indexOf('await isKeptOutByBacktest()')).toBeLessThan(handler.indexOf(clears));
    }
  });
});

describe('one engine, in Rust', () => {
  const files = [
    ...readdirSync('src/features/backtester').filter((name) => name.endsWith('.ts')).map((name) => `src/features/backtester/${name}`),
    'src/components/BacktesterWindow.tsx', 'src/components/BacktesterResults.tsx',
    'src/components/BacktesterCharts.tsx', 'src/components/BacktesterCompareDialog.tsx',
  ];

  it.each(files)('%s calculates no indicator, signal, trade or figure, and calls the desktop only through the platform', (file) => {
    const source = read(file);
    // The chart's own calculation, and the parts of the formula engine that give values.
    expect(source).not.toMatch(/@\/(?:engine\/(?!types)|indicators|features\/chartPatterns\/(?!overlayPalette))|evaluate[A-Z]\w*|buildRenderable|technicalindicators/);
    expect(source).not.toMatch(/@tauri-apps|tauriDesktop|\binvoke\b/);
    // Prices, returns, profits and counts are shown and never put together.
    expect(source).not.toMatch(/(?:Price|Pct|Profit|profit|Trades|wins|losses|Held)\)?\s*(?:[+*/]|-(?!\w))\s*[\w(]/);
    expect(source).not.toMatch(/\.reduce\(/);
  });
});
