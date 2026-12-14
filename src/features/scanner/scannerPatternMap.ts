import type { OHLCBar } from '@/engine/types';
import type { InstrumentKey } from '@/platform';
import type {
  ChartPatternFamily,
  ChartPatternGeometry,
  ChartPatternLifecycleStage,
} from '@/features/chartPatterns/types';
import { isDevelopingLifecycleStage } from '@/features/chartPatterns/lifecycle';
import type { WorkspaceTimeframe } from '@/features/workspace/workspacePersistence';
import type { ScannerChartOverlay } from '@/store/uiStore';
import type { ScannerChartPriceBasis } from './scannerChartPriceBasis';
import type { ScannerDefinition, ScannerDirection, ScannerPriority, ScannerResult } from './types';

export type ScannerPatternMapStatus = 'confirmed' | 'developing';
export type ScannerPatternMapFamilyFilter = 'all' | ChartPatternFamily;
export type ScannerPatternMapDirectionFilter = 'all' | ScannerDirection;
export type ScannerPatternMapPriorityFilter = 'all' | 'high' | 'medium' | 'low';
export type ScannerPatternMapStatusFilter = 'all' | ScannerPatternMapStatus;

export interface ScannerPatternMapFilters {
  family: ScannerPatternMapFamilyFilter;
  direction: ScannerPatternMapDirectionFilter;
  priority: ScannerPatternMapPriorityFilter;
  status: ScannerPatternMapStatusFilter;
}

export interface ScannerPatternMapEntryContext {
  priceBasis?: ScannerChartPriceBasis;
  databasePath?: string | null;
  contextBars?: number;
  sourceBars?: readonly OHLCBar[];
  timeframe?: WorkspaceTimeframe;
}

export interface ScannerPatternMapEntry {
  id: string;
  resultKey: string;
  instrument: InstrumentKey;
  date: string;
  /** First bar of the recognised structure; the drawing spans it even when the episode ends off-screen. */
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
  levels: Array<{ label: string; value: number }>;
  geometry?: ChartPatternGeometry;
  editable: boolean;
  family: ChartPatternFamily;
  priority: ScannerPriority;
  status: ScannerPatternMapStatus;
  lifecycleStage?: ChartPatternLifecycleStage;
  breakoutDistancePct?: number;
}

export interface ScannerPatternMapCluster {
  id: string;
  date: string;
  count: number;
  representativeId: string;
}

export const DEFAULT_SCANNER_PATTERN_MAP_FILTERS: ScannerPatternMapFilters = {
  family: 'all',
  direction: 'all',
  priority: 'all',
  status: 'all',
};

export function buildScannerPatternMapEntries(
  results: ScannerResult[],
  definitions: Map<string, ScannerDefinition>,
  filters: ScannerPatternMapFilters,
  context?: ScannerPatternMapEntryContext,
): ScannerPatternMapEntry[] {
  return results.flatMap((result) => {
    const pattern = result.chartPattern;
    if (!result.history || !pattern) return [];
    const priority = definitions.get(result.scannerId)?.priority ?? 3;
    const lifecycleStage = pattern.lifecycle?.stage;
    const breakoutDistancePct = pattern.lifecycle?.breakoutDistancePct;
    const status: ScannerPatternMapStatus = isDevelopingLifecycleStage(lifecycleStage)
      ? 'developing'
      : 'confirmed';
    if (!matchesFilters({ family: pattern.family, direction: result.direction, priority, status }, filters)) return [];
    const resultKey = getScannerPatternMapResultKey(result);
    return [{
      id: `scanner-map:${resultKey}`,
      resultKey,
      instrument: { exchange: result.exchange, symbol: result.symbol },
      date: result.date,
      ...(pattern.patternStartDate ? { patternStartDate: pattern.patternStartDate } : {}),
      scannerName: result.scannerName,
      scannerId: result.scannerId,
      ...(context?.priceBasis !== undefined ? { priceBasis: context.priceBasis } : {}),
      ...(context?.databasePath !== undefined ? { databasePath: context.databasePath } : {}),
      ...(context?.contextBars !== undefined ? { contextBars: context.contextBars } : {}),
      ...(context?.sourceBars !== undefined ? { sourceBars: context.sourceBars } : {}),
      ...(context?.timeframe !== undefined ? { timeframe: context.timeframe } : {}),
      direction: result.direction,
      score: pattern.qualityScore ?? result.score,
      levels: getScannerPatternMapLevels(result),
      geometry: pattern.geometry,
      editable: pattern.geometry?.family === 'range',
      family: pattern.family,
      priority,
      status,
      ...(lifecycleStage ? { lifecycleStage } : {}),
      ...(typeof breakoutDistancePct === 'number' ? { breakoutDistancePct } : {}),
    }];
  });
}

