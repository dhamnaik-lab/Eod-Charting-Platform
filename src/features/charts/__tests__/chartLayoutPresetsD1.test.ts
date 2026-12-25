import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  CHART_LAYOUT_PRESETS,
  getActiveChartLayoutPreset,
  getPresetTileGeometry,
  getPresetVisibleTileTabs,
  isChartLayoutPreset,
  normalizeTilePreset,
  planChartLayoutPreset,
} from '../chartLayoutPresets';
import { getVisibleTileTabs } from '../chartAutoTileLayout';
import {
  applyAutoTileLayout,
  applyChartLayoutPreset,
  type ChartLayoutPresetHandle,
} from '@/features/app/chartLayoutPresetActions';
import { getUiPreferences, resetUiPreferencesForTests } from '@/features/app/uiPreferences';
import { buildAppMenuBar } from '@/features/app/appMenuModel';

const tabs = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `t${i + 1}` }));

function mockHandle(count: number, activeIndex = 0) {
  const calls: string[] = [];
  const handle: ChartLayoutPresetHandle = {
    chartTabs: tabs(count),
    activeChartTabId: `t${activeIndex + 1}`,
    createChartTab: () => {
      handle.chartTabs = [...handle.chartTabs, { id: `t${handle.chartTabs.length + 1}` }];
      calls.push('create');
    },
    activateChartTab: (id: string) => calls.push(`activate:${id}`),
    setLayoutMode: (mode) => calls.push(`layout:${mode}`),
  };
  return { handle, calls };
}

describe('Smooth UI D1 layout presets', () => {
  afterEach(() => resetUiPreferencesForTests());

  it('offers Single, 2×1, 1×2, 2×2 and 1+2 and normalizes unknown tile presets to auto', () => {
    expect(CHART_LAYOUT_PRESETS.map((p) => p.id)).toEqual(['single', '2x1', '1x2', '2x2', '1+2']);
    expect(isChartLayoutPreset('2x2')).toBe(true);
    expect(isChartLayoutPreset('auto')).toBe(false);
    expect(normalizeTilePreset('1x2')).toBe('1x2');
    expect(normalizeTilePreset('tile-grid')).toBe('auto');
  });

  it('plans the tabs needed to fill every slot without removing charts', () => {
    expect(planChartLayoutPreset('single', 5)).toEqual({ layoutMode: 'single', tilePreset: null, tabsToCreate: 0 });
    expect(planChartLayoutPreset('2x2', 1)).toEqual({ layoutMode: 'tile', tilePreset: '2x2', tabsToCreate: 3 });
    expect(planChartLayoutPreset('2x1', 6).tabsToCreate).toBe(0);
  });

  it('shows exactly the preset slot count and keeps the active tab visible', () => {
    expect(getPresetVisibleTileTabs(tabs(5), 't1', '2x1').map((t) => t.id)).toEqual(['t1', 't2']);
    expect(getPresetVisibleTileTabs(tabs(5), 't5', '2x2').map((t) => t.id)).toEqual(['t1', 't2', 't3', 't5']);
    expect(getPresetVisibleTileTabs(tabs(8), 't1', 'auto')).toEqual(getVisibleTileTabs(tabs(8), 't1'));
  });

  it('uses fixed columns for presets and the existing auto geometry otherwise', () => {
    expect(getPresetTileGeometry('2x1', 2, 1200).columns).toBe(2);
    expect(getPresetTileGeometry('1x2', 2, 1200).columns).toBe(1);
    expect(getPresetTileGeometry('2x2', 4, 1200)).toEqual({ columns: 2, spans: [1, 1, 1, 1], minRowHeight: 0 });
    expect(getActiveChartLayoutPreset('single', '2x2')).toBe('single');
    expect(getActiveChartLayoutPreset('tile', '2x2')).toBe('2x2');
  });

  it('applies a preset by creating blank tabs, restoring the active tab and persisting the preset', () => {
    const { handle, calls } = mockHandle(1);
    applyChartLayoutPreset(handle, '2x2');
    expect(calls).toEqual(['create', 'create', 'create', 'activate:t1', 'layout:tile']);
    expect(getUiPreferences().tilePreset).toBe('2x2');
  });

  it('Single keeps the stored tile preset; Auto-Tile resets it to auto', () => {
    const { handle, calls } = mockHandle(3);
    applyChartLayoutPreset(handle, '1x2');
    applyChartLayoutPreset(handle, 'single');
    expect(getUiPreferences().tilePreset).toBe('1x2');
    applyAutoTileLayout(handle);
    expect(getUiPreferences().tilePreset).toBe('auto');
    expect(calls).toEqual(['layout:tile', 'layout:single', 'layout:tile']);
  });

  it('exposes presets in the View menu and checks Auto-Tile only for the auto preset', () => {
    type Node = { id?: string; checked?: boolean; items?: Node[] };
    const flatten = (nodes: Node[]): Node[] => nodes.flatMap((n) => [n, ...(n.items ? flatten(n.items) : [])]);
    const checkedIds = (tilePreset: string) =>
      flatten(
        buildAppMenuBar({ layoutMode: 'tile', tilePreset } as Parameters<typeof buildAppMenuBar>[0], []) as Node[],
      )
        .filter((n) => n.id?.startsWith('layout-') && n.checked)
        .map((n) => n.id);
    expect(checkedIds('auto')).toEqual(['layout-tile']);
    expect(checkedIds('2x2')).toEqual(['layout-preset-2x2']);
    const ids = JSON.stringify(buildAppMenuBar({ layoutMode: 'single' } as Parameters<typeof buildAppMenuBar>[0], []));
    for (const id of ['layout-preset-2x1', 'layout-preset-1x2', 'layout-preset-2x2', 'menu:applyLayoutPreset']) {
      expect(ids).toContain(id);
    }
  });

  it('routes preset commands through the shared action helpers (no store import in actions)', () => {
    const router = readFileSync(resolve(__dirname, '../../app/menuCommandRouter.ts'), 'utf8');
    expect(router).toContain("command === 'menu:applyLayoutPreset'");
    expect(router).toContain('applyChartLayoutPreset(');
    const actions = readFileSync(resolve(__dirname, '../../app/chartLayoutPresetActions.ts'), 'utf8');
    expect(actions).not.toContain('@/store/chartStore');
    const dialog = readFileSync(resolve(__dirname, '../../../components/LayoutManagerDialog.tsx'), 'utf8');
    expect(dialog).toContain('CHART_LAYOUT_PRESETS.map');
    expect(dialog).toContain('aria-pressed={active}');
  });
});
