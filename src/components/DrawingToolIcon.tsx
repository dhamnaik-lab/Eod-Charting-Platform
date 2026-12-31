import type { DrawingTool } from '@/engine/types';

// UX-16: one drawn icon for each drawing tool and each button of the tool dock. Most were typed
// characters of 13 px, which differ in size and look on each PC. All are drawn on an 18 × 18 grid.

interface IconShape {
  /** Outline. */
  line?: string;
  /** Solid parts. */
  solid?: string;
  /** The points that are clicked to draw the tool. */
  dots?: ReadonlyArray<readonly [x: number, y: number]>;
}

export const DRAWING_TOOL_ICON_SIZE = 18;

const TOOL_ICONS = {
  cursor: { line: 'M4.5 2l9.5 8.6l-4.3.5l2.5 4.7l-2.1 1.1l-2.5-4.8L4.5 15z' },
  crosshair: { line: 'M9 1v16M1 9h16M9 4.5a4.5 4.5 0 1 0 0 9a4.5 4.5 0 0 0 0-9' },

  trendline: { line: 'M3 15L15 3', dots: [[3, 15], [15, 3]] },
  ray: { line: 'M3 15L17 1', dots: [[3, 15], [9.5, 8.5]] },
  extendedLine: { line: 'M1 17L17 1', dots: [[6, 12], [12, 6]] },
  horizontalRay: { line: 'M3 9h14', dots: [[3, 9]] },
  hline: { line: 'M1 9h16', dots: [[9, 9]] },
  vline: { line: 'M9 1v16', dots: [[9, 9]] },
  crossLine: { line: 'M9 1v16M1 9h16', dots: [[9, 9]] },
  infoLine: { line: 'M2.5 15.5l6.5-6.5M14.5 8v7.5', dots: [[2.5, 15.5], [9, 9], [14.5, 4.2]] },
  trendAngle: { line: 'M2.5 15h13.5M2.5 15L13.5 4M10 15a7.5 7.5 0 0 0-2.2-5.3', dots: [[2.5, 15]] },

  channel: { line: 'M1.5 11L11.5 2.5M6.5 15.5L16.5 7' },
  flatChannel: { line: 'M1.5 3.5h15M1.5 15L16.5 8.5' },
  disjointChannel: { line: 'M1.5 3L16.5 7M1.5 15L16.5 11' },
  regressionTrend: { line: 'M1.5 9L12.5 2M5.5 16L16.5 9M2.8 12.9l2.7-1.7M7.7 9.8l2.7-1.7M12.6 6.7l2.7-1.7' },

  andrewsPitchfork: { line: 'M1.5 9H17M7.5 3.5v11M7.5 3.5H17M7.5 14.5H17' },
  schiffPitchfork: { line: 'M3.5 7L17 11M7.5 2.5v11.4M7.5 2.5L17 5.3M7.5 13.9L17 16.7', dots: [[1.8, 13]] },
  modifiedSchiffPitchfork: { line: 'M3.5 11L17 7M7.5 4.1v11.4M7.5 4.1L17 1.3M7.5 15.5L17 12.7', dots: [[1.8, 5]] },
  insidePitchfork: { line: 'M1.5 9H17M7.5 2.5v13M7.5 5.8H17M7.5 12.2H17' },
  pitchfan: { line: 'M2 9h15M2 9L16.5 2M2 9l14.5 7M10 5.2v7.6' },

  fib: { line: 'M1.5 3h15M1.5 7.5h15M1.5 10.7h15M1.5 15h15', dots: [[4, 15], [14, 3]] },
  fibExtension: { line: 'M2.5 15.5L8.5 9M8.5 9h8M8.5 5.8h8M8.5 2.5h8', dots: [[2.5, 15.5], [8.5, 9]] },
  trendFibExtension: { line: 'M2.5 15.5L6 6.5L9.5 12.5M9.5 12.5h7M9.5 8h7M9.5 3.5h7', dots: [[2.5, 15.5], [6, 6.5], [9.5, 12.5]] },
  fibChannel: { line: 'M1.5 8.5L10 1.5M1.5 12.5L15 1.5M4 16.5L16.5 6.3' },
  fibTimeZone: { line: 'M2 2v14M4.7 2v14M9 2v14M16 2v14' },
  fibTimeExtension: { line: 'M1.8 6L4.8 13L8 6M8 2v14M11.5 2v14M16.2 2v14', dots: [[1.8, 6], [4.8, 13]] },
  fibCircles: { line: 'M9 6.8a2.2 2.2 0 1 0 0 4.4a2.2 2.2 0 0 0 0-4.4M9 4.2a4.8 4.8 0 1 0 0 9.6a4.8 4.8 0 0 0 0-9.6M9 1.5a7.5 7.5 0 1 0 0 15a7.5 7.5 0 0 0 0-15' },
  fibSpiral: { line: 'M8.5 9.5a1.6 1.6 0 0 1 3.2 0a3.2 3.2 0 0 1-6.4 0a5.2 5.2 0 0 1 10.4 0a7 7 0 0 1-7 7' },
  fibArcs: { line: 'M1 14.5h16M6.4 14.5a2.6 2.6 0 0 1 5.2 0M4 14.5a5 5 0 0 1 10 0M1.5 14.5a7.5 7.5 0 0 1 15 0' },
  fibWedge: { line: 'M1.5 9L15.8 1.9M1.5 9l14.3 7.1M6.9 6.3a6 6 0 0 1 0 5.4M10.9 4.3a10.5 10.5 0 0 1 0 9.4M14.9 2.3a15 15 0 0 1 0 13.4' },
  fibFan: { line: 'M2 16L16 2M2 16l14.5-8.5M2 16l14.5-4.2M2 16h15' },
  gann: { line: 'M2 16V1.5M2 16L8.8 2M2 16L16 2M2 16l14-6.8M2 16h14.5' },
  gannBox: { line: 'M2 2h14v14H2zM2 9h14M9 2v14M2 16L16 2' },

  rect: { line: 'M2.5 4.5h13v9h-13z', dots: [[2.5, 4.5], [15.5, 13.5]] },
  rotatedRect: { line: 'M2.2 9.6l10-6.4l3.6 5.6l-10 6.4z' },
  circle: { line: 'M9 2a7 7 0 1 0 0 14a7 7 0 0 0 0-14', dots: [[9, 9]] },
  ellipse: { line: 'M1.5 9a7.5 4.8 0 1 0 15 0a7.5 4.8 0 1 0-15 0' },
  triangle: { line: 'M9 3l7 12H2z', dots: [[9, 3], [16, 15], [2, 15]] },
  arc: { line: 'M2.5 13a6.7 6.7 0 0 1 13 0', dots: [[2.5, 13], [15.5, 13]] },

  xabcdPattern: { line: 'M1.5 15L5.5 3L9 11L13 5.5L16.5 15M1.5 15L9 11L16.5 15' },
  abcdPattern: { line: 'M2 15L6.5 4.5L11 12L16 3', dots: [[2, 15], [6.5, 4.5], [11, 12], [16, 3]] },
  elliottImpulse: { line: 'M1.5 16.5L4.5 11l2 3L11 5l2 3.5L16.5 1.5' },
  elliottCorrection: { line: 'M1.5 3L7 12L11 6.5L16.5 16' },

  measure: { line: 'M1.8 12.5L12.5 1.8l3.7 3.7L5.5 16.2zM4.8 9.5l1.9 1.9M7.4 6.9l1.9 1.9M10 4.3l1.9 1.9' },
  priceRange: { line: 'M2.5 2h13M2.5 16h13M9 4.5v9M6.5 7L9 4.5L11.5 7M6.5 11L9 13.5l2.5-2.5' },
  dateRange: { line: 'M2 2.5v13M16 2.5v13M4.5 9h9M7 6.5L4.5 9L7 11.5M11 6.5L13.5 9L11 11.5' },
  forecast: { line: 'M1.5 13l4-4.5l3 3l1.4-1.6M11.4 8.2l1.4-1.6M12 3h4v4M14.4 4.6L16 3' },
  projection: { line: 'M2 14.5L6.5 4.5L10 14M11 11.8l1-2.2M13 7.4l1-2.2M15 3l.5-1.1', dots: [[2, 14.5], [6.5, 4.5], [10, 14]] },

  longPosition: { line: 'M2.5 2h13v9h-13zM2.5 11h13v5h-13zM9 8.5v-4M7 6.3l2-2l2 2' },
  shortPosition: { line: 'M2.5 2h13v5h-13zM2.5 7h13v9h-13zM9 9.5v4M7 11.7l2 2l2-2' },

  arrow: { line: 'M3 15L15 3M8 3h7v7' },
  arrowMarker: { line: 'M9 1.8l6 6.5h-3.3v7.9H6.3V8.3H3z' },
  arrowUp: { solid: 'M9 3l7 12H2z' },
  arrowDown: { solid: 'M9 15L2 3h14z' },

  text: { line: 'M3 5V3h12v2M9 3v12M6.5 15h5' },
} as const satisfies Partial<Record<DrawingTool, IconShape>>;

