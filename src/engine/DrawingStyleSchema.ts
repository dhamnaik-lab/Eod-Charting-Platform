import { FIB_ARC_LEVELS, FIB_RADIAL_LEVELS, FIB_TIME_RATIOS, GANN_BOX_LEVELS } from './DrawingAdvancedGeometry';
import {
  FIB_CHANNEL_LEVELS,
  FIB_TIME_EXTENSION_LEVELS,
  FIB_WEDGE_LEVELS,
  PITCHFAN_LEVELS,
  TREND_FIB_EXTENSION_LEVELS,
} from './DrawingD3BGeometry';
import type { FibonacciLevelDefinition } from './DrawingFibonacciContracts';
import { getNormalizedFibonacciSettings } from './DrawingFibonacciMigration';
import { calendarTimeframeFor, timeframeGroup } from './chartTimeframeKind';
import type { ChartDrawing, ChartTimeframe } from './types';
import type {
  DrawingPresentationSettings,
  UnifiedFillPresentationSettings,
  UnifiedLinePresentationSettings,
  UnifiedLineStyle,
  UnifiedSettingsTimeframe,
} from './UnifiedStyleContracts';
import { isVisibleOnTimeframe, normalizeUnitOpacity } from './UnifiedStyleContracts';

export type DrawingKind = ChartDrawing['kind'];
export type DrawingSettingsTab = 'inputs' | 'style' | 'coordinates' | 'visibility';
export const DRAWING_SETTINGS_TABS: ReadonlyArray<{ id: DrawingSettingsTab; label: string }> = [
  { id: 'style', label: 'Style' },
  { id: 'coordinates', label: 'Coordinates' },
  { id: 'visibility', label: 'Visibility' },
];
export const POSITION_DRAWING_SETTINGS_TABS: ReadonlyArray<{ id: DrawingSettingsTab; label: string }> = [
  { id: 'inputs', label: 'Inputs' },
  { id: 'style', label: 'Style' },
  { id: 'visibility', label: 'Visibility' },
];

export type DrawingCoordinateMode = 'horizontal-price' | 'vertical-time' | 'point' | 'two-anchor' | 'multi-anchor';
export type DrawingCoordinateFieldKind = 'time' | 'value' | 'anchor-list';
export interface DrawingCoordinateFieldDefinition {
  id: string;
  label: string;
  kind: DrawingCoordinateFieldKind;
}
export type DrawingStyleSemantic = 'primary' | 'secondary' | 'center' | 'upper' | 'lower' | 'target' | 'entry' | 'stop' | 'level';

export interface DrawingLineSlotDefinition {
  id: string;
  /** The older name of the same line: of a Fibonacci level, by its number. It is read, never written. */
  legacyId?: string;
  label: string;
  semantic?: DrawingStyleSemantic;
  defaultVisible?: boolean;
  defaultLineStyle?: UnifiedLineStyle;
  defaultLineWidth?: number;
  defaultOpacity?: number;
  defaultColor?: string;
}

export interface DrawingFillSlotDefinition {
  id: string;
  /** The older name of the same fill. It is read, never written. */
  legacyId?: string;
  label: string;
  defaultVisible?: boolean;
  defaultOpacity?: number;
  defaultColor?: string;
  /** When true, the renderer may derive band/background colors from adjacent line colors. */
  usesLineColors?: boolean;
}

export interface DrawingStyleSchema {
  kind: DrawingKind;
  lines: readonly DrawingLineSlotDefinition[];
  fills: readonly DrawingFillSlotDefinition[];
  supportsTextStyle: boolean;
  supportsLabelStyle: boolean;
  supportsUseOneColor: boolean;
  coordinateMode: DrawingCoordinateMode;
  supportsTimeframeVisibility: true;
}


const COORDINATE_FIELDS: Record<DrawingCoordinateMode, readonly DrawingCoordinateFieldDefinition[]> = {
  'horizontal-price': [{ id: 'price', label: 'Price / Value', kind: 'value' }],
  'vertical-time': [{ id: 'barIndex', label: 'Date / Time', kind: 'time' }],
  point: [
    { id: 'barIndex', label: 'Date / Time', kind: 'time' },
    { id: 'price', label: 'Price / Value', kind: 'value' },
  ],
  'two-anchor': [
    { id: 'startIndex', label: 'Point 1 Date / Time', kind: 'time' },
    { id: 'startPrice', label: 'Point 1 Price / Value', kind: 'value' },
    { id: 'endIndex', label: 'Point 2 Date / Time', kind: 'time' },
    { id: 'endPrice', label: 'Point 2 Price / Value', kind: 'value' },
  ],
  'multi-anchor': [{ id: 'anchors', label: 'Anchor Points', kind: 'anchor-list' }],
};

