import { isValidElement, type ReactElement, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { OHLCBar } from '@/engine/types';
import type { ChartPatternEvaluationExecutor } from '@/features/chartPatterns/workerClient';
import type {
  ToolbarChartPatternEvaluationInput,
  ToolbarChartPatternEvaluationOutput,
} from '@/features/chartPatterns/evaluation';
import { createToolbarChartPatternCache } from '@/features/chartPatterns/toolbarChartPatternCache';
import type { ScannerResult } from '@/plugins/scanner/types';

type HookSlot =
  | { kind: 'state'; value: unknown }
  | { kind: 'ref'; current: unknown }
  | { kind: 'effect'; deps: readonly unknown[] | undefined; cleanup?: (() => void) | void };

const harness = vi.hoisted(() => {
  const state: {
    slots: HookSlot[];
    cursor: number;
    pendingEffects: Array<{ index: number; effect: () => void | (() => void); deps: readonly unknown[] | undefined }>;
    dirty: boolean;
    mounted: boolean;
    chart: any;
    ui: any;
    desktopApi: { getEodData: ReturnType<typeof vi.fn> };
    executors: Array<{
      evaluate: ReturnType<typeof vi.fn>;
      evaluateToolbar: ReturnType<typeof vi.fn>;
      cancel: ReturnType<typeof vi.fn>;
      dispose: ReturnType<typeof vi.fn>;
    }>;
    evaluateToolbarImpl: ((input: ToolbarChartPatternEvaluationInput) => Promise<ToolbarChartPatternEvaluationOutput>) | null;
  } = {
    slots: [],
    cursor: 0,
    pendingEffects: [],
    dirty: false,
    mounted: false,
    chart: null,
    ui: null,
    desktopApi: { getEodData: vi.fn() },
    executors: [],
    evaluateToolbarImpl: null,
  };
  return state;
});

function depsEqual(prev: readonly unknown[] | undefined, next: readonly unknown[] | undefined): boolean {
  if (!prev || !next || prev.length !== next.length) return false;
  return prev.every((value, index) => Object.is(value, next[index]));
}

vi.mock('react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react')>();
  return {
    ...actual,
    useState: <T,>(initial: T | (() => T)) => {
      const index = harness.cursor++;
      if (index >= harness.slots.length) {
        const value = typeof initial === 'function' ? (initial as () => T)() : initial;
        harness.slots.push({ kind: 'state', value });
      }
      const slot = harness.slots[index] as Extract<HookSlot, { kind: 'state' }>;
      const setState = (next: T | ((prev: T) => T)) => {
        const resolved = typeof next === 'function' ? (next as (prev: T) => T)(slot.value as T) : next;
        if (!Object.is(slot.value, resolved)) {
          slot.value = resolved;
          harness.dirty = true;
        }
      };
      return [slot.value as T, setState] as const;
    },
    useRef: <T,>(initial: T) => {
      const index = harness.cursor++;
      if (index >= harness.slots.length) {
        harness.slots.push({ kind: 'ref', current: initial });
      }
      return harness.slots[index] as { current: T };
    },
    useEffect: (effect: () => void | (() => void), deps?: readonly unknown[]) => {
      const index = harness.cursor++;
      if (index >= harness.slots.length) {
        harness.slots.push({ kind: 'effect', deps: undefined, cleanup: undefined });
        harness.pendingEffects.push({ index, effect, deps });
        return;
      }
      const slot = harness.slots[index] as Extract<HookSlot, { kind: 'effect' }>;
      if (!depsEqual(slot.deps, deps)) {
        harness.pendingEffects.push({ index, effect, deps });
      }
    },
  };
});

vi.mock('@/platform', () => ({
  getDesktopApi: () => harness.desktopApi,
}));

vi.mock('@/platform/nativeScannerBridge', () => ({
  readNativeScannerCapabilities: vi.fn(async () => ({
    defaultEnabled: false,
    workerCount: 0,
    supportedPatternIds: [],
  })),
}));

