import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { IntradayChartNotesBar } from '@/components/IntradayChartNotes';
import { IntradaySpikeFilterSection, IntradayStoredDataSection } from '@/components/IntradayDataSections';
import type { IntradayStoredData } from '@/platform';

// IEOD-01: the chart's notes strip and the two new sections of the Intraday
// settings dialog, as they are first drawn. Clicks are not driven here; the
// rules behind them are tested in intradayMaintenance.test.ts.

const STORED: IntradayStoredData = {
  version: 1, exchange: 'CRYPTO', symbol: 'BTCUSD', tickDays: 26, firstTickDay: '20261001', lastTickDay: '20261026',
  barMonths: 1, firstBarMonth: '202610', lastBarMonth: '202610', hasBuiltDailyFile: true, hasPriceStep: false,
};

const NO_API = null;

describe('IEOD-01 the notes strip on an intraday chart', () => {
  const draw = (notes: Parameters<typeof IntradayChartNotesBar>[0]['notes']) =>
    renderToStaticMarkup(<IntradayChartNotesBar notes={notes} symbol="BTCUSD" chartKey="CRYPTO|BTCUSD|1m" />);

  it('draws nothing when there is nothing to say', () => {
    expect(draw(undefined)).toBe('');
    expect(draw(null)).toBe('');
  });

  it('says how many trades the spike filter left out, with a way to hide the strip', () => {
    const markup = draw({ spikeFilterSetting: '100bp', barsAffected: 2, tradesLeftOut: 13, staleBars: false });
    expect(markup).toContain('Spike filter (1%): 13 trades are left out of the prices of the loaded bars.');
    expect(markup).toContain('aria-label="Hide these notes on this chart"');
    expect(markup).not.toContain('Rebuild bars');
  });

  it('offers the rebuild beside the line about stale bars', () => {
    const markup = draw({ spikeFilterSetting: '100bp', barsAffected: 0, tradesLeftOut: 0, staleBars: true });
    expect(markup).toContain('Some 1-minute bars of BTCUSD are out of date with its ticks or the spike filter.');
    expect(markup).toContain('>Rebuild bars</button>');
  });
});

describe('IEOD-01 the spike filter section', () => {
  it('shows the stored threshold in percent', () => {
    const markup = renderToStaticMarkup(<IntradaySpikeFilterSection api={NO_API} initialSetting="50bp" />);
    expect(markup).toContain('Bad ticks (spike filter)');
    expect(markup).toMatch(/aria-label="Spike filter threshold in percent"[^>]*value="0\.5"/);
    expect(markup).toContain('<option value="on" selected="">On</option>');
    expect(markup).toContain('Stored now: 0.5%');
    expect(markup).toContain('Every trade stays stored');
    expect(markup).toContain('>Save and rebuild bars</button>');
    expect(markup).toContain('>Rebuild bars</button>');
  });

  it('shows Off, with 1 percent ready to switch back on', () => {
    const markup = renderToStaticMarkup(<IntradaySpikeFilterSection api={NO_API} initialSetting="off" />);
    expect(markup).toContain('<option value="off" selected="">Off: every trade counts in the prices</option>');
    expect(markup).toContain('Stored now: Off');
    expect(markup).toMatch(/aria-label="Spike filter threshold in percent"[^>]*value="1"/);
  });

  it('says that it is reading before the stored setting is known', () => {
    expect(renderToStaticMarkup(<IntradaySpikeFilterSection api={NO_API} />)).toContain('Reading the stored setting...');
  });
});

describe('IEOD-01 the stored intraday data section', () => {
  it('opens on the symbol of the chart and deletes nothing by itself', () => {
    const markup = renderToStaticMarkup(
      <IntradayStoredDataSection api={NO_API} initialExchange="CRYPTO" initialSymbol="BTCUSD" />,
    );
    expect(markup).toContain('Stored intraday data of a symbol');
    expect(markup).toMatch(/aria-label="Exchange name of the symbol"[^>]*value="CRYPTO"/);
    expect(markup).toMatch(/aria-label="Symbol"[^>]*value="BTCUSD"/);
    expect(markup).toContain('>Show what is stored</button>');
    expect(markup).toContain('cannot be undone');
    expect(markup).toContain('Daily data imported on its own is not touched.');
    // No delete button before what is stored has been shown.
    expect(markup).not.toContain('Delete intraday data of');
  });

  it('shows what is stored and asks for the symbol to be typed before the delete', () => {
    const markup = renderToStaticMarkup(
      <IntradayStoredDataSection api={NO_API} initialExchange="CRYPTO" initialSymbol="BTCUSD" initialData={STORED} />,
    );
    expect(markup).toContain('Ticks: 26 days (2026-10-01 to 2026-10-26, UTC)');
    expect(markup).toContain('1-minute bars: 1 month (2026-10, UTC)');
    expect(markup).toContain('To delete all of this, type <strong>BTCUSD</strong>');
    expect(markup).toContain('aria-label="Type BTCUSD to delete its intraday data"');
    // The delete button is there and disabled until the symbol is typed.
    expect(markup).toMatch(/<button[^>]*disabled=""[^>]*>Delete intraday data of BTCUSD<\/button>/);
  });

  it('offers no delete for a symbol without intraday data', () => {
    const markup = renderToStaticMarkup(
      <IntradayStoredDataSection
        api={NO_API}
        initialData={{
          ...STORED, tickDays: 0, firstTickDay: null, lastTickDay: null, barMonths: 0, firstBarMonth: null,
          lastBarMonth: null, hasBuiltDailyFile: false,
        }}
      />,
    );
    expect(markup).toContain('BTCUSD on CRYPTO has no intraday data stored.');
    expect(markup).not.toContain('Delete intraday data of');
  });
});
