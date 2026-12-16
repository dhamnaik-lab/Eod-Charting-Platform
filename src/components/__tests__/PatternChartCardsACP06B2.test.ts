import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement, isValidElement, type ReactElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { PatternChartCard } from '@/components/PatternChartCard';
import { PatternChartCardGrid } from '@/components/PatternChartCardGrid';
import {
  MINI_CHART_MAX_BARS,
  buildMiniChartCardScene,
  mergeBoundedBarCache,
  paginatePatternResults,
  resolveMiniCardLifecycleStyle,
  sliceMiniChartBars,
} from '@/features/scanner/miniChartCardGeometry';
import type { ChartPatternLifecycleStage } from '@/features/chartPatterns/types';
import type { EodBar, ScannerResult } from '@/features/scanner/types';

function makeBars(count: number, symbol = 'RELIANCE'): EodBar[] {
  const startMs = Date.UTC(2026, 0, 1);
  return Array.from({ length: count }, (_, i) => {
    const date = new Date(startMs + i * 86_400_000).toISOString().slice(0, 10);
    const base = 100 + Math.sin(i / 8) * 6 + i * 0.2;
    return {
      symbol,
      date,
      open: Number(base.toFixed(2)),
      high: Number((base + 3).toFixed(2)),
      low: Number((base - 2.5).toFixed(2)),
      close: Number((base + (i % 2 === 0 ? 1.2 : -0.8)).toFixed(2)),
      volume: 100_000 + i * 1_000,
    };
  });
}

function makePatternResult(
  bars: readonly EodBar[],
  options: {
    symbol?: string;
    scannerId?: string;
    scannerName?: string;
    stage?: ChartPatternLifecycleStage;
    startIdx?: number;
    endIdx?: number;
    breakoutDistancePct?: number;
  } = {},
): ScannerResult {
  const startIdx = options.startIdx ?? Math.max(0, bars.length - 40);
  const endIdx = options.endIdx ?? bars.length - 1;
  const startDate = bars[startIdx]!.date;
  const endDate = bars[endIdx]!.date;
  const highLevel = bars[endIdx]!.high + 2;
  const lowLevel = bars[startIdx]!.low - 1;

  return {
    symbol: options.symbol ?? 'RELIANCE',
    exchange: 'NSE',
    scannerId: options.scannerId ?? 'chart_ascending_triangle',
    scannerName: options.scannerName ?? 'Ascending Triangle',
    categoryId: 'chart_patterns',
    categoryName: 'Chart Patterns',
    date: endDate,
    matched: true,
    direction: 'bullish',
    score: 84,
    reasons: ['Ascending triangle structure'],
    values: { breakout_level: highLevel },
    generatedAt: '2026-12-15T00:00:00.000Z',
    chartPattern: {
      family: 'continuation',
      confidence: 80,
      qualityScore: 84,
      patternScale: 'medium',
      patternSpanBars: endIdx - startIdx + 1,
      patternStartDate: startDate,
      patternEndDate: endDate,
      breakoutLevel: highLevel,
      resistanceLevel: highLevel,
      supportLevel: lowLevel,
      targetPrice: highLevel + 8,
      stopLossPrice: lowLevel,
      lifecycle: options.stage
        ? {
            stage: options.stage,
            asOfDate: endDate,
            ...(typeof options.breakoutDistancePct === 'number'
              ? { breakoutDistancePct: options.breakoutDistancePct }
              : {}),
          }
        : undefined,
      geometry: {
        family: 'triangle',
        zones: [
          {
            id: 'base-zone',
            role: 'pattern-span',
            startDate,
            endDate,
            low: lowLevel,
            high: highLevel,
          },
        ],
        trendLines: [
          {
            id: 'upper',
            role: 'resistance',
            start: { date: startDate, price: highLevel },
            end: { date: endDate, price: highLevel },
          },
          {
            id: 'lower',
            role: 'support',
            start: { date: startDate, price: lowLevel },
            end: { date: endDate, price: highLevel - 2 },
          },
        ],
        pivotMarkers: [
          { id: 'p1', label: 'L1', kind: 'low', date: startDate, price: lowLevel },
          { id: 'bo', label: 'BO', kind: 'high', role: 'breakout', date: endDate, price: highLevel },
        ],
      },
    },
  };
}

