// The alerts from the live scan in the Scanner's Intraday section (scanner
// roadmap, phase 8): what gives an alert, and the history of what was given.
// The rules are in features/alerts/intradayAlerts.ts.

import { useState } from 'react';
import { IntradayRuleChoice } from '@/components/IntradayRuleChoice';
import {
  buttonStyle,
  chartCellStyle,
  checksStyle,
  checkStyle,
  dimStyle,
  errorStyle,
  linkButtonStyle,
  numberHeadStyle,
  numberStyle,
  panelStyle,
  rowStyle,
  tableStyle,
  tableWrapStyle,
  tdStyle,
  thStyle,
  withdrawnStyle,
} from '@/components/scannerIntradayStyles';
import { intradayAlertKey, type IntradayAlert, type IntradayAlertSettings } from '@/features/alerts/intradayAlerts';
import { playIntradayAlertSound, type IntradayAlertStore } from '@/features/alerts/intradayAlertStore';
import {
  intradayBarText,
  intradayPriceText,
  intradayRuleLabel,
  sharedTimeZoneText,
} from '@/features/scanner/intradayScan';
import type { LiveScanState } from '@/features/scanner/intradayScanStore';
import { isOwnIntradayRule, type OwnIntradayRule } from '@/features/scanner/ownSignalRules';
import type { Watchlist } from '@/platform';

/** Rows drawn at once. */
export const INTRADAY_ALERT_ROWS_SHOWN = 200;

export interface IntradayAlertsPanelProps {
  alerts: IntradayAlertStore;
  live: LiveScanState;
  databasePath: string | null;
  watchlists: readonly Watchlist[];
  /** The rules of the Signals window. */
  ownRules: readonly OwnIntradayRule[];
  /** The market time zone of an exchange name, in minutes ahead of UTC. */
  marketOffsetOf: (exchange: string) => number;
  onChange: (part: Partial<IntradayAlertSettings>) => void;
  onClear: () => void;
  onShow: (alert: IntradayAlert) => void;
}

/** What the alerts do now, and what keeps them from coming. */
export function intradayAlertsStateText(
  settings: IntradayAlertSettings,
  live: Pick<LiveScanState, 'status' | 'latest' | 'rules'>,
  databasePath: string | null,
  ownRules: readonly OwnIntradayRule[],
): string {
  if (!settings.enabled) return 'Off.';
  const ownLabels = new Map(ownRules.map((rule) => [rule.id, rule.label]));
  // A deleted own rule is no choice any more, but a live scan that was started with it goes on with it.
  const rules = settings.rules.filter(
    (rule) => !isOwnIntradayRule(rule) || ownLabels.has(rule) || live.rules?.includes(rule),
  );
  if (rules.length === 0) return 'On, but no rule is chosen.';
  if (settings.symbols === 'watchlists') {
    if (settings.watchlistIds.length === 0) return 'On, but no watchlist is chosen.';
    if (settings.watchlistDatabase !== databasePath) return 'On. The chosen watchlists belong to another database.';
  }
  if (live.status === 'idle' || live.status === 'ended') return 'On. No live scan is running. Start one under Live.';
  const missing = live.latest && live.rules ? rules.filter((rule) => !live.rules!.includes(rule)) : [];
  return [
    live.latest ? `On. The live scan runs on ${live.latest.timeFrame} bars.` : 'On. The live scan runs.',
    ...(missing.length > 0 ? [`Not in this live scan, so without alerts: ${missing.map((rule) => intradayRuleLabel(rule, ownLabels.get(rule))).join(', ')}.`] : []),
  ].join(' ');
}

