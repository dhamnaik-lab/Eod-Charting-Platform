// UX-26: the slim bar above the charts of a tab that holds several charts. It shows the grid of
// the tab and "Add chart". A tab with one chart has no bar; its "Add chart" is in the right-click
// menu of the tab.
//
// UX-27: the bar also has the three links of the tab: Symbol, Time frame and Crosshair.

import { useChartStore } from '@/store/chartStore';
import { chartGridUnavailableReason } from '@/features/app/chartLayoutPresetActions';
import { CHART_TILE_GRIDS, getChartLayoutPresetInfo, type ChartTilePreset } from '@/features/charts/chartLayoutPresets';
import { chartGroupHasRoom } from '@/features/workspace/chartGroupActions';
import {
  MAX_CHARTS_IN_TAB,
  TAB_FULL_MESSAGE,
  type ChartGroupLinkKind,
  type ChartGroupState,
} from '@/features/workspace/chartGroups';

const GRIDS: ReadonlyArray<{ id: ChartTilePreset; label: string; description: string }> = [
  { id: 'auto', label: 'Auto', description: 'Auto-Tile: the tab arranges its charts by itself' },
  ...CHART_TILE_GRIDS.map((id) => {
    const info = getChartLayoutPresetInfo(id);
    return { id, label: id.replace('x', ' \u00d7 ').replace('+', ' + '), description: info.description };
  }),
];

/** UX-27: the three links of a tab. Each changes nothing until the next symbol or time frame is chosen. */
const LINKS: ReadonlyArray<{ kind: ChartGroupLinkKind; label: string; on: string; off: string }> = [
  {
    kind: 'symbol', label: 'Symbol',
    on: 'Symbol link is on: a symbol you choose is shown on every chart of this tab. Click to switch it off.',
    off: 'Symbol link is off. Switch it on, and the next symbol you choose is shown on every chart of this tab.',
  },
  {
    kind: 'timeframe', label: 'Time frame',
    on: 'Time frame link is on: a time frame you choose is set on every chart of this tab. Click to switch it off.',
    off: 'Time frame link is off. Switch it on, and the next time frame you choose is set on every chart of this tab.',
  },
  {
    kind: 'crosshair', label: 'Crosshair',
    on: 'Crosshair link is on: the crosshair of one chart shows on the other charts of this tab. Click to switch it off.',
    off: 'Crosshair link is off. Switch it on to see the crosshair of one chart on the other charts of this tab.',
  },
];

export function ChartGroupBar({ group }: { group: ChartGroupState }) {
  const setChartGroupGrid = useChartStore((state) => state.setChartGroupGrid);
  const setChartGroupLinks = useChartStore((state) => state.setChartGroupLinks);
  const setLayoutMode = useChartStore((state) => state.setLayoutMode);
  const addChartToGroup = useChartStore((state) => state.addChartToGroup);
  const chartCount = group.chartIds.length;
  const hasRoom = chartGroupHasRoom(group);

  return (
    <div className="eod-chart-group-bar" style={barStyle} role="toolbar" aria-label="Charts of this tab">
      <span style={countStyle}>{`${chartCount} of ${MAX_CHARTS_IN_TAB} charts`}</span>
      <div style={gridRowStyle} role="group" aria-label="Grid of this tab">
        {GRIDS.map((grid) => {
          const unavailable = chartGridUnavailableReason(chartCount, grid.id);
          const active = group.grid === grid.id;
          return (
            <button
              key={grid.id}
              type="button"
              data-group-grid={grid.id}
              aria-pressed={active}
              disabled={unavailable !== null}
              title={unavailable ?? grid.description}
              style={gridButtonStyle(active, unavailable !== null)}
              onClick={() => {
                // A maximized chart goes back among the others, so the grid is seen.
                setLayoutMode('tile');
                setChartGroupGrid(group.id, grid.id);
              }}
            >
              {grid.label}
            </button>
          );
        })}
      </div>
      <div style={gridRowStyle} role="group" aria-label="Links of this tab">
        <span style={countStyle}>Link:</span>
        {LINKS.map((link) => {
          const on = group.links?.[link.kind] === true;
          return (
            <button
              key={link.kind}
              type="button"
              data-group-link={link.kind}
              aria-pressed={on}
              title={on ? link.on : link.off}
              style={gridButtonStyle(on, false)}
              onClick={() => setChartGroupLinks(group.id, { [link.kind]: !on })}
            >
              {link.label}
            </button>
          );
        })}
      </div>
      <button
        type="button"
        data-group-add-chart
        disabled={!hasRoom}
        title={hasRoom ? 'Copies the selected chart into this tab' : TAB_FULL_MESSAGE}
        style={gridButtonStyle(false, !hasRoom)}
        onClick={() => addChartToGroup(group.id)}
      >
        + Add chart
      </button>
    </div>
  );
}

const barStyle: React.CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 8,
  flex: '0 0 auto',
  minHeight: 24,
  padding: '1px 8px',
  background: 'var(--bg2)',
  borderBottom: '1px solid var(--border)',
  // UX-28: with nine grids the bar takes a second line on a narrow window.
  flexWrap: 'wrap',
  rowGap: 2,
  overflow: 'hidden',
};

const countStyle: React.CSSProperties = {
  color: 'var(--text-dim)',
  fontSize: 'var(--chrome-font)',
  fontWeight: 600,
  whiteSpace: 'nowrap',
};

const gridRowStyle: React.CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 2,
};

function gridButtonStyle(active: boolean, disabled: boolean): React.CSSProperties {
  return {
    height: 20,
    padding: '0 7px',
    border: active ? '1px solid var(--accent)' : '1px solid var(--border)',
    borderRadius: 4,
    background: active ? 'var(--accent-soft)' : 'var(--control-bg)',
    color: disabled ? 'var(--text-mute)' : 'var(--text)',
    opacity: disabled ? 0.5 : 1,
    cursor: disabled ? 'default' : 'pointer',
    fontSize: 'var(--chrome-font)',
    fontWeight: 600,
    lineHeight: 1,
    whiteSpace: 'nowrap',
  };
}
