import { describe, expect, it } from 'vitest';
import type { OHLCBar } from '@/engine/types';
import { computeCrosshairPanelPlacement, formatCrosshairReadout } from '../crosshairDataPanel';

const base = {
  paneTop: 0,
  paneHeight: 400,
  containerWidth: 800,
  rightReserve: 60,
  leftReserve: 0,
  panelWidth: 150,
  panelHeight: 120,
  offset: 16,
};

function bar(partial: Partial<OHLCBar>): OHLCBar {
  return { date: '2026-12-21', timestamp: 0, open: 100, high: 110, low: 95, close: 105, volume: 12_345, ...partial };
}

describe('computeCrosshairPanelPlacement', () => {
  it('places the panel below-right of the cursor, offset away from it', () => {
    expect(computeCrosshairPanelPlacement({ ...base, cursorX: 100, cursorY: 100 })).toEqual({
      left: 116,
      top: 116,
      flippedX: false,
      flippedY: false,
    });
  });

  it('flips left before the right price axis and above at the pane bottom', () => {
    const placement = computeCrosshairPanelPlacement({ ...base, cursorX: 650, cursorY: 350 });
    expect(placement).toEqual({ left: 650 - 16 - 150, top: 350 - 16 - 120, flippedX: true, flippedY: true });
    expect(placement.left + base.panelWidth).toBeLessThan(650);
    expect(placement.top + base.panelHeight).toBeLessThan(350);
  });

  it('respects the pane offset for indicator panes and clamps inside small panes', () => {
    const placement = computeCrosshairPanelPlacement({ ...base, paneTop: 420, paneHeight: 80, cursorX: 100, cursorY: 450 });
    expect(placement.top).toBeGreaterThanOrEqual(424);
    expect(placement.flippedY).toBe(true);
  });

  it('never lands under the left axis', () => {
    const placement = computeCrosshairPanelPlacement({ ...base, leftReserve: 60, cursorX: 160, cursorY: 100, containerWidth: 330 });
    expect(placement.flippedX).toBe(true);
    expect(placement.left).toBeGreaterThanOrEqual(64);
  });
});

describe('formatCrosshairReadout', () => {
  it('returns null without a bar', () => {
    expect(formatCrosshairReadout(null, null)).toBeNull();
  });

  it('formats OHLCV, change vs previous close and finite indicator values', () => {
    const readout = formatCrosshairReadout(bar({}), bar({ close: 100 }), [
      { label: 'SMA 20', value: 101.5, color: '#f00' },
      { label: 'EMA 50', value: null },
      { label: 'RSI', value: Number.NaN },
    ]);
    expect(readout?.title).toBe('2026-12-21');
    expect(readout?.rows.map((row) => row.label)).toEqual(['O', 'H', 'L', 'C', 'V', 'Chg']);
    const change = readout?.rows.find((row) => row.label === 'Chg');
    expect(change?.tone).toBe('up');
    expect(change?.value).toContain('+5.00%');
    expect(readout?.indicatorRows).toEqual([{ label: 'SMA 20', value: expect.any(String), color: '#f00' }]);
  });

  it('prefers bar.prevClose, marks falls as down and handles a missing reference', () => {
    expect(formatCrosshairReadout(bar({ close: 90, prevClose: 100 }), bar({ close: 80 }))?.rows.at(-1)?.tone).toBe('down');
    expect(formatCrosshairReadout(bar({}), null)?.rows.at(-1)).toEqual({ label: 'Chg', value: '—', tone: 'neutral' });
  });

  it('formats intraday dates for the title', () => {
    expect(formatCrosshairReadout(bar({ date: '2026-12-21T09:15:00' }), null)?.title).toBe('2026-12-21 09:15');
  });
});
