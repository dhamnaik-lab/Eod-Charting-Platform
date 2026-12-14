import type { OHLCBar } from '@/engine/types';
import type {
  ChartPatternGeometry,
  ChartPatternLifecycleStage,
} from '@/features/chartPatterns/types';
import type { WorkspaceTimeframe } from '@/features/workspace/workspacePersistence';
import type { InstrumentKey } from '@/platform';
import type { ScannerChartOverlay } from '@/store/uiStore';
import type { ScannerChartPriceBasis } from './scannerChartPriceBasis';
import type { ScannerPatternMapEntry } from './scannerPatternMap';
import type { ScannerDirection } from './types';

export const EXPLORER_OVERLAY_ID_PREFIX = 'scanner-explorer:';

export type HistoricalPatternStepDirection = 'prev' | 'next' | 'latest';

export interface HistoricalPatternEpisode {
  id: string;
  source: 'map' | 'overlay';
  mapEntryId: string | null;
  instrument: InstrumentKey;
  date: string;
  patternStartDate?: string;
  scannerName: string;
  scannerId?: string;
  priceBasis?: ScannerChartPriceBasis;
  databasePath?: string | null;
  contextBars?: number;
  sourceBars?: readonly OHLCBar[];
  timeframe?: WorkspaceTimeframe;
  direction?: ScannerDirection;
  score?: number;
  lifecycleStage?: ChartPatternLifecycleStage;
  breakoutDistancePct?: number;
  levels: Array<{ label: string; value: number }>;
  geometry?: ChartPatternGeometry;
}

export interface HistoricalPatternExplorerContext {
  instrument: InstrumentKey | null;
  timeframe: WorkspaceTimeframe;
  databasePath: string | null;
}

/**
 * Checks whether a scanner map entry or overlay belongs to the active chart tile context.
 */
export function matchesExplorerContext(
  candidate: {
    instrument: InstrumentKey;
    timeframe?: WorkspaceTimeframe;
    databasePath?: string | null;
  },
  ctx: HistoricalPatternExplorerContext,
): boolean {
  if (!ctx.instrument) {
    return false;
  }
  if (
    candidate.instrument.exchange !== ctx.instrument.exchange ||
    candidate.instrument.symbol !== ctx.instrument.symbol
  ) {
    return false;
  }
  if (candidate.timeframe && candidate.timeframe !== ctx.timeframe) {
    return false;
  }
  if (candidate.databasePath !== undefined && candidate.databasePath !== ctx.databasePath) {
    return false;
  }
  return true;
}

/**
 * Stable identity key for deduplicating an active overlay against pattern map entries.
 */
export function getEpisodeIdentityKey(item: {
  date: string;
  scannerId?: string;
  scannerName: string;
}): string {
  return `${item.date}|${item.scannerId ?? item.scannerName}`;
}

/**
 * Returns true if the overlay already corresponds to a context-matching pattern map entry.
 */
export function isOverlayInPatternMapEntries(
  overlay: ScannerChartOverlay,
  mapEntries: readonly ScannerPatternMapEntry[],
  ctx: HistoricalPatternExplorerContext,
): boolean {
  const key = getEpisodeIdentityKey(overlay);
  return mapEntries.some(
    (entry) => matchesExplorerContext(entry, ctx) && getEpisodeIdentityKey(entry) === key,
  );
}

function inferPatternStartDateFromGeometry(geometry?: ChartPatternGeometry): string | undefined {
  if (!geometry) {
    return undefined;
  }
  const dates: string[] = [];
  for (const pivot of geometry.pivotMarkers ?? []) {
    if (pivot.date) dates.push(pivot.date);
  }
  for (const line of geometry.trendLines ?? []) {
    if (line.start.date) dates.push(line.start.date);
    if (line.end.date) dates.push(line.end.date);
  }
  for (const zone of geometry.zones ?? []) {
    if (zone.startDate) dates.push(zone.startDate);
  }
  for (const label of geometry.labels ?? []) {
    if (label.point.date) dates.push(label.point.date);
  }
  if (dates.length === 0) {
    return undefined;
  }
  return dates.reduce((earliest, date) => (date < earliest ? date : earliest));
}

function episodeFromMapEntry(entry: ScannerPatternMapEntry): HistoricalPatternEpisode {
  const patternStartDate = entry.patternStartDate ?? inferPatternStartDateFromGeometry(entry.geometry);
  return {
    id: entry.id,
    source: 'map',
    mapEntryId: entry.id,
    instrument: entry.instrument,
    date: entry.date,
    ...(patternStartDate ? { patternStartDate } : {}),
    scannerName: entry.scannerName,
    ...(entry.scannerId !== undefined ? { scannerId: entry.scannerId } : {}),
    ...(entry.priceBasis !== undefined ? { priceBasis: entry.priceBasis } : {}),
    ...(entry.databasePath !== undefined ? { databasePath: entry.databasePath } : {}),
    ...(entry.contextBars !== undefined ? { contextBars: entry.contextBars } : {}),
    ...(entry.sourceBars !== undefined ? { sourceBars: entry.sourceBars } : {}),
    ...(entry.timeframe !== undefined ? { timeframe: entry.timeframe } : {}),
    ...(entry.direction !== undefined ? { direction: entry.direction } : {}),
    ...(entry.score !== undefined ? { score: entry.score } : {}),
    ...(entry.lifecycleStage !== undefined ? { lifecycleStage: entry.lifecycleStage } : {}),
    ...(typeof entry.breakoutDistancePct === 'number'
      ? { breakoutDistancePct: entry.breakoutDistancePct }
      : {}),
    levels: entry.levels,
    ...(entry.geometry !== undefined ? { geometry: entry.geometry } : {}),
  };
}

