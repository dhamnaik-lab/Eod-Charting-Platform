import { describe, expect, it } from 'vitest';
import {
  DIRECT_DRAWING_TOOL_IDS,
  DRAWING_TOOL_GROUPS,
  createDefaultDrawingToolGroupSelections,
  findDrawingToolGroup,
  sanitizeDrawingToolGroupSelections,
} from '@/components/DrawingToolGroups';
import { PALETTE_DRAWING_TOOLS } from '@/features/app/commandPaletteSources';
import { getDrawingToolLabel } from '@/features/charts/drawingToolLabels';

describe('DrawingToolGroups', () => {
  it('keeps cursor/crosshair out of the groups and places all 53 persisted drawing tools in exactly one group', () => {
    expect(DIRECT_DRAWING_TOOL_IDS).toEqual(['cursor', 'crosshair']);

    const grouped = DRAWING_TOOL_GROUPS.flatMap((group) => [...group.toolIds]);
    expect(grouped).toHaveLength(53);
    expect(new Set(grouped).size).toBe(53);
    expect(grouped).not.toContain('cursor');
    expect(grouped).not.toContain('crosshair');
  });

  it('provides ten stable TradingView-style tool families with valid defaults', () => {
    expect(DRAWING_TOOL_GROUPS.map((group) => group.id)).toEqual([
      'lines',
      'channels',
      'pitchforks',
      'fibonacciGann',
      'shapes',
      'patterns',
      'measureProjection',
      'positions',
      'arrowsMarkers',
      'text',
    ]);

    for (const group of DRAWING_TOOL_GROUPS) {
      expect(group.toolIds).toContain(group.defaultToolId);
      expect(findDrawingToolGroup(group.defaultToolId)?.id).toBe(group.id);
    }
  });

  it('sanitizes persisted last-used selections back to group defaults when stale or invalid', () => {
    const defaults = createDefaultDrawingToolGroupSelections();
    const sanitized = sanitizeDrawingToolGroupSelections({
      lines: 'horizontalRay',
      channels: 'fib',
      fibonacciGann: 'trendFibExtension',
      positions: 'shortPosition',
      text: 'not-a-tool',
    });

    expect(sanitized.lines).toBe('horizontalRay');
    expect(sanitized.channels).toBe(defaults.channels);
    expect(sanitized.fibonacciGann).toBe('trendFibExtension');
    expect(sanitized.positions).toBe('shortPosition');
    expect(sanitized.text).toBe(defaults.text);
  });

  it('offers XABCD, ABCD and the two Elliott tools as Patterns, named in the dock, the search and the status bar', () => {
    const patterns = DRAWING_TOOL_GROUPS.find((group) => group.id === 'patterns')!;
    expect(patterns.toolIds).toEqual(['xabcdPattern', 'abcdPattern', 'elliottImpulse', 'elliottCorrection']);
    // commandPaletteSources.test.ts checks that this list has the same ids and titles as the dock.
    const titles = new Map(PALETTE_DRAWING_TOOLS.map((tool) => [tool.id, tool.title]));
    expect(patterns.toolIds.map((id) => titles.get(id))).toEqual([
      'XABCD Pattern', 'ABCD Pattern', 'Elliott Impulse', 'Elliott Correction',
    ]);
    expect(patterns.toolIds.map(getDrawingToolLabel)).toEqual(patterns.toolIds.map((id) => titles.get(id)));
    // The three kinds that only come from Chart Patterns are listed by name in the chart menu.
    expect((['headAndShouldersPattern', 'doubleTopBottomPattern', 'tripleTopBottomPattern'] as const).map(getDrawingToolLabel))
      .toEqual(['Head and Shoulders', 'Double Top / Bottom', 'Triple Top / Bottom']);
  });

  it('still loads a selection that was saved before there was a Patterns group', () => {
    const { patterns: _new, ...savedBefore } = {
      ...createDefaultDrawingToolGroupSelections(),
      lines: 'ray',
      shapes: 'triangle',
      text: 'text',
    };
    expect(sanitizeDrawingToolGroupSelections(savedBefore)).toEqual({ ...savedBefore, patterns: 'xabcdPattern' });
  });
});
