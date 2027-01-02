import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { IndicatorSettingsDialog } from '@/components/IndicatorSettingsDialog';
import { buildRenderableIndicators } from '@/engine/Indicators';
import type { OHLCBar, OverlayIndicator } from '@/engine/types';
import { parsePersistedWorkspace } from '@/features/workspace/workspacePersistence';
import { listOf } from '@/indicators/seriesValues';

let showStyleTab = false;
vi.mock('react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react')>();
  return {
    ...actual,
    useState: <T,>(initial: T | (() => T)) => {
      const result = actual.useState(initial);
      if (initial === 'inputs' && showStyleTab) {
        return ['style', result[1]] as unknown as typeof result;
      }
      return result;
    },
  };
});

const macd: OverlayIndicator = {
  id: 'b12-macd', kind: 'MACD', placement: 'pane',
  fastPeriod: 12, slowPeriod: 26, signalPeriod: 9,
  color: '#112233', signalColor: '#445566',
  histogramPositiveColor: '#117744', histogramNegativeColor: '#aa3344',
};

const bars: OHLCBar[] = Array.from({ length: 90 }, (_, i) => {
  const close = 100 + Math.sin(i / 7) * 8 + i / 8;
  return {
    date: new Date(Date.UTC(2026, 0, i + 1)).toISOString().slice(0, 10),
    timestamp: i + 1,
    open: close - 1,
    high: close + 2,
    low: close - 3,
    close,
    volume: 1000 + 10 * i,
  };
});

function styleMarkup(indicator: OverlayIndicator): string {
  showStyleTab = true;
  try {
    return renderToStaticMarkup(createElement(IndicatorSettingsDialog, {
      indicator, onSave: () => undefined, onRemove: () => undefined, onClose: () => undefined,
    }));
  } finally {
    showStyleTab = false;
  }
}

function pane(indicator: OverlayIndicator) {
  const result = buildRenderableIndicators(bars, [indicator]);
  expect(result.diagnostics).toBeUndefined();
  expect(result.panes).toHaveLength(1);
  return result.panes[0];
}

afterEach(() => { showStyleTab = false; });

describe('B12: MACD settings reflect actual supported plot rendering', () => {
  it('gives the two MACD lines every line control, and the columns their two colors', () => {
    const html = styleMarkup(macd);
    for (const line of ['MACD', 'Signal']) {
      for (const control of ['color', 'width', 'line style', 'plot type']) expect(html).toContain(`aria-label="${line} ${control}"`);
    }
    expect(html).toContain('aria-label="Histogram: Up"');
    expect(html).toContain('aria-label="Histogram: Down"');
    // Columns have no width, line style or plot type, so none is shown.
    for (const control of ['width', 'line style', 'plot type']) expect(html).not.toContain(`aria-label="Histogram ${control}"`);
    expect(html).toContain('OK</button>');
  });

  it('gives another indicator kind the same controls', () => {
    const adx: OverlayIndicator = {
      id: 'b12-adx', kind: 'ADX', placement: 'pane',
      period: 14, color: '#112233', plusColor: '#223344', minusColor: '#334455',
    };
    const html = styleMarkup(adx);
    expect(html.match(/aria-label="[^"]+ plot type"/g)).toHaveLength(3);
    expect(html.match(/aria-label="[^"]+ line style"/g)).toHaveLength(3);
  });

  it('retains exact numeric MACD, signal and histogram values whatever their style', () => {
    const legacy: OverlayIndicator = {
      ...macd,
      presentation: {
        plots: {
          macd: { plotStyle: 'histogram', opacity: 0.2 },
          signal: { plotStyle: 'area', opacity: 0.4 },
          histogram: { opacity: 0.6 },
        },
      },
    };
    const original = pane(macd);
    const previous = pane(legacy);
    expect(previous.lines.map(line => line.values)).toEqual(original.lines.map(line => line.values));
    expect(previous.histogram?.values).toEqual(original.histogram?.values);
    expect(previous.lines.map(line => line.color)).toEqual(original.lines.map(line => line.color));
    expect(previous.histogram?.positiveColor).toBe(original.histogram?.positiveColor);
  });

  it('retains supported MACD plot colors, line widths, styles and visibility', () => {
    const customized: OverlayIndicator = {
      ...macd,
      presentation: {
        plots: {
          macd: { color: '#abcdef', lineWidth: 3, lineStyle: 'dashed' },
          signal: { visible: false },
          histogram: { positiveColor: '#123abc', negativeColor: '#ab3210' },
        },
      },
    };
    const result = pane(customized);
    expect(result.lines).toHaveLength(1);
    expect(result.lines[0]).toMatchObject({ color: '#abcdef', lineWidth: 3, lineStyle: 'dashed' });
    expect(result.histogram).toMatchObject({
      positiveColor: '#123abc', negativeColor: '#ab3210',
    });
    expect(listOf(result.histogram!.values).some(value => typeof value === 'number')).toBe(true);
  });

  it('preserves legacy plot-style, opacity and supported fields through workspace restore', () => {
    const legacy = {
      ...macd,
      presentation: {
        plots: {
          macd: { color: '#aabbcc', lineWidth: 2.5, lineStyle: 'dotted', plotStyle: 'area', opacity: 0.3 },
          signal: { plotStyle: 'cross', opacity: 0.5 },
          histogram: { positiveColor: '#119911', opacity: 0.1 },
        },
      },
    };
    const saved = JSON.stringify({
      version: 1,
      activeChartTabId: 'tab-b12',
      chartTabs: [{
        id: 'tab-b12', title: 'B12 MACD',
        instrument: null, timeframe: 'D', chartType: 'candles',
        renkoBrickSize: 10, viewport: { startIndex: 0, endIndex: 89 },
        indicators: [legacy], drawings: [], indicatorPaneHeight: 160,
        sheets: [], activeSheetId: null, layoutMode: 'single',
      }],
    });
    const restored = parsePersistedWorkspace(saved);
    const indicator = restored?.chartTabs[0].indicators[0];
    expect(indicator).toMatchObject(legacy);
    // This plot type and opacity were saved by a window whose choice the chart did not follow, so
    // the chart still draws a full line, and the window says so.
    expect(indicator && styleMarkup(indicator)).toMatch(/aria-label="MACD plot type"[^>]*><option value="line" selected="">/);
    expect(indicator && pane(indicator).lines[0].plotStyle).toBeUndefined();
    expect(indicator && pane(indicator).lines[0].opacity).toBeUndefined();
    expect(indicator && pane(indicator).histogram?.opacity).toBeUndefined();
    expect(indicator && pane(indicator).lines[0]).toMatchObject({
      color: '#aabbcc', lineWidth: 2.5, lineStyle: 'dotted',
    });
  });
});