function episodeFromOverlay(overlay: ScannerChartOverlay): HistoricalPatternEpisode {
  const patternStartDate = inferPatternStartDateFromGeometry(overlay.geometry);
  return {
    id: overlay.id,
    source: 'overlay',
    mapEntryId: null,
    instrument: overlay.instrument,
    date: overlay.date,
    ...(patternStartDate ? { patternStartDate } : {}),
    scannerName: overlay.scannerName,
    ...(overlay.scannerId !== undefined ? { scannerId: overlay.scannerId } : {}),
    ...(overlay.priceBasis !== undefined ? { priceBasis: overlay.priceBasis } : {}),
    ...(overlay.databasePath !== undefined ? { databasePath: overlay.databasePath } : {}),
    ...(overlay.contextBars !== undefined ? { contextBars: overlay.contextBars } : {}),
    ...(overlay.sourceBars !== undefined ? { sourceBars: overlay.sourceBars } : {}),
    ...(overlay.timeframe !== undefined ? { timeframe: overlay.timeframe } : {}),
    ...(overlay.direction !== undefined ? { direction: overlay.direction } : {}),
    ...(overlay.score !== undefined ? { score: overlay.score } : {}),
    ...(overlay.lifecycleStage !== undefined ? { lifecycleStage: overlay.lifecycleStage } : {}),
    ...(typeof overlay.breakoutDistancePct === 'number'
      ? { breakoutDistancePct: overlay.breakoutDistancePct }
      : {}),
    levels: overlay.levels,
    ...(overlay.geometry !== undefined ? { geometry: overlay.geometry } : {}),
  };
}

/**
 * Merges pattern map entries with active/retained primary overlays for the current chart context,
 * deduplicates by episode identity, and sorts chronologically ascending.
 */
export function buildHistoricalPatternEpisodes(params: {
  mapEntries: readonly ScannerPatternMapEntry[];
  primaryOverlay: ScannerChartOverlay | null;
  activeOverlay: ScannerChartOverlay | null;
  context: HistoricalPatternExplorerContext;
}): HistoricalPatternEpisode[] {
  const episodes: HistoricalPatternEpisode[] = [];
  const seenKeys = new Set<string>();

  for (const entry of params.mapEntries) {
    if (!matchesExplorerContext(entry, params.context)) {
      continue;
    }
    const key = getEpisodeIdentityKey(entry);
    seenKeys.add(key);
    episodes.push(episodeFromMapEntry(entry));
  }

  for (const overlay of [params.primaryOverlay, params.activeOverlay]) {
    if (!overlay || !matchesExplorerContext(overlay, params.context)) {
      continue;
    }
    const key = getEpisodeIdentityKey(overlay);
    if (seenKeys.has(key)) {
      continue;
    }
    seenKeys.add(key);
    episodes.push(episodeFromOverlay(overlay));
  }

  episodes.sort((a, b) => {
    const dateCmp = a.date.localeCompare(b.date);
    if (dateCmp !== 0) return dateCmp;
    const startCmp = (a.patternStartDate ?? '').localeCompare(b.patternStartDate ?? '');
    if (startCmp !== 0) return startCmp;
    const nameCmp = a.scannerName.localeCompare(b.scannerName);
    if (nameCmp !== 0) return nameCmp;
    return a.id.localeCompare(b.id);
  });

  return episodes;
}

/**
 * Resolves the currently active episode index in chronological episodes list, defaulting to Latest.
 */
export function resolveActiveEpisodeIndex(
  episodes: readonly HistoricalPatternEpisode[],
  selectedEntryId: string | null,
  activeOverlay: ScannerChartOverlay | null,
): number {
  if (episodes.length === 0) {
    return -1;
  }

  if (activeOverlay) {
    if (activeOverlay.id.startsWith(EXPLORER_OVERLAY_ID_PREFIX)) {
      const exactExplorerIndex = episodes.findIndex((ep) =>
        activeOverlay.id.startsWith(`${EXPLORER_OVERLAY_ID_PREFIX}${ep.id}:`),
      );
      if (exactExplorerIndex >= 0) {
        return exactExplorerIndex;
      }
    }
    const exactIdIndex = episodes.findIndex(
      (ep) => ep.id === activeOverlay.id || `overlay:${ep.id}` === activeOverlay.id,
    );
    if (exactIdIndex >= 0) {
      return exactIdIndex;
    }
    const activeKey = getEpisodeIdentityKey(activeOverlay);
    const identityIndex = episodes.findIndex((ep) => getEpisodeIdentityKey(ep) === activeKey);
    if (identityIndex >= 0) {
      return identityIndex;
    }
  }

  if (selectedEntryId) {
    const selectedIndex = episodes.findIndex((ep) => ep.mapEntryId === selectedEntryId);
    if (selectedIndex >= 0) {
      return selectedIndex;
    }
  }

  return episodes.length - 1;
}

