import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_PATTERN_CARD_PAGE_SIZE,
  PATTERN_CARD_PAGE_SIZES,
  PatternCardPagination,
  PatternChartCardGrid,
  normalizePatternCardPageSize,
} from '@/components/PatternChartCardGrid';
import type { ScannerResult } from '@/features/scanner/types';

function result(symbol: string): ScannerResult {
  return {
    symbol,
    exchange: 'NSE',
    scannerId: 'chart_rectangle_range',
    scannerName: 'Rectangle / Range',
    categoryId: 'test',
    categoryName: 'Test',
    date: '2026-12-11',
    matched: true,
    direction: 'bullish',
    score: 70,
    generatedAt: '2026-12-11T00:00:00.000Z',
    chartPattern: {
      family: 'continuation' as const,
      confidence: 68,
      qualityScore: 70,
      patternEndDate: '2026-12-11',
    },
  };
}

function renderGrid(count: number, pageSize: 12 | 24 | 48 | 96, showTopPagination?: boolean) {
  return renderToStaticMarkup(createElement(PatternChartCardGrid, {
    ...(showTopPagination === undefined ? {} : { showTopPagination }),
    results: Array.from({ length: count }, (_, i) => result(`SYM${i + 1}`)),
    totalUnfilteredCount: count,
    barsMap: new Map(),
    page: 1,
    pageSize,
    getResultKey: (item: ScannerResult) => item.symbol,
    onPageChange: () => {},
    onPageSizeChange: () => {},
    onOpenChart: () => {},
  }));
}

const scannerSource = () => readFileSync(resolve(process.cwd(), 'src/components/ScannerWindow.tsx'), 'utf8');

describe('SA-1 Fix 6: fixed pagination bar and larger pages', () => {
  it('offers 12 / 24 / 48 / 96 cards per page with 12 as the default', () => {
    expect(PATTERN_CARD_PAGE_SIZES).toEqual([12, 24, 48, 96]);
    expect(DEFAULT_PATTERN_CARD_PAGE_SIZE).toBe(12);
    expect(normalizePatternCardPageSize('48')).toBe(48);
    expect(normalizePatternCardPageSize(96)).toBe(96);
    expect(normalizePatternCardPageSize('20')).toBe(12);
    expect(normalizePatternCardPageSize(undefined)).toBe(12);
    const markup = renderGrid(30, 24);
    for (const size of [12, 24, 48, 96]) expect(markup).toContain(`<option value="${size}"`);
    expect(markup.match(/data-testid="pattern-chart-card"/g)).toHaveLength(24);
  });

  it('keeps the top pagination bar outside the scrolling card area', () => {
    const markup = renderGrid(30, 12);
    const wrapper = markup.indexOf('data-testid="pattern-card-grid-wrapper"');
    const topBar = markup.indexOf('data-testid="pattern-card-pagination"');
    const scroll = markup.indexOf('data-testid="pattern-card-scroll"');
    const grid = markup.indexOf('data-testid="pattern-card-grid"');
    const bottomBar = markup.indexOf('data-testid="pattern-card-pagination-bottom"');
    expect(wrapper).toBeGreaterThan(-1);
    expect(topBar).toBeGreaterThan(wrapper);
    expect(scroll).toBeGreaterThan(topBar);
    expect(grid).toBeGreaterThan(scroll);
    expect(bottomBar).toBeGreaterThan(grid);
    // The wrapper does not scroll; the card area does.
    const wrapperTag = markup.slice(markup.lastIndexOf('<div', wrapper), wrapper);
    expect(wrapperTag).toContain('overflow:hidden');
    const scrollTag = markup.slice(markup.lastIndexOf('<div', scroll), scroll);
    expect(scrollTag).toContain('overflow-y:auto');
  });

  it('keeps every card of a large page in the shared bar cache', () => {
    const source = scannerSource();
    expect(source).toContain('useState<PatternCardPageSize>(DEFAULT_PATTERN_CARD_PAGE_SIZE)');
    expect(source).toContain('Math.max(SHARED_BAR_CACHE_MAX_ENTRIES, currentPageKeys.length)');
  });
});

