// UX-28, step 4 of "several charts in one tab": one chart of a tab on screen, with its header.
//
// A tab can show up to 10 charts. Scrolling one of them, or moving the crosshair over it, changes
// that chart only. This component is drawn again only when something it shows has changed: each
// of its props is the same object as before for a chart that was not touched. So the other charts
// of the tab are not drawn again without need.

import { memo } from 'react';
import { ChartCanvas } from '@/components/ChartCanvas';
import { SheetTabs } from '@/components/SheetTabs';
import { TileHeader } from '@/components/TileHeader';
import type { AutoTileGeometry } from '@/features/charts/chartAutoTileLayout';
import type { ChartTabState } from '@/store/chartStoreTypes';
import type { useUiStore } from '@/store/uiStore';

type UiState = ReturnType<typeof useUiStore.getState>;

export interface ChartTileProps {
  /** The chart. The same object for as long as nothing of the chart changed. */
  tab: ChartTabState;
  isActive: boolean;
  /** True while the selected chart reads its bars. */
  loading: boolean;
  /** The scanner's marks, when they are for the symbol of this chart; else null. */
  scannerChartOverlay: UiState['scannerChartOverlay'];
  backtestChartOverlay: UiState['backtestChartOverlay'];
  columnSpan: number;
  rowSpan: number;
  /** Selects the chart. The same function at every draw. */
  onActivate: (tabId: string) => void;
}

const PROP_KEYS = [
  'tab', 'isActive', 'loading', 'scannerChartOverlay', 'backtestChartOverlay', 'columnSpan', 'rowSpan', 'onActivate',
] as const satisfies ReadonlyArray<keyof ChartTileProps>;

/** True when a chart needs no new draw: every prop is the same value or the same object as before. */
export function chartTilePropsEqual(previous: ChartTileProps, next: ChartTileProps): boolean {
  return PROP_KEYS.every((key) => Object.is(previous[key], next[key]));
}

function isScannerOverlayForChart(
  overlay: UiState['scannerChartOverlay'],
  instrument: { exchange: string; symbol: string } | null | undefined,
): boolean {
  return Boolean(
    overlay &&
      instrument &&
      overlay.instrument.exchange === instrument.exchange &&
      overlay.instrument.symbol === instrument.symbol,
  );
}

export interface ChartTileInput {
  tab: ChartTabState;
  /** The place of the chart in its tab. */
  index: number;
  activeChartTabId: string;
  isLoadingBars: boolean;
  scannerChartOverlay: UiState['scannerChartOverlay'];
  geometry: Pick<AutoTileGeometry, 'spans' | 'rowSpans'>;
  onActivate: (tabId: string) => void;
}

/**
 * The props of one chart of the tab, all but the Backtester's marks, which the screen passes as
 * they are. Whatever belongs to another chart is left out or made a plain value, so that a change
 * of another chart gives the same props again.
 */
export function buildChartTileProps(input: ChartTileInput): Omit<ChartTileProps, 'backtestChartOverlay'> {
  const { tab } = input;
  const isActive = tab.id === input.activeChartTabId;
  return {
    tab,
    isActive,
    loading: input.isLoadingBars && isActive,
    scannerChartOverlay: isScannerOverlayForChart(input.scannerChartOverlay, tab.instrument) ? input.scannerChartOverlay : null,
    columnSpan: input.geometry.spans[input.index] ?? 1,
    rowSpan: input.geometry.rowSpans?.[input.index] ?? 1,
    onActivate: input.onActivate,
  };
}

export const ChartTile = memo(function ChartTile({
  tab, isActive, loading, scannerChartOverlay, backtestChartOverlay, columnSpan, rowSpan, onActivate,
}: ChartTileProps) {
  return (
    <div
      data-chart-tile={tab.id}
      style={{ ...tileCellStyle(isActive), gridColumn: `span ${columnSpan}`, gridRow: `span ${rowSpan}` }}
      onClickCapture={(event) => {
        if ((event.target as HTMLElement).closest('button[data-tile-control]')) return;
        if (!isActive) onActivate(tab.id);
      }}
    >
      <TileHeader tab={tab} isActive={isActive} />
      <ChartCanvas
        tabId={tab.id}
        instrument={tab.instrument ?? null}
        instrumentMeta={tab.instrumentMeta ?? null}
        bars={tab.displayBars ?? []}
        chartType={tab.chartType ?? 'candles'}
        renkoBrickSize={tab.renkoBrickSize}
        renkoSettings={tab.renkoSettings}
        visualSettings={tab.visualSettings}
        events={tab.events ?? []}
        compareOverlays={tab.compareOverlays ?? []}
        overlays={tab.indicators ?? []}
        drawings={tab.drawings ?? []}
        selectedDrawingId={tab.selectedDrawingId ?? null}
        indicatorPaneHeight={tab.indicatorPaneHeight ?? 104}
        indicatorPaneHeights={tab.indicatorPaneHeights ?? {}}
        collapsedIndicatorPanes={tab.collapsedIndicatorPanes ?? {}}
        paneScaleOverrides={tab.paneScaleOverrides ?? {}}
        viewport={tab.viewport ?? { startIndex: 0, endIndex: 0 }}
        scannerChartOverlay={scannerChartOverlay}
        backtestChartOverlay={backtestChartOverlay}
        loading={loading}
        bottomBarStartContent={<SheetTabs tabId={tab.id} inline />}
      />
    </div>
  );
}, chartTilePropsEqual);

function tileCellStyle(isActive: boolean): React.CSSProperties {
  return {
    display: 'flex',
    flexDirection: 'column',
    minWidth: 0,
    minHeight: 0,
    overflow: 'hidden',
    border: isActive ? '1px solid var(--accent)' : '1px solid var(--border)',
    boxShadow: isActive ? 'inset 0 0 0 1px var(--accent-soft)' : 'none',
    background: 'var(--chart-bg)',
  };
}
