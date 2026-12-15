import type { ChartPatternScale } from '@/features/chartPatterns/types';
import type { ResultLifecycleStageFilter } from '@/features/scanner/scannerChartPatternEnrichment';
import type { ScannerResult } from '@/features/scanner/types';

export type ResultScaleFilter = 'all' | ChartPatternScale;

export type ResultRecencyFilter = 'all' | 'latest' | '5d' | '10d' | '20d' | '3m' | '1y';

export interface ReadyMadePatternScreen {
  id: string;
  label: string;
  category:
    | 'Breakouts'
    | 'Compression'
    | 'Pullbacks'
    | 'Reversals'
    | 'Continuations'
    | 'Volume & Momentum';
  description: string;
  scannerIds: readonly string[];
  includeDeveloping: boolean;
  defaultLifecycleFilter?: ResultLifecycleStageFilter;
}

export interface PatternScannerExtraFilters {
  scaleFilter: ResultScaleFilter;
  maxBreakoutDistancePct: number | null;
  minVolumeRatio: number | null;
  recencyFilter: ResultRecencyFilter;
}

export const READY_MADE_PATTERN_SCREENS: readonly ReadyMadePatternScreen[] = [
  {
    id: 'breakouts',
    label: 'Breakouts',
    category: 'Breakouts',
    description: 'Ascending triangles, range breakouts, cup & handle, breakaway gaps, and 52-week highs.',
    scannerIds: [
      'chart_ascending_triangle',
      'chart_rectangle_range',
      'chart_cup_handle',
      'chart_breakaway_gap',
      'high_52w',
    ],
    includeDeveloping: true,
    defaultLifecycleFilter: 'all',
  },
  {
    id: 'compression-vcp',
    label: 'Compression & VCP',
    category: 'Compression',
    description: 'VCP contractions, Base-on-Base consolidations, volatility coils, and falling wedges.',
    scannerIds: [
      'chart_vcp_volatility_contraction',
      'chart_base_on_base',
      'chart_coil_volatility_squeeze',
      'chart_falling_wedge_bottom',
    ],
    includeDeveloping: true,
    defaultLifecycleFilter: 'all',
  },
  {
    id: 'pullbacks-retests',
    label: 'Pullbacks & Retests',
    category: 'Pullbacks',
    description: 'Breakout retests, bull flags, bull pennants, and rising channel continuations.',
    scannerIds: [
      'chart_breakout_retest',
      'chart_bull_flag',
      'chart_bull_pennant',
      'chart_rising_channel',
    ],
    includeDeveloping: true,
    defaultLifecycleFilter: 'all',
  },
  {
    id: 'bullish-reversals',
    label: 'Bullish Reversals',
    category: 'Reversals',
    description: 'Double & triple bottoms, inverse head & shoulders, rounding bottoms, and Adam & Eve bottoms.',
    scannerIds: [
      'chart_double_bottom',
      'chart_triple_bottom',
      'chart_inverse_head_shoulders',
      'chart_rounding_bottom',
      'chart_adam_eve_bottom',
    ],
    includeDeveloping: true,
    defaultLifecycleFilter: 'all',
  },
  {
    id: 'bearish-setups',
    label: 'Bearish Breakdowns',
    category: 'Reversals',
    description: 'Double & triple tops, head & shoulders, descending triangles, rising wedges, and bear flags.',
    scannerIds: [
      'chart_double_top',
      'chart_triple_top',
      'chart_head_shoulders',
      'chart_descending_triangle',
      'chart_rising_wedge_top',
      'chart_bear_flag',
    ],
    includeDeveloping: true,
    defaultLifecycleFilter: 'all',
  },
  {
    id: 'continuations',
    label: 'Continuations',
    category: 'Continuations',
    description: 'High tight flags, scallop & handle, three rising valleys, measured moves, and runaway gaps.',
    scannerIds: [
      'chart_high_tight_flag',
      'chart_scallop_handle',
      'chart_three_rising_valleys',
      'chart_measured_move_up',
      'chart_runaway_gap',
    ],
    includeDeveloping: true,
    defaultLifecycleFilter: 'all',
  },
  {
    id: 'volume-momentum',
    label: 'Volume & Momentum',
    category: 'Volume & Momentum',
    description: 'Volume surges, top gainers, 52-week highs, breakaway gaps, and high tight flags.',
    scannerIds: [
      'volume_surge',
      'top_gainers',
      'high_52w',
      'chart_breakaway_gap',
      'chart_high_tight_flag',
    ],
    includeDeveloping: false,
    defaultLifecycleFilter: 'all',
  },
] as const;

