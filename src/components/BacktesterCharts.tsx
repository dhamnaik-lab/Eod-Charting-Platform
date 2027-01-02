import React, { memo, useMemo, useState } from 'react';
import {
  compactMoneyText,
  countText,
  dateText,
  EXIT_REASON_NAMES,
  moneyText,
  percentText,
} from '@/features/backtester/formatBacktest';
import type {
  BacktestAnalytics,
  BacktestCurvePoint,
  BacktestExitBreakdownEntry,
  BacktestHistogramBin,
  BacktestMaeMfePoint,
  BacktestMonthlyProfit,
} from '@/platform';
import type { MoneyStyle } from '@/plugins/exchangeProfiles';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const;

export interface BacktesterChartsProps {
  analytics: BacktestAnalytics | null;
  loading: boolean;
  errorText: string;
  exitBreakdown?: BacktestExitBreakdownEntry[];
  /** How the amounts of this run are written. */
  money: MoneyStyle;
  /** Shown on fixed-amount study-of-trades runs so curves never imply compounded equity. */
  tradeStudy?: boolean;
  /** Default expanded state (true). */
  defaultOpen?: boolean;
}

/** Pure SVG analytics panel for Backtester V2 (zero external charting packages). */
export const BacktesterCharts = memo(function BacktesterCharts({
  analytics,
  loading,
  errorText,
  exitBreakdown = [],
  money,
  tradeStudy = true,
  defaultOpen = true,
}: BacktesterChartsProps) {
  const [open, setOpen] = useState(defaultOpen);

  return (
    <div style={wrapStyle} data-testid="backtester-charts">
      <div style={headerRowStyle}>
        <button
          type="button"
          style={toggleButtonStyle}
          aria-expanded={open}
          onClick={() => setOpen((value) => !value)}
        >
          {`${open ? '▼' : '▶'} Analytics & charts`}
        </button>
        {analytics && analytics.closedTrades > 0 && tradeStudy ? (
          <span style={dimStyle}>Sum of fixed-amount closed trades (not compounded portfolio equity).</span>
        ) : null}
      </div>
      {!open ? null : (
        <div style={bodyStyle}>
          {errorText ? <div role="alert" style={errorStyle}>{`Analytics could not be loaded: ${errorText}`}</div> : null}
          {loading ? <div role="status" style={dimStyle}>Loading analytics...</div> : null}
          {!loading && (!analytics || analytics.closedTrades === 0) ? (
            <div style={dimStyle}>No closed trades to chart.</div>
          ) : null}
          {analytics && analytics.closedTrades > 0 ? (
            <>
              <EquityAndDrawdownChart
                equity={analytics.equityCurve}
                drawdown={analytics.drawdownCurve}
                maxDrawdown={analytics.maxDrawdown}
                money={money}
                tradeStudy={tradeStudy}
              />
              <div style={gridTwoStyle}>
                <ReturnHistogram
                  bins={analytics.returnHistogram}
                  medianReturnPct={analytics.medianReturnPct}
                />
                <MaeMfeScatter
                  points={analytics.maeMfePoints}
                  totalCount={analytics.maeMfeTotalCount}
                  sampled={analytics.maeMfeSampled}
                />
              </div>
              <MonthlyHeatmap rows={analytics.monthlyReturns} money={money} />
            </>
          ) : null}
          {exitBreakdown.length > 0 ? <ExitBreakdownTable entries={exitBreakdown} money={money} /> : null}
        </div>
      )}
    </div>
  );
});

