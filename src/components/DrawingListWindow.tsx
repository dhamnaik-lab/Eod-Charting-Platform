import { useEffect, useMemo, type CSSProperties } from 'react';
import { DrawingToolIcon, ToolActionIcon, type ToolActionIconName } from '@/components/DrawingToolIcon';
import { FloatingWindow } from '@/components/FloatingWindow';
import { compactButtonStyle } from '@/components/common/CompactSettings';
import { openRegisteredWindow } from '@/components/common/registeredWindow';
import { barCalendarForExchange } from '@/features/charts/drawingTimeframeAnchorService';
import { chartTabTimeframeLabel } from '@/features/charts/chartTimeFrameMenu';
import { barsOfDrawing, buildDrawingRows, canBeOrdered, type DrawingRow } from '@/features/drawings/drawingList';
import { getActiveChartTab, useChartStore } from '@/store/chartStore';
import { DRAWING_LIST_WINDOW_ID, useUiStore } from '@/store/uiStore';

/**
 * Every drawing of the active chart, the one in front first, with an eye, a lock and a delete for each.
 * A drawing that is hidden, or whose place is not on the screen, can be found here again.
 */
export function DrawingListWindow() {
  const onClose = useUiStore((state) => state.closeDrawingList);
  const drawingsHidden = useUiStore((state) => state.drawingsHidden);
  const setDrawingsHidden = useUiStore((state) => state.setDrawingsHidden);
  const openDrawingProperties = useUiStore((state) => state.openDrawingProperties);
  const tab = useChartStore((state) => getActiveChartTab(state.chartTabs, state.activeChartTabId));
  const { selectDrawing, showDrawings, lockDrawings, toggleDrawingLock, orderDrawing, removeDrawing, scrollToViewportStart } =
    useChartStore.getState();

  useEffect(
    () => openRegisteredWindow({ id: DRAWING_LIST_WINDOW_ID, title: 'Drawings', width: 320, height: 340, minWidth: 270, minHeight: 180 }),
    [],
  );

  const drawings = tab?.drawings;
  const bars = tab?.displayBars;
  const timeframe = tab?.timeframe ?? 'D';
  const exchange = tab?.instrument?.exchange;
  const rows = useMemo(() => buildDrawingRows(drawings ?? [], timeframe, exchange, bars, barCalendarForExchange(exchange, timeframe)), [drawings, timeframe, exchange, bars]);
  const selectedId = tab?.selectedDrawingId ?? null;
  const selectedAt = rows.findIndex((row) => row.id === selectedId);
  const selected = drawings?.find((drawing) => drawing.id === selectedId);
  const canOrder = selected !== undefined && canBeOrdered(selected);
  const allLocked = rows.length > 0 && rows.every((row) => row.isLocked);
  const someOff = rows.some((row) => !row.isShown);

  const select = (row: DrawingRow) => {
    const drawing = drawings?.find((item) => item.id === row.id);
    if (!tab || !drawing || !row.isShown || row.absence) return;
    setDrawingsHidden(false);
    selectDrawing(row.id, tab.id);
    const place = barsOfDrawing(drawing);
    const { startIndex, endIndex } = tab.viewport;
    if (place && (place.last < startIndex || place.first > endIndex)) {
      scrollToViewportStart(Math.max(0, Math.round((place.first + place.last - (endIndex - startIndex)) / 2)), tab.id);
    }
  };

  const rowButton = (icon: ToolActionIconName, title: string, onClick: () => void, options: { disabled?: boolean; isOn?: boolean } = {}) => (
    <button
      type="button"
      className="eod-row-btn"
      title={title}
      aria-label={title}
      disabled={options.disabled}
      style={{ ...rowButtonStyle, ...(options.isOn ? { color: 'var(--accent)' } : {}), ...(options.disabled ? { opacity: 0.35, cursor: 'default' } : {}) }}
      onClick={onClick}
    >
      <ToolActionIcon name={icon} size={14} />
    </button>
  );
  const textButton = (label: string, title: string, disabled: boolean, onClick: () => void) => (
    <button type="button" style={{ ...compactButtonStyle, ...(disabled ? { opacity: 0.45, cursor: 'default' } : {}) }} title={title} disabled={disabled} onClick={onClick}>
      {label}
    </button>
  );

  return (
    <FloatingWindow
      id={DRAWING_LIST_WINDOW_ID}
      subtitle={tab?.instrument ? [tab.instrument.symbol, chartTabTimeframeLabel(tab)].filter(Boolean).join(', ') : undefined}
      onClose={onClose}
    >
      <div data-chart-keys style={panelStyle}>
        <div role="list" aria-label="Drawings of this chart" style={listStyle}>
          {rows.map((row) => (
            <div
              key={row.id}
              role="listitem"
              className="eod-row-btn"
              aria-current={row.id === selectedId ? 'true' : undefined}
              style={{ ...rowStyle, ...(row.id === selectedId ? { background: 'var(--accent-soft)' } : {}) }}
            >
              <button
                type="button"
                style={{ ...rowNameStyle, ...(row.isShown && !row.absence && !drawingsHidden ? {} : { opacity: 0.55 }) }}
                title={!row.isShown ? 'Hidden. The eye shows it again' : row.absence || 'Double click for its properties'}
                onClick={() => select(row)}
                onDoubleClick={() => openDrawingProperties(row.id, tab?.id)}
              >
                <DrawingToolIcon tool={row.kind} size={14} />
                <span style={{ flexShrink: 0 }}>{row.name}</span>
                <span style={detailStyle}>{row.detail}</span>
              </button>
              {rowButton(row.isShown ? 'shown' : 'hidden', row.isShown ? 'Hide' : 'Show', () => showDrawings(!row.isShown, row.id, tab?.id), { isOn: !row.isShown })}
              {rowButton(row.isLocked ? 'locked' : 'unlocked', row.isLocked ? 'Unlock' : 'Lock', () => toggleDrawingLock(row.id), { isOn: row.isLocked })}
              {rowButton('clearAll', row.isLocked ? 'Unlock the drawing before deleting it' : 'Delete', () => removeDrawing(row.id, tab?.id), { disabled: row.isLocked })}
            </div>
          ))}
          {rows.length === 0 ? <div style={emptyStyle}>No drawings on this chart.</div> : null}
        </div>
        <div style={footerStyle}>
          {textButton('Front', 'Bring the selected drawing to the front', !canOrder || selectedAt === 0, () => orderDrawing(selectedId!, 'front', tab?.id))}
          {textButton('Back', 'Send the selected drawing to the back', !canOrder || selectedAt === rows.length - 1, () => orderDrawing(selectedId!, 'back', tab?.id))}
          <span style={{ flex: 1 }} />
          {textButton(allLocked ? 'Unlock all' : 'Lock all', 'Every drawing of this chart', rows.length === 0, () => lockDrawings(!allLocked, tab?.id))}
          {drawingsHidden
            ? textButton('Show all', 'Show the drawings of all charts again', false, () => setDrawingsHidden(false))
            : someOff
              ? textButton('Show all', 'Switch on every drawing of this chart', false, () => showDrawings(true, undefined, tab?.id))
              : textButton('Hide all', 'Hide the drawings of all charts for now', rows.length === 0, () => setDrawingsHidden(true))}
        </div>
      </div>
    </FloatingWindow>
  );
}

