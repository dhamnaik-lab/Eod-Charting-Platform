import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IndicatorSettingsDialog } from '@/components/IndicatorSettingsDialog';
import type { OHLCBar, OverlayIndicator } from '@/engine/types';
import { hasUnsavedIndicatorSettingsChanges } from '@/features/app/indicatorSettingsDraftGuard';
import { addTabIndicatorCatalog } from '@/features/charts/chartTabStateMutationService';
import type { ChartTabState } from '@/store/chartStoreTypes';
import { createIndicatorFromCatalogId, INDICATOR_CATALOG } from '@/indicators/catalog';
import { indicatorInputFields, type IndicatorFieldDefinition } from '@/indicators/indicatorInputFields';
import { indicatorPlotRowsWithSmoothing } from '@/indicators/indicatorPlotRows';
import {
  shownIndicatorLevels,
  shownPlotColor,
  withAddedLevel,
  withIndicatorValue,
  withLevelSettings,
  withoutLevel,
  withPlotColor,
  withPlotSettings,
  withPresentationPatch,
  withTimeframeShown,
} from '@/indicators/indicatorSettingsDraft';
import {
  deleteIndicatorTemplate,
  forgetIndicatorDefault,
  hasIndicatorDefault,
  INDICATOR_TEMPLATES_KEY,
  indicatorTemplates,
  saveIndicatorDefault,
  saveIndicatorTemplate,
  withIndicatorDefault,
  withKeptSettings,
} from '@/indicators/indicatorTemplates';
import { buildRenderableIndicators } from '@/indicators/registry';
import { listOf } from '@/indicators/seriesValues';

// The small settings window of every indicator: what it shows, that every control changes the
// chart, and that taking an edit back leaves the indicator exactly as it was.

type Tab = 'inputs' | 'style' | 'levels' | 'show';
let openTab: Tab = 'inputs';
vi.mock('react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react')>();
  return {
    ...actual,
    useState: <T,>(initial: T | (() => T)) => {
      const result = actual.useState(initial);
      return initial === 'inputs' ? [openTab, result[1]] as unknown as typeof result : result;
    },
  };
});

const KINDS = INDICATOR_CATALOG.map((item) => [item.id, item] as const);
const fresh = (id: string): OverlayIndicator =>
  ({ ...createIndicatorFromCatalogId(id as Parameters<typeof createIndicatorFromCatalogId>[0]), id: 'x' }) as OverlayIndicator;

function windowOf(indicator: OverlayIndicator, tab: Tab): string {
  openTab = tab;
  return renderToStaticMarkup(createElement(IndicatorSettingsDialog, {
    indicator, embedded: true, scaleMode: 'automatic', onSave: () => undefined, onRemove: () => undefined, onClose: () => undefined,
  }));
}

function makeBars(count: number): OHLCBar[] {
  let seed = 11;
  const random = () => {
    seed = (seed * 16807) % 2147483647;
    return seed / 2147483647;
  };
  let price = 900;
  return Array.from({ length: count }, (_, index) => {
    const open = price * (1 + (random() - 0.5) * 0.01);
    price = Math.max(40, open + Math.sin(index / 9) * 8 + (random() - 0.48) * 24);
    const at = new Date(Date.UTC(2024, 0, 1) + index * 86_400_000);
    return {
      date: at.toISOString().slice(0, 10), timestamp: at.getTime(), open, close: price,
      high: Math.max(open, price) + random() * 9, low: Math.min(open, price) - random() * 9, volume: 500 + Math.floor(random() * 70_000),
    };
  });
}
const BARS = makeBars(420);
const ICT_BARS: OHLCBar[] = (() => {
  let seed = 20261232;
  const rand = () => {
    seed = (Math.imul(seed, 1_664_525) + 1_013_904_223) >>> 0;
    return seed / 4_294_967_296;
  };
  let close = 250;
  return Array.from({ length: 1200 }, (_, i) => {
    const date = new Date(Date.UTC(2024, 0, 1) + i * 86_400_000);
    const bodyGap = i % 13 === 0 ? 4 : i % 19 === 0 ? -4 : 0;
    const open = Math.max(50, close + bodyGap);
    const streak = i % 40;
    const jump =
      streak === 1 || streak === 2 || streak === 3
        ? 18
        : streak === 20 || streak === 21 || streak === 22
          ? -18
          : i % 17 === 0
            ? 20
            : i % 23 === 0
              ? -20
              : (rand() - 0.49) * 8 + Math.sin(i / 37) * 3;
    close = Math.max(50, open + jump);
    const wick = streak >= 1 && streak <= 3 ? 0.5 : streak >= 20 && streak <= 22 ? 0.5 : rand() * 3.5;
    return {
      date: date.toISOString().slice(0, 10),
      timestamp: date.getTime(),
      open,
      high: Math.max(open, close) + wick,
      low: Math.min(open, close) - wick,
      close,
      volume: 10_000 + (i % 13) * 1_000,
    };
  });
})();
const SMT_COMPARE_MAP = new Map<string, OHLCBar[]>([
  ['NSE:PEER', ICT_BARS.map((bar, i) => {
    const wave = Math.sin(i / 7) * 35;
    return { ...bar, open: bar.open + wave, high: bar.high + wave, low: bar.low + wave, close: bar.close + wave };
  })],
  ['NSE:PEER2', ICT_BARS.map((bar, i) => {
    const wave = Math.cos(i / 5) * 45;
    return { ...bar, open: bar.open + wave, high: bar.high + wave, low: bar.low + wave, close: bar.close + wave };
  })],
]);