export function EquityAndDrawdownChart({
  equity,
  drawdown,
  maxDrawdown,
  money,
  tradeStudy,
}: {
  equity: BacktestCurvePoint[];
  drawdown: BacktestCurvePoint[];
  maxDrawdown: number;
  money: MoneyStyle;
  tradeStudy: boolean;
}) {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const width = 680;
  const eqHeight = 148;
  const ddHeight = 82;
  const pad = { left: 68, right: 14, top: 10, bottom: 20 };
  const plotW = width - pad.left - pad.right;

  const { eqMin, eqMax, ddMin } = useMemo(() => {
    let minE = 0;
    let maxE = 0;
    for (const pt of equity) {
      if (pt.value < minE) minE = pt.value;
      if (pt.value > maxE) maxE = pt.value;
    }
    if (minE === maxE) {
      minE -= 100;
      maxE += 100;
    }
    let minD = 0;
    for (const pt of drawdown) {
      if (pt.value < minD) minD = pt.value;
    }
    if (minD === 0) minD = -100;
    return { eqMin: minE, eqMax: maxE, ddMin: minD };
  }, [equity, drawdown]);

  if (equity.length === 0) return null;

  const xOf = (idx: number) =>
    equity.length === 1 ? pad.left + plotW / 2 : pad.left + (idx / (equity.length - 1)) * plotW;
  const eqYOf = (val: number) =>
    pad.top + ((eqMax - val) / (eqMax - eqMin)) * (eqHeight - pad.top - pad.bottom);
  const ddYOf = (val: number) =>
    pad.top + ((0 - val) / (0 - ddMin)) * (ddHeight - pad.top - pad.bottom);

  const eqLine = equity.map((pt, i) => `${i === 0 ? 'M' : 'L'}${xOf(i).toFixed(1)},${eqYOf(pt.value).toFixed(1)}`).join(' ');
  const ddBaseY = ddYOf(0);
  const ddLine = drawdown.map((pt, i) => `${i === 0 ? 'M' : 'L'}${xOf(i).toFixed(1)},${ddYOf(pt.value).toFixed(1)}`).join(' ');
  const ddArea = `${ddLine} L${xOf(drawdown.length - 1).toFixed(1)},${ddBaseY.toFixed(1)} L${xOf(0).toFixed(1)},${ddBaseY.toFixed(1)} Z`;

  const zeroY = eqYOf(0);
  const activeIdx = hoverIdx !== null && hoverIdx >= 0 && hoverIdx < equity.length ? hoverIdx : null;
  const activeEq = activeIdx !== null ? equity[activeIdx]! : null;
  const activeDd = activeIdx !== null ? drawdown[activeIdx] : undefined;

  const handleMove = (event: React.MouseEvent<SVGSVGElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    if (rect.width <= 0) return;
    const svgX = ((event.clientX - rect.left) / rect.width) * width;
    const clamped = Math.max(0, Math.min(plotW, svgX - pad.left));
    const idx = equity.length === 1 ? 0 : Math.round((clamped / plotW) * (equity.length - 1));
    setHoverIdx(idx);
  };

  return (
    <div style={cardStyle} data-testid="backtest-equity-card">
      <div style={cardHeaderStyle}>
        <strong style={cardTitleStyle}>
          {tradeStudy ? 'Running profit & underwater drawdown' : 'Equity & underwater drawdown'}
        </strong>
        <span style={dimStyle}>
          {activeEq
            ? `${dateText(activeEq.date)} | Running profit: ${moneyText(activeEq.value, money)} | Drawdown: ${moneyText(activeDd?.value ?? 0, money)}`
            : `Max drawdown: ${moneyText(maxDrawdown, money)} (${countText(equity.length)} points)`}
        </span>
      </div>
      <svg
        viewBox={`0 0 ${width} ${eqHeight + ddHeight}`}
        style={svgStyle}
        role="img"
        aria-label="Running profit and underwater drawdown chart"
        onMouseMove={handleMove}
        onMouseLeave={() => setHoverIdx(null)}
      >
        <line x1={pad.left} x2={width - pad.right} y1={zeroY} y2={zeroY} stroke="var(--border2)" strokeDasharray="3 3" />
        <text x={pad.left - 6} y={eqYOf(eqMax) + 4} textAnchor="end" fontSize="10" fill="var(--text-dim)">{compactMoneyText(eqMax, money)}</text>
        <text x={pad.left - 6} y={eqYOf(eqMin) + 4} textAnchor="end" fontSize="10" fill="var(--text-dim)">{compactMoneyText(eqMin, money)}</text>
        <path d={eqLine} fill="none" stroke="var(--accent-text, var(--accent))" strokeWidth="1.75" />
        <text x={pad.left} y={eqHeight - 4} fontSize="10" fill="var(--text-dim)">{dateText(equity[0]!.date)}</text>
        <text x={width - pad.right} y={eqHeight - 4} textAnchor="end" fontSize="10" fill="var(--text-dim)">{dateText(equity[equity.length - 1]!.date)}</text>

        <g transform={`translate(0, ${eqHeight})`}>
          <line x1={pad.left} x2={width - pad.right} y1={ddBaseY} y2={ddBaseY} stroke="var(--border2)" />
          <text x={pad.left - 6} y={ddBaseY + 4} textAnchor="end" fontSize="10" fill="var(--text-dim)">{compactMoneyText(0, money)}</text>
          <text x={pad.left - 6} y={ddYOf(ddMin) + 4} textAnchor="end" fontSize="10" fill="var(--text-dim)">{compactMoneyText(ddMin, money)}</text>
          <path d={ddArea} fill="var(--red, #ef4444)" opacity="0.22" />
          <path d={ddLine} fill="none" stroke="var(--red-text, var(--red))" strokeWidth="1.25" />
          <text x={pad.left + 4} y={ddHeight - 4} fontSize="10" fill="var(--text-dim)">Drawdown from peak</text>
        </g>

        {activeIdx !== null ? (
          <>
            <line
              x1={xOf(activeIdx)}
              x2={xOf(activeIdx)}
              y1={pad.top}
              y2={eqHeight + ddHeight - pad.bottom}
              stroke="var(--text-mute)"
              strokeDasharray="2 2"
            />
            <circle cx={xOf(activeIdx)} cy={eqYOf(activeEq!.value)} r="3.5" fill="var(--accent-text, var(--accent))" />
            {activeDd ? (
              <circle cx={xOf(activeIdx)} cy={eqHeight + ddYOf(activeDd.value)} r="3" fill="var(--red-text, var(--red))" />
            ) : null}
          </>
        ) : null}
      </svg>
    </div>
  );
}

