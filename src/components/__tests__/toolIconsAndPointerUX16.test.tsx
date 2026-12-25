import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it } from 'vitest';
import { ChartToolDock } from '@/components/ChartToolDock';
import { DRAWING_TOOL_ICON_SIZE, DrawingToolIcon, drawingToolIconShape } from '@/components/DrawingToolIcon';
import { DIRECT_DRAWING_TOOL_IDS, DRAWING_TOOL_GROUPS, isPointerTool } from '@/components/DrawingToolGroups';
import { useUiStore } from '@/store/uiStore';

const ALL_TOOLS = [...DIRECT_DRAWING_TOOL_IDS, ...DRAWING_TOOL_GROUPS.flatMap((group) => [...group.toolIds])];
const ui = () => useUiStore.getState();

beforeEach(() => ui().setDrawingTool('cursor'));

describe('drawn tool icons (UX-16)', () => {
  it('has an icon of its own for each of the 55 tools', () => {
    expect(ALL_TOOLS).toHaveLength(55);
    const shapes = ALL_TOOLS.map((tool) => JSON.stringify(drawingToolIconShape(tool)));
    expect(shapes).not.toContain('null');
    expect(new Set(shapes).size).toBe(55);
  });

  it('draws them larger than the 13 px of before, and within their grid', () => {
    expect(DRAWING_TOOL_ICON_SIZE).toBeGreaterThanOrEqual(18);
    const html = renderToStaticMarkup(createElement(DrawingToolIcon, { tool: 'crosshair' }));
    expect(html).toContain('width="18"');
    expect(html).toContain('stroke="currentColor"');
    for (const tool of ALL_TOOLS) {
      for (const [x, y] of drawingToolIconShape(tool)?.dots ?? []) {
        expect(Math.min(x, y), tool).toBeGreaterThanOrEqual(1.7);
        expect(Math.max(x, y), tool).toBeLessThanOrEqual(16.3);
      }
    }
  });

  it('uses no typed characters as icons in the dock', () => {
    const dock = readFileSync(resolve(process.cwd(), 'src/components/ChartToolDock.tsx'), 'utf8');
    expect(dock).not.toMatch(/icon="|icon: '/);
  });
});

describe('one button for cursor and crosshair (UX-16)', () => {
  it('goes back to the one used last after a drawing', () => {
    ui().setDrawingTool('trendline');
    ui().releaseDrawingTool();
    expect(ui().activeDrawingTool).toBe('cursor');

    ui().setDrawingTool('crosshair');
    ui().setDrawingTool('trendline');
    expect(ui().pointerTool).toBe('crosshair');
    ui().releaseDrawingTool();
    expect(ui().activeDrawingTool).toBe('crosshair');

    ui().setDrawingTool('fib');
    ui().resetDrawingInteraction();
    expect(ui().activeDrawingTool).toBe('crosshair');
  });

  it('knows which tools only point', () => {
    expect(ALL_TOOLS.filter((tool) => isPointerTool(tool))).toEqual(['cursor', 'crosshair']);
  });

  it('shows one button, with the way that is on', () => {
    const pointerIcons = () => renderToStaticMarkup(createElement(ChartToolDock)).match(/data-tool-icon="(cursor|crosshair)"/g);
    expect(pointerIcons()).toEqual(['data-tool-icon="cursor"']);
  });
});