/** Everything that is drawn: values, colors per bar, marks and levels. Not the names, which can hold a setting too. */
const drawn = (indicator: OverlayIndicator): string => {
  const bars = indicator.kind.startsWith('ICT_') ? ICT_BARS : BARS;
  const compareSeriesMap = indicator.kind === 'ICT_SMT_DIVERGENCE' ? SMT_COMPARE_MAP : undefined;
  const { overlays, panes, diagnostics } = buildRenderableIndicators(bars, [indicator], { compareSeriesMap });
  expect(diagnostics, indicator.kind).toBeUndefined();
  return JSON.stringify([...overlays, ...panes].map(({ indicator: _indicator, ...result }) => result),
    (key, value: unknown) => (key === 'title' || key === 'label' ? undefined : value));
};

describe('the window of every indicator', () => {
  it.each(KINDS)('%s: opening it is no edit, and each control has a name', (id) => {
    const indicator = fresh(id);
    for (const tab of ['inputs', 'style', 'levels', 'show'] as const) {
      const html = windowOf(indicator, tab);
      const tabs = [...html.matchAll(/role="tab"[^>]*>([^<]+)</g)].map((match) => match[1]);
      expect(tabs[0]).toBe('Inputs');
      expect(tabs.includes('Levels')).toBe(indicator.placement === 'pane');
      for (const [control] of html.matchAll(/<(?:select|input)\b[^>]*>/g)) {
        expect(/aria-label="[^"]+"|\bid="[^"]+"|type="checkbox"/.test(control), control).toBe(true);
      }
      expect(html).toContain('OK</button>');
      // The colors of text and edges come from the theme.
      expect(html).not.toMatch(/[;"](?:border|color):[^;"]*#/);
    }
  });

  it.each(KINDS)('%s: Style has a line for every drawn part, with its own color', (id) => {
    const indicator = fresh(id);
    const html = windowOf(indicator, 'style');
    const rows = indicatorPlotRowsWithSmoothing(indicator);
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) {
      for (const color of row.colors) {
        const name = row.colors.length > 1 ? `${row.label}: ${color.label}` : `${row.label} color`;
        expect(html).toContain(`aria-label="${name.replace(/&/g, '&amp;')}"`);
      }
    }
  });
});

/** Other good values of the field than the one the indicator has: one clear step up, one down, one far up. */
function otherValues(field: IndicatorFieldDefinition, now: unknown): unknown[] {
  switch (field.kind) {
    case 'toggle': return [!(now ?? field.defaultValue)];
    case 'choice': return [field.options!.find((option) => option.value !== (now ?? field.defaultValue))!.value];
    case 'source': return [now === 'open' ? 'low' : 'open'];
    case 'text': return ['PEER2'];
    case 'date': return [BARS[200].date];
    default: {
      const value = Number(now ?? 0);
      const step = Number(field.step ?? 1);
      const whole = Number.isInteger(step);
      const up = whole ? value + Math.max(3, Math.round(value * 0.5)) : Number((value * 1.5 + 0.1).toFixed(4));
      const down = whole ? Math.max(1, Math.floor(value * 0.5)) : Number((value * 0.5).toFixed(4));
      return [
        up,
        down,
        value * 3,
        Number((value + step * 5).toFixed(4)),
        Number((value - step * 5).toFixed(4)),
        Number((value + step).toFixed(4)),
        Number((value - step).toFixed(4)),
      ].filter((next) => next !== value && next <= (field.max ?? Infinity) && next >= (field.min ?? -Infinity));
    }
  }
}

