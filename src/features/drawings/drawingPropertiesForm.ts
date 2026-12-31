import type { DrawingPropertiesState } from '@/components/ChartDrawingPropertiesDialog';
import { isIntradayBarSeries } from '@/engine/drawingAnchorBars';
import {
  drawingSupportsExtension,
  drawingSupportsLabelPosition,
  drawingSupportsLabelVisibility,
  getDrawingLabelPosition,
  getEffectiveDrawingExtendRight,
} from '@/engine/DrawingCapabilities';
import { calculatePositionMetrics, hasLevelsOnTheirSides, normalizePositionAnchors, type PositionDrawingKind, type PositionSizing } from '@/engine/DrawingD3CGeometry';
import { resolveFibonacciOptions } from '@/engine/DrawingF1BRuntime';
import type { FibonacciLevelDefinition, FibonacciToolSettings } from '@/engine/DrawingFibonacciContracts';
import { getNormalizedFibonacciSettings, normalizeFibonacciDrawing } from '@/engine/DrawingFibonacciMigration';
import {
  createDrawingPresentationDraft,
  directionColor,
  getDrawingStyleSchemaForDrawing,
  isAdvancedDrawingStyleKind,
} from '@/engine/DrawingStyleSchema';
import { hasOwnScaleTag } from '@/engine/drawingScaleTags';
import { newDrawingStyle } from '@/engine/newDrawingStyle';
import type { ChartDrawing, DrawingAnchor, OHLCBar } from '@/engine/types';
import { timeOfBarIndex, type BarCalendar } from '@/engine/barTimes';
import { applyAnchorCoordinates, typedBarIndex, typedRenkoAnchor } from '@/features/charts/drawingTimeframeAnchorService';
import { extractTemplateStyle, getDefaultDrawingTemplate } from './drawingTemplates';

/**
 * True on the chart whose drawing is open in Drawing Properties. Each chart of a tab sees the
 * request, and a chart that did not have the drawing used to close the window for all of them.
 */
export function isDrawingPropertiesOfChart(
  open: { drawingPropertiesDrawingId: string | null; drawingPropertiesTabId: string | null },
  chartTabId: string | null | undefined,
  activeChartTabId: string,
): boolean {
  return open.drawingPropertiesDrawingId !== null
    && (open.drawingPropertiesTabId ?? activeChartTabId) === (chartTabId ?? activeChartTabId);
}

/** A level of a Fibonacci tool in the window. Its color and whether it is shown are in the presentation, by its name. */
export interface FibonacciLevelRow {
  family: 'level' | 'price' | 'time';
  id: string;
  value: number;
}

export const fibonacciLevelName = (level: Pick<FibonacciLevelRow, 'family' | 'id'>): string => `${level.family}:${level.id}`;

/** The levels that can be edited. Those of the old two-point projection are fixed. */
function levelRowsOf(settings: FibonacciToolSettings | null): FibonacciLevelRow[] {
  const rows = (levels: readonly FibonacciLevelDefinition[], family: FibonacciLevelRow['family']) =>
    levels.map(({ id, value }) => ({ family, id, value }));
  if (settings?.kind === 'fibFan') return [...rows(settings.priceLevels, 'price'), ...rows(settings.timeLevels, 'time')];
  return settings && settings.kind !== 'fibExtension' && 'levels' in settings ? rows(settings.levels, 'level') : [];
}

/** How many to trade, as it is typed in the window. */
export interface PositionSizingFields {
  account: string;
  risk: string;
  riskUnit: 'percent' | 'amount';
  lot: string;
  quantity: string;
}

const sizingFieldsOf = (sizing: PositionSizing = {}): PositionSizingFields => ({
  account: String(sizing.accountSize ?? ''),
  risk: String(sizing.risk ?? ''),
  riskUnit: sizing.riskUnit ?? 'percent',
  lot: String(sizing.lotSize ?? ''),
  quantity: String(sizing.quantity ?? ''),
});

/** The typed size of a position. An empty field has no value. Null when one of them is no number above 0. */
export function readPositionSizing({ account, risk, riskUnit, lot, quantity }: PositionSizingFields): PositionSizing | null {
  const read = (value: string) => (value.trim() === '' ? undefined : Number(value));
  const typed = { accountSize: read(account), risk: read(risk), lotSize: read(lot), quantity: read(quantity) };
  if (Object.values(typed).some((value) => value !== undefined && !(value > 0 && Number.isFinite(value)))) return null;
  return Object.fromEntries(
    Object.entries({ ...typed, riskUnit: typed.risk === undefined ? undefined : riskUnit }).filter(([, value]) => value !== undefined),
  );
}

export const isPositionKind = (kind: ChartDrawing['kind']): kind is PositionDrawingKind => kind === 'longPosition' || kind === 'shortPosition';

