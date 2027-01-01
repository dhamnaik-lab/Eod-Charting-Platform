import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { BacktesterCharts } from '@/components/BacktesterCharts';
import { moneyStyleOf } from '@/plugins/exchangeProfiles';
import type { BacktestAnalytics, BacktestExitBreakdownEntry } from '@/platform';

const SAMPLE_EXIT: BacktestExitBreakdownEntry[] = [
  { reason: 'target', count: 2, winCount: 2, totalProfit: 3000, averageReturnPct: 1.5 },
  { reason: 'stop', count: 1, winCount: 0, totalProfit: -1000, averageReturnPct: -1.0 },
];

const DAILY_ANALYTICS: BacktestAnalytics = {
  runId: 'run-1',
  closedTrades: 32,
  isIntraday: false,
  equityCurve: [
    { date: 20260105, value: 1000 },
    { date: 20260115, value: -500 },
    { date: 20260210, value: 2500 },
  ],
  drawdownCurve: [
    { date: 20260105, value: 0 },
    { date: 20260115, value: -1500 },
    { date: 20260210, value: 0 },
  ],
  maxDrawdown: 1500,
  monthlyReturns: [
    { year: 2026, month: 1, tradeCount: 2, totalProfit: -500, avgReturnPct: -0.25 },
    { year: 2026, month: 2, tradeCount: 30, totalProfit: 3000, avgReturnPct: 1.0 },
  ],
  returnHistogram: [
    { lowPct: -2, highPct: 0, count: 10 },
    { lowPct: 0, highPct: 2, count: 22 },
  ],
  medianReturnPct: 0.75,
  maeMfePoints: [
    { exchange: 'NSE', symbol: 'TCS', entryDate: 20260102, exitDate: 20260105, maePct: -1.2, mfePct: 2.5, returnPct: 1.0, isWin: true },
    { exchange: 'NSE', symbol: 'TCS', entryDate: 20260110, exitDate: 20260115, maePct: -3.0, mfePct: 0.4, returnPct: -1.5, isWin: false },
  ],
  maeMfeTotalCount: 2,
  maeMfeSampled: false,
  tradesCut: false,
  cancelled: false,
};

const render = (node: React.ReactElement) => renderToStaticMarkup(node);

describe('BacktesterCharts', () => {
  it('renders cleanly with 0 closed trades and still shows exit breakdown if supplied', () => {
    const html = render(
      <BacktesterCharts
        money={moneyStyleOf(['NSE'])}
        analytics={{
          ...DAILY_ANALYTICS,
          closedTrades: 0,
          equityCurve: [],
          drawdownCurve: [],
          monthlyReturns: [],
          returnHistogram: [],
          maeMfePoints: [],
          maeMfeTotalCount: 0,
          medianReturnPct: undefined,
        }}
        loading={false}
        errorText=""
        exitBreakdown={SAMPLE_EXIT}
      />,
    );
    expect(html).toContain('No closed trades to chart.');
    expect(html).toContain('data-testid="backtest-exit-breakdown"');
    expect(html).not.toContain('data-testid="backtest-equity-card"');
  });

  it('respects < 30 trades rule by hiding median on histogram while rendering exit breakdown and curves', () => {
    const html = render(
      <BacktesterCharts
        money={moneyStyleOf(['NSE'])}
        analytics={{ ...DAILY_ANALYTICS, closedTrades: 12, medianReturnPct: undefined }}
        loading={false}
        errorText=""
        exitBreakdown={SAMPLE_EXIT}
        tradeStudy
      />,
    );
    expect(html).toContain('Sum of fixed-amount closed trades (not compounded portfolio equity).');
    expect(html).toContain('Median withheld (&lt; 30 trades)');
    expect(html).toContain('data-testid="backtest-equity-card"');
    expect(html).toContain('data-testid="backtest-monthly-heatmap"');
    expect(html).toContain('data-testid="backtest-exit-breakdown"');
    expect(html).toContain('data-testid="backtest-mae-mfe-card"');
  });

  it('renders full daily analytics and median marker for >= 30 closed trades', () => {
    const html = render(
      <BacktesterCharts
        money={moneyStyleOf(['NSE'])}
        analytics={DAILY_ANALYTICS}
        loading={false}
        errorText=""
        exitBreakdown={SAMPLE_EXIT}
      />,
    );
    expect(html).toContain('Median: 0.75%');
    expect(html).toContain('>Med<');
    expect(html).toContain('>2026<');
  });

  it('handles legacy saved runs without MAE/MFE data and intraday runs cleanly', () => {
    const html = render(
      <BacktesterCharts
        money={moneyStyleOf(['NSE'])}
        analytics={{
          ...DAILY_ANALYTICS,
          isIntraday: true,
          maeMfePoints: [],
          maeMfeTotalCount: 0,
        }}
        loading={false}
        errorText=""
        exitBreakdown={[]}
      />,
    );
    expect(html).toContain('MAE/MFE excursion data is not available');
    expect(html).not.toContain('data-testid="backtest-exit-breakdown"');
  });
});
