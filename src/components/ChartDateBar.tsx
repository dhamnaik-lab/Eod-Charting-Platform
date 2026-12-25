import { useEffect, useState, type CSSProperties } from 'react';
import {
  chartDateRanges,
  chartDateRangeTitle,
  goToChartDate,
  showChartDateRange,
  type ChartDateResult,
} from '@/features/charts/chartDateNavigation';
import type { ChartTimeframe } from '@/engine/types';
import { useChartStore } from '@/store/chartStore';

// UX-10: short date ranges and "Go to date" beside the zoom buttons. A narrow
// chart leaves the ranges out first (see .eod-chart-dates in global.css).

export interface ChartDateBarProps {
  tabId: string;
  timeframe: ChartTimeframe | string;
  disabled: boolean;
  buttonStyle: CSSProperties;
  /** Makes the chart the active one first. */
  runForChart: (action: () => void) => void;
}

export function ChartDateBar({ tabId, timeframe, disabled, buttonStyle, runForChart }: ChartDateBarProps) {
  const [picking, setPicking] = useState(false);
  const [day, setDay] = useState('');
  useEffect(() => setPicking(false), [tabId]);

  const go = (work: () => Promise<ChartDateResult>, tellWhenShort: boolean) => runForChart(() => {
    void work().then((result) => {
      if (result.shown && result.onlyFrom && tellWhenShort) {
        useChartStore.getState().addToast(`This chart starts on ${result.onlyFrom}.`, 'info', 'Chart');
      }
    });
  });

  const goToDay = () => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return;
    setPicking(false);
    go(() => goToChartDate(useChartStore, tabId, day), true);
  };

  return (
    <div className="eod-chart-dates" role="group" aria-label="Dates shown" style={sectionStyle}>
      <span className="eod-chart-date-ranges" style={sectionStyle}>
        {chartDateRanges(timeframe).map((range) => (
          <button
            key={range}
            type="button"
            style={buttonStyle}
            disabled={disabled}
            title={chartDateRangeTitle(range)}
            aria-label={chartDateRangeTitle(range)}
            onClick={() => go(() => showChartDateRange(useChartStore, tabId, range), false)}
          >
            {range}
          </button>
        ))}
      </span>
      {picking ? (
        <form
          style={groupStyle}
          onSubmit={(event) => {
            event.preventDefault();
            goToDay();
          }}
          onKeyDown={(event) => {
            if (event.key !== 'Escape') return;
            event.stopPropagation();
            setPicking(false);
          }}
        >
          <input
            type="date"
            aria-label="Date to go to"
            autoFocus
            value={day}
            style={dateInputStyle}
            onChange={(event) => setDay(event.target.value)}
          />
          <button type="submit" style={buttonStyle} disabled={day === ''}>Go</button>
        </form>
      ) : null}
      <button
        type="button"
        style={buttonStyle}
        disabled={disabled}
        title="Go to date"
        aria-label="Go to date"
        aria-expanded={picking}
        onClick={() => setPicking((open) => !open)}
      >
        <svg width="11" height="11" viewBox="0 0 12 12" aria-hidden="true" focusable="false" style={iconStyle}>
          <path d="M1.5 3h9v7.5h-9zM1.5 5.2h9M4 1.5v2.4M8 1.5v2.4" fill="none" stroke="currentColor" strokeWidth="1.2" />
        </svg>
      </button>
    </div>
  );
}

/** Whether it is shown is up to global.css, by the width of the chart. */
const sectionStyle: CSSProperties = { alignItems: 'center', gap: 4, flex: '0 0 auto' };
const groupStyle: CSSProperties = { display: 'inline-flex', alignItems: 'center', gap: 4, flex: '0 0 auto' };
const iconStyle: CSSProperties = { display: 'block' };
const dateInputStyle: CSSProperties = {
  height: 'calc(var(--control-h) - 4px)',
  padding: '0 4px',
  border: '1px solid var(--border2)',
  borderRadius: 4,
  background: 'var(--bg3)',
  color: 'var(--text)',
  fontSize: 'var(--chrome-font)',
};