const FIB_RETRACEMENT_LEVELS = [
  0, 0.236, 0.382, 0.5, 0.618, 0.786, 1, 1.272, 1.414, 1.618, 2, 2.272, 2.414, 2.618, 3.618, 4.236,
] as const;
const FIB_EXTENSION_LEVELS = [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1, 1.272, 1.618, 2.618] as const;
const FIB_FAN_LEVELS = [0.236, 0.382, 0.5, 0.618, 0.786, 1] as const;
const GANN_FAN_LEVELS = ['1x8', '1x4', '1x3', '1x2', '1x1', '2x1', '3x1', '4x1', '8x1'] as const;

const slot = (
  id: string,
  label: string,
  semantic: DrawingStyleSemantic = 'primary',
  defaults: Pick<DrawingLineSlotDefinition, 'legacyId' | 'defaultVisible' | 'defaultLineStyle' | 'defaultLineWidth' | 'defaultOpacity' | 'defaultColor'> = {},
): DrawingLineSlotDefinition => ({
  id,
  label,
  semantic,
  ...defaults,
});
const fill = (
  id: string,
  label: string,
  defaults: Pick<DrawingFillSlotDefinition, 'legacyId' | 'defaultVisible' | 'defaultOpacity' | 'defaultColor' | 'usesLineColors'> = {},
): DrawingFillSlotDefinition => ({ id, label, ...defaults });
const formatLevel = (value: number): string => (Number.isInteger(value) ? value.toFixed(3) : String(value).replace(/^0\./, '0.'));

const TV_FIB_LEVEL_COLORS = [
  '#787b86',
  '#f23645',
  '#ff9800',
  '#fdd835',
  '#26a69a',
  '#42a5f5',
  '#7e57c2',
  '#ab47bc',
  '#ec407a',
  '#26c6da',
] as const;
const fibLevelColor = (index: number): string => TV_FIB_LEVEL_COLORS[index % TV_FIB_LEVEL_COLORS.length];
const TV_FIB_CIRCLE_LEVEL_COLORS = [
  '#f23645',
  '#ff9800',
  '#089981',
  '#4caf50',
  '#00bcd4',
  '#787b86',
  '#2962ff',
  '#e91e63',
  '#2962ff',
  '#e91e63',
  '#f23645',
] as const;
const fibCircleLevelColor = (index: number): string =>
  TV_FIB_CIRCLE_LEVEL_COLORS[index % TV_FIB_CIRCLE_LEVEL_COLORS.length];
const TV_FIB_ARC_LEVEL_COLORS = [
  '#f23645',
  '#ff9800',
  '#089981',
  '#4caf50',
  '#00bcd4',
  '#787b86',
  '#2962ff',
  '#e91e63',
  '#2962ff',
  '#e91e63',
  '#f23645',
] as const;
const fibArcLevelColor = (index: number): string =>
  TV_FIB_ARC_LEVEL_COLORS[index % TV_FIB_ARC_LEVEL_COLORS.length];
const levelSlots = (
  levels: readonly number[],
  prefix = 'level',
  defaultsForLevel?: (value: number) => Pick<
    DrawingLineSlotDefinition,
    'defaultVisible' | 'defaultLineStyle' | 'defaultLineWidth' | 'defaultOpacity' | 'defaultColor'
  >,
): DrawingLineSlotDefinition[] =>
  levels.map((value, index) =>
    slot(`${prefix}:${value}`, formatLevel(value), 'level', { defaultColor: fibLevelColor(index), ...(defaultsForLevel?.(value) ?? {}) }),
  );

const trendGuideSlot = (label = 'Trend Line', defaultOpacity = 0.42): DrawingLineSlotDefinition =>
  slot('trend', label, 'secondary', { defaultOpacity });

const gannBoxSlots = (): DrawingLineSlotDefinition[] => [
  slot('border', 'Border'),
  slot('grid:0.25', '25.0% Grid', 'level', { defaultOpacity: 0.62 }),
  slot(`grid:${1 / 3}`, '33.3% Grid', 'level', { defaultOpacity: 0.62 }),
  slot('grid:0.5', '50.0% Grid', 'level', { defaultOpacity: 0.62 }),
  slot(`grid:${2 / 3}`, '66.7% Grid', 'level', { defaultOpacity: 0.62 }),
  slot('grid:0.75', '75.0% Grid', 'level', { defaultOpacity: 0.62 }),
  slot('diagonals', 'Diagonals', 'center', { defaultOpacity: 0.8 }),
];

const pitchforkSlots = (): DrawingLineSlotDefinition[] => [
  slot('median', 'Median', 'center'),
  slot('upper', 'Upper', 'upper', { defaultOpacity: 0.9 }),
  slot('lower', 'Lower', 'lower', { defaultOpacity: 0.9 }),
];

const pitchfanSlots = (): DrawingLineSlotDefinition[] =>
  PITCHFAN_LEVELS.map((value) =>
    slot(
      `ray:${value}`,
      value === 0.5 ? '50.0% Median' : `${(value * 100).toFixed(1)}% Ray`,
      'level',
      { defaultOpacity: value === 0.382 || value === 0.5 || value === 0.618 ? 1 : 0.65 },
    ),
  );

