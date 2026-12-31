import { expect, it } from 'vitest';
import { placeInside } from '../ChartDrawingContextMenu';

it('puts the menu of a drawing inside the chart, by the size it has', () => {
  // Four lines are 130 high. The place for it was reckoned with three.
  expect(placeInside(100, 130, 600)).toBe(100);
  expect(placeInside(590, 130, 600)).toBe(466);
  expect(placeInside(-20, 130, 600)).toBe(4);
  expect(placeInside(50, 130, 100)).toBe(4);
});
