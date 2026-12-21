import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Viewport } from '@/engine/types';
import {
  CHART_SCROLLBAR_MIN_THUMB_PX,
  computeChartScrollbarGeometry,
  consumeMatchingEngineViewportEcho,
  formatVisibleDate,
  formatVisibleDateRange,
  recordEngineEmittedViewport,
  thumbLeftToViewportStart,
  trackClickToViewportStart,
} from '@/features/charts/chartScrollbarModel';

const source = readFileSync(resolve(process.cwd(), 'src/components/ChartCanvas.tsx'), 'utf8').replace(/\r\n/g, '\n');

describe('chartScrollbarModel', () => {
  it('keeps the thumb smoothly pinned to the right edge across right-anchored zoom in and zoom out', () => {
    const trackWidth = 1000;
    const totalBars = 5000;
    const futureMargin = 8;

    for (const visibleSpan of [400, 250, 120, 60, 180, 500]) {
      const maxScrollStart = totalBars + futureMargin - visibleSpan;
      const geometry = computeChartScrollbarGeometry({
        trackWidth,
        totalBars,
        visibleSpan,
        scrollValue: maxScrollStart,
        maxScrollStart,
      });

      expect(geometry.scrollable).toBe(true);
      expect(geometry.thumbLeft + geometry.thumbWidth).toBeCloseTo(trackWidth, 6);
      expect(geometry.thumbWidth).toBeGreaterThanOrEqual(CHART_SCROLLBAR_MIN_THUMB_PX);
    }
  });

  it('enforces CHART_SCROLLBAR_MIN_THUMB_PX for very large bar counts', () => {
    const geometry = computeChartScrollbarGeometry({
      trackWidth: 800,
      totalBars: 20000,
      visibleSpan: 50,
      scrollValue: 19950,
      maxScrollStart: 19950,
    });

    expect(geometry.scrollable).toBe(true);
    expect(geometry.thumbWidth).toBe(CHART_SCROLLBAR_MIN_THUMB_PX);
    expect(geometry.thumbLeft).toBe(800 - CHART_SCROLLBAR_MIN_THUMB_PX);
  });

  it('returns a full-width non-scrollable thumb when all bars fit or track is empty', () => {
    expect(
      computeChartScrollbarGeometry({
        trackWidth: 600,
        totalBars: 100,
        visibleSpan: 108,
        scrollValue: 0,
        maxScrollStart: 0,
      }),
    ).toEqual({
      trackWidth: 600,
      thumbWidth: 600,
      thumbLeft: 0,
      maxThumbLeft: 0,
      scrollable: false,
    });

    expect(
      computeChartScrollbarGeometry({
        trackWidth: 600,
        totalBars: 0,
        visibleSpan: 1,
        scrollValue: 0,
        maxScrollStart: 0,
      }).scrollable,
    ).toBe(false);
  });

  it('maps thumb drag positions and track clicks to clamped viewport starts', () => {
    expect(thumbLeftToViewportStart(-20, 800, 4000)).toBe(0);
    expect(thumbLeftToViewportStart(400, 800, 4000)).toBe(2000);
    expect(thumbLeftToViewportStart(950, 800, 4000)).toBe(4000);

    const geometry = computeChartScrollbarGeometry({
      trackWidth: 1000,
      totalBars: 5000,
      visibleSpan: 1000,
      scrollValue: 4000,
      maxScrollStart: 4000,
    });
    expect(trackClickToViewportStart(0, geometry, 4000)).toBe(0);
    expect(trackClickToViewportStart(500, geometry, 4000)).toBeCloseTo(2000, 6);
    expect(trackClickToViewportStart(1000, geometry, 4000)).toBe(4000);
  });

  it('consumes rapid engine viewportChange echoes without rolling back newer zoom states', () => {
    const recent: Viewport[] = [];
    const v1 = { startIndex: 400, endIndex: 500 };
    const v2 = { startIndex: 420, endIndex: 500 };
    const v3 = { startIndex: 435, endIndex: 500 };

    recordEngineEmittedViewport(recent, v1);
    recordEngineEmittedViewport(recent, v2);
    recordEngineEmittedViewport(recent, v3);

    expect(consumeMatchingEngineViewportEcho(recent, v2)).toBe(true);
    expect(recent).toEqual([v3]);
    expect(consumeMatchingEngineViewportEcho(recent, v3)).toBe(true);
    expect(recent).toEqual([]);
  });

  it('lets external viewport changes through immediately and clears stale echo queue', () => {
    const recent: Viewport[] = [];
    recordEngineEmittedViewport(recent, { startIndex: 400, endIndex: 500 });
    recordEngineEmittedViewport(recent, { startIndex: 420, endIndex: 500 });

    expect(consumeMatchingEngineViewportEcho(recent, { startIndex: 100, endIndex: 200 })).toBe(false);
    expect(recent).toEqual([]);
  });

  it('caps the recent engine viewport echo queue cleanly', () => {
    const recent: Viewport[] = [];
    for (let i = 0; i < 25; i += 1) {
      recordEngineEmittedViewport(recent, { startIndex: i, endIndex: i + 100 });
    }
    expect(recent).toHaveLength(16);
    expect(recent[0]).toEqual({ startIndex: 9, endIndex: 109 });
    expect(recent[15]).toEqual({ startIndex: 24, endIndex: 124 });
  });

  it('formats visible date ranges and handles empty/clamped bounds', () => {
    expect(formatVisibleDate('2026-03-27')).toBe('27 Mar 26');
    expect(formatVisibleDate('not-a-date')).toBe('not-a-date');

    const bars = [{ date: '2026-03-27' }, { date: '2026-04-01' }, { date: '2026-12-18' }];
    expect(formatVisibleDateRange(bars, { startIndex: 0, endIndex: 3 }, 3)).toBe('27 Mar 26 -> 18 Dec 26');
    expect(formatVisibleDateRange(bars, { startIndex: -5, endIndex: 20 }, 3)).toBe('27 Mar 26 -> 18 Dec 26');
    expect(formatVisibleDateRange(bars, { startIndex: 0, endIndex: 3 }, 0)).toBeNull();
    expect(formatVisibleDateRange([], { startIndex: 0, endIndex: 3 }, 3)).toBeNull();
  });
});

