// What an intraday chart says about its loaded bars (IEOD-01, design
// sections 4.7 and 9): that the spike filter left trades out of bar prices,
// and that 1-minute bars are out of date, with the rebuild.
//
// The lines come from features/intraday/intradayMaintenance.ts; this file
// only draws them and starts the rebuild.

import { useState, type CSSProperties } from 'react';
import {
  intradayChartNoteLines,
  rebuildResultLines,
  type IntradayChartNotes,
} from '@/features/intraday/intradayMaintenance';
import { getDesktopApi } from '@/platform';
import { useChartStore } from '@/store/chartStore';

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export interface IntradayChartNotesBarProps {
  notes: IntradayChartNotes | undefined | null;
  symbol: string;
  /** Exchange, symbol and time frame of the chart: hiding the notes holds for this chart only. */
  chartKey: string;
  /** Starts the rebuild. Given by tests; the app uses the desktop bridge. */
  onRebuild?: () => Promise<string[]>;
}

async function rebuildThroughBridge(): Promise<string[]> {
  const api = getDesktopApi();
  if (!api?.rebuildIntradayBars) return ['The rebuild needs the desktop app.'];
  const result = await api.rebuildIntradayBars({ version: 1 });
  // The bars changed on disk, so open intraday charts read again.
  if (result.pending === null) useChartStore.getState().reloadIntradayCharts();
  return rebuildResultLines(result);
}

export function IntradayChartNotesBar({ notes, symbol, chartKey, onRebuild }: IntradayChartNotesBarProps) {
  const [hiddenFor, setHiddenFor] = useState<string | null>(null);
  const [rebuilding, setRebuilding] = useState(false);
  const [resultLines, setResultLines] = useState<string[]>([]);
  const lines = intradayChartNoteLines(notes, symbol);
  if (hiddenFor === chartKey || (lines.length === 0 && resultLines.length === 0)) return null;

  const rebuild = async () => {
    if (rebuilding) return;
    setRebuilding(true);
    try {
      setResultLines(await (onRebuild ?? rebuildThroughBridge)());
    } catch (error) {
      setResultLines([messageOf(error)]);
    } finally {
      setRebuilding(false);
    }
  };

  return (
    <div style={barStyle} role="note" aria-label="About these bars">
      <div style={linesStyle}>
        {lines.map((line) => (
          <div key={line.kind}>
            {line.text}
            {line.kind === 'staleBars' ? (
              <button type="button" style={linkStyle} disabled={rebuilding} onClick={() => void rebuild()}>
                {rebuilding ? 'Rebuilding...' : 'Rebuild bars'}
              </button>
            ) : null}
          </div>
        ))}
        {resultLines.map((line) => (
          <div key={line} role="status">{line}</div>
        ))}
      </div>
      <button
        type="button"
        style={closeStyle}
        title="Hide these notes on this chart"
        aria-label="Hide these notes on this chart"
        onClick={() => {
          setHiddenFor(chartKey);
          setResultLines([]);
        }}
      >
        ×
      </button>
    </div>
  );
}

const barStyle: CSSProperties = {
  position: 'absolute',
  left: 8,
  bottom: 34,
  zIndex: 6,
  display: 'flex',
  alignItems: 'flex-start',
  gap: 6,
  maxWidth: 'min(560px, 70%)',
  padding: '4px 6px 4px 8px',
  border: '1px solid var(--border2)',
  borderRadius: 4,
  background: 'var(--bg2)',
  color: 'var(--text-dim)',
  fontSize: 11,
  lineHeight: 1.35,
  opacity: 0.92,
};

const linesStyle: CSSProperties = {
  display: 'grid',
  gap: 2,
};

const linkStyle: CSSProperties = {
  marginLeft: 6,
  padding: 0,
  border: 'none',
  background: 'transparent',
  color: 'var(--accent)',
  fontSize: 11,
  cursor: 'pointer',
};

const closeStyle: CSSProperties = {
  flex: '0 0 auto',
  width: 18,
  height: 18,
  border: 'none',
  background: 'transparent',
  color: 'var(--text-dim)',
  fontSize: 13,
  lineHeight: 1,
  cursor: 'pointer',
};
