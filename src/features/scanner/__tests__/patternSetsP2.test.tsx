import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const settingsStore = vi.hoisted(() => ({
  current: null as unknown,
  writes: [] as unknown[],
}));

vi.mock('@/features/app/appSettingsService', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/features/app/appSettingsService')>();
  return {
    ...actual,
    readAppSettings: vi.fn(async () => structuredClone(settingsStore.current)),
    writeAppSettings: vi.fn(async (settings: unknown) => {
      settingsStore.writes.push(structuredClone(settings));
      settingsStore.current = structuredClone(settings);
    }),
  };
});

import { chartPatternScannerDefinitions } from '@/features/chartPatterns';
import {
  DEFAULT_TOOLBAR_CHART_PATTERN_PREFERENCES,
  normalizeToolbarChartPatternPreferences,
  withToolbarPatternSet,
} from '@/features/chartPatterns/toolbarPreferences';
import {
  TOOLBAR_PATTERN_SET_CATALOGUE,
  ToolbarChartPatternSettingsDialog,
  countChangedPatternFilters,
} from '@/components/ToolbarChartPatternSettingsDialog';
import {
  CHART_PATTERN_SETTINGS_WINDOW_ID,
  CHART_PATTERN_SETTINGS_WINDOW_TITLE,
  openChartPatternSettingsWindow,
} from '@/components/ToolbarChartPatternSettingsWindow';
import { useWindowStore } from '@/store/windowStore';
import {
  DAILY_SCAN_ALL_CHART_PATTERNS,
  normalizeDailyScanPatternSet,
  resolveDailyScanSelection,
} from '@/features/scanner/dailyScan';
import {
  ALL_CHART_PATTERNS_SET_ID,
  createPatternSet,
  deletePatternSet,
  listPatternSetOptions,
  normalizeSavedPatternSets,
  renamePatternSet,
  resolvePatternSetScannerIds,
  savePatternSetIds,
  validatePatternSetName,
  type SavedPatternSet,
} from '@/features/scanner/patternSets';
import { updateSavedPatternSets } from '@/features/scanner/patternSetStore';
import { normalizeScannerWorkspaceProfile, type ScannerWorkspaceConfig } from '@/features/scanner/scannerWorkspace';

const chartIds = chartPatternScannerDefinitions.map((definition) => definition.id);
const NOW = '2026-12-16T10:00:00.000Z';

function savedSet(id: string, name: string, scannerIds: string[]): SavedPatternSet {
  return { id, name, scannerIds, createdAt: NOW, updatedAt: NOW };
}

const defaultConfig = {
  exchange: 'NSE',
  universeSource: 'symbol-list',
  selectedWatchlistIds: [],
  selectedScannerIds: [],
  lookbackBars: 800,
  maxSymbols: 500,
  executionMode: 'responsive',
  familyFilter: 'all',
  directionFilter: 'all',
  minScore: 0,
  recentOnly: false,
  activeSection: 'daily',
  resultView: 'compact',
  priorityFilter: 'all',
  prioritySort: 'category',
} as ScannerWorkspaceConfig;