export function clusterScannerPatternMapEntries(entries: ScannerPatternMapEntry[]): ScannerPatternMapCluster[] {
  const byDate = new Map<string, ScannerPatternMapEntry[]>();
  entries.forEach((entry) => {
    const cluster = byDate.get(entry.date) ?? [];
    cluster.push(entry);
    byDate.set(entry.date, cluster);
  });
  return [...byDate.entries()].map(([date, cluster]) => ({
    id: `scanner-map-marker:${cluster[0]?.instrument.exchange}:${cluster[0]?.instrument.symbol}:${date}`,
    date,
    count: cluster.length,
    representativeId: cluster[0]?.id ?? '',
  }));
}

export function getScannerPatternMapResultKey(result: ScannerResult): string {
  return [
    result.exchange,
    result.symbol,
    result.scannerId,
    result.history?.firstMatchedDate ?? result.date,
    result.chartPattern?.patternStartDate ?? '',
  ].join(':');
}

function matchesFilters(
  entry: Pick<ScannerPatternMapEntry, 'family' | 'direction' | 'priority' | 'status'>,
  filters: ScannerPatternMapFilters,
): boolean {
  if (filters.family !== 'all' && filters.family !== entry.family) return false;
  if (filters.direction !== 'all' && filters.direction !== entry.direction) return false;
  if (filters.priority !== 'all' && priorityFilterValue(entry.priority) !== filters.priority) return false;
  if (filters.status !== 'all' && filters.status !== entry.status) return false;
  return true;
}

function priorityFilterValue(priority: ScannerPriority): Exclude<ScannerPatternMapPriorityFilter, 'all'> {
  if (priority === 1) return 'high';
  if (priority === 2) return 'medium';
  return 'low';
}

function getScannerPatternMapLevels(result: ScannerResult): Array<{ label: string; value: number }> {
  const pattern = result.chartPattern;
  if (!pattern) return [];
  return [
    { label: 'Breakout', value: pattern.breakoutLevel },
    { label: 'Support', value: pattern.supportLevel },
    { label: 'Resistance', value: pattern.resistanceLevel },
    { label: 'Neckline', value: pattern.necklineLevel },
  ].filter((level): level is { label: string; value: number } =>
    typeof level.value === 'number' && Number.isFinite(level.value),
  );
}

export function buildScannerPatternDrawingOverlay(entry: ScannerPatternMapEntry): ScannerChartOverlay | null {
  const hasLevels = entry.levels.some((l) => typeof l.value === 'number' && Number.isFinite(l.value));
  const hasGeometry = entry.geometry !== undefined;
  if (!hasLevels && !hasGeometry) return null;

  return {
    id: `overlay:${entry.id}`,
    instrument: entry.instrument,
    date: entry.date,
    scannerName: entry.scannerName,
    scannerId: entry.scannerId,
    ...(entry.priceBasis !== undefined ? { priceBasis: entry.priceBasis } : {}),
    ...(entry.databasePath !== undefined ? { databasePath: entry.databasePath } : {}),
    contextBars: entry.contextBars ?? 260,
    ...(entry.sourceBars !== undefined ? { sourceBars: entry.sourceBars } : {}),
    ...(entry.timeframe !== undefined ? { timeframe: entry.timeframe } : {}),
    direction: entry.direction,
    score: entry.score,
    ...(entry.lifecycleStage ? { lifecycleStage: entry.lifecycleStage } : {}),
    ...(typeof entry.breakoutDistancePct === 'number' ? { breakoutDistancePct: entry.breakoutDistancePct } : {}),
    levels: entry.levels,
    geometry: entry.geometry,
    editable: entry.editable,
  };
}
