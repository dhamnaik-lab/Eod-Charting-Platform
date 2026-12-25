import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  INTRADAY_ALERT_ROWS_SHOWN,
  IntradayAlertsPanel,
  intradayAlertsStateText,
  type IntradayAlertsPanelProps,
} from '@/components/IntradayAlertsPanel';
import { DEFAULT_INTRADAY_ALERT_SETTINGS, type IntradayAlert, type IntradayAlertSettings } from '@/features/alerts/intradayAlerts';
import { EMPTY_INTRADAY_ALERTS, type IntradayAlertStore } from '@/features/alerts/intradayAlertStore';
import { EMPTY_INTRADAY_SCAN, type LiveScanPass, type LiveScanState } from '@/features/scanner/intradayScanStore';
import { ownIntradayRules } from '@/features/scanner/ownSignalRules';

// Scanner phase 8: what the alerts view of the Intraday section draws.

const MINUTE = 60_000_000;
const START = Date.UTC(2026, 9, 1, 4, 45) * 1_000;
const ON: IntradayAlertSettings = { ...DEFAULT_INTRADAY_ALERT_SETTINGS, enabled: true };
const RUNNING: LiveScanState = {
  ...EMPTY_INTRADAY_SCAN.live, status: 'running', rules: ON.rules, latest: { timeFrame: '15m' } as Partial<LiveScanPass> as LiveScanPass,
};

const OWN = ownIntradayRules([
  { id: 'a', label: 'My cross', enabled: true, conditionType: 'crosses_above', seriesA: {}, seriesB: { staticValue: 100 } },
], []);

function alert(part: Partial<IntradayAlert> = {}): IntradayAlert {
  return {
    exchange: 'X', symbol: 'ABC', ruleId: 'intraday_opening_range_high', timeFrame: '5m',
    barStartUs: START, barEndUs: START + 5 * MINUTE, close: 101.5, givenAt: new Date(2026, 9, 1, 10, 21, 4).getTime(), ...part,
  };
}

function draw(alerts: Partial<IntradayAlertStore>, part: Partial<IntradayAlertsPanelProps> = {}): string {
  const nothing = () => undefined;
  return renderToStaticMarkup(
    <IntradayAlertsPanel
      alerts={{ ...EMPTY_INTRADAY_ALERTS, loaded: true, ...alerts }}
      live={EMPTY_INTRADAY_SCAN.live}
      databasePath={'E:\\db'}
      watchlists={[{ id: 4, name: 'Mine', items: [{ exchange: 'X', symbol: 'ABC', name: null }] }]}
      ownRules={[]}
      marketOffsetOf={() => 330}
      onChange={nothing}
      onClear={nothing}
      onShow={nothing}
      {...part}
    />,
  );
}

const checked = (html: string) => (html.match(/checked=""/g) ?? []).length;