describe('every input changes what is drawn', () => {
  const inputs = KINDS.flatMap(([id, item]) =>
    indicatorInputFields(item.kind).filter((field) => field.key).map((field) => [id, field.label, field] as const));

  it('covers every kind of field', () => {
    expect(new Set(inputs.map(([, , field]) => field.kind))).toEqual(new Set(['number', 'text', 'source', 'choice', 'toggle', 'date']));
    expect(inputs.length).toBeGreaterThan(250);
  });

  it.each(inputs)('%s: %s', (id, _label, field) => {
    const indicator = fresh(id);
    const now = (indicator as unknown as Record<string, unknown>)[field.key!];
    const before = drawn(indicator);
    const others = otherValues(field, now);
    expect(others.length).toBeGreaterThan(0);
    expect(others.some((value) => drawn(withIndicatorValue(indicator, field.key!, value)) !== before)).toBe(true);
  });
});

describe('an edit that is taken back', () => {
  const unchanged = (indicator: OverlayIndicator, draft: OverlayIndicator) =>
    expect(hasUnsavedIndicatorSettingsChanges(indicator, draft, {})).toBe(false);

  it.each(KINDS)('%s: leaves the indicator as it was', (id) => {
    const indicator = fresh(id);
    for (const row of indicatorPlotRowsWithSmoothing(indicator)) {
      const hidden = withPlotSettings(indicator, row, { visible: row.hidden === true });
      expect(hasUnsavedIndicatorSettingsChanges(indicator, hidden, {})).toBe(true);
      unchanged(indicator, withPlotSettings(hidden, row, { visible: !row.hidden }));
      for (const color of row.colors) {
        const red = withPlotColor(indicator, row, color, '#ff0000');
        expect(shownPlotColor(red, row, color).toLowerCase()).toBe('#ff0000');
        expect(drawn(red) === drawn(indicator) && isDrawn(row)).toBe(false);
      }
    }
    unchanged(indicator, withPresentationPatch(withPresentationPatch(indicator, { shift: 4 }), { shift: undefined }));
    unchanged(indicator, withTimeframeShown(withTimeframeShown(indicator, 'D', false), 'D', true));
    const added = withAddedLevel(indicator);
    const own = shownIndicatorLevels(added).find((level) => level.isOwn)!;
    unchanged(indicator, withoutLevel(added, own.id));
    for (const level of shownIndicatorLevels(indicator)) {
      const moved = withLevelSettings(indicator, level.id, { value: level.value + 3, lineWidth: 2 });
      expect(shownIndicatorLevels(moved).find((item) => item.id === level.id)!.value).toBe(level.value + 3);
      unchanged(indicator, withLevelSettings(moved, level.id, { value: level.value, lineWidth: undefined }));
      expect(shownIndicatorLevels(withoutLevel(indicator, level.id)).some((item) => item.id === level.id)).toBe(false);
    }
  });

  /** A row that starts hidden, or draws nothing on these bars, cannot show another color. */
  function isDrawn(row: ReturnType<typeof indicatorPlotRowsWithSmoothing>[number]): boolean {
    return !row.hidden && row.type === 'line' && row.colors.length === 1;
  }

  it('is seen whatever the order in which the settings were written', () => {
    const rsi = { ...fresh('rsi'), presentation: { decimals: 1, shift: 2 } } as OverlayIndicator;
    const { presentation, ...rest } = rsi;
    unchanged(rsi, { presentation: { shift: 2, decimals: 1 }, ...rest } as OverlayIndicator);
    expect(presentation).toBeDefined();
  });
});

