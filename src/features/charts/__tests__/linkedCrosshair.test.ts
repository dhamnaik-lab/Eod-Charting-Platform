import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { OHLCBar } from '@/engine/types';
import { crosshairTimeOfBar } from '@/features/charts/drawingTimeframeAnchorService';
import { nextLinkedCrosshairStep } from '@/features/charts/linkedCrosshair';

const bars = [5, 6, 7, 8].map((day) => ({
  date: `2026-10-0${day}`, timestamp: new Date(2026, 9, day).getTime(), open: 10, high: 12, low: 9, close: 11, volume: 1,
}) as OHLCBar);
const at = (tabId: string | null, index: number) => ({ ...crosshairTimeOfBar(bars[index]!)!, tabId });
const chart = (follows: boolean, shown = bars) => ({ tabId: 'me', linkedChartIds: ['me', 'other'], bars: shown, follows });

describe('the crosshair link of a tab', () => {
  it('follows the chart under the pointer', () => {
    expect(nextLinkedCrosshairStep(at('other', 2), chart(false))).toEqual({ follows: true, barIndex: 2 });
    expect(nextLinkedCrosshairStep(at('other', 3), chart(true))).toEqual({ follows: true, barIndex: 3 });
  });

  it('takes the line away when the pointer leaves that chart', () => {
    expect(nextLinkedCrosshairStep(null, chart(true))).toEqual({ follows: false, barIndex: null });
  });

  it('never takes away the crosshair of the chart that has the pointer', () => {
    expect(nextLinkedCrosshairStep(at('me', 1), chart(true))).toEqual({ follows: false });
    expect(nextLinkedCrosshairStep(null, chart(false))).toEqual({ follows: false });
  });

  it('does not follow a chart of another tab, and drops a line it followed before', () => {
    expect(nextLinkedCrosshairStep(at('elsewhere', 1), chart(false))).toEqual({ follows: false });
    expect(nextLinkedCrosshairStep(at('elsewhere', 1), chart(true))).toEqual({ follows: false, barIndex: null });
    expect(nextLinkedCrosshairStep(at(null, 1), chart(true))).toEqual({ follows: false, barIndex: null });
  });

  it('shows no line when it has no bar for that time', () => {
    expect(nextLinkedCrosshairStep(at('other', 0), chart(true, bars.slice(1)))).toEqual({ follows: true, barIndex: null });
  });

  it('is released when the pointer leaves the chart and when the chart goes away', () => {
    const canvas = readFileSync(resolve(process.cwd(), 'src/components/ChartCanvas.tsx'), 'utf8').replace(/\r\n/g, '\n');
    expect(canvas).toContain('if (useUiStore.getState().syncedCrosshair?.tabId === tabId) setSyncedCrosshair(null);');
    expect(canvas).toContain('if (time) setSyncedCrosshair({ ...time, tabId });\n          else releaseSyncedCrosshair();');
    expect(canvas).toContain('offEvents();\n      releaseSyncedCrosshair();');
  });
});
