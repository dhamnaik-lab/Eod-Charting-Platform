import { useId, type CSSProperties, type ReactNode } from 'react';
import type { DrawingLineStyle, PlotStyle } from '@/engine/types';
import { ColorToolbox } from './ColorToolbox';

/**
 * The parts of a small, classic settings window: one line per setting, the label on the left, the
 * controls 24 pixels high. Indicator settings and Drawing Properties are both made of these.
 */

export const COMPACT_SETTINGS_WIDTH = 360;

export function SettingsTabs<T extends string>({ tabs, active, onChange, label }: {
  tabs: ReadonlyArray<{ id: T; label: string }>;
  active: T;
  onChange: (tab: T) => void;
  label: string;
}) {
  if (tabs.length < 2) return null;
  return (
    <div role="tablist" aria-label={label} style={tabListStyle}>
      {tabs.map((tab) => (
        <button
          key={tab.id}
          type="button"
          role="tab"
          aria-selected={active === tab.id}
          style={tabStyle(active === tab.id)}
          onClick={() => onChange(tab.id)}
        >
          {tab.label}
        </button>
      ))}
    </div>
  );
}

/** One line: a label of a fixed width, then its controls. */
export function SettingsRow({ label, title, children, alignTop = false }: {
  label: string;
  title?: string;
  children?: ReactNode;
  alignTop?: boolean;
}) {
  return (
    <div style={{ ...rowStyle, alignItems: alignTop ? 'flex-start' : 'center' }}>
      <span style={{ ...rowLabelStyle, ...(alignTop ? { paddingTop: 4 } : {}) }} title={title ?? label}>{label}</span>
      {children}
    </div>
  );
}

export function SettingsNote({ children, tone = 'quiet' }: { children: ReactNode; tone?: 'quiet' | 'error' }) {
  return (
    <div role={tone === 'error' ? 'alert' : undefined} style={{ ...noteStyle, color: tone === 'error' ? 'var(--danger)' : 'var(--text-dim)' }}>
      {children}
    </div>
  );
}

/** A tick box with its name, which takes the space that the line's other controls leave. */
export function TickName({ checked, onChange, label, title, disabled, grow = true }: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label: string;
  title?: string;
  disabled?: boolean;
  grow?: boolean;
}) {
  return (
    <label style={{ ...tickNameStyle, flex: grow ? '1 1 0' : 'none', opacity: disabled ? 0.55 : 1 }} title={title ?? label}>
      <input type="checkbox" checked={checked} disabled={disabled} onChange={(event) => onChange(event.target.checked)} style={tickStyle} />
      <span style={tickTextStyle}>{label}</span>
    </label>
  );
}

export function ColorSwatch({ value, onChange, label, allowAlpha = true, disabled }: {
  value: string;
  onChange: (value: string) => void;
  label: string;
  allowAlpha?: boolean;
  disabled?: boolean;
}) {
  return <ColorToolbox compact value={value} onChange={onChange} allowAlpha={allowAlpha} ariaLabel={label} title={label} disabled={disabled} />;
}

export function CompactSelect<T extends string>({ value, onChange, options, label, width, disabled }: {
  value: T;
  onChange: (value: T) => void;
  options: ReadonlyArray<{ value: T; label: string }>;
  label: string;
  width?: number | string;
  disabled?: boolean;
}) {
  return (
    <select
      value={value}
      disabled={disabled}
      aria-label={label}
      title={label}
      onChange={(event) => onChange(event.target.value as T)}
      style={{ ...compactSelectStyle, width }}
    >
      {options.map((option) => (
        <option key={option.value} value={option.value}>{option.label}</option>
      ))}
    </select>
  );
}

const LINE_WIDTHS = [0.5, 1, 1.5, 2, 3, 4, 5];

/** The usual widths, and the present one if it is another. */
export function LineWidthSelect({ value, onChange, label = 'Width', widths = LINE_WIDTHS, disabled }: {
  value: number;
  onChange: (value: number) => void;
  label?: string;
  widths?: readonly number[];
  disabled?: boolean;
}) {
  const choices = widths.includes(value) ? widths : [...widths, value].sort((a, b) => a - b);
  return (
    <CompactSelect
      value={String(value)}
      onChange={(next) => onChange(Number(next))}
      options={choices.map((width) => ({ value: String(width), label: String(width) }))}
      label={label}
      width={48}
      disabled={disabled}
    />
  );
}

