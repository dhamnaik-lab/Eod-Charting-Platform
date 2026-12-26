import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { OHLCBar } from '@/engine/types';
import { buildChartTileProps, chartTilePropsEqual, type ChartTileProps } from '@/components/ChartTile';
import { getAutoTileGeometry } from '@/features/charts/chartAutoTileLayout';
import { createBlankChartTab } from '@/features/charts/chartTabWorkspaceService';
import { chartsOnScreen, type ChartGroupState } from '@/features/workspace/chartGroups';
import { useChartStore } from '@/store/chartStore';
import type { ChartTabState } from '@/store/chartStoreTypes';
import { useUiStore } from '@/store/uiStore';

// UX-28: with 10 charts in a tab, moving the crosshair over one chart or scrolling it must not
// draw the other charts again without need.
//
// A chart of a tab is drawn by ChartTile, which React draws again only when `chartTilePropsEqual`
// says that a prop changed. This test counts exactly that, for every chart, over each change of
// the stores, with the props built the way the screen builds them.

const source = (path: string) => readFileSync(resolve(process.cwd(), path), 'utf8').replace(/\r\n/g, '\n');

const bar = (index: number): OHLCBar => ({
  date: `2026-11-${String((index % 28) + 1).padStart(2, '0')}`, timestamp: Date.UTC(2026, 10, 1) + index * 86_400_000,
  open: 100 + index, high: 102 + index, low: 99 + index, close: 101 + index, volume: 1_000,
});
const bars = Array.from({ length: 200 }, (_, index) => bar(index));
const chart = (index: number): ChartTabState => ({
  ...createBlankChartTab(index + 1), id: `c${index}`, title: `NSE:S${index}`,
  instrument: { symbol: `S${index}`, exchange: 'NSE' }, requestedInstrument: { symbol: `S${index}`, exchange: 'NSE' },
  rawBars: bars, displayBars: bars, viewport: { startIndex: 100, endIndex: 200 },
  loadedAdjusted: false, loadedDividendAdjusted: false, loadedRightsAdjusted: false,
});

/** Counts, for each chart of the tab shown, how often it is drawn again while `act` runs. */
function countDraws(act: () => void): Record<string, number> {
  const propsOf = (): Map<string, ChartTileProps> => {
    const state = useChartStore.getState();
    const ui = useUiStore.getState();
    const shown = chartsOnScreen(state);
    const geometry = getAutoTileGeometry(shown.length, 1600);
    return new Map(shown.map((tab, index) => [tab.id, {
      ...buildChartTileProps({
        tab, index, activeChartTabId: state.activeChartTabId, isLoadingBars: state.isLoadingBars,
        scannerChartOverlay: ui.scannerChartOverlay, geometry, onActivate: state.activateChartTab,
      }),
      backtestChartOverlay: ui.backtestChartOverlay,
    }]));
  };
  let previous = propsOf();
  const draws: Record<string, number> = Object.fromEntries([...previous.keys()].map((id) => [id, 0]));
  const onChange = () => {
    const next = propsOf();
    for (const [id, props] of next) {
      const before = previous.get(id);
      if (!before || !chartTilePropsEqual(before, props)) draws[id] = (draws[id] ?? 0) + 1;
    }
    previous = next;
  };
  const stopChart = useChartStore.subscribe(onChange);
  const stopUi = useUiStore.subscribe(onChange);
  try {
    act();
  } finally {
    stopChart();
    stopUi();
  }
  return draws;
}

const others = (draws: Record<string, number>, touched: string[]) =>
  Object.entries(draws).filter(([id]) => !touched.includes(id)).map(([, count]) => count);

