// The time frame menu of the chart header (IEOD-01, phase I6, design 6.3).
//
// "Add custom interval..." at the top, then the groups, which can be folded.
// Every entry has a star: a starred entry is a button in the chart header.
// An entry the symbol's stored data cannot build is shown as unavailable,
// with the reason. The Ranges group (phase I8) also holds the symbol's price
// step, which range bars are measured in. The rules are in
// features/charts/chartTimeFrameMenu.ts; this file only draws them.

import { useState, type CSSProperties } from 'react';
import type { ChartTimeframe } from '@/engine/types';
import {
  CUSTOM_INTERVAL_UNITS,
  buildChartTimeframeGroups,
  buildCustomChartTimeframe,
  chartRangeSizeText,
  chartTimeframeAvailability,
  chartTimeframeName,
  isBuiltInChartTimeframe,
  readPriceStepText,
  type ChartTimeframeGroupId,
  type ChartTimeframePreferences,
  type CustomIntervalUnit,
  type FinestStoredTimeFrame,
} from '@/features/charts/chartTimeFrameMenu';

/** What is known of the symbol's price step for range bars. */
export interface ChartPriceStepState {
  /** The stored step as decimal text. Null when none is stored yet. */
  priceStep: string | null;
  /** The most common price change of the newest stored day of trades. */
  suggestedPriceStep: string | null;
  hasTicks: boolean;
}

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
  /** Opens the import screen, offered for a symbol without intraday data. Left out when not given. */
  onOpenImportData?: () => void;
  /** The running feed has this symbol: its first prices are on the way. */
  awaitsPrices?: boolean;
  /** The symbol's price step for range bars; undefined while it is not known. */
  priceStep?: ChartPriceStepState;
  /** Stores the price step. Resolves to what went wrong, or to null once it is stored. */
  onSavePriceStep?: (priceStep: string) => Promise<string | null>;
}

interface PriceStepRowProps {
  symbol: string;
  state: ChartPriceStepState;
  onSave: (priceStep: string) => Promise<string | null>;
}

/** The symbol's price step inside the Ranges group: shown, typed and saved here. */
export function PriceStepRow({ symbol, state, onSave }: PriceStepRowProps) {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const formShown = editing || state.priceStep === null;
  const value = text ?? state.priceStep ?? state.suggestedPriceStep ?? '';

  const save = async () => {
    if (saving) return;
    const read = readPriceStepText(value);
    if (!read.ok) {
      setError(read.error);
      return;
    }
    setSaving(true);
    setError(null);
    const problem = await onSave(read.priceStep);
    setSaving(false);
    if (problem !== null) {
      setError(problem);
      return;
    }
    setEditing(false);
    setText(null);
  };

  if (!formShown) {
    return (
      <div style={priceStepLineStyle}>
        <span>
          Price step of {symbol}: <strong>{state.priceStep}</strong>
        </span>
        <button type="button" style={priceStepLinkStyle} onClick={() => setEditing(true)}>
          Change
        </button>
      </div>
    );
  }
  return (
    <form
      style={priceStepFormStyle}
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <label style={priceStepLabelStyle}>
        Price step of {symbol}
        <input
          type="text"
          inputMode="decimal"
          aria-label={`Price step of ${symbol}`}
          placeholder="0.5"
          value={value}
          onChange={(event) => {
            setText(event.target.value);
            setError(null);
          }}
          style={customInputStyle}
        />
      </label>
      <button type="submit" style={customAddStyle} disabled={saving}>
        {saving ? 'Saving...' : 'Save'}
      </button>
      <div style={priceStepHintStyle}>
        {state.suggestedPriceStep
          ? `Range bars are measured in price steps. Suggested: ${state.suggestedPriceStep}, the most common price change of the newest day of trades.`
          : 'Range bars are measured in price steps: the smallest move of this price.'}
      </div>
      {error ? (
        <div style={customErrorStyle} role="alert">
          {error}
        </div>
      ) : null}
    </form>
  );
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
  onOpenImportData,
  awaitsPrices = false,
  priceStep,
  onSavePriceStep,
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
    <div style={panelStyle} role="menu" aria-label="Time frames" onWheel={(event) => event.stopPropagation()}>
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
      {finestTimeFrame === null && awaitsPrices ? (
        <div style={priceStepLineStyle} role="status">
          Waiting for the first live prices of {symbol ?? 'this symbol'}. Open this list again in about a minute.
        </div>
      ) : null}
      {finestTimeFrame === null && !awaitsPrices && onOpenImportData ? (
        <div style={priceStepLineStyle}>
          <span>{symbol ?? 'This symbol'} has no intraday data.</span>
          <button type="button" style={priceStepLinkStyle} onClick={onOpenImportData}>
            Import data
          </button>
        </div>
      ) : null}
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
            {!collapsed && group.id === 'ranges' && symbol && priceStep?.hasTicks && onSavePriceStep ? (
              <PriceStepRow key={symbol} symbol={symbol} state={priceStep} onSave={onSavePriceStep} />
            ) : null}
            {collapsed
              ? null
              : group.entries.map((timeframe) => {
                  const availability = chartTimeframeAvailability(
                    timeframe,
                    finestTimeFrame,
                    symbol,
                    priceStep ? priceStep.priceStep : undefined,
                  );
                  const rangeSize = availability.available
                    ? chartRangeSizeText(timeframe, priceStep?.priceStep)
                    : null;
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
                        {rangeSize ? <span style={reasonStyle}>A bar is complete after a move of {rangeSize}</span> : null}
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
  overscrollBehavior: 'contain',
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

const priceStepLineStyle: CSSProperties = {
  display: 'flex',
  justifyContent: 'space-between',
  alignItems: 'center',
  gap: 6,
  minHeight: 24,
  padding: '2px 8px',
  fontSize: 11,
  color: 'var(--text-dim)',
};

const priceStepLinkStyle: CSSProperties = {
  border: 'none',
  background: 'transparent',
  color: 'var(--accent)',
  fontSize: 11,
  cursor: 'pointer',
  padding: 0,
};

const priceStepFormStyle: CSSProperties = {
  display: 'grid',
  gridTemplateColumns: '1fr auto',
  alignItems: 'end',
  gap: 4,
  padding: '4px 8px 6px',
};

const priceStepLabelStyle: CSSProperties = {
  display: 'grid',
  gap: 3,
  fontSize: 11,
  color: 'var(--text-dim)',
};

const priceStepHintStyle: CSSProperties = {
  gridColumn: '1 / -1',
  fontSize: 10,
  lineHeight: 1.3,
  color: 'var(--text-dim)',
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
