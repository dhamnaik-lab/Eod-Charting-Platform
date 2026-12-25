import React, { useEffect, useMemo, useRef } from 'react';
import { useChartStore } from '@/store/chartStore';
import { useUiStore } from '@/store/uiStore';
import { setUiPreferences, useUiPreference } from '@/features/app/uiPreferences';
import { openSymbolSearch, runAppCommand } from '@/features/app/appCommandDispatch';
import { usePluginActive } from '@/plugins/hostRuntime';
import {
  getOnboardingCompletedSteps,
  getOnboardingSteps,
  sameOnboardingSteps,
  shouldRenderOnboardingChecklist,
  type OnboardingStepDefinition,
  type OnboardingStepId,
} from '@/features/app/whatsNew';

export interface OnboardingChecklistProps {
  /** False until startup has finished, so the card never flashes before the database loads. */
  ready: boolean;
  /** Startup decision: auto-show only for a first-run profile; Help can always open it. */
  autoShow: boolean;
}

/**
 * Smooth UI Phase 2 D3: dismissible first-run checklist (Choose database → Update data →
 * Open a symbol). Completion is persisted in the eod.ui preferences bag.
 */
export function OnboardingChecklist({ ready, autoShow }: OnboardingChecklistProps) {
  const shownThisSessionRef = useRef(false);
  const bhavcopyActive = usePluginActive('india-bhavcopy');
  const dismissed = useUiPreference('onboardingDismissed');
  const persistedCompleted = useUiPreference('onboardingCompletedSteps');
  const requested = useUiStore((state) => state.onboardingChecklistRequested);
  const setRequested = useUiStore((state) => state.setOnboardingChecklistRequested);
  const hasDatabase = useChartStore((state) => Boolean(state.snapshot?.activeDatabasePath));
  const hasData = useChartStore((state) => (state.snapshot?.dbStats?.barCount ?? 0) > 0);
  const hasSymbol = useChartStore((state) => state.chartTabs.some((tab) => tab.instrument != null));

  const completed = useMemo(
    () => getOnboardingCompletedSteps(persistedCompleted, { hasDatabase, hasData, hasSymbol }),
    [persistedCompleted, hasDatabase, hasData, hasSymbol],
  );

  useEffect(() => {
    if (!ready || sameOnboardingSteps(completed, persistedCompleted)) return;
    void setUiPreferences({ onboardingCompletedSteps: completed });
  }, [ready, completed, persistedCompleted]);

  if (!ready) return null;
  const visible = shouldRenderOnboardingChecklist({
    requested,
    autoShow,
    dismissed,
    completed,
    shownThisSession: shownThisSessionRef.current,
  });
  shownThisSessionRef.current = visible;
  if (!visible) return null;

  const handleRun = (command: string) => {
    if (command === 'symbol-search') openSymbolSearch();
    else runAppCommand(command);
  };

  const handleDismiss = () => {
    setRequested(false);
    void setUiPreferences({ onboardingDismissed: true });
  };

  return (
    <OnboardingChecklistView
      steps={getOnboardingSteps(bhavcopyActive)}
      completed={completed}
      onRun={handleRun}
      onDismiss={handleDismiss}
    />
  );
}

export interface OnboardingChecklistViewProps {
  steps: readonly OnboardingStepDefinition[];
  completed: readonly OnboardingStepId[];
  /** Runs the command of the button that was pressed. */
  onRun: (command: string) => void;
  onDismiss: () => void;
}

/** Presentational card; exported so it can be rendered statically in tests. */
export function OnboardingChecklistView({ steps, completed, onRun, onDismiss }: OnboardingChecklistViewProps) {
  const doneCount = steps.filter((step) => completed.includes(step.id)).length;
  const nextStepId = steps.find((step) => !completed.includes(step.id))?.id ?? null;
  const allDone = nextStepId === null;

  return (
    <aside data-onboarding="checklist" aria-label="Getting started" style={cardStyle}>
      <div style={headerStyle}>
        <div>
          <div style={titleStyle}>Getting started</div>
          <div style={progressStyle} aria-live="polite">
            {allDone ? 'All set. You can close this checklist.' : `${doneCount} of ${steps.length} done`}
          </div>
        </div>
        <button type="button" style={dismissButtonStyle} onClick={onDismiss} aria-label="Dismiss getting started checklist">
          Dismiss
        </button>
      </div>
      <ol style={listStyle}>
        {steps.map((step, index) => {
          const done = completed.includes(step.id);
          const isNext = step.id === nextStepId;
          return (
            <li key={step.id} data-onboarding-step={step.id} data-done={done ? 'true' : 'false'} style={stepStyle}>
              <span aria-hidden="true" style={done ? markDoneStyle : markStyle}>
                {done ? '✓' : index + 1}
              </span>
              <div style={stepTextStyle}>
                <div style={done ? stepLabelDoneStyle : stepLabelStyle}>
                  {step.label}
                  {done ? <span style={srOnlyStyle}> (done)</span> : null}
                </div>
                <div style={stepDescriptionStyle}>{step.description}</div>
              </div>
              <div style={stepActionsStyle}>
                <button
                  type="button"
                  style={isNext ? stepPrimaryButtonStyle : stepButtonStyle}
                  onClick={() => onRun(step.command)}
                >
                  {step.actionLabel}
                </button>
                {step.secondAction ? (
                  <button type="button" style={stepButtonStyle} onClick={() => onRun(step.secondAction!.command)}>
                    {step.secondAction.label}
                  </button>
                ) : null}
              </div>
            </li>
          );
        })}
      </ol>
    </aside>
  );
}