vi.mock('@/store/chartStore', () => {
  const hook = (selector: (state: typeof harness.chart) => unknown) => selector(harness.chart);
  hook.getState = () => harness.chart;
  return {
    useChartStore: hook,
    getActiveChartTab: (tabs: Array<{ id: string }>, id: string) =>
      tabs.find((tab) => tab.id === id) ?? tabs[0] ?? null,
  };
});

vi.mock('@/store/uiStore', () => ({
  useUiStore: (selector: (state: typeof harness.ui) => unknown) => selector(harness.ui),
}));

vi.mock('@/components/ChartHeader', () => ({ ChartHeader: () => null }));
vi.mock('@/components/CustomFormulaDialog', () => ({ CustomFormulaDialog: () => null }));
vi.mock('@/components/CompareOverlayDialog', () => ({ CompareOverlayDialog: () => null }));
// PW3: the Toolbar renders Custom Formula and Compare as full windows.
vi.mock('@/components/CustomFormulaWindow', () => ({ CustomFormulaWindow: () => null }));
vi.mock('@/components/CompareOverlayWindow', () => ({ CompareOverlayWindow: () => null }));
// PW1: the Chart Patterns settings open in a FloatingWindow, whose store hooks cannot run in
// this hook-slot harness; pass its children through so the settings stay searchable.
vi.mock('@/components/FloatingWindow', () => ({
  FloatingWindow: ({ children }: { children?: unknown }) => children ?? null,
}));
// P1: these tests cover auto-recognize and one-shot mechanics, which work the same in every
// mode; they use History (study) with no quality floor, the toolbar's behaviour before P1.
vi.mock('@/features/chartPatterns/toolbarPreferences', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/features/chartPatterns/toolbarPreferences')>();
  return {
    ...actual,
    readStoredToolbarChartPatternPreferences: () => ({
      ...actual.DEFAULT_TOOLBAR_CHART_PATTERN_PREFERENCES,
      viewMode: 'history' as const,
      sensitivity: 'aggressive' as const,
    }),
  };
});

vi.mock('@/features/chartPatterns/workerClient', () => ({
  createChartPatternEvaluationExecutor: (): ChartPatternEvaluationExecutor => {
    const executor = {
      evaluate: vi.fn(),
      evaluateToolbar: vi.fn((input: ToolbarChartPatternEvaluationInput) =>
        harness.evaluateToolbarImpl
          ? harness.evaluateToolbarImpl(input)
          : Promise.resolve({ results: [], cancelled: false }),
      ),
      cancel: vi.fn(),
      dispose: vi.fn(),
    };
    harness.executors.push(executor);
    return executor;
  },
}));

import { AUTO_CHART_PATTERN_DEBOUNCE_MS, Toolbar } from '@/components/Toolbar';

function makeBars(count = 160, base = 100): OHLCBar[] {
  return Array.from({ length: count }, (_, index) => ({
    date: new Date(Date.UTC(2028, 0, index + 1)).toISOString().slice(0, 10),
    timestamp: Date.UTC(2028, 0, index + 1),
    open: base + (index % 5),
    high: base + (index % 5) + 3,
    low: base + (index % 5) - 2,
    close: base + (index % 5) + 1,
    volume: 100_000,
  }));
}

function makePattern(symbol: string, scannerName = 'Double Bottom', date = '2028-02-05'): ScannerResult {
  return {
    symbol,
    exchange: 'NSE',
    scannerId: 'chart_double_bottom',
    scannerName,
    categoryId: 'chart_reversal',
    categoryName: 'Reversal Chart Patterns',
    date,
    matched: true,
    direction: 'bullish',
    score: 80,
    generatedAt: '2028-02-05T00:00:00.000Z',
    history: { firstMatchedDate: '2028-01-15', lastMatchedDate: date, matchCount: 2 },
    chartPattern: {
      family: 'reversal',
      confidence: 80,
      patternStartDate: '2028-01-15',
      patternEndDate: date,
      geometry: {
        family: 'double-top-bottom',
        trendLines: [
          {
            id: 'neck',
            role: 'neckline',
            start: { date: '2028-01-15', price: 105 },
            end: { date, price: 105 },
          },
        ],
      },
    },
  };
}

