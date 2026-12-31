import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { AutoDrawPanel } from '@/components/AutoDrawPanel';
import {
  autoDrawGroupCounts,
  buildAutoDrawPreviewDrawings,
  createAutoDrawPreview,
  isAutoDrawPreviewDrawingId,
  type AutoDrawBar,
  type AutoDrawGroup,
} from '@/features/autoDraw';
import infyDaily from '@/features/autoDraw/fixtures/infyDailyAD1.v1.json';
import { useUiStore } from '@/store/uiStore';

// AD2: Auto Draw button, preview and panel. The engine itself is covered by AD1.

const infyBars = infyDaily as AutoDrawBar[];
const startOf2026 = infyBars.findIndex((bar) => bar.date >= '2026-01-01');

function infyPreview() {
  const outcome = createAutoDrawPreview({
    tabId: 'tab-1',
    instrumentKey: 'NSE:INFY',
    bars: infyBars,
    viewport: { startIndex: startOf2026, endIndex: infyBars.length - 1 },
    idSeed: 'seed',
    formatPrice: (price) => price.toFixed(2),
  });
  if (!outcome.ok) throw new Error(outcome.message);
  return outcome.preview;
}

describe('AD2: preview helpers', () => {
  it('packages the INFY 2026 view as a preview with every found group except Fibonacci ticked', () => {
    const preview = infyPreview();
    expect(preview.tabId).toBe('tab-1');
    expect(preview.instrumentKey).toBe('NSE:INFY');
    expect(preview.bars).toBe(infyBars);
    expect(preview.summary).toContain('237 bars');
    expect(preview.summary).toContain('Nearest support 981.40.');
    // AD3: every found group is ticked except Fibonacci, which starts unticked.
    const found = autoDrawGroupCounts(preview.items).map((entry) => entry.group);
    expect(found).toContain('fib');
    expect(preview.groups).toEqual(found.filter((group) => group !== 'fib'));
    expect(preview.groups).toContain('levels');
  });

  it('explains when there are too few bars', () => {
    const outcome = createAutoDrawPreview({
      tabId: 'tab-1',
      instrumentKey: 'NSE:INFY',
      bars: infyBars.slice(0, 20),
      viewport: { startIndex: 0, endIndex: 19 },
      idSeed: 'seed',
    });
    expect(outcome).toEqual({ ok: false, message: 'Auto Draw needs at least 30 bars.' });
  });

  it('draws only ticked groups, as locked dashed copies with preview ids', () => {
    const preview = infyPreview();
    const all = buildAutoDrawPreviewDrawings(preview.items, autoDrawGroupCounts(preview.items).map((entry) => entry.group));
    expect(all).toHaveLength(preview.items.length);
    const opening = buildAutoDrawPreviewDrawings(preview.items, preview.groups);
    expect(opening).toHaveLength(preview.items.filter((item) => item.group !== 'fib').length);
    expect(opening.some((drawing) => drawing.kind === 'fib')).toBe(false);
    for (const drawing of all) {
      expect(isAutoDrawPreviewDrawingId(drawing.id)).toBe(true);
      expect(drawing.locked).toBe(true);
      expect(drawing.lineStyle).toBe('dashed');
    }
    // The applied drawings keep their own ids, unlocked.
    expect(preview.items.every((item) => !isAutoDrawPreviewDrawingId(item.drawing.id) && item.drawing.locked === false)).toBe(true);
    const levelsOnly = buildAutoDrawPreviewDrawings(preview.items, ['levels']);
    expect(levelsOnly).toHaveLength(preview.items.filter((item) => item.group === 'levels').length);
    expect(buildAutoDrawPreviewDrawings(preview.items, [])).toEqual([]);
    expect(isAutoDrawPreviewDrawingId('scanner-overlay:x')).toBe(false);
    expect(isAutoDrawPreviewDrawingId(null)).toBe(false);
  });
});

describe('AD2: ui store', () => {
  it('shows a preview, changes its ticked groups and clears it', () => {
    const preview = infyPreview();
    useUiStore.getState().showAutoDrawPreview(preview);
    expect(useUiStore.getState().autoDrawPreview?.id).toBe('seed');
    useUiStore.getState().setAutoDrawPreviewGroups(['levels']);
    expect(useUiStore.getState().autoDrawPreview?.groups).toEqual(['levels']);
    useUiStore.getState().clearAutoDrawPreview();
    expect(useUiStore.getState().autoDrawPreview).toBeNull();
    // Changing groups with no preview open does nothing.
    useUiStore.getState().setAutoDrawPreviewGroups(['fib']);
    expect(useUiStore.getState().autoDrawPreview).toBeNull();
  });
});

describe('AD2: panel', () => {
  it('lists each found group with its count and the apply buttons', () => {
    const preview = infyPreview();
    const ticked: AutoDrawGroup[] = preview.groups.filter((group) => group !== 'fib');
    const markup = renderToStaticMarkup(
      <AutoDrawPanel
        summary={preview.summary}
        items={preview.items}
        groups={ticked}
        bottomOffset={40}
        onChangeGroups={vi.fn()}
        onApply={vi.fn()}
        onCancel={vi.fn()}
      />,
    );
    expect(markup).toContain('data-testid="auto-draw-panel"');
    expect(markup).toContain('Nearest support 981.40.');
    for (const { count } of autoDrawGroupCounts(preview.items)) {
      expect(markup).toContain(`(${count})`);
    }
    expect(markup).toContain(`Apply all (${preview.items.length})`);
    const selected = preview.items.filter((item) => ticked.includes(item.group)).length;
    expect(markup).toContain(`Apply selected (${selected})`);
    expect(markup).toContain('aria-label="Cancel Auto Draw"');
  });
});

describe('AD2: wiring', () => {
  it('adds the button to the toolbar without new Toolbar hooks, and the preview to the chart', () => {
    const toolbar = readFileSync(resolve(process.cwd(), 'src/components/Toolbar.tsx'), 'utf8');
    expect(toolbar).toContain('<AutoDrawButton style={actionButtonStyle} activeStyle={activeActionButtonStyle} />');
    const button = readFileSync(resolve(process.cwd(), 'src/components/AutoDrawButton.tsx'), 'utf8');
    expect(button).not.toMatch(/\buse(State|Ref|Effect|Memo|Callback)\(/);
    const canvas = readFileSync(resolve(process.cwd(), 'src/components/ChartCanvas.tsx'), 'utf8');
    expect(canvas).toContain('...autoDrawPreviewDrawings,');
    expect(canvas).toContain('<AutoDrawPanel');
    expect(canvas).toContain('addDrawings(items.map((item) => item.drawing), tabId ?? undefined,');
    // The list of drawings to remove is made of the user's drawings, so no line of the preview is in it.
    expect(canvas).toContain('...buildDrawingRows(drawings, timeframe, instrument?.exchange, bars),');
    // Deleting a preview line is a no-op (it is not one of the tab's drawings); the delete handler is unchanged.
    expect(canvas).not.toMatch(/deleteDrawingOrScannerOverlay[\s\S]{0,120}isAutoDrawPreviewDrawingId/);
  });
});
