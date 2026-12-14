import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement, isValidElement, type ReactElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { HistoricalPatternExplorer } from '@/components/HistoricalPatternExplorer';
import type { OHLCBar } from '@/engine/types';
import {
  buildExplorerScannerChartOverlay,
  buildHistoricalPatternEpisodes,
  computeCenteredViewportStart,
  EXPLORER_OVERLAY_ID_PREFIX,
  isOverlayInPatternMapEntries,
  resolveActiveEpisodeIndex,
  shouldShowHistoricalPatternExplorer,
  stepHistoricalPatternIndex,
  type HistoricalPatternEpisode,
  type HistoricalPatternExplorerContext,
} from '@/features/scanner/historicalPatternExplorer';
import {
  buildScannerPatternMapEntries,
  DEFAULT_SCANNER_PATTERN_MAP_FILTERS,
  type ScannerPatternMapEntry,
} from '@/features/scanner/scannerPatternMap';
import type { ScannerDefinition, ScannerResult } from '@/features/scanner/types';
import type { ScannerChartOverlay } from '@/store/uiStore';

const instrument = { exchange: 'NSE', symbol: 'RELIANCE' };
const context: HistoricalPatternExplorerContext = {
  instrument,
  timeframe: 'D',
  databasePath: 'DB_MAIN',
};

const bars: OHLCBar[] = Array.from({ length: 120 }, (_, i) => {
  const month = Math.floor(i / 28) + 1;
  const day = (i % 28) + 1;
  return {
    date: `2026-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`,
    timestamp: Date.UTC(2026, month - 1, day),
    open: 100 + i,
    high: 104 + i,
    low: 98 + i,
    close: 102 + i,
    volume: 100_000,
  };
});

function makeMapEntry(overrides: Partial<ScannerPatternMapEntry> = {}): ScannerPatternMapEntry {
  return {
    id: 'scanner-map:NSE:RELIANCE:chart_double_bottom:2026-02-05:2026-01-18',
    resultKey: 'NSE:RELIANCE:chart_double_bottom:2026-02-05:2026-01-18',
    instrument,
    date: '2026-02-05',
    patternStartDate: '2026-01-18',
    scannerName: 'Double Bottom',
    scannerId: 'chart_double_bottom',
    priceBasis: { adjusted: true, includeDividendAdjustments: true, includeRightsAdjustments: true },
    databasePath: 'DB_MAIN',
    contextBars: 260,
    timeframe: 'D',
    direction: 'bullish',
    score: 78,
    lifecycleStage: 'target-reached',
    levels: [{ label: 'Breakout', value: 135 }],
    geometry: {
      family: 'double-top-bottom',
      pivotMarkers: [
        { id: 'p1', label: 'B1', kind: 'low', date: '2026-01-18', price: 110 },
        { id: 'p2', label: 'BO', kind: 'high', role: 'breakout', date: '2026-02-05', price: 135 },
      ],
    },
    editable: false,
    family: 'reversal',
    priority: 2,
    status: 'confirmed',
    ...overrides,
  };
}

function makeOverlay(overrides: Partial<ScannerChartOverlay> = {}): ScannerChartOverlay {
  return {
    id: 'NSE:RELIANCE:chart_cup_handle:2026-04-02:1700000000000',
    instrument,
    date: '2026-04-02',
    scannerName: 'Cup & Handle',
    scannerId: 'chart_cup_handle',
    priceBasis: { adjusted: true, includeDividendAdjustments: true, includeRightsAdjustments: true },
    databasePath: 'DB_MAIN',
    contextBars: 260,
    timeframe: 'D',
    direction: 'bullish',
    score: 84,
    lifecycleStage: 'near-breakout',
    breakoutDistancePct: 1.4,
    levels: [{ label: 'Breakout', value: 210 }],
    geometry: {
      family: 'cup-handle',
      trendLines: [
        {
          id: 'rim',
          role: 'resistance',
          start: { date: '2026-03-10', price: 210 },
          end: { date: '2026-04-02', price: 210 },
        },
      ],
    },
    editable: false,
    ...overrides,
  };
}

type ElementProps = {
  children?: ReactNode;
  disabled?: boolean;
  onClick?: (event: { stopPropagation: () => void }) => void;
  onMouseDown?: (event: { stopPropagation: () => void }) => void;
  onDoubleClick?: (event: { stopPropagation: () => void }) => void;
  onWheel?: (event: { stopPropagation: () => void }) => void;
  'aria-label'?: string;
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
    if (!isValidElement(current)) {
      return;
    }
    const element = current as ReactElement<ElementProps>;
    if (predicate(element)) {
      matches.push(element);
    }
    if (element.props.children !== undefined) {
      visit(element.props.children);
    }
  };
  visit(node);
  return matches;
}

