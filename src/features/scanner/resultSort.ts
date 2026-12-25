import type { ChartPatternLifecycleStage } from '@/features/chartPatterns/types';
import type { ScannerResult } from './types';

/** What the Results list can be put in order by. */
export type ResultSortColumn = 'symbol' | 'scanner' | 'direction' | 'score' | 'quality' | 'date' | 'stage';

export interface ResultSort {
  column: ResultSortColumn;
  descending: boolean;
}

interface ResultSortColumnInfo {
  id: ResultSortColumn;
  label: string;
  /** The direction of the first click on the column. */
  descendingFirst: boolean;
  ascendingText: string;
  descendingText: string;
}

export const RESULT_SORT_COLUMNS: readonly ResultSortColumnInfo[] = [
  { id: 'symbol', label: 'Symbol', descendingFirst: false, ascendingText: 'A to Z', descendingText: 'Z to A' },
  { id: 'scanner', label: 'Scanner', descendingFirst: false, ascendingText: 'A to Z', descendingText: 'Z to A' },
  { id: 'direction', label: 'Direction', descendingFirst: false, ascendingText: 'A to Z', descendingText: 'Z to A' },
  { id: 'score', label: 'Score', descendingFirst: true, ascendingText: 'low to high', descendingText: 'high to low' },
  { id: 'quality', label: 'Quality', descendingFirst: true, ascendingText: 'low to high', descendingText: 'high to low' },
  { id: 'date', label: 'Date', descendingFirst: true, ascendingText: 'oldest first', descendingText: 'newest first' },
  { id: 'stage', label: 'Stage', descendingFirst: false, ascendingText: 'early to late', descendingText: 'late to early' },
];

const STAGE_ORDER: readonly ChartPatternLifecycleStage[] = [
  'developing', 'near-breakout', 'breakout', 'confirmed', 'retest', 'target-reached', 'failed', 'expired',
];

function sortValue(result: ScannerResult, column: ResultSortColumn): string | number | null {
  switch (column) {
    case 'symbol': return `${result.exchange}:${result.symbol}`;
    case 'scanner': return result.scannerName;
    case 'direction': return result.direction ?? null;
    case 'score': return typeof result.score === 'number' ? result.score : null;
    case 'quality': return result.chartPattern?.qualityScore ?? null;
    case 'date': return result.date;
    case 'stage': {
      const stage = result.chartPattern?.lifecycle?.stage;
      const rank = stage ? STAGE_ORDER.indexOf(stage) : -1;
      return rank < 0 ? null : rank;
    }
  }
}

/**
 * The results in the chosen order; `null` keeps the given order. A result without a value for
 * the column comes last in both directions, and equal values keep the given order.
 */
export function sortScannerResults(results: readonly ScannerResult[], sort: ResultSort | null): ScannerResult[] {
  if (!sort) return [...results];
  const direction = sort.descending ? -1 : 1;
  return results
    .map((result, index) => ({ result, index, value: sortValue(result, sort.column) }))
    .sort((first, second) => {
      if (first.value === null || second.value === null) {
        if (first.value !== second.value) return first.value === null ? 1 : -1;
      } else if (first.value !== second.value) {
        return (first.value < second.value ? -1 : 1) * direction;
      }
      return first.index - second.index;
    })
    .map((entry) => entry.result);
}

/** A click on a column: its first direction, and the other one on the next click. */
export function toggleResultSort(current: ResultSort | null, column: ResultSortColumn): ResultSort {
  if (current?.column === column) return { column, descending: !current.descending };
  return { column, descending: RESULT_SORT_COLUMNS.find((info) => info.id === column)!.descendingFirst };
}

export function describeResultSort(sort: ResultSort | null): string {
  if (!sort) return 'Default order';
  const info = RESULT_SORT_COLUMNS.find((column) => column.id === sort.column)!;
  return `${info.label}, ${sort.descending ? info.descendingText : info.ascendingText}`;
}
