import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  ONBOARDING_STEPS,
  WHATS_NEW_HIGHLIGHTS,
  WHATS_NEW_RELEASE_ID,
  getOnboardingCompletedSteps,
  getOnboardingSteps,
  getStartupOnboardingDecision,
  getWhatsNewStartupAction,
  shouldRenderOnboardingChecklist,
  normalizeOnboardingCompletedSteps,
  sameOnboardingSteps,
  shouldShowOnboarding,
  shouldShowWhatsNew,
} from '../whatsNew';
import { buildAppMenuBar } from '../appMenuModel';
import { WhatsNewContent } from '@/components/WhatsNewDialog';
import { OnboardingChecklistView } from '@/components/OnboardingChecklist';

const readSource = (relative: string) => readFileSync(resolve(__dirname, relative), 'utf8');
const noop = () => undefined;

describe('Smooth UI Phase 2 D3 — onboarding and What\'s new', () => {
  it('derives completed steps from persisted and live state in definition order', () => {
    const none = { hasDatabase: false, hasData: false, hasSymbol: false };
    expect(getOnboardingCompletedSteps([], none)).toEqual([]);
    expect(getOnboardingCompletedSteps(['open-symbol'], { ...none, hasDatabase: true })).toEqual([
      'choose-database',
      'open-symbol',
    ]);
    expect(getOnboardingCompletedSteps([], { hasDatabase: true, hasData: true, hasSymbol: true })).toEqual(
      ONBOARDING_STEPS.map((step) => step.id),
    );
    expect(normalizeOnboardingCompletedSteps(['open-symbol', 'bogus', 'open-symbol', 'choose-database'])).toEqual([
      'choose-database',
      'open-symbol',
    ]);
    expect(normalizeOnboardingCompletedSteps('choose-database')).toEqual([]);
    expect(sameOnboardingSteps(['choose-database'], ['choose-database'])).toBe(true);
    expect(sameOnboardingSteps(['choose-database'], [])).toBe(false);
  });

  it('shows the checklist until dismissed or complete', () => {
    expect(shouldShowOnboarding(false, [])).toBe(true);
    expect(shouldShowOnboarding(true, [])).toBe(false);
    expect(shouldShowOnboarding(false, ['choose-database', 'update-data', 'open-symbol'])).toBe(false);
  });

  it('shows What\'s new once per release and never stacks it over the checklist', () => {
    expect(shouldShowWhatsNew('')).toBe(true);
    expect(shouldShowWhatsNew(WHATS_NEW_RELEASE_ID)).toBe(false);
    expect(getWhatsNewStartupAction(WHATS_NEW_RELEASE_ID, false)).toBe('none');
    expect(getWhatsNewStartupAction('older-release', false)).toBe('show');
    expect(getWhatsNewStartupAction('', true)).toBe('mark-seen');
  });

  it('auto-shows What\'s new for an existing-user profile even before bars and tabs load (QA fix)', () => {
    const base = { dismissed: false, completed: [] as const, lastSeenReleaseId: '' };
    expect(getStartupOnboardingDecision({ ...base, hasDatabase: true })).toEqual({
      autoShowChecklist: false,
      whatsNew: 'show',
    });
    expect(getStartupOnboardingDecision({ ...base, hasDatabase: false })).toEqual({
      autoShowChecklist: true,
      whatsNew: 'mark-seen',
    });
    expect(
      getStartupOnboardingDecision({ ...base, hasDatabase: true, lastSeenReleaseId: WHATS_NEW_RELEASE_ID }),
    ).toEqual({ autoShowChecklist: false, whatsNew: 'none' });
    expect(getStartupOnboardingDecision({ ...base, hasDatabase: false, dismissed: true }).whatsNew).toBe('show');
  });

  it('keeps the checklist open with "All set" after the final step completes (QA fix)', () => {
    const all = ONBOARDING_STEPS.map((step) => step.id);
    const base = { requested: false, autoShow: true, dismissed: false, completed: [] as typeof all, shownThisSession: false };
    expect(shouldRenderOnboardingChecklist(base)).toBe(true);
    expect(shouldRenderOnboardingChecklist({ ...base, completed: all })).toBe(false);
    expect(shouldRenderOnboardingChecklist({ ...base, completed: all, shownThisSession: true })).toBe(true);
    expect(shouldRenderOnboardingChecklist({ ...base, completed: all, shownThisSession: true, dismissed: true })).toBe(false);
    expect(shouldRenderOnboardingChecklist({ ...base, autoShow: false })).toBe(false);
    expect(shouldRenderOnboardingChecklist({ ...base, autoShow: false, dismissed: true, requested: true })).toBe(true);
    const checklist = readSource('../../../components/OnboardingChecklist.tsx');
    expect(checklist).toContain('shownThisSession: shownThisSessionRef.current');
    expect(checklist).toContain('shownThisSessionRef.current = visible;');
  });

  it('maps onboarding steps to existing commands only', () => {
    expect(ONBOARDING_STEPS.map((step) => step.command)).toEqual([
      'menu:openDatabaseInteractive',
      'menu:openBhavcopyWindow',
      'symbol-search',
    ]);
  });

  it('swaps the Bhavcopy step for a data import while the plugin is not active', () => {
    expect(getOnboardingSteps(true)).toBe(ONBOARDING_STEPS);
    const steps = getOnboardingSteps(false);
    expect(steps.map((step) => step.id)).toEqual(ONBOARDING_STEPS.map((step) => step.id));
    expect(steps.map((step) => step.command)).toEqual([
      'menu:openDatabaseInteractive',
      'menu:importData',
      'symbol-search',
    ]);
    const html = renderToStaticMarkup(
      <OnboardingChecklistView steps={steps} completed={[]} onRun={noop} onDismiss={noop} />,
    );
    expect(html).toContain('Import data');
    expect(html).not.toMatch(/Bhavcopy|NSE|BSE/);
    const checklist = readSource('../../../components/OnboardingChecklist.tsx');
    expect(checklist).toContain("usePluginActive('india-bhavcopy')");
    expect(checklist).toContain('steps={getOnboardingSteps(bhavcopyActive)}');
  });

  it('adds Help menu items for What\'s New and Getting Started', () => {
    type Node = { id?: string; command?: string; items?: Node[] };
    const flatten = (nodes: Node[]): Node[] => nodes.flatMap((n) => [n, ...(n.items ? flatten(n.items) : [])]);
    const nodes = flatten(buildAppMenuBar({} as Parameters<typeof buildAppMenuBar>[0], []) as Node[]);
    expect(nodes.find((n) => n.id === 'help-whats-new')?.command).toBe('menu:openWhatsNew');
    expect(nodes.find((n) => n.id === 'help-getting-started')?.command).toBe('menu:openOnboarding');
  });

  it('wires router, palette, root startup gate and persistence', () => {
    const router = readSource('../menuCommandRouter.ts');
    expect(router).toContain("'menu:openWhatsNew'");
    expect(router).toContain('openWhatsNewDialog()');
    expect(router).toContain('setOnboardingChecklistRequested(true)');
    const palette = readSource('../../../components/CommandPalette.tsx');
    expect(palette).toContain("name: \"What's New\"");
    expect(palette).toContain("name: 'Getting Started Checklist'");
    const root = readSource('../../../RootApp.tsx');
    expect(root).toContain('whenUiPreferencesHydrated()');
    // Phase D QA (intentional lock update): the gate uses the database-based existing-user decision.
    expect(root).toContain('getStartupOnboardingDecision({');
    expect(root).toContain('hasDatabase: Boolean(chart.snapshot?.activeDatabasePath),');
    expect(root).toContain('<WhatsNewDialog />');
    expect(root).toContain('<OnboardingChecklist ready={onboardingGateReady} autoShow={onboardingAutoShow} />');
    const dialog = readSource('../../../components/WhatsNewDialog.tsx');
    expect(dialog).toContain('setUiPreferences({ whatsNewLastSeenVersion: WHATS_NEW_RELEASE_ID })');
    const checklist = readSource('../../../components/OnboardingChecklist.tsx');
    expect(checklist).toContain('setUiPreferences({ onboardingDismissed: true })');
    expect(checklist).toContain('setUiPreferences({ onboardingCompletedSteps: completed })');
    for (const source of [dialog, checklist]) {
      expect(source).not.toMatch(/outline:\s*['"]none/);
      expect(source).not.toMatch(/animation|transition/);
      expect(source).not.toMatch(/#[0-9a-fA-F]{3,6}\b|rgba?\(/);
    }
  });

  it('renders the What\'s new content with every highlight section', () => {
    const html = renderToStaticMarkup(<WhatsNewContent sections={WHATS_NEW_HIGHLIGHTS} onClose={noop} />);
    expect(html).toContain('data-whats-new="content"');
    expect(html.match(/data-whats-new="section"/g)?.length).toBe(WHATS_NEW_HIGHLIGHTS.length);
    expect(html).toContain('Got it');
  });

  it('renders checklist progress, done marks and the next-step primary action', () => {
    const html = renderToStaticMarkup(
      <OnboardingChecklistView steps={ONBOARDING_STEPS} completed={['choose-database']} onRun={noop} onDismiss={noop} />,
    );
    expect(html).toContain('data-onboarding="checklist"');
    expect(html).toContain('1 of 3 done');
    expect(html).toContain('data-onboarding-step="choose-database" data-done="true"');
    expect(html).toContain('data-onboarding-step="update-data" data-done="false"');
    expect(html).toContain('Dismiss getting started checklist');
    const allDone = renderToStaticMarkup(
      <OnboardingChecklistView
        steps={ONBOARDING_STEPS}
        completed={ONBOARDING_STEPS.map((step) => step.id)}
        onRun={noop}
        onDismiss={noop}
      />,
    );
    expect(allDone).toContain('All set');
  });
});