const LINE_STYLE_OPTIONS: Array<{ value: DrawingLineStyle; label: string }> = [
  { value: 'solid', label: 'Solid' },
  { value: 'dashed', label: 'Dashed' },
  { value: 'dotted', label: 'Dotted' },
];

export function LineStyleSelect({ value, onChange, label = 'Line style', disabled }: {
  value: DrawingLineStyle;
  onChange: (value: DrawingLineStyle) => void;
  label?: string;
  disabled?: boolean;
}) {
  return <CompactSelect value={value} onChange={onChange} options={LINE_STYLE_OPTIONS} label={label} width={72} disabled={disabled} />;
}

const PLOT_STYLE_OPTIONS: Array<{ value: PlotStyle; label: string }> = [
  { value: 'line', label: 'Line' },
  { value: 'stepline', label: 'Step' },
  { value: 'circles', label: 'Dots' },
  { value: 'cross', label: 'Cross' },
  { value: 'histogram', label: 'Bars' },
  { value: 'area', label: 'Area' },
];

export function PlotStyleSelect({ value, onChange, label = 'Plot type' }: {
  value: PlotStyle;
  onChange: (value: PlotStyle) => void;
  label?: string;
}) {
  return <CompactSelect value={value} onChange={onChange} options={PLOT_STYLE_OPTIONS} label={label} width={54} />;
}

/** A number of 0 to 100 with its sign, for a value kept as 0 to 1. */
export function OpacityInput({ value, onChange, label, short = false }: {
  value: number;
  onChange: (value: number) => void;
  label: string;
  /** Without the word, where the line has no room for it. */
  short?: boolean;
}) {
  return (
    <label style={opacityLabelStyle} title={label}>
      {short ? null : <span>Opacity</span>}
      <input
        type="number"
        min={0}
        max={100}
        step={5}
        value={Math.round(value * 100)}
        aria-label={label}
        onChange={(event) => {
          const next = Number(event.target.value);
          if (event.target.value !== '' && Number.isFinite(next)) onChange(Math.max(0, Math.min(100, next)) / 100);
        }}
        style={{ ...compactInputStyle, width: 50 }}
      />
      <span>%</span>
    </label>
  );
}

export function ToggleChips<T extends string>({ items, isOn, onToggle, label }: {
  items: ReadonlyArray<{ id: T; label: string }>;
  isOn: (id: T) => boolean;
  onToggle: (id: T, on: boolean) => void;
  label: string;
}) {
  return (
    <div role="group" aria-label={label} style={{ display: 'flex', flexWrap: 'wrap', gap: 4, minWidth: 0, flex: 1 }}>
      {items.map((item) => {
        const on = isOn(item.id);
        return (
          <button key={item.id} type="button" aria-pressed={on} onClick={() => onToggle(item.id, !on)} style={chipStyle(on)}>
            {item.label}
          </button>
        );
      })}
    </div>
  );
}

/**
 * A label tied to its field, for a cell of the two-column grid of inputs. A wide cell takes the
 * whole line, for a long label, or for a long field that starts where the others do (`fieldGrows`).
 */
export function InputCell({ label, wide, fieldGrows = false, error, children }: {
  label: string;
  wide: boolean;
  fieldGrows?: boolean;
  error?: string;
  children: (ids: { fieldId: string; errorId?: string }) => ReactNode;
}) {
  const fieldId = useId();
  const errorId = error ? `${fieldId}-error` : undefined;
  return (
    <div style={{ gridColumn: wide ? '1 / -1' : undefined, minWidth: 0 }}>
      <label htmlFor={fieldId} style={inputCellStyle}>
        <span style={fieldGrows ? rowLabelStyle : inputCellLabelStyle} title={label}>{label}</span>
        {children({ fieldId, errorId })}
      </label>
      {error ? <span id={errorId} role="alert" style={{ color: 'var(--danger)', fontSize: 11 }}>{error}</span> : null}
    </div>
  );
}

export const compactPanelStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 4,
  padding: '8px 10px',
  fontSize: 12,
  color: 'var(--text)',
};

