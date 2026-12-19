import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  ChartTimeFrameMenuPanel,
  PriceStepRow,
  type ChartTimeFrameMenuPanelProps,
} from '@/components/ChartTimeFrameMenu';
import { defaultChartTimeframePreferences } from '@/features/charts/chartTimeFrameMenu';

// IEOD-01 I8: the Ranges group of the time frame menu and the price step in it.

function render(overrides: Partial<ChartTimeFrameMenuPanelProps> = {}): string {
  return renderToStaticMarkup(
    <ChartTimeFrameMenuPanel
      activeTimeframe="D"
      preferences={defaultChartTimeframePreferences()}
      finestTimeFrame="1t"
      symbol="BTCUSD"
      onSelect={() => {}}
      onToggleFavorite={() => {}}
      onToggleGroup={() => {}}
      onAddCustom={() => {}}
      onRemoveCustom={() => {}}
      onSavePriceStep={async () => null}
      {...overrides}
    />,
  );
}

function count(markup: string, text: string): number {
  return markup.split(text).length - 1;
}

const NO_STEP = { priceStep: null, suggestedPriceStep: '0.5', hasTicks: true };
const STEP = { priceStep: '0.5', suggestedPriceStep: null, hasTicks: true };

describe('IEOD-01 I8 the Ranges group', () => {
  it('lists the four ranges of the design after the day frames', () => {
    const markup = render();
    expect(markup.indexOf('<span>12 months</span>')).toBeLessThan(markup.indexOf('<span>1 range</span>'));
    for (const name of ['1 range', '10 ranges', '100 ranges', '1000 ranges']) {
      expect(markup).toContain(`<span>${name}</span>`);
    }
    expect(markup).toContain('aria-label="Show 10 ranges on the toolbar"');
  });

  it('holds nothing back and shows no price step while it is not known', () => {
    const markup = render();
    expect(markup).not.toContain('disabled=""');
    expect(markup).not.toContain('Price step');
  });

  it('asks for the price step first when none is stored, with the suggestion filled in', () => {
    const markup = render({ priceStep: NO_STEP });
    expect(markup).toContain('aria-label="Price step of BTCUSD"');
    expect(markup).toMatch(/aria-label="Price step of BTCUSD"[^>]*value="0\.5"/);
    expect(markup).toContain(
      'Suggested: 0.5, the most common price change of the newest day of trades.',
    );
    expect(markup).toContain('>Save</button>');
    // The four range entries wait for the step; nothing else does.
    expect(count(markup, 'disabled=""')).toBe(4);
    expect(count(markup, 'Set the price step of BTCUSD first')).toBe(8); // the tooltip and the line of each entry
    expect(markup).not.toContain('A bar is complete after a move of');
    // The form stands inside the Ranges group, above its entries.
    expect(markup.indexOf('>Ranges<')).toBeLessThan(markup.indexOf('aria-label="Price step of BTCUSD"'));
    expect(markup.indexOf('aria-label="Price step of BTCUSD"')).toBeLessThan(markup.indexOf('<span>1 range</span>'));
  });

  it('says plainly what a price step is when the trades suggest none', () => {
    const markup = render({ priceStep: { ...NO_STEP, suggestedPriceStep: null } });
    expect(markup).toMatch(/aria-label="Price step of BTCUSD"[^>]*value=""/);
    expect(markup).toContain('Range bars are measured in price steps: the smallest move of this price.');
    expect(markup).not.toContain('Suggested');
  });

  it('shows the stored step, a way to change it, and what each range comes to', () => {
    const markup = render({ priceStep: STEP });
    expect(markup).toContain('Price step of BTCUSD: <strong>0.5</strong>');
    expect(markup).toContain('>Change</button>');
    expect(markup).not.toContain('aria-label="Price step of BTCUSD"');
    expect(markup).not.toContain('disabled=""');
    expect(markup).toContain('A bar is complete after a move of 0.5<');
    expect(markup).toContain('A bar is complete after a move of 5<');
    expect(markup).toContain('A bar is complete after a move of 50<');
    expect(markup).toContain('A bar is complete after a move of 500<');
    expect(count(markup, 'A bar is complete after a move of')).toBe(4);
  });

  it('marks the chart time frame and takes a custom range', () => {
    const markup = render({
      activeTimeframe: '25r',
      priceStep: STEP,
      preferences: { ...defaultChartTimeframePreferences(), custom: ['25r'] },
    });
    expect(markup).toMatch(/aria-checked="true"[^>]*title="25 ranges"/);
    expect(markup).toContain('A bar is complete after a move of 12.5<');
    expect(markup).toContain('aria-label="Remove 25 ranges"');
    expect(markup.indexOf('<span>10 ranges</span>')).toBeLessThan(markup.indexOf('<span>25 ranges</span>'));
    expect(markup.indexOf('<span>25 ranges</span>')).toBeLessThan(markup.indexOf('<span>100 ranges</span>'));
  });

  it('shows no price step for a symbol without ticks, without a symbol or with the group folded', () => {
    const withoutTicks = render({
      finestTimeFrame: '1m',
      priceStep: { priceStep: null, suggestedPriceStep: null, hasTicks: false },
    });
    expect(withoutTicks).not.toContain('Price step');
    expect(withoutTicks).toContain('BTCUSD has 1-minute bars; 10 ranges needs ticks');
    expect(render({ symbol: null, priceStep: STEP })).not.toContain('Price step');
    expect(render({ priceStep: STEP, onSavePriceStep: undefined })).not.toContain('Price step');
    const folded = render({
      priceStep: NO_STEP,
      preferences: { ...defaultChartTimeframePreferences(), collapsedGroups: ['ranges'] },
    });
    expect(folded).not.toContain('Price step');
    expect(folded).not.toContain('<span>10 ranges</span>');
    expect(folded).toContain('>Ranges<');
  });

  it('draws the price step row by itself in both states', () => {
    const shown = renderToStaticMarkup(<PriceStepRow symbol="ABC" state={STEP} onSave={async () => null} />);
    expect(shown).toContain('Price step of ABC: <strong>0.5</strong>');
    const asked = renderToStaticMarkup(
      <PriceStepRow symbol="ABC" state={{ priceStep: null, suggestedPriceStep: null, hasTicks: true }} onSave={async () => null} />,
    );
    expect(asked).toContain('placeholder="0.5"');
    expect(asked).toContain('inputMode="decimal"');
  });
});