describe('P2: pattern set model', () => {
  it('creates, renames, saves and deletes sets, refusing empty, built-in and duplicate names', () => {
    const created = createPatternSet([], 'My breakouts', [chartIds[2]!, chartIds[0]!, chartIds[2]!], NOW);
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    const set = created.set!;
    expect(set.id.startsWith('set-')).toBe(true);
    expect(set.scannerIds).toEqual([chartIds[2], chartIds[0]]);

    expect(validatePatternSetName(created.sets, '  ')).toMatch(/Enter a name/);
    expect(validatePatternSetName(created.sets, 'all chart patterns')).toMatch(/built-in/);
    expect(validatePatternSetName(created.sets, 'MY BREAKOUTS')).toMatch(/already exists/);
    expect(validatePatternSetName(created.sets, 'My breakouts', set.id)).toBeNull();
    expect(createPatternSet(created.sets, 'Other', [], NOW)).toMatchObject({ ok: false });
    expect(createPatternSet(created.sets, 'Other', [chartIds[0]!], NOW)).toMatchObject({ ok: true });

    const renamed = renamePatternSet(created.sets, set.id, 'Swing setups', '2026-12-17T00:00:00.000Z');
    expect(renamed.ok && renamed.sets[0]!.name).toBe('Swing setups');
    const saved = savePatternSetIds(created.sets, set.id, [chartIds[1]!], NOW);
    expect(saved.ok && saved.sets[0]!.scannerIds).toEqual([chartIds[1]]);
    expect(deletePatternSet(created.sets, set.id)).toMatchObject({ ok: true, sets: [] });
    expect(deletePatternSet(created.sets, 'set-missing')).toMatchObject({ ok: false });
  });

  it('normalizes stored sets: drops invalid entries, duplicate ids and names, duplicate scanner ids', () => {
    const sets = normalizeSavedPatternSets([
      { id: 'set-a', name: ' A ', scannerIds: ['x', 'x', 3, 'y'], createdAt: NOW },
      { id: 'set-a', name: 'Again', scannerIds: [] },
      { id: 'set-b', name: 'a', scannerIds: [] },
      { id: '', name: 'No id' },
      'junk',
    ]);
    expect(sets).toEqual([{ id: 'set-a', name: 'A', scannerIds: ['x', 'y'], createdAt: NOW, updatedAt: NOW }]);
    expect(normalizeSavedPatternSets(undefined)).toEqual([]);
  });

  it('resolves built-in and saved sets; the toolbar keeps chart patterns only; deleted sets resolve to null', () => {
    const all = resolvePatternSetScannerIds(ALL_CHART_PATTERNS_SET_ID, [], TOOLBAR_PATTERN_SET_CATALOGUE);
    expect(all).toEqual(chartIds);
    const breakouts = resolvePatternSetScannerIds('breakouts', [], TOOLBAR_PATTERN_SET_CATALOGUE)!;
    expect(breakouts.length).toBeGreaterThan(0);
    expect(breakouts).not.toContain('high_52w');
    expect(breakouts.every((id) => chartIds.includes(id))).toBe(true);

    const mine = savedSet('set-1', 'Mine', [chartIds[3]!, 'retired_pattern', chartIds[1]!]);
    expect(resolvePatternSetScannerIds('set-1', [mine], TOOLBAR_PATTERN_SET_CATALOGUE)).toEqual([chartIds[1], chartIds[3]]);
    expect(resolvePatternSetScannerIds('set-gone', [mine], TOOLBAR_PATTERN_SET_CATALOGUE)).toBeNull();
    expect(listPatternSetOptions([mine]).at(-1)).toMatchObject({ id: 'set-1', label: 'Mine', kind: 'saved' });
  });
});

describe('P2: profile storage', () => {
  beforeEach(() => {
    settingsStore.writes = [];
    settingsStore.current = {
      eodAlertRules: [{ id: 'keep-me' }],
      scannerWorkspace: { version: 1, current: defaultConfig, activeWorkspaceId: null, workspaces: [] },
    };
  });

  it('loads old profiles without sets and carries saved sets through normalization', () => {
    const old = normalizeScannerWorkspaceProfile({ version: 1, current: defaultConfig, activeWorkspaceId: null, workspaces: [] }, defaultConfig);
    expect('patternSets' in old).toBe(false);
    const withSets = normalizeScannerWorkspaceProfile(
      { version: 1, current: defaultConfig, activeWorkspaceId: null, workspaces: [], patternSets: [savedSet('set-1', 'Mine', [chartIds[0]!])] },
      defaultConfig,
    );
    expect(withSets.patternSets).toEqual([savedSet('set-1', 'Mine', [chartIds[0]!])]);
  });

  it('writes only the pattern sets onto the latest saved settings, and nothing on an error', async () => {
    const outcome = await updateSavedPatternSets((current) => createPatternSet(current, 'Mine', [chartIds[0]!], NOW));
    expect(outcome.set?.name).toBe('Mine');
    expect(settingsStore.writes).toHaveLength(1);
    const written = settingsStore.writes[0] as { eodAlertRules: unknown; scannerWorkspace: { current: unknown; patternSets: SavedPatternSet[] } };
    expect(written.eodAlertRules).toEqual([{ id: 'keep-me' }]);
    expect(written.scannerWorkspace.current).toEqual(defaultConfig);
    expect(written.scannerWorkspace.patternSets.map((set) => set.name)).toEqual(['Mine']);

    await expect(
      updateSavedPatternSets((current) => createPatternSet(current, 'mine', [chartIds[0]!], NOW)),
    ).rejects.toThrow(/already exists/);
    expect(settingsStore.writes).toHaveLength(1);
  });

  it('keeps the stored sets when the Scanner window saves its workspace', () => {
    const source = readFileSync(resolve(process.cwd(), 'src/components/ScannerWindow.tsx'), 'utf8');
    expect(source).toContain('delete workspace.patternSets;');
    expect(source).toContain('const storedSets = settings.scannerWorkspace.patternSets;');
    expect(source).toContain('savedPatternSets,\n    });'.replace(/\n/g, source.includes('\r\n') ? '\r\n' : '\n'));
  });
});

