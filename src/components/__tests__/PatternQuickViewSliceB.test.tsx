import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { PatternChartCard, PatternMiniChartSvg } from '@/components/PatternChartCard';
import {
  PatternQuickViewPanel,
  QUICK_VIEW_CHART_WIDTH,
  QUICK_VIEW_MAX_BARS,
  buildQuickViewScene,
  resolveQuickViewStep,
} from '@/components/PatternQuickView';
import { getInstrumentBarsKey } from '@/features/chartPatterns/outcomeStats';
import { buildMiniChartCardScene, sliceMiniChartBars } from '@/features/scanner/miniChartCardGeometry';
import type { EodBar, ScannerResult } from '@/features/scanner/types';

function makeBars(count: number, symbol = 'SBIN'): EodBar[] {
  const startMs = Date.UTC(2025, 0, 1);
  return Array.from({ length: count }, (_, i) => {
    const base = 100 + Math.sin(i / 7) * 5 + i * 0.1;
    return {
      symbol,
      date: new Date(startMs + i * 86_400_000).toISOString().slice(0, 10),
      open: base,
      high: base + 2,
      low: base - 2,
      close: base + (i % 2 === 0 ? 1 : -1),
      volume: 100_000,
    };
  });
}

function makeResult(bars: readonly EodBar[], symbol: string, startIdx: number, endIdx: number): ScannerResult {
  return {
    symbol,
    exchange: 'NSE',
    scannerId: 'chart_ascending_triangle',
    scannerName: 'Ascending Triangle',
    categoryId: 'chart_patterns',
    categoryName: 'Chart Patterns',
    date: bars[endIdx]!.date,
    matched: true,
    direction: 'bullish',
    score: 81,
    reasons: [],
    values: {},
    generatedAt: '2026-12-16T00:00:00.000Z',
    chartPattern: {
      family: 'continuation',
      confidence: 80,
      qualityScore: 81,
      patternScale: 'medium',
      patternSpanBars: endIdx - startIdx + 1,
      patternStartDate: bars[startIdx]!.date,
      patternEndDate: bars[endIdx]!.date,
      breakoutLevel: 112.5,
      targetPrice: 121.25,
      stopLossPrice: 101.5,
      lifecycle: { stage: 'breakout' },
    },
  } as unknown as ScannerResult;
}

const keyOf = (result: ScannerResult) => `${result.exchange}:${result.symbol}:${result.scannerId}:${result.date}`;

