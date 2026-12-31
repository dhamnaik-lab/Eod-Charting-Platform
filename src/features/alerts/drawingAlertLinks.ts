import type { ChartDrawing, OHLCBar } from '@/engine/types';
import type { InstrumentKey } from '@/platform';
import { useChartStore } from '@/store/chartStore';
import type { ChartTabState } from '@/store/chartStoreTypes';
import { readAppSettings, subscribeAppSettingsChanges, updateAppSettings, type AppSettings } from '@/features/app/appSettingsService';
import {
  buildDrawingAlertGeometryPatch,
  buildDrawingAlertScalePatch,
  isSupportedDrawingAlertDrawing,
  type EodAlertRule,
} from '@/features/alerts/eodAlerts';
import { onDrawingsChanged, type DrawingsChange } from '@/features/charts/drawingChangeEvents';
import { drawingRemapOptionsForExchange } from '@/features/charts/drawingTimeframeAnchorService';
import { isInPricePane } from '@/features/charts/drawingPriceBasis';
import { drawingAlertGeometrySource } from '@/features/charts/intradayChartToolRules';
import { setDrawingsWithAlert } from '@/features/drawings/symbolDrawings';
import type { EodBar } from '@/features/scanner/types';

/**
 * Keeps the alerts on drawings in step with the drawings, whatever changed them: the mouse, the
 * keyboard, the Tool Dock, a menu, Drawing Properties, Undo or Redo.
 *
 * - A drawing that is gone: its alert becomes "missing" and is switched off.
 * - A drawing that Undo or Redo brings back: its alert is linked again, and switched on if its
 *   removal had switched it off.
 * - A drawing that moved: its alert gets the new line.
 * - The chart goes to a log scale or back: a sloped line then crosses the bars between its points at
 *   other prices, and its alert goes with the line that is seen. Also when the line is only on a chart
 *   with the other scale now: another chart, sheet or layout, or a line that Undo brought back.
 */

/** A drag changes the drawing many times a second; the alert follows once it has been still this long. */
const MOVE_SAVE_DELAY_MS = 250;

/** A moved drawing, with the chart it was moved on: its bars and its symbol may change before the save. */
interface MovedDrawing {
  drawing: ChartDrawing;
  tab: ChartTabState;
  /** Only the scale of the chart changed. */
  onlyScale: boolean;
}

const moved = new Map<string, MovedDrawing>();
let moveTimer: ReturnType<typeof setTimeout> | null = null;

/** The alerts that were on when their drawing went, in this session. */
const switchedOff = new Set<string>();

export function toAlertBars(symbol: string, bars: readonly OHLCBar[]): EodBar[] {
  return bars.map(({ date, open, high, low, close, volume }) => ({ symbol, date, open, high, low, close, volume }));
}

/** The line an alert is checked against, or null when the drawing gives none: the alert then keeps the line it had. */
function linePatch({ drawing, tab, onlyScale }: MovedDrawing, rule: EodAlertRule): Partial<EodAlertRule> | null {
  const isLogScale = isOnLogScale(drawing, tab);
  // IEOD-01 I7: alerts are checked on daily bars. A line moved on an intraday chart is placed on
  // the daily bars first; when that gives no line (both ends on one day), there is no patch.
  const source = drawingAlertGeometrySource(
    drawing,
    tab.timeframe,
    tab.displayBars,
    tab.rawBars,
    drawingRemapOptionsForExchange(tab.instrument?.exchange, tab.timeframe, 'D'),
  );
  if (onlyScale) {
    // Several bricks can have one date, so the points of a line on them are not looked for.
    const isPlaced = source && tab.chartType !== 'renko' && 'startIndex' in source.drawing;
    return buildDrawingAlertScalePatch(rule, isPlaced ? (source.drawing as { startIndex: number; endIndex: number }) : null, source?.bars ?? [], isLogScale);
  }
  return source && buildDrawingAlertGeometryPatch(source.drawing, toAlertBars(tab.instrument?.symbol ?? '', source.bars), isLogScale);
}

/** Only the pane of the prices has a log scale. */
export function isOnLogScale(drawing: ChartDrawing, { logScale }: Pick<ChartTabState, 'logScale'>): boolean {
  return logScale === true && isInPricePane(drawing);
}