describe('P2: toolbar follows a set', () => {
  it('stores the followed set id only when there is one', () => {
    expect('patternSetId' in DEFAULT_TOOLBAR_CHART_PATTERN_PREFERENCES).toBe(false);
    const following = withToolbarPatternSet(DEFAULT_TOOLBAR_CHART_PATTERN_PREFERENCES, 'set-1');
    expect(following.patternSetId).toBe('set-1');
    expect(normalizeToolbarChartPatternPreferences(JSON.parse(JSON.stringify(following))).patternSetId).toBe('set-1');
    expect('patternSetId' in withToolbarPatternSet(following, null)).toBe(false);
    expect('patternSetId' in normalizeToolbarChartPatternPreferences({ patternSetId: '  ' })).toBe(false);
  });

  it('wires the saved sets into the toolbar', () => {
    const toolbar = readFileSync(resolve(process.cwd(), 'src/components/Toolbar.tsx'), 'utf8');
    // PW1: the settings open in their own app window, which embeds the dialog.
    expect(toolbar).toContain('<ToolbarChartPatternSettingsWindow');
    expect(toolbar).toContain('resolvePatternSetScannerIds(followedPatternSetId, savedPatternSets, TOOLBAR_PATTERN_SET_CATALOGUE)');
    expect(toolbar).toContain('updateChartPatternPrefs(withToolbarPatternSet(chartPatternPrefs, null));');
    expect(toolbar).not.toContain('function ToolbarChartPatternSettingsModal');
  });
});

describe('P2: Daily Scan uses the same sets', () => {
  const available = new Set([...chartIds, 'high_52w', 'nr7']);
  const mine = savedSet('set-1', 'Mine', [chartIds[4]!, chartIds[0]!]);

  it('accepts a saved set and scans its chart patterns', () => {
    expect(normalizeDailyScanPatternSet('set-1', [mine])).toBe('set-1');
    expect(normalizeDailyScanPatternSet('set-1')).toBe(DAILY_SCAN_ALL_CHART_PATTERNS);
    const selection = resolveDailyScanSelection({
      patternSet: 'set-1',
      chartPatternIds: chartIds,
      availableScannerIds: available,
      alertScannerIds: ['nr7'],
      savedPatternSets: [mine],
    });
    expect(selection.scannerIds).toEqual([chartIds[0], chartIds[4], 'nr7']);
    expect(selection.chartPatternIds).toEqual([chartIds[0], chartIds[4]]);
    expect(selection.missingPatternSet).toBeUndefined();
  });

  it('falls back to all chart patterns when the set was deleted', () => {
    const selection = resolveDailyScanSelection({
      patternSet: 'set-1',
      chartPatternIds: chartIds,
      availableScannerIds: available,
      alertScannerIds: [],
      savedPatternSets: [],
    });
    expect(selection.chartPatternIds).toEqual(chartIds);
    expect(selection.missingPatternSet).toBe(true);
  });

  it('lists My sets in the Daily Scan Patterns list', () => {
    const source = readFileSync(resolve(process.cwd(), 'src/components/ScannerWindow.tsx'), 'utf8');
    expect(source).toContain('<optgroup label="My sets" data-testid="scanner-daily-my-pattern-sets">');
    expect(source).toContain('The chosen pattern set no longer exists; the Daily Scan uses all chart patterns.');
  });
});

