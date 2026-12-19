import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ChartTimeFrameMenuPanel, type ChartTimeFrameMenuPanelProps } from '@/components/ChartTimeFrameMenu';
import { defaultChartTimeframePreferences } from '@/features/charts/chartTimeFrameMenu';

function render(overrides: Partial<ChartTimeFrameMenuPanelProps> = {}): string {
  return renderToStaticMarkup(
    <ChartTimeFrameMenuPanel
      activeTimeframe="D"
      preferences={defaultChartTimeframePreferences()}
      finestTimeFrame={undefined}
      symbol="BANKNIFTY"
      onSelect={() => {}}
      onToggleFavorite={() => {}}
      onToggleGroup={() => {}}
      onAddCustom={() => {}}
      onRemoveCustom={() => {}}
      {...overrides}
    />,
  );
}

function count(markup: string, text: string): number {
  return markup.split(text).length - 1;
}

describe('IEOD-01 I6 the time frame menu', () => {
  it('opens with "Add custom interval..." and the groups, Ranges last since phase I8', () => {
    const markup = render();
    expect(markup.indexOf('Add custom interval...')).toBeGreaterThan(-1);
    const order = ['Add custom interval...', 'Ticks', 'Seconds', 'Minutes', 'Hours', 'Days', 'Ranges'].map((text) =>
      markup.indexOf(`>${text}<`),
    );
    expect(order.every((at) => at >= 0)).toBe(true);
    expect([...order].sort((left, right) => left - right)).toEqual(order);
  });

  it('lists every entry by its words and marks the chart time frame', () => {
    const markup = render({ activeTimeframe: '5m' });
    for (const name of ['1 tick', '1000 ticks', '45 seconds', '5 minutes', '4 hours', '1 day', '3 months', '6 months', '12 months']) {
      expect(markup).toContain(`<span>${name}</span>`);
    }
    expect(count(markup, 'role="menuitemradio"')).toBe(32); // 28 time-based entries and four ranges
    expect(count(markup, 'aria-checked="true"')).toBe(1);
    expect(markup).toMatch(/aria-checked="true"[^>]*title="5 minutes"/);
  });

  it('stars the favourites, which are the toolbar buttons', () => {
    const markup = render();
    expect(count(markup, 'aria-pressed="true"')).toBe(5);
    expect(markup).toContain('aria-label="Remove 1 day from the toolbar"');
    expect(markup).toContain('aria-label="Show 5 minutes on the toolbar"');
    const starred = render({
      preferences: { ...defaultChartTimeframePreferences(), favorites: ['5m', 'D'] },
    });
    expect(count(starred, 'aria-pressed="true"')).toBe(2);
    expect(starred).toContain('aria-label="Remove 5 minutes from the toolbar"');
  });

  it('folds a group away', () => {
    const markup = render({
      preferences: { ...defaultChartTimeframePreferences(), collapsedGroups: ['ticks', 'seconds'] },
    });
    expect(markup).not.toContain('<span>1 tick</span>');
    expect(markup).not.toContain('<span>30 seconds</span>');
    expect(markup).toContain('<span>5 minutes</span>');
    expect(count(markup, 'aria-expanded="false"')).toBe(3); // two groups and the custom interval form
    expect(count(markup, 'role="menuitemradio"')).toBe(22);
  });

  it('shows a custom interval in its group with a way to remove it', () => {
    const markup = render({
      preferences: { ...defaultChartTimeframePreferences(), custom: ['7m'], favorites: ['7m', 'D'] },
    });
    expect(markup).toContain('<span>7 minutes</span>');
    expect(markup.indexOf('<span>5 minutes</span>')).toBeLessThan(markup.indexOf('<span>7 minutes</span>'));
    expect(markup.indexOf('<span>7 minutes</span>')).toBeLessThan(markup.indexOf('<span>10 minutes</span>'));
    expect(count(markup, 'aria-label="Remove 7 minutes"')).toBe(1);
    expect(markup).not.toContain('aria-label="Remove 5 minutes"');
    expect(markup).toContain('aria-label="Remove 7 minutes from the toolbar"');
  });

  it('holds nothing back while the stored data is not known', () => {
    expect(render()).not.toContain('disabled=""');
  });

  it('shows what 1-minute bars cannot build as unavailable, with the reason', () => {
    const markup = render({ finestTimeFrame: '1m' });
    expect(count(markup, 'disabled=""')).toBe(14); // four tick, six second and four range entries
    expect(markup).toContain('BANKNIFTY has 1-minute bars; 10 ranges needs ticks');
    expect(markup).toContain('BANKNIFTY has 1-minute bars; 30 seconds needs ticks');
    expect(markup).toContain('BANKNIFTY has 1-minute bars; 100 ticks needs ticks');
    expect(markup).not.toContain('5 minutes needs');
  });

  it('offers only day and longer frames for a symbol without intraday data', () => {
    const markup = render({ finestTimeFrame: null, symbol: 'RELIANCE' });
    expect(count(markup, 'disabled=""')).toBe(26);
    expect(markup).toContain('RELIANCE has no intraday data; 5 minutes needs 1-minute bars or ticks');
    expect(markup).not.toContain('1 day needs');
  });

  it('offers everything when ticks are stored', () => {
    expect(render({ finestTimeFrame: '1t' })).not.toContain('disabled=""');
  });

  it('asks for a number and a unit in the custom interval form', () => {
    expect(render()).not.toContain('aria-label="Interval length"');
    const markup = render({ initialCustomOpen: true });
    expect(markup).toContain('aria-label="Interval length"');
    expect(markup).toContain('aria-label="Interval unit"');
    for (const unit of ['Ticks', 'Seconds', 'Minutes', 'Hours', 'Days', 'Weeks', 'Months', 'Ranges']) {
      expect(markup).toContain(`>${unit}</option>`);
    }
  });
});