function ReturnHistogram({
  bins,
  medianReturnPct,
}: {
  bins: BacktestHistogramBin[];
  medianReturnPct?: number;
}) {
  if (bins.length === 0) return null;
  const width = 340;
  const height = 160;
  const pad = { left: 32, right: 12, top: 18, bottom: 26 };
  const plotW = width - pad.left - pad.right;
  const plotH = height - pad.top - pad.bottom;
  const maxCount = Math.max(1, ...bins.map((b) => b.count));
  const lo = bins[0]!.lowPct;
  const hi = bins[bins.length - 1]!.highPct;
  const span = Math.max(1e-9, hi - lo);
  const xFor = (v: number) => pad.left + ((v - lo) / span) * plotW;
  const barW = Math.max(2, plotW / bins.length - 1);

  return (
    <div style={cardStyle} data-testid="backtest-histogram-card">
      <div style={cardHeaderStyle}>
        <strong style={cardTitleStyle}>Return distribution (%)</strong>
        <span style={dimStyle}>
          {medianReturnPct !== undefined ? `Median: ${percentText(medianReturnPct)}` : 'Median withheld (< 30 trades)'}
        </span>
      </div>
      <svg viewBox={`0 0 ${width} ${height}`} style={svgStyle} role="img" aria-label="Trade return distribution histogram">
        <line x1={pad.left} x2={width - pad.right} y1={pad.top + plotH} y2={pad.top + plotH} stroke="var(--border2)" />
        {bins.map((bin, idx) => {
          const h = (bin.count / maxCount) * plotH;
          const x = pad.left + (idx / bins.length) * plotW;
          const y = pad.top + plotH - h;
          const fill = bin.highPct <= 0 ? 'var(--red, #ef4444)' : bin.lowPct >= 0 ? 'var(--green, #22c55e)' : 'var(--accent)';
          return (
            <rect key={`${bin.lowPct}-${bin.highPct}`} x={x} y={y} width={barW} height={h} fill={fill} opacity="0.82">
              <title>{`${percentText(bin.lowPct)} to ${percentText(bin.highPct)}: ${countText(bin.count)} trades`}</title>
            </rect>
          );
        })}
        {lo <= 0 && hi >= 0 ? (
          <line x1={xFor(0)} x2={xFor(0)} y1={pad.top} y2={pad.top + plotH} stroke="var(--text-dim)" strokeDasharray="3 2" />
        ) : null}
        {medianReturnPct !== undefined && medianReturnPct >= lo && medianReturnPct <= hi ? (
          <>
            <line
              x1={xFor(medianReturnPct)}
              x2={xFor(medianReturnPct)}
              y1={pad.top}
              y2={pad.top + plotH}
              stroke="var(--yellow-text, #f59e0b)"
              strokeWidth="1.5"
            />
            <text x={xFor(medianReturnPct)} y={pad.top - 4} textAnchor="middle" fontSize="9" fill="var(--yellow-text, #f59e0b)">
              Med
            </text>
          </>
        ) : null}
        <text x={pad.left} y={height - 8} fontSize="10" fill="var(--text-dim)">{percentText(lo)}</text>
        <text x={width - pad.right} y={height - 8} textAnchor="end" fontSize="10" fill="var(--text-dim)">{percentText(hi)}</text>
        <text x={pad.left - 4} y={pad.top + 8} textAnchor="end" fontSize="10" fill="var(--text-dim)">{countText(maxCount)}</text>
      </svg>
    </div>
  );
}