const baseSchema = (
  kind: DrawingKind,
  coordinateMode: DrawingCoordinateMode,
  lines: readonly DrawingLineSlotDefinition[] = [slot('primary', 'Line')],
  fills: readonly DrawingFillSlotDefinition[] = [],
  options: Partial<Pick<DrawingStyleSchema, 'supportsTextStyle' | 'supportsLabelStyle' | 'supportsUseOneColor'>> = {},
): DrawingStyleSchema => ({
  kind,
  lines,
  fills,
  supportsTextStyle: options.supportsTextStyle ?? false,
  supportsLabelStyle: options.supportsLabelStyle ?? false,
  supportsUseOneColor: options.supportsUseOneColor ?? lines.length > 1,
  coordinateMode,
  supportsTimeframeVisibility: true,
});

const schemas: Record<DrawingKind, DrawingStyleSchema> = {
  hline: baseSchema('hline', 'horizontal-price'),
  vline: baseSchema('vline', 'vertical-time'),
  text: baseSchema(
    'text',
    'point',
    [slot('border', 'Border', 'primary', { defaultVisible: false, defaultLineWidth: 1 })],
    [fill('background', 'Background', { defaultVisible: false, defaultOpacity: 0.15 })],
    { supportsTextStyle: true, supportsUseOneColor: false },
  ),
  horizontalRay: baseSchema('horizontalRay', 'point'),
  crossLine: baseSchema('crossLine', 'point', [slot('horizontal', 'Horizontal', 'primary'), slot('vertical', 'Vertical', 'secondary')]),
  arrowMarker: baseSchema('arrowMarker', 'point', [slot('outline', 'Border')], [fill('body', 'Fill', { defaultOpacity: 0.22 })]),
  arrowUp: baseSchema('arrowUp', 'point'),
  arrowDown: baseSchema('arrowDown', 'point'),
  flatChannel: baseSchema(
    'flatChannel',
    'multi-anchor',
    [slot('trend', 'Trend Line', 'primary'), slot('flat', 'Flat Line', 'secondary')],
    [fill('channel', 'Channel Fill', { defaultVisible: true, defaultOpacity: 0.08 })],
  ),
  disjointChannel: baseSchema(
    'disjointChannel',
    'multi-anchor',
    [slot('first', 'First Line', 'primary'), slot('second', 'Second Line', 'secondary')],
    [fill('channel', 'Channel Fill', { defaultVisible: true, defaultOpacity: 0.08 })],
  ),
  triangle: baseSchema('triangle', 'multi-anchor', [slot('outline', 'Border')], [fill('body', 'Fill', { defaultOpacity: 0.08 })]),
  rotatedRect: baseSchema('rotatedRect', 'multi-anchor', [slot('outline', 'Border')], [fill('body', 'Fill', { defaultOpacity: 0.08 })]),
  arc: baseSchema('arc', 'multi-anchor'),
  andrewsPitchfork: baseSchema('andrewsPitchfork', 'multi-anchor', pitchforkSlots()),
  schiffPitchfork: baseSchema('schiffPitchfork', 'multi-anchor', pitchforkSlots()),
  modifiedSchiffPitchfork: baseSchema('modifiedSchiffPitchfork', 'multi-anchor', pitchforkSlots()),
  insidePitchfork: baseSchema('insidePitchfork', 'multi-anchor', pitchforkSlots()),
  trendFibExtension: baseSchema(
    'trendFibExtension',
    'multi-anchor',
    [trendGuideSlot('Trend Line', 0.4), ...levelSlots(TREND_FIB_EXTENSION_LEVELS)],
    [fill('background', 'Background', { defaultVisible: false, defaultOpacity: 0.08, usesLineColors: true })],
    { supportsLabelStyle: true },
  ),
  fibChannel: baseSchema(
    'fibChannel',
    'multi-anchor',
    levelSlots(
      FIB_CHANNEL_LEVELS,
      'level',
      (value) => ({ defaultOpacity: value === 0 || value === 0.5 || value === 0.618 || value === 1 ? 1 : 0.65 }),
    ),
    [fill('bands', 'Channel Fill', { defaultVisible: false, defaultOpacity: 0.08 })],
    { supportsLabelStyle: true },
  ),
  fibTimeExtension: baseSchema(
    'fibTimeExtension',
    'multi-anchor',
    [
      trendGuideSlot('Trend Line', 0.4),
      ...levelSlots(
        FIB_TIME_EXTENSION_LEVELS,
        'level',
        (value) => ({ defaultOpacity: value === 0 || value === 0.5 || value === 1 || value === 1.618 ? 1 : 0.6 }),
      ),
    ],
    [fill('background', 'Background', { defaultVisible: false, defaultOpacity: 0.08, usesLineColors: true })],
    { supportsLabelStyle: true },
  ),
  fibWedge: baseSchema(
    'fibWedge',
    'multi-anchor',
    [
      { ...trendGuideSlot('Trend Line', 0.42), legacyId: 'guide' },
      ...levelSlots(
        FIB_WEDGE_LEVELS,
        'level',
        (value) => ({
          defaultVisible: value <= 1,
          defaultOpacity: value === 0.382 || value === 0.5 || value === 0.618 || value === 1 ? 1 : 0.72,
        }),
      ),
    ],
    [fill('background', 'Background', { legacyId: 'wedge', defaultVisible: true, defaultOpacity: 0.08, usesLineColors: true })],
    { supportsLabelStyle: true },
  ),
  pitchfan: baseSchema('pitchfan', 'multi-anchor', pitchfanSlots(), [], { supportsLabelStyle: true }),
  longPosition: baseSchema(
    'longPosition',
    'multi-anchor',
    [
      slot('target', 'Target', 'target', { defaultColor: '#26a69a' }),
      slot('entry', 'Entry', 'entry', { defaultColor: '#2962ff' }),
      slot('stop', 'Stop', 'stop', { defaultColor: '#ef5350' }),
    ],
    [
      fill('reward', 'Target Zone', { defaultVisible: true, defaultOpacity: 0.14, defaultColor: '#26a69a' }),
      fill('risk', 'Stop Zone', { defaultVisible: true, defaultOpacity: 0.14, defaultColor: '#ef5350' }),
    ],
    { supportsLabelStyle: true },
  ),
  shortPosition: baseSchema(
    'shortPosition',
    'multi-anchor',
    [
      slot('target', 'Target', 'target', { defaultColor: '#26a69a' }),
      slot('entry', 'Entry', 'entry', { defaultColor: '#2962ff' }),
      slot('stop', 'Stop', 'stop', { defaultColor: '#ef5350' }),
    ],
    [
      fill('reward', 'Target Zone', { defaultVisible: true, defaultOpacity: 0.14, defaultColor: '#26a69a' }),
      fill('risk', 'Stop Zone', { defaultVisible: true, defaultOpacity: 0.14, defaultColor: '#ef5350' }),
    ],
    { supportsLabelStyle: true },
  ),
  projection: baseSchema(
    'projection',
    'multi-anchor',
    [
      slot('source', 'Measured', 'primary'),
      slot('projection', 'Projection', 'secondary'),
      slot('connectors', 'Connectors', 'secondary', { defaultOpacity: 0.45 }),
    ],
    [fill('zone', 'Fill', { defaultOpacity: 0.08 })],
    { supportsLabelStyle: true },
  ),
  trendline: baseSchema('trendline', 'two-anchor'),
  extendedLine: baseSchema('extendedLine', 'two-anchor'),
  infoLine: baseSchema('infoLine', 'two-anchor', [slot('primary', 'Line')], [], { supportsLabelStyle: true }),
  trendAngle: baseSchema('trendAngle', 'two-anchor', [slot('primary', 'Line')], [], { supportsLabelStyle: true }),
  priceRange: baseSchema('priceRange', 'two-anchor', [slot('primary', 'Lines')], [fill('range', 'Fill', { defaultOpacity: 0.12 })], { supportsLabelStyle: true }),
  dateRange: baseSchema('dateRange', 'two-anchor', [slot('primary', 'Lines')], [fill('range', 'Fill', { defaultOpacity: 0.1 })], { supportsLabelStyle: true }),
  regressionTrend: baseSchema(
    'regressionTrend',
    'two-anchor',
    [
      slot('upper', 'Upper', 'upper', { defaultLineWidth: 1.5 }),
      slot('basis', 'Basis', 'center', { defaultLineStyle: 'solid', defaultLineWidth: 1.5 }),
      slot('lower', 'Lower', 'lower', { defaultLineWidth: 1.5 }),
    ],
    [fill('channel', 'Channel Fill', { defaultVisible: true, defaultOpacity: 0.08 })],
    { supportsLabelStyle: true },
  ),
  fibTimeZone: baseSchema(
    'fibTimeZone',
    'two-anchor',
    [slot('initial', 'Initial Line', 'secondary', { defaultOpacity: 0.4 }), ...levelSlots(FIB_TIME_RATIOS)],
    [fill('background', 'Background', { defaultVisible: false, defaultOpacity: 0.08, usesLineColors: true })],
    { supportsLabelStyle: true },
  ),
  fibCircles: baseSchema(
    'fibCircles',
    'two-anchor',
    [
      slot('trend', 'Trend Line', 'secondary', {
        defaultColor: '#787b86',
        defaultOpacity: 0.82,
      }),
      ...FIB_RADIAL_LEVELS.map((value, index) =>
        slot(`circle:${value}`, formatLevel(value), 'level', { defaultColor: fibCircleLevelColor(index) }),
      ),
    ],
    [fill('background', 'Background', { defaultVisible: true, defaultOpacity: 0.12, usesLineColors: true })],
    { supportsLabelStyle: true },
  ),
  fibSpiral: baseSchema(
    'fibSpiral',
    'two-anchor',
    [slot('spiral', 'Line', 'primary', { defaultLineWidth: 1.4 })],
  ),
  fibArcs: baseSchema(
    'fibArcs',
    'two-anchor',
    [
      slot('trend', 'Trend Line', 'secondary', {
        defaultColor: '#787b86',
        defaultOpacity: 0.82,
      }),
      ...FIB_ARC_LEVELS.map((value, index) =>
        slot(`arc:${value}`, formatLevel(value), 'level', { defaultColor: fibArcLevelColor(index) }),
      ),
    ],
    [fill('background', 'Background', { defaultVisible: true, defaultOpacity: 0.12, usesLineColors: true })],
    { supportsLabelStyle: true },
  ),
  gannBox: baseSchema(
    'gannBox',
    'two-anchor',
    gannBoxSlots(),
    [fill('box', 'Box Fill', { defaultVisible: false, defaultOpacity: 0.08 })],
  ),
  circle: baseSchema('circle', 'two-anchor', [slot('outline', 'Border')], [fill('body', 'Fill', { defaultOpacity: 0.08 })]),
  ellipse: baseSchema('ellipse', 'two-anchor', [slot('outline', 'Border')], [fill('body', 'Fill', { defaultOpacity: 0.08 })]),
  forecast: baseSchema('forecast', 'two-anchor', [slot('primary', 'Lines')], [fill('body', 'Fill', { defaultOpacity: 0.08 })], { supportsLabelStyle: true }),
  ray: baseSchema('ray', 'two-anchor'),
  arrow: baseSchema('arrow', 'two-anchor'),
  rect: baseSchema('rect', 'two-anchor', [slot('outline', 'Border')], [fill('body', 'Fill', { defaultVisible: false, defaultOpacity: 0.12 })]),
  channel: baseSchema(
    'channel',
    'two-anchor',
    [
      slot('base', 'Base', 'lower'),
      slot('center', 'Middle', 'center'),
      slot('offset', 'Parallel', 'upper'),
    ],
    [fill('channel', 'Channel Fill', { defaultVisible: false, defaultOpacity: 0.08 })],
  ),
  fib: baseSchema(
    'fib',
    'two-anchor',
    [trendGuideSlot(), ...levelSlots(FIB_RETRACEMENT_LEVELS)],
    [fill('levels', 'Background', { defaultVisible: true, defaultOpacity: 0.06, usesLineColors: true })],
    { supportsLabelStyle: true },
  ),
  fibExtension: baseSchema(
    'fibExtension',
    'two-anchor',
    [trendGuideSlot(), ...levelSlots(FIB_EXTENSION_LEVELS)],
    [fill('levels', 'Background', { defaultVisible: false, defaultOpacity: 0.06, usesLineColors: true })],
    { supportsLabelStyle: true },
  ),
  fibFan: baseSchema(
    'fibFan',
    'two-anchor',
    [trendGuideSlot(), ...levelSlots(FIB_FAN_LEVELS, 'ray')],
    [],
    { supportsLabelStyle: true },
  ),
  gann: baseSchema(
    'gann',
    'two-anchor',
    [trendGuideSlot(), ...GANN_FAN_LEVELS.map((ratio) => slot(`ray:${ratio}`, ratio, 'level'))],
    [],
    { supportsLabelStyle: true },
  ),
  measure: baseSchema('measure', 'two-anchor', [slot('primary', 'Border')], [fill('range', 'Fill', { defaultOpacity: 0.15, defaultColor: '#4fa7ff' })], { supportsLabelStyle: true }),
  // Only XABCD has labels that follow the font size; the point letters have a fixed size.
  xabcdPattern: baseSchema(
    'xabcdPattern',
    'multi-anchor',
    [slot('outline', 'Pattern Lines', 'primary'), slot('ratios', 'Ratio Labels', 'secondary')],
    [fill('pattern', 'Pattern Fill', { defaultVisible: true, defaultOpacity: 0.12 })],
    { supportsLabelStyle: true },
  ),
  abcdPattern: baseSchema(
    'abcdPattern',
    'multi-anchor',
    [slot('outline', 'Pattern Lines', 'primary')],
  ),
  headAndShouldersPattern: baseSchema(
    'headAndShouldersPattern',
    'multi-anchor',
    [slot('outline', 'Pattern Lines', 'primary'), slot('neckline', 'Neckline', 'secondary')],
    [fill('shoulders', 'Shoulders Fill', { defaultVisible: true, defaultOpacity: 0.10 })],
  ),
  doubleTopBottomPattern: baseSchema(
    'doubleTopBottomPattern',
    'multi-anchor',
    [slot('outline', 'Pattern Lines', 'primary'), slot('neckline', 'Neckline', 'secondary')],
    [fill('pattern', 'Pattern Fill', { defaultVisible: true, defaultOpacity: 0.10 })],
  ),
  tripleTopBottomPattern: baseSchema(
    'tripleTopBottomPattern',
    'multi-anchor',
    [slot('outline', 'Pattern Lines', 'primary'), slot('neckline', 'Neckline', 'secondary')],
    [fill('pattern', 'Pattern Fill', { defaultVisible: true, defaultOpacity: 0.10 })],
  ),
  elliottImpulse: baseSchema(
    'elliottImpulse',
    'multi-anchor',
    [slot('outline', 'Wave Lines', 'primary')],
  ),
  elliottCorrection: baseSchema(
    'elliottCorrection',
    'multi-anchor',
    [slot('outline', 'Wave Lines', 'primary')],
  ),
};

