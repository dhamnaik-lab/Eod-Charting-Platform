import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import type { DrawingLineStyle, PlotStyle } from '@/engine/types';
import type { BarDates } from '@/features/drawings/barDates';
import { ColorToolbox, placeColorPopover } from './ColorToolbox';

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
    <div role={tone === 'error' ? 'alert' : undefined} style={{ ...noteStyle, color: tone === 'error' ? 'var(--red-text)' : 'var(--text-dim)' }}>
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

export function ColorSwatch({ value, onChange, label, allowAlpha = true, disabled, onOpen }: {
  value: string;
  onChange: (value: string) => void;
  label: string;
  allowAlpha?: boolean;
  disabled?: boolean;
  onOpen?: () => void;
}) {
  return <ColorToolbox compact value={value} onChange={onChange} allowAlpha={allowAlpha} ariaLabel={label} title={label} disabled={disabled} onOpen={onOpen} />;
}

export function CompactSelect<T extends string>({ value, onChange, options, label, width, small = false, disabled }: {
  value: T;
  onChange: (value: T) => void;
  options: ReadonlyArray<{ value: T; label: string }>;
  label: string;
  width?: number | string;
  /** Smaller letters, where the longest option would be cut. */
  small?: boolean;
  disabled?: boolean;
}) {
  return (
    <select
      value={value}
      disabled={disabled}
      aria-label={label}
      title={label}
      onChange={(event) => onChange(event.target.value as T)}
      style={{ ...compactSelectStyle, width, ...(small ? { fontSize: 11 } : {}) }}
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

export const LINE_STYLE_OPTIONS: Array<{ value: DrawingLineStyle; label: string }> = [
  { value: 'solid', label: 'Line' },
  { value: 'dashed', label: 'Dashed' },
  { value: 'longdash', label: 'Big dash' },
  { value: 'dashdot', label: 'Dash dot' },
  { value: 'dotted', label: 'Dotted' },
];

export function LineStyleSelect({ value, onChange, label = 'Line style', disabled }: {
  value: DrawingLineStyle;
  onChange: (value: DrawingLineStyle) => void;
  label?: string;
  disabled?: boolean;
}) {
  return <CompactSelect value={value} onChange={onChange} options={LINE_STYLE_OPTIONS} label={label} width={75} small disabled={disabled} />;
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

/**
 * Keeps what is typed while it is not a good number yet, and passes on each good one. Text that is
 * still not good when the field is left stays, is marked, and is told to `onBadText`, so that the
 * window does not save a shorter number than the one it shows.
 */
export function TypedNumberInput({ value, onChange, label, step, accept, rule, badText, onBadText, width = 62, min, max, focusFirst = false, grow = false }: {
  value: number;
  onChange: (value: number) => void;
  label: string;
  step: number | 'any';
  accept: (value: number) => boolean;
  /** What a good number is, in a few words. */
  rule?: string;
  badText?: string;
  onBadText?: (text: string | null) => void;
  width?: number;
  min?: number;
  max?: number;
  /** The field was just added: what is typed next goes into it. */
  focusFirst?: boolean;
  /** Takes the space that the line's other controls leave, and has no arrows, which would lie over its number. */
  grow?: boolean;
}) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  useEffect(() => {
    if (focusFirst) inputRef.current?.select();
  }, [focusFirst]);
  const [text, setText] = useState<string | null>(null);
  // The value from before the typing. A number that cannot be kept puts it back: on the way to 1000
  // the good 100 was taken, and the chart must not stay there.
  const beforeTyping = useRef(value);
  const shown = badText ?? text ?? value;
  return (
    <input
      ref={inputRef}
      type="number"
      step={step}
      min={min}
      max={max}
      value={shown}
      aria-label={label}
      aria-invalid={badText !== undefined}
      title={badText !== undefined && rule ? `${label}: ${rule}` : label}
      onChange={(event) => {
        const typed = event.target.value;
        const next = Number(typed);
        const isGood = typed.trim() !== '' && Number.isFinite(next) && accept(next);
        setText(typed);
        onBadText?.(isGood ? null : typed);
        if (isGood) onChange(next);
        else if (beforeTyping.current !== value) onChange(beforeTyping.current);
      }}
      onFocus={() => { beforeTyping.current = value; }}
      onBlur={() => setText(null)}
      className={grow ? 'compact-plain-number' : undefined}
      style={{ ...compactInputStyle, ...(grow ? { flex: '1 1 0', width: 0, minWidth: 34, padding: '0 2px 0 4px' } : { flex: 'none', width }), ...(badText !== undefined ? { border: '1px solid var(--red-text)' } : {}) }}
    />
  );
}

/**
 * A place on the chart by its date. A date without a bar goes to the bar that holds it, which the
 * field shows when it is left. While the chart has no bar for what is typed, the field is marked.
 */
export function BarDateInput({ bar, onChange, label, dates }: {
  bar: number;
  onChange: (bar: number) => void;
  label: string;
  dates: BarDates;
}) {
  const [text, setText] = useState<string | null>(null);
  // A year is typed one figure at a time: 0002, 0020, 0202, 2026.
  const isWhole = (date: string) => date >= '1900';
  const isBad = text !== null && (text === '' || (isWhole(text) && dates.barOf(text) === null));
  return (
    <input
      type={dates.type}
      step={dates.type === 'datetime-local' && dates.withSeconds ? 1 : undefined}
      value={text ?? dates.dateOf(bar)}
      aria-label={label}
      aria-invalid={isBad}
      title={isBad ? `${label}: the chart has no bar there` : `${label}. Bar ${bar} of the chart.`}
      onChange={(event) => {
        const typed = event.target.value;
        setText(typed);
        const next = isWhole(typed) ? dates.barOf(typed) : null;
        if (next !== null) onChange(next);
      }}
      onBlur={() => setText(null)}
      style={{
        ...compactInputStyle,
        flex: '0 1 auto',
        width: dates.type === 'date' ? 118 : dates.withSeconds ? 192 : 174,
        ...(isBad ? { border: '1px solid var(--red-text)' } : {}),
      }}
    />
  );
}

/** A number of 0 to 100 with its sign, for a value kept as 0 to 1. */
export function OpacityInput({ value, onChange, label, short = false, least = 0 }: {
  value: number;
  /** The least opacity, from 0 to 1. */
  least?: number;
  onChange: (value: number) => void;
  label: string;
  /** Without the word, where the line has no room for it. */
  short?: boolean;
}) {
  return (
    <label style={opacityLabelStyle} title={label}>
      {short ? null : <span>Opacity</span>}
      <TypedNumberInput
        value={Math.round(value * 100)}
        min={least * 100}
        max={100}
        step={5}
        accept={(next) => next >= least * 100}
        label={label}
        width={short ? 48 : 50}
        onChange={(next) => onChange(Math.min(next, 100) / 100)}
      />
      <span>%</span>
    </label>
  );
}

export type ActionMenuItem =
  | { kind: 'action'; id: string; label: string; tone?: 'danger' }
  | { kind: 'heading'; label: string }
  /** A kept template: press its name to use it, or the cross to delete it, which asks once more. */
  | { kind: 'template'; id: string; name: string; note?: string; more?: { label: string; onChoose: () => void } };

/**
 * A button with a list of actions. Nothing happens until one is pressed: the arrow keys only move
 * through the list. The list lies over everything, so a small window does not cut it off.
 */
export function ActionMenu({ label, title, items, onAction, onUseTemplate, onDeleteTemplate }: {
  label: string;
  title: string;
  items: ActionMenuItem[];
  onAction: (id: string) => void;
  onUseTemplate: (id: string) => void;
  onDeleteTemplate: (id: string) => void;
}) {
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const [isOpen, setIsOpen] = useState(false);
  const [askedId, setAskedId] = useState<string | null>(null);
  const [place, setPlace] = useState<{ left: number; top: number } | null>(null);

  useLayoutEffect(() => {
    if (!isOpen || !buttonRef.current || !menuRef.current) {
      setPlace(null);
      return;
    }
    const menu = menuRef.current.getBoundingClientRect();
    setPlace(placeColorPopover(buttonRef.current.getBoundingClientRect(), menu, { width: window.innerWidth, height: window.innerHeight }));
  }, [isOpen, items.length]);
  const isPlaced = place !== null;
  useEffect(() => {
    if (isOpen && isPlaced) menuRef.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
  }, [isOpen, isPlaced]);
  useEffect(() => {
    if (askedId !== null) menuRef.current?.querySelector<HTMLElement>('[data-keep]')?.focus();
  }, [askedId]);

  const close = (toButton = true) => {
    setIsOpen(false);
    setAskedId(null);
    if (toButton) buttonRef.current?.focus();
  };
  useEffect(() => {
    if (!isOpen) return undefined;
    const outside = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!menuRef.current?.contains(target) && !buttonRef.current?.contains(target)) {
        setIsOpen(false);
        setAskedId(null);
      }
    };
    window.addEventListener('pointerdown', outside, true);
    return () => window.removeEventListener('pointerdown', outside, true);
  }, [isOpen]);

  const moveFocus = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      if (askedId !== null) setAskedId(null);
      else close();
      return;
    }
    const steps: Record<string, number> = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1, Tab: event.shiftKey ? -1 : 1 };
    const stops = Array.from(menuRef.current?.querySelectorAll<HTMLElement>('button') ?? []);
    if (!stops.length || !(event.key in steps || event.key === 'Home' || event.key === 'End')) return;
    event.preventDefault();
    event.stopPropagation();
    const at = stops.indexOf(document.activeElement as HTMLElement);
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? stops.length - 1 : (at + steps[event.key] + stops.length) % stops.length;
    stops[next].focus();
  };

  const menu = isOpen ? (
    <div
      ref={menuRef}
      role="dialog"
      aria-label={title}
      onKeyDown={moveFocus}
      onPointerDown={(event) => event.stopPropagation()}
      onMouseDown={(event) => event.stopPropagation()}
      style={{ ...menuStyle, left: place?.left ?? 0, top: place?.top ?? 0, visibility: place ? 'visible' : 'hidden' }}
    >
      <div role="menu" aria-label={title}>
        {items.map((item) => {
          if (item.kind === 'heading') return <div key={`heading:${item.label}`} role="presentation" style={menuHeadingStyle}>{item.label}</div>;
          if (item.kind === 'action') {
            return (
              <button
                key={item.id}
                type="button"
                role="menuitem"
                className="compact-menu-item"
                style={{ ...menuItemStyle, ...(item.tone === 'danger' ? { color: 'var(--red-text)' } : {}) }}
                onClick={() => {
                  close();
                  onAction(item.id);
                }}
              >
                {item.label}
              </button>
            );
          }
          if (askedId === item.id) {
            return (
              <div key={item.id} role="alert" style={menuLineStyle}>
                <span style={{ ...tickTextStyle, flex: 1, paddingLeft: 8 }}>Delete {item.name}?</span>
                <button
                  type="button"
                  style={{ ...compactButtonStyle, color: 'var(--red-text)' }}
                  onClick={() => {
                    setAskedId(null);
                    onDeleteTemplate(item.id);
                    buttonRef.current?.focus();
                    setIsOpen(false);
                  }}
                >
                  Delete
                </button>
                <button type="button" data-keep style={compactButtonStyle} onClick={() => setAskedId(null)}>Keep</button>
              </div>
            );
          }
          return (
            <div key={item.id} style={menuLineStyle}>
              <button
                type="button"
                role="menuitem"
                className="compact-menu-item"
                style={{ ...menuItemStyle, flex: 1 }}
                title={`Use ${item.name}`}
                onClick={() => {
                  close();
                  onUseTemplate(item.id);
                }}
              >
                {item.name}
                {item.note ? <span style={{ color: 'var(--text-dim)' }}> {item.note}</span> : null}
              </button>
              {item.more ? (
                <button type="button" className="compact-menu-item" style={menuSmallButtonStyle} onClick={() => { close(); item.more?.onChoose(); }}>
                  {item.more.label}
                </button>
              ) : null}
              <button type="button" className="compact-menu-item" style={menuSmallButtonStyle} aria-label={`Delete ${item.name}`} title={`Delete ${item.name}`} onClick={() => setAskedId(item.id)}>
                ✕
              </button>
            </div>
          );
        })}
      </div>
    </div>
  ) : null;

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        aria-haspopup="menu"
        aria-expanded={isOpen}
        title={title}
        style={compactButtonStyle}
        onClick={() => (isOpen ? close() : setIsOpen(true))}
        onKeyDown={(event) => {
          if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
          event.preventDefault();
          setIsOpen(true);
        }}
      >
        {label} ▾
      </button>
      {menu && typeof document !== 'undefined' ? createPortal(menu, document.body) : menu}
    </>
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
      {error ? <span id={errorId} role="alert" style={{ color: 'var(--red-text)', fontSize: 11 }}>{error}</span> : null}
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