/** Changes the alerts of these drawings. Settings are written only when an alert really changed. */
function changeAlerts(
  drawingIds: ReadonlySet<string>,
  change: (rule: EodAlertRule, drawingId: string, now: string) => Partial<EodAlertRule> | null,
): void {
  void updateAppSettings((settings) => {
    const now = new Date().toISOString();
    let changed = false;
    const eodAlertRules = settings.eodAlertRules.map((rule) => {
      const drawingId = rule.conditionType === 'drawing' ? rule.drawingId : null;
      if (!drawingId || !drawingIds.has(drawingId)) return rule;
      const patch = change(rule, drawingId, now);
      if (!patch || Object.entries(patch).every(([key, value]) => rule[key as keyof EodAlertRule] === value)) return rule;
      changed = true;
      return { ...rule, ...patch, updatedAt: now };
    });
    return changed ? { ...settings, eodAlertRules } : settings;
  }).catch(() => {
    // Work on a chart must never stop because settings could not be saved.
  });
}

function saveMoves(): void {
  if (moveTimer !== null) clearTimeout(moveTimer);
  moveTimer = null;
  if (moved.size === 0) return;
  const moves = new Map(moved);
  moved.clear();
  changeAlerts(new Set(moves.keys()), (rule, drawingId) => linePatch(moves.get(drawingId)!, rule));
}

/**
 * True when an open chart, or a saved sheet of one, still has the drawing. A copy made before copies got drawings of
 * their own has the ids of the first.
 */
function isOnAnyChart(chartTabs: readonly ChartTabState[], drawingId: string): boolean {
  const has = (content: Pick<ChartTabState, 'drawings'> & Partial<Pick<ChartTabState, 'drawingScopes'>>) =>
    [content.drawings, ...Object.values(content.drawingScopes ?? {})].some((drawings) =>
      drawings.some((drawing) => drawing.id === drawingId));
  return chartTabs.some((tab) => has(tab)
    // The saved copy of the sheet that is shown is an old one; the tab itself is what counts.
    || tab.sheets.some((sheet) => sheet.id !== tab.activeSheetId && sheet.workspace.chartTabs.some(has)));
}

function markMissing(drawingIds: ReadonlySet<string>, { exchange, symbol }: InstrumentKey): void {
  changeAlerts(drawingIds, (rule, _drawingId, now) => {
    if (rule.exchange !== exchange || rule.symbol !== symbol) return null;
    if (rule.drawingStatus === 'missing' && !rule.enabled) return null;
    if (rule.enabled) switchedOff.add(rule.id);
    else switchedOff.delete(rule.id);
    return { enabled: false, drawingStatus: 'missing', drawingMissingAt: now };
  });
}

function linkAgain(drawingIds: ReadonlySet<string>): void {
  changeAlerts(drawingIds, (rule) => {
    if (rule.drawingStatus !== 'missing') return null;
    const wasOn = switchedOff.delete(rule.id);
    return { enabled: wasOn || rule.enabled, drawingStatus: 'linked', drawingMissingAt: null };
  });
}

/**
 * True when the change was not one of the line: a new colour, or a saved Drawing Properties. On a weekly or longer
 * chart the bars have other dates than the daily ones the alert is checked on, so it must not be read again there.
 */
function isSameLine(old: ChartDrawing, drawing: ChartDrawing): boolean {
  if (old.kind !== drawing.kind) return false;
  if ('startIndex' in old && 'startIndex' in drawing) {
    return old.startIndex === drawing.startIndex && old.startPrice === drawing.startPrice
      && old.startTimestamp === drawing.startTimestamp && old.endIndex === drawing.endIndex
      && old.endPrice === drawing.endPrice && old.endTimestamp === drawing.endTimestamp;
  }
  return 'price' in old && 'price' in drawing && old.price === drawing.price;
}