export const ADVANCED_DRAWING_STYLE_KINDS = [
  'regressionTrend',
  'channel',
  'flatChannel',
  'disjointChannel',
  'andrewsPitchfork',
  'schiffPitchfork',
  'modifiedSchiffPitchfork',
  'insidePitchfork',
  'pitchfan',
  'trendFibExtension',
  'fibChannel',
  'fibTimeExtension',
  'fibWedge',
  'fibTimeZone',
  'fibCircles',
  'fibSpiral',
  'fibArcs',
  'gannBox',
  'fib',
  'fibExtension',
  'fibFan',
  'gann',
  'longPosition',
  'shortPosition',
  'xabcdPattern',
  'abcdPattern',
  'headAndShouldersPattern',
  'doubleTopBottomPattern',
  'tripleTopBottomPattern',
  'elliottImpulse',
  'elliottCorrection',
  'crossLine',
  'projection',
] as const satisfies readonly DrawingKind[];

export type AdvancedDrawingStyleKind = (typeof ADVANCED_DRAWING_STYLE_KINDS)[number];

/** They are painted as a solid arrow: a line type means nothing for them. */
export const ARROW_MARKER_KINDS: readonly DrawingKind[] = ['arrowMarker', 'arrowUp', 'arrowDown'];

/** The widths that a line of a drawing can be given. */
export const DRAWING_LINE_WIDTHS = [1, 1.5, 2, 3, 4, 5, 6];

