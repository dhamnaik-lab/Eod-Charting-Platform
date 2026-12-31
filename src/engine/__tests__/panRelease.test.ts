import { afterAll, expect, it } from 'vitest';
import { flatBars, installPage } from './engineHarness';

const page = installPage();
afterAll(() => page.uninstall());

it('leaves the chart where the hand lets it go', () => {
  const frames: Array<(time: number) => void> = [];
  (globalThis as Record<string, unknown>).requestAnimationFrame = (frame: (time: number) => void) => frames.push(frame);
  const chart = page.mount(flatBars(300));
  chart.engine.setViewport({ startIndex: 100, endIndex: 200 });
  chart.engine.flushRenderFrame();
  const barWidth = chart.at(101, 100).x - chart.at(100, 100).x;

  chart.press({ x: 600, y: 120 });
  for (let x = 590; x >= 500; x -= 10) chart.move({ x, y: 120 });
  chart.release({ x: 500, y: 120 });
  const released = { ...chart.inner.viewport };
  expect(released.startIndex).toBeCloseTo(100 + 100 / barWidth, 0);

  // It used to run on, by as much again as it was drawn, for as long as frames came.
  for (let time = 16; time < 1_600; time += 16) frames.splice(0).forEach((frame) => frame(performance.now() + time));
  expect(chart.inner.viewport).toEqual(released);
});