/**
 * Computes the next clamped episode index for Prev / Next / Latest navigation.
 */
export function stepHistoricalPatternIndex(
  currentIndex: number,
  total: number,
  direction: HistoricalPatternStepDirection,
): number {
  if (total <= 0) {
    return -1;
  }
  if (direction === 'latest') {
    return total - 1;
  }
  if (direction === 'prev') {
    const base = currentIndex < 0 ? total - 1 : Math.min(total - 1, currentIndex);
    return Math.max(0, base - 1);
  }
  const base = currentIndex < 0 ? 0 : Math.min(total - 1, currentIndex);
  return Math.min(total - 1, base + 1);
}

function findBarIndexOnOrAfter(bars: readonly OHLCBar[], date: string): number {
  if (bars.length === 0) {
    return -1;
  }
  const exactIndex = bars.findIndex((bar) => bar.date === date);
  if (exactIndex >= 0) {
    return exactIndex;
  }
  const nextIndex = bars.findIndex((bar) => bar.date > date);
  if (nextIndex >= 0) {
    return nextIndex;
  }
  return bars.length - 1;
}

/**
 * Computes a clamped viewport startIndex centering the episode without altering visibleSpan/zoom.
 */
export function computeCenteredViewportStart(
  bars: readonly OHLCBar[],
  episode: Pick<HistoricalPatternEpisode, 'date' | 'patternStartDate'>,
  visibleSpan: number,
  maxScrollStart: number,
): number | null {
  if (bars.length === 0) {
    return null;
  }
  const span = Math.max(1, visibleSpan);
  const endIdx = findBarIndexOnOrAfter(bars, episode.date);
  let centerIdx = endIdx;
  if (episode.patternStartDate) {
    const startIdx = findBarIndexOnOrAfter(bars, episode.patternStartDate);
    if (startIdx >= 0 && startIdx <= endIdx && endIdx - startIdx <= span * 0.8) {
      centerIdx = Math.floor((startIdx + endIdx) / 2);
    }
  }
  const rawStart = centerIdx - Math.floor(span / 2);
  return Math.max(0, Math.min(Math.max(0, maxScrollStart), rawStart));
}

/**
 * Builds a non-editable ScannerChartOverlay for the explored episode, preserving all lifecycle
 * and price-basis metadata while preventing automatic conversion of range patterns to saved drawings.
 */
export function buildExplorerScannerChartOverlay(
  episode: HistoricalPatternEpisode,
  instanceNonce?: number,
): ScannerChartOverlay {
  const nonce = instanceNonce ?? Date.now();
  return {
    id: `${EXPLORER_OVERLAY_ID_PREFIX}${episode.id}:${nonce}`,
    instrument: episode.instrument,
    date: episode.date,
    scannerName: episode.scannerName,
    ...(episode.scannerId !== undefined ? { scannerId: episode.scannerId } : {}),
    ...(episode.priceBasis !== undefined ? { priceBasis: episode.priceBasis } : {}),
    ...(episode.databasePath !== undefined ? { databasePath: episode.databasePath } : {}),
    contextBars: episode.contextBars ?? 260,
    ...(episode.sourceBars !== undefined ? { sourceBars: episode.sourceBars } : {}),
    ...(episode.timeframe !== undefined ? { timeframe: episode.timeframe } : {}),
    ...(episode.direction !== undefined ? { direction: episode.direction } : {}),
    ...(episode.score !== undefined ? { score: episode.score } : {}),
    ...(episode.lifecycleStage !== undefined ? { lifecycleStage: episode.lifecycleStage } : {}),
    ...(typeof episode.breakoutDistancePct === 'number'
      ? { breakoutDistancePct: episode.breakoutDistancePct }
      : {}),
    levels: episode.levels,
    ...(episode.geometry !== undefined ? { geometry: episode.geometry } : {}),
    editable: false,
  };
}

/**
 * Determines whether the on-chart historical pattern explorer should be visible.
 */
export function shouldShowHistoricalPatternExplorer(params: {
  autoChartPatternsEnabled: boolean;
  hasMatchingPatternMap: boolean;
  episodeCount: number;
}): boolean {
  return (params.autoChartPatternsEnabled || params.hasMatchingPatternMap) && params.episodeCount > 0;
}
