import { useRef, type CSSProperties } from 'react';
import {
  ColorSwatch,
  compactButtonStyle,
  compactLineStyle,
  LineStyleSelect,
  LineWidthSelect,
  OpacityInput,
  TypedNumberInput,
} from '@/components/common/CompactSettings';
import type { DrawingPropertiesState } from '@/components/ChartDrawingPropertiesDialog';
import { FIBONACCI_MAX_LEVEL_ROWS, createFibonacciLevelId } from '@/engine/DrawingFibonacciContracts';
import { resolveDrawingLinePresentationForSlot } from '@/engine/DrawingStyleSchema';
import type { ChartDrawing } from '@/engine/types';
import type { UnifiedLinePresentationSettings } from '@/engine/UnifiedStyleContracts';
import { fibonacciLevelName, type FibonacciLevelRow } from '@/features/drawings/drawingPropertiesForm';

const COMMON_LEVELS = [0.5, 0.618, 0.382, 0.236, 0.786, 0.65, 0.886, 1, 1.272, 1.618, 2, 2.618, 3.618, 4.236, 4.618];
const COLORS = ['#f23645', '#ff9800', '#089981', '#00bcd4', '#2962ff', '#7e57c2', '#e91e63', '#787b86'];

/** A radius or a distance from a point cannot be below 0. */
const isGoodLevel = (kind: ChartDrawing['kind'], value: number): boolean =>
  Math.abs(value) <= 1_000 && (value >= 0 || !['fibCircles', 'fibArcs', 'fibWedge', 'fibFan'].includes(kind));

/** The levels of a Fibonacci tool, one in a line: its number, how its line is drawn, and a cross that takes it away. */
export function FibonacciLevelEditor({ drawing, levels, lineWidths, updateLine, update }: {
  /** The drawing with the style that the window shows. */
  drawing: ChartDrawing;
  levels: readonly FibonacciLevelRow[];
  lineWidths: readonly number[];
  updateLine: (name: string, patch: Partial<UnifiedLinePresentationSettings>) => void;
  update: (change: (state: DrawingPropertiesState) => Partial<DrawingPropertiesState>) => void;
}) {
  const addedId = useRef<string | null>(null);

  const setValue = (row: FibonacciLevelRow, value: number) => update((state) => ({
    fibLevels: state.fibLevels.map((level) => (level.id === row.id && level.family === row.family ? { ...level, value } : level)),
  }));
  const remove = (row: FibonacciLevelRow) => update((state) => {
    const { [fibonacciLevelName(row)]: _gone, ...lines } = state.presentation.lines ?? {};
    return {
      fibLevels: state.fibLevels.filter((level) => level.id !== row.id || level.family !== row.family),
      presentation: { ...state.presentation, lines },
    };
  });
  const add = (family: FibonacciLevelRow['family']) => update((state) => {
    const taken = state.fibLevels.filter((level) => level.family === family);
    const value = COMMON_LEVELS.find((level) => !taken.some((row) => row.value === level))
      ?? Math.ceil(Math.max(...taken.map((row) => row.value))) + 1;
    const row = { family, id: createFibonacciLevelId(), value };
    addedId.current = row.id;
    const line = { visible: true, color: COLORS[taken.length % COLORS.length], lineWidth: Number(state.lineWidth), lineStyle: state.lineStyle, opacity: 1 };
    return {
      fibLevels: [...state.fibLevels, row],
      presentation: { ...state.presentation, useOneColor: false, lines: { ...state.presentation.lines, [fibonacciLevelName(row)]: line } },
    };
  });

  const families = drawing.kind === 'fibFan' ? (['price', 'time'] as const) : (['level'] as const);
  return (
    <>
      {families.map((family) => {
        const rows = levels.filter((level) => level.family === family);
        const title = family === 'price' ? 'Price level' : family === 'time' ? 'Time level' : 'Level';
        return (
          <div key={family} role="group" aria-label={`${title}s`} style={listStyle}>
            {family === 'level' ? null : <span style={headingStyle}>{title}s</span>}
            {rows.map((row) => {
              const name = fibonacciLevelName(row);
              const line = resolveDrawingLinePresentationForSlot(drawing, name);
              const label = `${title} ${row.value}`;
              return (
                <div key={row.id} style={compactLineStyle}>
                  <input
                    type="checkbox"
                    checked={line.visible}
                    aria-label={`Show ${label.toLowerCase()}`}
                    title={`Show ${label.toLowerCase()}`}
                    onChange={(event) => updateLine(name, { visible: event.target.checked })}
                    style={tickStyle}
                  />
                  <TypedNumberInput
                    value={row.value}
                    step="any"
                    grow
                    accept={(value) => isGoodLevel(drawing.kind, value)}
                    label={`${title} value`}
                    focusFirst={row.id === addedId.current}
                    onChange={(value) => setValue(row, value)}
                  />
                  <ColorSwatch value={line.color} onChange={(color) => updateLine(name, { color })} label={`Choose ${label} color`} allowAlpha={false} />
                  <LineWidthSelect value={line.lineWidth} widths={lineWidths} onChange={(lineWidth) => updateLine(name, { lineWidth })} label={`${label} width`} />
                  <LineStyleSelect value={line.lineStyle} onChange={(lineStyle) => updateLine(name, { lineStyle })} label={`${label} style`} />
                  <OpacityInput short value={line.opacity} onChange={(opacity) => updateLine(name, { opacity })} label={`${label} opacity percent`} />
                  <button
                    type="button"
                    disabled={rows.length < 2}
                    style={{ ...removeStyle, opacity: rows.length < 2 ? 0.35 : 1 }}
                    aria-label={`Remove ${label.toLowerCase()}`}
                    title={rows.length < 2 ? 'A tool keeps at least one level' : `Remove ${label.toLowerCase()}`}
                    onClick={() => remove(row)}
                  >
                    ✕
                  </button>
                </div>
              );
            })}
            <button
              type="button"
              disabled={rows.length >= FIBONACCI_MAX_LEVEL_ROWS}
              title={rows.length >= FIBONACCI_MAX_LEVEL_ROWS ? `A tool has at most ${FIBONACCI_MAX_LEVEL_ROWS} levels` : undefined}
              style={{ ...compactButtonStyle, alignSelf: 'flex-start' }}
              onClick={() => add(family)}
            >
              + Add {title.toLowerCase()}
            </button>
          </div>
        );
      })}
    </>
  );
}

const listStyle: CSSProperties = { display: 'flex', flexDirection: 'column', gap: 4 };
const headingStyle: CSSProperties = { color: 'var(--text-dim)', fontSize: 11 };
const tickStyle: CSSProperties = { width: 14, height: 14, margin: 0, flex: 'none' };
const removeStyle: CSSProperties = {
  width: 16,
  height: 24,
  padding: 0,
  border: 'none',
  background: 'transparent',
  color: 'var(--text-dim)',
  fontSize: 11,
  cursor: 'pointer',
  flex: 'none',
};
