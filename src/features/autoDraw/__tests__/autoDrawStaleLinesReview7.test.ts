import { describe, expect, it } from 'vitest';
import { analyzeAutoDraw, averageTrueRange, type AutoDrawAnalysis, type AutoDrawBar, type AutoDrawLine } from '@/features/autoDraw';
import tcsDaily from '@/features/autoDraw/fixtures/tcsDailyAD1.v1.json';
import infyDaily from '@/features/autoDraw/fixtures/infyDailyAD1.v1.json';

// Review item 7 (17 December 2026): Auto Draw must not draw a trendline or channel that
// price has already broken. Before the fix only the closes between a line's two anchors
// were checked, so after a rise and a fall the old rising support was still drawn far
// above the latest price.

/** The same 0.25 x ATR allowance the engine gives a close that crosses a line. */
const TOLERANCE_ATR = 0.25;

function makeDate(index: number): string {
  return new Date(Date.UTC(2024, 0, 1 + index)).toISOString().slice(0, 10);
}

/** Straight-line closes between `[index, close]` waypoints; high/low = close +/- 0.6. */
function waypointBars(waypoints: Array<[number, number]>): AutoDrawBar[] {
  const lastIndex = waypoints[waypoints.length - 1]![0];
  const bars: AutoDrawBar[] = [];
  let segment = 0;
  for (let i = 0; i <= lastIndex; i += 1) {
    while (segment < waypoints.length - 2 && i > waypoints[segment + 1]![0]) segment += 1;
    const [startIndex, startClose] = waypoints[segment]!;
    const [endIndex, endClose] = waypoints[segment + 1]!;
    const close = startClose + ((endClose - startClose) * (i - startIndex)) / (endIndex - startIndex);
    bars.push({
      date: makeDate(i),
      timestamp: Date.UTC(2024, 0, 1 + i),
      open: Number((close - 0.25).toFixed(4)),
      high: Number((close + 0.6).toFixed(4)),
      low: Number((close - 0.6).toFixed(4)),
      close: Number(close.toFixed(4)),
    });
  }
  return bars;
}

function analyze(bars: readonly AutoDrawBar[], startIndex = 0, endIndex = bars.length - 1): AutoDrawAnalysis {
  const outcome = analyzeAutoDraw(bars, { startIndex, endIndex });
  if (!outcome.ok) throw new Error(`analysis failed: ${outcome.reason}`);
  return outcome.analysis;
}

function linePriceAt(line: AutoDrawLine, index: number): number {
  const slope = (line.endPrice - line.startPrice) / (line.endIndex - line.startIndex);
  return line.startPrice + slope * (index - line.startIndex);
}

/** How far, in ATRs, the worst close from the first anchor to the right edge crosses the line. */
function worstBreakAtr(bars: readonly AutoDrawBar[], analysis: AutoDrawAnalysis, line: AutoDrawLine): number {
  let worst = 0;
  for (let i = line.startIndex + 1; i <= analysis.range.endIndex; i += 1) {
    const value = linePriceAt(line, i);
    const cross = line.side === 'support' ? value - bars[i]!.close : bars[i]!.close - value;
    worst = Math.max(worst, cross);
  }
  return worst / analysis.atr;
}

function drawnLines(analysis: AutoDrawAnalysis): AutoDrawLine[] {
  return [...analysis.trendlines, ...(analysis.channel ? [analysis.channel.base] : [])];
}

const realIndexOf = (bars: readonly AutoDrawBar[], date: string) => bars.findIndex((bar) => bar.date >= date);

// Three rising lows (30, 60, 90) and three rising highs, then a fall well below all of them.
const RISE_THEN_FALL: Array<[number, number]> = [
  [0, 100], [20, 122], [30, 110], [50, 136], [60, 124], [80, 150], [90, 138], [100, 156], [150, 70],
];
const RISE_ONLY = RISE_THEN_FALL.slice(0, -1);
// The mirror image: falling highs, then a rise well above all of them.
const FALL_THEN_RISE: Array<[number, number]> = RISE_THEN_FALL.map(([index, close]) => [index, 300 - close]);