const ACTION_ICONS = {
  properties: { line: 'M2 5.5h6M12.5 5.5H16M10.2 3.3a2.2 2.2 0 1 0 0 4.4a2.2 2.2 0 0 0 0-4.4M2 12.5h3.5M10 12.5h6M7.8 10.3a2.2 2.2 0 1 0 0 4.4a2.2 2.2 0 0 0 0-4.4' },
  deselect: { line: 'M4 4l10 10M14 4L4 14' },
  deleteSelected: { line: 'M6.5 3.5H16v11H6.5L1.8 9zM9 6.8l4.3 4.4M13.3 6.8L9 11.2' },
  undo: { line: 'M6 3L2.5 6.5L6 10M2.5 6.5h8a4.5 4.5 0 0 1 0 9H6' },
  redo: { line: 'M12 3l3.5 3.5L12 10M15.5 6.5h-8a4.5 4.5 0 0 0 0 9H12' },
  clearAll: { line: 'M2.5 4.8h13M6.5 4.8V2.5h5v2.3M4 4.8l.9 11h8.2l.9-11M7.3 7.8v5M10.7 7.8v5' },
  list: { line: 'M6.5 4h9.5M6.5 9h9.5M6.5 14h9.5', dots: [[2.8, 4], [2.8, 9], [2.8, 14]] },
  shown: { line: 'M1.5 9C3.3 5.7 5.9 4 9 4s5.7 1.7 7.5 5c-1.8 3.3-4.4 5-7.5 5S3.3 12.3 1.5 9zM9 6.7a2.3 2.3 0 1 0 0 4.6a2.3 2.3 0 0 0 0-4.6' },
  hidden: { line: 'M1.5 9C3.3 5.7 5.9 4 9 4s5.7 1.7 7.5 5c-1.8 3.3-4.4 5-7.5 5S3.3 12.3 1.5 9zM3.2 15.2L14.8 2.8' },
  locked: { line: 'M3.5 8h11v7.5h-11zM5.8 8V5.6a3.2 3.2 0 0 1 6.4 0V8' },
  unlocked: { line: 'M3.5 8h11v7.5h-11zM5.8 8V5.6a3.2 3.2 0 0 1 6.2-1' },
  lockAll: { line: 'M6.5 9.5h9v6.5h-9zM8.5 9.5V7.6a2.5 2.5 0 0 1 5 0v1.9M2 12V4.5L10.5 2' },
  keepDrawing: { line: 'M2.5 15.5l.8-3.4L11 4.4l2.6 2.6l-7.7 7.7zM9.6 5.8l2.6 2.6M10 15.5h6M13 1.5h3.5V5' },
  clone: { line: 'M6 6h9.5v9.5H6zM12 6V2.5H2.5V12H6' },
  front: { line: 'M9 11.5V2.5M5.5 6L9 2.5L12.5 6M2.5 15.5h13' },
  back: { line: 'M9 6.5v9M5.5 12L9 15.5l3.5-3.5M2.5 2.5h13' },
  resetPanes: { line: 'M2.5 2.5h13v13h-13zM2.5 7h13M2.5 11.2h13' },
} as const satisfies Record<string, IconShape>;

