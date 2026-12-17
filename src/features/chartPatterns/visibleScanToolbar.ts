import type { EodBar, ScannerResult } from '@/features/scanner/types';
import {
  scanVisibleChartPatterns,
  VISIBLE_SCAN_SCANNER_IDS,
} from '@/features/chartPatterns/visibleScan';
import {
  SENSITIVITY_MIN_QUALITY,
  type ToolbarChartPatternPreferences,
} from '@/features/chartPatterns/toolbarPreferences';

/**
 * VS2: the toolbar's "Visible range (auto size)" mode. Runs the VS1 visible-range scan on
 * the bars already on the chart (no history load, no worker) and returns results ready for
 * the Pattern Map, so every chosen pattern is drawn in full and listed. Pure; the Toolbar
 * only calls this and shows the entries.
 */

export interface VisibleToolbarScanInput {
  instrument: { exchange: string; symbol: string };
  /** The chart's display bars (the viewport's indices refer to these). */
  displayBars: readonly { date: string; open: number; high: number; low: number; close: number; volume?: number }[];
  viewport: { startIndex: number; endIndex: number } | null | undefined;
  /** The toolbar's selected patterns; only those the visible-range scan supports are used. */
  scannerIds: readonly string[];
  prefs: Pick<ToolbarChartPatternPreferences, 'sensitivity' | 'visibleShowNested'>;
}

export type VisibleToolbarScanOutcome =
  | { kind: 'ok'; results: ScannerResult[] }
  | { kind: 'no-supported-patterns' }
  | { kind: 'too-few-bars' };

const SUPPORTED = new Set<string>(VISIBLE_SCAN_SCANNER_IDS);

/** The selected scanner ids the visible-range scan can report, in selection order. */
export function visibleToolbarScannerIds(scannerIds: readonly string[]): string[] {
  return scannerIds.filter((id) => SUPPORTED.has(id));
}

export function runVisibleToolbarChartPatternScan(input: VisibleToolbarScanInput): VisibleToolbarScanOutcome {
  const scannerIds = visibleToolbarScannerIds(input.scannerIds);
  if (scannerIds.length === 0) return { kind: 'no-supported-patterns' };
  if (!input.viewport || input.displayBars.length === 0) return { kind: 'too-few-bars' };
  const bars: EodBar[] = input.displayBars.map((bar) => ({
    symbol: input.instrument.symbol,
    date: bar.date,
    open: bar.open,
    high: bar.high,
    low: bar.low,
    close: bar.close,
    volume: typeof bar.volume === 'number' && Number.isFinite(bar.volume) ? bar.volume : 0,
  }));
  const output = scanVisibleChartPatterns(input.instrument, bars, input.viewport, {
    scannerIds,
    allowNested: input.prefs.visibleShowNested === true,
    minQuality: SENSITIVITY_MIN_QUALITY[input.prefs.sensitivity],
  });
  if (!output) return { kind: 'too-few-bars' };
  // Pattern Map entries need a history; each visible-range result is one episode.
  const results = output.results.map((result) => ({
    ...result,
    history: { firstMatchedDate: result.date, lastMatchedDate: result.date, matchCount: 1 },
  }));
  return { kind: 'ok', results };
}

/** The toast after a manual Visible range scan. */
export function formatVisibleToolbarScanMessage(
  outcome: VisibleToolbarScanOutcome,
  instrumentLabel: string,
  timeframe: string,
  sensitivity: ToolbarChartPatternPreferences['sensitivity'],
): string {
  if (outcome.kind === 'no-supported-patterns') {
    return 'None of the selected patterns is supported by the Visible range mode (Double/Triple Tops and Bottoms, Head & Shoulders, triangles, wedges, Rectangle).';
  }
  if (outcome.kind === 'too-few-bars') {
    return `Too few bars on the ${timeframe} chart of ${instrumentLabel} for a Visible range scan (30 or more needed).`;
  }
  const floor = SENSITIVITY_MIN_QUALITY[sensitivity];
  const floorText = floor > 0 ? ` (quality ${floor}+)` : '';
  if (outcome.results.length === 0) {
    return `No chart patterns in the visible range of ${instrumentLabel}${floorText}.`;
  }
  const count = outcome.results.length;
  return `${count} chart pattern${count === 1 ? '' : 's'} in the visible range of ${instrumentLabel}${floorText}. Click again to remove.`;
}
