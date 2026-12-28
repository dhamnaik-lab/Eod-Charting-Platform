import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChartTabState } from '@/store/chartStoreTypes';

const fixtures = vi.hoisted(() => ({
  chart: { chartTabs: [] as unknown[], activeChartTabId: 'one', adjustedMode: true },
  ui: { signalRules: [] as unknown[], autoChartPatternsEnabled: false },
}));
vi.mock('@/store/chartStore', () => ({
  useChartStore: (selector: (state: object) => unknown) => selector(fixtures.chart),
  getActiveChartTab: (tabs: Array<{ id: string }>, id: string) => tabs.find((tab) => tab.id === id) ?? null,
}));
vi.mock('@/store/uiStore', () => ({
  useUiStore: (selector: (state: object) => unknown) => selector(fixtures.ui),
  getUiStoreState: () => fixtures.ui,
}));
vi.mock('@/components/ChartHeader', () => ({ ChartHeader: () => null }));

import { ChartTimeFrameMenuPanel } from '@/components/ChartTimeFrameMenu';
import { IntradayChartNotice } from '@/components/FeedbackStates';
import { OnboardingChecklistView } from '@/components/OnboardingChecklist';
import { Toolbar } from '@/components/Toolbar';
import { loadNestedSourceFunction } from '@/components/__tests__/scannerDrawingTestHarness';
import { ONBOARDING_STEPS, getOnboardingSteps } from '@/features/app/whatsNew';
import { intradayChartKey, intradayChartNeedsImport } from '@/features/charts/chartIntradayBarsService';
import { createBlankChartTab } from '@/features/charts/chartTabWorkspaceService';
import { defaultChartTimeframePreferences } from '@/features/charts/chartTimeFrameMenu';
import { INTRADAY_CHART_PATTERNS_NOTE } from '@/features/charts/intradayChartToolRules';

const instrument = { symbol: 'ABC', exchange: 'NSE' };
const noop = () => undefined;
const chartOn = (timeframe: ChartTabState['timeframe']): ChartTabState =>
  ({ ...createBlankChartTab(1), id: 'one', instrument, timeframe });

function button(markup: string, text: string): string {
  const found = [...markup.matchAll(/<button\b[^>]*>[\s\S]*?<\/button>/g)]
    .find((match) => match[0].replace(/<[^>]*>/g, '').trim() === text);
  expect(found, text).toBeDefined();
  return found![0].slice(0, found![0].indexOf('>') + 1);
}

describe('UX-05 an intraday chart without bars', () => {
  const emptyChart = (timeframe: ChartTabState['timeframe'], finestTimeFrame: string | null, status = 'ready') => ({
    ...chartOn(timeframe),
    intraday: { key: intradayChartKey(instrument, timeframe), status, bars: [], finestTimeFrame, message: null, nextBefore: null },
  }) as unknown as ChartTabState;

  it('offers an import only when an import can fill it', () => {
    expect(intradayChartNeedsImport(emptyChart('5m', null))).toBe(true);
    expect(intradayChartNeedsImport(emptyChart('100t', '1m'))).toBe(true);
    expect(intradayChartNeedsImport(emptyChart('30s', '1m'))).toBe(true);
    // Bars are there, only none in what is shown.
    expect(intradayChartNeedsImport(emptyChart('5m', '1m'))).toBe(false);
    expect(intradayChartNeedsImport(emptyChart('100t', '1t'))).toBe(false);
    for (const status of ['loading', 'error']) expect(intradayChartNeedsImport(emptyChart('5m', null, status))).toBe(false);
    expect(intradayChartNeedsImport({ ...emptyChart('5m', null), timeframe: 'D' })).toBe(false);
    expect(intradayChartNeedsImport(chartOn('5m'))).toBe(false);
    expect(intradayChartNeedsImport(null)).toBe(false);
  });

  it('shows the button beside the reason, and none while it loads', () => {
    const markup = renderToStaticMarkup(createElement(IntradayChartNotice, { text: 'ABC has no intraday data.', onImport: noop }));
    expect(markup).toContain('ABC has no intraday data.');
    expect(button(markup, 'Import data')).toContain('pointer-events:auto');
    expect(renderToStaticMarkup(createElement(IntradayChartNotice, { text: 'Loading...' }))).not.toContain('<button');
  });

  it('offers it in the time frame menu too', () => {
    const menu = (finestTimeFrame: '1t' | '1m' | null | undefined, awaitsPrices = false) => renderToStaticMarkup(createElement(ChartTimeFrameMenuPanel, {
      activeTimeframe: 'D', preferences: defaultChartTimeframePreferences(), finestTimeFrame, symbol: 'ABC', awaitsPrices,
      onSelect: noop, onToggleFavorite: noop, onToggleGroup: noop, onAddCustom: noop, onRemoveCustom: noop, onOpenImportData: noop,
    }));
    expect(menu(null)).toContain('ABC has no intraday data.');
    button(menu(null), 'Import data');
    for (const finest of ['1t', '1m', undefined] as const) expect(menu(finest)).not.toContain('Import data');
    // A symbol of the running feed needs no import.
    expect(menu(null, true)).toContain('Waiting for the first live prices of ABC.');
    expect(menu(null, true)).not.toContain('Import data');
    expect(menu('1t', true)).not.toContain('Waiting');
  });
});