export function isAdvancedDrawingStyleKind(kind: DrawingKind): kind is AdvancedDrawingStyleKind {
  return (ADVANCED_DRAWING_STYLE_KINDS as readonly DrawingKind[]).includes(kind);
}

/** Shapes and ranges: their border can be switched off, as the tool can still be seen by its fill or its label. */
const KINDS_WITH_A_BORDER: readonly DrawingKind[] = [
  'arrowMarker', 'triangle', 'rotatedRect', 'circle', 'ellipse', 'rect', 'priceRange', 'dateRange', 'forecast', 'measure',
];

export function hasDrawingBorder(kind: DrawingKind): boolean {
  return KINDS_WITH_A_BORDER.includes(kind);
}

/**
 * The one line of a simple tool. Its color, width and style are those of the drawing itself; only
 * the opacity, and whether a border is shown, are in its presentation.
 */
export function resolveOwnLine(drawing: ChartDrawing): { visible: boolean; opacity: number } {
  const line = drawing.presentation?.lines?.[getDrawingStyleSchema(drawing.kind).lines[0]?.id ?? ''];
  return {
    visible: !hasDrawingBorder(drawing.kind) || line?.visible !== false,
    opacity: Math.max(normalizeUnitOpacity(line?.opacity, 1), leastLineOpacity(drawing.kind)),
  };
}