function flattenText(node: ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(flattenText).join('');
  if (isValidElement<{ children?: ReactNode }>(node)) return flattenText(node.props.children);
  return '';
}

function findElement(
  node: ReactNode,
  predicate: (el: ReactElement<Record<string, any>>) => boolean,
): ReactElement<Record<string, any>> | null {
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findElement(child, predicate);
      if (found) return found;
    }
    return null;
  }
  if (!isValidElement<Record<string, any>>(node)) return null;
  if (predicate(node)) return node;
  if (typeof node.type === 'function') {
    const rendered = (node.type as (props: Record<string, any>) => ReactNode)(node.props);
    const found = findElement(rendered, predicate);
    if (found) return found;
  }
  if (node.props.children !== undefined) {
    return findElement(node.props.children, predicate);
  }
  return null;
}

function renderToolbar(): ReactNode {
  harness.mounted = true;
  let tree: ReactNode = null;
  let iterations = 0;
  do {
    harness.dirty = false;
    harness.cursor = 0;
    harness.pendingEffects = [];
    tree = Toolbar();
    const pending = harness.pendingEffects.splice(0);
    for (const item of pending) {
      const slot = harness.slots[item.index] as Extract<HookSlot, { kind: 'effect' }>;
      slot.cleanup?.();
      slot.deps = item.deps;
      slot.cleanup = item.effect();
    }
    iterations += 1;
    if (iterations > 10) throw new Error('Infinite render loop in Toolbar ACP-03 harness');
  } while (harness.dirty);
  return tree;
}

function unmountToolbar() {
  if (!harness.mounted) return;
  for (const slot of harness.slots) {
    if (slot.kind === 'effect') {
      slot.cleanup?.();
      slot.cleanup = undefined;
    }
  }
  harness.slots = [];
  harness.pendingEffects = [];
  harness.mounted = false;
}

async function flushMicrotasks() {
  for (let i = 0; i < 10; i += 1) {
    await Promise.resolve();
  }
}