describe('ChartCanvas custom scrollbar & viewport echo guard wiring', () => {
  it('replaces the dummy-div native scrollbar with a GPU-composited role="scrollbar" thumb', () => {
    expect(source).toContain('role="scrollbar"');
    expect(source).toContain('translate3d(');
    expect(source).not.toContain('scrollbarContentWidth');
    expect(source).not.toContain('chart-native-scrollbar');
    expect(source).not.toContain('element.scrollLeft =');
  });

  it('caps the scrollbar track width at 50% (middle-to-right), right-aligns controls, and removes trailing bar/date labels', () => {
    const controlsStart = source.indexOf('const scrollbarControlsStyle');
    const controlsBlock = source.slice(controlsStart, source.indexOf('};', controlsStart));
    expect(controlsBlock).toContain("justifyContent: 'flex-end'");

    const wrapStart = source.indexOf('const scrollbarViewportWrapStyle');
    const wrapBlock = source.slice(wrapStart, source.indexOf('};', wrapStart));
    expect(wrapBlock).toContain("flex: '0 1 50%'");
    expect(wrapBlock).toContain("maxWidth: '50%'");
    expect(source).not.toContain('visibleDateRangeLabel');
    expect(source).not.toContain('{visibleBarCount}');
  });

  it('filters engine-emitted viewportChange echoes before calling setViewport', () => {
    expect(source).toContain('recordEngineEmittedViewport(recentEngineViewportsRef.current, event.viewport);');
    expect(source).toContain('if (consumeMatchingEngineViewportEcho(recentEngineViewportsRef.current, viewport)) {');
    expect(source).toContain('recentEngineViewportsRef.current.length = 0;');
  });
});