export type DrawnToolId = keyof typeof TOOL_ICONS;
export type ToolActionIconName = keyof typeof ACTION_ICONS;

/** For the test that each tool of the dock has an icon of its own. */
export function drawingToolIconShape(tool: DrawingTool): IconShape | null {
  return (TOOL_ICONS as Partial<Record<DrawingTool, IconShape>>)[tool] ?? null;
}

function Shape({ shape, name, size = DRAWING_TOOL_ICON_SIZE }: { shape: IconShape; name: string; size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 18 18"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      data-tool-icon={name}
      style={{ display: 'block', flexShrink: 0 }}
    >
      {shape.line ? <path d={shape.line} /> : null}
      {shape.solid ? <path d={shape.solid} fill="currentColor" /> : null}
      {shape.dots?.map(([x, y]) => <circle key={`${x} ${y}`} cx={x} cy={y} r={1.5} fill="currentColor" stroke="none" />)}
    </svg>
  );
}

export function DrawingToolIcon({ tool, size }: { tool: DrawingTool; size?: number }) {
  const shape = drawingToolIconShape(tool);
  return shape ? <Shape shape={shape} name={tool} size={size} /> : null;
}

export function ToolActionIcon({ name, size }: { name: ToolActionIconName; size?: number }) {
  return <Shape shape={ACTION_ICONS[name]} name={name} size={size} />;
}
