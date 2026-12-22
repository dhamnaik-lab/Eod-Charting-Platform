import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';

const ui = vi.hoisted(() => ({ tool: 'cursor' as string, magnet: false }));
vi.mock('@/store/uiStore', () => ({
  useUiStore: (selector: (state: Record<string, unknown>) => unknown) =>
    selector({ activeDrawingTool: ui.tool, magnetEnabled: ui.magnet }),
}));
vi.mock('@/store/chartStore', () => ({
  getActiveChartTab: () => null,
  useChartStore: (selector: (state: Record<string, unknown>) => unknown) =>
    selector({ chartTabs: [], activeChartTabId: '', workspaceAutosaveError: null }),
}));

import {
  DrawingToolStatusChip,
  drawingToolStatusLabel,
  shouldDockEscapeCancelDrawingTool,
  shouldPulseDrawingSaved,
} from '@/components/DrawingToolStatusChip';
import { getDrawingToolLabel } from '@/features/charts/drawingToolLabels';

const root = resolve(__dirname, '../../..');
const read = (path: string) => readFileSync(resolve(root, path), 'utf8');

afterEach(() => {
  ui.tool = 'cursor';
  ui.magnet = false;
});

describe('Smooth UI Phase 2 B3 drawing-tool status chip', () => {
  it('labels only real drawing tools, with the Esc hint and snap indicator', () => {
    expect(drawingToolStatusLabel('cursor', true)).toBeNull();
    expect(drawingToolStatusLabel('crosshair', false)).toBeNull();
    expect(drawingToolStatusLabel(undefined, false)).toBeNull();
    expect(drawingToolStatusLabel('trendline', false)).toBe(`✎ ${getDrawingToolLabel('trendline')} · Esc to cancel`);
    expect(drawingToolStatusLabel('trendline', true)).toBe(`✎ ${getDrawingToolLabel('trendline')} · Esc to cancel · Snap`);
  });

  it('renders the chip only while a drawing tool is active', () => {
    expect(renderToStaticMarkup(createElement(DrawingToolStatusChip))).toBe('');
    ui.tool = 'trendline';
    ui.magnet = true;
    const markup = renderToStaticMarkup(createElement(DrawingToolStatusChip));
    expect(markup).toContain('data-drawing-tool-chip');
    expect(markup).toContain('role="status"');
    expect(markup).toContain('Esc to cancel');
    expect(markup).toContain('Snap');
  });

  it('pulses Saved only for a committed drawing change on the same tab and symbol', () => {
    const a: unknown[] = [];
    const b: unknown[] = [{}];
    const prev = { tabId: 't1', scopeKey: 'NSE:X', drawings: a };
    expect(shouldPulseDrawingSaved(null, prev, null)).toBe(false);
    expect(shouldPulseDrawingSaved(prev, { ...prev }, null)).toBe(false);
    expect(shouldPulseDrawingSaved(prev, { ...prev, drawings: b }, null)).toBe(true);
    expect(shouldPulseDrawingSaved(prev, { ...prev, drawings: b }, 'Disk locked')).toBe(false);
    expect(shouldPulseDrawingSaved(prev, { tabId: 't2', scopeKey: 'NSE:X', drawings: b }, null)).toBe(false);
    expect(shouldPulseDrawingSaved(prev, { tabId: 't1', scopeKey: 'NSE:Y', drawings: b }, null)).toBe(false);
  });

  it('does not pulse Saved when a data load replaces the drawings together with the bars', () => {
    const prev = { tabId: 't1', scopeKey: 'NSE:X', drawings: [] as unknown[], bars: [] as unknown[] };
    expect(shouldPulseDrawingSaved(prev, { ...prev, drawings: [], bars: [{}] }, null)).toBe(false);
    expect(shouldPulseDrawingSaved(prev, { ...prev, drawings: [{}] }, null)).toBe(true);
    const chip = read('src/components/DrawingToolStatusChip.tsx');
    expect(chip).toContain('const next: DrawingsSnapshot = { tabId, scopeKey, drawings, bars };');
    expect(chip).toContain('[tabId, scopeKey, drawings, bars, autosaveError]');
  });

  it('stays feedback-only and is hosted by the status bar', () => {
    const chip = read('src/components/DrawingToolStatusChip.tsx');
    expect(chip).toContain('eod-saved-pulse');
    expect(chip).not.toMatch(/setDrawings|updateDrawing|addDrawing|workspacePersistence|DrawingGeometry|fibonacci/i);
    expect(read('src/components/StatusBar.tsx')).toContain('<DrawingToolStatusChip />');
    expect(read('src/components/ChartCanvas.tsx')).toContain("from '@/features/charts/drawingToolLabels'");
  });

  it('lets Esc on the tool dock cancel the active drawing tool unless a flyout consumes it', () => {
    expect(shouldDockEscapeCancelDrawingTool('Escape', false, false, 'trendline')).toBe(true);
    expect(shouldDockEscapeCancelDrawingTool('Escape', false, true, 'trendline')).toBe(false);
    expect(shouldDockEscapeCancelDrawingTool('Escape', true, false, 'trendline')).toBe(false);
    expect(shouldDockEscapeCancelDrawingTool('Escape', false, false, 'cursor')).toBe(false);
    expect(shouldDockEscapeCancelDrawingTool('ArrowDown', false, false, 'trendline')).toBe(false);
    const dock = read('src/components/ChartToolDock.tsx');
    expect(dock).toMatch(
      /shouldDockEscapeCancelDrawingTool\(event\.key, event\.defaultPrevented, openGroupId !== null, activeDrawingTool\)\) \{\s*event\.preventDefault\(\);\s*setDrawingTool\('cursor'\);\s*selectDrawing\(null\);/,
    );
  });
});
