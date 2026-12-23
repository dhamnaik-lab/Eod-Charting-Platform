// The styles the sections of the Intraday settings dialog share.

import type { CSSProperties } from 'react';

export const sectionStyle: CSSProperties = {
  border: '1px solid var(--border2)',
  borderRadius: 4,
  padding: 10,
  display: 'flex',
  flexDirection: 'column',
  gap: 10,
};

export const sectionLabelStyle: CSSProperties = {
  color: 'var(--text-dim)',
  fontSize: 10,
  letterSpacing: '0.06em',
  textTransform: 'uppercase',
};

export const hintStyle: CSSProperties = {
  color: 'var(--text-dim)',
  lineHeight: 1.4,
};

// As in the dialog's settings: a column may be narrower than a field's own width.
export const gridStyle: CSSProperties = {
  display: 'grid',
  gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr)',
  gap: 10,
};

export const fieldStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 6,
  minWidth: 0,
  color: 'var(--text-dim)',
};

export const inputStyle: CSSProperties = {
  height: 30,
  minWidth: 0,
  maxWidth: '100%',
  border: '1px solid var(--border2)',
  background: 'var(--bg3)',
  color: 'var(--text)',
  borderRadius: 4,
  padding: '0 8px',
};

export const rowStyle: CSSProperties = {
  display: 'flex',
  flexWrap: 'wrap',
  justifyContent: 'space-between',
  alignItems: 'center',
  gap: 8,
};

export const buttonsStyle: CSSProperties = {
  display: 'flex',
  flexWrap: 'wrap',
  gap: 8,
};

export const buttonStyle: CSSProperties = {
  border: '1px solid var(--border2)',
  background: 'var(--bg3)',
  color: 'var(--text)',
  borderRadius: 4,
  padding: '0 10px',
  height: 30,
  cursor: 'pointer',
};

export const summaryStyle: CSSProperties = {
  border: '1px solid var(--border2)',
  background: 'var(--bg3)',
  borderRadius: 4,
  padding: 10,
  display: 'flex',
  flexDirection: 'column',
  gap: 6,
};

export const errorStyle: CSSProperties = {
  border: '1px solid var(--red, #e05252)',
  borderRadius: 4,
  padding: 10,
  color: 'var(--red, #e05252)',
};