/** The open tab scrolls when it is long, so that the window never covers the whole height of the chart. */
export const compactScrollStyle: CSSProperties = { minHeight: 0, maxHeight: 380, flex: '1 1 auto', overflowY: 'auto' };

export const compactInputGridStyle: CSSProperties = {
  display: 'grid',
  gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr)',
  columnGap: 14,
  rowGap: 4,
  alignItems: 'center',
};

export const compactInputStyle: CSSProperties = {
  height: 24,
  boxSizing: 'border-box',
  border: '1px solid var(--border2)',
  borderRadius: 4,
  background: 'var(--control-bg)',
  color: 'var(--text)',
  padding: '0 4px 0 6px',
  fontSize: 12,
  minWidth: 0,
};

export const compactSelectStyle: CSSProperties = {
  height: 24,
  boxSizing: 'border-box',
  border: '1px solid var(--border2)',
  borderRadius: 4,
  background: 'var(--control-bg)',
  color: 'var(--text)',
  padding: '0 2px',
  fontSize: 12,
  minWidth: 0,
  flex: 'none',
};

export const compactButtonStyle: CSSProperties = {
  height: 24,
  minWidth: 24,
  boxSizing: 'border-box',
  padding: '0 10px',
  border: '1px solid var(--border2)',
  borderRadius: 4,
  background: 'var(--control-bg)',
  color: 'var(--text)',
  fontSize: 12,
  cursor: 'pointer',
  whiteSpace: 'nowrap',
};

export const compactPrimaryButtonStyle: CSSProperties = {
  ...compactButtonStyle,
  minWidth: 56,
  borderColor: 'var(--accent)',
  color: 'var(--accent-text)',
  fontWeight: 600,
};

export const compactFooterStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 6,
  padding: '6px 10px',
  borderTop: '1px solid var(--border)',
  background: 'var(--bg2)',
  fontSize: 12,
};

export const compactLineStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 5,
  minHeight: 24,
  minWidth: 0,
};

const tabListStyle: CSSProperties = {
  display: 'flex',
  padding: '0 6px',
  borderBottom: '1px solid var(--border)',
  background: 'var(--bg2)',
  flex: 'none',
};

function tabStyle(active: boolean): CSSProperties {
  return {
    height: 27,
    padding: '0 10px',
    border: 'none',
    borderBottom: `2px solid ${active ? 'var(--accent)' : 'transparent'}`,
    background: 'transparent',
    color: active ? 'var(--text)' : 'var(--text-dim)',
    fontSize: 12,
    fontWeight: active ? 600 : 400,
    cursor: 'pointer',
  };
}

const rowStyle: CSSProperties = { display: 'flex', gap: 6, minHeight: 24, minWidth: 0 };

const rowLabelStyle: CSSProperties = {
  width: 94,
  flex: 'none',
  color: 'var(--text-dim)',
  whiteSpace: 'nowrap',
  overflow: 'hidden',
  textOverflow: 'ellipsis',
};

const noteStyle: CSSProperties = { fontSize: 11, lineHeight: 1.4 };

const tickNameStyle: CSSProperties = { display: 'flex', alignItems: 'center', gap: 5, minWidth: 0, cursor: 'pointer' };
const tickStyle: CSSProperties = { width: 14, height: 14, margin: 0, flex: 'none' };
const tickTextStyle: CSSProperties = { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' };

const opacityLabelStyle: CSSProperties = { display: 'flex', alignItems: 'center', gap: 4, color: 'var(--text-dim)', flex: 'none' };

const inputCellStyle: CSSProperties = { display: 'flex', alignItems: 'center', gap: 6, minHeight: 24, minWidth: 0 };
const inputCellLabelStyle: CSSProperties = {
  flex: '1 1 0',
  color: 'var(--text-dim)',
  whiteSpace: 'nowrap',
  overflow: 'hidden',
  textOverflow: 'ellipsis',
};

function chipStyle(on: boolean): CSSProperties {
  return {
    ...compactButtonStyle,
    padding: '0 7px',
    borderColor: on ? 'var(--accent)' : 'var(--border2)',
    color: on ? 'var(--text)' : 'var(--text-dim)',
    background: on ? 'var(--control-bg)' : 'transparent',
    textDecoration: on ? 'none' : 'line-through',
  };
}
