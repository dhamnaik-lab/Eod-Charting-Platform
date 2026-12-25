import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { withIntradayRule } from '@/components/IntradayRuleChoice';
import { IntradayScanPanel, INTRADAY_ROWS_SHOWN, type IntradayScanPanelProps } from '@/components/ScannerIntradaySection';
import { DEFAULT_INTRADAY_SCAN_SETTINGS } from '@/features/scanner/intradayScan';
import {
  applyLiveScanUpdate,
  EMPTY_INTRADAY_SCAN,
  type IntradayScanStore,
  type LiveScanState,
} from '@/features/scanner/intradayScanStore';
import { ownIntradayRules } from '@/features/scanner/ownSignalRules';
import type { IntradayScanMatch, IntradayScanReport, LiveScanUpdate } from '@/platform';

// Scanner part 7b: what the Intraday section draws in each state.

const MINUTE = 60_000_000;
const START = Date.UTC(2026, 9, 1, 4, 45) * 1_000;

function match(part: Partial<IntradayScanMatch> = {}): IntradayScanMatch {
  return {
    exchange: 'X', symbol: 'ABC', ruleId: 'intraday_volume_spike', direction: 'neutral', timeFrame: '5m',
    barStartUs: START, barEndUs: START + 5 * MINUTE, close: 101.2, volume: 12_500, level: null, volumeRatio: 3.04,
    fromTicks: true, spikeFiltered: false, ...part,
  };
}

const report: IntradayScanReport = {
  version: 1, timeFrame: '5m', targets: 3, scanned: 2, exchanges: [{ exchange: 'X', tradingDay: '2026-10-01', lastBarEndUs: START + 5 * MINUTE }],
  matches: [match()], matchesLeftOut: 0, skipped: [], notEvaluated: [], failed: [], cancelled: false, elapsedMs: 5,
};

function update(pass: number, part: Partial<LiveScanUpdate>): LiveScanUpdate {
  return {
    version: 1, pass, first: pass === 1, last: false, saves: pass, timeFrame: '5m', exchanges: report.exchanges,
    added: [], withdrawn: [], standing: 0, targets: 2, scanned: 2, skipped: [], notEvaluated: [], failed: [], elapsedMs: 1, ...part,
  };
}

function draw(scan: Partial<IntradayScanStore>, part: Partial<IntradayScanPanelProps> = {}): string {
  const nothing = () => undefined;
  return renderToStaticMarkup(
    <IntradayScanPanel
      scan={{ ...EMPTY_INTRADAY_SCAN, ...scan }}
      settings={DEFAULT_INTRADAY_SCAN_SETTINGS}
      onSettingsChange={nothing}
      databasePath="E:\db"
      watchlists={[{ id: 4, name: 'Mine', items: [{ exchange: 'X', symbol: 'ABC', name: null }] }]}
      ownRules={[]}
      activeInstrument={{ exchange: 'X', symbol: 'ABC' }}
      message={null}
      marketOffsetOf={() => 330}
      onStart={nothing}
      onStop={nothing}
      onShow={nothing}
      onOpenIntradaySettings={nothing}
      onCopyNotes={nothing}
      onAlertsOpen={nothing}
      alerts={null}
      {...part}
    />,
  );
}

const storedWith = (part: Partial<IntradayScanReport>, databasePath = 'E:\\db') => ({
  stored: { ...EMPTY_INTRADAY_SCAN.stored, report: { ...report, ...part }, databasePath },
});
const LIVE = { settings: { ...DEFAULT_INTRADAY_SCAN_SETTINGS, mode: 'live' as const } };
const FEED = { running: true, state: 'replaying' as const, name: 'Replay of 20261001', symbolCount: 2 };
/** The opening tag of the button with this text. */
const button = (html: string, text: string) => new RegExp(`<button[^>]*>${text}`).exec(html)?.[0] ?? '';