const cardStyle: React.CSSProperties = {
  position: 'fixed',
  left: 16,
  bottom: 36,
  zIndex: 900,
  width: 340,
  maxWidth: 'calc(100vw - 32px)',
  padding: 'var(--dialog-pad)',
  display: 'flex',
  flexDirection: 'column',
  gap: 'var(--dialog-gap)',
  background: 'var(--bg2)',
  color: 'var(--text)',
  border: '1px solid var(--border2)',
  borderRadius: 'var(--panel-radius)',
  boxShadow: 'var(--shadow-lg)',
  fontSize: 'var(--ui-font-size)',
};

const headerStyle: React.CSSProperties = {
  display: 'flex',
  alignItems: 'flex-start',
  justifyContent: 'space-between',
  gap: 8,
};

const titleStyle: React.CSSProperties = {
  fontWeight: 600,
  fontSize: 'calc(var(--ui-font-size) + 1px)',
};

const progressStyle: React.CSSProperties = {
  color: 'var(--text-dim)',
  fontSize: 'var(--compact-font-size)',
  marginTop: 2,
};

const listStyle: React.CSSProperties = {
  margin: 0,
  padding: 0,
  listStyle: 'none',
  display: 'flex',
  flexDirection: 'column',
  gap: 8,
};

const stepStyle: React.CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 10,
};

const markBase: React.CSSProperties = {
  flex: '0 0 auto',
  width: 20,
  height: 20,
  borderRadius: '50%',
  display: 'grid',
  placeItems: 'center',
  fontSize: 'var(--compact-font-size)',
  fontWeight: 600,
};

const markStyle: React.CSSProperties = {
  ...markBase,
  border: '1px solid var(--border2)',
  color: 'var(--text-dim)',
};

const markDoneStyle: React.CSSProperties = {
  ...markBase,
  border: '1px solid var(--green)',
  color: 'var(--green-text)',
};

const stepTextStyle: React.CSSProperties = {
  flex: '1 1 auto',
  minWidth: 0,
};

const stepActionsStyle: React.CSSProperties = {
  flex: '0 0 auto',
  display: 'grid',
  gap: 4,
};

const stepLabelStyle: React.CSSProperties = {
  color: 'var(--text)',
  fontWeight: 500,
};

const stepLabelDoneStyle: React.CSSProperties = {
  ...stepLabelStyle,
  color: 'var(--text-dim)',
};

const stepDescriptionStyle: React.CSSProperties = {
  color: 'var(--text-mute)',
  fontSize: 'var(--compact-font-size)',
  lineHeight: 1.4,
};

const buttonBase: React.CSSProperties = {
  flex: '0 0 auto',
  height: 'var(--control-h)',
  padding: '0 10px',
  borderRadius: 'var(--control-radius)',
  fontSize: 'var(--compact-font-size)',
  cursor: 'pointer',
  whiteSpace: 'nowrap',
};

const stepButtonStyle: React.CSSProperties = {
  ...buttonBase,
  background: 'var(--control-bg)',
  color: 'var(--text)',
  border: '1px solid var(--border2)',
};

const stepPrimaryButtonStyle: React.CSSProperties = {
  ...buttonBase,
  background: 'var(--accent)',
  color: 'var(--accent-contrast)',
  border: '1px solid var(--accent)',
};

const dismissButtonStyle: React.CSSProperties = {
  ...buttonBase,
  background: 'transparent',
  color: 'var(--text-dim)',
  border: '1px solid var(--border)',
};

const srOnlyStyle: React.CSSProperties = {
  position: 'absolute',
  width: 1,
  height: 1,
  overflow: 'hidden',
  clip: 'rect(0 0 0 0)',
  whiteSpace: 'nowrap',
};
