import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// A chart opened from a saved layout with Log on drew a linear scale: the
// display sync hook got the engine from a ref, which does not re-render when a
// new engine is made, so the new engine never received the saved Log setting.
describe('ChartCanvas display sync engine', () => {
  const source = readFileSync('src/components/ChartCanvas.tsx', 'utf8');

  it('passes a state engine to the display sync hook, not the ref', () => {
    expect(source).toContain('useChartDisplaySync(displayEngine, {');
    expect(source).not.toContain('useChartDisplaySync(engineRef.current');
  });

  it('publishes each new engine and clears it on unmount', () => {
    const mountAt = source.indexOf('engine.mount();');
    expect(mountAt).toBeGreaterThan(-1);
    const block = source.slice(mountAt, mountAt + 400);
    expect(block).toContain('setDisplayEngine(engine);');
    expect(block).toContain('setDisplayEngine(null);');
  });
});