describe('a scan of stored bars', () => {
  it('starts with everything that can be chosen, and no results', () => {
    const html = draw({});
    for (const text of ['All with intraday data', 'Active chart: X:ABC', 'Watchlists', 'Whole day', 'Opening range high', 'Volume spike']) {
      expect(html).toContain(text);
    }
    // Stored as 200 percent, shown as 2 times.
    expect(html).toMatch(/aria-label="Volume, times the average" aria-invalid="false" min="1.1" max="100" step="0.1"[^>]* value="2"/);
    expect(html).not.toContain('<table');
    expect(button(html, 'Scan')).not.toContain('disabled');
    expect(button(html, 'Cancel')).toContain('disabled');
  });

  it('lists the matches with the bar in the market time zone', () => {
    const html = draw(storedWith({}));
    expect(html).toContain('5m bars. 1 match. 2 of 3 symbols scanned. X 2026-10-01 up to 10:20.');
    expect(html).toContain('Bar (UTC+05:30) ▼');
    expect(html).toContain('2026-10-01 10:15–10:20');
    expect(html).toContain('3.0×');
    expect(html).not.toContain('>State<');
    expect(button(html, 'Show')).not.toContain('disabled');
  });

  it('offers the candles in a closed group, and marks the ones that match very often', () => {
    const html = draw({});
    expect(html).toContain('Candles: 0 of 44 chosen');
    expect(html).not.toMatch(/<details[^>]* open/);
    expect(html).toContain('Signals: 0 of 4 chosen');
    expect(html.match(/type="checkbox"/g)).toHaveLength(9 + 44 + 4);
    expect(html.match(/matches very often/g)).toHaveLength(4);
    const rules = [...DEFAULT_INTRADAY_SCAN_SETTINGS.rules, 'candle_doji', 'candle_hammer_bullish'];
    expect(draw({}, { settings: { ...DEFAULT_INTRADAY_SCAN_SETTINGS, rules } })).toContain('Candles: 2 of 44 chosen');
  });

  it('offers the own rules below the ready-made signals, and shows one that cannot be scanned in grey with the reason', () => {
    expect(draw({})).toContain('Own rules: none yet. Make them with Signals in the toolbar.');
    const rule = { enabled: true, conditionType: 'crosses_above' as const, seriesA: {} };
    const ownRules = ownIntradayRules([
      { ...rule, id: 'a', label: 'Over 1500', seriesB: { staticValue: 1500 } },
      { ...rule, id: 'b', label: 'Broken', seriesB: { indicatorId: 'gone' } },
    ], []);
    const html = draw({}, { ownRules });
    expect(html).toContain('Signals: 0 of 6 chosen');
    expect(html.indexOf('RSI Overbought Drop')).toBeLessThan(html.indexOf('Over 1500'));
    const row = (text: string, label: string) => new RegExp(`<label[^>]*>(?:(?!</label>).)*${label}(?:(?!</label>).)*</label>`).exec(text)?.[0] ?? '';
    expect(row(html, 'Over 1500')).not.toMatch(/disabled|checked|cannot/);
    expect(row(html, 'Broken')).toContain('disabled=""');
    expect(row(html, 'Broken')).toContain('color:var(--text-dim)');
    expect(row(html, 'Broken')).toContain('(cannot be scanned: Its indicator is on no open chart.');
    // One that was chosen before can be switched off, and stays chosen until then.
    const chosen = draw({}, { ownRules, settings: { ...DEFAULT_INTRADAY_SCAN_SETTINGS, rules: ['own:b', 'own:deleted'] } });
    expect(chosen).toContain('Signals: 1 of 6 chosen');
    expect(row(chosen, 'Broken')).toContain('checked=""');
    expect(row(chosen, 'Broken')).not.toContain('disabled');
    expect(withIntradayRule(['own:b', 'intraday_day_low'], 'own:a', true)).toEqual(['intraday_day_low', 'own:a', 'own:b']);
  });

  it('lists a match of an own rule by the name it had, with its level or without one', () => {
    const own = { ruleId: 'own:gone', ruleLabel: 'My cross', volumeRatio: null };
    const html = draw(storedWith({ matches: [match({ ...own, level: 1500 }), match({ ...own, symbol: 'DEF' })] }));
    expect(html.split('>My cross</td>')).toHaveLength(3);
    expect(html).toContain('>1,500.00</td>');
    expect(html).not.toContain('own:gone');
  });

  it('offers the time frames of the chart, and a field for any other number of minutes', () => {
    const html = draw({});
    for (const timeFrame of ['1m', '5m', '45m', '4h']) expect(html).toContain(`<option value="${timeFrame}"`);
    expect(html).toContain('>Other...</option>');
    expect(html).not.toContain('Minutes per bar');
    const own = draw({}, { settings: { ...DEFAULT_INTRADAY_SCAN_SETTINGS, timeFrame: '7m' } });
    expect(own).toContain('<option value="own" selected="">Other...</option>');
    expect(own).toMatch(/aria-label="Minutes per bar" aria-invalid="false" min="1" max="240" step="1"[^>]* value="7"/);
  });

  it('switches one rule and leaves the others', () => {
    expect(withIntradayRule(['intraday_day_high', 'candle_doji'], 'intraday_day_low', true)).toEqual(['intraday_day_high', 'intraday_day_low', 'candle_doji']);
    expect(withIntradayRule(['intraday_day_high', 'candle_doji'], 'candle_doji', false)).toEqual(['intraday_day_high']);
  });

  it('lists a candle by its name, without a level', () => {
    const html = draw(storedWith({ matches: [match({ ruleId: 'candle_engulfing_bullish', direction: 'bullish', volumeRatio: null })] }));
    expect(html).toContain('>Engulfing - Bullish</td>');
    expect(html).not.toContain('candle_engulfing_bullish');
  });

  it('says when older matches were left out', () => {
    expect(draw(storedWith({}))).not.toContain('left out');
    expect(draw(storedWith({ matchesLeftOut: 1_250 }))).toContain('Only the newest matches are here, 1,250 older ones were left out.');
  });

  it('names the time zone in each row when the exchanges have different ones', () => {
    const html = draw(storedWith({ matches: [match(), match({ exchange: 'Y' })] }), { marketOffsetOf: (name) => (name === 'X' ? 330 : 0) });
    expect(html).toContain('Bar (market time)');
    expect(html).toContain('2026-10-01 10:15–10:20 UTC+05:30');
    expect(html).toContain('2026-10-01 04:45–04:50 UTC+00:00');
    expect(html).toContain('All exchanges');
  });

  it('draws the first rows of a long list, and offers more', () => {
    const matches = Array.from({ length: INTRADAY_ROWS_SHOWN + 20 }, (_, index) => match({ symbol: `S${index}` }));
    const html = draw(storedWith({ matches }));
    expect(html.split('>Show</button>')).toHaveLength(INTRADAY_ROWS_SHOWN + 1);
    expect(html).toContain('500 of 520 matches are listed.');
  });

  it('counts while it runs, and says when it was stopped', () => {
    const running = { ...EMPTY_INTRADAY_SCAN.stored, running: true, progress: { version: 1 as const, done: 120, total: 500 } };
    const html = draw({ stored: running });
    expect(html).toContain('Scanning 120 of 500 symbols...');
    expect(button(html, 'Scan')).toContain('disabled');
    expect(button(html, 'Cancel')).not.toContain('disabled');
    expect(draw(storedWith({ cancelled: true }))).toContain('Stopped before the end, so symbols are missing.');
  });

  it('says what to do when nothing is stored or something needs attention', () => {
    expect(draw(storedWith({ targets: 0, scanned: 0, matches: [], exchanges: [] }))).toContain('Import ticks or 1-minute bars with File &gt; Import Data.');
    expect(draw(storedWith({ failed: [{ exchange: 'X', symbol: 'BAD', ruleId: null, message: 'Damaged.' }] }))).toContain('⚠ 1');
    expect(draw(storedWith({ skipped: [{ exchange: 'X', symbol: 'NEW', reason: 'noBars' }] }))).toMatch(/>Notes ▼</);
  });

  it('does not show results of another database on this chart', () => {
    const html = draw(storedWith({}, 'E:\\other'));
    expect(html).toContain('These results are from another database.');
    expect(button(html, 'Show')).toContain('disabled');
  });
});

