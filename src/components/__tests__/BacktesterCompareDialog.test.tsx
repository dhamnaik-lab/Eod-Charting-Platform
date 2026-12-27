import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { BacktesterCompareDialog } from '@/components/BacktesterCompareDialog';
import type { BacktestComparison } from '@/platform';

const baseSide = (label: string, totalProfit: number, winRatePct: number) => ({
  label,
  runId: label,
  isSaved: true,
  scopeText: 'NSE:TCS',
  priceLabel: 'Adjusted prices (Split + Bonus + Demerger + Rights). Price return, dividends not included.',
  includeDividends: false,
  tradeCount: 35,
  keptTrades: 35,
  tradesCut: false,
  figures: {
    closedTrades: 35,
    openAtEnd: 0,
    wins: 21,
    losses: 14,
    unchanged: 0,
    entriesWithoutRange: 0,
    signalsOnLastBar: 0,
    signalsWhileInPosition: 0,
    exitsThatWaited: 0,
    waitedBars: 0,
    totalProfit,
    averageBarsHeld: 5,
    barsInPositionPct: 20,
    exitBreakdown: [],
    rates: {
      winRatePct,
      winRateLowPct: 40,
      winRateHighPct: 75,
      averageWinPct: 3,
      averageLossPct: -1.5,
      expectancyPct: 1.2,
      largestFall: 4000,
      profitFactor: 2.1,
      payoffRatio: 2.0,
      medianReturnPct: 0.8,
      maxWinStreak: 5,
      maxLossStreak: 3,
      sqn: 1.7,
    },
  },
  analytics: {
    runId: label,
    closedTrades: 35,
    isIntraday: false,
    equityCurve: [
      { date: 20250105, value: 0 },
      { date: 20250605, value: totalProfit },
    ],
    drawdownCurve: [
      { date: 20250105, value: 0 },
      { date: 20250605, value: -1000 },
    ],
    maxDrawdown: 1000,
    monthlyReturns: [],
    returnHistogram: [],
    maeMfePoints: [],
    maeMfeTotalCount: 0,
    maeMfeSampled: false,
    tradesCut: false,
    cancelled: false,
  },
});

describe('BacktesterCompareDialog', () => {
  it('renders side-by-side deltas, overlaid SVG curves, and compatibility warnings', () => {
    const comparison: BacktestComparison = {
      runA: baseSide('Run A', 10_000, 55),
      runB: { ...baseSide('Run B', 14_500, 62), includeDividends: true, scopeText: 'NSE:INFY' },
      deltas: {
        closedTradesDelta: 0,
        totalProfitDelta: 4_500,
        winRatePctDelta: 7,
        expectancyPctDelta: 0.4,
        largestFallDelta: -500,
        profitFactorDelta: 0.3,
        payoffRatioDelta: 0.1,
        medianReturnPctDelta: 0.2,
        sqnDelta: 0.25,
      },
      compatibilityWarnings: [
        'Different symbol scopes: Run A is "NSE:TCS", Run B is "NSE:INFY".',
        'Different dividend settings: Run A has dividends OFF, Run B has dividends ON.',
      ],
    };
    const html = renderToStaticMarkup(<BacktesterCompareDialog comparison={comparison} onClose={vi.fn()} />);
    expect(html).toContain('data-testid="backtest-compare-warnings"');
    expect(html).toContain('Different symbol scopes');
    expect(html).toContain('Different dividend settings');
    expect(html).toContain('Overlaid running profit and drawdown curves');
    expect(html).toContain('+₹4,500.00');
    expect(html).toContain('+7.00%');
    expect(html).toContain('Deltas are computed in Rust as B minus A.');
  });
});
