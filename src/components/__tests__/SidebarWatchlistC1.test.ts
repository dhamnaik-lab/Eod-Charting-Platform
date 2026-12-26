import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const source = readFileSync(resolve(__dirname, '../Sidebar.tsx'), 'utf8');

function sliceBetween(start: string, end: string): string {
  const from = source.indexOf(start);
  const to = source.indexOf(end, from + start.length);
  expect(from).toBeGreaterThanOrEqual(0);
  expect(to).toBeGreaterThan(from);
  return source.slice(from, to);
}

describe('Smooth UI C1 watchlist row visuals (source lock)', () => {
  const trailing = sliceBetween('const WatchlistRowTrailing = memo(', 'function formatInstrumentSeriesLabel(');
  const keyFn = sliceBetween('function selectWatchlistSparklineKey(', 'const WatchlistRowTrailing = memo(');

  it('reads only already-loaded bars and never fetches in the row render path', () => {
    expect(trailing).toContain('peekCachedCloses(exchange, symbol, WATCHLIST_SPARKLINE_POINTS)');
    for (const forbidden of ['getDesktopApi', 'invoke(', 'loadInstrument', 'getEodData', 'fetch(']) {
      expect(trailing).not.toContain(forbidden);
      expect(keyFn).not.toContain(forbidden);
    }
  });

  it('recomputes a row when the price mode or an adjustment changes', () => {
    expect(keyFn).toContain('findTabWithDailyBars(state.chartTabs, exchange, symbol, {');
    expect(keyFn).toContain('bars[Math.max(0, bars.length - WATCHLIST_SPARKLINE_POINTS)]');
    expect(keyFn).toContain('${modeKey}:${tabSignature}');
  });

  it('UX-22: takes the price, the change, the sparkline and the day from one source', () => {
    expect(trailing).toContain('const { closes, lastDate } = useMemo(');
    expect(trailing).toContain('() => pickWatchlistCloses(');
    expect(trailing).toContain('staleWatchlistDate(lastDate, newestDate)');
    expect(trailing).toContain('buildSparklinePath(closes, ');
    expect(trailing).toContain('computeChangePct(closes)');
  });

  it('renders nothing when no cached closes exist', () => {
    expect(trailing).toContain('if (!path || changePct === null)');
    expect(trailing).toContain('return null;');
  });

  it('colours the sparkline and % bar with the up/down theme tokens only', () => {
    expect(trailing).toContain("'var(--green)'");
    expect(trailing).toContain("'var(--red)'");
    expect(trailing).toContain("'var(--green-text)'");
    expect(trailing).toContain("'var(--red-text)'");
    expect(trailing).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(trailing).not.toMatch(/rgba?\(/);
  });

  it('drives the density toggle from the merged eod.ui preference', () => {
    expect(source).toContain("const watchlistDensity = useUiPreference('watchlistDensity');");
    // D2 (intentional lock update): the row height also follows the app-wide UI density.
    expect(source).toContain("const uiDensity = useUiPreference('uiDensity');");
    expect(source).toContain('getWatchlistRowHeight(watchlistDensity, uiDensity)');
    expect(source).toContain('setUiPreferences({ watchlistDensity: density })');
    expect(source).toContain('aria-pressed={watchlistDensity === density}');
  });

  it('keeps virtual windowing and keyboard paging on the density row height', () => {
    expect(source).toContain('keepVirtualRowInView(container, itemIndex, 0, watchlistRowHeight)');
    expect(source).toContain('Math.floor(current.top / watchlistRowHeight)');
    expect(source).toContain('rowHeight={watchlistRowHeight}');
  });

  it('reserves a minimum symbol column so trailing visuals cannot hide the name (Phase D QA)', () => {
    expect(source).toContain('export const WATCHLIST_ROW_PRIMARY_MIN_WIDTH = 96;');
    expect(source).toContain('return `minmax(${WATCHLIST_ROW_PRIMARY_MIN_WIDTH}px, 1fr) minmax(0, auto)`;');
    expect(source).toContain(
      'rowButtonStyle(showSecondary || Boolean(trailing), rowHeight, !showSecondary && Boolean(trailing))',
    );
    const trailingStyles = sliceBetween('const watchlistTrailingStyle', 'function watchlistDensityButtonStyle(');
    expect(trailingStyles).toContain("overflow: 'hidden'");
    expect(trailingStyles).toMatch(/watchlistSparklineStyle[\s\S]*flex: '0 1 auto',\s*minWidth: 0/);
    expect(trailingStyles).toMatch(/watchlistChangeTextStyle[\s\S]*flex: '0 0 auto'/);
    expect(trailing).toContain('style={watchlistSparklineStyle}');
  });

  it('fits the trailing visuals and header to the sidebar width instead of clipping them', () => {
    expect(source).toContain('const watchlistTrailingMode = getWatchlistTrailingMode(width);');
    expect(source).toContain("trailing={watchlistTrailingMode === 'none' ? undefined : (");
    expect(trailing).toContain("{mode === 'full' ? (");
    const header = sliceBetween('const watchlistHeaderStyle', '};');
    expect(header).toContain("flexWrap: 'wrap'");
    expect(source).toContain('<div style={watchlistHeaderStyle}>');
  });
});