describe('ACP-03 / CP-1: Auto Chart Patterns (settings opt-in), one-shot clicks, debounced navigation, and LRU cache', () => {
  // 160 daily bars produce ~23 weekly bars (>= 20-bar minimum for Weekly timeframe tests)
  const barsBySymbol: Record<string, OHLCBar[]> = {
    RELIANCE: makeBars(160, 2500),
    TCS: makeBars(160, 3800),
    INFY: makeBars(160, 1600),
  };

  beforeEach(() => {
    vi.useFakeTimers();
    harness.slots = [];
    harness.cursor = 0;
    harness.pendingEffects = [];
    harness.dirty = false;
    harness.mounted = false;
    harness.executors = [];
    harness.evaluateToolbarImpl = async (input) => ({
      results: [makePattern(input.target.symbol, `${input.target.symbol} Pattern`)],
      cancelled: false,
    });

    const tab = {
      id: 'tab-1',
      instrument: { exchange: 'NSE', symbol: 'RELIANCE' },
      requestedInstrument: { exchange: 'NSE', symbol: 'RELIANCE' },
      layoutMode: 'single',
      chartType: 'candles',
      showVolume: true,
      indicators: [],
      drawings: [],
      rawBars: barsBySymbol.RELIANCE,
      displayBars: barsBySymbol.RELIANCE,
      timeframe: 'D',
      loadedAdjusted: true,
      loadedDividendAdjusted: true,
      loadedRightsAdjusted: true,
    };

    harness.chart = {
      chartTabs: [tab],
      activeChartTabId: 'tab-1',
      snapshot: { activeDatabasePath: 'DB_A' },
      isDatabaseTransitioning: false,
      adjustedMode: true,
      addIndicatorCatalog: vi.fn(),
      addCustomFormulaIndicator: vi.fn(),
      addCompareOverlay: vi.fn(),
      removeCompareOverlay: vi.fn(),
      removeIndicator: vi.fn(),
      setShowVolume: vi.fn(),
      setChartType: vi.fn(),
      setAdjustedMode: vi.fn(),
      addToast: vi.fn(),
      updateIndicator: vi.fn(),
      scrollToViewportStart: vi.fn(),
    };

    harness.ui = {
      compareDialogOpen: false,
      closeCompareDialog: vi.fn(),
      customFormulaDialogOpen: false,
      closeCustomFormulaDialog: vi.fn(),
      requestChartScreenshot: vi.fn(),
      showScannerChartOverlay: vi.fn((overlay) => {
        harness.ui.scannerChartOverlay = overlay;
      }),
      clearScannerChartOverlay: vi.fn(() => {
        harness.ui.scannerChartOverlay = null;
      }),
      showScannerPatternMap: vi.fn((entries) => {
        harness.ui.scannerPatternMap = { entries, selectedEntryId: null, showVisibleGeometry: false };
      }),
      clearScannerPatternMap: vi.fn(() => {
        harness.ui.scannerPatternMap = null;
      }),
      setScannerPatternMapVisibleGeometry: vi.fn(),
      autoChartPatternsEnabled: false,
      setAutoChartPatternsEnabled: vi.fn((enabled: boolean) => {
        harness.ui.autoChartPatternsEnabled = enabled;
      }),
      openAlertManager: vi.fn(),
      openSignalSettingsDialog: vi.fn(),
      openIndicatorPicker: vi.fn(),
      setCommandPaletteOpen: vi.fn(),
      signalRules: [],
      signalSettingsDialogOpen: false,
      scannerChartOverlay: null,
      scannerPatternMap: null,
    };

    harness.desktopApi.getEodData = vi.fn(async ({ symbol }: { symbol: string }) => ({
      instrument: { exchange: 'NSE', symbol },
      bars: harness.chart.chartTabs[0].rawBars,
      adjusted: harness.chart.chartTabs[0].loadedAdjusted,
      includeDividendAdjustments: harness.chart.chartTabs[0].loadedDividendAdjusted,
      includeRightsAdjustments: harness.chart.chartTabs[0].loadedRightsAdjusted,
      events: [],
    }));
  });

  afterEach(() => {
    unmountToolbar();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  it('automatically recognizes patterns across symbol, timeframe, and price-basis changes silently once enabled', async () => {
    // CP-1: auto-recognize is switched on from the settings checkbox, not by a click.
    harness.ui.autoChartPatternsEnabled = true;
    let tree = renderToolbar();
    await vi.advanceTimersByTimeAsync(AUTO_CHART_PATTERN_DEBOUNCE_MS);
    await flushMicrotasks();
    tree = renderToolbar();

    expect(harness.ui.autoChartPatternsEnabled).toBe(true);
    expect(harness.ui.showScannerChartOverlay).toHaveBeenCalledTimes(1);
    expect(harness.ui.showScannerChartOverlay.mock.calls[0][0].scannerName).toBe('RELIANCE Pattern');
    const toastCountAfterManual = harness.chart.addToast.mock.calls.length;
    expect(toastCountAfterManual).toBe(0);

    // Switch symbol to TCS -> debounced auto-scan runs silently without re-clicking
    harness.chart.chartTabs[0] = {
      ...harness.chart.chartTabs[0],
      instrument: { exchange: 'NSE', symbol: 'TCS' },
      requestedInstrument: { exchange: 'NSE', symbol: 'TCS' },
      rawBars: barsBySymbol.TCS,
      displayBars: barsBySymbol.TCS,
    };
    tree = renderToolbar();
    expect(findElement(tree, (el) => el.type === 'button' && flattenText(el) === 'Chart Patterns')!.props['aria-pressed']).toBe(true);

    await vi.advanceTimersByTimeAsync(AUTO_CHART_PATTERN_DEBOUNCE_MS);
    await flushMicrotasks();
    tree = renderToolbar();

    expect(harness.ui.showScannerChartOverlay).toHaveBeenCalledTimes(2);
    expect(harness.ui.showScannerChartOverlay.mock.calls[1][0].scannerName).toBe('TCS Pattern');
    // Auto navigation does not spam toasts
    expect(harness.chart.addToast).toHaveBeenCalledTimes(toastCountAfterManual);

    // Switch timeframe from D to W -> auto-rescans TCS on Weekly bars
    harness.chart.chartTabs[0] = {
      ...harness.chart.chartTabs[0],
      timeframe: 'W',
    };
    renderToolbar();
    await vi.advanceTimersByTimeAsync(AUTO_CHART_PATTERN_DEBOUNCE_MS);
    await flushMicrotasks();
    expect(harness.ui.showScannerChartOverlay).toHaveBeenCalledTimes(3);
    expect(harness.ui.showScannerChartOverlay.mock.calls[2][0].timeframe).toBe('W');

    // Switch price basis from Adjusted to Raw -> auto-rescans TCS on Raw bars
    const rawTcsBars = makeBars(45, 3900);
    harness.chart.chartTabs[0] = {
      ...harness.chart.chartTabs[0],
      timeframe: 'D',
      loadedAdjusted: false,
      loadedDividendAdjusted: false,
      loadedRightsAdjusted: false,
      rawBars: rawTcsBars,
      displayBars: rawTcsBars,
    };
    renderToolbar();
    await vi.advanceTimersByTimeAsync(AUTO_CHART_PATTERN_DEBOUNCE_MS);
    await flushMicrotasks();
    expect(harness.ui.showScannerChartOverlay).toHaveBeenCalledTimes(4);
    expect(harness.ui.showScannerChartOverlay.mock.calls[3][0].priceBasis).toEqual({
      adjusted: false,
      includeDividendAdjustments: false,
      includeRightsAdjustments: false,
    });
  });

  it('debounces rapid symbol browsing so intermediate symbols are never scanned', async () => {
    // CP-1: auto-recognize is switched on from the settings checkbox, not by a click.
    harness.ui.autoChartPatternsEnabled = true;
    renderToolbar();
    await vi.advanceTimersByTimeAsync(AUTO_CHART_PATTERN_DEBOUNCE_MS);
    await flushMicrotasks();
    renderToolbar();
    expect(harness.executors[0]!.evaluateToolbar).toHaveBeenCalledTimes(1);

    // Rapidly browse TCS -> INFY before debounce elapses
    harness.chart.chartTabs[0] = {
      ...harness.chart.chartTabs[0],
      instrument: { exchange: 'NSE', symbol: 'TCS' },
      requestedInstrument: { exchange: 'NSE', symbol: 'TCS' },
      rawBars: barsBySymbol.TCS,
      displayBars: barsBySymbol.TCS,
    };
    renderToolbar();
    await vi.advanceTimersByTimeAsync(50);

    harness.chart.chartTabs[0] = {
      ...harness.chart.chartTabs[0],
      instrument: { exchange: 'NSE', symbol: 'INFY' },
      requestedInstrument: { exchange: 'NSE', symbol: 'INFY' },
      rawBars: barsBySymbol.INFY,
      displayBars: barsBySymbol.INFY,
    };
    renderToolbar();
    await vi.advanceTimersByTimeAsync(AUTO_CHART_PATTERN_DEBOUNCE_MS);
    await flushMicrotasks();

    // Only RELIANCE (initial) and INFY (final settled symbol) were evaluated; TCS was skipped
    expect(harness.executors[0]!.evaluateToolbar).toHaveBeenCalledTimes(2);
    expect(harness.executors[0]!.evaluateToolbar.mock.calls[1][0].target.symbol).toBe('INFY');
  });

  it('serves revisiting a symbol with unchanged rawBars from LRU cache and invalidates when bars refresh or turning OFF', async () => {
    // CP-1: auto-recognize is switched on from the settings checkbox, not by a click.
    harness.ui.autoChartPatternsEnabled = true;
    let tree = renderToolbar();
    await vi.advanceTimersByTimeAsync(AUTO_CHART_PATTERN_DEBOUNCE_MS);
    await flushMicrotasks();
    renderToolbar();
    expect(harness.desktopApi.getEodData).toHaveBeenCalledTimes(1);
    expect(harness.executors[0]!.evaluateToolbar).toHaveBeenCalledTimes(1);

    // Switch to TCS (cold scan)
    harness.chart.chartTabs[0] = {
      ...harness.chart.chartTabs[0],
      instrument: { exchange: 'NSE', symbol: 'TCS' },
      requestedInstrument: { exchange: 'NSE', symbol: 'TCS' },
      rawBars: barsBySymbol.TCS,
      displayBars: barsBySymbol.TCS,
    };
    renderToolbar();
    await vi.advanceTimersByTimeAsync(AUTO_CHART_PATTERN_DEBOUNCE_MS);
    await flushMicrotasks();
    expect(harness.desktopApi.getEodData).toHaveBeenCalledTimes(2);
    expect(harness.executors[0]!.evaluateToolbar).toHaveBeenCalledTimes(2);

    // Switch back to RELIANCE with the exact same rawBars reference -> instant cache hit!
    harness.chart.chartTabs[0] = {
      ...harness.chart.chartTabs[0],
      instrument: { exchange: 'NSE', symbol: 'RELIANCE' },
      requestedInstrument: { exchange: 'NSE', symbol: 'RELIANCE' },
      rawBars: barsBySymbol.RELIANCE,
      displayBars: barsBySymbol.RELIANCE,
    };
    renderToolbar();
    await vi.advanceTimersByTimeAsync(AUTO_CHART_PATTERN_DEBOUNCE_MS);
    await flushMicrotasks();
    expect(harness.desktopApi.getEodData).toHaveBeenCalledTimes(2);
    expect(harness.executors[0]!.evaluateToolbar).toHaveBeenCalledTimes(2);
    expect(harness.ui.showScannerChartOverlay).toHaveBeenCalledTimes(3);
    expect(harness.ui.showScannerChartOverlay.mock.calls[2][0].scannerName).toBe('RELIANCE Pattern');

    // Simulate EOD refresh / new rawBars array for RELIANCE -> cache misses and re-scans
    const refreshedBars = [...barsBySymbol.RELIANCE];
    harness.chart.chartTabs[0] = {
      ...harness.chart.chartTabs[0],
      rawBars: refreshedBars,
      displayBars: refreshedBars,
    };
    renderToolbar();
    await vi.advanceTimersByTimeAsync(AUTO_CHART_PATTERN_DEBOUNCE_MS);
    await flushMicrotasks();
    expect(harness.desktopApi.getEodData).toHaveBeenCalledTimes(3);
    expect(harness.executors[0]!.evaluateToolbar).toHaveBeenCalledTimes(3);

    // Turn Auto Chart Patterns OFF -> subsequent symbol switches do NOT auto-scan
    tree = renderToolbar();
    findElement(tree, (el) => el.type === 'button' && flattenText(el) === 'Chart Patterns')!.props.onClick();
    await flushMicrotasks();
    renderToolbar();
    expect(harness.ui.autoChartPatternsEnabled).toBe(false);
    expect(harness.ui.clearScannerChartOverlay).toHaveBeenCalled();

    harness.chart.chartTabs[0] = {
      ...harness.chart.chartTabs[0],
      instrument: { exchange: 'NSE', symbol: 'INFY' },
      requestedInstrument: { exchange: 'NSE', symbol: 'INFY' },
      rawBars: barsBySymbol.INFY,
      displayBars: barsBySymbol.INFY,
    };
    renderToolbar();
    await vi.advanceTimersByTimeAsync(AUTO_CHART_PATTERN_DEBOUNCE_MS * 2);
    await flushMicrotasks();
    expect(harness.executors[0]!.evaluateToolbar).toHaveBeenCalledTimes(3);
  });

  it('CP-1: a click scans the current chart once and does not turn on auto-recognize', async () => {
    let tree = renderToolbar();
    findElement(tree, (el) => el.type === 'button' && flattenText(el) === 'Chart Patterns')!.props.onClick();
    await flushMicrotasks();
    tree = renderToolbar();

    expect(harness.ui.setAutoChartPatternsEnabled).not.toHaveBeenCalled();
    expect(harness.ui.autoChartPatternsEnabled).toBe(false);
    expect(harness.executors[0]!.evaluateToolbar).toHaveBeenCalledTimes(1);
    expect(harness.ui.showScannerChartOverlay).toHaveBeenCalledTimes(1);
    expect(harness.ui.scannerChartOverlay?.scannerName).toBe('RELIANCE Pattern');

    // Changing symbol neither rescans nor keeps the one-shot drawings of RELIANCE.
    harness.chart.chartTabs[0] = {
      ...harness.chart.chartTabs[0],
      instrument: { exchange: 'NSE', symbol: 'TCS' },
      requestedInstrument: { exchange: 'NSE', symbol: 'TCS' },
      rawBars: barsBySymbol.TCS,
      displayBars: barsBySymbol.TCS,
    };
    renderToolbar();
    await vi.advanceTimersByTimeAsync(AUTO_CHART_PATTERN_DEBOUNCE_MS * 2);
    await flushMicrotasks();
    tree = renderToolbar();

    expect(harness.executors[0]!.evaluateToolbar).toHaveBeenCalledTimes(1);
    expect(harness.ui.clearScannerChartOverlay).toHaveBeenCalledTimes(1);
    expect(harness.ui.scannerChartOverlay).toBeNull();
    expect(findElement(tree, (el) => el.type === 'button' && flattenText(el) === 'Chart Patterns')!.props['aria-pressed']).toBe(false);
  });

  it('CP-1: a symbol change leaves an overlay that something else drew after the click', async () => {
    const tree = renderToolbar();
    findElement(tree, (el) => el.type === 'button' && flattenText(el) === 'Chart Patterns')!.props.onClick();
    await flushMicrotasks();
    renderToolbar();

    // e.g. the Scanner window's Open Chart replaces the overlay and switches symbol.
    const scannerOverlay = { ...harness.ui.scannerChartOverlay, id: 'scanner-window-overlay', instrument: { exchange: 'NSE', symbol: 'TCS' } };
    harness.ui.scannerChartOverlay = scannerOverlay;
    harness.chart.chartTabs[0] = {
      ...harness.chart.chartTabs[0],
      instrument: { exchange: 'NSE', symbol: 'TCS' },
      requestedInstrument: { exchange: 'NSE', symbol: 'TCS' },
      rawBars: barsBySymbol.TCS,
      displayBars: barsBySymbol.TCS,
    };
    renderToolbar();
    await flushMicrotasks();
    renderToolbar();

    expect(harness.ui.clearScannerChartOverlay).not.toHaveBeenCalled();
    expect(harness.ui.scannerChartOverlay).toBe(scannerOverlay);
  });

  it('enforces bounded LRU eviction and strict sourceBars identity on ToolbarChartPatternCache', () => {
    const cache = createToolbarChartPatternCache(2);
    const barsA = makeBars(25, 100);
    const barsB = makeBars(25, 200);
    const barsC = makeBars(25, 300);
    const resA = [makePattern('A')];
    const resB = [makePattern('B')];
    const resC = [makePattern('C')];

    cache.set('kA', barsA, resA);
    cache.set('kB', barsB, resB);
    // Touch kA so kB becomes least recently used
    expect(cache.get('kA', barsA)).toBe(resA);
    // Different array reference with same key invalidates safely
    expect(cache.get('kA', [...barsA])).toBeNull();
    cache.set('kA', barsA, resA);
    cache.set('kC', barsC, resC);

    expect(cache.size()).toBe(2);
    expect(cache.get('kB', barsB)).toBeNull();
    expect(cache.get('kA', barsA)).toBe(resA);
    expect(cache.get('kC', barsC)).toBe(resC);
  });
});