describe('SA-1 Fix 5: one compact Results toolbar', () => {
  it('puts the controls on one toolbar row with Pattern Map, Statistics and warnings collapsed by default', () => {
    const source = scannerSource();
    expect(source).toContain('const [patternMapPanelOpen, setPatternMapPanelOpen] = useState(false);');
    expect(source).toContain('const [patternStatsExpanded, setPatternStatsExpanded] = useState(false);');

    const toolbarStart = source.indexOf('data-testid="scanner-results-toolbar"');
    const toolsRow = source.indexOf('<div style={resultsToolsRowStyle}>');
    expect(toolbarStart).toBeGreaterThan(-1);
    expect(toolsRow).toBeGreaterThan(toolbarStart);
    const toolbar = source.slice(toolbarStart, toolsRow);
    for (const id of [
      'scanner-stage-summary-strip',
      'scanner-results-layout-toggle',
      'scanner-card-size-toggle',
      'scanner-results-filters',
      'scanner-reset-filters-button',
      'scanner-pattern-map-toggle',
      'scanner-statistics-toggle',
      'scanner-price-basis-label',
    ]) {
      expect(toolbar, id).toContain(`data-testid="${id}"`);
    }
    expect(toolbar).toContain('Showing {displayedResults.length} of {results.length} matches');

    // The panels open below the toolbar only when toggled.
    expect(source).toContain('{patternMapPanelOpen && historicalPatternResultCount > 0 ? (');
    expect(source).toContain('{patternStatsExpanded && chartPatternResults.length > 0 ? (');
    // The data warnings have a section of their own; only a button stays here.
    expect(toolbar).toContain("renderWarningsButton('scanner-data-warnings-badge')");
    const map = source.indexOf('data-testid="scanner-historical-pattern-map"');
    const stats = source.indexOf('data-testid="scanner-pattern-outcome-stats"');
    expect(map).toBeGreaterThan(toolsRow);
    expect(stats).toBeGreaterThan(map);
  });
});

describe('SA-1 Fix 4: compact floating-window title bar', () => {
  it('uses a ~28px header with 22px buttons and a 12px title', () => {
    const source = readFileSync(resolve(process.cwd(), 'src/components/FloatingWindow.tsx'), 'utf8');
    expect(source).toMatch(/const headerStyle[^}]*padding: '3px 8px',/);
    expect(source).toMatch(/const titleStyle[^}]*fontSize: 12,/);
    expect(source).toMatch(/const actionButtonStyle[^}]*minWidth: 22,[^}]*height: 22,/);
    // A window that is as tall as its contents has nothing to maximize.
    expect(source).toContain('onDoubleClick={() => (isMaximized ? restoreWindow(id) : autoHeight ? undefined : maximizeWindow(id))}');
  });
});

describe('SA-2: Results compaction', () => {
  it('can hand the pagination bar to the host toolbar', () => {
    const bare = renderGrid(30, 12, false);
    expect(bare).not.toContain('data-testid="pattern-card-pagination"');
    expect(bare).toContain('data-testid="pattern-card-pagination-bottom"');
    expect(bare).toContain('data-testid="pattern-card-scroll"');
    const wrapper = bare.indexOf('data-testid="pattern-card-grid-wrapper"');
    expect(bare.slice(bare.lastIndexOf('<div', wrapper), wrapper)).toContain('border:none');

    const toolbar = renderToStaticMarkup(createElement(PatternCardPagination, {
      paged: { page: 2, pageSize: 24, totalItems: 30, totalPages: 2, startIndex: 24, endIndex: 30 },
      position: 'toolbar',
      onPageChange: () => {},
      onPageSizeChange: () => {},
    }));
    expect(toolbar).toContain('data-testid="scanner-card-pagination"');
    expect(toolbar).toContain('data-testid="scanner-card-page-size"');
    expect(toolbar).toContain('data-testid="pattern-card-next-toolbar"');
  });

  it('puts the card pagination on the Results toolbar and trims the header and padding', () => {
    const source = scannerSource();
    const toolbarStart = source.indexOf('data-testid="scanner-results-toolbar"');
    const toolsRow = source.indexOf('<div style={resultsToolsRowStyle}>');
    const toolbar = source.slice(toolbarStart, toolsRow);
    expect(toolbar).toContain('<PatternCardPagination');
    expect(toolbar).toContain('position="toolbar"');
    expect(source).toContain('showTopPagination={false}');
    expect(source).toContain("{activeSection === 'results' ? null : activeSection === 'market-movers' ? (");
    expect(source).toContain("activeInstrument && activeSection !== 'results'");
    expect(source).toContain("<div style={activeSection === 'results' ? resultsWorkspaceStyle : workspaceStyle}>");
    expect(source).toMatch(/const resultsWorkspaceStyle[^}]*padding: '8px 10px',/);
  });
});
