import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { SymbolDeletePreview } from '@/platform';
import { DeleteSymbolContent, deletePreviewLines } from '../DeleteSymbolDialog';

const PREVIEW: SymbolDeletePreview = {
  exchange: 'NSE',
  symbol: 'TCS',
  intraday: {
    version: 1, exchange: 'NSE', symbol: 'TCS', tickDays: 2, firstTickDay: '20261228', lastTickDay: '20261229',
    barMonths: 5, firstBarMonth: '202608', lastBarMonth: '202612', hasBuiltDailyFile: true, hasPriceStep: false,
  },
  watchlists: ['Definedge'],
  refused: null,
};

function draw(change: Partial<Parameters<typeof DeleteSymbolContent>[0]> = {}): string {
  const nothing = () => undefined;
  return renderToStaticMarkup(
    <DeleteSymbolContent
      instrument={{ symbol: 'TCS', exchange: 'NSE' }} databaseName="Live" preview={PREVIEW} typed="" error={null}
      busy={false} onType={nothing} onDelete={nothing} onClose={nothing} {...change}
    />,
  );
}

const deleteButton = (markup: string) => /<button type="submit"[^>]*>/.exec(markup)?.[0];

describe('deleting a symbol from the side panel', () => {
  it('says what goes, from which database, and that it cannot be undone', () => {
    const markup = draw();
    for (const text of ['Delete TCS (NSE)?', '<strong>Live</strong>', '2 days', '5 months', '“Definedge”', 'It cannot be undone.']) {
      expect(markup).toContain(text);
    }
    const empty = { ...PREVIEW.intraday, tickDays: 0, barMonths: 0, hasBuiltDailyFile: false };
    expect(deletePreviewLines({ ...PREVIEW, intraday: empty, watchlists: [] })).toEqual([
      'No prices are stored for it.', 'It is in no watchlist.',
    ]);
  });

  it('needs the symbol to be typed', () => {
    for (const typed of ['', 'TC', 'INFY']) expect(deleteButton(draw({ typed }))).toContain('disabled');
    expect(deleteButton(draw({ typed: ' tcs ' }))).not.toContain('disabled');
    expect(deleteButton(draw({ typed: 'TCS', busy: true }))).toContain('disabled');
  });

  it('has no button to delete while it is refused or not known', () => {
    const refused = draw({ preview: { ...PREVIEW, refused: 'Prices are coming in.' }, typed: 'TCS' });
    expect(refused).toContain('Prices are coming in.');
    expect(deleteButton(refused)).toBeUndefined();
    expect(deleteButton(draw({ preview: null, typed: 'TCS' }))).toBeUndefined();
  });

  it('is in both right-click menus', () => {
    const source = readFileSync('src/components/Sidebar.tsx', 'utf8');
    expect(source.match(/Delete from Database\.\.\./g)).toHaveLength(2);
  });
});
