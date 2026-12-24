import React from 'react';
import type { GroupedScanWarnings } from '@/features/scanner/scanWarnings';

/** The Warnings section of the Scanner: what needs attention first, the rest closed. */
export function ScannerWarningsSection({
  warnings: { attention, information },
  onCopyAll,
}: {
  warnings: GroupedScanWarnings;
  onCopyAll: () => void;
}) {
  if (attention.length === 0 && information.length === 0) {
    return (
      <div style={sectionStyle} data-testid="scanner-warnings-section">
        <div style={boxStyle}>The last scan has no data warnings.</div>
      </div>
    );
  }
  return (
    <div style={sectionStyle} data-testid="scanner-warnings-section">
      <button type="button" style={copyButtonStyle} data-testid="scanner-copy-warnings" onClick={onCopyAll}>
        Copy all
      </button>
      <div style={headingStyle}>Needs attention ({attention.length})</div>
      <div style={boxStyle}>
        {attention.length === 0
          ? 'Nothing needs attention.'
          : attention.map((warning, index) => (
              <div key={`${index}:${warning}`} style={attentionStyle}>{warning}</div>
            ))}
      </div>
      {information.length > 0 ? <div style={headingStyle}>For information</div> : null}
      {information.map(({ title, warnings }, groupIndex) => (
        <details key={`${groupIndex}:${title}`} style={boxStyle}>
          <summary style={summaryStyle}>{title}</summary>
          {warnings.map((warning, index) => (
            <div key={`${index}:${warning}`}>{warning}</div>
          ))}
        </details>
      ))}
    </div>
  );
}

const sectionStyle: React.CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  flex: 1,
  minHeight: 0,
  overflowY: 'auto',
  gap: 10,
};

const headingStyle: React.CSSProperties = {
  color: 'var(--text)',
  fontSize: 13,
  fontWeight: 800,
};

const boxStyle: React.CSSProperties = {
  flexShrink: 0,
  border: '1px solid var(--border2)',
  color: 'var(--text-dim)',
  padding: 8,
  borderRadius: 4,
  fontSize: 12,
  overflowWrap: 'anywhere',
};

const attentionStyle: React.CSSProperties = {
  color: 'var(--red-text)',
};

const summaryStyle: React.CSSProperties = {
  color: 'var(--text)',
  fontWeight: 700,
  cursor: 'pointer',
};

const copyButtonStyle: React.CSSProperties = {
  alignSelf: 'flex-start',
  background: 'transparent',
  color: 'var(--accent-text)',
  border: '1px solid var(--border2)',
  borderRadius: 4,
  padding: '4px 8px',
  cursor: 'pointer',
};