/** A tool that is only a line can be made faint, but not lost: it could be clicked where nothing is seen. */
export function leastLineOpacity(kind: DrawingKind): number {
  return hasDrawingBorder(kind) || kind === 'text' ? 0 : 0.05;
}

export function getDrawingStyleSchema(kind: DrawingKind): DrawingStyleSchema {
  return schemas[kind];
}

/** The older name of a level: `level:0.618`, or `circle:`, `arc:` and `ray:` for three of the tools. */
function legacyLevelSlotId(kind: DrawingKind, value: number): string {
  const prefix = kind === 'fibCircles' ? 'circle' : kind === 'fibArcs' ? 'arc' : kind === 'fibFan' ? 'ray' : 'level';
  return `${prefix}:${value}`;
}

function stableFibonacciLevelSlots(
  drawing: ChartDrawing,
  levels: readonly FibonacciLevelDefinition[],
  family: 'level' | 'price' | 'time' = 'level',
): DrawingLineSlotDefinition[] {
  const label = family === 'price' ? 'Price ' : family === 'time' ? 'Time ' : '';
  return levels.map((level) =>
    slot(`${family}:${level.id}`, `${label}${formatLevel(level.value)}`, 'level', {
      defaultVisible: level.enabled !== false,
      ...(family === 'time' ? {} : { legacyId: legacyLevelSlotId(drawing.kind, level.value) }),
    }),
  );
}

