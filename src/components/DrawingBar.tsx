import { useLayoutEffect, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from 'react';
import { ToolActionIcon, type ToolActionIconName } from '@/components/DrawingToolIcon';
import { ColorSwatch, LineStyleSelect, LineWidthSelect } from '@/components/common/CompactSettings';
import { getDrawingKindTitle } from '@/engine/DrawingMetadata';
import { ARROW_MARKER_KINDS, DRAWING_LINE_WIDTHS, isAdvancedDrawingStyleKind } from '@/engine/DrawingStyleSchema';
import type { ChartDrawing } from '@/engine/types';
import { canBeOrdered } from '@/features/drawings/drawingList';

const PLACE_KEY = 'eod-chart.drawing-bar.place.v1';

/** Where the middle of the bar is, as a part of the width of the chart, and its top in pixels. */
interface BarPlace {
  across: number;
  top: number;
}

/** Under the title line of the chart. */
const FIRST_PLACE: BarPlace = { across: 0.5, top: 32 };

function readPlace(): BarPlace {
  try {
    const saved = JSON.parse(window.localStorage.getItem(PLACE_KEY) ?? 'null') as Partial<BarPlace> | null;
    return saved && Number.isFinite(saved.across) && Number.isFinite(saved.top)
      ? { across: Number(saved.across), top: Number(saved.top) }
      : FIRST_PLACE;
  } catch {
    return FIRST_PLACE;
  }
}

/** The left and top edge of the bar so that all of it is inside the chart. */
export function fitDrawingBar(
  { across, top }: BarPlace,
  bar: { width: number; height: number },
  chart: { width: number; height: number },
): { left: number; top: number } {
  const inside = (wanted: number, size: number, room: number) => Math.max(4, Math.min(wanted, room - size - 4));
  return {
    left: Math.round(inside(across * chart.width - bar.width / 2, bar.width, chart.width)),
    top: Math.round(inside(top, bar.height, chart.height)),
  };
}

export interface DrawingBarProps {
  drawing: ChartDrawing;
  /** Before a color is tried out: what follows is one step of Undo, until it is called again. */
  onOpenColors: () => void;
  onStyle: (patch: Partial<Pick<ChartDrawing, 'color' | 'lineWidth' | 'lineStyle'>>) => void;
  onOpenProperties: () => void;
  onClone: () => void;
  onOrder: (place: 'front' | 'back') => void;
  onToggleLock: () => void;
  onHide: () => void;
  onDelete: () => void;
}

/** The small bar over the chart with what is done most often to the selected drawing. The grip moves it. */
export function DrawingBar({
  drawing,
  onOpenColors,
  onStyle,
  onOpenProperties,
  onClone,
  onOrder,
  onToggleLock,
  onHide,
  onDelete,
}: DrawingBarProps) {
  const barRef = useRef<HTMLDivElement | null>(null);
  const [place, setPlace] = useState(readPlace);
  const locked = drawing.locked === true;
  const name = getDrawingKindTitle(drawing.kind);
  // A tool with several lines has a color for each. Those are chosen in Drawing Properties.
  const hasOneStyle = !isAdvancedDrawingStyleKind(drawing.kind);
  const hasLine = hasOneStyle && drawing.kind !== 'text';
  const isArrow = ARROW_MARKER_KINDS.includes(drawing.kind);

  // The bar is as wide as its buttons, so only its own size tells where it fits.
  useLayoutEffect(() => {
    const bar = barRef.current;
    const chart = bar?.offsetParent;
    if (!bar || !chart) return undefined;
    const fit = () => {
      // At the left edge it has the whole width of the chart, so that it breaks into two lines only where it must.
      bar.style.left = '4px';
      const { left, top } = fitDrawingBar(
        place,
        { width: bar.offsetWidth, height: bar.offsetHeight },
        { width: chart.clientWidth, height: chart.clientHeight },
      );
      bar.style.left = `${left}px`;
      bar.style.top = `${top}px`;
    };
    fit();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(fit);
    observer.observe(chart);
    return () => observer.disconnect();
  }, [place, drawing.kind]);

  const beginMove = (event: ReactPointerEvent<HTMLElement>) => {
    const bar = barRef.current;
    const chart = bar?.offsetParent;
    if (!bar || !chart) return;
    event.preventDefault();
    const from = { x: event.clientX - bar.offsetLeft, y: event.clientY - bar.offsetTop };
    const at = (move: PointerEvent): BarPlace => ({
      across: (move.clientX - from.x + bar.offsetWidth / 2) / Math.max(1, chart.clientWidth),
      top: move.clientY - from.y,
    });
    const onMove = (move: PointerEvent) => setPlace(at(move));
    const onUp = (move: PointerEvent) => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      const wanted = at(move);
      const kept = { across: Math.max(0, Math.min(1, wanted.across)), top: Math.max(4, Math.min(wanted.top, chart.clientHeight - bar.offsetHeight - 4)) };
      setPlace(kept);
      window.localStorage.setItem(PLACE_KEY, JSON.stringify(kept));
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  const button = (icon: ToolActionIconName, title: string, onClick: () => void, options: { disabled?: boolean; pressed?: boolean; danger?: boolean } = {}) => (
    <button
      type="button"
      className="eod-row-btn"
      title={title}
      aria-label={title}
      aria-pressed={options.pressed}
      disabled={options.disabled}
      style={barButtonStyle(options)}
      // The keys of the chart, such as Delete, go on working after a press here.
      onMouseDown={(event) => event.preventDefault()}
      onClick={onClick}
    >
      <ToolActionIcon name={icon} size={15} />
    </button>
  );

  return (
    <div
      ref={barRef}
      role="toolbar"
      aria-label={`Selected drawing: ${name}`}
      style={barStyle}
      onMouseDown={(event) => event.stopPropagation()}
      onDoubleClick={(event) => event.stopPropagation()}
      onContextMenu={(event) => { event.preventDefault(); event.stopPropagation(); }}
    >
      <span style={gripStyle} title={`${name}. Drag to move this bar`} onPointerDown={beginMove} aria-hidden="true">
        <svg width="6" height="14" viewBox="0 0 6 14" style={{ display: 'block' }}>
          {[2, 7, 12].flatMap((y) => [1.5, 4.5].map((x) => <circle key={`${x} ${y}`} cx={x} cy={y} r="1" fill="currentColor" />))}
        </svg>
      </span>
      {hasOneStyle ? (
        <ColorSwatch value={drawing.color} onChange={(color) => onStyle({ color })} label="Color" allowAlpha={false} disabled={locked} onOpen={onOpenColors} />
      ) : null}
      {hasLine ? (
        <>
          <LineWidthSelect
            value={drawing.lineWidth ?? 1.4}
            widths={DRAWING_LINE_WIDTHS}
            onChange={(lineWidth) => onStyle({ lineWidth })}
            label={isArrow ? 'Size' : 'Width'}
            disabled={locked}
          />
          {isArrow ? null : (
            <LineStyleSelect value={drawing.lineStyle ?? 'solid'} onChange={(lineStyle) => onStyle({ lineStyle })} label="Line type" disabled={locked} />
          )}
        </>
      ) : null}
      {button('properties', 'Properties', onOpenProperties)}
      <span style={dividerStyle} />
      {button('clone', 'Clone', onClone)}
      {canBeOrdered(drawing) ? (
        <>
          {button('front', 'Bring to front', () => onOrder('front'))}
          {button('back', 'Send to back', () => onOrder('back'))}
        </>
      ) : null}
      <span style={dividerStyle} />
      {button(locked ? 'locked' : 'unlocked', locked ? 'Unlock' : 'Lock', onToggleLock, { pressed: locked })}
      {button('shown', 'Hide. It stays in the list of drawings', onHide)}
      {button('clearAll', locked ? 'Unlock the drawing before deleting it' : 'Delete', onDelete, { disabled: locked, danger: true })}
    </div>
  );
}

const barStyle: CSSProperties = {
  position: 'absolute',
  left: 4,
  top: 32,
  minHeight: 28,
  maxWidth: 'calc(100% - 8px)',
  boxSizing: 'border-box',
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  gap: 2,
  padding: '1px 4px 1px 0',
  border: '1px solid var(--border2)',
  borderRadius: 4,
  background: 'var(--bg2)',
  boxShadow: 'var(--shadow-lg)',
  whiteSpace: 'nowrap',
  zIndex: 8,
};

const gripStyle: CSSProperties = {
  alignSelf: 'stretch',
  display: 'flex',
  alignItems: 'center',
  padding: '0 5px',
  color: 'var(--text-dim)',
  cursor: 'move',
  touchAction: 'none',
};

const dividerStyle: CSSProperties = { width: 1, height: 16, background: 'var(--border)', margin: '0 2px' };

function barButtonStyle({ disabled, pressed, danger }: { disabled?: boolean; pressed?: boolean; danger?: boolean }): CSSProperties {
  return {
    width: 24,
    height: 22,
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 0,
    border: 'none',
    borderRadius: 3,
    color: danger ? 'var(--red-text)' : pressed ? 'var(--accent)' : 'var(--text2)',
    opacity: disabled ? 0.4 : 1,
    cursor: disabled ? 'default' : 'pointer',
  };
}