function MaeMfeScatter({
  points,
  totalCount,
  sampled,
}: {
  points: BacktestMaeMfePoint[];
  totalCount: number;
  sampled: boolean;
}) {
  if (totalCount === 0 || points.length === 0) {
    return (
      <div style={cardStyle} data-testid="backtest-mae-mfe-card">
        <div style={cardHeaderStyle}>
          <strong style={cardTitleStyle}>MAE vs MFE (%)</strong>
        </div>
        <div style={dimStyle}>MAE/MFE excursion data is not available for this run (legacy saved run or no excursion data).</div>
      </div>
    );
  }
  const width = 340;
  const height = 160;
  const pad = { left: 38, right: 12, top: 14, bottom: 26 };
  const plotW = width - pad.left - pad.right;
  const plotH = height - pad.top - pad.bottom;

  let minMae = -1;
  let maxMfe = 1;
  for (const pt of points) {
    if (pt.maePct < minMae) minMae = pt.maePct;
    if (pt.mfePct > maxMfe) maxMfe = pt.mfePct;
  }
  const xOf = (mae: number) => pad.left + ((mae - minMae) / Math.max(1e-9, 0 - minMae)) * plotW;
  const yOf = (mfe: number) => pad.top + ((maxMfe - mfe) / Math.max(1e-9, maxMfe)) * plotH;

  return (
    <div style={cardStyle} data-testid="backtest-mae-mfe-card">
      <div style={cardHeaderStyle}>
        <strong style={cardTitleStyle}>MAE vs MFE (before costs)</strong>
        <span style={dimStyle}>
          {sampled ? `Sampled ${countText(points.length)} of ${countText(totalCount)}` : `${countText(totalCount)} trades`}
        </span>
      </div>
      <svg viewBox={`0 0 ${width} ${height}`} style={svgStyle} role="img" aria-label="MAE versus MFE scatter plot">
        <line x1={pad.left} x2={width - pad.right} y1={pad.top + plotH} y2={pad.top + plotH} stroke="var(--border2)" />
        <line x1={width - pad.right} x2={width - pad.right} y1={pad.top} y2={pad.top + plotH} stroke="var(--border2)" />
        {points.map((pt, i) => (
          <circle
            key={`${pt.exchange}:${pt.symbol}:${pt.entryDate}:${pt.exitDate}:${i}`}
            cx={xOf(pt.maePct)}
            cy={yOf(pt.mfePct)}
            r="2.6"
            fill={pt.isWin ? 'var(--green, #22c55e)' : 'var(--red, #ef4444)'}
            opacity="0.72"
          >
            <title>
              {`${pt.exchange}:${pt.symbol} (${dateText(pt.entryDate)} → ${dateText(pt.exitDate)}) | MAE ${percentText(pt.maePct)} | MFE ${percentText(pt.mfePct)} | Return ${percentText(pt.returnPct)}`}
            </title>
          </circle>
        ))}
        <text x={pad.left} y={height - 8} fontSize="10" fill="var(--text-dim)">{`MAE ${percentText(minMae)}`}</text>
        <text x={width - pad.right} y={height - 8} textAnchor="end" fontSize="10" fill="var(--text-dim)">0%</text>
        <text x={pad.left - 4} y={pad.top + 8} textAnchor="end" fontSize="10" fill="var(--text-dim)">{percentText(maxMfe)}</text>
      </svg>
    </div>
  );
}