describe('ACP-08 Historical Pattern Explorer', () => {
  it('preserves pattern qualityScore in scannerPatternMap entries', () => {
    const def: ScannerDefinition = {
      id: 'chart_cup_handle',
      name: 'Cup & Handle',
      categoryId: 'chart_patterns',
      categoryName: 'Chart Patterns',
      priority: 1,
      scannerType: 'pattern',
      description: 'Cup and handle',
      logicText: 'Cup and handle',
      requiredData: ['ohlcv'],
      suggestedOutputColumns: [],
      implementationStatus: 'ready_for_engine',
    };
    const result: ScannerResult = {
      exchange: 'NSE',
      symbol: 'RELIANCE',
      scannerId: 'chart_cup_handle',
      scannerName: 'Cup & Handle',
      categoryId: 'chart_patterns',
      categoryName: 'Chart Patterns',
      date: '2026-04-02',
      matched: true,
      direction: 'bullish',
      score: 65,
      history: {
        firstMatchedDate: '2026-04-02',
        lastMatchedDate: '2026-04-02',
        matchCount: 1,
      },
      generatedAt: '2026-04-02T00:00:00Z',
      chartPattern: {
        family: 'continuation',
        confidence: 72,
        qualityScore: 89,
        patternStartDate: '2026-03-10',
        patternEndDate: '2026-04-02',
        lifecycle: {
          stage: 'near-breakout',
          asOfDate: '2026-04-02',
          breakoutDistancePct: 1.4,
        },
      },
    };
    const entries = buildScannerPatternMapEntries(
      [result],
      new Map([[def.id, def]]),
      DEFAULT_SCANNER_PATTERN_MAP_FILTERS,
      { timeframe: 'D', databasePath: 'DB_MAIN' },
    );
    expect(entries).toHaveLength(1);
    expect(entries[0].score).toBe(89);
    expect(entries[0].lifecycleStage).toBe('near-breakout');
    expect(entries[0].breakoutDistancePct).toBe(1.4);
  });

  it('aggregates, deduplicates, sorts chronologically, and isolates by instrument/timeframe/database', () => {
    const oldEntry = makeMapEntry({ id: 'map-old', date: '2026-01-25', scannerName: 'Flag', scannerId: 'chart_bull_flag' });
    const midEntry = makeMapEntry({ id: 'map-mid', date: '2026-02-20' });
    const wrongSymbol = makeMapEntry({ id: 'wrong-sym', instrument: { exchange: 'NSE', symbol: 'TCS' } });
    const wrongTimeframe = makeMapEntry({ id: 'wrong-tf', timeframe: 'W' });
    const wrongDatabase = makeMapEntry({ id: 'wrong-db', databasePath: 'DB_OTHER' });

    const primaryOverlay = makeOverlay(); // 2026-04-02 Cup & Handle, inferred patternStartDate 2026-03-10
    const explorerActiveOverlay: ScannerChartOverlay = {
      ...makeOverlay({
        id: `${EXPLORER_OVERLAY_ID_PREFIX}map-old:99`,
        date: '2026-01-25',
        scannerId: 'chart_bull_flag',
        scannerName: 'Flag',
      }),
    };

    const episodes = buildHistoricalPatternEpisodes({
      mapEntries: [midEntry, wrongSymbol, oldEntry, wrongTimeframe, wrongDatabase],
      primaryOverlay,
      activeOverlay: explorerActiveOverlay,
      context,
    });

    expect(episodes.map((e) => `${e.date}:${e.scannerId}`)).toEqual([
      '2026-01-25:chart_bull_flag',
      '2026-02-20:chart_double_bottom',
      '2026-04-02:chart_cup_handle',
    ]);
    expect(episodes[2].patternStartDate).toBe('2026-03-10');
    expect(isOverlayInPatternMapEntries(makeOverlay({ date: '2026-02-20', scannerId: 'chart_double_bottom', scannerName: 'Double Bottom' }), [midEntry], context)).toBe(true);
    expect(isOverlayInPatternMapEntries(primaryOverlay, [midEntry], context)).toBe(false);
  });

  it('resolves active episode index and clamps prev/next/latest stepping including single-episode mode', () => {
    const ep1 = buildHistoricalPatternEpisodes({
      mapEntries: [makeMapEntry({ id: 'e1', date: '2026-01-20', scannerId: 'chart_a', scannerName: 'A' })],
      primaryOverlay: null,
      activeOverlay: null,
      context,
    })[0];
    const ep2 = buildHistoricalPatternEpisodes({
      mapEntries: [makeMapEntry({ id: 'e2', date: '2026-02-20', scannerId: 'chart_b', scannerName: 'B' })],
      primaryOverlay: null,
      activeOverlay: null,
      context,
    })[0];
    const ep3 = buildHistoricalPatternEpisodes({
      mapEntries: [],
      primaryOverlay: makeOverlay({ date: '2026-04-02' }),
      activeOverlay: null,
      context,
    })[0];
    const episodes = [ep1, ep2, ep3];

    expect(resolveActiveEpisodeIndex(episodes, null, null)).toBe(2);
    expect(resolveActiveEpisodeIndex(episodes, 'e2', null)).toBe(1);
    expect(
      resolveActiveEpisodeIndex(episodes, 'e2', {
        ...makeOverlay(),
        id: `${EXPLORER_OVERLAY_ID_PREFIX}e1:1234`,
        date: '2026-01-20',
        scannerId: 'chart_a',
        scannerName: 'A',
      }),
    ).toBe(0);

    expect(stepHistoricalPatternIndex(2, 3, 'prev')).toBe(1);
    expect(stepHistoricalPatternIndex(0, 3, 'prev')).toBe(0);
    expect(stepHistoricalPatternIndex(1, 3, 'next')).toBe(2);
    expect(stepHistoricalPatternIndex(2, 3, 'next')).toBe(2);
    expect(stepHistoricalPatternIndex(0, 3, 'latest')).toBe(2);

    // Latest-only single-episode boundary
    expect(stepHistoricalPatternIndex(0, 1, 'prev')).toBe(0);
    expect(stepHistoricalPatternIndex(0, 1, 'next')).toBe(0);
    expect(stepHistoricalPatternIndex(0, 1, 'latest')).toBe(0);
    expect(stepHistoricalPatternIndex(-1, 0, 'latest')).toBe(-1);
  });

  it('centers viewport on pattern midpoint or breakout bar and clamps without changing visibleSpan', () => {
    // Pattern from index 40 (2026-02-13) to index 55 (2026-02-28): span 15 <= 0.8 * 60 = 48 -> midpoint 47
    const fitStart = computeCenteredViewportStart(
      bars,
      { date: bars[55].date, patternStartDate: bars[40].date },
      60,
      90,
    );
    expect(fitStart).toBe(47 - 30);

    // Wide pattern from index 10 to index 80: span 70 > 0.8 * 40 = 32 -> centers on endIdx 80
    const wideStart = computeCenteredViewportStart(
      bars,
      { date: bars[80].date, patternStartDate: bars[10].date },
      40,
      90,
    );
    expect(wideStart).toBe(80 - 20);

    // Clamps to [0, maxScrollStart]
    expect(
      computeCenteredViewportStart(bars, { date: bars[4].date, patternStartDate: bars[1].date }, 40, 80),
    ).toBe(0);
    expect(
      computeCenteredViewportStart(bars, { date: bars[118].date, patternStartDate: bars[112].date }, 40, 80),
    ).toBe(80);
    expect(computeCenteredViewportStart([], { date: '2026-04-02' }, 40, 80)).toBeNull();
  });

  it('builds non-editable explorer overlays preserving lifecycle, breakoutDistancePct, and priceBasis', () => {
    const rangeEpisode: HistoricalPatternEpisode = {
      id: 'range-ep',
      source: 'overlay',
      mapEntryId: null,
      instrument,
      date: '2026-04-02',
      patternStartDate: '2026-03-10',
      scannerName: 'Rectangle Box',
      scannerId: 'chart_rectangle_bullish',
      priceBasis: { adjusted: false, includeDividendAdjustments: false, includeRightsAdjustments: false },
      databasePath: 'DB_MAIN',
      contextBars: 520,
      timeframe: 'D',
      direction: 'bullish',
      score: 81,
      lifecycleStage: 'retest',
      breakoutDistancePct: 0.8,
      levels: [{ label: 'Resistance', value: 210 }],
      geometry: {
        family: 'range',
        zones: [
          {
            id: 'box',
            role: 'pattern-span',
            startDate: '2026-03-10',
            endDate: '2026-04-02',
            low: 190,
            high: 210,
          },
        ],
      },
    };

    const overlay = buildExplorerScannerChartOverlay(rangeEpisode, 42);
    expect(overlay.id).toBe(`${EXPLORER_OVERLAY_ID_PREFIX}range-ep:42`);
    expect(overlay.editable).toBe(false);
    expect(overlay.lifecycleStage).toBe('retest');
    expect(overlay.breakoutDistancePct).toBe(0.8);
    expect(overlay.priceBasis).toEqual({
      adjusted: false,
      includeDividendAdjustments: false,
      includeRightsAdjustments: false,
    });
    expect(overlay.contextBars).toBe(520);
    expect(overlay.geometry?.family).toBe('range');
  });

  it('gates visibility strictly on autoChartPatternsEnabled or matching pattern map with >= 1 episode', () => {
    expect(
      shouldShowHistoricalPatternExplorer({
        autoChartPatternsEnabled: false,
        hasMatchingPatternMap: false,
        episodeCount: 3,
      }),
    ).toBe(false);
    expect(
      shouldShowHistoricalPatternExplorer({
        autoChartPatternsEnabled: true,
        hasMatchingPatternMap: false,
        episodeCount: 0,
      }),
    ).toBe(false);
    expect(
      shouldShowHistoricalPatternExplorer({
        autoChartPatternsEnabled: true,
        hasMatchingPatternMap: false,
        episodeCount: 1,
      }),
    ).toBe(true);
    expect(
      shouldShowHistoricalPatternExplorer({
        autoChartPatternsEnabled: false,
        hasMatchingPatternMap: true,
        episodeCount: 2,
      }),
    ).toBe(true);
  });

  it('renders compact explorer controls, lifecycle/score badges, disabled bounds, and stops pointer propagation', () => {
    const episodes: HistoricalPatternEpisode[] = [
      {
        id: 'ep-1',
        source: 'map',
        mapEntryId: 'ep-1',
        instrument,
        date: '2026-02-05',
        scannerName: 'Double Bottom',
        score: 78,
        lifecycleStage: 'target-reached',
        levels: [],
      },
      {
        id: 'ep-2',
        source: 'overlay',
        mapEntryId: null,
        instrument,
        date: '2026-04-02',
        scannerName: 'Cup & Handle',
        score: 84,
        lifecycleStage: 'near-breakout',
        breakoutDistancePct: 1.4,
        levels: [],
      },
    ];

    const markup = renderToStaticMarkup(
      createElement(HistoricalPatternExplorer, {
        episodes,
        activeIndex: 1,
        topOffset: 8,
        rightOffset: 76,
        onStep: vi.fn(),
      }),
    );

    expect(markup).toContain('data-testid="historical-pattern-explorer"');
    expect(markup).toContain('2 / 2');
    expect(markup).toContain('Cup &amp; Handle');
    expect(markup).toContain('2026-04-02');
    expect(markup).toContain('Q84');
    expect(markup).toContain('Near Breakout · 1.4%');

    const onStep = vi.fn();
    const element = HistoricalPatternExplorer({
      episodes,
      activeIndex: 0,
      topOffset: 8,
      rightOffset: 76,
      onStep,
    });
    expect(element).not.toBeNull();

    const buttons = collectElements(element, (el) => el.type === 'button');
    const prevBtn = buttons.find((b) => b.props['aria-label'] === 'Previous pattern')!;
    const nextBtn = buttons.find((b) => b.props['aria-label'] === 'Next pattern')!;
    const latestBtn = buttons.find((b) => b.props['aria-label'] === 'Latest pattern')!;

    expect(prevBtn.props.disabled).toBe(true);
    expect(nextBtn.props.disabled).toBe(false);

    const stopPropagation = vi.fn();
    nextBtn.props.onClick?.({ stopPropagation });
    latestBtn.props.onClick?.({ stopPropagation });
    expect(onStep).toHaveBeenNthCalledWith(1, 'next');
    expect(onStep).toHaveBeenNthCalledWith(2, 'latest');
    expect(stopPropagation).toHaveBeenCalledTimes(2);

    const region = collectElements(
      element,
      (el) => el.props['data-testid'] === 'historical-pattern-explorer',
    )[0];
    const pointerStop = vi.fn();
    region.props.onMouseDown?.({ stopPropagation: pointerStop });
    region.props.onWheel?.({ stopPropagation: pointerStop });
    region.props.onDoubleClick?.({ stopPropagation: pointerStop });
    expect(pointerStop).toHaveBeenCalledTimes(3);
  });

  it('wires HistoricalPatternExplorer cleanly in ChartCanvas without touching engine rendering modules', () => {
    const canvasSource = readFileSync(resolve(process.cwd(), 'src/components/ChartCanvas.tsx'), 'utf8');
    expect(canvasSource).toContain('<HistoricalPatternExplorer');
    expect(canvasSource).toContain('buildExplorerScannerChartOverlay(episode)');
    expect(canvasSource).toContain('computeCenteredViewportStart(bars, episode, visibleSpan, maxScrollStart)');
  });
});
