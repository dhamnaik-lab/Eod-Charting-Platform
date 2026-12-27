/**
 * Smooth UI Phase 2 D3: first-run checklist and "What's new" content.
 *
 * The app version stays 0.1.0 across releases, so the What's new gate uses a static content
 * release id instead. Bump WHATS_NEW_RELEASE_ID whenever the highlights change; each user then
 * sees the popover once. All logic here is pure so it can be tested in the node environment.
 */

export const WHATS_NEW_RELEASE_ID = 'intraday-2026-12';

export interface WhatsNewSection {
  title: string;
  items: readonly string[];
}

export const WHATS_NEW_HIGHLIGHTS: readonly WhatsNewSection[] = [
  {
    title: 'Intraday charts, replay and live scans',
    items: [
      'Import ticks or 1-minute bars (File > Import Data) and pick any time frame above the chart.',
      'Tabs and tiles show their time frame, and a label says whether prices are live, replayed or stored.',
      'Choose a broker as the data source of a database (Database > Database Settings), as in AmiBroker.',
      'Replay a stored day of ticks (Chart > Live Feed and Replay) and scan it while it runs (Scanner > Intraday > Live).',
    ],
  },
  {
    title: 'Quicker work with charts',
    items: [
      'Click a chart, type 5 and press Enter for 5 minutes. Date ranges and Go to date are below the chart.',
      'Daily and Intraday arrangements in one click, and back to your own (View > Arrangement).',
      'Drag tabs into order, and open scan results and movers in a new tab with Ctrl+click.',
    ],
  },
  {
    title: 'Faster to find things',
    items: [
      'Command palette (Ctrl+K) searches menu commands, symbols and settings in one list.',
      'Visible keyboard focus rings and arrow-key navigation in menus, tabs and sheet tabs.',
      'Dialogs share one layout with a consistent footer for primary and secondary actions.',
    ],
  },
  {
    title: 'Clearer feedback',
    items: [
      'Notification center keeps recent messages; toasts can carry an action button.',
      'Loading, empty and error states explain what to do next.',
      'A status chip shows the active drawing tool and how to cancel it.',
    ],
  },
  {
    title: 'Watchlists and chart readouts',
    items: [
      'Compact or comfortable watchlist rows with change colours and sparklines.',
      'Every watchlist row shows its last price and day change.',
      'Optional floating crosshair data panel (command palette: Toggle Crosshair Data Panel).',
    ],
  },
  {
    title: 'Layout and comfort',
    items: [
      'Layout presets: 2 side-by-side, 2 stacked or a 2x2 grid (View > Layout Mode).',
      'UI density: Compact, Normal or Large (View > UI Density or Settings).',
      'This What\'s new note and a first-run checklist (Help menu).',
    ],
  },
];

/** True when the user has not yet seen the current release notes. */
export function shouldShowWhatsNew(lastSeenReleaseId: string, currentReleaseId: string = WHATS_NEW_RELEASE_ID): boolean {
  return currentReleaseId.length > 0 && lastSeenReleaseId !== currentReleaseId;
}

export type OnboardingStepId = 'choose-database' | 'update-data' | 'open-symbol';

export interface OnboardingStepDefinition {
  id: OnboardingStepId;
  label: string;
  description: string;
  actionLabel: string;
  /** Existing menu command id run by the step button. */
  command: string;
  /** A second way to do the step. */
  secondAction?: { label: string; command: string };
}

export const ONBOARDING_STEPS: readonly OnboardingStepDefinition[] = [
  {
    id: 'choose-database',
    label: 'Choose a database',
    description: 'Open an existing database folder or create a new one.',
    actionLabel: 'Open database',
    command: 'menu:openDatabaseInteractive',
    secondAction: { label: 'New database', command: 'menu:createDatabaseInteractive' },
  },
  {
    id: 'update-data',
    label: 'Update data',
    description: 'Download NSE/BSE Bhavcopy end-of-day quotes. For intraday charts, use File > Import Data.',
    actionLabel: 'Bhavcopy update',
    command: 'menu:openBhavcopyWindow',
  },
  {
    id: 'open-symbol',
    label: 'Open a symbol',
    description: 'Search for a symbol and open its chart.',
    actionLabel: 'Search symbol',
    command: 'symbol-search',
  },
];

