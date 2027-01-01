import { resolveDrawingLinePresentationForSlot } from './DrawingStyleSchema';
import type { ChartDrawing } from './types';

/**
 * Where a drawing stands on the scales: the prices of its points on the price scale, their bars on the time
 * scale. A level and a marked time are read there, so these show their tag always, every other drawing while
 * it is selected.
 */

/** The drawings that are read off a scale. Drawing Properties has a switch for their tag. */
export function hasOwnScaleTag(kind: ChartDrawing['kind']): boolean {
  return kind === 'hline' || kind === 'horizontalRay' || kind === 'vline' || kind === 'crossLine';
}

export function showsScaleTags(drawing: ChartDrawing, isSelected: boolean): boolean {
  return isSelected || (hasOwnScaleTag(drawing.kind) && drawing.scaleTag !== false);
}

/** The color of the line that the tag belongs to, or null while that line is switched off. */
export function scaleTagColor(drawing: ChartDrawing, scale: 'price' | 'time'): string | null {
  // The only one with a line, and a color, for each scale.
  if (drawing.kind !== 'crossLine') return drawing.color;
  const line = resolveDrawingLinePresentationForSlot(drawing, scale === 'price' ? 'horizontal' : 'vertical');
  return line.visible && line.opacity > 0 ? line.color : null;
}

export interface ScaleMarks {
  prices: number[];
  bars: number[];
}

/** The numbers without the same one twice, and without what is no number. */
function distinct(values: readonly number[]): number[] {
  return [...new Set(values.filter(Number.isFinite))];
}

export function scaleMarksOf(drawing: ChartDrawing, isSelected: boolean): ScaleMarks {
  switch (drawing.kind) {
    case 'hline':
      return { prices: distinct([drawing.price]), bars: [] };
    case 'vline':
      return { prices: [], bars: distinct([drawing.barIndex]) };
    // It is read as a level. Where it begins counts only while it is worked on.
    case 'horizontalRay':
      return { prices: distinct([drawing.price]), bars: isSelected ? distinct([drawing.barIndex]) : [] };
    // Only their time counts: the height of their points means nothing.
    case 'dateRange':
    case 'fibTimeZone':
    case 'regressionTrend':
      return { prices: [], bars: distinct([drawing.startIndex, drawing.endIndex]) };
    case 'priceRange':
      return { prices: distinct([drawing.startPrice, drawing.endPrice]), bars: [] };
    case 'fibTimeExtension':
      return { prices: [], bars: distinct(drawing.anchors.map((anchor) => anchor.barIndex)) };
    default:
  }
  if ('anchors' in drawing) {
    return {
      prices: distinct(drawing.anchors.map((anchor) => anchor.price)),
      bars: distinct(drawing.anchors.map((anchor) => anchor.barIndex)),
    };
  }
  if ('startIndex' in drawing) {
    return { prices: distinct([drawing.startPrice, drawing.endPrice]), bars: distinct([drawing.startIndex, drawing.endIndex]) };
  }
  return { prices: distinct([drawing.price]), bars: distinct([drawing.barIndex]) };
}

export interface TimeTag {
  x: number;
  text: string;
  color: string;
}

export interface PlacedTimeTag extends TimeTag {
  left: number;
  width: number;
}

/** The tags beside each other in the width of the chart, each as near to its place as the others allow. */
export function placeTimeTags(tags: readonly TimeTag[], chartWidth: number, widthOf: (text: string) => number): PlacedTimeTag[] {
  const gap = 2;
  const placed = tags
    .filter((tag) => tag.x >= 0 && tag.x <= chartWidth)
    .sort((left, right) => left.x - right.x)
    .map((tag) => {
      const width = widthOf(tag.text);
      return { ...tag, width, left: Math.max(0, Math.min(tag.x - width / 2, chartWidth - width)) };
    });
  for (let index = 1; index < placed.length; index += 1) {
    const before = placed[index - 1];
    placed[index].left = Math.max(placed[index].left, before.left + before.width + gap);
  }
  let end = chartWidth;
  for (let index = placed.length - 1; index >= 0; index -= 1) {
    placed[index].left = Math.min(placed[index].left, end - placed[index].width);
    end = placed[index].left - gap;
  }
  return placed;
}