const menuStyle: CSSProperties = {
  position: 'fixed',
  zIndex: 1200,
  minWidth: 190,
  maxWidth: 320,
  maxHeight: 'min(420px, calc(100vh - 12px))',
  overflowY: 'auto',
  boxSizing: 'border-box',
  padding: 4,
  border: '1px solid var(--border2)',
  borderRadius: 6,
  background: 'var(--bg2)',
  color: 'var(--text)',
  boxShadow: 'var(--shadow-lg)',
  fontSize: 12,
};
const menuHeadingStyle: CSSProperties = { padding: '6px 8px 2px', color: 'var(--text-dim)', fontSize: 11 };
const menuLineStyle: CSSProperties = { display: 'flex', alignItems: 'center', gap: 2, minHeight: 26 };
const menuItemStyle: CSSProperties = {
  display: 'block',
  width: '100%',
  minWidth: 0,
  height: 26,
  padding: '0 8px',
  border: 'none',
  borderRadius: 4,
  color: 'var(--text)',
  fontSize: 12,
  textAlign: 'left',
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
  cursor: 'pointer',
};
const menuSmallButtonStyle: CSSProperties = { ...menuItemStyle, width: 'auto', flex: 'none', padding: '0 6px', color: 'var(--text-dim)', fontSize: 11 };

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
