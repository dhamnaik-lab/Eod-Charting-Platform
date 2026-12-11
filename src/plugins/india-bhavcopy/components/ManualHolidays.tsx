import type { MarketHoliday } from '@/platform';
import {
  addButtonStyle,
  addSeriesInputStyle,
  dateInputStyle,
  marketHolidayAddStyle,
  marketHolidayCardStyle,
  marketHolidayTableHeaderStyle,
  marketHolidayTableRowStyle,
  marketHolidayTableStyle,
  sectionTitleStyle,
} from './BhavcopyDownloadWindow.styles';

interface ManualHolidaysProps {
  manualShowAllYears: boolean;
  holidayYear: number;
  setManualShowAllYears: (show: boolean) => void;
  manualHolidaysForYear: MarketHoliday[];
  holidaysLoading: boolean;
  deleteConfirmId: number | null;
  holidayMutationPending: 'add' | number | null;
  handleDeleteHoliday: (id: number) => Promise<void>;
  setDeleteConfirmId: (id: number | null) => void;
  newHolidayDate: string;
  setNewHolidayDate: (date: string) => void;
  newHolidayName: string;
  setNewHolidayName: (name: string) => void;
  handleAddHoliday: () => Promise<void>;
}

export function ManualHolidays({
  manualShowAllYears,
  holidayYear,
  setManualShowAllYears,
  manualHolidaysForYear,
  holidaysLoading,
  deleteConfirmId,
  holidayMutationPending,
  handleDeleteHoliday,
  setDeleteConfirmId,
  newHolidayDate,
  setNewHolidayDate,
  newHolidayName,
  setNewHolidayName,
  handleAddHoliday,
}: ManualHolidaysProps) {
  return (
    <>
      <div style={marketHolidayCardStyle}>
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 10, flexWrap: 'wrap' }}>
        <span style={{ ...sectionTitleStyle, fontSize: 12 }}>Manual holiday overrides — {manualShowAllYears ? 'all years' : holidayYear}</span>
        <span style={{ color: 'var(--text-dim)', fontSize: 11 }}>
          Hand-entered dates only; official calendars are shown above.
        </span>
        <label style={{ marginLeft: 'auto', display: 'flex', gap: 5, alignItems: 'center', fontSize: 11, color: 'var(--text-dim)' }}>
          <input type="checkbox" checked={manualShowAllYears} onChange={(event) => setManualShowAllYears(event.target.checked)} />
          Show all years
        </label>
        <span style={{ fontSize: 11, color: 'var(--text-dim)' }}>{manualHolidaysForYear.length} rows</span>
      </div>

      <div style={marketHolidayTableStyle} role="table" aria-label="Market holiday dates">
        <div style={marketHolidayTableHeaderStyle} role="row">
          <span role="columnheader">Date</span>
          <span role="columnheader">Name</span>
          <span role="columnheader">Source</span>
          <span role="columnheader">Actions</span>
        </div>
        {holidaysLoading && manualHolidaysForYear.length === 0 ? (
          <div style={{ padding: 12, color: 'var(--text-dim)' }}>Loading holidays...</div>
        ) : manualHolidaysForYear.length === 0 ? (
          <div style={{ padding: 12, color: 'var(--text-dim)' }}>
            No manual holidays for {manualShowAllYears ? 'any year' : holidayYear}.
          </div>
        ) : (
          manualHolidaysForYear.map((h) => (
            <div key={h.id} style={marketHolidayTableRowStyle} role="row">
              <span role="cell" style={{ fontFamily: 'monospace', color: 'var(--text-dim)' }}>{h.date}</span>
              <span role="cell" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={h.name}>{h.name}</span>
              <span role="cell" style={{ fontSize: 10, color: 'var(--text-dim)' }}>{h.source}</span>
              <span role="cell">
                {deleteConfirmId === h.id ? (
                  <span style={{ display: 'inline-flex', gap: 4 }}>
                    <button
                      type="button"
                      style={{ fontSize: 10, color: 'var(--red-text)', background: 'none', border: '1px solid var(--red)', borderRadius: 3, padding: '2px 6px', cursor: 'pointer' }}
                      disabled={holidayMutationPending !== null}
                      onClick={() => void handleDeleteHoliday(h.id)}
                    >{holidayMutationPending === h.id ? 'Removing...' : 'Confirm'}</button>
                    <button
                      type="button"
                      style={{ fontSize: 10, background: 'none', border: '1px solid var(--border2)', borderRadius: 3, padding: '2px 6px', cursor: 'pointer', color: 'var(--text-dim)' }}
                      disabled={holidayMutationPending !== null}
                      onClick={() => setDeleteConfirmId(null)}
                    >Cancel</button>
                  </span>
                ) : (
                  <button
                    type="button"
                    style={{ fontSize: 11, background: 'none', border: 'none', color: 'var(--text-dim)', cursor: 'pointer', padding: '2px 4px' }}
                    disabled={holidayMutationPending !== null}
                    onClick={() => setDeleteConfirmId(h.id)}
                  >Remove</button>
                )}
              </span>
            </div>
          ))
        )}
      </div>

      </div>

      <div style={marketHolidayAddStyle}>
        <div style={sectionTitleStyle}>Add Holiday</div>
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
          <input
            type="date"
            aria-label="Holiday date"
            value={newHolidayDate}
            onChange={(e) => setNewHolidayDate(e.target.value)}
            disabled={holidayMutationPending !== null}
            style={{ ...dateInputStyle, width: 150 }}
          />
          <input
            type="text"
            aria-label="Holiday name"
            value={newHolidayName}
            onChange={(e) => setNewHolidayName(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && newHolidayDate && newHolidayName.trim() && holidayMutationPending === null && void handleAddHoliday()}
            disabled={holidayMutationPending !== null}
            placeholder="Holiday name"
            style={{ ...addSeriesInputStyle, flex: 1, minWidth: 180 }}
            maxLength={80}
          />
          <button
            type="button"
            style={addButtonStyle}
            onClick={() => void handleAddHoliday()}
            disabled={!newHolidayDate || !newHolidayName.trim() || holidayMutationPending !== null}
          >{holidayMutationPending === 'add' ? 'Adding...' : 'Add'}</button>
        </div>
      </div>
    </>
  );
}
