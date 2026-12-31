import type { ChartDrawing, OHLCBar } from '@/engine/types';
import type { InstrumentKey } from '@/platform';
import type { ChartTabState } from '@/store/chartStoreTypes';
import { readAppSettings, subscribeAppSettingsChanges, updateAppSettings, type AppSettings } from '@/features/app/appSettingsService';
import {
  buildDrawingAlertGeometryPatch,
  isSupportedDrawingAlertDrawing,
  type EodAlertRule,
} from '@/features/alerts/eodAlerts';
import { onDrawingsChanged, type DrawingsChange } from '@/features/charts/drawingChangeEvents';
import { drawingRemapOptionsForExchange } from '@/features/charts/drawingTimeframeAnchorService';
import { isIntradayChartTimeframe } from '@/engine/chartTimeframeKind';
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
 *   other prices, and its alert goes with the line that is seen.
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
function linePatch({ drawing, tab, onlyScale }: MovedDrawing): Partial<EodAlertRule> | null {
  const isLogScale = isOnLogScale(drawing, tab);
  if (onlyScale && !isIntradayChartTimeframe(tab.timeframe) && tab.timeframe !== 'D') return { drawingLogScale: isLogScale ? true : undefined };
  // IEOD-01 I7: alerts are checked on daily bars. A line moved on an intraday chart is placed on
  // the daily bars first; when that gives no line (both ends on one day), there is no patch.
  const source = drawingAlertGeometrySource(
    drawing,
    tab.timeframe,
    tab.displayBars,
    tab.rawBars,
    drawingRemapOptionsForExchange(tab.instrument?.exchange, tab.timeframe, 'D'),
  );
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
  changeAlerts(new Set(moves.keys()), (_rule, drawingId) => linePatch(moves.get(drawingId)!));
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
  if (!hasMoved) return;
  if (moveTimer !== null) clearTimeout(moveTimer);
  moveTimer = setTimeout(saveMoves, MOVE_SAVE_DELAY_MS);
}

/** Starts following the drawings of all charts. The returned function stops it. */
export function startDrawingAlertLinks(): () => void {
  const stop = onDrawingsChanged(followDrawings);
  const rememberLinked = ({ eodAlertRules }: AppSettings) =>
    setDrawingsWithAlert(eodAlertRules.flatMap(({ conditionType, drawingId }) => (conditionType === 'drawing' && drawingId ? [drawingId] : [])));
  void readAppSettings().then(rememberLinked).catch(() => undefined);
  const stopSettings = subscribeAppSettingsChanges(rememberLinked);
  return () => {
    stop();
    stopSettings();
    saveMoves();
  };
}