describe('a live scan', () => {
  const after = (...updates: LiveScanUpdate[]): LiveScanState => updates.reduce(applyLiveScanUpdate, EMPTY_INTRADAY_SCAN.live);

  it('needs a feed, and links to the screen that starts one', () => {
    const html = draw({}, LIVE);
    expect(html).toContain('none is running. Start a replay first.');
    expect(html).toContain('Open Intraday Settings');
    expect(button(html, 'Start live scan')).toContain('disabled');
    // The feed gives the symbols and the day, so they are not offered.
    expect(html).not.toContain('Symbols to scan');
    expect(html).not.toContain('Bars to look at');
    const ready = draw({ feed: FEED }, LIVE);
    expect(ready).toContain('Feed: Replaying, Replay of 20261001, 2 symbols');
    expect(button(ready, 'Start live scan')).not.toContain('disabled');
  });

  it('marks what is new and crosses out what was withdrawn', () => {
    const later = { barStartUs: START + 5 * MINUTE, barEndUs: START + 10 * MINUTE };
    const live = after(
      update(1, { added: [match(), match({ symbol: 'DEF' })], standing: 2 }),
      update(2, { added: [match(later)], withdrawn: [match({ symbol: 'DEF' })], standing: 2 }),
    );
    const html = draw({ live, feed: FEED }, LIVE);
    expect(html).toContain('5m bars. 1 at start, 1 new, 1 withdrawn. 2 of 2 symbols scanned.');
    expect(html).toContain('Running. Pass 2.');
    expect(html.indexOf('>New<')).toBeLessThan(html.indexOf('>At start<'));
    expect(html).toMatch(/line-through[^>]*><td[^>]*>Withdrawn</);
    expect(button(html, 'Start live scan')).toContain('disabled');
    expect(button(html, 'Stop')).not.toContain('disabled');
  });

  it('says when it is over, and when matches are missing', () => {
    const over = { ...after(update(1, { last: true })), status: 'ended' as const };
    expect(draw({ live: over }, LIVE)).toContain('The feed has ended, and the last pass is done.');
    expect(draw({ live: after(update(3, { standing: 5 })) }, LIVE)).toContain('Some matches are missing here');
  });

  it('can be stopped after a refused start, when one of an earlier window still runs', () => {
    const live = { ...EMPTY_INTRADAY_SCAN.live, error: 'A live scan is running. Stop it before starting another.' };
    const html = draw({ live, feed: FEED }, LIVE);
    expect(html).toContain('Stop it before starting another.');
    expect(button(html, 'Stop')).not.toContain('disabled');
  });
});

describe('the alerts view', () => {
  it('takes the place of the scan, and the buttons say which view is open', () => {
    const pressed = (html: string, text: string) => button(html, text).includes('aria-pressed="true"');
    const scan = draw({}, LIVE);
    expect([pressed(scan, 'Stored'), pressed(scan, 'Live'), pressed(scan, 'Alerts')]).toEqual([false, true, false]);
    const html = draw({}, { ...LIVE, alerts: <p>History</p>, message: 'Opening X:ABC on the chart...' });
    expect([pressed(html, 'Stored'), pressed(html, 'Live'), pressed(html, 'Alerts')]).toEqual([false, false, true]);
    expect(html).toContain('<p>History</p>');
    expect(html).toContain('Opening X:ABC on the chart...');
    expect(html).not.toContain('Start live scan');
  });
});