/**
 * The style rows of one drawing. A Fibonacci tool has a row for each of its own levels, by the
 * name that the renderer reads. The rows of every other kind, and of the old two-point
 * projection, are those of the kind.
 */
export function getDrawingStyleSchemaForDrawing(drawing: ChartDrawing): DrawingStyleSchema {
  const base = getDrawingStyleSchema(drawing.kind);
  const settings = getNormalizedFibonacciSettings(drawing);
  if (!settings || settings.kind === 'fibExtension') return base;

  const nonLevelLines = base.lines.filter((line) => line.semantic !== 'level');
  if (settings.kind === 'fibFan') {
    return {
      ...base,
      lines: [
        ...nonLevelLines,
        ...stableFibonacciLevelSlots(drawing, settings.priceLevels, 'price'),
        ...stableFibonacciLevelSlots(drawing, settings.timeLevels, 'time'),
      ],
    };
  }

  if ('levels' in settings) {
    return {
      ...base,
      lines: [...nonLevelLines, ...stableFibonacciLevelSlots(drawing, settings.levels)],
    };
  }

  return base;
}

/** The style that the renderer gives a row now. A level that is switched off shows as hidden. */
function resolveStyleRow(drawing: ChartDrawing, row: DrawingLineSlotDefinition): ResolvedDrawingLinePresentation {
  if (row.semantic !== 'level' || row.defaultVisible === undefined) {
    const saved = drawing.presentation?.lines;
    const name = row.legacyId && !saved?.[row.id] && saved?.[row.legacyId] ? row.legacyId : row.id;
    return resolveDrawingLinePresentation(drawing, name, getDrawingLinePresentationDefaults(drawing, row.id));
  }
  const older = row.legacyId && drawing.kind !== 'fibFan'
    ? resolveDrawingLinePresentationForSlot(drawing, row.legacyId)
    : getDrawingLinePresentationDefaults(drawing, row.id);
  const resolved = resolveDrawingLinePresentation(drawing, row.id, older);
  return { ...resolved, visible: row.defaultVisible && resolved.visible };
}

export function getDrawingStyleSchemas(): readonly DrawingStyleSchema[] {
  return Object.values(schemas);
}

export function getDrawingCoordinateFields(kind: DrawingKind): readonly DrawingCoordinateFieldDefinition[] {
  return COORDINATE_FIELDS[getDrawingStyleSchema(kind).coordinateMode];
}

export function getDrawingSettingsTabs(kind: DrawingKind): ReadonlyArray<{ id: DrawingSettingsTab; label: string }> {
  return kind === 'longPosition' || kind === 'shortPosition' ? POSITION_DRAWING_SETTINGS_TABS : DRAWING_SETTINGS_TABS;
}

export type ResolvedDrawingLinePresentation = Required<
  Pick<UnifiedLinePresentationSettings, 'visible' | 'color' | 'lineWidth' | 'lineStyle' | 'opacity'>
>;
export type ResolvedDrawingFillPresentation = Required<
  Pick<UnifiedFillPresentationSettings, 'visible' | 'color' | 'opacity'>
>;

/** The target of a Projection is green above its start and red below it, until it gets a color of its own. */
export function directionColor(drawing: ChartDrawing, slotId: string): string | undefined {
  if (drawing.kind !== 'projection' || (slotId !== 'projection' && slotId !== 'zone')) return undefined;
  const [start, end] = drawing.anchors;
  return start && end && end.price < start.price ? '#ef5350' : '#26a69a';
}

export function getDrawingLinePresentationDefaults(
  drawing: ChartDrawing,
  slotId: string,
): ResolvedDrawingLinePresentation {
  const slotDefinition = getDrawingStyleSchema(drawing.kind).lines.find((slot) => slot.id === slotId);
  return {
    visible: slotDefinition?.defaultVisible !== false,
    color: slotDefinition?.defaultColor ?? directionColor(drawing, slotId) ?? drawing.color,
    lineWidth: drawing.lineWidth ?? slotDefinition?.defaultLineWidth ?? 1.4,
    lineStyle: slotDefinition?.defaultLineStyle ?? drawing.lineStyle ?? 'solid',
    opacity: normalizeUnitOpacity(slotDefinition?.defaultOpacity, 1),
  };
}

export function getDrawingFillPresentationDefaults(
  drawing: ChartDrawing,
  slotId: string,
): ResolvedDrawingFillPresentation {
  const slotDefinition = getDrawingStyleSchema(drawing.kind).fills.find((slot) => slot.id === slotId);
  return {
    visible: slotDefinition?.defaultVisible !== false,
    color: slotDefinition?.defaultColor ?? directionColor(drawing, slotId) ?? drawing.color,
    opacity: normalizeUnitOpacity(slotDefinition?.defaultOpacity, 0.08),
  };
}