describe('UX-28 ten charts in one tab are not drawn again without need', () => {
  const initialChart = useChartStore.getState();
  const initialUi = useUiStore.getState();
  afterEach(() => {
    useChartStore.setState(initialChart, true);
    useUiStore.setState(initialUi, true);
  });

  function tenCharts(links?: ChartGroupState['links']) {
    const chartTabs = Array.from({ length: 10 }, (_, index) => chart(index));
    useChartStore.setState({
      chartTabs,
      chartGroups: [{ id: 'c0', grid: 'auto', activeChartId: 'c3', chartIds: chartTabs.map((tab) => tab.id), ...(links ? { links } : {}) }],
      activeChartTabId: 'c3',
    });
    expect(chartsOnScreen(useChartStore.getState())).toHaveLength(10);
  }

  it('draws only the scrolled chart, once for each step of the scroll', () => {
    tenCharts();
    const draws = countDraws(() => {
      for (let step = 1; step <= 60; step += 1) {
        useChartStore.getState().syncViewport({ startIndex: 100 - step, endIndex: 200 - step }, 'c3');
      }
    });
    expect(draws.c3).toBe(60);
    expect(others(draws, ['c3'])).toEqual(Array(9).fill(0));
  });

  it('draws only the zoomed chart, also when it is not the selected one', () => {
    tenCharts();
    const draws = countDraws(() => {
      for (let step = 1; step <= 20; step += 1) {
        useChartStore.getState().syncViewport({ startIndex: 100 + step, endIndex: 200 - step }, 'c7');
      }
    });
    expect(draws.c7).toBe(20);
    expect(others(draws, ['c7'])).toEqual(Array(9).fill(0));
  });

  it('draws no chart again for the crosshair, with the crosshair link off and on', () => {
    for (const links of [undefined, { crosshair: true } as const]) {
      tenCharts(links);
      const draws = countDraws(() => {
        for (let step = 0; step < 80; step += 1) {
          // The bar under the pointer, which the header of that chart shows.
          useChartStore.getState().setHoverBar(bars[step]!, 'c3');
          // What the chart under the pointer tells the other charts of a linked tab.
          useUiStore.getState().setSyncedCrosshair({ tabId: 'c3', dayNumber: 20_700 + step, momentMs: null } as never);
        }
      });
      // The line of the crosshair is moved by the engine of each chart; no chart is drawn anew for it.
      expect(Object.values(draws)).toEqual(Array(10).fill(0));
    }
  });

  it('draws the two charts whose selection changes, and no other', () => {
    tenCharts();
    const draws = countDraws(() => useChartStore.getState().activateChartTab('c8'));
    expect(draws.c3).toBe(1);
    expect(draws.c8).toBe(1);
    expect(others(draws, ['c3', 'c8'])).toEqual(Array(8).fill(0));
  });

  it('draws only the chart that a drawing or an indicator is added to', () => {
    tenCharts();
    const draws = countDraws(() => {
      useChartStore.getState().addDrawing({ id: 'line-1', kind: 'hline', price: 120 } as never, 'c5');
      useChartStore.getState().addIndicator('SMA');
    });
    expect(draws.c5).toBe(1);
    expect(draws.c3).toBe(1);
    expect(others(draws, ['c3', 'c5'])).toEqual(Array(8).fill(0));
  });

  it('gives a chart the same props again while only another chart changes', () => {
    tenCharts();
    const state = useChartStore.getState();
    const input = {
      index: 2, activeChartTabId: 'c3', isLoadingBars: false, scannerChartOverlay: null,
      geometry: getAutoTileGeometry(10, 1600), onActivate: state.activateChartTab,
    };
    const first = { ...buildChartTileProps({ ...input, tab: state.chartTabs[2]! }), backtestChartOverlay: null };
    const again = { ...buildChartTileProps({ ...input, tab: state.chartTabs[2]!, isLoadingBars: true }), backtestChartOverlay: null };
    // The selected chart is reading its bars: that is no change for another chart.
    expect(chartTilePropsEqual(first, again)).toBe(true);
    const changed = { ...buildChartTileProps({ ...input, tab: { ...state.chartTabs[2]! } }), backtestChartOverlay: null };
    expect(chartTilePropsEqual(first, changed)).toBe(false);
  });

  it('is how the screen draws the charts of a tab, and the crosshair of another chart is followed without a draw', () => {
    const app = source('src/RootApp.tsx');
    expect(app).toContain('<ChartTile\n                        key={tab.id}\n                        {...buildChartTileProps({');
    const tile = source('src/components/ChartTile.tsx');
    expect(tile).toContain('export const ChartTile = memo(function ChartTile({');
    expect(tile).toContain('}, chartTilePropsEqual);');
    const canvas = source('src/components/ChartCanvas.tsx');
    // No chart takes the crosshair of another chart as React state.
    expect(canvas).not.toContain('useUiStore((state) => state.syncedCrosshair)');
    expect(canvas).toContain(`    return useUiStore.subscribe((state, previous) => {
      if (state.syncedCrosshair !== previous.syncedCrosshair) follow(state.syncedCrosshair);
    });`);
  });
});
