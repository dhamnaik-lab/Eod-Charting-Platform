import type { EodDataResult, EodRow, InstrumentKey } from '@/platform';
import type { EodAlertRule, EodAlertTrigger } from '@/features/alerts/eodAlerts';
import type { ChartPatternMetadata, ChartPatternResultDetails } from '@/features/chartPatterns/types';
import type { NativePriceBasis } from './nativeScanContract';
import type { ScannerChartPriceBasis } from './scannerChartPriceBasis';

export type ScannerDirection = 'bullish' | 'bearish' | 'neutral';
export type ScannerPriority = 1 | 2 | 3;
export type ScannerType = 'breakout' | 'breakdown' | 'pattern' | 'volatility' | 'gap';
export type ScannerDataRequirement = 'ohlcv';

export interface EodBar {
  symbol: string;
  date: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export interface ScannerContext {
  symbol: string;
  exchange: string;
  bars: EodBar[];
  instrument?: InstrumentKey | null;
}

export interface ScannerDefinition {
  id: string;
  name: string;
  categoryId: string;
  categoryName: string;
  priority: ScannerPriority;
  scannerType: ScannerType;
  description: string;
  logicText: string;
  requiredData: ScannerDataRequirement[];
  suggestedOutputColumns: string[];
  chartPattern?: ChartPatternMetadata;
  eodSafetyNotes?: string;
  limitations?: string;
  implementationStatus: 'ready_for_engine';
}

export interface ScannerResult {
  symbol: string;
  exchange: string;
  scannerId: string;
  scannerName: string;
  categoryId: string;
  categoryName: string;
  date: string;
  matched: boolean;
  direction?: ScannerDirection;
  score?: number;
  reasons?: string[];
  values?: Record<string, number | string | boolean | null>;
  chartPattern?: ChartPatternResultDetails;
  warnings?: string[];
  source?: string;
  history?: ScannerResultHistory;
  priceBasis?: ScannerChartPriceBasis;
  generatedAt: string;
}

export interface ScannerResultHistory {
  firstMatchedDate: string;
  lastMatchedDate: string;
  matchCount: number;
}

export type ScannerHandler = (
  context: ScannerContext,
  definition: ScannerDefinition,
) => ScannerResult | null;

export interface ScannerRunTarget extends InstrumentKey {
  name?: string | null;
}

export interface ScannerRunRequest {
  targets: ScannerRunTarget[];
  scannerIds: string[];
  lookbackBars: number | null;
  evaluateHistory?: boolean;
  executionMode?: 'responsive' | 'fast';
  toDate?: string | null;
  priceBasis?: NativePriceBasis;
  includeDividendAdjustments?: boolean;
  includeRightsAdjustments?: boolean;
  /** The database the scan started on. Renderer cache key only (AUD-E-05). */
  databasePath?: string | null;
  alertRules?: EodAlertRule[];
  signalRules?: import('@/engine/types').ChartSignalRule[];
  shouldCancel?: () => boolean;
  onProgress?: (progress: {
    completed: number;
    total: number;
    symbol: string;
    exchange: string;
    historyCompleted?: number;
    historyTotal?: number;
    resultCount?: number;
  }) => void;
  onResultChunk?: (results: ScannerResult[]) => void;
}

export interface ScannerRunOutput {
  results: ScannerResult[];
  alertTriggers: EodAlertTrigger[];
  errors: string[];
  /** Symbols that could not be checked, with the reason. Left out when every symbol was read. */
  unreadTargets?: Array<{ exchange: string; symbol: string; reason: string }>;
  /** Symbols scanned on adjusted prices calculated from the raw file, not read from the adjusted one. */
  calculatedTargets?: Array<{ exchange: string; symbol: string }>;
  scannedSymbols: number;
  cancelled: boolean;
}

/**
 * SCN-4: the daily bars a scan evaluates. A built last day that was imported before its trading
 * was over is left out, as the native scanner does; the chart still shows it.
 */
export function scannerBarsFromEodData(
  symbol: string,
  data: Pick<EodDataResult, 'bars' | 'builtDaily'>,
  lookbackBars: number | null,
): EodBar[] {
  const unfinishedDate = data.builtDaily?.unfinishedDate;
  const rows = unfinishedDate ? data.bars.filter((row) => row.date !== unfinishedDate) : data.bars;
  return mapEodRowsToScannerBars(symbol, rows, lookbackBars);
}

export function mapEodRowsToScannerBars(
  symbol: string,
  rows: EodRow[],
  lookbackBars: number | null,
): EodBar[] {
  let isSorted = true;
  for (let i = 1; i < rows.length; i += 1) {
    if (rows[i - 1].date > rows[i].date) {
      isSorted = false;
      break;
    }
  }
  const sourceRows = isSorted
    ? (lookbackBars === null ? rows : rows.slice(-Math.max(2, lookbackBars)))
    : [...rows].sort((a, b) => a.date.localeCompare(b.date));
  const sliced = !isSorted && lookbackBars !== null
    ? sourceRows.slice(-Math.max(2, lookbackBars))
    : sourceRows;
  return sliced.map((row) => ({
    symbol,
    date: row.date,
    open: row.open,
    high: row.high,
    low: row.low,
    close: row.close,
    volume: row.volume,
  }));
}
