import {
  getUiPreferences,
  setUiPreferences,
  whenUiPreferencesHydrated,
} from '@/features/app/uiPreferences';
import { activateRustFormulas, loadRustFormulas } from '@/indicators/rust/rustIndicators';

/**
 * Trial: the switch for the indicator formulas in Rust. It is in the Command Palette only, is off at
 * first and is kept with the other small UI preferences. Charts never wait for the file: they use
 * the formulas in TypeScript until it is there, and go on with them when it cannot be loaded.
 */
type Notify = (message: string, type: 'info' | 'warning', title: string) => void;

const TITLE = 'Rust indicators (trial)';
const SIX = 'SMA, EMA, RSI, MACD, ATR and Bollinger Bands';

/** Brings the formulas in use in line with the saved switch. Throws when the file cannot be loaded. */
async function followSwitch(): Promise<void> {
  if (!getUiPreferences().rustIndicators) {
    activateRustFormulas(null);
    return;
  }
  const formulas = await loadRustFormulas();
  // It may have been turned off while the file was loading.
  if (getUiPreferences().rustIndicators) activateRustFormulas(formulas);
}

const failureText = (cause: unknown): string => {
  const reason = cause instanceof Error ? cause.message : String(cause);
  return `The Rust formulas could not be loaded, so the charts go on with TypeScript. ${reason}`;
};

/** For the start of the app. Silent, unless the file of a switch that is on cannot be loaded. */
export async function startRustIndicators(notify: Notify): Promise<void> {
  await whenUiPreferencesHydrated();
  try {
    await followSwitch();
  } catch (cause) {
    notify(failureText(cause), 'warning', TITLE);
  }
}

/** For the Command Palette. Says which formulas the charts use now. A switch that fails goes off again. */
export async function toggleRustIndicators(notify: Notify): Promise<void> {
  const wanted = !getUiPreferences().rustIndicators;
  const saved = setUiPreferences({ rustIndicators: wanted });
  try {
    await followSwitch();
    if (getUiPreferences().rustIndicators === wanted) {
      notify(`${SIX} are now calculated in ${wanted ? 'Rust' : 'TypeScript'}.`, 'info', TITLE);
    }
    await saved;
  } catch (cause) {
    notify(failureText(cause), 'warning', TITLE);
    await saved;
    await setUiPreferences({ rustIndicators: false });
  }
}
