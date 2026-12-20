// The list of picked files in the one import screen (phase N2): what each
// file looks like, why, and what it is read as.
//
// Design: docs/plans/2026-12-19_IST_ONE_IMPORT_SCREEN_DESIGN.md, section 2,
// steps 2 and 3. The kind is always shown, with "Read as" (default E3).

import type { CSSProperties } from 'react';
import type { ImportFileInspection } from '@/platform';
import {
  canBeImported,
  detectedLabel,
  detectedReason,
  IMPORT_KINDS,
  importFileName,
  importKindLabel,
  readAsOf,
  readerLinesToShow,
  type ReadAs,
  type ReadAsChoices,
} from '@/features/importData/importData';

export interface ImportDataFilesTableProps {
  inspections: readonly ImportFileInspection[];
  choices: ReadAsChoices;
  /** While an import runs, what the files are read as cannot change. */
  disabled: boolean;
  onReadAs: (filePath: string, readAs: ReadAs) => void;
}

export function ImportDataFilesTable({ inspections, choices, disabled, onReadAs }: ImportDataFilesTableProps) {
  return (
    <div style={wrapStyle}>
      <table style={tableStyle}>
        <thead>
          <tr>
            <th style={thStyle}>File</th>
            <th style={thStyle}>Looks like</th>
            <th style={thStyle}>Read as</th>
          </tr>
        </thead>
        <tbody>
          {inspections.map((inspection) => {
            const readAs = readAsOf(inspection, choices);
            const importable = canBeImported(inspection);
            const lines = readerLinesToShow(inspection, readAs);
            const name = importFileName(inspection.filePath);
            return (
              <tr key={inspection.filePath}>
                <td style={tdStyle} title={inspection.filePath}>
                  <div style={fileNameStyle}>{name}</div>
                </td>
                <td style={tdStyle}>
                  <div style={inspection.kind === null ? undecidedStyle : undefined}>
                    <strong>{detectedLabel(inspection)}</strong>
                  </div>
                  <div style={dimStyle}>{detectedReason(inspection)}</div>
                  {lines.length > 0 ? (
                    <ul style={readerListStyle}>
                      {lines.map((line) => (
                        <li key={line.kind} style={line.fits ? undefined : dimStyle}>
                          {line.label}: {line.message}
                        </li>
                      ))}
                    </ul>
                  ) : null}
                </td>
                <td style={tdStyle}>
                  <select
                    value={readAs}
                    disabled={disabled || !importable}
                    aria-label={`Read ${name} as`}
                    onChange={(event) => onReadAs(inspection.filePath, event.target.value as ReadAs)}
                    style={selectStyle}
                  >
                    {IMPORT_KINDS.map((kind) => (
                      <option key={kind} value={kind}>{importKindLabel(kind)}</option>
                    ))}
                    <option value="leaveOut">Leave out</option>
                  </select>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

const wrapStyle: CSSProperties = {
  border: '1px solid var(--border)',
  maxHeight: 260,
  overflow: 'auto',
  overscrollBehavior: 'contain',
  scrollbarGutter: 'stable',
  flexShrink: 0,
};

const tableStyle: CSSProperties = {
  width: '100%',
  borderCollapse: 'collapse',
  tableLayout: 'fixed',
};

const thStyle: CSSProperties = {
  textAlign: 'left',
  padding: '6px 8px',
  background: 'var(--bg3)',
  borderBottom: '1px solid var(--border)',
  position: 'sticky',
  top: 0,
  zIndex: 1,
  whiteSpace: 'nowrap',
};

const tdStyle: CSSProperties = {
  padding: '6px 8px',
  borderBottom: '1px solid var(--border)',
  color: 'var(--text)',
  verticalAlign: 'top',
  overflowWrap: 'anywhere',
};

const fileNameStyle: CSSProperties = {
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
};

const dimStyle: CSSProperties = { color: 'var(--text-dim)' };

const undecidedStyle: CSSProperties = { color: 'var(--accent-text)' };

const readerListStyle: CSSProperties = {
  margin: '6px 0 0',
  paddingLeft: 16,
  display: 'flex',
  flexDirection: 'column',
  gap: 2,
};

const selectStyle: CSSProperties = {
  height: 28,
  width: '100%',
  minWidth: 0,
  border: '1px solid var(--border2)',
  background: 'var(--bg3)',
  color: 'var(--text)',
  borderRadius: 4,
  padding: '0 6px',
};