/** Replaces the Bhavcopy step while the india-bhavcopy plugin is not active; same id, so progress carries over. */
const IMPORT_DATA_STEP: OnboardingStepDefinition = {
  id: 'update-data',
  label: 'Add data',
  description: 'Import daily bars, 1-minute bars or ticks from your files.',
  actionLabel: 'Import data',
  command: 'menu:importData',
};

export function getOnboardingSteps(bhavcopyActive: boolean): readonly OnboardingStepDefinition[] {
  return bhavcopyActive
    ? ONBOARDING_STEPS
    : ONBOARDING_STEPS.map((step) => (step.id === 'update-data' ? IMPORT_DATA_STEP : step));
}

const ONBOARDING_STEP_IDS: readonly OnboardingStepId[] = ONBOARDING_STEPS.map((step) => step.id);

export function isOnboardingStepId(value: unknown): value is OnboardingStepId {
  return typeof value === 'string' && (ONBOARDING_STEP_IDS as readonly string[]).includes(value);
}

/** Keeps only known, unique step ids in definition order. */
export function normalizeOnboardingCompletedSteps(value: unknown): OnboardingStepId[] {
  if (!Array.isArray(value)) return [];
  return ONBOARDING_STEP_IDS.filter((id) => value.includes(id));
}

export interface OnboardingLiveState {
  hasDatabase: boolean;
  hasData: boolean;
  hasSymbol: boolean;
}

/** A step is complete once persisted or once the live app state already satisfies it. */
export function getOnboardingCompletedSteps(
  persistedCompleted: readonly OnboardingStepId[],
  live: OnboardingLiveState,
): OnboardingStepId[] {
  const done = new Set<OnboardingStepId>(persistedCompleted);
  if (live.hasDatabase) done.add('choose-database');
  if (live.hasData) done.add('update-data');
  if (live.hasSymbol) done.add('open-symbol');
  return ONBOARDING_STEP_IDS.filter((id) => done.has(id));
}

/** The checklist shows until it is dismissed or every step is complete. */
export function shouldShowOnboarding(dismissed: boolean, completed: readonly OnboardingStepId[]): boolean {
  if (dismissed) return false;
  return ONBOARDING_STEP_IDS.some((id) => !completed.includes(id));
}

export function sameOnboardingSteps(a: readonly OnboardingStepId[], b: readonly OnboardingStepId[]): boolean {
  return a.length === b.length && a.every((id, index) => id === b[index]);
}

export type WhatsNewStartupAction = 'none' | 'show' | 'mark-seen';

/**
 * Decides the startup behaviour once preferences and the store are ready: a brand-new user who
 * sees the checklist gets the release silently marked as seen (no stacked popovers); others see
 * What's new once per release.
 */
export function getWhatsNewStartupAction(lastSeenReleaseId: string, onboardingVisible: boolean): WhatsNewStartupAction {
  if (!shouldShowWhatsNew(lastSeenReleaseId)) return 'none';
  return onboardingVisible ? 'mark-seen' : 'show';
}

export interface StartupOnboardingInput {
  dismissed: boolean;
  completed: readonly OnboardingStepId[];
  /** An active database at startup marks an existing-user profile. */
  hasDatabase: boolean;
  lastSeenReleaseId: string;
}

export interface StartupOnboardingDecision {
  autoShowChecklist: boolean;
  whatsNew: WhatsNewStartupAction;
}

/**
 * Phase D QA fix: bar counts and restored tabs load after startup is ready, so an existing user
 * could look incomplete and have What's new suppressed. Only a profile without a database is a
 * first-run user; existing users get What's new and can open the checklist from Help.
 */
export function getStartupOnboardingDecision(input: StartupOnboardingInput): StartupOnboardingDecision {
  const autoShowChecklist = !input.hasDatabase && shouldShowOnboarding(input.dismissed, input.completed);
  return {
    autoShowChecklist,
    whatsNew: getWhatsNewStartupAction(input.lastSeenReleaseId, autoShowChecklist),
  };
}

export interface OnboardingChecklistVisibilityInput {
  requested: boolean;
  autoShow: boolean;
  dismissed: boolean;
  completed: readonly OnboardingStepId[];
  /** True once the card was visible this session, so finishing the last step shows "All set". */
  shownThisSession: boolean;
}

export function shouldRenderOnboardingChecklist(input: OnboardingChecklistVisibilityInput): boolean {
  if (input.requested) return true;
  if (input.dismissed) return false;
  if (input.shownThisSession) return true;
  return input.autoShow && shouldShowOnboarding(input.dismissed, input.completed);
}