describe('Anchored VWAP', () => {
  it('starts on the chosen date, and draws nothing for a date after the last bar', () => {
    const avwap = fresh('avwap');
    const valuesFrom = (anchorDate: string) =>
      listOf(buildRenderableIndicators(BARS, [withIndicatorValue(avwap, 'anchorDate', anchorDate)]).overlays[0].lines[0].values);
    const started = valuesFrom(BARS[100].date);
    expect(started.slice(0, 100).every((value) => value === null)).toBe(true);
    expect(started[100]).toBeCloseTo((BARS[100].high + BARS[100].low + BARS[100].close) / 3, 8);
    expect(valuesFrom('2099-01-01').every((value) => value === null)).toBe(true);
  });
});

describe('defaults and templates', () => {
  const kept = new Map<string, string>();
  beforeEach(() => {
    kept.clear();
    vi.stubGlobal('window', {
      localStorage: { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => void kept.set(key, value) },
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  const rsi = () => fresh('rsi') as Extract<OverlayIndicator, { kind: 'RSI' }>;
  const mine = () => ({ ...rsi(), id: 'mine', period: 9, visible: false, sourceIndicatorId: 'other', presentation: { decimals: 1 } }) as OverlayIndicator;

  it('keeps a default for new indicators, without what belongs to one chart', () => {
    expect(hasIndicatorDefault('RSI')).toBe(false);
    expect(saveIndicatorDefault(mine())).toBe(true);
    expect(hasIndicatorDefault('RSI')).toBe(true);
    const next = withIndicatorDefault(rsi());
    expect(next).toMatchObject({ id: 'x', period: 9, presentation: { decimals: 1 } });
    expect(next).not.toHaveProperty('sourceIndicatorId');
    expect(next.visible).not.toBe(false);
    expect(withIndicatorDefault(fresh('macd'))).toEqual(fresh('macd'));
    expect(forgetIndicatorDefault('RSI')).toBe(true);
    expect(withIndicatorDefault(rsi())).toEqual(rsi());
  });

  it('gives a new indicator on the chart that default', () => {
    saveIndicatorDefault(mine());
    const tab = { indicators: [], indicatorPaneHeights: {}, collapsedIndicatorPanes: {}, paneScaleOverrides: {} } as unknown as ChartTabState;
    expect(addTabIndicatorCatalog(tab, 'rsi').indicators[0]).toMatchObject({ kind: 'RSI', period: 9 });
  });

  it('keeps named templates of a kind, one of each name', () => {
    expect(saveIndicatorTemplate('  ', mine())).toBe(false);
    expect(saveIndicatorTemplate(' Fast ', mine())).toBe(true);
    expect(saveIndicatorTemplate('fast', { ...mine(), period: 5 } as OverlayIndicator)).toBe(true);
    const [template, ...others] = indicatorTemplates('RSI');
    expect(others).toEqual([]);
    expect(template).toMatchObject({ name: 'fast', settings: { period: 5 } });
    expect(indicatorTemplates('MACD')).toEqual([]);
    // It takes the place of the whole style, and of nothing else.
    const before = { ...rsi(), id: 'here', placement: 'pane', color: '#abcdef', sourceIndicatorId: 'other', presentation: { shift: 3 } } as OverlayIndicator;
    expect(withKeptSettings(before, rsi(), template.settings)).toMatchObject({ id: 'here', period: 5, color: rsi().color, sourceIndicatorId: 'other', presentation: { decimals: 1 } });
    expect(withKeptSettings(before, rsi(), template.settings).presentation).not.toHaveProperty('shift');
    expect(deleteIndicatorTemplate(template.id)).toBe(true);
    expect(indicatorTemplates('RSI')).toEqual([]);
  });

  it('reads damaged data as nothing kept, and says when the PC kept nothing', () => {
    for (const damaged of ['{', '[]', '{"defaults":[1],"templates":[{"name":1}]}']) {
      kept.set(INDICATOR_TEMPLATES_KEY, damaged);
      expect(indicatorTemplates('RSI')).toEqual([]);
      expect(withIndicatorDefault(rsi())).toEqual(rsi());
    }
    vi.stubGlobal('window', { localStorage: { getItem: () => null, setItem: () => { throw new Error('full'); } } });
    expect(saveIndicatorDefault(mine())).toBe(false);
  });
});
