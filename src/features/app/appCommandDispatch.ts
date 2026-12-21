import { getActiveChartTab, useChartStore } from '@/store/chartStore';
import { getUiStoreState } from '@/store/uiStore';
import { dispatchMenuCommand } from './menuCommandRouter';

/**
 * Smooth UI Phase 2 (B1/B2): existing command IDs reused by toast actions and
 * empty-state buttons. These open existing windows only; no new data paths.
 */
export const EMPTY_STATE_COMMANDS = {
  runBhavcopyUpdate: 'menu:openBhavcopyWindow',
  importData: 'menu:importData',
  openCorporateActions: 'menu:openCorporateAction',
} as const;

/** Dispatch an existing menu command id exactly like the title bar / command palette. */
export function runAppCommand(command: string, payload?: unknown): void {
  const state = useChartStore.getState();
  dispatchMenuCommand(command, payload, {
    ...state,
    getActiveSelectedDrawingId: () =>
      getActiveChartTab(state.chartTabs, state.activeChartTabId)?.selectedDrawingId ?? null,
  });
}

/** "Add symbol" opens the existing symbol-mode command palette search. */
export function openSymbolSearch(): void {
  getUiStoreState().setCommandPaletteOpen(true, 'symbol');
}
