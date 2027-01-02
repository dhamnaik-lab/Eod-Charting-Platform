import React, { memo, useMemo } from 'react';
import {
  averageText,
  compactMoneyText,
  countText,
  dateText,
  moneyText,
  NOTHING,
  percentText,
} from '@/features/backtester/formatBacktest';
import { exchangeOfScopeText } from '@/features/backtester/runScope';
import type { BacktestComparison, BacktestCurvePoint } from '@/platform';
import { moneyStyleOf, type MoneyStyle } from '@/plugins/exchangeProfiles';

export interface BacktesterCompareDialogProps {
  comparison: BacktestComparison;
  /** For the money of a run over watchlists, whose text names no exchange. */
  homeExchange?: string;
  onClose: () => void;
}

const COLOR_A = 'var(--accent-text, #60a5fa)';
const COLOR_B = 'var(--yellow-text, #f59e0b)';

/** Side-by-side Saved-Run A/B comparison modal rendering Rust `BacktestComparison` verbatim. */
export const BacktesterCompareDialog = memo(function BacktesterCompareDialog({
  comparison,
  homeExchange = '',
  onClose,
}: BacktesterCompareDialogProps) {
  const { runA, runB, deltas, compatibilityWarnings } = comparison;
  const ra = runA.figures.rates;
  const rb = runB.figures.rates;
  const exchangeA = exchangeOfScopeText(runA.scopeText) ?? homeExchange;
  const exchangeB = exchangeOfScopeText(runB.scopeText) ?? homeExchange;
  const moneyA = moneyStyleOf([exchangeA]);
  const moneyB = moneyStyleOf([exchangeB]);
  const money = moneyStyleOf([exchangeA, exchangeB]);

  const rows: Array<[string, string, string, string]> = [
    [
      'Closed trades',
      countText(runA.figures.closedTrades),
      countText(runB.figures.closedTrades),
      signedWhole(deltas.closedTradesDelta),
    ],
    [
      'Total profit',
      moneyText(runA.figures.totalProfit, moneyA),
      moneyText(runB.figures.totalProfit, moneyB),
      signedMoney(deltas.totalProfitDelta, money),
    ],
    [
      'Win rate',
      ra ? percentText(ra.winRatePct) : (runA.figures.note ?? 'too few to judge'),
      rb ? percentText(rb.winRatePct) : (runB.figures.note ?? 'too few to judge'),
      signedPercent(deltas.winRatePctDelta ?? null),
    ],
    [
      'Expectancy / trade',
      ra ? percentText(ra.expectancyPct) : NOTHING,
      rb ? percentText(rb.expectancyPct) : NOTHING,
      signedPercent(deltas.expectancyPctDelta ?? null),
    ],
    [
      money.sign ? `Max drawdown (${money.sign})` : 'Max drawdown',
      ra ? moneyText(ra.largestFall, moneyA) : NOTHING,
      rb ? moneyText(rb.largestFall, moneyB) : NOTHING,
      signedMoney(deltas.largestFallDelta ?? null, money),
    ],
    [
      'Profit factor',
      ra ? averageText(ra.profitFactor ?? null) : NOTHING,
      rb ? averageText(rb.profitFactor ?? null) : NOTHING,
      signedAverage(deltas.profitFactorDelta ?? null),
    ],
    [
      'Payoff ratio',
      ra ? averageText(ra.payoffRatio ?? null) : NOTHING,
      rb ? averageText(rb.payoffRatio ?? null) : NOTHING,
      signedAverage(deltas.payoffRatioDelta ?? null),
    ],
    [
      'Median return',
      ra ? percentText(ra.medianReturnPct ?? null) : NOTHING,
      rb ? percentText(rb.medianReturnPct ?? null) : NOTHING,
      signedPercent(deltas.medianReturnPctDelta ?? null),
    ],
    [
      'SQN',
      ra ? averageText(ra.sqn ?? null) : NOTHING,
      rb ? averageText(rb.sqn ?? null) : NOTHING,
      signedAverage(deltas.sqnDelta ?? null),
    ],
  ];

  return (
    <div style={backdropStyle} role="dialog" aria-modal="true" aria-label="Compare backtest runs" data-testid="backtest-compare-dialog">
      <div style={modalStyle}>
        <div style={headerStyle}>
          <div>
            <h3 style={titleStyle}>Compare backtest runs</h3>
            <div style={legendRowStyle}>
              <span style={{ ...legendChipStyle, borderColor: COLOR_A }}>{`A: ${runA.label} (${runA.scopeText})`}</span>
              <span style={{ ...legendChipStyle, borderColor: COLOR_B }}>{`B: ${runB.label} (${runB.scopeText})`}</span>
            </div>
          </div>
          <button type="button" style={closeButtonStyle} onClick={onClose}>Close</button>
        </div>

        {compatibilityWarnings.length > 0 ? (
          <div style={warningBoxStyle} role="alert" data-testid="backtest-compare-warnings">
            <strong>Compatibility warnings</strong>
            <ul style={warningListStyle}>
              {compatibilityWarnings.map((warning) => (
                <li key={warning}>{warning}</li>
              ))}
            </ul>
          </div>
        ) : null}

        <OverlaidCurves
          equityA={runA.analytics.equityCurve}
          equityB={runB.analytics.equityCurve}
          drawdownA={runA.analytics.drawdownCurve}
          drawdownB={runB.analytics.drawdownCurve}
          money={money}
        />

        <div style={tableWrapStyle}>
          <table style={tableStyle} aria-label="Side-by-side comparison metrics">
            <thead>
              <tr>
                <th style={thStyle}>Metric</th>
                <th style={{ ...thNumStyle, color: COLOR_A }}>{`A: ${runA.label}`}</th>
                <th style={{ ...thNumStyle, color: COLOR_B }}>{`B: ${runB.label}`}</th>
                <th style={thNumStyle}>Delta (B - A)</th>
              </tr>
            </thead>
            <tbody>
              {rows.map(([label, valA, valB, delta]) => (
                <tr key={label}>
                  <td style={tdStyle}>{label}</td>
                  <td style={tdNumStyle}>{valA}</td>
                  <td style={tdNumStyle}>{valB}</td>
                  <td style={{ ...tdNumStyle, fontWeight: 700 }}>{delta}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div style={dimStyle}>
          Sum of fixed-amount closed trades (not compounded portfolio equity). Deltas are computed in Rust as B minus A.
        </div>
      </div>
    </div>
  );
});

function OverlaidCurves({
  equityA,
  equityB,
  drawdownA,
  drawdownB,
  money,
}: {
  equityA: BacktestCurvePoint[];
  equityB: BacktestCurvePoint[];
  drawdownA: BacktestCurvePoint[];
  drawdownB: BacktestCurvePoint[];
  money: MoneyStyle;
}) {
  const width = 720;
  const eqHeight = 160;
  const ddHeight = 84;
  const pad = { left: 68, right: 14, top: 10, bottom: 20 };
  const plotW = width - pad.left - pad.right;

  const bounds = useMemo(() => {
    const allDates = [...equityA, ...equityB, ...drawdownA, ...drawdownB].map((p) => p.date);
    if (allDates.length === 0) return null;
    const minDate = Math.min(...allDates);
    const maxDate = Math.max(...allDates);
    let minE = 0;
    let maxE = 0;
    for (const pt of [...equityA, ...equityB]) {
      if (pt.value < minE) minE = pt.value;
      if (pt.value > maxE) maxE = pt.value;
    }
    if (minE === maxE) {
      minE -= 100;
      maxE += 100;
    }
    let minD = 0;
    for (const pt of [...drawdownA, ...drawdownB]) {
      if (pt.value < minD) minD = pt.value;
    }
    if (minD === 0) minD = -100;
    return { minDate, maxDate, minE, maxE, minD };
  }, [equityA, equityB, drawdownA, drawdownB]);

  if (!bounds) {
    return <div style={dimStyle}>Neither run has closed trades to overlay.</div>;
  }

  const xOf = (date: number) => {
    if (bounds.maxDate === bounds.minDate) return pad.left + plotW / 2;
    return pad.left + ((date - bounds.minDate) / (bounds.maxDate - bounds.minDate)) * plotW;
  };
  const eqY = (val: number) =>
    pad.top + ((bounds.maxE - val) / (bounds.maxE - bounds.minE)) * (eqHeight - pad.top - pad.bottom);
  const ddY = (val: number) =>
    pad.top + ((0 - val) / (0 - bounds.minD)) * (ddHeight - pad.top - pad.bottom);
  const line = (pts: BacktestCurvePoint[], yFn: (v: number) => number) =>
    pts.map((pt, i) => `${i === 0 ? 'M' : 'L'}${xOf(pt.date).toFixed(1)},${yFn(pt.value).toFixed(1)}`).join(' ');

  return (
    <div style={cardStyle}>
      <svg viewBox={`0 0 ${width} ${eqHeight + ddHeight}`} style={svgStyle} role="img" aria-label="Overlaid running profit and drawdown curves">
        <line x1={pad.left} x2={width - pad.right} y1={eqY(0)} y2={eqY(0)} stroke="var(--border2)" strokeDasharray="3 3" />
        <text x={pad.left - 6} y={eqY(bounds.maxE) + 4} textAnchor="end" fontSize="10" fill="var(--text-dim)">{moneyText(bounds.maxE, money)}</text>
        <text x={pad.left - 6} y={eqY(bounds.minE) + 4} textAnchor="end" fontSize="10" fill="var(--text-dim)">{moneyText(bounds.minE, money)}</text>
        {equityA.length > 0 ? <path d={line(equityA, eqY)} fill="none" stroke={COLOR_A} strokeWidth="1.75" /> : null}
        {equityB.length > 0 ? <path d={line(equityB, eqY)} fill="none" stroke={COLOR_B} strokeWidth="1.75" strokeDasharray="4 2" /> : null}
        <text x={pad.left} y={eqHeight - 4} fontSize="10" fill="var(--text-dim)">{dateText(bounds.minDate)}</text>
        <text x={width - pad.right} y={eqHeight - 4} textAnchor="end" fontSize="10" fill="var(--text-dim)">{dateText(bounds.maxDate)}</text>

        <g transform={`translate(0, ${eqHeight})`}>
          <line x1={pad.left} x2={width - pad.right} y1={ddY(0)} y2={ddY(0)} stroke="var(--border2)" />
          <text x={pad.left - 6} y={ddY(0) + 4} textAnchor="end" fontSize="10" fill="var(--text-dim)">{compactMoneyText(0, money)}</text>
          <text x={pad.left - 6} y={ddY(bounds.minD) + 4} textAnchor="end" fontSize="10" fill="var(--text-dim)">{moneyText(bounds.minD, money)}</text>
          {drawdownA.length > 0 ? <path d={line(drawdownA, ddY)} fill="none" stroke={COLOR_A} strokeWidth="1.35" /> : null}
          {drawdownB.length > 0 ? <path d={line(drawdownB, ddY)} fill="none" stroke={COLOR_B} strokeWidth="1.35" strokeDasharray="4 2" /> : null}
          <text x={pad.left + 4} y={ddHeight - 4} fontSize="10" fill="var(--text-dim)">Drawdown from peak</text>
        </g>
      </svg>
    </div>
  );
}

function signedWhole(value: number): string {
  const formatted = countText(Math.abs(value));
  if (value > 0) return `+${formatted}`;
  if (value < 0) return `-${formatted}`;
  return '0';
}

function signedMoney(value: number | null, money: MoneyStyle): string {
  if (value === null) return NOTHING;
  if (value > 0) return `+${moneyText(value, money)}`;
  return moneyText(value, money);
}

function signedPercent(value: number | null): string {
  if (value === null) return NOTHING;
  if (value > 0) return `+${percentText(value)}`;
  return percentText(value);
}

function signedAverage(value: number | null): string {
  if (value === null) return NOTHING;
  if (value > 0) return `+${averageText(value)}`;
  return averageText(value);
}

const backdropStyle: React.CSSProperties = {
  position: 'fixed',
  inset: 0,
  zIndex: 9000,
  background: 'rgba(0, 0, 0, 0.58)',
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  padding: 24,
};
const modalStyle: React.CSSProperties = {
  width: 'min(920px, 100%)',
  maxHeight: '90vh',
  overflowY: 'auto',
  background: 'var(--bg)',
  color: 'var(--text)',
  border: '1px solid var(--border2)',
  borderRadius: 6,
  padding: 14,
  display: 'flex',
  flexDirection: 'column',
  gap: 10,
};
const headerStyle: React.CSSProperties = { display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12 };
const titleStyle: React.CSSProperties = { margin: 0, fontSize: 15, fontWeight: 700 };
const legendRowStyle: React.CSSProperties = { display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 6 };
const legendChipStyle: React.CSSProperties = { border: '1px solid', borderRadius: 4, padding: '2px 8px', fontSize: 11, background: 'var(--bg2)' };
const closeButtonStyle: React.CSSProperties = { border: '1px solid var(--border)', background: 'var(--bg2)', color: 'var(--text)', borderRadius: 4, padding: '4px 10px', fontSize: 12, cursor: 'pointer' };
const warningBoxStyle: React.CSSProperties = { border: '1px solid var(--yellow-text, #f59e0b)', background: 'var(--bg2)', borderRadius: 4, padding: '8px 10px', fontSize: 12 };
const warningListStyle: React.CSSProperties = { margin: '4px 0 0', paddingLeft: 18 };
const cardStyle: React.CSSProperties = { border: '1px solid var(--border)', borderRadius: 4, padding: 8, background: 'var(--bg2)' };
const svgStyle: React.CSSProperties = { width: '100%', height: 'auto', display: 'block' };
const tableWrapStyle: React.CSSProperties = { border: '1px solid var(--border)', borderRadius: 4, overflowX: 'auto' };
const tableStyle: React.CSSProperties = { width: '100%', borderCollapse: 'collapse', fontSize: 12, fontVariantNumeric: 'tabular-nums' };
const thStyle: React.CSSProperties = { padding: '6px 8px', textAlign: 'left', background: 'var(--bg2)', borderBottom: '1px solid var(--border)', color: 'var(--text-dim)' };
const thNumStyle: React.CSSProperties = { ...thStyle, textAlign: 'right' };
const tdStyle: React.CSSProperties = { padding: '5px 8px', borderBottom: '1px solid var(--border)' };
const tdNumStyle: React.CSSProperties = { ...tdStyle, textAlign: 'right' };
const dimStyle: React.CSSProperties = { fontSize: 11, color: 'var(--text-dim)' };