describe('P2: compact settings dialog', () => {
  const render = (overrides: Partial<Parameters<typeof ToolbarChartPatternSettingsDialog>[0]> = {}) =>
    renderToStaticMarkup(
      <ToolbarChartPatternSettingsDialog
        enabledIds={chartIds.slice(0, 3)}
        autoEnabled={false}
        preferences={DEFAULT_TOOLBAR_CHART_PATTERN_PREFERENCES}
        savedPatternSets={[savedSet('set-1', 'Mine', [chartIds[0]!])]}
        onChangePreferences={vi.fn()}
        onToggleAuto={vi.fn()}
        search=""
        onSearchChange={vi.fn()}
        onChangeIds={vi.fn()}
        onClose={vi.fn()}
        onScanNow={vi.fn()}
        {...overrides}
      />,
    );

  it('puts mode, sensitivity, pattern set and scan on the first row, and folds the rest away', () => {
    const markup = render();
    for (const id of ['toolbar-chart-pattern-view-mode', 'toolbar-chart-pattern-sensitivity', 'toolbar-chart-pattern-set']) {
      expect(markup).toContain(`data-testid="${id}"`);
    }
    expect(markup).toContain('Scan Active Chart');
    expect(markup).toContain('<optgroup label="My sets"><option value="set-1">Mine</option></optgroup>');
    expect(markup).toContain(`Patterns (3 / ${chartIds.length})`);
    expect(markup).not.toContain('toolbar-chart-pattern-history-options');
    expect(markup).toMatch(/<details[^>]*data-testid="toolbar-chart-pattern-filters"/);
    expect(markup).not.toMatch(/<details[^>]*open=""[^>]*data-testid="toolbar-chart-pattern-filters"/);
    expect(markup).toMatch(/<details[^>]*open=""[^>]*data-testid="toolbar-chart-pattern-list"/);
    expect(markup).toContain('Save as new set…');
    expect(markup).not.toContain('>Rename<');
  });

  it('shows History options only in History, and set actions for a followed saved set', () => {
    const markup = render({
      preferences: { ...withToolbarPatternSet(DEFAULT_TOOLBAR_CHART_PATTERN_PREFERENCES, 'set-1'), viewMode: 'history' },
    });
    expect(markup).toContain('data-testid="toolbar-chart-pattern-history-options"');
    expect(markup).toContain('data-testid="toolbar-chart-pattern-full-history"');
    expect(markup).toContain('>Rename<');
    expect(markup).toContain('>Delete<');
    expect(markup).not.toMatch(/<details[^>]*open=""[^>]*data-testid="toolbar-chart-pattern-list"/);
  });

  it('counts status, size and drawing settings that differ from the defaults', () => {
    expect(countChangedPatternFilters(DEFAULT_TOOLBAR_CHART_PATTERN_PREFERENCES)).toBe(0);
    const changed = {
      ...DEFAULT_TOOLBAR_CHART_PATTERN_PREFERENCES,
      enabledScales: DEFAULT_TOOLBAR_CHART_PATTERN_PREFERENCES.enabledScales.slice(1),
      drawingOptions: { ...DEFAULT_TOOLBAR_CHART_PATTERN_PREFERENCES.drawingOptions, showPivotPoints: true },
    };
    expect(countChangedPatternFilters(changed)).toBe(2);
    expect(render({ preferences: changed })).toContain('Status, size &amp; drawing (2 changed)');
  });

  it('ESC01: is a modal dialog that Escape closes through the shared focus hook', () => {
    expect(render()).toMatch(/<div role="dialog" aria-modal="true" aria-label="Chart Patterns Settings"/);
    const source = readFileSync(resolve(process.cwd(), 'src/components/ToolbarChartPatternSettingsDialog.tsx'), 'utf8');
    // PW1: the hook is off when embedded in its window (the window handles focus and Escape).
    expect(source).toContain('useDialogFocus(dialogRef, onClose, true, !embedded);');
    expect(source).toContain('ref={dialogRef}');
    // The hook comes after every useState so the Toolbar test harnesses keep their slot order.
    expect(source.indexOf('useDialogFocus(dialogRef, onClose, true, !embedded);')).toBeGreaterThan(
      source.lastIndexOf('useState<'),
    );
  });

  it('PW1: embedded in its window, it has no backdrop, modal marker or own close button', () => {
    const markup = render({ embedded: true });
    expect(markup).not.toContain('aria-modal');
    expect(markup).not.toContain('role="dialog"');
    expect(markup).not.toContain('aria-label="Close"');
    expect(markup).not.toContain('rgba(0, 0, 0, 0.45)');
    expect(markup).toContain('data-testid="toolbar-chart-pattern-settings"');
    expect(markup).toContain('data-testid="toolbar-chart-pattern-view-mode"');
    expect(markup).toContain('Scan Active Chart');
  });

  it('PW1: opens a full window in the window store and closes it again', () => {
    const close = openChartPatternSettingsWindow(useWindowStore.getState(), { width: 1600, height: 900 });
    const win = useWindowStore.getState().windows[CHART_PATTERN_SETTINGS_WINDOW_ID]!;
    expect(win).toMatchObject({
      title: CHART_PATTERN_SETTINGS_WINDOW_TITLE,
      isOpen: true,
      isMinimized: false,
      minWidth: 520,
      minHeight: 360,
      bounds: { x: 460, y: 113, width: 680, height: 560 },
    });
    close();
    expect(useWindowStore.getState().windows[CHART_PATTERN_SETTINGS_WINDOW_ID]!.isOpen).toBe(false);
    // Reopening keeps the session's size and position.
    useWindowStore.getState().moveWindow(CHART_PATTERN_SETTINGS_WINDOW_ID, 40, 50);
    openChartPatternSettingsWindow(useWindowStore.getState(), { width: 1600, height: 900 })();
    expect(useWindowStore.getState().windows[CHART_PATTERN_SETTINGS_WINDOW_ID]!.bounds).toMatchObject({ x: 40, y: 50 });
    useWindowStore.getState().unregisterWindow(CHART_PATTERN_SETTINGS_WINDOW_ID);

    const source = readFileSync(resolve(process.cwd(), 'src/components/ToolbarChartPatternSettingsWindow.tsx'), 'utf8');
    expect(source).toContain('<FloatingWindow id={CHART_PATTERN_SETTINGS_WINDOW_ID} preserveChildrenWhenMinimized onClose={props.onClose}>');
    expect(source).toContain('<ToolbarChartPatternSettingsDialog {...props} embedded />');
  });
});