describe('Slice B: card quick view', () => {
  const bars = makeBars(400);
  const result = makeResult(bars, 'SBIN', 300, 340);

  it('keeps the card window unchanged and gives the quick view more context', () => {
    const card = sliceMiniChartBars(bars, result);
    expect(card.startIndex).toBe(300 - 12);
    expect(card.endIndex).toBe(340 + 12);

    const wide = sliceMiniChartBars(bars, result, QUICK_VIEW_MAX_BARS, { padBefore: 40, padAfter: 20 });
    expect(wide.startIndex).toBe(300 - 40);
    expect(wide.endIndex).toBe(340 + 20);

    // Undated patterns: the card keeps 10 bars after and 80 in all.
    const undated = { ...result, chartPattern: undefined } as ScannerResult;
    const undatedCard = sliceMiniChartBars(bars, undated);
    expect(undatedCard.endIndex - undatedCard.startIndex + 1).toBe(80);
    const undatedWide = sliceMiniChartBars(bars, undated, QUICK_VIEW_MAX_BARS, { fallbackBars: 160, padAfter: 20 });
    expect(undatedWide.endIndex - undatedWide.startIndex + 1).toBe(160);
  });

  it('caps the quick view window at its bar limit and draws at the quick-view size', () => {
    const longResult = makeResult(bars, 'SBIN', 20, 360);
    const scene = buildQuickViewScene(bars, longResult, false)!;
    expect(scene.barCount).toBe(QUICK_VIEW_MAX_BARS);
    expect(scene.width).toBe(QUICK_VIEW_CHART_WIDTH);
    expect(buildQuickViewScene(undefined, longResult, false)).toBeNull();
  });

  it('steps Prev/Next through the card list and moves to the page that holds the result', () => {
    const results = Array.from({ length: 25 }, (_, i) => makeResult(bars, `S${i}`, 300, 340));
    expect(resolveQuickViewStep(results, keyOf, keyOf(results[11]!), 1, 12)).toEqual({
      key: keyOf(results[12]!),
      index: 12,
      page: 2,
    });
    expect(resolveQuickViewStep(results, keyOf, keyOf(results[12]!), -1, 12)?.page).toBe(1);
    expect(resolveQuickViewStep(results, keyOf, keyOf(results[0]!), -1, 12)).toBeNull();
    expect(resolveQuickViewStep(results, keyOf, keyOf(results[24]!), 1, 12)).toBeNull();
    expect(resolveQuickViewStep(results, keyOf, 'missing', 1, 12)).toBeNull();
  });

  it('renders the dialog with the chart, figures, position and actions', () => {
    const results = [makeResult(bars, 'AAA', 300, 340), result, makeResult(bars, 'ZZZ', 300, 340)];
    const barsMap = new Map([[getInstrumentBarsKey('NSE', 'SBIN'), bars]]);
    const markup = renderToStaticMarkup(
      <PatternQuickViewPanel
        results={results}
        resultKey={keyOf(result)}
        getResultKey={keyOf}
        pageSize={12}
        barsMap={barsMap}
        lightTheme={false}
        editableWatchlists={[]}
        onNavigate={vi.fn()}
        onClose={vi.fn()}
        onOpenChart={vi.fn()}
        onCreateAlert={vi.fn()}
        onAddToWatchlist={vi.fn()}
      />,
    );
    expect(markup).toContain('role="dialog"');
    expect(markup).toContain('aria-modal="true"');
    expect(markup).toContain('NSE:SBIN');
    expect(markup).toContain('data-testid="pattern-quick-view-svg"');
    expect(markup).toContain('2 / 3');
    for (const text of ['Q81', '112.50', '121.25', '101.50', 'Pattern start', 'Signal date']) {
      expect(markup).toContain(text);
    }
    for (const id of ['pattern-quick-view-prev', 'pattern-quick-view-next', 'pattern-quick-view-close',
      'pattern-quick-view-open-chart', 'pattern-quick-view-alert', 'scanner-add-watchlist-select']) {
      expect(markup).toContain(`data-testid="${id}"`);
    }
    expect(markup).not.toMatch(/disabled=""[^>]*data-testid="pattern-quick-view-(prev|next)"/);
  });

  it('shows a placeholder while bars load and disables Prev at the start', () => {
    const results = [result];
    const markup = renderToStaticMarkup(
      <PatternQuickViewPanel
        results={results}
        resultKey={keyOf(result)}
        getResultKey={keyOf}
        pageSize={12}
        barsMap={new Map()}
        loadingKeys={new Set([getInstrumentBarsKey('NSE', 'SBIN')])}
        lightTheme={false}
        onNavigate={vi.fn()}
        onClose={vi.fn()}
        onOpenChart={vi.fn()}
      />,
    );
    expect(markup).toContain('Loading EOD chart...');
    expect(markup).toMatch(/disabled=""[^>]*data-testid="pattern-quick-view-prev"/);
  });

  it('the card chart opens the quick view and still draws the same SVG', () => {
    const scene = buildMiniChartCardScene(bars, result)!;
    const svg = renderToStaticMarkup(
      <PatternMiniChartSvg scene={scene} label="NSE:SBIN Ascending Triangle preview chart" />,
    );
    expect(svg).toContain('data-testid="pattern-card-svg"');
    expect(svg).toContain('height="132"');
    expect(svg).not.toContain('font-size="11"');

    const plain = renderToStaticMarkup(
      <PatternChartCard result={result} bars={bars} lightTheme={false} onOpenChart={vi.fn()} />,
    );
    expect(plain).toContain(svg);
    expect(plain).not.toContain('card-quick-view-button');

    const withQuickView = renderToStaticMarkup(
      <PatternChartCard result={result} bars={bars} lightTheme={false} onOpenChart={vi.fn()} onQuickView={vi.fn()} />,
    );
    expect(withQuickView).toContain('data-testid="card-quick-view-button"');
    expect(withQuickView).toContain('title="Quick view"');
    expect(withQuickView).toContain(svg);
  });

  it('wires the quick view into the Scanner card grid', () => {
    const grid = readFileSync(resolve(process.cwd(), 'src/components/PatternChartCardGrid.tsx'), 'utf8');
    expect(grid).toContain('onQuickView={onQuickView}');
    const scanner = readFileSync(resolve(process.cwd(), 'src/components/ScannerWindow.tsx'), 'utf8');
    expect(scanner).toContain('setQuickViewKey(scannerResultKey(result));');
    // Review item 4: an open quick view is brought in front of the Scanner with the new card.
    expect(scanner).toContain('raiseOpenWindow(PATTERN_QUICK_VIEW_WINDOW_ID);');
    expect(scanner).toContain('<PatternQuickView');
    expect(scanner).toContain('setCardPage(step.page);');
    expect(scanner).toContain("resultsLayout === 'cards'");
  });
});
