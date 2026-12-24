import { expect, it } from 'vitest';
import { OPEN_INTRADAY_ALERTS_COMMAND, setIntradayAlertsView, useIntradayAlertStore } from '@/features/alerts/intradayAlertStore';
import { runAppCommand } from '@/features/app/appCommandDispatch';
import { useUiStore } from '@/store/uiStore';

// Scanner phase 8: the button of the toast leads to the history.

it('opens the Scanner on the alerts of the Intraday section', () => {
  setIntradayAlertsView(false);
  runAppCommand(OPEN_INTRADAY_ALERTS_COMMAND);
  expect(useUiStore.getState()).toMatchObject({ scannerWindowOpen: true, scannerRequestedSection: 'intraday' });
  expect(useIntradayAlertStore.getState().viewOpen).toBe(true);
});
