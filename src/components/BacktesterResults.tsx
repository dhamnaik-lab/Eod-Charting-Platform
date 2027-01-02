import React, { memo } from 'react';
import { BacktesterCharts } from '@/components/BacktesterCharts';
import type { BacktestRun, SymbolQueryPatch, TradeQueryPatch } from '@/features/backtester/backtestRun';
import {
  averageText,
  countText,
  dateText,
  dateTimeText,
  EXIT_REASON_NAMES,
  minuteText,
  moneyText,
  NOTHING,
  percentText,
  priceText,
} from '@/features/backtester/formatBacktest';
import { intradaySettingsForExchange } from '@/features/intraday/intradayViewSettings';
import { describeScope, scopeExchanges, scopeWarnings } from '@/features/backtester/runScope';
import { moneyStyleOf, type MoneyStyle } from '@/plugins/exchangeProfiles';
import { ENTRY_COLOR, EXIT_COLOR, tradeIdentityKey } from '@/features/backtester/tradeMarks';
import type {
  BacktestBaselines,
  BacktestBuyAndHold,
  BacktestExitReason,
  BacktestFigures,
  BacktestSortDirection,
  BacktestSymbolFilter,
  BacktestSymbolSortBy,
  BacktestTarget,
  BacktestTradeFilter,
  BacktestTradeRow,
  BacktestTradeSortBy,
} from '@/platform';

interface BacktesterResultsProps {
  run: BacktestRun | null;
  /** Why the last run ended without a result. */
  errorText: string;
  /** The trades are on the chart overlay. */
  marksShown: boolean;
  /** Says why no marks are drawn, or which of them are not. */
  marksNote: string;
  onShowOnChart: (target: BacktestTarget) => void;
  onHideMarks: () => void;
  onLoadMoreSymbols: () => void;
  onSymbolQuery: (patch: SymbolQueryPatch) => void;
  onLoadMore: () => void;
  onTradeQuery?: (patch: TradeQueryPatch) => void;
  onFocusTrade?: (trade: BacktestTradeRow) => void;
  exporting?: boolean;
  exportMessage?: { text: string; failed: boolean };
  onExportCsv?: () => void;
  onExportHtml?: () => void;
  /** The strategy or the dates in the form are not those of this run any more. */
  strategyChanged: boolean;
  saveRunName?: string;
  savingRun?: boolean;
  saveRunMessage?: { text: string; failed: boolean };
  onSaveRunName?: (name: string) => void;
  onSaveRun?: () => void;
  onLoadSavedStrategy?: () => void;
}

