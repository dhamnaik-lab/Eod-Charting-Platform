import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  applyUiDensityToElement,
  DEFAULT_UI_DENSITY,
  getUiDensityLabel,
  isUiDensity,
  normalizeUiDensity,
  UI_DENSITY_OPTIONS,
  UI_DENSITY_ROW_OFFSETS,
} from '../uiDensity';
import { getWatchlistRowHeight } from '@/features/watchlists/watchlistRowVisuals';
import { buildAppMenuBar } from '../appMenuModel';

const readSource = (relative: string) => readFileSync(resolve(__dirname, relative), 'utf8');

describe('Phase D2 UI density', () => {
  it('normalizes and guards density values', () => {
    expect(DEFAULT_UI_DENSITY).toBe('normal');
    expect(UI_DENSITY_OPTIONS.map((o) => o.id)).toEqual(['compact', 'normal', 'large']);
    expect(isUiDensity('large')).toBe(true);
    expect(isUiDensity('huge')).toBe(false);
    expect(isUiDensity(undefined)).toBe(false);
    expect(normalizeUiDensity('compact')).toBe('compact');
    expect(normalizeUiDensity('bogus')).toBe('normal');
    expect(normalizeUiDensity(null)).toBe('normal');
    expect(getUiDensityLabel('large')).toBe('Large');
  });

  it('reconciles with the C1 watchlist density instead of duplicating it', () => {
    expect(UI_DENSITY_ROW_OFFSETS.normal).toBe(0);
    expect(getWatchlistRowHeight('compact')).toBe(24);
    expect(getWatchlistRowHeight('comfortable', 'normal')).toBe(30);
    expect(getWatchlistRowHeight('compact', 'compact')).toBe(24 + UI_DENSITY_ROW_OFFSETS.compact);
    expect(getWatchlistRowHeight('comfortable', 'large')).toBe(30 + UI_DENSITY_ROW_OFFSETS.large);
    expect(getWatchlistRowHeight('compact', 'compact')).toBeLessThan(getWatchlistRowHeight('compact', 'large'));
  });

  it('applies the density to an element dataset', () => {
    const element = { dataset: {} as Record<string, string | undefined> };
    applyUiDensityToElement(element, 'large');
    expect(element.dataset.uiDensity).toBe('large');
    applyUiDensityToElement(element, 'bogus' as never);
    expect(element.dataset.uiDensity).toBe('normal');
    expect(() => applyUiDensityToElement(null, 'compact')).not.toThrow();
  });

  it('defines density tokens in global.css without a second reduced-motion block', () => {
    const css = readSource('../../../styles/global.css');
    expect(css).toMatch(/html\[data-ui-density="compact"\]\s*\{/);
    expect(css).toMatch(/html\[data-ui-density="large"\]\s*\{/);
    expect(css).toContain('--control-h:');
    expect(css).toContain('--row-h:');
    expect(css).toContain('--menu-font-size:');
    expect(css).toContain('--dialog-pad: 16px;');
    expect(css.match(/@media\s*\(prefers-reduced-motion/g)?.length).toBe(1);
  });

  it('exposes View > UI Density menu commands with the active density checked', () => {
    type Node = { id?: string; checked?: boolean; command?: string; items?: Node[] };
    const flatten = (nodes: Node[]): Node[] => nodes.flatMap((n) => [n, ...(n.items ? flatten(n.items) : [])]);
    const nodes = flatten(
      buildAppMenuBar({ uiDensity: 'large' } as Parameters<typeof buildAppMenuBar>[0], []) as Node[],
    ).filter((n) => n.id?.startsWith('ui-density-'));
    expect(nodes.map((n) => n.id)).toEqual(['ui-density-compact', 'ui-density-normal', 'ui-density-large']);
    expect(nodes.every((n) => n.command === 'menu:setUiDensity')).toBe(true);
    expect(nodes.filter((n) => n.checked).map((n) => n.id)).toEqual(['ui-density-large']);
  });

  it('wires router, root effect, Settings and menu state', () => {
    const router = readSource('../menuCommandRouter.ts');
    expect(router).toContain("command === 'menu:setUiDensity' && isUiDensity(payload)");
    expect(router).toContain('setUiPreferences({ uiDensity: payload })');
    const root = readSource('../../../RootApp.tsx');
    expect(root).toContain('applyUiDensityToElement(document.documentElement');
    const settings = readSource('../../../components/SettingsDialog.tsx');
    expect(settings).toContain('id="settings-ui-density"');
    expect(settings).toContain('mergeUiPreferences');
    expect(readSource('../../../components/AppTitleBar.tsx')).toContain("useUiPreference('uiDensity')");
    expect(readSource('../../../components/CommandPalette.tsx')).toContain('uiDensity: getUiPreferences().uiDensity');
  });
});
