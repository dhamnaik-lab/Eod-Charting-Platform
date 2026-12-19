// The time frame menu of the chart header (IEOD-01, phase I6, design 6.3).
//
// "Add custom interval..." at the top, then the groups, which can be folded.
// Every entry has a star: a starred entry is a button in the chart header.
// An entry the symbol's stored data cannot build is shown as unavailable,
// with the reason. The rules are in features/charts/chartTimeFrameMenu.ts;
// this file only draws them.

import { useState, type CSSProperties } from 'react';
import type { ChartTimeframe } from '@/engine/types';
import {
  CUSTOM_INTERVAL_UNITS,
  buildChartTimeframeGroups,
  buildCustomChartTimeframe,
  chartTimeframeAvailability,
  chartTimeframeName,
  isBuiltInChartTimeframe,
  type ChartTimeframeGroupId,
  type ChartTimeframePreferences,
  type CustomIntervalUnit,
  type FinestStoredTimeFrame,
} from '@/features/charts/chartTimeFrameMenu';

export interface ChartTimeFrameMenuPanelProps {
  activeTimeframe: ChartTimeframe;
  preferences: ChartTimeframePreferences;
  /** The finest data stored for the symbol; undefined while it is not known. */
  finestTimeFrame: FinestStoredTimeFrame;
  symbol: string | null;
  /** Opens with the custom interval form shown. */
  initialCustomOpen?: boolean;
  onSelect: (timeframe: ChartTimeframe) => void;
  onToggleFavorite: (timeframe: ChartTimeframe) => void;
  onToggleGroup: (group: ChartTimeframeGroupId) => void;
  onAddCustom: (timeframe: ChartTimeframe) => void;
  onRemoveCustom: (timeframe: ChartTimeframe) => void;
  /** Opens the Intraday settings dialog. The link is left out when not given. */
  onOpenIntradaySettings?: () => void;
}

export function ChartTimeFrameMenuPanel({
  activeTimeframe,
  preferences,
  finestTimeFrame,
  symbol,
  initialCustomOpen = false,
  onSelect,
  onToggleFavorite,
  onToggleGroup,
  onAddCustom,
  onRemoveCustom,
  onOpenIntradaySettings,
}: ChartTimeFrameMenuPanelProps) {
  const [customOpen, setCustomOpen] = useState(initialCustomOpen);
  const [countText, setCountText] = useState('');
  const [unit, setUnit] = useState<CustomIntervalUnit>('minute');
  const [customError, setCustomError] = useState<string | null>(null);
  const groups = buildChartTimeframeGroups(preferences.custom);

  const addCustom = () => {
    const built = buildCustomChartTimeframe(countText, unit);
    if (!built.ok) {
      setCustomError(built.error);
      return;
    }
    setCustomError(null);
    setCountText('');
    setCustomOpen(false);
    onAddCustom(built.timeframe);
  };

  return (
    <div style={panelStyle} role="menu" aria-label="Time frames">
      <button
        type="button"
        style={addCustomButtonStyle}
        aria-expanded={customOpen}
        onClick={() => {
          setCustomOpen((open) => !open);
          setCustomError(null);
        }}
      >
        Add custom interval...
      </button>
      {customOpen ? (
        <form
          style={customFormStyle}
          onSubmit={(event) => {
            event.preventDefault();
            addCustom();
          }}
        >
          <input
            type="number"
            min={1}
            step={1}
            inputMode="numeric"
            aria-label="Interval length"
            placeholder="Number"
            value={countText}
            autoFocus
            onChange={(event) => {
              setCountText(event.target.value);
              setCustomError(null);
            }}
            style={customInputStyle}
          />
          <select
            aria-label="Interval unit"
            value={unit}
            onChange={(event) => {
              setUnit(event.target.value as CustomIntervalUnit);
              setCustomError(null);
            }}
            style={customSelectStyle}
          >
            {CUSTOM_INTERVAL_UNITS.map((item) => (
              <option key={item.unit} value={item.unit}>
                {item.label}
              </option>
            ))}
          </select>
          <button type="submit" style={customAddStyle}>
            Add
          </button>
          {customError ? (
            <div style={customErrorStyle} role="alert">
              {customError}
            </div>
          ) : null}
        </form>
      ) : null}
      {groups.map((group) => {
        const collapsed = preferences.collapsedGroups.includes(group.id);
        return (
          <div key={group.id} style={groupStyle}>
            <button
              type="button"
              style={groupHeaderStyle}
              aria-expanded={!collapsed}
              onClick={() => onToggleGroup(group.id)}
            >
              <span>{group.title}</span>
              <span aria-hidden="true">{collapsed ? '▸' : '▾'}</span>
            </button>
            {collapsed
              ? null
              : group.entries.map((timeframe) => {
                  const availability = chartTimeframeAvailability(timeframe, finestTimeFrame, symbol);
                  const active = timeframe === activeTimeframe;
                  const favorite = preferences.favorites.includes(timeframe);
                  const name = chartTimeframeName(timeframe);
                  return (
                    <div key={timeframe} style={entryRowStyle(active)}>
                      <button
                        type="button"
                        role="menuitemradio"
                        aria-checked={active}
                        aria-disabled={!availability.available}
                        disabled={!availability.available}
                        title={availability.reason ?? name}
                        style={entryButtonStyle(active, availability.available)}
                        onClick={() => onSelect(timeframe)}
                      >
                        <span>{name}</span>
                        {availability.reason ? <span style={reasonStyle}>{availability.reason}</span> : null}
                      </button>
                      {isBuiltInChartTimeframe(timeframe) ? null : (
                        <button
                          type="button"
                          style={iconButtonStyle(false)}
                          title={`Remove ${name}`}
                          aria-label={`Remove ${name}`}
                          onClick={() => onRemoveCustom(timeframe)}
                        >
                          ×
                        </button>
                      )}
                      <button
                        type="button"
                        style={iconButtonStyle(favorite)}
                        aria-pressed={favorite}
                        title={favorite ? `Remove ${name} from the toolbar` : `Show ${name} on the toolbar`}
                        aria-label={favorite ? `Remove ${name} from the toolbar` : `Show ${name} on the toolbar`}
                        onClick={() => onToggleFavorite(timeframe)}
                      >
                        {favorite ? '★' : '☆'}
                      </button>
                    </div>
                  );
                })}
          </div>
        );
      })}
      {onOpenIntradaySettings ? (
        <button type="button" role="menuitem" style={addCustomButtonStyle} onClick={onOpenIntradaySettings}>
          Intraday settings...
        </button>
      ) : null}
    </div>
  );
}

