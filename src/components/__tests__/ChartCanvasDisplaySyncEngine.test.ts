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

  // The BUY and SELL marks of the user's own rules went missing after a restart and after a change of tab: the rules
  // are the same for every tab, so nothing sent them to the new engine.
  it('sends the signal rules and the volume profile to each new engine', () => {
    const at = source.indexOf('.setSignalRules(signalRules)');
    expect(at).toBeGreaterThan(-1);
    const effect = source.slice(source.lastIndexOf('useEffect(', at), source.indexOf(']);', at) + 3);
    expect(effect).toContain('displayEngine.setVolumeProfileConfig(');
    expect(effect).toContain('displayEngine.setSignalRules(signalRules)');
    expect(effect).toContain('[displayEngine, volumeProfileEnabled, signalRules]');
    expect(source.split('.setSignalRules(').length).toBe(2);
  });

  // The crosshair stays the chosen tool when the tab changes, so its value alone does not tell the new engine.
  it('sends the chosen tool to each new engine', () => {
    const at = source.indexOf('.setDrawingTool(activeDrawingTool)');
    expect(at).toBeGreaterThan(-1);
    const effect = source.slice(source.lastIndexOf('useEffect(', at), source.indexOf(']);', at) + 3);
    expect(effect).toContain('displayEngine?.setDrawingTool(activeDrawingTool)');
    expect(effect).toContain('[displayEngine, activeDrawingTool]');
  });
});
