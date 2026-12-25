// How the Intraday section of the Scanner and its alerts are drawn.

import type { CSSProperties } from 'react';

export const sectionStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  flex: 1,
  minHeight: 0,
  overflowY: 'auto',
  gap: 10,
  color: 'var(--text)',
  fontSize: 12,
};

export const panelStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  flexShrink: 0,
  gap: 10,
  padding: 10,
  border: '1px solid var(--border2)',
  borderRadius: 4,
};

export const rowStyle: CSSProperties = {
  display: 'flex',
  flexWrap: 'wrap',
  flexShrink: 0,
  alignItems: 'center',
  gap: 10,
};

export const toggleStyle: CSSProperties = { display: 'flex', gap: 6 };

export const fieldsStyle: CSSProperties = {
  display: 'grid',
  gridTemplateColumns: 'repeat(auto-fill, minmax(150px, 1fr))',
  gap: 10,
};

export const fieldStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 4,
  minWidth: 0,
  color: 'var(--text-dim)',
};

export const checksStyle: CSSProperties = {
  display: 'flex',
  flexWrap: 'wrap',
  gap: '6px 16px',
  maxHeight: 120,
  overflowY: 'auto',
};

/** In a group that scrolls as a whole. */
export const allChecksStyle: CSSProperties = { ...checksStyle, maxHeight: undefined };

/** A closed group of rules, such as the candle patterns. */
export const groupStyle: CSSProperties = { flexShrink: 0 };

export const groupHeadStyle: CSSProperties = { cursor: 'pointer', width: 'fit-content' };

export const groupBodyStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 8,
  maxHeight: 220,
  overflowY: 'auto',
  padding: '8px 0 0 14px',
};

export const checkStyle: CSSProperties = { display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer' };

export const inputStyle: CSSProperties = {
  height: 30,
  minWidth: 0,
  border: '1px solid var(--border2)',
  background: 'var(--bg3)',
  color: 'var(--text)',
  borderRadius: 4,
  padding: '0 8px',
};

export const lockedInputStyle: CSSProperties = { ...inputStyle, opacity: 0.6 };

export const buttonStyle: CSSProperties = {
  height: 30,
  padding: '0 12px',
  background: 'var(--bg3)',
  color: 'var(--text)',
  border: '1px solid var(--border2)',
  borderRadius: 4,
  cursor: 'pointer',
};

export const chosenButtonStyle: CSSProperties = {
  ...buttonStyle,
  background: 'var(--control-bg-hover)',
  border: '1px solid var(--accent)',
  fontWeight: 700,
};

export const attentionButtonStyle: CSSProperties = { ...buttonStyle, color: 'var(--red-text)' };

export const linkButtonStyle: CSSProperties = {
  background: 'transparent',
  color: 'var(--accent-text)',
  border: '1px solid var(--border2)',
  borderRadius: 4,
  padding: '3px 8px',
  cursor: 'pointer',
  fontWeight: 700,
};

export const dimStyle: CSSProperties = { color: 'var(--text-dim)' };

export const wrongStyle: CSSProperties = { color: 'var(--red-text)' };

export const errorStyle: CSSProperties = {
  flexShrink: 0,
  border: '1px solid var(--red-text)',
  borderRadius: 4,
  padding: 8,
  color: 'var(--red-text)',
  overflowWrap: 'anywhere',
};

export const notesStyle: CSSProperties = { display: 'flex', flexShrink: 0, maxHeight: 220 };

export const tableWrapStyle: CSSProperties = {
  flex: '1 0 200px',
  minHeight: 200,
  overflow: 'auto',
  border: '1px solid var(--border)',
  // The color of the header and of the Chart column, which stay in sight.
  background: 'var(--bg2)',
};

export const tableStyle: CSSProperties = { width: '100%', borderCollapse: 'collapse', fontSize: 12 };

export const thStyle: CSSProperties = {
  position: 'sticky',
  top: 0,
  background: 'var(--bg2)',
  borderBottom: '1px solid var(--border)',
  padding: '6px 6px',
  textAlign: 'left',
  whiteSpace: 'nowrap',
};

export const sortButtonStyle: CSSProperties = {
  padding: 0,
  background: 'transparent',
  color: 'inherit',
  border: 'none',
  font: 'inherit',
  cursor: 'pointer',
};

export const tdStyle: CSSProperties = {
  borderBottom: '1px solid var(--border)',
  padding: '5px 6px',
  whiteSpace: 'nowrap',
};

/** Stays in sight when the window is too narrow for every column. */
export const chartCellStyle: CSSProperties = { ...tdStyle, position: 'sticky', right: 0, background: 'var(--bg2)' };

export const numberHeadStyle: CSSProperties = { ...thStyle, textAlign: 'right' };

export const numberStyle: CSSProperties = { ...tdStyle, textAlign: 'right', fontVariantNumeric: 'tabular-nums' };

export const newCellStyle: CSSProperties = { ...tdStyle, color: 'var(--accent-text)', fontWeight: 700 };

export const withdrawnStyle: CSSProperties = { color: 'var(--text-dim)', textDecoration: 'line-through' };