export function IntradayAlertsPanel({
  alerts,
  live,
  databasePath,
  watchlists,
  ownRules,
  marketOffsetOf,
  onChange,
  onClear,
  onShow,
}: IntradayAlertsPanelProps) {
  const { loaded, settings, history, error } = alerts;
  const [shown, setShown] = useState(INTRADAY_ALERT_ROWS_SHOWN);
  const [asksToClear, setAsksToClear] = useState(false);
  // Another database has other watchlists under the same numbers.
  const chosenLists = settings.watchlistDatabase === databasePath ? settings.watchlistIds : [];
  const chooseLists = (watchlistIds: number[]) => onChange({ watchlistIds, watchlistDatabase: databasePath });
  const zone = sharedTimeZoneText(history.map((alert) => alert.exchange), marketOffsetOf);

  if (!loaded) return error ? <div style={errorStyle} role="alert">{error}</div> : <div style={dimStyle}>Reading the alerts...</div>;
  return (
    <>
      <div style={panelStyle}>
        <div style={checksStyle}>
          <label style={checkStyle}>
            <input type="checkbox" checked={settings.enabled} onChange={(event) => onChange({ enabled: event.target.checked })} />
            Give alerts from the live scan
          </label>
          <label style={checkStyle}>
            <input
              type="checkbox"
              checked={settings.sound}
              onChange={(event) => {
                // Heard once, so that the volume can be set.
                if (event.target.checked) playIntradayAlertSound();
                onChange({ sound: event.target.checked });
              }}
            />
            Sound
          </label>
        </div>
        <IntradayRuleChoice
          label="Rules that give alerts"
          chosen={settings.rules}
          ownRules={ownRules}
          onChange={(rules) => onChange({ rules })}
        />
        <div style={checksStyle} role="radiogroup" aria-label="Symbols that give alerts">
          <label style={checkStyle}>
            <input
              type="radio"
              name="intraday-alert-symbols"
              checked={settings.symbols === 'feed'}
              onChange={() => onChange({ symbols: 'feed' })}
            />
            All symbols of the feed
          </label>
          <label style={checkStyle}>
            <input
              type="radio"
              name="intraday-alert-symbols"
              checked={settings.symbols === 'watchlists'}
              onChange={() => onChange({ symbols: 'watchlists' })}
            />
            Watchlists
          </label>
        </div>
        {settings.symbols === 'watchlists' ? (
          <div style={checksStyle} role="group" aria-label="Watchlists that give alerts">
            {watchlists.length === 0 ? <span style={dimStyle}>There is no watchlist yet.</span> : null}
            {watchlists.map((watchlist) => (
              <label key={watchlist.id} style={checkStyle}>
                <input
                  type="checkbox"
                  checked={chosenLists.includes(watchlist.id)}
                  onChange={(event) => chooseLists(
                    event.target.checked ? [...chosenLists, watchlist.id] : chosenLists.filter((id) => id !== watchlist.id),
                  )}
                />
                {watchlist.name} ({watchlist.items.length})
              </label>
            ))}
          </div>
        ) : null}
        <span role="status" aria-label="Alerts">{intradayAlertsStateText(settings, live, databasePath, ownRules)}</span>
        <span style={dimStyle}>
          Changes count from the next pass. What the first pass of a live scan finds was there before, and gives no alert.
        </span>
      </div>

      {error ? <div style={errorStyle} role="alert">{error}</div> : null}

      <div style={rowStyle}>
        <span>History: {history.length.toLocaleString('en-US')} {history.length === 1 ? 'alert' : 'alerts'}</span>
        {asksToClear ? (
          <>
            <span style={dimStyle}>Clear all? A day that is replayed again can then give its alerts again.</span>
            <button
              type="button"
              style={buttonStyle}
              onClick={() => {
                setAsksToClear(false);
                onClear();
              }}
            >
              Clear all
            </button>
            <button type="button" style={buttonStyle} onClick={() => setAsksToClear(false)}>Keep</button>
          </>
        ) : (
          <button type="button" style={buttonStyle} disabled={history.length === 0} onClick={() => setAsksToClear(true)}>Clear</button>
        )}
      </div>
      {history.length === 0 ? (
        <div style={dimStyle}>No alert was given yet.</div>
      ) : (
        <div style={tableWrapStyle}>
          <table style={tableStyle}>
            <thead>
              <tr>
                <th style={thStyle}>Given (PC time)</th>
                <th style={thStyle}>Bar ({zone ?? 'market time'})</th>
                <th style={thStyle}>Time frame</th>
                <th style={thStyle}>Symbol</th>
                <th style={thStyle}>Rule</th>
                <th style={numberHeadStyle}>Close</th>
                <th style={thStyle}>State</th>
                <th style={{ ...thStyle, right: 0, zIndex: 1 }}>Chart</th>
              </tr>
            </thead>
            <tbody>
              {history.slice(0, shown).map((alert) => (
                <tr key={intradayAlertKey(alert)} style={alert.withdrawn ? withdrawnStyle : undefined}>
                  <td style={tdStyle}>{givenText(alert.givenAt)}</td>
                  <td style={tdStyle}>
                    {intradayBarText(alert, marketOffsetOf(alert.exchange))}
                    {zone === null ? ` ${sharedTimeZoneText([alert.exchange], marketOffsetOf)}` : ''}
                  </td>
                  <td style={tdStyle}>{alert.timeFrame}</td>
                  <td style={tdStyle}>{alert.exchange}:{alert.symbol}</td>
                  <td style={tdStyle}>{intradayRuleLabel(alert.ruleId, alert.ruleLabel)}</td>
                  <td style={numberStyle}>{intradayPriceText(alert.close)}</td>
                  <td style={tdStyle}>{alert.withdrawn ? 'Withdrawn' : ''}</td>
                  <td style={chartCellStyle}>
                    <button type="button" style={linkButtonStyle} onClick={() => onShow(alert)}>Show</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {history.length > shown ? (
        <div style={rowStyle}>
          <span style={dimStyle}>
            {shown.toLocaleString('en-US')} of {history.length.toLocaleString('en-US')} alerts are listed.
          </span>
          <button type="button" style={buttonStyle} onClick={() => setShown(shown + INTRADAY_ALERT_ROWS_SHOWN)}>Show more</button>
        </div>
      ) : null}
    </>
  );
}

/** `2026-12-24 10:21:04` on the PC's clock. */
function givenText(givenAt: number): string {
  const at = new Date(givenAt);
  const two = (value: number) => String(value).padStart(2, '0');
  return `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())} ${two(at.getHours())}:${two(at.getMinutes())}:${two(at.getSeconds())}`;
}