describe('the alerts view', () => {
  it('starts switched off, with an empty history', () => {
    const html = draw({});
    expect(html).toContain('aria-label="Alerts">Off.<');
    expect(html).toContain('No alert was given yet.');
    // Four rules and "All symbols of the feed".
    expect(checked(html)).toBe(5);
    expect(html).toContain('Candles: 0 of 44 chosen');
    expect(html).toContain('Signals: 0 of 4 chosen');
    expect(html).not.toContain('Mine');
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Clear</);
  });

  it('waits for the saved alerts, and says why they are not there', () => {
    expect(draw({ loaded: false })).toBe('<div style="color:var(--text-dim)">Reading the alerts...</div>');
    const failed = draw({ loaded: false, error: 'The alerts could not be read: Busy.' });
    expect(failed).toContain('role="alert"');
    expect(failed).not.toContain('checkbox');
    expect(draw({ error: 'The alerts could not be saved: Disk full.' })).toContain('Disk full.');
  });

  it('lists the history with the bar in the market time zone', () => {
    const html = draw({ history: [alert(), alert({ symbol: 'DEF', timeFrame: '15m', withdrawn: true })] });
    expect(html).toContain('History: 2 alerts');
    for (const text of ['2026-10-01 10:21:04', 'Bar (UTC+05:30)', '2026-10-01 10:15–10:20', 'X:ABC', 'Opening range high', '101.50', '15m']) {
      expect(html).toContain(text);
    }
    expect(html.split('>Withdrawn<')).toHaveLength(2);
    expect(html.split('line-through')).toHaveLength(2);
    expect(html.split('>Show</button>')).toHaveLength(3);
  });

  it('offers the own rules switched off, and names an alert of one that was deleted', () => {
    const html = draw({}, { ownRules: OWN });
    expect(html).toContain('Signals: 0 of 5 chosen');
    expect(html).toContain('My cross');
    expect(checked(html)).toBe(5);
    const deleted = draw({ history: [alert({ ruleId: 'own:gone', ruleLabel: 'Old cross' }), alert({ ruleId: 'own:older', symbol: 'DEF' })] });
    expect(deleted).toContain('>Old cross</td>');
    expect(deleted).toContain('>Own signal rule</td>');
  });

  it('draws the first rows of a long history, and offers more', () => {
    const history = Array.from({ length: INTRADAY_ALERT_ROWS_SHOWN + 20 }, (_, index) => alert({ symbol: `S${index}` }));
    const html = draw({ history });
    expect(html.split('>Show</button>')).toHaveLength(INTRADAY_ALERT_ROWS_SHOWN + 1);
    expect(html).toContain('200 of 220 alerts are listed.');
  });

  it('offers the watchlists of the open database, and does not take over the choice of another one', () => {
    const settings: IntradayAlertSettings = { ...ON, symbols: 'watchlists', watchlistIds: [4], watchlistDatabase: 'E:\\db' };
    const mine = draw({ settings }, { live: RUNNING });
    expect(mine).toContain('Mine (1)');
    // The switch, four rules, "Watchlists" and the list.
    expect(checked(mine)).toBe(7);
    const other = draw({ settings }, { live: RUNNING, databasePath: 'E:\\other' });
    expect(checked(other)).toBe(6);
    expect(other).toContain('The chosen watchlists belong to another database.');
  });
});

describe('the state of the alerts', () => {
  const text = (settings: Partial<IntradayAlertSettings>, live: LiveScanState = RUNNING) =>
    intradayAlertsStateText({ ...ON, ...settings }, live, 'E:\\db', OWN);

  it('says what keeps an alert from coming', () => {
    expect(text({ enabled: false })).toBe('Off.');
    expect(text({ rules: [] })).toBe('On, but no rule is chosen.');
    expect(text({ symbols: 'watchlists' })).toBe('On, but no watchlist is chosen.');
    expect(text({}, EMPTY_INTRADAY_SCAN.live)).toBe('On. No live scan is running. Start one under Live.');
    expect(text({}, { ...RUNNING, status: 'ended' })).toBe('On. No live scan is running. Start one under Live.');
    expect(text({ rules: ['intraday_opening_range_high', 'intraday_day_high'] }))
      .toBe('On. The live scan runs on 15m bars. Not in this live scan, so without alerts: Day high.');
  });

  it('names an own rule that the live scan was not started with, and forgets a deleted one', () => {
    expect(text({ rules: ['own:a'] })).toBe('On. The live scan runs on 15m bars. Not in this live scan, so without alerts: My cross.');
    expect(text({ rules: ['own:a', 'own:gone'] }, { ...RUNNING, rules: ['own:a'] })).toBe('On. The live scan runs on 15m bars.');
    expect(text({ rules: ['own:gone'] })).toBe('On, but no rule is chosen.');
    // Deleted while the live scan runs with it: that scan goes on, and so do its alerts.
    expect(text({ rules: ['own:gone'] }, { ...RUNNING, rules: ['own:gone'] })).toBe('On. The live scan runs on 15m bars.');
  });

  it('says on which bars the live scan runs', () => {
    expect(text({})).toBe('On. The live scan runs on 15m bars.');
    expect(text({}, { ...RUNNING, latest: null })).toBe('On. The live scan runs.');
    // Started before the window was read again: its rules are not known.
    expect(text({ rules: ['intraday_day_high'] }, { ...RUNNING, rules: null })).toBe('On. The live scan runs on 15m bars.');
  });
});