const panelStyle: CSSProperties = { display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0, background: 'var(--bg2)', fontSize: 12 };
const listStyle: CSSProperties = { flex: 1, minHeight: 0, overflowY: 'auto', padding: 4 };
const rowStyle: CSSProperties = { display: 'flex', alignItems: 'center', borderRadius: 3, paddingRight: 2 };
const rowNameStyle: CSSProperties = {
  flex: 1,
  minWidth: 0,
  height: 24,
  display: 'flex',
  alignItems: 'center',
  gap: 6,
  padding: '0 4px 0 6px',
  border: 'none',
  background: 'transparent',
  color: 'var(--text)',
  fontSize: 12,
  textAlign: 'left',
  cursor: 'pointer',
};
const detailStyle: CSSProperties = { color: 'var(--text-dim)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' };
const rowButtonStyle: CSSProperties = {
  width: 22,
  height: 22,
  flexShrink: 0,
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  padding: 0,
  border: 'none',
  borderRadius: 3,
  color: 'var(--text-dim)',
  cursor: 'pointer',
};
const emptyStyle: CSSProperties = { padding: '14px 10px', color: 'var(--text-dim)' };
const footerStyle: CSSProperties = { display: 'flex', alignItems: 'center', gap: 4, padding: '5px 6px', borderTop: '1px solid var(--border)' };