function followDrawings({ before, after, chartTabs, byHistory }: DrawingsChange): void {
  const earlier = new Map(before.drawings.map((drawing) => [drawing.id, drawing]));
  const later = new Set(after.drawings.map((drawing) => drawing.id));
  const gone = before.drawings.filter((drawing) =>
    !later.has(drawing.id) && isSupportedDrawingAlertDrawing(drawing) && !isOnAnyChart(chartTabs, drawing.id));
  const back = byHistory
    ? after.drawings.filter((drawing) => !earlier.has(drawing.id) && isSupportedDrawingAlertDrawing(drawing))
    : [];

  if (gone.length > 0 && after.instrument) {
    // A move that still waits is saved first, so that the alert has the right line when it comes back.
    saveMoves();
    markMissing(new Set(gone.map((drawing) => drawing.id)), after.instrument);
  }
  if (back.length > 0) linkAgain(new Set(back.map((drawing) => drawing.id)));

  const hasNewScale = before.logScale !== after.logScale;
  let hasMoved = false;
  for (const drawing of after.drawings) {
    const old = earlier.get(drawing.id);
    if (!old || !isSupportedDrawingAlertDrawing(drawing)) continue;
    const isMoved = !isSameLine(old, drawing);
    if (!isMoved && !(hasNewScale && drawing.kind !== 'hline')) continue;
    moved.set(drawing.id, { drawing, tab: after, onlyScale: !isMoved && moved.get(drawing.id)?.onlyScale !== false });
    hasMoved = true;
  }
  if (hasMoved) saveMovesSoon();
}

function saveMovesSoon(): void {
  if (moveTimer !== null) clearTimeout(moveTimer);
  moveTimer = setTimeout(saveMoves, MOVE_SAVE_DELAY_MS);
}

/** Whether the alert of a sloped line counts on a log scale, by the id of the drawing. */
let scaleOfAlerts: ReadonlyMap<string, boolean> = new Map();

/** Alerts whose line is on no chart with their scale any more take the scale of the chart it is on. */
function followScaleOfCharts(): void {
  if (scaleOfAlerts.size === 0) return;
  const { chartTabs, activeChartTabId } = useChartStore.getState();
  const shown = new Map<string, MovedDrawing>();
  const settled = new Set<string>();
  for (const tab of chartTabs) {
    if (tab.displayBars.length === 0) continue;
    for (const drawing of tab.drawings) {
      const isLogScale = scaleOfAlerts.get(drawing.id);
      if (isLogScale === undefined || settled.has(drawing.id)) continue;
      if (isOnLogScale(drawing, tab) === isLogScale) settled.add(drawing.id);
      else if (!shown.has(drawing.id) || tab.id === activeChartTabId) shown.set(drawing.id, { drawing, tab, onlyScale: true });
    }
  }
  const unsettled = [...shown].filter(([id]) => !settled.has(id) && !moved.has(id));
  if (unsettled.length === 0) return;
  unsettled.forEach(([id, change]) => moved.set(id, change));
  saveMovesSoon();
}

/** Starts following the drawings of all charts. The returned function stops it. */
export function startDrawingAlertLinks(): () => void {
  const stop = onDrawingsChanged(followDrawings);
  const rememberLinked = ({ eodAlertRules }: AppSettings) => {
    const linked = eodAlertRules.filter(({ conditionType, drawingId }) => conditionType === 'drawing' && drawingId);
    setDrawingsWithAlert(linked.map(({ drawingId }) => drawingId!));
    scaleOfAlerts = new Map(linked
      .filter(({ drawingKind, drawingStatus }) => drawingKind !== 'hline' && drawingStatus !== 'missing')
      .map(({ drawingId, drawingLogScale }) => [drawingId!, drawingLogScale === true]));
    followScaleOfCharts();
  };
  void readAppSettings().then(rememberLinked).catch(() => undefined);
  const stopSettings = subscribeAppSettingsChanges(rememberLinked);
  const stopCharts = useChartStore.subscribe(({ chartTabs }, { chartTabs: before }) => {
    if (chartTabs === before || scaleOfAlerts.size === 0) return;
    const hasOtherLines = chartTabs.length !== before.length || chartTabs.some((tab, index) => {
      const old = before[index]!;
      return tab.drawings !== old.drawings || tab.logScale !== old.logScale || (tab.displayBars.length > 0) !== (old.displayBars.length > 0);
    });
    if (hasOtherLines) followScaleOfCharts();
  });
  return () => {
    stop();
    stopSettings();
    stopCharts();
    saveMoves();
  };
}