describe('UX-05 the first step', () => {
  it('can make a new database as well as open one', () => {
    for (const steps of [ONBOARDING_STEPS, getOnboardingSteps(false)]) {
      expect(steps[0]).toMatchObject({
        command: 'menu:openDatabaseInteractive',
        secondAction: { label: 'New database', command: 'menu:createDatabaseInteractive' },
      });
      const markup = renderToStaticMarkup(createElement(OnboardingChecklistView, { steps, completed: [], onRun: noop, onDismiss: noop }));
      button(markup, 'Open database');
      button(markup, 'New database');
      expect(markup).toMatch(/intraday|1-minute bars/);
    }
  });
});

describe('UX-05 the toolbar', () => {
  beforeEach(() => {
    fixtures.ui.autoChartPatternsEnabled = false;
  });
  const toolbar = (timeframe: ChartTabState['timeframe']) => {
    fixtures.chart.chartTabs = [chartOn(timeframe)];
    return renderToStaticMarkup(createElement(Toolbar));
  };

  it('has a Scanner button', () => {
    expect(button(toolbar('D'), 'Scanner')).toContain('title="Open the Scanner"');
  });

  it('dims the daily tools on an intraday chart and says why', () => {
    const intraday = toolbar('5m');
    expect(button(intraday, 'Adj')).toContain('opacity:0.55');
    expect(button(intraday, 'Adj')).toContain('prices as imported');
    // A click still sets the price mode of the daily charts.
    expect(button(intraday, 'Adj')).not.toContain('disabled');
    expect(button(intraday, 'Chart Patterns')).toContain('disabled=""');
    expect(intraday.split(INTRADAY_CHART_PATTERNS_NOTE)).toHaveLength(3); // the tooltip and the line below

    const daily = toolbar('W');
    expect(button(daily, 'Adj')).not.toContain('opacity');
    expect(button(daily, 'Chart Patterns')).not.toContain('disabled');
    expect(daily).not.toContain(INTRADAY_CHART_PATTERNS_NOTE);
  });

  it('can still turn auto-recognize off on an intraday chart', () => {
    fixtures.ui.autoChartPatternsEnabled = true;
    expect(button(toolbar('5m'), 'Chart Patterns')).not.toContain('disabled');
  });

  it.each([
    ['a full 5m chart of a symbol with two days', 2, 150, true],
    ['a chart with four bars', 400, 4, false],
  ])('counts the bars on the chart for candlestick patterns: %s', (_name, dailyBars, shownBars, added) => {
    const addIndicatorCatalog = vi.fn();
    const addToast = vi.fn();
    const run = loadNestedSourceFunction('src/components/Toolbar.tsx', 'handleToggleCandlestickPatterns', {
      activeTab: { rawBars: Array(dailyBars).fill({}), displayBars: Array(shownBars).fill({}), visibleBarCount: 100 },
      candlestickPatternIndicator: null,
      removeIndicator: vi.fn(),
      scrollToViewportStart: vi.fn(),
      defaultPatternMarkers: () => [],
      addIndicatorCatalog,
      addToast,
    }) as () => void;
    run();
    expect(addIndicatorCatalog).toHaveBeenCalledTimes(added ? 1 : 0);
    expect(addToast.mock.calls[0][1]).toBe(added ? 'success' : 'warning');
  });
});