export function resolveDrawingLinePresentationForSlot(
  drawing: ChartDrawing,
  slotId: string,
): ResolvedDrawingLinePresentation {
  return resolveDrawingLinePresentation(drawing, slotId, getDrawingLinePresentationDefaults(drawing, slotId));
}

export function resolveDrawingFillPresentationForSlot(
  drawing: ChartDrawing,
  slotId: string,
): ResolvedDrawingFillPresentation {
  return resolveDrawingFillPresentation(drawing, slotId, getDrawingFillPresentationDefaults(drawing, slotId));
}

export function createDrawingPresentationDraft(drawing: ChartDrawing): DrawingPresentationSettings {
  const schema = getDrawingStyleSchemaForDrawing(drawing);
  return {
    ...drawing.presentation,
    // S2.3.1 removes the visible shared-color gate. Persisted shared-color drawings
    // are expanded into their current effective per-line colors when Properties opens.
    useOneColor: false,
    lines: {
      ...drawing.presentation?.lines,
      ...Object.fromEntries(
        schema.lines.map((slotDefinition) => {
          const resolved = resolveStyleRow(drawing, slotDefinition);
          const saved = drawing.presentation?.lines?.[slotDefinition.id];
          const color = drawing.presentation?.useOneColor === true ? resolved.color : saved?.color ?? resolved.color;
          return [slotDefinition.id, { ...resolved, color }];
        }),
      ),
    },
    fills: {
      ...drawing.presentation?.fills,
      ...Object.fromEntries(
        schema.fills.map((slotDefinition) => [
          slotDefinition.id,
          // The renderer takes the older name first, when a drawing has both.
          resolveDrawingFillPresentation(
            drawing,
            slotDefinition.legacyId && drawing.presentation?.fills?.[slotDefinition.legacyId]
              ? slotDefinition.legacyId
              : slotDefinition.id,
            getDrawingFillPresentationDefaults(drawing, slotDefinition.id),
          ),
        ]),
      ),
    },
  };
}

export function resolveDrawingLinePresentation(
  drawing: ChartDrawing,
  slotId: string,
  defaults: Required<Pick<UnifiedLinePresentationSettings, 'visible' | 'color' | 'lineWidth' | 'lineStyle' | 'opacity'>> = {
    visible: true,
    color: drawing.color,
    lineWidth: drawing.lineWidth ?? 1.4,
    lineStyle: drawing.lineStyle ?? 'solid',
    opacity: 1,
  },
): Required<Pick<UnifiedLinePresentationSettings, 'visible' | 'color' | 'lineWidth' | 'lineStyle' | 'opacity'>> {
  const override = drawing.presentation?.lines?.[slotId];
  const sharedColor = drawing.presentation?.useOneColor === true;
  return {
    visible: override?.visible ?? defaults.visible,
    color: sharedColor ? drawing.color : override?.color ?? defaults.color,
    lineWidth: Number.isFinite(override?.lineWidth) && (override?.lineWidth ?? 0) > 0 ? override!.lineWidth! : defaults.lineWidth,
    lineStyle: override?.lineStyle ?? defaults.lineStyle,
    opacity: normalizeUnitOpacity(override?.opacity, defaults.opacity),
  };
}

export function resolveDrawingFillPresentation(
  drawing: ChartDrawing,
  slotId: string,
  defaults: Required<Pick<UnifiedFillPresentationSettings, 'visible' | 'color' | 'opacity'>>,
): Required<Pick<UnifiedFillPresentationSettings, 'visible' | 'color' | 'opacity'>> {
  const override = drawing.presentation?.fills?.[slotId];
  return {
    visible: override?.visible ?? defaults.visible,
    color: override?.color ?? defaults.color,
    opacity: normalizeUnitOpacity(override?.opacity, defaults.opacity),
  };
}

export function isDrawingVisibleOnTimeframe(drawing: ChartDrawing, timeframe: ChartTimeframe): boolean {
  // A drawing has one switch for each group of time frames: ticks, seconds, minutes, hours and
  // ranges, and D, W, M, Q and Y. Several-day charts follow the D switch, several weeks W, several
  // months M. An intraday group that was never set follows D.
  // IEOD-01 I7: a drawing with an anchor at an unknown distance from the bars that are loaded is
  // not drawn: its place on the chart is not known until they are. A horizontal ray that begins
  // before them runs through all of them at its price, wherever it begins.
  if (drawing.offLoadedBars === true && !(drawing.kind === 'horizontalRay' && drawing.barIndex < 0)) return false;
  return isVisibleOnTimeframe(drawing.visibility, calendarTimeframeFor(timeframe), timeframeGroup(timeframe) ?? undefined);
}
