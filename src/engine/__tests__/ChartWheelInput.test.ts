import { describe, expect, it } from 'vitest';
import { classifyChartWheelAction, normalizeWheelDeltas } from '../ChartWheelInput';

describe('ChartWheelInput wheel and trackpad normalization', () => {
  it('normalizes pixel, line, and page delta modes consistently', () => {
    expect(normalizeWheelDeltas({ deltaX: 12, deltaY: -100, deltaMode: 0 }, 600)).toEqual({
      deltaX: 12,
      deltaY: -100,
    });
    expect(normalizeWheelDeltas({ deltaX: 0, deltaY: -3, deltaMode: 1 }, 600)).toEqual({
      deltaX: 0,
      deltaY: -96,
    });
    expect(normalizeWheelDeltas({ deltaX: 0, deltaY: 1, deltaMode: 2 }, 600)).toEqual({
      deltaX: 0,
      deltaY: 600,
    });
    expect(normalizeWheelDeltas({ deltaX: 0, deltaY: 1, deltaMode: 2 }, 100)).toEqual({
      deltaX: 0,
      deltaY: 320,
    });
  });

  it('produces smooth proportional zoom for precision trackpad micro-deltas instead of discrete 12% jumps', () => {
    const micro = classifyChartWheelAction({ deltaX: 0, deltaY: -4, deltaMode: 0 }, 600, { isInAxis: false });
    expect(micro.kind).toBe('zoom');
    if (micro.kind === 'zoom') {
      expect(micro.zoomFactor).toBeGreaterThan(1);
      expect(micro.zoomFactor).toBeLessThan(1.01);
    }

    const notch = classifyChartWheelAction({ deltaX: 0, deltaY: -100, deltaMode: 0 }, 600, { isInAxis: false });
    expect(notch.kind).toBe('zoom');
    if (notch.kind === 'zoom') {
      expect(notch.zoomFactor).toBeCloseTo(1.12, 6);
    }

    const lineNotch = classifyChartWheelAction({ deltaX: 0, deltaY: -3, deltaMode: 1 }, 600, { isInAxis: false });
    expect(lineNotch.kind).toBe('zoom');
    if (lineNotch.kind === 'zoom') {
      expect(lineNotch.zoomFactor).toBeGreaterThan(1.1);
      expect(lineNotch.zoomFactor).toBeLessThan(1.13);
    }
  });

  it('routes two-finger horizontal trackpad swipes to horizontal pan instead of zooming out', () => {
    const swipeRight = classifyChartWheelAction({ deltaX: 24, deltaY: 0, deltaMode: 0 }, 600, { isInAxis: false });
    expect(swipeRight).toEqual({ kind: 'pan', panDeltaPx: -24 });

    const swipeLeft = classifyChartWheelAction({ deltaX: -18, deltaY: 4, deltaMode: 0 }, 600, { isInAxis: false });
    expect(swipeLeft).toEqual({ kind: 'pan', panDeltaPx: 18 });
  });

  it('maps Shift+Wheel forward (deltaY > 0) to negative panDeltaPx so viewport advances toward newer bars', () => {
    const shiftDown = classifyChartWheelAction(
      { deltaX: 0, deltaY: 100, deltaMode: 0, shiftKey: true },
      600,
      { isInAxis: false },
    );
    expect(shiftDown).toEqual({ kind: 'pan', panDeltaPx: -100 });

    const shiftUpLine = classifyChartWheelAction(
      { deltaX: 0, deltaY: -3, deltaMode: 1, shiftKey: true },
      600,
      { isInAxis: false },
    );
    expect(shiftUpLine).toEqual({ kind: 'pan', panDeltaPx: 96 });
  });

  it('normalizes Y-axis scaling across delta modes and ignores horizontal-only axis wheel events', () => {
    const axisLine = classifyChartWheelAction({ deltaX: 0, deltaY: 3, deltaMode: 1 }, 600, { isInAxis: true });
    expect(axisLine.kind).toBe('axis-scale');
    if (axisLine.kind === 'axis-scale') {
      expect(axisLine.scaleFactor).toBeCloseTo(Math.pow(1.0015, 96), 6);
    }

    const axisHorizontal = classifyChartWheelAction({ deltaX: 40, deltaY: 0, deltaMode: 0 }, 600, { isInAxis: true });
    expect(axisHorizontal).toEqual({ kind: 'none' });
  });

  it('returns none for zero or non-finite deltas and clamps extreme spikes', () => {
    expect(classifyChartWheelAction({ deltaX: 0, deltaY: 0, deltaMode: 0 }, 600, { isInAxis: false })).toEqual({
      kind: 'none',
    });
    expect(
      classifyChartWheelAction({ deltaX: Number.NaN, deltaY: Number.POSITIVE_INFINITY, deltaMode: 0 }, 600, {
        isInAxis: false,
      }),
    ).toEqual({ kind: 'none' });

    const hugeZoom = classifyChartWheelAction({ deltaX: 0, deltaY: -5000, deltaMode: 0 }, 600, { isInAxis: false });
    expect(hugeZoom.kind).toBe('zoom');
    if (hugeZoom.kind === 'zoom') {
      expect(hugeZoom.zoomFactor).toBeCloseTo(Math.pow(1.12, 4), 6);
    }
  });
});