describe('Review item 7: broken Auto Draw lines are not drawn', () => {
  it('still draws the rising support line and its channel while the rise holds', () => {
    const bars = waypointBars([...RISE_ONLY, [104, 152]]);
    const analysis = analyze(bars);
    // The line through the three rising lows is the base of the channel.
    expect(analysis.channel?.base.side).toBe('support');
    const support = drawnLines(analysis).find((line) => line.side === 'support');
    expect(support).toBeDefined();
    expect([support!.startIndex, support!.endIndex]).toEqual([30, 90]);
    expect(support!.endPrice).toBeGreaterThan(support!.startPrice);
    expect(worstBreakAtr(bars, analysis, support!)).toBeLessThanOrEqual(TOLERANCE_ATR);
  });

  it('drops the rising support line and channel after price falls through them', () => {
    const bars = waypointBars(RISE_THEN_FALL);
    const analysis = analyze(bars);
    const lastIndex = analysis.range.endIndex;
    for (const line of drawnLines(analysis)) {
      if (line.side !== 'support') continue;
      // No support line may sit above the latest close by more than the allowance.
      expect(linePriceAt(line, lastIndex) - analysis.lastClose).toBeLessThanOrEqual(TOLERANCE_ATR * analysis.atr);
    }
    expect(drawnLines(analysis).some((line) => line.side === 'support' && line.endPrice > line.startPrice)).toBe(false);
    expect(analysis.channel).toBeNull();
  });

  it('drops the falling resistance line after price rises through it', () => {
    const bars = waypointBars(FALL_THEN_RISE);
    const analysis = analyze(bars);
    const lastIndex = analysis.range.endIndex;
    for (const line of drawnLines(analysis)) {
      if (line.side !== 'resistance') continue;
      expect(analysis.lastClose - linePriceAt(line, lastIndex)).toBeLessThanOrEqual(TOLERANCE_ATR * analysis.atr);
    }
    expect(drawnLines(analysis).some((line) => line.side === 'resistance' && line.endPrice < line.startPrice)).toBe(false);
    expect(analysis.channel).toBeNull();
  });

  it('never draws a broken line on any tested TCS or INFY view', () => {
    const fixtures: Array<[string, AutoDrawBar[]]> = [['TCS', tcsDaily as AutoDrawBar[]], ['INFY', infyDaily as AutoDrawBar[]]];
    let linesChecked = 0;
    for (const [name, bars] of fixtures) {
      for (const startDate of ['2025-09-30', '2026-01-01', '2026-06-01', '2026-09-01']) {
        const start = realIndexOf(bars, startDate);
        for (const end of [bars.length - 1, bars.length - 40, bars.length - 80, bars.length - 120]) {
          if (end - start < 40) continue;
          const outcome = analyzeAutoDraw(bars, { startIndex: start, endIndex: end });
          if (!outcome.ok) continue;
          for (const line of drawnLines(outcome.analysis)) {
            linesChecked += 1;
            const worst = worstBreakAtr(bars, outcome.analysis, line);
            expect(worst, `${name} ${startDate} to ${bars[end]!.date} ${line.side}`).toBeLessThanOrEqual(TOLERANCE_ATR + 1e-9);
          }
        }
      }
    }
    expect(linesChecked).toBeGreaterThan(10);
  });

  it('no longer draws the old rising support above the price on the TCS view to 25 June 2026', () => {
    const bars = tcsDaily as AutoDrawBar[];
    const end = realIndexOf(bars, '2026-06-25');
    expect(bars[end]!.date).toBe('2026-06-25');
    const analysis = analyze(bars, realIndexOf(bars, '2025-09-30'), end);
    const atr = averageTrueRange(bars, analysis.range);
    for (const line of drawnLines(analysis)) {
      if (line.side !== 'support') continue;
      expect(linePriceAt(line, end) - bars[end]!.close).toBeLessThanOrEqual(TOLERANCE_ATR * atr);
    }
  });

  it('keeps the lines the owner checked on the full 2026 views', () => {
    const tcs = tcsDaily as AutoDrawBar[];
    const tcsView = analyze(tcs, realIndexOf(tcs, '2026-01-01'));
    const tcsLines = tcsView.trendlines.map((line) => `${line.side} ${tcs[line.startIndex]!.date} ${tcs[line.endIndex]!.date}`);
    expect(tcsLines).toContain('support 2026-09-29 2026-11-20');
    expect(tcsLines).toContain('resistance 2026-02-03 2026-12-09');

    const infy = infyDaily as AutoDrawBar[];
    const infyView = analyze(infy, realIndexOf(infy, '2026-01-01'));
    const infyLines = infyView.trendlines.map((line) => `${line.side} ${infy[line.startIndex]!.date} ${infy[line.endIndex]!.date}`);
    expect(infyLines).toContain('resistance 2026-02-03 2026-12-08');
  });
});