/** What Drawing Properties shows for this drawing. */
export function createDrawingPropertiesState(drawing: ChartDrawing): DrawingPropertiesState {
  const normalizedDrawing = normalizeFibonacciDrawing(drawing);
  const normalizedPositionAnchors =
    normalizedDrawing.kind === 'longPosition' || normalizedDrawing.kind === 'shortPosition'
      ? normalizePositionAnchors(normalizedDrawing.kind, normalizedDrawing.anchors)
      : null;
  const normalizedFibonacciSettings = getNormalizedFibonacciSettings(normalizedDrawing);
  const fibonacciOptions = resolveFibonacciOptions(normalizedDrawing);
  const fibArcSettings = normalizedFibonacciSettings?.kind === 'fibArcs' ? normalizedFibonacciSettings : null;
  const fibWedgeSettings = normalizedFibonacciSettings?.kind === 'fibWedge' ? normalizedFibonacciSettings : null;
  const fibSpiralSettings = normalizedFibonacciSettings?.kind === 'fibSpiral' ? normalizedFibonacciSettings : null;
  const fibFanSettings = normalizedFibonacciSettings?.kind === 'fibFan' ? normalizedFibonacciSettings : null;

  return {
    drawingId: normalizedDrawing.id,
    color: normalizedDrawing.color,
    lineWidth: String(normalizedDrawing.lineWidth ?? 1.4),
    lineStyle: normalizedDrawing.lineStyle ?? 'solid',
    locked: Boolean(normalizedDrawing.locked),
    extendLeft: drawingSupportsExtension(normalizedDrawing.kind) ? Boolean(normalizedDrawing.extendLeft) : false,
    extendRight: drawingSupportsExtension(normalizedDrawing.kind) ? getEffectiveDrawingExtendRight(normalizedDrawing) : false,
    showLabel: drawingSupportsLabelVisibility(normalizedDrawing.kind) ? normalizedDrawing.showLabel !== false : false,
    labelPosition: drawingSupportsLabelPosition(normalizedDrawing.kind) ? getDrawingLabelPosition(normalizedDrawing) : 'left',
    scaleTag: hasOwnScaleTag(normalizedDrawing.kind) ? normalizedDrawing.scaleTag !== false : false,
    price: 'price' in normalizedDrawing ? String(normalizedDrawing.price) : '',
    barIndex: 'barIndex' in normalizedDrawing ? String(normalizedDrawing.barIndex) : '',
    startIndex: 'startIndex' in normalizedDrawing ? String(normalizedDrawing.startIndex) : '',
    endIndex: 'endIndex' in normalizedDrawing ? String(normalizedDrawing.endIndex) : '',
    startPrice: 'startPrice' in normalizedDrawing ? String(normalizedDrawing.startPrice) : '',
    endPrice: 'endPrice' in normalizedDrawing ? String(normalizedDrawing.endPrice) : '',
    anchorCoordinates: 'anchors' in normalizedDrawing
      ? normalizedDrawing.anchors.map((anchor) => ({ barIndex: String(anchor.barIndex), price: String(anchor.price) }))
      : [],
    offset: 'offset' in normalizedDrawing ? String(normalizedDrawing.offset) : '',
    text: normalizedDrawing.kind === 'text' ? normalizedDrawing.text : '',
    fontSize: normalizedDrawing.kind === 'text' ? String(normalizedDrawing.fontSize ?? 13) : '13',
    fontFamily: normalizedDrawing.kind === 'text' ? normalizedDrawing.fontFamily ?? 'sans' : 'sans',
    bold: normalizedDrawing.kind === 'text' ? Boolean(normalizedDrawing.bold) : false,
    italic: normalizedDrawing.kind === 'text' ? Boolean(normalizedDrawing.italic) : false,
    textAlign: normalizedDrawing.kind === 'text' ? normalizedDrawing.textAlign ?? 'left' : 'left',
    boxWidth: normalizedDrawing.kind === 'text' ? String(normalizedDrawing.width ?? 180) : '180',
    boxHeight: normalizedDrawing.kind === 'text' ? String(normalizedDrawing.height ?? 32) : '32',
    presentation: isAdvancedDrawingStyleKind(normalizedDrawing.kind)
      ? createDrawingPresentationDraft(normalizedDrawing)
      : normalizedDrawing.presentation ?? {},
    visibility: normalizedDrawing.visibility ?? {},
    positionEntry: normalizedPositionAnchors ? String(normalizedPositionAnchors[0]?.price ?? '') : '',
    positionTarget: normalizedPositionAnchors ? String(normalizedPositionAnchors[1]?.price ?? '') : '',
    positionStop: normalizedPositionAnchors ? String(normalizedPositionAnchors[2]?.price ?? '') : '',
    positionSizing: sizingFieldsOf(normalizedDrawing.toolSettings?.position),
    fibLevels: levelRowsOf(normalizedFibonacciSettings),
    fibCoefficientFormat: fibonacciOptions.coefficientFormat,
    fibReverse: fibonacciOptions.reverse,
    fibShowPrices: fibonacciOptions.showPrices,
    fibLogLevels: fibonacciOptions.logScaleLevels,
    fibArcFullCircles: fibArcSettings?.fullCircles === true,
    fibArcCoefficientFormat: fibArcSettings?.coefficientFormat === 'percent' ? 'percent' : 'coefficient',
    fibArcLabelSides: {
      left: fibArcSettings?.labelSides?.left === true,
      right: fibArcSettings?.labelSides?.right === true,
      top: fibArcSettings?.labelSides?.top !== false,
      bottom: fibArcSettings?.labelSides?.bottom === true,
    },
    fibWedgeCoefficientFormat: fibWedgeSettings?.coefficientFormat === 'percent' ? 'percent' : 'coefficient',
    fibSpiralCounterclockwise: fibSpiralSettings?.counterclockwise === true,
    fibFanCoefficientFormat: fibFanSettings?.coefficientFormat === 'percent' ? 'percent' : 'coefficient',
    fibFanReverse: fibFanSettings?.reverse === true,
    fibFanShowBackground: fibFanSettings?.showBackground !== false,
    fibFanShowGrid: fibFanSettings?.showGrid !== false,
    fibFanPriceLabelSides: {
      left: fibFanSettings?.priceLabelSides?.left !== false,
      right: fibFanSettings?.priceLabelSides?.right !== false,
    },
    fibFanTimeLabelSides: {
      top: fibFanSettings?.timeLabelSides?.top !== false,
      bottom: fibFanSettings?.timeLabelSides?.bottom !== false,
    },
  };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const isSame = (left: unknown, right: unknown): boolean => JSON.stringify(left) === JSON.stringify(right);

function mergeEdits(opened: unknown, edited: unknown, latest: unknown): unknown {
  if (isPlainObject(edited) && isPlainObject(latest)) {
    const before = isPlainObject(opened) ? opened : {};
    const merged: Record<string, unknown> = {};
    for (const key of new Set([...Object.keys(latest), ...Object.keys(edited)])) {
      // A key that only the user's copy has was either added by the user or removed from the drawing since.
      if (!(key in latest) && key in before && isSame(before[key], edited[key])) continue;
      // One that only the drawing has was taken out by the user, as with "Reset to default", or is new.
      if (!(key in edited) && key in before && isSame(before[key], latest[key])) continue;
      merged[key] = key in edited ? mergeEdits(before[key], edited[key], latest[key]) : latest[key];
    }
    return merged;
  }
  if (Array.isArray(edited) && Array.isArray(latest) && edited.length === latest.length) {
    const before = Array.isArray(opened) ? opened : [];
    return latest.map((item, index) => mergeEdits(before[index], edited[index], item));
  }
  return isSame(edited, opened) ? latest : edited;
}

/**
 * What a drag changes, without the edits that Drawing Properties only shows. While the window is
 * open the chart draws `previewed`, the stored drawing with the open edits, so a drag gives those
 * edits back as well. They are saved with OK, not with a drag.
 */
export function withoutPreviewEdits<T>(stored: T, previewed: T, moved: T): T {
  if (isPlainObject(stored) && isPlainObject(previewed) && isPlainObject(moved)) {
    const kept: Record<string, unknown> = {};
    for (const key of new Set([...Object.keys(moved), ...Object.keys(stored)])) {
      const value = withoutPreviewEdits<unknown>(stored[key], previewed[key], moved[key]);
      if (value !== undefined || (key in stored && key in moved)) kept[key] = value;
    }
    return kept as T;
  }
  if (Array.isArray(stored) && Array.isArray(previewed) && Array.isArray(moved)
    && stored.length === moved.length && previewed.length === moved.length) {
    return moved.map((item, index) => withoutPreviewEdits(stored[index], previewed[index], item)) as T;
  }
  return !isSame(stored, previewed) && isSame(moved, previewed) ? stored : moved;
}

/**
 * A dragged drawing as it is saved while the window is open. A level of a position that was dragged against an
 * entry that is only typed yet can lie on the wrong side of the saved one: then all three are saved as they are seen.
 */
export function savedAfterDrag(stored: ChartDrawing, previewed: ChartDrawing, moved: ChartDrawing): ChartDrawing {
  const saved = withoutPreviewEdits(stored, previewed, moved);
  const isWrong = isPositionKind(saved.kind) && 'anchors' in saved && !hasLevelsOnTheirSides(saved.kind, saved.anchors);
  return isWrong && 'anchors' in moved ? ({ ...saved, anchors: moved.anchors } as ChartDrawing) : saved;
}

/** The fields of the window that say where the drawing is. */
const PLACE_FIELDS = [
  'price', 'barIndex', 'startIndex', 'endIndex', 'startPrice', 'endPrice', 'anchorCoordinates', 'offset',
  'positionEntry', 'positionTarget', 'positionStop',
] as const satisfies ReadonlyArray<keyof DrawingPropertiesState>;

const placeFieldsOf = (state: DrawingPropertiesState): Partial<DrawingPropertiesState> =>
  Object.fromEntries(PLACE_FIELDS.map((field) => [field, state[field]]));

/**
 * What the chart draws while the window is open: the stored drawing with the open edits. While a
 * typed coordinate or size is no number yet, the other edits stay in view. The lock is the stored one: it
 * holds the drawing, and taking it off counts with OK.
 */
export function previewDrawingProperties(
  stored: ChartDrawing,
  opened: DrawingPropertiesState,
  edited: DrawingPropertiesState,
  bars: readonly OHLCBar[],
  calendar?: BarCalendar,
): ChartDrawing | null {
  const shown = readPositionSizing(edited.positionSizing) ? edited : { ...edited, positionSizing: opened.positionSizing };
  let result = applyDrawingPropertiesToDrawing(stored, opened, shown, bars, calendar);
  if ('error' in result) result = applyDrawingPropertiesToDrawing(stored, opened, { ...shown, ...placeFieldsOf(opened) }, bars, calendar);
  return 'error' in result ? null : { ...result.drawing, locked: stored.locked };
}

/** The window after its drawing was dragged: a place that was typed goes along with the hand. */
export function withDraggedPlace(edited: DrawingPropertiesState, before: ChartDrawing, moved: ChartDrawing): DrawingPropertiesState {
  const [from, to] = [createDrawingPropertiesState(before), createDrawingPropertiesState(moved)];
  const dragged = PLACE_FIELDS.filter((field) => field !== 'anchorCoordinates' && !isSame(from[field], to[field]));
  return {
    ...edited,
    ...Object.fromEntries(dragged.map((field) => [field, to[field]])),
    anchorCoordinates: edited.anchorCoordinates.map((anchor, index) => ({
      barIndex: from.anchorCoordinates[index]?.barIndex === to.anchorCoordinates[index]?.barIndex ? anchor.barIndex : to.anchorCoordinates[index].barIndex,
      price: from.anchorCoordinates[index]?.price === to.anchorCoordinates[index]?.price ? anchor.price : to.anchorCoordinates[index].price,
    })),
  };
}

const barNumbersOf = ({ barIndex, startIndex, endIndex, anchorCoordinates }: DrawingPropertiesState) =>
  ({ barIndex, startIndex, endIndex, anchors: anchorCoordinates.map((anchor) => anchor.barIndex) });

/**
 * The form after its drawing, or the bars under it, changed while the window was open: a new
 * candle, older bars, a change from another chart. What the user has typed stays. Every other
 * field shows the drawing as it is now. A typed bar number stays only while the numbers of the
 * drawing are the same: with older bars in front, or on another time frame, it means another bar.
 */
export function mergeDrawingPropertiesEdits(
  opened: DrawingPropertiesState,
  edited: DrawingPropertiesState,
  latest: DrawingPropertiesState,
): DrawingPropertiesState {
  const merged = mergeEdits(opened, edited, latest) as DrawingPropertiesState;
  if (isSame(barNumbersOf(opened), barNumbersOf(latest))) return merged;
  return {
    ...merged,
    barIndex: latest.barIndex,
    startIndex: latest.startIndex,
    endIndex: latest.endIndex,
    anchorCoordinates: latest.anchorCoordinates.map((anchor, index) =>
      ({ barIndex: anchor.barIndex, price: merged.anchorCoordinates[index]?.price ?? anchor.price })),
  };
}

function readNumber(value: string): number {
  return value.trim() === '' ? Number.NaN : Number(value);
}

/**
 * The style of a template on this drawing. A template that was saved before the rows of the
 * window followed the levels of the tool names its levels by their number.
 */
export function adaptTemplatePresentation(
  drawing: ChartDrawing,
  current: DrawingPropertiesState['presentation'],
  template: DrawingPropertiesState['presentation'],
): DrawingPropertiesState['presentation'] {
  const rows = getDrawingStyleSchemaForDrawing(drawing).lines;
  const lines = { ...current.lines };
  for (const { id, legacyId, semantic } of rows) {
    const [first, second] = semantic === 'level' ? [legacyId, id] : [id, legacyId];
    const line = (first && template.lines?.[first]) || (second && template.lines?.[second]);
    if (line) lines[id] = { ...line };
  }
  return { ...current, ...template, lines };
}

/** The levels as the window has them, the least first. */
const editedLevels = (
  levels: readonly FibonacciLevelDefinition[],
  family: FibonacciLevelRow['family'],
  { fibLevels, presentation }: DrawingPropertiesState,
): FibonacciLevelDefinition[] =>
  fibLevels
    .filter((row) => row.family === family)
    .map(({ id, value }) => {
      const own = levels.find((level) => level.id === id);
      return { ...own, id, value, enabled: presentation.lines?.[fibonacciLevelName({ family, id })]?.visible ?? own?.enabled ?? true };
    })
    .sort((a, b) => a.value - b.value);

function nextFibonacciSettings(
  settings: FibonacciToolSettings,
  drawingProperties: DrawingPropertiesState,
): FibonacciToolSettings {
  switch (settings.kind) {
    case 'fibSpiral':
      return { ...settings, counterclockwise: drawingProperties.fibSpiralCounterclockwise };
    case 'fibExtension':
      return settings;
    case 'fibFan':
      return {
        ...settings,
        coefficientFormat: drawingProperties.fibFanCoefficientFormat,
        reverse: drawingProperties.fibFanReverse,
        showBackground: drawingProperties.fibFanShowBackground,
        showGrid: drawingProperties.fibFanShowGrid,
        priceLabelSides: { ...drawingProperties.fibFanPriceLabelSides },
        timeLabelSides: { ...drawingProperties.fibFanTimeLabelSides },
        priceLevels: editedLevels(settings.priceLevels, 'price', drawingProperties),
        timeLevels: editedLevels(settings.timeLevels, 'time', drawingProperties),
      };
    case 'fibArcs':
      return {
        ...settings,
        levels: editedLevels(settings.levels, 'level', drawingProperties),
        fullCircles: drawingProperties.fibArcFullCircles,
        coefficientFormat: drawingProperties.fibArcCoefficientFormat,
        labelSides: { ...drawingProperties.fibArcLabelSides },
      };
    case 'fibWedge':
      return {
        ...settings,
        levels: editedLevels(settings.levels, 'level', drawingProperties),
        coefficientFormat: drawingProperties.fibWedgeCoefficientFormat,
      };
    case 'fib':
    case 'trendFibExtension':
      return {
        ...settings,
        levels: editedLevels(settings.levels, 'level', drawingProperties),
        coefficientFormat: drawingProperties.fibCoefficientFormat,
        reverse: drawingProperties.fibReverse,
        showPrices: drawingProperties.fibShowPrices,
        logScaleLevels: drawingProperties.fibLogLevels,
      };
    default:
      return {
        ...settings,
        levels: editedLevels(settings.levels, 'level', drawingProperties),
        coefficientFormat: drawingProperties.fibCoefficientFormat,
      };
  }
}

function omitPosition(toolSettings: ChartDrawing['toolSettings']): ChartDrawing['toolSettings'] {
  if (!toolSettings?.position) return toolSettings;
  const { position: _position, ...rest } = toolSettings;
  return Object.keys(rest).length ? rest : undefined;
}

/** The tool settings after the edits: of a Fibonacci tool its levels and how they are drawn, of a position its size. */
function editedToolSettings(drawing: ChartDrawing, drawingProperties: DrawingPropertiesState): ChartDrawing['toolSettings'] {
  if (isPositionKind(drawing.kind)) {
    const position = readPositionSizing(drawingProperties.positionSizing);
    // Left without a size, a position has no settings of its own, as before.
    return position && Object.keys(position).length ? { ...drawing.toolSettings, position } : omitPosition(drawing.toolSettings);
  }
  const settings = getNormalizedFibonacciSettings(drawing);
  return settings
    ? { ...drawing.toolSettings, fibonacci: nextFibonacciSettings(settings, drawingProperties) }
    : drawing.toolSettings;
}

/** The drawing with the style that the window shows, at its own place. The window reads its rows from it. */
export function withEditedStyle(drawing: ChartDrawing, drawingProperties: DrawingPropertiesState): ChartDrawing {
  const lineWidth = Number(drawingProperties.lineWidth);
  return {
    ...drawing,
    color: drawingProperties.color,
    // A Text has no line of its own: that of its border is in the presentation.
    ...(drawing.kind === 'text' ? {} : { lineWidth: lineWidth > 0 ? lineWidth : drawing.lineWidth, lineStyle: drawingProperties.lineStyle }),
    presentation: drawingProperties.presentation,
    toolSettings: editedToolSettings(normalizeFibonacciDrawing(drawing), drawingProperties),
  } as ChartDrawing;
}

/** The window after a template, or another set of styles, was chosen for its drawing. The place stays. */
export function withTemplateStyle(
  drawing: ChartDrawing,
  drawingProperties: DrawingPropertiesState,
  style: Partial<DrawingPropertiesState>,
): DrawingPropertiesState {
  const { presentation, positionSizing: own } = drawingProperties;
  // The account and the risk of a template are for a position that has none yet. They are no style.
  const hasSize = Object.values({ ...own, riskUnit: '' }).some((value) => value !== '');
  const styled = { ...drawingProperties, ...style, presentation, positionSizing: hasSize ? own : style.positionSizing ?? own };
  if (!style.presentation) return styled;
  if (!isAdvancedDrawingStyleKind(drawing.kind)) return { ...styled, presentation: style.presentation };
  // Older templates of a Cross Line and a Projection have one style for all lines, that of the tool.
  const presentationOfTemplate = style.presentation.lines
    ? adaptTemplatePresentation(withEditedStyle(drawing, styled), presentation, style.presentation)
    : createDrawingPresentationDraft(withEditedStyle(drawing, { ...styled, presentation: style.presentation }));
  return { ...styled, presentation: presentationOfTemplate };
}

/** What tells a drawing and its place. All else is its style. */
const PLACE_OF_A_DRAWING = new Set([
  'id', 'kind', 'paneId', 'barIndex', 'price', 'startIndex', 'startPrice', 'endIndex', 'endPrice', 'offset', 'anchors', 'text',
]);

/** The window with the style that TickAnvil gives a new drawing of the kind. */
export function withTickAnvilStyle(drawing: ChartDrawing, drawingProperties: DrawingPropertiesState): DrawingPropertiesState {
  const place = Object.fromEntries(Object.entries(drawing).filter(([name]) => PLACE_OF_A_DRAWING.has(name)));
  const fresh = createDrawingPropertiesState({ ...place, ...newDrawingStyle(drawing.kind) } as ChartDrawing);
  return { ...drawingProperties, ...extractTemplateStyle(fresh), positionSizing: drawingProperties.positionSizing };
}

/** A drawing the user just made, or its preview, in the default style they keep for its kind. */
export function withMyDefaultStyle(drawing: ChartDrawing): ChartDrawing {
  const template = getDefaultDrawingTemplate(drawing.kind);
  if (!template) return drawing;
  const opened = createDrawingPropertiesState(drawing);
  const result = applyDrawingPropertiesToDrawing(drawing, opened, withTemplateStyle(drawing, opened, template.style), []);
  return 'error' in result ? drawing : result.drawing;
}

/** The rows of the window, without the older names of the same lines and fills: each has one style, not two. */
export function presentationToSave(
  drawing: ChartDrawing,
  presentation: DrawingPropertiesState['presentation'],
): DrawingPropertiesState['presentation'] {
  const { lines, fills } = getDrawingStyleSchemaForDrawing(drawing);
  const withoutOlderNames = <T extends { color?: string }>(
    styles: Record<string, T> | undefined,
    rows: readonly { id: string; legacyId?: string }[],
  ) => {
    const names = new Set(rows.map(({ id }) => id));
    const olderNames = new Set(rows.flatMap(({ legacyId }) => legacyId ?? []));
    // A level that was taken away, or whose older name was its former number, is named `family:level`.
    const isGone = (name: string) => !names.has(name) && (olderNames.has(name) || name.includes(':'));
    if (!styles || !Object.entries(styles).some(([name, { color }]) => isGone(name) || (color && color === directionColor(drawing, name)))) return styles;
    return Object.fromEntries(Object.entries(styles).filter(([name]) => !isGone(name)).map(([name, style]) => {
      // Left as it is, the target of a Projection goes on changing its color with its direction.
      if (style.color === undefined || style.color !== directionColor(drawing, name)) return [name, style];
      const { color: _color, ...rest } = style;
      return [name, rest as T];
    }));
  };
  return {
    ...presentation,
    ...(presentation.lines ? { lines: withoutOlderNames(presentation.lines, lines) } : {}),
    ...(presentation.fills ? { fills: withoutOlderNames(presentation.fills, fills) } : {}),
  };
}

/**
 * The mark of a drawing after the times of some of its points were taken from these bars. A drawing
 * with points of both kinds counts as one from daily bars: a time of day is still seen as such.
 */
function anchorMarks(
  drawing: ChartDrawing,
  bars: readonly OHLCBar[],
  everyPointWasSet: boolean,
): { intradayAnchors: true | undefined; offLoadedBars: true | undefined } {
  const intraday = isIntradayBarSeries(bars);
  return {
    intradayAnchors: intraday && (everyPointWasSet || drawing.intradayAnchors === true) ? true : undefined,
    offLoadedBars: !everyPointWasSet && drawing.offLoadedBars === true ? true : undefined,
  };
}

export type DrawingPropertiesResult = { drawing: ChartDrawing } | { error: string };

const LINE_FIELDS = ['lineWidth', 'lineStyle', 'extendLeft', 'extendRight', 'showLabel', 'labelPosition', 'scaleTag'] as const;
const TEXT_FIELDS = ['fontSize', 'fontFamily', 'bold', 'italic', 'textAlign'] as const;

const BAD_COORDINATE = 'A coordinate is not a number. Nothing was saved.';

/**
 * The drawing after Save. `opened` is what the window showed for the drawing before the user typed.
 * A bar number or a price is written only when the user changed it, and a point gets a new time only
 * with a new bar number: a change of colour never moves a drawing. A drawing that is locked, and
 * stays so, keeps its place.
 */
export function applyDrawingPropertiesToDrawing(
  drawing: ChartDrawing,
  opened: DrawingPropertiesState,
  drawingProperties: DrawingPropertiesState,
  bars: readonly OHLCBar[],
  calendar?: BarCalendar,
): DrawingPropertiesResult {
  const normalizedDrawing = normalizeFibonacciDrawing(drawing);
  const nextLineWidth = readNumber(drawingProperties.lineWidth);
  if (!Number.isFinite(nextLineWidth) || nextLineWidth <= 0) {
    return { error: 'The line width must be more than 0. Nothing was saved.' };
  }

  if (isPositionKind(drawing.kind) && !readPositionSizing(drawingProperties.positionSizing)) {
    return { error: 'Account, risk, lot size and quantity must be more than 0, or empty. Nothing was saved.' };
  }

  const sharedProperties = {
    color: drawingProperties.color,
    lineWidth: nextLineWidth,
    lineStyle: drawingProperties.lineStyle,
    locked: drawingProperties.locked,
    visibility: drawingProperties.visibility,
    toolSettings: editedToolSettings(normalizedDrawing, drawingProperties),
    ...(drawingSupportsExtension(drawing.kind)
      ? { extendLeft: drawingProperties.extendLeft, extendRight: drawingProperties.extendRight }
      : {}),
    ...(drawingSupportsLabelVisibility(drawing.kind) ? { showLabel: drawingProperties.showLabel } : {}),
    ...(drawingSupportsLabelPosition(drawing.kind) ? { labelPosition: drawingProperties.labelPosition } : {}),
    ...(hasOwnScaleTag(drawing.kind) ? { scaleTag: drawingProperties.scaleTag } : {}),
    ...(isAdvancedDrawingStyleKind(drawing.kind) || !isSame(drawingProperties.presentation, opened.presentation)
      ? { presentation: presentationToSave(withEditedStyle(drawing, drawingProperties), drawingProperties.presentation) }
      : {}),
  };

  const place = drawing.locked === true && drawingProperties.locked ? opened : drawingProperties;
  /** The typed number, or the drawing's own when the field was left as it was; NaN when it is no number. */
  const typed = <T extends number | undefined>(value: string, before: string, own: T): T | number =>
    (value === before ? own : readNumber(value));

  // The window shows a default where the drawing has no value. Left as it was, it stays a default.
  const ownStyle = Object.fromEntries(
    [...LINE_FIELDS, ...(drawing.kind === 'text' ? TEXT_FIELDS : [])]
      .filter((field) => drawingProperties[field] === opened[field])
      .map((field) => [field, (drawing as unknown as Record<string, unknown>)[field]]),
  );

  /** The time of a typed bar number, and on Renko its place after the newest brick. */
  const timeAndBrickOf = (barIndex: number) => {
    const timestamp = timeOfBarIndex(bars, barIndex, calendar);
    return { timestamp, renkoAnchor: typedRenkoAnchor(bars, barIndex, timestamp) };
  };

  const save = (patch: Partial<ChartDrawing> | Record<string, unknown>): DrawingPropertiesResult => ({
    drawing: { ...drawing, ...sharedProperties, ...patch, ...ownStyle } as ChartDrawing,
  });

  if (drawing.kind === 'hline') {
    const price = typed(place.price, opened.price, drawing.price);
    return Number.isFinite(price) ? save({ price }) : { error: BAD_COORDINATE };
  }

  if (drawing.kind === 'longPosition' || drawing.kind === 'shortPosition') {
    const { positionEntry, positionTarget, positionStop } = place;
    const [from, to] = [0, 1].map((index) => {
      const own = drawing.anchors[index]?.barIndex ?? 0;
      const typedIndex = typed(place.anchorCoordinates[index]?.barIndex ?? '', opened.anchorCoordinates[index]?.barIndex ?? '', own);
      return typedIndex === own ? own : typedBarIndex(typedIndex, own, bars);
    });
    if (![from, to].every(Number.isFinite)) return { error: BAD_COORDINATE };
    const isMoved = from !== drawing.anchors[0]?.barIndex || to !== drawing.anchors[1]?.barIndex;
    if (isMoved && to <= from) return { error: 'A position must end after the bar it begins on. Nothing was saved.' };
    if (
      !isMoved &&
      positionEntry === opened.positionEntry &&
      positionTarget === opened.positionTarget &&
      positionStop === opened.positionStop
    ) {
      return save({});
    }
    const [entry, target, stop] = [positionEntry, positionTarget, positionStop].map(readNumber);
    if (![entry, target, stop].every(Number.isFinite)) return { error: BAD_COORDINATE };
    if (Math.abs(target - entry) < 1e-9 || Math.abs(stop - entry) < 1e-9) {
      return { error: 'Target and Stop must differ from Entry. Nothing was saved.' };
    }
    const prices = [entry, target, stop];
    if (!calculatePositionMetrics(drawing.kind, prices.map((price) => ({ price })))?.validOrientation) {
      return {
        error: drawing.kind === 'longPosition'
          ? 'On a Long Position the target is above the entry and the stop below it. Nothing was saved.'
          : 'On a Short Position the target is below the entry and the stop above it. Nothing was saved.',
      };
    }
    const anchors = applyAnchorCoordinates(
      drawing.anchors,
      drawing.anchors.map((anchor, index) => ({ barIndex: index === 0 ? from : to, price: prices[index] ?? anchor.price })),
      bars,
      calendar,
    );
    const moved = anchors.filter((anchor, index) => anchor.barIndex !== drawing.anchors[index].barIndex).length;
    return save({
      anchors: withStopOnTargetBar(anchors),
      ...(moved > 0 ? anchorMarks(drawing, bars, moved === anchors.length) : {}),
    });
  }

  if ('barIndex' in drawing) {
    const barIndex = typed(place.barIndex, opened.barIndex, drawing.barIndex);
    if (!Number.isFinite(barIndex)) return { error: BAD_COORDINATE };
    const nextBarIndex = typedBarIndex(barIndex, drawing.barIndex, bars);
    const at = timeAndBrickOf(nextBarIndex);
    const moved = place.barIndex !== opened.barIndex && nextBarIndex !== drawing.barIndex
      ? {
          barIndex: nextBarIndex,
          anchorTimestamp: at.timestamp,
          renkoAnchor: at.renkoAnchor,
          ...anchorMarks(drawing, bars, true),
        }
      : {};
    if (!('price' in drawing)) return save(moved);
    const price = typed(place.price, opened.price, drawing.price);
    if (!Number.isFinite(price)) return { error: BAD_COORDINATE };
    if (drawing.kind !== 'text') return save({ ...moved, price });

    const fontSize = readNumber(drawingProperties.fontSize);
    // A text without a size of its own fits its words. It keeps doing so until a size is typed.
    const width = typed(drawingProperties.boxWidth, opened.boxWidth, drawing.width);
    const height = typed(drawingProperties.boxHeight, opened.boxHeight, drawing.height);
    if (!Number.isFinite(fontSize) || fontSize <= 0) {
      return { error: 'The font size must be more than 0. Nothing was saved.' };
    }
    if (
      (drawingProperties.boxWidth !== opened.boxWidth && !(width! >= 60)) ||
      (drawingProperties.boxHeight !== opened.boxHeight && !(height! >= 20))
    ) {
      return { error: 'The text box must be at least 60 wide and 20 high. Nothing was saved.' };
    }
    return save({
      ...moved,
      price,
      text: drawingProperties.text || 'Text',
      fontSize,
      fontFamily: drawingProperties.fontFamily,
      bold: drawingProperties.bold,
      italic: drawingProperties.italic,
      textAlign: drawingProperties.textAlign,
      width: width === undefined ? undefined : Math.round(width),
      height: height === undefined ? undefined : Math.round(height),
    });
  }

  if ('anchors' in drawing) {
    if (
      place.anchorCoordinates.length !== drawing.anchors.length ||
      opened.anchorCoordinates.length !== drawing.anchors.length
    ) {
      return { error: BAD_COORDINATE };
    }
    const nextAnchors = drawing.anchors.map((anchor, index) => ({
      barIndex: typed(place.anchorCoordinates[index].barIndex, opened.anchorCoordinates[index].barIndex, anchor.barIndex),
      price: typed(place.anchorCoordinates[index].price, opened.anchorCoordinates[index].price, anchor.price),
    }));
    if (nextAnchors.some(({ barIndex, price }) => !Number.isFinite(barIndex) || !Number.isFinite(price))) {
      return { error: BAD_COORDINATE };
    }
    const anchors = applyAnchorCoordinates(drawing.anchors, nextAnchors, bars, calendar);
    const setPoints = anchors.filter((anchor, index) => anchor.barIndex !== drawing.anchors[index].barIndex).length;
    return save({
      anchors,
      ...(setPoints > 0 ? anchorMarks(drawing, bars, setPoints === anchors.length) : {}),
    });
  }

  if ('startIndex' in drawing) {
    const startIndex = typed(place.startIndex, opened.startIndex, drawing.startIndex);
    const endIndex = typed(place.endIndex, opened.endIndex, drawing.endIndex);
    const startPrice = typed(place.startPrice, opened.startPrice, drawing.startPrice);
    const endPrice = typed(place.endPrice, opened.endPrice, drawing.endPrice);
    if (![startIndex, endIndex, startPrice, endPrice].every(Number.isFinite)) return { error: BAD_COORDINATE };
    const nextStart = typedBarIndex(startIndex, drawing.startIndex, bars);
    const nextEnd = typedBarIndex(endIndex, drawing.endIndex, bars);
    const startMoved = place.startIndex !== opened.startIndex && nextStart !== drawing.startIndex;
    const endMoved = place.endIndex !== opened.endIndex && nextEnd !== drawing.endIndex;
    const [start, end] = [timeAndBrickOf(nextStart), timeAndBrickOf(nextEnd)];
    const patch = {
      startPrice,
      endPrice,
      ...(startMoved
        ? { startIndex: nextStart, startTimestamp: start.timestamp, startRenkoAnchor: start.renkoAnchor }
        : {}),
      ...(endMoved ? { endIndex: nextEnd, endTimestamp: end.timestamp, endRenkoAnchor: end.renkoAnchor } : {}),
      ...(startMoved || endMoved ? anchorMarks(drawing, bars, startMoved && endMoved) : {}),
    };
    if (drawing.kind !== 'channel') return save(patch);
    const offset = typed(place.offset, opened.offset, drawing.offset);
    return Number.isFinite(offset) ? save({ ...patch, offset }) : { error: BAD_COORDINATE };
  }

  return save({});
}

/** Target and Stop of a position end on the same bar, so they carry the same time. */
function withStopOnTargetBar(anchors: DrawingAnchor[]): DrawingAnchor[] {
  const target = anchors[1];
  return anchors.map((anchor, index) =>
    index === 2 && target
      ? { ...anchor, barIndex: target.barIndex, timestamp: target.timestamp, renkoAnchor: target.renkoAnchor }
      : anchor,
  );
}
