import type { CSSProperties } from 'react';
import { createAutoDrawPreview } from '@/features/autoDraw';
import { getActiveChartTab, useChartStore } from '@/store/chartStore';
import { useUiStore } from '@/store/uiStore';

/**
 * AD2: toolbar button that previews Auto Draw for the bars on screen, or closes the preview.
 * Store selectors only (no React state hooks), so the Toolbar test harnesses' hook slot
 * order is unchanged.
 */
export function AutoDrawButton({ style, activeStyle }: { style: CSSProperties; activeStyle: CSSProperties }) {
  const preview = useUiStore((state) => state.autoDrawPreview);
  const activeChartTabId = useChartStore((state) => state.activeChartTabId);
  const active = Boolean(preview && preview.tabId === activeChartTabId);

  const handleClick = () => {
    const ui = useUiStore.getState();
    const chart = useChartStore.getState();
    if (active) {
      ui.clearAutoDrawPreview();
      return;
    }
    const tab = getActiveChartTab(chart.chartTabs, chart.activeChartTabId);
    if (!tab?.instrument) {
      chart.addToast('Open a chart before using Auto Draw.', 'warning', 'Auto Draw');
      return;
    }
    const outcome = createAutoDrawPreview({
      tabId: tab.id,
      instrumentKey: `${tab.instrument.exchange}:${tab.instrument.symbol}`,
      bars: tab.displayBars ?? [],
      viewport: { startIndex: tab.viewport.startIndex, endIndex: tab.viewport.endIndex },
      logScale: tab.logScale === true,
      idSeed: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
    });
    if (!outcome.ok) {
      chart.addToast(outcome.message, 'warning', 'Auto Draw');
      return;
    }
    ui.showAutoDrawPreview(outcome.preview);
  };

  return (
    <button
      type="button"
      onClick={handleClick}
      aria-pressed={active}
      style={{ ...(active ? activeStyle : style), minWidth: 72 }}
      title={active ? 'Close the Auto Draw preview' : 'Draw trendlines, levels, zones and Fibonacci for the bars on screen (preview first)'}
    >
      Auto Draw
    </button>
  );
}
