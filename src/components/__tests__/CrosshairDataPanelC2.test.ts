import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { CrosshairDataPanel } from '../CrosshairDataPanel';
import { getUiPreferences, resetUiPreferencesForTests } from '@/features/app/uiPreferences';

const read = (path: string) => readFileSync(resolve(__dirname, path), 'utf8');

describe('Smooth UI Phase 2 C2 crosshair data panel', () => {
  it('is off by default so the legend stays the default readout', () => {
    resetUiPreferencesForTests();
    expect(getUiPreferences().crosshairDataPanel).toBe(false);
  });

  it('renders a hidden, non-interactive, token-styled shell', () => {
    const html = renderToStaticMarkup(
      createElement(CrosshairDataPanel, { bars: [], overlays: [], axisWidth: 60, leftAxisWidth: 0 }),
    );
    expect(html).toContain('data-testid="crosshair-data-panel"');
    expect(html).toContain('aria-hidden="true"');
    expect(html).toContain('pointer-events:none');
    expect(html).toContain('visibility:hidden');
    expect(html).toContain('var(--legend-bg)');
    expect(html).not.toMatch(/#[0-9a-f]{3,6}\b/i);
  });

  it('coalesces updates into one rAF and paints the DOM without React state', () => {
    const source = read('../CrosshairDataPanel.tsx');
    expect(source).toContain('requestAnimationFrame');
    expect(source).toContain('cancelAnimationFrame');
    expect(source).toMatch(/if \(frameRef\.current !== null\) return;/);
    expect(source).not.toContain('useState');
    expect(source).not.toMatch(/transition|animation/);
  });

  it('is mounted conditionally in ChartCanvas and fed from crosshairMove without touching the legend', () => {
    const source = read('../ChartCanvas.tsx');
    expect(source).toContain("useUiPreference('crosshairDataPanel')");
    expect(source).toMatch(/\{crosshairDataPanelEnabled \? \(\s*<CrosshairDataPanel/);
    expect(source).toContain('crosshairDataPanelRef.current?.update(event.crosshair);');
    expect(source).toContain('<ChartPriceLegendOverlay');
    expect(source).toContain("import { getAllowedFutureBars } from '@/engine/ScaleManager';");
  });

  it('is toggleable from Chart Settings and the command palette', () => {
    const settings = read('../ChartSettingsDialog.tsx');
    expect(settings).toContain('label="Floating data panel"');
    expect(settings).toContain('setUiPreferences({ crosshairDataPanel: enabled })');
    const palette = read('../CommandPalette.tsx');
    expect(palette).toContain("name: 'Toggle Crosshair Data Panel'");
    expect(palette).toContain('setUiPreferences({ crosshairDataPanel: !getUiPreferences().crosshairDataPanel })');
  });
});
