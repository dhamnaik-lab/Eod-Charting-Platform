import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

const { openSymbolSearchMock } = vi.hoisted(() => ({ openSymbolSearchMock: vi.fn() }));

vi.mock('@/features/app/appCommandDispatch', () => ({
  EMPTY_STATE_COMMANDS: {
    runBhavcopyUpdate: 'menu:openBhavcopyWindow',
    importData: 'menu:importData',
    openCorporateActions: 'menu:openCorporateAction',
  },
  openSymbolSearch: openSymbolSearchMock,
}));

import {
  CHART_EMPTY_STATE_ACTIONS,
  ChartEmptyState,
  ChartLoadingSkeleton,
  ListEmptyState,
  Skeleton,
  SkeletonRows,
  chartEmptyStateMessage,
  focusWatchlistQuickAdd,
} from '../FeedbackStates';

const readSource = (relative: string) => readFileSync(resolve(__dirname, relative), 'utf8');

describe('Smooth UI Phase 2 B2 feedback states', () => {
  it('renders a token-based skeleton that is hidden from assistive technology', () => {
    const html = renderToStaticMarkup(<Skeleton width={40} />);
    expect(html).toContain('class="eod-skeleton"');
    expect(html).toContain('aria-hidden="true"');
    expect(html).not.toContain('animation');
  });

  it('renders skeleton rows as a busy status with an accessible label', () => {
    const html = renderToStaticMarkup(<SkeletonRows rows={3} label="Loading symbols..." />);
    expect(html).toContain('role="status"');
    expect(html).toContain('aria-busy="true"');
    expect(html).toContain('Loading symbols...');
    expect(html.match(/data-testid="eod-skeleton"/g)).toHaveLength(6);
  });

  it('renders the chart loading skeleton with its label', () => {
    const html = renderToStaticMarkup(<ChartLoadingSkeleton label="Loading NSE:RELIANCE..." />);
    expect(html).toContain('data-testid="chart-loading-skeleton"');
    expect(html).toContain('Loading NSE:RELIANCE...');
    expect(html).toContain('var(--overlay-bg)');
  });

  it('renders the chart empty state with the existing command IDs', () => {
    const html = renderToStaticMarkup(<ChartEmptyState symbol="TCS" onCommand={() => undefined} />);
    expect(html).toContain('No data for TCS');
    expect(html).toContain('data-command-id="menu:openBhavcopyWindow"');
    expect(html).toContain('data-command-id="menu:importData"');
    expect(html).toContain('Run Bhavcopy Update');
    expect(html).toContain('Import data');
    expect(chartEmptyStateMessage('  ')).toBe('No data for this symbol');
  });

  it('dispatches the right command ID for each empty-state button', () => {
    const onCommand = vi.fn();
    const rendered = ChartEmptyState({ symbol: 'TCS', onCommand });
    const actions = (rendered.props.children[2].props.children as Array<{ props: { onClick: () => void } }>);
    actions.forEach((button) => button.props.onClick());
    expect(onCommand.mock.calls.map(([id]) => id)).toEqual(['menu:openBhavcopyWindow', 'menu:importData']);
    expect(CHART_EMPTY_STATE_ACTIONS.map((action) => action.commandId)).toEqual([
      'menu:openBhavcopyWindow',
      'menu:importData',
    ]);
  });

  it('renders the list empty state with an Add symbol button only when handled', () => {
    expect(renderToStaticMarkup(<ListEmptyState hint="No symbols available." onAddSymbol={() => undefined} />))
      .toContain('Add symbol');
    expect(renderToStaticMarkup(<ListEmptyState hint="Nothing here." />)).not.toContain('Add symbol');
  });

  it('focuses the watchlist quick-add input, falling back to the symbol palette', () => {
    const focus = vi.fn();
    expect(focusWatchlistQuickAdd({ focus })).toBe('input');
    expect(focus).toHaveBeenCalledTimes(1);
    expect(openSymbolSearchMock).not.toHaveBeenCalled();
    expect(focusWatchlistQuickAdd(null)).toBe('palette');
    expect(openSymbolSearchMock).toHaveBeenCalledTimes(1);
  });

  it('wires ChartCanvas to the skeleton and empty state through runAppCommand', () => {
    const source = readSource('../ChartCanvas.tsx');
    expect(source).toContain("import { ChartEmptyState, ChartLoadingSkeleton } from './FeedbackStates';");
    expect(source).toContain('<ChartLoadingSkeleton');
    expect(source).toContain('!loading && instrument && bars.length === 0 && !intradayNotice');
    expect(source).toContain('<ChartEmptyState symbol={instrument.symbol} onCommand={runAppCommand} />');
  });

  it('wires the Symbols and Watchlist sidebar lists to skeleton rows and empty states', () => {
    const source = readSource('../Sidebar.tsx');
    expect(source).toContain('<SkeletonRows label="Loading symbols..." />');
    expect(source).toContain('<ListEmptyState hint="No symbols available." onAddSymbol={openSymbolSearch} />');
    expect(source).toContain('focusWatchlistQuickAdd(watchlistQuickAddInputRef.current)');
    expect(source).toContain('ref={watchlistQuickAddInputRef}');
  });
});
