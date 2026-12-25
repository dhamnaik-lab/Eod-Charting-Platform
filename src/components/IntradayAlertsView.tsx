// The intraday alerts in the Alerts window (UX-12). The same settings, history
// and rules as in Scanner > Intraday > Alerts, with their connections.

import { useEffect, useMemo, useReducer, useState } from 'react';
import { shallow } from 'zustand/shallow';
import { IntradayAlertsPanel } from '@/components/IntradayAlertsPanel';
import { dimStyle, sectionStyle } from '@/components/scannerIntradayStyles';
import {
  changeIntradayAlertSettings,
  clearIntradayAlerts,
  loadIntradayAlerts,
  useIntradayAlertStore,
} from '@/features/alerts/intradayAlertStore';
import type { IntradayAlert } from '@/features/alerts/intradayAlerts';
import { showIntradayMatch } from '@/features/charts/showIntradayMatch';
import { intradaySettingsForExchange, onIntradayViewSettingsChanged } from '@/features/intraday/intradayViewSettings';
import { useIntradayScanStore } from '@/features/scanner/intradayScanStore';
import { ownIntradayRules } from '@/features/scanner/ownSignalRules';
import { openChartIndicators } from '@/features/signals/signalIndicators';
import { useChartStore } from '@/store/chartStore';
import { useUiStore } from '@/store/uiStore';

export function IntradayAlertsView() {
  const alerts = useIntradayAlertStore();
  const live = useIntradayScanStore((state) => state.live);
  const databasePath = useChartStore((state) => state.snapshot?.activeDatabasePath ?? null);
  const watchlists = useChartStore((state) => state.snapshot?.watchlists);
  const signalRules = useUiStore((state) => state.signalRules);
  const indicators = useChartStore(openChartIndicators, shallow);
  const ownRules = useMemo(() => ownIntradayRules(signalRules, indicators), [signalRules, indicators]);
  const [message, setMessage] = useState<string | null>(null);
  // Bar times are written again when the market time zone is changed.
  const [, readSettingsAgain] = useReducer((count: number) => count + 1, 0);
  useEffect(() => onIntradayViewSettingsChanged(readSettingsAgain), []);
  useEffect(() => void loadIntradayAlerts(), []);

  const show = async (alert: IntradayAlert) => {
    const name = `${alert.exchange}:${alert.symbol}`;
    setMessage(`Opening ${name} on the chart...`);
    try {
      const result = await showIntradayMatch(alert);
      setMessage(result.status === 'failed' ? `${name}: ${result.message}` : null);
    } catch (error) {
      setMessage(`${name}: ${error instanceof Error ? error.message : String(error)}`);
    }
  };

  return (
    <div style={{ ...sectionStyle, flex: 1, minHeight: 0, overflowY: 'auto' }} data-testid="alert-manager-intraday">
      {message ? <div style={dimStyle} role="status">{message}</div> : null}
      <IntradayAlertsPanel
        alerts={alerts}
        live={live}
        databasePath={databasePath}
        watchlists={watchlists ?? []}
        ownRules={ownRules}
        marketOffsetOf={(exchange) => intradaySettingsForExchange(exchange).marketUtcOffsetMinutes}
        onChange={(part) => void changeIntradayAlertSettings(part)}
        onClear={() => void clearIntradayAlerts()}
        onShow={(alert) => void show(alert)}
      />
    </div>
  );
}