const panelStyle: CSSProperties = {
  display: 'grid',
  gap: 2,
  width: 268,
  maxHeight: 'min(70vh, 560px)',
  overflowY: 'auto',
  padding: 4,
  border: '1px solid var(--border2)',
  borderRadius: 5,
  background: 'var(--bg2)',
  color: 'var(--text)',
  boxShadow: 'var(--shadow-lg)',
  fontSize: 12,
};

const addCustomButtonStyle: CSSProperties = {
  height: 26,
  padding: '0 8px',
  border: '1px solid transparent',
  borderRadius: 4,
  background: 'transparent',
  color: 'var(--text)',
  fontSize: 12,
  textAlign: 'left',
  cursor: 'pointer',
};

const customFormStyle: CSSProperties = {
  display: 'grid',
  gridTemplateColumns: '72px 1fr auto',
  gap: 4,
  padding: '2px 4px 6px',
  borderBottom: '1px solid var(--border)',
};

const customInputStyle: CSSProperties = {
  height: 24,
  minWidth: 0,
  padding: '0 6px',
  border: '1px solid var(--border2)',
  borderRadius: 4,
  background: 'var(--control-bg)',
  color: 'var(--text)',
  fontSize: 12,
};

const customSelectStyle: CSSProperties = {
  ...customInputStyle,
  padding: '0 4px',
};

const customAddStyle: CSSProperties = {
  height: 24,
  padding: '0 10px',
  border: '1px solid var(--accent)',
  borderRadius: 4,
  background: 'var(--control-bg-active)',
  color: 'var(--text)',
  fontSize: 12,
  cursor: 'pointer',
};

const customErrorStyle: CSSProperties = {
  gridColumn: '1 / -1',
  color: 'var(--red, #e05252)',
  fontSize: 11,
  lineHeight: 1.3,
};

const groupStyle: CSSProperties = {
  display: 'grid',
  gap: 1,
};

const groupHeaderStyle: CSSProperties = {
  display: 'flex',
  justifyContent: 'space-between',
  alignItems: 'center',
  height: 24,
  padding: '0 8px',
  border: 'none',
  borderTop: '1px solid var(--border)',
  background: 'transparent',
  color: 'var(--text-dim)',
  fontSize: 10,
  fontWeight: 700,
  letterSpacing: 0.6,
  textTransform: 'uppercase',
  cursor: 'pointer',
};

const entryRowStyle = (active: boolean): CSSProperties => ({
  display: 'flex',
  alignItems: 'stretch',
  gap: 2,
  borderRadius: 4,
  background: active ? 'var(--control-bg-active)' : 'transparent',
});

const entryButtonStyle = (active: boolean, available: boolean): CSSProperties => ({
  flex: 1,
  minWidth: 0,
  display: 'grid',
  gap: 1,
  minHeight: 24,
  padding: '3px 8px',
  border: 'none',
  borderRadius: 4,
  background: 'transparent',
  color: available ? 'var(--text)' : 'var(--text-dim)',
  fontSize: 12,
  fontWeight: active ? 700 : 400,
  textAlign: 'left',
  cursor: available ? 'pointer' : 'not-allowed',
  opacity: available ? 1 : 0.7,
});

const reasonStyle: CSSProperties = {
  fontSize: 10,
  fontWeight: 400,
  lineHeight: 1.25,
  color: 'var(--text-dim)',
  whiteSpace: 'normal',
};

const iconButtonStyle = (on: boolean): CSSProperties => ({
  width: 24,
  minHeight: 24,
  flex: '0 0 auto',
  border: 'none',
  borderRadius: 4,
  background: 'transparent',
  color: on ? 'var(--accent)' : 'var(--text-dim)',
  fontSize: 13,
  lineHeight: 1,
  cursor: 'pointer',
});