type ElementProps = {
  children?: ReactNode;
  disabled?: boolean;
  onClick?: () => void;
  onChange?: (event: { target: { value: string } }) => void;
  'data-testid'?: string;
};

function collectElements(
  node: ReactNode,
  predicate: (el: ReactElement<ElementProps>) => boolean,
): ReactElement<ElementProps>[] {
  const matches: ReactElement<ElementProps>[] = [];
  const visit = (current: ReactNode) => {
    if (Array.isArray(current)) {
      current.forEach(visit);
      return;
    }
    if (!isValidElement(current)) return;
    const element = current as ReactElement<ElementProps>;
    if (predicate(element)) matches.push(element);
    if (element.props.children !== undefined) visit(element.props.children);
  };
  visit(node);
  return matches;
}

describe('ACP-06B2: Paginated Miniature Chart Cards', () => {
  it('slices focused EOD windows around pattern spans and enforces MINI_CHART_MAX_BARS cap', () => {
    const longBars = makeBars(300);
    const mediumResult = makePatternResult(longBars, { startIdx: 120, endIdx: 160 });
    const mediumSlice = sliceMiniChartBars(longBars, mediumResult);
    expect(mediumSlice.startIndex).toBe(108);
    expect(mediumSlice.endIndex).toBe(172);
    expect(mediumSlice.bars.length).toBe(65);

    const majorResult = makePatternResult(longBars, { startIdx: 20, endIdx: 260 });
    const majorSlice = sliceMiniChartBars(longBars, majorResult);
    expect(majorSlice.bars.length).toBe(MINI_CHART_MAX_BARS);
    expect(majorSlice.endIndex).toBe(272);
  });

  it('projects SVG candles, zones, trendlines, levels, and lifecycle-aware styling', () => {
    const bars = makeBars(80);
    const developing = makePatternResult(bars, {
      stage: 'near-breakout',
      breakoutDistancePct: 1.2,
    });
    const devScene = buildMiniChartCardScene(bars, developing);
    expect(devScene).not.toBeNull();
    expect(devScene!.candles.length).toBeGreaterThanOrEqual(40);
    expect(devScene!.zones).toHaveLength(1);
    expect(devScene!.trendLines).toHaveLength(2);
    expect(devScene!.style.isDeveloping).toBe(true);
    expect(devScene!.style.strokeDasharray).toBe('4,3');
    // Developing patterns suppress premature breakout pivot markers
    expect(devScene!.pivotDots.some((dot) => dot.isBreakout)).toBe(false);

    const confirmed = makePatternResult(bars, { stage: 'confirmed' });
    const confScene = buildMiniChartCardScene(bars, confirmed);
    expect(confScene!.style.isDeveloping).toBe(false);
    expect(confScene!.style.strokeDasharray).toBeUndefined();
    expect(confScene!.pivotDots.some((dot) => dot.isBreakout)).toBe(true);

    const failedStyle = resolveMiniCardLifecycleStyle('bullish', 'failed');
    expect(failedStyle.isTerminal).toBe(true);
    expect(failedStyle.stroke).toBe('#a8646a');
    expect(failedStyle.strokeDasharray).toBe('2,2');
  });

  it('paginates results cleanly and enforces bounded LRU bar cache eviction', () => {
    const items = Array.from({ length: 25 }, (_, i) => i + 1);
    const page1 = paginatePatternResults(items, 1, 12);
    expect(page1.items).toHaveLength(12);
    expect(page1.totalPages).toBe(3);
    expect(page1.startIndex).toBe(0);
    expect(page1.endIndex).toBe(12);

    const clamped = paginatePatternResults(items, 99, 12);
    expect(clamped.page).toBe(3);
    expect(clamped.items).toEqual([25]);

    const cache1 = new Map<string, EodBar[]>([
      ['NSE:A', makeBars(2, 'A')],
      ['NSE:B', makeBars(2, 'B')],
      ['NSE:C', makeBars(2, 'C')],
    ]);
    const merged = mergeBoundedBarCache(
      cache1,
      new Map([
        ['NSE:A', makeBars(3, 'A')], // refresh A
        ['NSE:D', makeBars(2, 'D')],
      ]),
      3,
    );
    expect([...merged.keys()]).toEqual(['NSE:C', 'NSE:A', 'NSE:D']);
  });

  it('renders PatternChartCard SVG, badges, placeholders, and wires Open Chart / Alert callbacks', () => {
    const bars = makeBars(70);
    const result = makePatternResult(bars, { stage: 'near-breakout', breakoutDistancePct: 1.3 });

    const markup = renderToStaticMarkup(
      createElement(PatternChartCard, {
        result,
        bars,
        onOpenChart: vi.fn(),
        onCreateAlert: vi.fn(),
      }),
    );
    expect(markup).toContain('data-testid="pattern-chart-card"');
    expect(markup).toContain('data-testid="pattern-card-svg"');
    expect(markup).toContain('NSE:RELIANCE');
    expect(markup).toContain('Ascending Triangle');
    expect(markup).toContain('Near Breakout');
    expect(markup).toContain('Q84');
    expect(markup).toContain('Dist 1.3%');

    const loadingMarkup = renderToStaticMarkup(
      createElement(PatternChartCard, {
        result,
        loading: true,
        onOpenChart: vi.fn(),
      }),
    );
    expect(loadingMarkup).toContain('Loading EOD chart preview...');

    const onOpenChart = vi.fn();
    const onCreateAlert = vi.fn();
    const tree = PatternChartCard({
      result,
      bars,
      onOpenChart,
      onCreateAlert,
    });
    const openBtn = collectElements(tree, (el) => el.props['data-testid'] === 'card-open-chart-button')[0]!;
    const alertBtn = collectElements(tree, (el) => el.props['data-testid'] === 'card-create-alert-button')[0]!;
    openBtn.props.onClick?.();
    alertBtn.props.onClick?.();
    expect(onOpenChart).toHaveBeenCalledWith(result);
    expect(onCreateAlert).toHaveBeenCalledWith(result);
  });

  it('renders PatternChartCardGrid pagination, page switching, and empty state', () => {
    const emptyMarkup = renderToStaticMarkup(
      createElement(PatternChartCardGrid, {
        results: [],
        totalUnfilteredCount: 0,
        barsMap: new Map(),
        page: 1,
        pageSize: 12,
        getResultKey: (r) => `${r.symbol}:${r.date}`,
        onPageChange: vi.fn(),
        onPageSizeChange: vi.fn(),
        onOpenChart: vi.fn(),
      }),
    );
    expect(emptyMarkup).toContain('No scanner matches yet.');

    const bars = makeBars(50);
    const results = Array.from({ length: 15 }, (_, idx) =>
      makePatternResult(bars, { symbol: `SYM${idx + 1}`, stage: 'confirmed' }),
    );
    const onPageChange = vi.fn();
    const onPageSizeChange = vi.fn();
    const tree = PatternChartCardGrid({
      results,
      totalUnfilteredCount: 15,
      barsMap: new Map([['NSE:SYM1', bars]]),
      page: 1,
      pageSize: 12,
      getResultKey: (r) => `${r.exchange}:${r.symbol}:${r.date}`,
      onPageChange,
      onPageSizeChange,
      onOpenChart: vi.fn(),
    });

    const cards = collectElements(tree, (el) => el.type === PatternChartCard);
    expect(cards).toHaveLength(12);

    const prevBtn = collectElements(tree, (el) => el.props['data-testid'] === 'pattern-card-prev-top')[0]!;
    const nextBtn = collectElements(tree, (el) => el.props['data-testid'] === 'pattern-card-next-top')[0]!;
    const sizeSelect = collectElements(tree, (el) => el.props['data-testid'] === 'pattern-card-page-size')[0]!;
    expect(prevBtn.props.disabled).toBe(true);
    expect(nextBtn.props.disabled).toBe(false);

    nextBtn.props.onClick?.();
    sizeSelect.props.onChange?.({ target: { value: '24' } });
    expect(onPageChange).toHaveBeenCalledWith(2);
    expect(onPageSizeChange).toHaveBeenCalledWith(24);
  });

  it('wires Chart Cards layout toggle, lazy DB-guarded hydration, and shared bar cache into ScannerWindow.tsx', () => {
    const source = readFileSync(resolve(process.cwd(), 'src/components/ScannerWindow.tsx'), 'utf8');
    expect(source).toContain('scanner-results-layout-toggle');
    expect(source).toContain('scanner-layout-cards-button');
    expect(source).toContain('<PatternChartCardGrid');
    expect(source).toContain('mergeBoundedBarCache');
    expect(source).toContain('cardBarsHydrationIdRef');
  });
});
