import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ChartToolDock, computeDockScrollState, dockScrollStep, isScrolledOut } from '@/components/ChartToolDock';

const NONE = { hasOverflow: false, canScrollUp: false, canScrollDown: false };

describe('UX-18: arrow buttons to scroll the tool dock', () => {
  it('has none while all tools fit, or while the dock has no height', () => {
    expect(computeDockScrollState({ scrollTop: 0, scrollHeight: 600, clientHeight: 600 }, false)).toEqual(NONE);
    expect(computeDockScrollState({ scrollTop: 0, scrollHeight: 601, clientHeight: 600 }, false)).toEqual(NONE);
    expect(computeDockScrollState({ scrollTop: 0, scrollHeight: 600, clientHeight: 0 }, false)).toEqual(NONE);
  });

  it('says which way there is more, at the top, between and at the end', () => {
    const at = (scrollTop: number) => computeDockScrollState({ scrollTop, scrollHeight: 600, clientHeight: 300 }, true);
    expect(at(0)).toEqual({ hasOverflow: true, canScrollUp: false, canScrollDown: true });
    expect(at(120)).toEqual({ hasOverflow: true, canScrollUp: true, canScrollDown: true });
    expect(at(299.5)).toEqual({ hasOverflow: true, canScrollUp: true, canScrollDown: false });
  });

  it('does not come and go at one height, because the buttons take room themselves', () => {
    // 610 px of tools in 600 px: the buttons show, and leave 568 px.
    expect(computeDockScrollState({ scrollTop: 0, scrollHeight: 610, clientHeight: 600 }, false).hasOverflow).toBe(true);
    expect(computeDockScrollState({ scrollTop: 0, scrollHeight: 610, clientHeight: 568 }, true).hasOverflow).toBe(true);
    // With 620 px all tools fit again, once the buttons are gone.
    expect(computeDockScrollState({ scrollTop: 0, scrollHeight: 610, clientHeight: 588 }, true)).toEqual(NONE);
    expect(computeDockScrollState({ scrollTop: 0, scrollHeight: 620, clientHeight: 620 }, false)).toEqual(NONE);
  });

  it('scrolls half of the shown tools, and at least three', () => {
    expect(dockScrollStep(400)).toBe(200);
    expect(dockScrollStep(100)).toBe(90);
  });

  it('closes an open list when its button scrolls out of sight', () => {
    const shown = { top: 100, bottom: 400 };
    expect(isScrolledOut({ top: 200, bottom: 228 }, shown)).toBe(false);
    expect(isScrolledOut({ top: 86, bottom: 114 }, shown)).toBe(false);
    expect(isScrolledOut({ top: 72, bottom: 100 }, shown)).toBe(true);
    expect(isScrolledOut({ top: 399, bottom: 427 }, shown)).toBe(true);
  });

  it('keeps the wheel, and puts one button above the tools and one below', () => {
    expect(renderToStaticMarkup(createElement(ChartToolDock))).not.toContain('Scroll tools');
    const dock = readFileSync(resolve(process.cwd(), 'src/components/ChartToolDock.tsx'), 'utf8');
    const up = dock.indexOf('aria-label="Scroll tools up"');
    const list = dock.indexOf('ref={toolListRef}');
    const down = dock.indexOf('aria-label="Scroll tools down"');
    expect(up).toBeGreaterThan(-1);
    expect(list).toBeGreaterThan(up);
    expect(down).toBeGreaterThan(list);
    expect(dock).toMatch(/const toolListStyle[^}]*overflowY: 'auto'/);
  });
});