function MonthlyHeatmap({ rows, money }: { rows: BacktestMonthlyProfit[]; money: MoneyStyle }) {
  const { years, maxAbs } = useMemo(() => {
    const byYear = new Map<number, Map<number, BacktestMonthlyProfit>>();
    let peak = 0;
    for (const row of rows) {
      const abs = Math.abs(row.totalProfit);
      if (abs > peak) peak = abs;
      let yearMap = byYear.get(row.year);
      if (!yearMap) {
        yearMap = new Map();
        byYear.set(row.year, yearMap);
      }
      yearMap.set(row.month, row);
    }
    const sorted = [...byYear.entries()].sort((a, b) => a[0] - b[0]);
    return { years: sorted, maxAbs: peak || 1 };
  }, [rows]);

  if (years.length === 0) return null;

  const cellBg = (amount: number): string => {
    if (amount === 0) return 'transparent';
    const intensity = 0.12 + 0.43 * Math.min(1, Math.abs(amount) / maxAbs);
    return amount > 0 ? `rgba(34, 197, 94, ${intensity.toFixed(2)})` : `rgba(239, 68, 68, ${intensity.toFixed(2)})`;
  };

  return (
    <div style={cardStyle} data-testid="backtest-monthly-heatmap">
      <div style={cardHeaderStyle}>
        <strong style={cardTitleStyle}>Monthly P&amp;L heatmap</strong>
        <span style={dimStyle}>Closed trade profit by exit month</span>
      </div>
      <div style={{ overflowX: 'auto' }}>
        <table style={heatmapTableStyle} aria-label="Monthly profit heatmap">
          <thead>
            <tr>
              <th style={heatThStyle}>Year</th>
              {MONTHS.map((m) => <th key={m} style={heatThStyle}>{m}</th>)}
              <th style={heatThStyle}>Total</th>
            </tr>
          </thead>
          <tbody>
            {years.map(([year, monthMap]) => {
              let yearTotal = 0;
              for (const item of monthMap.values()) yearTotal += item.totalProfit;
              return (
                <tr key={year}>
                  <td style={{ ...heatTdStyle, fontWeight: 700, textAlign: 'left' }}>{year}</td>
                  {MONTHS.map((_, i) => {
                    const cell = monthMap.get(i + 1);
                    if (!cell) return <td key={i} style={{ ...heatTdStyle, color: 'var(--text-mute)' }}>–</td>;
                    return (
                      <td
                        key={i}
                        style={{ ...heatTdStyle, background: cellBg(cell.totalProfit) }}
                        title={`${year}-${String(i + 1).padStart(2, '0')}: ${moneyText(cell.totalProfit, money)} (${countText(cell.tradeCount)} trades, avg ${percentText(cell.avgReturnPct)})`}
                      >
                        {compactMoneyText(cell.totalProfit, money)}
                      </td>
                    );
                  })}
                  <td style={{ ...heatTdStyle, fontWeight: 700, background: cellBg(yearTotal) }}>
                    {compactMoneyText(yearTotal, money)}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function ExitBreakdownTable({ entries, money }: { entries: BacktestExitBreakdownEntry[]; money: MoneyStyle }) {
  return (
    <div style={cardStyle} data-testid="backtest-exit-breakdown">
      <div style={cardHeaderStyle}>
        <strong style={cardTitleStyle}>Exit-reason breakdown</strong>
        <span style={dimStyle}>All closed trades by exit trigger</span>
      </div>
      <div style={{ overflowX: 'auto' }}>
        <table style={heatmapTableStyle} aria-label="Exit reason breakdown">
          <thead>
            <tr>
              {['Reason', 'Trades', 'Wins', 'Avg return', 'Total profit'].map((label) => (
                <th key={label} style={heatThStyle}>{label}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {entries.map((entry) => (
              <tr key={entry.reason}>
                <td style={{ ...heatTdStyle, textAlign: 'left' }}>{EXIT_REASON_NAMES[entry.reason]}</td>
                <td style={heatTdStyle}>{countText(entry.count)}</td>
                <td style={heatTdStyle}>{countText(entry.winCount)}</td>
                <td style={heatTdStyle}>{percentText(entry.averageReturnPct)}</td>
                <td style={heatTdStyle}>{moneyText(entry.totalProfit, money)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

const wrapStyle: React.CSSProperties = {
  border: '1px solid var(--border)',
  borderRadius: 4,
  padding: '6px 8px',
  background: 'var(--bg2)',
  display: 'flex',
  flexDirection: 'column',
  gap: 8,
};
const headerRowStyle: React.CSSProperties = {
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: 8,
};
const toggleButtonStyle: React.CSSProperties = {
  border: 'none',
  background: 'transparent',
  color: 'var(--text)',
  fontSize: 13,
  fontWeight: 700,
  cursor: 'pointer',
  padding: 0,
};
const bodyStyle: React.CSSProperties = { display: 'flex', flexDirection: 'column', gap: 8 };
const gridTwoStyle: React.CSSProperties = {
  display: 'grid',
  gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))',
  gap: 8,
};
const cardStyle: React.CSSProperties = {
  border: '1px solid var(--border)',
  borderRadius: 4,
  padding: '6px 8px',
  background: 'var(--bg1, var(--bg))',
  display: 'flex',
  flexDirection: 'column',
  gap: 6,
};
const cardHeaderStyle: React.CSSProperties = {
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'baseline',
  justifyContent: 'space-between',
  gap: 6,
};
const cardTitleStyle: React.CSSProperties = { fontSize: 12, color: 'var(--text)' };
const dimStyle: React.CSSProperties = { fontSize: 11, color: 'var(--text-dim)' };
const errorStyle: React.CSSProperties = { fontSize: 12, color: 'var(--red-text)', fontWeight: 700 };
const svgStyle: React.CSSProperties = { width: '100%', height: 'auto', display: 'block' };
const heatmapTableStyle: React.CSSProperties = {
  width: '100%',
  borderCollapse: 'collapse',
  fontSize: 11,
  fontVariantNumeric: 'tabular-nums',
};
const heatThStyle: React.CSSProperties = {
  padding: '3px 5px',
  textAlign: 'center',
  color: 'var(--text-dim)',
  borderBottom: '1px solid var(--border)',
  whiteSpace: 'nowrap',
};
const heatTdStyle: React.CSSProperties = {
  padding: '3px 5px',
  textAlign: 'right',
  borderBottom: '1px solid var(--border)',
  whiteSpace: 'nowrap',
};
