import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { clampChartTabContextMenuPosition } from '../chartTabContextMenuLayout';

describe('chart tab context menu layout', () => {
  it('preserves a menu position already inside the window', () => {
    expect(clampChartTabContextMenuPosition(100, 130, 1000, 800)).toEqual({ x: 100, y: 130 });
  });

  it('clamps right and bottom edge openings inside the window', () => {
    expect(clampChartTabContextMenuPosition(995, 797, 1000, 800)).toEqual({ x: 826, y: 752 });
  });

  it('clamps negative coordinates to the window margin', () => {
    expect(clampChartTabContextMenuPosition(-9, -5, 1000, 800)).toEqual({ x: 8, y: 8 });
  });

  it('handles very narrow windows without negative menu coordinates', () => {
    expect(clampChartTabContextMenuPosition(200, 100, 120, 40)).toEqual({ x: 8, y: 8 });
  });

  it('keeps a tall menu of a chart low on the screen inside the window, by its real size', () => {
    expect(clampChartTabContextMenuPosition(900, 700, 1000, 800, { width: 220, height: 400 })).toEqual({ x: 772, y: 392 });
    // Moved once, it stays there.
    expect(clampChartTabContextMenuPosition(772, 392, 1000, 800, { width: 220, height: 400 })).toEqual({ x: 772, y: 392 });
    // A menu with room is not moved.
    expect(clampChartTabContextMenuPosition(100, 130, 1000, 800, { width: 220, height: 400 })).toEqual({ x: 100, y: 130 });
    const header = readFileSync(resolve(process.cwd(), 'src/components/TileHeader.tsx'), 'utf8');
    expect(header).toContain('const drawn = menuRef.current?.getBoundingClientRect();');
    expect(header).toContain('clampChartTabContextMenuPosition(menu.x, menu.y, window.innerWidth, window.innerHeight, drawn)');
  });

  it('preserves existing tab geometry while making close controls easier to hit', () => {
    const source = readFileSync(resolve(process.cwd(), 'src/components/ChartTabs.tsx'), 'utf8').replace(/\r\n?/g, '\n');
    expect(source).toContain('clampChartTabContextMenuPosition(event.clientX, event.clientY, window.innerWidth, window.innerHeight)');
    expect(source).toContain('width: 22,\n  height: 22,');
    expect(source).toContain('gap: 6,\n    minWidth: 90,');
    expect(source).toContain("padding: '0 8px',\n    background: active");
    // UX-26: a tab can hold several charts. A tab of one chart is still named by the title of its chart.
    expect(source).toContain('aria-label={`Close chart tab ${group.chartIds.length === 1 && !group.title ? chartsOfGroup(group)[0]?.title ?? entry.label : entry.label}`}');
    expect(source).toContain('aria-label="New chart tab"');
  });
});