/** The Results section of the Backtester: it shows the engine's answer as it came. */
export const BacktesterResults = memo(function BacktesterResults({
  run, errorText, strategyChanged, marksShown, marksNote, onShowOnChart, onHideMarks, onLoadMoreSymbols, onSymbolQuery, onLoadMore,
  onTradeQuery, onFocusTrade, exporting, exportMessage, onExportCsv, onExportHtml,
  saveRunName, savingRun, saveRunMessage, onSaveRunName, onSaveRun, onLoadSavedStrategy,
}: BacktesterResultsProps) {
  const complete = run?.complete ?? null;
  if (!run || !complete) {
    return (
      <section style={sectionStyle} aria-label="Results">
        <h3 style={headingStyle}>Results</h3>
        {errorText ? <div role="alert" style={errorStyle}>{errorText}</div> : null}
        {run ? (
          <div role="status" style={dimStyle}>
            {run.cancelRequested ? 'Cancelling...' : 'Running...'}
            {run.progress ? ` ${countText(run.progress.completed)} of ${countText(run.progress.total)}` : ''}
          </div>
        ) : errorText ? null : <div style={dimStyle}>Run a strategy to see its trades here.</div>}
      </section>
    );
  }

  const singleTarget = run.scope.kind === 'chart' ? run.scope.target : null;
  const canShowSingle = singleTarget !== null && complete.keptTrades > 0;
  const warnings = scopeWarnings(run.scope);
  const money = moneyStyleOf(scopeExchanges(run.scope));
  const isIntraday = Boolean(complete.timeFrame);
  const tradeYears = [...new Set((run.analytics?.monthlyReturns ?? []).map((row) => row.year))].sort((a, b) => a - b);
  const tradeFilterValue = encodeTradeFilter(run.tradeFilter);
  const hasFilter = run.tradeFilter.kind !== 'all';
  return (
    <section style={sectionStyle} aria-label="Results">
      <div style={resultsHeaderRowStyle}>
        <h3 style={headingStyle}>Results</h3>
        {(onExportCsv || onExportHtml) ? (
          <div style={controlsRowStyle}>
            {onExportCsv ? (
              <button
                type="button"
                style={smallButtonStyle}
                disabled={Boolean(exporting) || run.phase !== 'ended'}
                onClick={onExportCsv}
              >
                Export CSV
              </button>
            ) : null}
            {onExportHtml ? (
              <button
                type="button"
                style={smallButtonStyle}
                disabled={Boolean(exporting) || run.phase !== 'ended'}
                onClick={onExportHtml}
              >
                Export Tearsheet (HTML)
              </button>
            ) : null}
          </div>
        ) : null}
      </div>
      {exportMessage?.text ? (
        <div role={exportMessage.failed ? 'alert' : 'status'} style={exportMessage.failed ? errorStyle : noteStyle} data-testid="backtest-export-status">
          {exportMessage.text}
        </div>
      ) : null}
      {errorText ? <div role="alert" style={errorStyle}>{`${errorText} Below is the result of the run before.`}</div> : null}
      <div style={labelLineStyle} data-testid="backtest-result-of">
        {`${run.strategyName || 'A strategy without a name'} on ${describeScope(run.scope)}${isIntraday ? ` (${complete.timeFrame}, square off ${minuteText(complete.squareOffMinute ?? null)})` : ''}, from ${run.request.fromDate === undefined ? 'the first bar' : dateText(run.request.fromDate)} to ${run.request.toDate === undefined ? 'the last bar' : dateText(run.request.toDate)}`}
      </div>
      {run.savedRun ? (
        <div style={savedBannerStyle} data-testid="backtest-saved-banner">
          <div style={savedBannerRowStyle}>
            <span>{`Saved on ${run.savedRun.savedAtUtc.slice(0, 10)}, prices up to ${dateText(run.savedRun.lastPriceDate)}.`}</span>
            {onLoadSavedStrategy ? (
              <button type="button" style={smallButtonStyle} onClick={onLoadSavedStrategy}>
                Load its strategy
              </button>
            ) : null}
          </div>
          {run.savedRun.databaseHasNewerPrices ? (
            <div style={warningStyle} data-testid="backtest-saved-newer-prices">
              {`This database now holds newer prices${run.savedRun.databaseLatestPriceDate !== undefined ? ` (up to ${dateText(run.savedRun.databaseLatestPriceDate)})` : ''}. Run the backtest again to include them.`}
            </div>
          ) : null}
        </div>
      ) : !complete.cancelled && onSaveRun ? (
        <div style={saveBarStyle} data-testid="backtest-save-bar">
          <input
            style={saveInputStyle}
            aria-label="Saved run name"
            placeholder="Name for saved run"
            value={saveRunName ?? ''}
            onChange={(event) => onSaveRunName?.(event.target.value)}
          />
          <button
            type="button"
            style={buttonStyle}
            disabled={Boolean(savingRun) || !(saveRunName ?? '').trim()}
            onClick={onSaveRun}
          >
            {savingRun ? 'Saving...' : 'Save run'}
          </button>
          {saveRunMessage?.text ? (
            <span role="status" style={saveRunMessage.failed ? errorStyle : dimStyle}>
              {saveRunMessage.text}
            </span>
          ) : null}
        </div>
      ) : null}
      {strategyChanged ? <div role="status" style={warningStyle}>The strategy or the dates have changed since this run. Run it again to see their result.</div> : null}
      {complete.cancelled ? (
        <div role="status" style={warningStyle}>Cancelled. Below is what was finished until then. It is not a result.</div>
      ) : null}
      {warnings.map((warning) => (
        <div key={warning} style={warningStyle} data-testid="backtest-scope-warning">{warning}</div>
      ))}
      <div style={labelLineStyle} data-testid="backtest-price-label">{complete.priceLabel}</div>
      {run.notes.map((note) => <div key={note} style={noteStyle}>{note}</div>)}
      {complete.entriesUnderTurnover > 0 ? (
        <div style={noteStyle}>{`Entry signals skipped by the 20-bar turnover filter (about): ${countText(complete.entriesUnderTurnover)}.`}</div>
      ) : null}
      {(complete.entriesBlockedByRegime ?? 0) > 0 ? (
        <div
          style={
            complete.figures.closedTrades === 0
              || (complete.entriesBlockedByRegime ?? 0) > complete.figures.closedTrades
              ? warningStyle
              : noteStyle
          }
          data-testid="backtest-regime-note"
        >
          {`Entry signals blocked by market regime filter (including missing benchmark dates): ${countText(complete.entriesBlockedByRegime ?? 0)}.`}
        </div>
      ) : null}
      {(complete.entriesOutsidePriceFilter ?? 0) > 0 ? (
        <div style={noteStyle}>{`Entry signals skipped outside close price filter: ${countText(complete.entriesOutsidePriceFilter ?? 0)}.`}</div>
      ) : null}
      {(complete.conflictingLongShortSignals ?? 0) > 0 ? (
        <div style={warningStyle} data-testid="backtest-conflict-note">
          {`Simultaneous long and short entry signals skipped: ${countText(complete.conflictingLongShortSignals ?? 0)}.`}
        </div>
      ) : null}
      {(complete.entriesMissingAtr ?? 0) > 0 ? (
        <div style={noteStyle}>{`Entry signals skipped because ATR was not yet known: ${countText(complete.entriesMissingAtr ?? 0)}.`}</div>
      ) : null}
      {complete.entriesAfterSquareOff > 0 ? (
        <div style={noteStyle}>{`Entry signals skipped at or after square-off time: ${countText(complete.entriesAfterSquareOff)}.`}</div>
      ) : null}
      {complete.unclosedDayTrades > 0 ? (
        <div style={warningStyle} data-testid="backtest-unclosed-day-note">
          {`Day trades that could not be closed on their day (not in figures): ${countText(complete.unclosedDayTrades)} (value at day's last close: ${moneyText(complete.unclosedDayValue, money)}).`}
        </div>
      ) : null}
      {complete.tradesWithDividend > 0 ? (
        <div style={noteStyle}>
          {complete.priceLabel.includes('Dividends included as cash')
            ? `Trades with a dividend while they were held: ${countText(complete.tradesWithDividend)}.`
            : `Trades with a dividend while they were held: ${countText(complete.tradesWithDividend)}. It is not in their return.`}
        </div>
      ) : null}
      {complete.dividendsUnpriced > 0 ? (
        <div style={noteStyle}>{`Dividends during trades not added (missing raw bar or cash amount): ${countText(complete.dividendsUnpriced)}.`}</div>
      ) : null}
      {complete.builtSymbolsExcluded > 0 ? (
        <div style={noteStyle}>{`Symbols on built bars left out of the run's figures and baselines: ${countText(complete.builtSymbolsExcluded)}.`}</div>
      ) : null}
      {complete.inactiveWithoutSeriesSkipped > 0 ? (
        <div style={noteStyle}>{`Inactive symbols left out for having no series: ${countText(complete.inactiveWithoutSeriesSkipped)}.`}</div>
      ) : null}
      {complete.stoppedTradingTrades > 0 ? (
        <div style={warningStyle} data-testid="backtest-stopped-trading-note">
          {`Trades that ended because the share stopped trading: ${countText(complete.stoppedTradingTrades)} (profit at last close: ${moneyText(complete.stoppedTradingProfit, money)}; total profit if those shares became worthless: ${moneyText(complete.totalProfitIfStoppedWorthless ?? null, money)}). A share that stopped trading can often not be sold at its last price.`}
        </div>
      ) : null}
      {complete.cutSymbols > 0 ? (
        <div style={noteStyle}>
          {isIntraday
            ? `Only the latest 200,000 intraday bars were read. Symbols with older bars: ${countText(complete.cutSymbols)}.`
            : `Only the latest 20,000 daily bars were read. Symbols with older bars: ${countText(complete.cutSymbols)}.`}
        </div>
      ) : null}
      {complete.calculatedSymbols > 0 ? (
        <div style={noteStyle}>{`Adjusted price file missing or out of date, so the same prices were calculated from the raw file. Symbols: ${countText(complete.calculatedSymbols)}.`}</div>
      ) : null}

      <Figures
        figures={complete.figures}
        money={money}
        buyAndHold={singleTarget && run.symbols.length === 1 ? run.symbols[0]!.buyAndHold : null}
        baselines={complete.cancelled ? null : complete.baselines}
        priceOnlyAverageReturnPct={complete.priceOnlyAverageReturnPct}
        totalGrossProfit={complete.totalGrossProfit}
        totalChargesPaid={complete.totalChargesPaid}
        totalSlippageCost={complete.totalSlippageCost}
      />

      <BacktesterCharts
        analytics={run.analytics}
        money={money}
        loading={run.analyticsLoading}
        errorText={run.analyticsError}
        exitBreakdown={complete.figures.exitBreakdown ?? []}
        tradeStudy
      />

      <div style={symbolsHeaderStyle}>
        <h4 style={subheadingStyle}>{`Symbols (${countText(complete.symbols.tested)} tested of ${countText(complete.symbols.requested)})`}</h4>
        <div style={controlsRowStyle}>
          <select
            style={smallSelectStyle}
            aria-label="Filter symbols"
            value={run.symbolFilter}
            onChange={(event) => onSymbolQuery({ filter: event.target.value as BacktestSymbolFilter })}
          >
            <option value="all">All symbols</option>
            <option value="tested">Tested</option>
            <option value="notTested">Not tested</option>
            <option value="builtBars">Built bars</option>
            <option value="cut">{isIntraday ? 'Cut at 200,000 bars' : 'Cut at 20,000 bars'}</option>
            <option value="calculated">Calculated from raw</option>
          </select>
          <select
            style={smallSelectStyle}
            aria-label="Sort symbols by"
            value={run.symbolSortBy}
            onChange={(event) => onSymbolQuery({ sortBy: event.target.value as BacktestSymbolSortBy })}
          >
            <option value="listOrder">List order</option>
            <option value="totalProfit">Total profit</option>
            <option value="closedTrades">Closed trades</option>
            <option value="name">Name</option>
          </select>
          <select
            style={smallSelectStyle}
            aria-label="Sort direction"
            value={run.symbolDirection}
            onChange={(event) => onSymbolQuery({ direction: event.target.value as BacktestSortDirection })}
          >
            <option value="asc">Ascending</option>
            <option value="desc">Descending</option>
          </select>
        </div>
      </div>
      {run.symbolsError ? <div role="alert" style={errorStyle}>{`The symbols cannot be shown: ${run.symbolsError}`}</div> : null}
      <div style={{ ...tableWrapStyle, maxHeight: 320 }}>
        <table style={tableStyle} aria-label="Symbols of this run">
          <thead>
            <tr>
              {['Symbol', 'Bars read', 'Bars tested', 'Closed trades', 'Win rate', 'Total profit', 'Buy and hold', 'Chart', 'Note'].map((name) => <th key={name} style={thStyle}>{name}</th>)}
            </tr>
          </thead>
          <tbody>
            {run.symbols.map((symbol) => (
              <tr key={`${symbol.exchange}:${symbol.symbol}`}>
                <td style={tdStyle}>{`${symbol.exchange}:${symbol.symbol}`}</td>
                <td style={tdStyle}>{symbol.firstDate === null ? NOTHING : `${dateText(symbol.firstDate)} to ${dateText(symbol.lastDate)}`}</td>
                <td style={numberCellStyle}>{countText(symbol.testBars)}</td>
                <td style={numberCellStyle}>{countText(symbol.figures?.closedTrades ?? null)}</td>
                <td style={numberCellStyle}>
                  {symbol.figures === null ? NOTHING
                    : symbol.figures.rates ? percentText(symbol.figures.rates.winRatePct) : (symbol.figures.note ?? 'too few to judge')}
                </td>
                <td style={numberCellStyle}>{moneyText(symbol.figures?.totalProfit ?? null, moneyStyleOf([symbol.exchange]))}</td>
                <td style={numberCellStyle}>{percentText(symbol.buyAndHold?.returnPct ?? null)}</td>
                <td style={tdStyle}>
                  <button
                    type="button"
                    style={smallButtonStyle}
                    disabled={symbol.tradeCount === 0}
                    onClick={() => onShowOnChart({ exchange: symbol.exchange, symbol: symbol.symbol })}
                  >
                    Show on chart
                  </button>
                </td>
                <td style={tdStyle}>
                  {[
                    symbol.status === 'refused' ? 'Not tested.' : '',
                    symbol.message ?? '',
                    symbol.builtBars ? 'Daily bars built from intraday data or given by the broker. The app does not adjust them.' : '',
                    symbol.stoppedTrading ? 'Stopped trading.' : '',
                    symbol.cut ? 'Has older bars than were read.' : '',
                  ].filter(Boolean).join(' ')}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {run.symbolTotal > run.symbols.length ? (
        <div style={moreStyle}>
          <span style={dimStyle}>{`Showing ${countText(run.symbols.length)} of ${countText(run.symbolTotal)} symbols.`}</span>
          <button type="button" style={buttonStyle} disabled={run.symbolsLoading} onClick={onLoadMoreSymbols}>
            {run.symbolsLoading ? 'Loading...' : run.symbolsError ? 'Try again' : 'Load more'}
          </button>
        </div>
      ) : null}

      <div style={tradesHeaderStyle}>
        <h4 style={subheadingStyle}>Trades</h4>
        <div style={controlsRowStyle}>
          {onTradeQuery ? (
            <>
              <select
                style={smallSelectStyle}
                aria-label="Filter trades"
                value={tradeFilterValue}
                onChange={(event) => onTradeQuery({ filter: decodeTradeFilter(event.target.value) })}
              >
                <option value="all">All trades</option>
                <option value="wins">Wins</option>
                <option value="losses">Losses</option>
                {Object.entries(EXIT_REASON_NAMES).map(([reason, label]) => (
                  <option key={reason} value={`reason:${reason}`}>{`Exit: ${label}`}</option>
                ))}
                {tradeYears.map((year) => (
                  <option key={year} value={`year:${year}`}>{`Year: ${year}`}</option>
                ))}
              </select>
              <select
                style={smallSelectStyle}
                aria-label="Sort trades by"
                value={run.tradeSortBy}
                onChange={(event) => onTradeQuery({ sortBy: event.target.value as BacktestTradeSortBy })}
              >
                <option value="chronological">Chronological</option>
                <option value="returnPct">Return %</option>
                <option value="profit">Profit</option>
                <option value="barsHeld">Bars held</option>
                <option value="maePct">MAE %</option>
                <option value="mfePct">MFE %</option>
                <option value="symbol">Symbol</option>
              </select>
              <select
                style={smallSelectStyle}
                aria-label="Trade sort direction"
                value={run.tradeDirection}
                onChange={(event) => onTradeQuery({ direction: event.target.value as BacktestSortDirection })}
              >
                <option value="asc">Ascending</option>
                <option value="desc">Descending</option>
              </select>
            </>
          ) : null}
          {marksShown
            ? <button type="button" style={buttonStyle} onClick={onHideMarks}>Hide on chart</button>
            : singleTarget
              ? <button type="button" style={buttonStyle} disabled={!canShowSingle} onClick={() => onShowOnChart(singleTarget)}>Show on chart</button>
              : null}
        </div>
      </div>
      {marksShown && !marksNote ? (
        <div style={noteStyle}>
          On the chart: <span style={{ color: ENTRY_COLOR }}>▲</span> an entry, <span style={{ color: EXIT_COLOR }}>▼</span> an exit, at the price of the trade. Closing this window takes them away; minimizing it does not.
        </div>
      ) : null}
      {marksNote ? <div role="status" style={warningStyle} data-testid="backtest-marks-note">{marksNote}</div> : null}
      {complete.tradesCut ? (
        <div style={noteStyle}>{`The list holds the first ${countText(complete.keptTrades)} of ${countText(complete.tradeCount)} trades. The figures count all of them.`}</div>
      ) : null}
      {complete.tradeCount === 0
        ? <div style={dimStyle}>There were no trades.</div>
        : run.trades.length === 0 && hasFilter && !run.tradesLoading
          ? <div style={dimStyle}>No trades match the selected filter.</div>
          : <TradeList run={run} onFocusTrade={onFocusTrade} />}
      {run.tradesError ? <div role="alert" style={errorStyle}>{`The trades cannot be shown: ${run.tradesError}`}</div> : null}
      {run.tradeTotal > run.trades.length ? (
        <div style={moreStyle}>
          <span style={dimStyle}>{`Showing ${countText(run.trades.length)} of ${countText(run.tradeTotal)} trades.`}</span>
          <button type="button" style={buttonStyle} disabled={run.tradesLoading} onClick={onLoadMore}>
            {run.tradesLoading ? 'Loading...' : run.tradesError ? 'Try again' : 'Show more'}
          </button>
        </div>
      ) : null}
    </section>
  );
});

function Figures({
  figures, money, buyAndHold, baselines, priceOnlyAverageReturnPct,
  totalGrossProfit, totalChargesPaid, totalSlippageCost,
}: {
  figures: BacktestFigures;
  money: MoneyStyle;
  buyAndHold: BacktestBuyAndHold | null;
  baselines: BacktestBaselines | null;
  priceOnlyAverageReturnPct?: number;
  totalGrossProfit?: number;
  totalChargesPaid?: number;
  totalSlippageCost?: number;
}) {
  const { rates } = figures;
  const counts: Array<[string, string]> = [
    ['Closed trades', countText(figures.closedTrades)],
    ['Wins', countText(figures.wins)],
    ['Losses', countText(figures.losses)],
    ['Neither', countText(figures.unchanged)],
    ['Still open at the end', countText(figures.openAtEnd)],
    ['Total profit', moneyText(figures.totalProfit, money)],
    ['Average bars held', averageText(figures.averageBarsHeld)],
    ['Bars in a position', percentText(figures.barsInPositionPct)],
    ['Entries not filled, one price all day', countText(figures.entriesWithoutRange)],
    ['Entry signals on the last bar', countText(figures.signalsOnLastBar)],
    ['Entry signals while in a position', countText(figures.signalsWhileInPosition)],
    ['Exits that had to wait', figures.exitsThatWaited > 0 ? `${countText(figures.exitsThatWaited)} (${countText(figures.waitedBars)} bars in all)` : '0'],
  ];
  const bhBaseline = baselines?.buyAndHold ?? null;
  const sameDays = baselines?.sameDays ?? null;
  return (
    <>
      <h4 style={subheadingStyle}>Figures</h4>
      <dl style={figuresStyle}>
        {counts.map(([name, text]) => <Figure key={name} name={name} text={text} />)}
        {rates ? (
          <>
            <Figure name="Win rate" text={`${percentText(rates.winRatePct)} (95% range ${percentText(rates.winRateLowPct)} to ${percentText(rates.winRateHighPct)})`} />
            <Figure name="Average win" text={percentText(rates.averageWinPct)} />
            <Figure name="Average loss" text={percentText(rates.averageLossPct)} />
            <Figure name="Expected for each trade" text={percentText(rates.expectancyPct)} />
            <Figure name="Largest fall of the running profit" text={moneyText(rates.largestFall, money)} />
            <Figure name="Profit factor" text={averageText(rates.profitFactor ?? null)} />
            <Figure name="Payoff ratio" text={averageText(rates.payoffRatio ?? null)} />
            <Figure name="Median return" text={percentText(rates.medianReturnPct ?? null)} />
            <Figure
              name="Max win / loss streak"
              text={rates.maxWinStreak !== undefined ? `${countText(rates.maxWinStreak)} / ${countText(rates.maxLossStreak ?? 0)}` : NOTHING}
            />
            <Figure name="SQN" text={averageText(rates.sqn ?? null)} />
            <Figure
              name="Avg MAE / MFE (before costs)"
              text={rates.averageMaePct !== undefined || rates.averageMfePct !== undefined
                ? `${percentText(rates.averageMaePct ?? null)} / ${percentText(rates.averageMfePct ?? null)}`
                : NOTHING}
            />
          </>
        ) : <Figure name="Win rate and averages" text={figures.note ?? 'too few to judge'} />}
      </dl>
      {totalChargesPaid !== undefined || totalSlippageCost !== undefined ? (
        <div style={baselinesBoxStyle} data-testid="backtest-cost-breakdown">
          <div style={noteStyle}>
            {`Gross P&L: ${moneyText(totalGrossProfit ?? null, money)} | Charges & brokerage: ${moneyText(totalChargesPaid ?? null, money)} | Slippage drag: ${moneyText(totalSlippageCost ?? null, money)} | Net P&L: ${moneyText(figures.totalProfit, money)}`}
          </div>
        </div>
      ) : null}
      {buyAndHold ? (
        <div style={noteStyle} data-testid="backtest-buy-and-hold">
          {`Buy and hold, after the same costs: ${percentText(buyAndHold.returnPct)}, ${moneyText(buyAndHold.profit, money)}. `
            + `Bought ${dateText(buyAndHold.entryDate)} at ${priceText(buyAndHold.entryPrice, money)}, last close ${dateText(buyAndHold.lastDate)} at ${priceText(buyAndHold.lastClose, money)}.`}
        </div>
      ) : null}
      {bhBaseline || sameDays ? (
        <div style={baselinesBoxStyle} data-testid="backtest-baselines">
          {bhBaseline ? (
            <div style={noteStyle}>
              {`Baseline 1 — Buy and hold (${countText(bhBaseline.symbolCount)} ${bhBaseline.symbolCount === 1 ? 'symbol' : 'symbols'}): ${percentText(bhBaseline.averageReturnPct)}`}
            </div>
          ) : null}
          {sameDays ? (
            <div style={noteStyle}>
              {sameDays.averageReturnPct !== null
                ? priceOnlyAverageReturnPct !== undefined
                  ? `Baseline 2 — Same days (${countText(sameDays.symbolCount)} ${sameDays.symbolCount === 1 ? 'symbol' : 'symbols'}, ${countText(sameDays.tradeCount)} trades): ${percentText(sameDays.averageReturnPct)} (strategy average without dividends: ${percentText(priceOnlyAverageReturnPct)})`
                  : `Baseline 2 — Same days (${countText(sameDays.symbolCount)} ${sameDays.symbolCount === 1 ? 'symbol' : 'symbols'}, ${countText(sameDays.tradeCount)} trades): ${percentText(sameDays.averageReturnPct)} (strategy average: ${percentText(rates?.expectancyPct ?? null)})`
                : `Baseline 2 — Same days: ${sameDays.note ?? 'too few to judge'}`}
            </div>
          ) : null}
        </div>
      ) : null}
    </>
  );
}

function Figure({ name, text }: { name: string; text: string }) {
  return (
    <div style={figureStyle}>
      <dt style={dimStyle}>{name}</dt>
      <dd style={figureValueStyle}>{text}</dd>
    </div>
  );
}

function encodeTradeFilter(filter: BacktestTradeFilter): string {
  switch (filter.kind) {
    case 'all': return 'all';
    case 'wins': return 'wins';
    case 'losses': return 'losses';
    case 'reason': return `reason:${filter.reason}`;
    case 'year': return `year:${filter.year}`;
    case 'symbol': return `symbol:${filter.exchange}:${filter.symbol}`;
  }
}

function decodeTradeFilter(value: string): BacktestTradeFilter {
  if (value === 'wins') return { kind: 'wins' };
  if (value === 'losses') return { kind: 'losses' };
  if (value.startsWith('reason:')) return { kind: 'reason', reason: value.slice('reason:'.length) as BacktestExitReason };
  if (value.startsWith('year:')) {
    const year = Number(value.slice('year:'.length));
    if (Number.isInteger(year) && year > 0) return { kind: 'year', year };
  }
  return { kind: 'all' };
}

function TradeList({ run, onFocusTrade }: { run: BacktestRun; onFocusTrade?: (trade: BacktestTradeRow) => void }) {
  const isIntraday = Boolean(run.complete?.timeFrame);
  const symbolOffsets = new Map<string, number>();
  for (const sym of run.symbols) {
    if (sym.marketUtcOffsetMinutes !== undefined) {
      symbolOffsets.set(`${sym.exchange}:${sym.symbol}`, sym.marketUtcOffsetMinutes);
    }
  }
  const offsetOf = (exchange: string, symbol: string): number =>
    symbolOffsets.get(`${exchange}:${symbol}`) ?? intradaySettingsForExchange(exchange).marketUtcOffsetMinutes;
  const showSide = (run.request.rules?.side ?? 'long') !== 'long'
    || run.trades.some((trade) => trade.side === 'short');
  const headers = isIntraday
    ? ['Symbol', ...(showSide ? ['Side'] : []), 'Entry time', 'Entry price', 'Exit time', 'Exit price', 'Reason', 'Bars', 'MAE %', 'MFE %', 'Return', 'Profit', 'Note']
    : ['Symbol', ...(showSide ? ['Side'] : []), 'Entry date', 'Entry price', 'Entry raw', 'Exit date', 'Exit price', 'Exit raw', 'Reason', 'Bars', 'MAE %', 'MFE %', 'Return', 'Profit', 'Note'];
  return (
    <div style={{ ...tableWrapStyle, maxHeight: 420 }}>
      <table style={tableStyle} aria-label="Trades of this run">
        <thead>
          <tr>
            {headers.map((name) => (
              <th
                key={name}
                style={thStyle}
                title={name === 'MAE %' || name === 'MFE %' ? 'Before costs, from entry fill price' : undefined}
              >
                {name}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {run.trades.map((trade, index) => {
            const open = trade.reason === 'open-at-end';
            const money = moneyStyleOf([trade.exchange]);
            const offset = isIntraday ? offsetOf(trade.exchange, trade.symbol) : 0;
            const entryWhen = isIntraday ? dateTimeText(trade.entryDate, trade.entryTimeUs, offset) : dateText(trade.entryDate);
            const exitWhen = isIntraday ? dateTimeText(trade.exitDate, trade.exitTimeUs, offset) : dateText(trade.exitDate);
            const selected = run.selectedTradeKey !== null && tradeIdentityKey(trade) === run.selectedTradeKey;
            const clickable = Boolean(onFocusTrade);
            return (
              <tr
                key={`${trade.exchange}:${trade.symbol}:${trade.entryTimeUs ?? trade.entryDate}:${index}`}
                style={{
                  ...(clickable ? { cursor: 'pointer' } : {}),
                  ...(selected ? { background: 'var(--accent-faint, rgba(59,130,246,0.12))' } : {}),
                }}
                tabIndex={clickable ? 0 : undefined}
                title={clickable ? 'Click to jump to this trade on the chart' : undefined}
                onClick={clickable ? () => onFocusTrade?.(trade) : undefined}
                onKeyDown={clickable ? (event) => {
                  if (event.key === 'Enter' || event.key === ' ') {
                    event.preventDefault();
                    onFocusTrade?.(trade);
                  }
                } : undefined}
              >
                <td style={tdStyle}>{`${trade.exchange}:${trade.symbol}`}</td>
                {showSide ? <td style={tdStyle}>{trade.side === 'short' ? 'Short' : 'Long'}</td> : null}
                <td style={tdStyle}>{entryWhen}</td>
                <td style={numberCellStyle}>{priceText(trade.entryPrice, money)}</td>
                {!isIntraday ? <td style={numberCellStyle}>{priceText(trade.entryRawPrice, money)}</td> : null}
                <td style={tdStyle}>{open ? `${exitWhen}, last bar` : exitWhen}</td>
                <td style={numberCellStyle}>{priceText(trade.exitPrice, money)}</td>
                {!isIntraday ? (
                  <td style={numberCellStyle}>
                    {trade.exitRawPrice !== null && trade.exitRawPriceOf === 'close' ? `${priceText(trade.exitRawPrice, money)} (close)` : priceText(trade.exitRawPrice, money)}
                  </td>
                ) : null}
                <td style={tdStyle}>{EXIT_REASON_NAMES[trade.reason]}</td>
                <td style={numberCellStyle}>{countText(trade.barsHeld)}</td>
                <td style={numberCellStyle} title="Before costs, from entry fill price">{percentText(trade.maePct ?? null)}</td>
                <td style={numberCellStyle} title="Before costs, from entry fill price">{percentText(trade.mfePct ?? null)}</td>
                <td style={numberCellStyle}>{percentText(trade.returnPct)}</td>
                <td style={numberCellStyle}>{moneyText(trade.profit, money)}</td>
                <td style={tdStyle}>
                  {[
                    trade.dividendCash !== null
                      ? `Dividend cash included: ${priceText(trade.dividendCash, money)}/share.`
                      : trade.dividendDuringTrade
                        ? 'A dividend was paid during this trade and is not in the return.'
                        : '',
                    trade.waitedBars > 0 ? `The exit waited ${countText(trade.waitedBars)} ${trade.waitedBars === 1 ? 'bar' : 'bars'}.` : '',
                  ].filter(Boolean).join(' ')}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

const sectionStyle: React.CSSProperties = { display: 'flex', flexDirection: 'column', gap: 8, padding: 12, minWidth: 0, overflow: 'auto' };
const headingStyle: React.CSSProperties = { margin: 0, fontSize: 14, fontWeight: 700 };
const subheadingStyle: React.CSSProperties = { margin: '8px 0 0', fontSize: 13, fontWeight: 700 };
const dimStyle: React.CSSProperties = { color: 'var(--text-dim)', fontSize: 12 };
const labelLineStyle: React.CSSProperties = { fontSize: 12, fontWeight: 700 };
const noteStyle: React.CSSProperties = { color: 'var(--text-dim)', fontSize: 12 };
const warningStyle: React.CSSProperties = { color: 'var(--text)', background: 'var(--bg2)', border: '1px solid var(--border)', borderRadius: 4, padding: '6px 8px', fontSize: 12 };
const errorStyle: React.CSSProperties = { color: 'var(--red-text)', fontSize: 12, fontWeight: 700 };
const figuresStyle: React.CSSProperties = { display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(190px, 1fr))', gap: 8, margin: 0 };
const figureStyle: React.CSSProperties = { border: '1px solid var(--border)', borderRadius: 4, padding: '6px 8px', background: 'var(--bg1)' };
const figureValueStyle: React.CSSProperties = { margin: '2px 0 0', fontSize: 13, fontWeight: 700, color: 'var(--text)' };
const tradesHeaderStyle: React.CSSProperties = { display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 8 };
const resultsHeaderRowStyle: React.CSSProperties = { display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 8 };
const symbolsHeaderStyle: React.CSSProperties = { display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 8 };
const controlsRowStyle: React.CSSProperties = { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6 };
const baselinesBoxStyle: React.CSSProperties = { display: 'flex', flexDirection: 'column', gap: 4, padding: '6px 8px', border: '1px solid var(--border)', borderRadius: 4, background: 'var(--bg1)' };
const smallSelectStyle: React.CSSProperties = { height: 26, background: 'var(--bg3)', color: 'var(--text)', border: '1px solid var(--border2)', borderRadius: 4, padding: '0 6px', fontSize: 12 };
const smallButtonStyle: React.CSSProperties = { border: '1px solid var(--border)', background: 'var(--bg2)', color: 'var(--text)', borderRadius: 4, padding: '2px 6px', fontSize: 11, cursor: 'pointer' };
const savedBannerStyle: React.CSSProperties = { display: 'flex', flexDirection: 'column', gap: 6, padding: '6px 8px', border: '1px solid var(--border)', borderRadius: 4, background: 'var(--bg1)', fontSize: 12 };
const savedBannerRowStyle: React.CSSProperties = { display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 8 };
const saveBarStyle: React.CSSProperties = { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8 };
const saveInputStyle: React.CSSProperties = { height: 28, minWidth: 180, flex: '0 1 260px', boxSizing: 'border-box', background: 'var(--bg3)', color: 'var(--text)', border: '1px solid var(--border2)', borderRadius: 4, padding: '0 8px', fontSize: 12 };
const moreStyle: React.CSSProperties = { display: 'flex', alignItems: 'center', gap: 12 };
const tableWrapStyle: React.CSSProperties = { flex: '0 0 auto', overflow: 'auto', border: '1px solid var(--border)', background: 'var(--bg1)' };
const tableStyle: React.CSSProperties = { width: '100%', borderCollapse: 'collapse', fontSize: 12 };
const thStyle: React.CSSProperties = { position: 'sticky', top: 0, zIndex: 1, padding: '6px 8px', textAlign: 'left', whiteSpace: 'nowrap', color: 'var(--text-dim)', background: 'var(--bg2)', borderBottom: '1px solid var(--border)' };
const tdStyle: React.CSSProperties = { padding: '5px 8px', borderBottom: '1px solid var(--border)', whiteSpace: 'nowrap' };
const numberCellStyle: React.CSSProperties = { ...tdStyle, textAlign: 'right', fontVariantNumeric: 'tabular-nums' };
const buttonStyle: React.CSSProperties = { border: '1px solid var(--border)', background: 'var(--bg2)', color: 'var(--text)', borderRadius: 4, padding: '5px 10px', fontSize: 12, cursor: 'pointer' };