export function resolveReadyMadeScreenScannerIds(
  screenId: string,
  availableScannerIds: ReadonlySet<string>,
): string[] {
  const screen = READY_MADE_PATTERN_SCREENS.find((item) => item.id === screenId);
  if (!screen) return [];
  return screen.scannerIds.filter((id) => availableScannerIds.has(id));
}

export function findActiveReadyMadeScreenId(
  selectedScannerIds: readonly string[],
  availableScannerIds: ReadonlySet<string>,
): string | null {
  if (selectedScannerIds.length === 0) return null;
  const selectedSet = new Set(selectedScannerIds);
  for (const screen of READY_MADE_PATTERN_SCREENS) {
    const expected = screen.scannerIds.filter((id) => availableScannerIds.has(id));
    if (expected.length === 0 || expected.length !== selectedSet.size) continue;
    if (expected.every((id) => selectedSet.has(id))) {
      return screen.id;
    }
  }
  return null;
}

export function extractResultVolumeRatio(result: ScannerResult): number | null {
  const values = result.values;
  if (!values) return null;
  const candidates = [values.volume_ratio, values.vol_ratio, values.volumeRatio];
  for (const candidate of candidates) {
    if (typeof candidate === 'number' && Number.isFinite(candidate) && candidate > 0) {
      return candidate;
    }
  }
  return null;
}

export function resolveRecencyCutoffDate(
  results: readonly ScannerResult[],
  recencyFilter: ResultRecencyFilter,
): string | null {
  if (recencyFilter === 'all' || results.length === 0) return null;
  let latestDate: string | null = null;
  for (const result of results) {
    if (latestDate === null || result.date > latestDate) {
      latestDate = result.date;
    }
  }
  if (!latestDate) return null;
  if (recencyFilter === 'latest') return latestDate;

  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(latestDate);
  if (!match) return null;
  const year = Number(match[1]);
  const monthIndex = Number(match[2]) - 1;
  const day = Number(match[3]);
  const utcDate = new Date(Date.UTC(year, monthIndex, day));
  if (Number.isNaN(utcDate.getTime())) return null;

  switch (recencyFilter) {
    case '5d':
      utcDate.setUTCDate(utcDate.getUTCDate() - 7);
      break;
    case '10d':
      utcDate.setUTCDate(utcDate.getUTCDate() - 14);
      break;
    case '20d':
      utcDate.setUTCDate(utcDate.getUTCDate() - 30);
      break;
    case '3m':
      utcDate.setUTCMonth(utcDate.getUTCMonth() - 3);
      break;
    case '1y':
      utcDate.setUTCFullYear(utcDate.getUTCFullYear() - 1);
      break;
  }

  return utcDate.toISOString().slice(0, 10);
}

export function filterPatternScannerExtras(
  results: readonly ScannerResult[],
  filters: PatternScannerExtraFilters,
): ScannerResult[] {
  const recencyCutoff = resolveRecencyCutoffDate(results, filters.recencyFilter);
  const checkScale = filters.scaleFilter !== 'all';
  const checkDistance =
    filters.maxBreakoutDistancePct !== null &&
    Number.isFinite(filters.maxBreakoutDistancePct) &&
    filters.maxBreakoutDistancePct > 0;
  const checkVolume =
    filters.minVolumeRatio !== null &&
    Number.isFinite(filters.minVolumeRatio) &&
    filters.minVolumeRatio > 0;

  if (!checkScale && !checkDistance && !checkVolume && recencyCutoff === null) {
    return [...results];
  }

  return results.filter((result) => {
    if (checkScale) {
      if (result.chartPattern?.patternScale !== filters.scaleFilter) return false;
    }
    if (checkDistance) {
      const dist = result.chartPattern?.lifecycle?.breakoutDistancePct;
      if (typeof dist !== 'number' || !Number.isFinite(dist) || dist > filters.maxBreakoutDistancePct!) {
        return false;
      }
    }
    if (checkVolume) {
      const volRatio = extractResultVolumeRatio(result);
      if (volRatio === null || volRatio < filters.minVolumeRatio!) {
        return false;
      }
    }
    if (recencyCutoff !== null && result.date < recencyCutoff) {
      return false;
    }
    return true;
  });
}
