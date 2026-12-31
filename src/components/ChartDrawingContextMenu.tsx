import { useLayoutEffect, useRef, type CSSProperties } from 'react';

export interface DrawingContextMenuState {
  x: number;
  y: number;
  drawingId: string;
}

interface ChartDrawingContextMenuProps {
  drawingContextMenu: DrawingContextMenuState | null;
  locked: boolean;
  /** False for a mark of the scanner, which is no drawing of the user. */
  isOwnDrawing: boolean;
  canOrder: boolean;
  canCreateAlert: boolean;
  onOpenProperties: (drawingId: string) => void;
  onCreateAlert: (drawingId: string) => void;
  onClone: (drawingId: string) => void;
  onOrder: (drawingId: string, place: 'front' | 'back') => void;
  onToggleLock: (drawingId: string) => void;
  onHide: (drawingId: string) => void;
  onDelete: (drawingId: string) => void;
}

export function ChartDrawingContextMenu({
  drawingContextMenu,
  locked,
  isOwnDrawing,
  canOrder,
  canCreateAlert,
  onOpenProperties,
  onCreateAlert,
  onClone,
  onOrder,
  onToggleLock,
  onHide,
  onDelete,
}: ChartDrawingContextMenuProps) {
  const menuRef = useRef<HTMLDivElement | null>(null);
  // The menu does not always have the same lines, so only its own size tells whether it fits. Before the picture is
  // shown, it is moved up and to the left until all of it is inside the chart.
  useLayoutEffect(() => {
    const menu = menuRef.current;
    const chart = menu?.offsetParent;
    if (!menu || !chart || !drawingContextMenu) return;
    menu.style.left = `${placeInside(drawingContextMenu.x, menu.offsetWidth, chart.clientWidth)}px`;
    menu.style.top = `${placeInside(drawingContextMenu.y, menu.offsetHeight, chart.clientHeight)}px`;
  }, [drawingContextMenu, canCreateAlert, isOwnDrawing]);
  if (!drawingContextMenu) {
    return null;
  }

  const { drawingId } = drawingContextMenu;
  const entry = (label: string, onClick: () => void) => (
    <button type="button" style={contextMenuButtonStyle} onClick={onClick}>{label}</button>
  );
  return (
    <div
      ref={menuRef}
      style={{ ...drawingContextMenuStyle, left: drawingContextMenu.x, top: drawingContextMenu.y }}
      onMouseDown={(event) => event.stopPropagation()}
    >
      {isOwnDrawing ? (
        <>
          {entry('Properties', () => onOpenProperties(drawingId))}
          {canCreateAlert ? entry('Add alert on drawing', () => onCreateAlert(drawingId)) : null}
          <div style={contextMenuDividerStyle} />
          {entry('Clone', () => onClone(drawingId))}
          {canOrder ? entry('Bring to front', () => onOrder(drawingId, 'front')) : null}
          {canOrder ? entry('Send to back', () => onOrder(drawingId, 'back')) : null}
          <div style={contextMenuDividerStyle} />
          {entry(locked ? 'Unlock' : 'Lock', () => onToggleLock(drawingId))}
          {entry('Hide', () => onHide(drawingId))}
        </>
      ) : null}
      <button
        type="button"
        disabled={locked}
        title={locked ? 'Unlock the drawing before deleting it.' : undefined}
        style={{
          ...contextMenuButtonStyle,
          color: 'var(--red-text)',
          opacity: locked ? 0.45 : 1,
          cursor: locked ? 'not-allowed' : 'pointer',
        }}
        onClick={() => {
          if (!locked) onDelete(drawingId);
        }}
      >
        Delete
      </button>
    </div>
  );
}

/** Where something of this size begins so that it ends inside. What is too large begins at the edge. */
export function placeInside(wanted: number, size: number, room: number): number {
  return Math.max(4, Math.min(wanted, room - size - 4));
}

const drawingContextMenuStyle: CSSProperties = {
  position: 'absolute',
  width: 176,
  display: 'flex',
  flexDirection: 'column',
  padding: 4,
  border: '1px solid var(--border2)',
  borderRadius: 6,
  background: 'var(--bg2)',
  boxShadow: 'var(--shadow-lg)',
  zIndex: 9,
};

const contextMenuDividerStyle: CSSProperties = { height: 1, margin: '3px 6px', background: 'var(--border)' };

const contextMenuButtonStyle: CSSProperties = {
  height: 26,
  border: 'none',
  background: 'transparent',
  color: 'var(--text)',
  textAlign: 'left',
  padding: '0 10px',
  borderRadius: 4,
  cursor: 'pointer',
  fontSize: 12,
};
