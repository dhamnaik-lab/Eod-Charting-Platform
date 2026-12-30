import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ToolbarStrategiesMenu } from '@/components/ToolbarStrategiesMenu';
import { createIndicatorFromCatalogId } from '@/indicators/catalog';

const EXPECTED_LABELS = [
  'ICT 2022 Model',
  'ICT Market Maker Buy Model (MMBM)',
  'ICT Market Maker Sell Model (MMSM)',
  'ICT Optimal Trade Entry (OTE)',
  'ICT Power of Three (PO3 / AMD)',
  'ICT Turtle Soup',
  'ICT Unicorn Model',
] as const;

const renderMenu = (activeCatalogIds: readonly string[]) =>
  renderToStaticMarkup(
    <ToolbarStrategiesMenu
      activeIndicators={activeCatalogIds.map((id) => createIndicatorFromCatalogId(id))}
      onToggleStrategy={() => undefined}
      triggerStyle={{}}
      activeTriggerStyle={{}}
    />,
  );

describe('ToolbarStrategiesMenu', () => {
  it('renders all 7 ICT strategy toggles with no badge when inactive', () => {
    const html = renderMenu([]);
    for (const label of EXPECTED_LABELS) {
      expect(html).toContain(label);
    }
    expect(html).toContain('aria-label="Chart strategies"');
    expect(html.match(/aria-pressed="false"/g)).toHaveLength(7);
    expect(html).not.toContain('aria-pressed="true"');
    expect(html).toContain('title="Plot chart strategies directly (no backtest run needed)"');
    expect(html).not.toContain('active on chart');
  });

  it('shows the active count badge and marks active strategies with aria-pressed="true"', () => {
    const html = renderMenu(['ict_model_2022', 'ict_ote']);
    expect(html).toContain('title="Chart strategies (2 active on chart)"');
    expect(html).toMatch(/>Strategies<span[^>]*>2<\/span>/);
    expect(html.match(/aria-pressed="true"/g)).toHaveLength(2);
    expect(html.match(/aria-pressed="false"/g)).toHaveLength(5);
    expect(html).toContain('aria-pressed="true" title="Causal pipeline: liquidity sweep');
    expect(html).toContain('aria-pressed="true" title="Displacement leg 62%');
  });
});
