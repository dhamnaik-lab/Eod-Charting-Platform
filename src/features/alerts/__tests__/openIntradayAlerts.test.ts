import { expect, it } from 'vitest';
import { OPEN_INTRADAY_ALERTS_COMMAND } from '@/features/alerts/intradayAlertStore';
import { runAppCommand } from '@/features/app/appCommandDispatch';
import { useUiStore } from '@/store/uiStore';

// Scanner phase 8: the button of the toast leads to the history. Since UX-12 it is in the Alerts window.

it('opens the Alerts window on the intraday list', () => {
  runAppCommand(OPEN_INTRADAY_ALERTS_COMMAND);
  expect(useUiStore.getState()).toMatchObject({ alertManagerOpen: true, alertManagerView: 'intraday' });
});

it('opens it on the list that was shown last when none is asked for', () => {
  const ui = useUiStore.getState();
  ui.setAlertManagerView('daily');
  ui.openAlertManager();
  expect(useUiStore.getState().alertManagerView).toBe('daily');
  ui.openAlertManager('intraday');
  ui.closeAlertManager();
  ui.openAlertManager();
  expect(useUiStore.getState()).toMatchObject({ alertManagerOpen: true, alertManagerView: 'intraday' });
});
