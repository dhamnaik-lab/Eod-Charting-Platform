import { useEffect, useMemo, useRef, useState, type Dispatch, type MutableRefObject, type SetStateAction, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import type { IndicatorSmoothingType, OHLCBar, OverlayIndicator } from '@/engine/types';
import { getEligibleStudySourceChoices, studySourceOptionValue } from '@/indicators/studySourceChoices';
import type { IndicatorPaneScaleStatus } from '@/features/charts/indicatorPaneScaleStatusService';
import { getIndicatorNumericInputErrors, validateIndicatorNumericInput } from '@/indicators/indicatorNumericInputValidation';
import { createIndicatorFromKind, getIndicatorCatalogItemByKind } from '@/indicators/catalog';
import { indicatorInputFields, type IndicatorFieldDefinition } from '@/indicators/indicatorInputFields';
import {
  canSmoothIndicator,
  indicatorPlotRowsWithSmoothing,
  plotSettingsOf,
  type IndicatorPlotRow,
} from '@/indicators/indicatorPlotRows';
import {
  bandFillOpacity,
  DEFAULT_LEVEL_COLOR,
  DEFAULT_LEVEL_FILL_OPACITY,
  INDICATOR_TIMEFRAME_GROUPS,
  isPlotRowShown,
  MAX_INDICATOR_SHIFT,
  plotColorOf,
} from '@/indicators/indicatorPresentation';
import {
  shownIndicatorLevels,
  shownPlotColor,
  withAddedLevel,
  withIndicatorValue,
  withLevelSettings,
  withoutLevel,
  withPlotColor,
  withPlotSettings,
  withPresentationPatch,
  withTimeframeShown,
} from '@/indicators/indicatorSettingsDraft';
import {
  deleteIndicatorTemplate,
  forgetIndicatorDefault,
  hasIndicatorDefault,
  indicatorTemplates,
  saveIndicatorDefault,
  saveIndicatorTemplate,
  withIndicatorDefault,
  withKeptSettings,
} from '@/indicators/indicatorTemplates';
import { SUPPORTED_PATTERNS } from '@/engine/Patterns';
import { parseColor } from '@/engine/colorUtils';
import {
  defaultPatternIds,
  PATTERN_DIRECTION_FILTERS,
  patternsForDirection,
  setPatternsTicked,
  withDrawnPatternIds,
  type PatternDirectionFilter,
} from '@/features/candlestick/candlestickSelection';
import { getModalTabWrapTarget } from '@/features/app/modalFocusNavigation';
import { hasUnsavedIndicatorSettingsChanges } from '@/features/app/indicatorSettingsDraftGuard';
import { useDraggableFloatingWindow } from './common/useDraggableFloatingWindow';
import {
  COMPACT_SETTINGS_WIDTH,
  ColorSwatch,
  CompactSelect,
  compactButtonStyle,
  compactFooterStyle,
  compactInputGridStyle,
  compactInputStyle,
  compactLineStyle,
  compactPanelStyle,
  compactPrimaryButtonStyle,
  compactScrollStyle,
  compactSelectStyle,
  InputCell,
  LineStyleSelect,
  LineWidthSelect,
  OpacityInput,
  PlotStyleSelect,
  SettingsNote,
  SettingsRow,
  SettingsTabs,
  TickName,
  ToggleChips,
} from './common/CompactSettings';
import { DialogShell } from './common/DialogShell';

export interface IndicatorSettingsDialogProps {
  indicator: OverlayIndicator;
  allIndicators?: OverlayIndicator[];
  sourceBars?: OHLCBar[];
  scaleMode?: IndicatorPaneScaleStatus;
  /** False when Chart Settings keeps the last values of all such indicators off the price scale. */
  scaleValuesShown?: boolean;
  onSave: (updated: OverlayIndicator) => void;
  onRemove: (id: string) => void;
  onClose: () => void;
  /** The indicator as the window shows it now, for the chart to draw; null puts the chart back. */
  onPreview?: (indicator: OverlayIndicator | null) => void;
  /** PW2: rendered inside its FloatingWindow (`IndicatorSettingsWindow`): no backdrop, own drag or title bar. */
  embedded?: boolean;
  /**
   * PW2: receives the guarded close request, so the window's close button asks before discarding.
   * What is passed to it runs once the window has closed, and not at all when the user keeps editing.
   */
  closeRequestRef?: MutableRefObject<((afterClose?: () => void) => void) | null>;
}

export const SETTINGS_DIALOG_POS_KEY = 'eod-chart.floating-pos.indicator-settings.v2';

type IndicatorSettingsTab = 'inputs' | 'style' | 'levels' | 'show';
type SetDraft = Dispatch<SetStateAction<OverlayIndicator>>;

/**
 * RF3: where focus goes after "Keep editing". The stand-alone dialog has its own close
 * button. Inside an app window (`embedded`) that header is not drawn, so the button does not
 * exist; focus then goes to the settings panel itself. Without it, focus fell out of the
 * window when the "Keep editing" button was removed, and Escape no longer reached the window.
 */
export function keepEditingFocusTarget<T>(closeButton: T | null, panel: T | null): T | null {
  return closeButton ?? panel;
}

export function IndicatorSettingsDialog({ indicator, allIndicators = [], sourceBars = [], scaleMode, scaleValuesShown = true, onSave, onRemove, onClose, onPreview, embedded = false, closeRequestRef }: IndicatorSettingsDialogProps) {
  const [draft, setDraft] = useState<OverlayIndicator>(() => createDraft(indicator));
  const [activeTab, setActiveTab] = useState<IndicatorSettingsTab>('inputs');
  const [numericTextOverrides, setNumericTextOverrides] = useState<Record<string, string>>({});
  const [discardRequested, setDiscardRequested] = useState(false);
  const [templateName, setTemplateName] = useState<string | null>(null);
  const [message, setMessage] = useState<string>('');
  const originalDraftRef = useRef<OverlayIndicator>(createDraft(indicator));
  const afterCloseRef = useRef<(() => void) | undefined>(undefined);
  const dialogRef = useRef<HTMLDivElement>(null);
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const keepEditingButtonRef = useRef<HTMLButtonElement>(null);
  const inputFields = indicatorInputFields(draft.kind);
  const numericFields = inputFields.flatMap((field) => field.kind === 'number' && field.key
    ? [{ key: field.key, label: field.label, step: field.step, min: field.min, max: field.max }]
    : []);
  const numericErrors = getIndicatorNumericInputErrors(draft, numericFields, numericTextOverrides);
  const hasInvalidNumericInputs = Object.keys(numericErrors).length > 0;

  const updateNumericInput = (field: IndicatorFieldDefinition & { key: string }, text: string) => {
    const error = validateIndicatorNumericInput(draft.kind, field, text);
    if (error) {
      setNumericTextOverrides((previous) => ({ ...previous, [field.key]: text }));
      return;
    }
    setNumericTextOverrides((previous) => {
      const remaining = { ...previous };
      delete remaining[field.key];
      return remaining;
    });
    setDraft((state) => withIndicatorValue(state, field.key, Number(text)));
  };

  const { position, handlePointerDown, isDragging, resetPosition } = useDraggableFloatingWindow({
    storageKey: SETTINGS_DIALOG_POS_KEY,
    width: COMPACT_SETTINGS_WIDTH,
    height: 320,
  });

  useEffect(() => {
    const opener = document.activeElement;
    closeButtonRef.current?.focus();
    return () => {
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus();
    };
  }, []);

  useEffect(() => {
    if (discardRequested) keepEditingButtonRef.current?.focus();
  }, [discardRequested]);

  // Reset draft when a different indicator is opened while this component stays mounted
  useEffect(() => {
    originalDraftRef.current = createDraft(indicator);
    setDraft(createDraft(indicator));
    setActiveTab('inputs');
    setNumericTextOverrides({});
    setDiscardRequested(false);
    setTemplateName(null);
    setMessage('');
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [indicator.id]);

  // The legend's eye can hide or show the indicator while its settings are open.
  useEffect(() => {
    const follow = (state: OverlayIndicator): OverlayIndicator =>
      state.id === indicator.id && state.visible !== indicator.visible ? ({ ...state, visible: indicator.visible } as OverlayIndicator) : state;
    originalDraftRef.current = follow(originalDraftRef.current);
    setDraft(follow);
  }, [indicator.id, indicator.visible]);

  const hasUnsavedChanges = hasUnsavedIndicatorSettingsChanges(originalDraftRef.current, draft, numericTextOverrides);

  // The chart follows each change, at most once per picture. Nothing is saved before OK.
  const onPreviewRef = useRef(onPreview);
  onPreviewRef.current = onPreview;
  useEffect(() => {
    if (draft.id !== indicator.id) return undefined;
    const frame = requestAnimationFrame(() => onPreviewRef.current?.(hasUnsavedChanges ? draft : null));
    return () => cancelAnimationFrame(frame);
  }, [draft, hasUnsavedChanges, indicator.id]);
  useEffect(() => () => onPreviewRef.current?.(null), []);

  const closeNow = () => {
    const afterClose = afterCloseRef.current;
    afterCloseRef.current = undefined;
    onClose();
    afterClose?.();
  };
  const requestClose = (afterClose?: () => void) => {
    afterCloseRef.current = typeof afterClose === 'function' ? afterClose : undefined;
    if (hasUnsavedChanges) {
      setDiscardRequested(true);
      return;
    }
    closeNow();
  };
  if (closeRequestRef) closeRequestRef.current = requestClose;
  const keepEditing = () => {
    afterCloseRef.current = undefined;
    setDiscardRequested(false);
    keepEditingFocusTarget<HTMLElement>(closeButtonRef.current, dialogRef.current)?.focus();
  };

  const handleDialogKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      if (templateName !== null) {
        setTemplateName(null);
      } else if (discardRequested) {
        keepEditing();
      } else {
        requestClose();
      }
      return;
    }
    // PW2: a window does not trap Tab.
    if (event.key !== 'Tab' || !dialogRef.current || embedded) return;
    const focusable = Array.from(dialogRef.current.querySelectorAll<HTMLElement>(
      'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled])',
    ));
    if (focusable.length === 0) {
      event.preventDefault();
      dialogRef.current.focus();
      return;
    }
    const next = getModalTabWrapTarget(focusable, document.activeElement as HTMLElement | null, event.shiftKey);
    if (next) {
      event.preventDefault();
      next.focus();
    }
  };

  const handleSave = () => {
    if (hasInvalidNumericInputs) {
      setActiveTab('inputs');
      return;
    }
    // PATTERN edits belong to this chart only; global legacy defaults remain untouched.
    onSave(draft);
  };

  const useSettings = (next: OverlayIndicator, note: string) => {
    setNumericTextOverrides({});
    setDraft(withDrawnPatternIds(next));
    setMessage(note);
  };
  const keep = (kept: boolean, note: string) => setMessage(kept ? note : 'This PC did not keep it.');
  const chooseDefaultsAction = (action: string) => {
    const freshIndicator = freshIndicatorOf(draft);
    if (action === 'reset' && freshIndicator) useSettings(withKeptSettings(draft, freshIndicator, {}), 'Reset');
    else if (action === 'use-default' && freshIndicator) useSettings(withKeptSettings(draft, freshIndicator, withIndicatorDefault(freshIndicator) as unknown as Record<string, unknown>), 'My default');
    else if (action === 'save-default') keep(saveIndicatorDefault(draft), 'Saved for new ones');
    else if (action === 'forget-default') keep(forgetIndicatorDefault(draft.kind), 'Default removed');
    else if (action === 'save-template') { setMessage(''); setTemplateName(''); }
    else if (action === 'remove') onRemove(draft.id);
    else if (action.startsWith('use:')) {
      const template = indicatorTemplates(draft.kind).find((item) => item.id === action.slice(4));
      if (template && freshIndicator) useSettings(withKeptSettings(draft, freshIndicator, template.settings), template.name);
    } else if (action.startsWith('delete:')) keep(deleteIndicatorTemplate(action.slice(7)), 'Template deleted');
  };
  const saveTemplate = () => {
    if (!templateName?.trim()) return;
    keep(saveIndicatorTemplate(templateName, draft), 'Template saved');
    setTemplateName(null);
  };

  const tabs = settingsTabsOf(draft);
  const shownTab = tabs.some((tab) => tab.id === activeTab) ? activeTab : tabs[0].id;

  const header = (
        <div
          style={dialogHeaderStyle}
          onPointerDown={handlePointerDown}
          title="Click and drag to move window anywhere over chart"
        >
          <strong id="indicator-settings-title" style={dialogTitleStyle}>
            {getIndicatorCatalogItemByKind(draft.kind)?.label ?? draft.kind}
          </strong>
          <div style={{ display: 'flex', alignItems: 'center', gap: 2 }} onPointerDown={(e) => e.stopPropagation()}>
            <button type="button" style={headerButtonStyle} onClick={resetPosition} title="Reset window position to center" aria-label="Center">
              ⤢
            </button>
            <button type="button" ref={closeButtonRef} style={headerButtonStyle} onClick={() => requestClose()} title="Close (Escape)" aria-label="Close">
              ✕
            </button>
          </div>
        </div>
  );

  const content = (
    <>
      <SettingsTabs tabs={tabs} active={shownTab} onChange={setActiveTab} label="Indicator settings" />
      <div style={compactScrollStyle}>
        {shownTab === 'inputs' ? (
          <InputsPanel
            fields={inputFields}
            draft={draft}
            setDraft={setDraft}
            allIndicators={allIndicators}
            sourceBars={sourceBars}
            numericTextOverrides={numericTextOverrides}
            numericErrors={numericErrors}
            onNumericInputChange={updateNumericInput}
          />
        ) : shownTab === 'style' ? (
          <StylePanel draft={draft} setDraft={setDraft} />
        ) : shownTab === 'levels' ? (
          <LevelsPanel draft={draft} setDraft={setDraft} />
        ) : (
          <ShowPanel draft={draft} setDraft={setDraft} scaleMode={scaleMode} scaleValuesShown={scaleValuesShown} />
        )}
      </div>
      {discardRequested ? (
        <div style={{ ...compactFooterStyle, flexWrap: 'wrap' }}>
          <span id="indicator-settings-discard-warning" role="alert" style={{ flex: '1 1 100%', color: 'var(--text)' }}>
            Discard unsaved indicator changes?
          </span>
          <button ref={keepEditingButtonRef} type="button" style={compactButtonStyle} onClick={keepEditing}>
            Keep editing
          </button>
          <button type="button" style={compactButtonStyle} onClick={closeNow}>
            Discard changes
          </button>
        </div>
      ) : templateName !== null ? (
        <form
          style={compactFooterStyle}
          onSubmit={(event) => {
            event.preventDefault();
            saveTemplate();
          }}
        >
          <input
            autoFocus
            type="text"
            value={templateName}
            maxLength={40}
            placeholder="Name of the template"
            aria-label="Name of the template"
            onChange={(event) => setTemplateName(event.target.value)}
            style={{ ...compactInputStyle, flex: 1 }}
          />
          <button type="button" style={compactButtonStyle} onClick={() => setTemplateName(null)}>Back</button>
          <button type="submit" style={compactPrimaryButtonStyle} disabled={!templateName.trim()}>Keep</button>
        </form>
      ) : (
        <div style={compactFooterStyle}>
          <DefaultsMenu kind={draft.kind} onChoose={chooseDefaultsAction} canReset={freshIndicatorOf(draft) !== null} />
          <span aria-live="polite" style={footerMessageStyle}>
            {hasInvalidNumericInputs ? <span role="alert" style={{ color: 'var(--danger)' }} title="Correct invalid numeric inputs before saving.">Check the inputs</span> : message}
          </span>
          <button type="button" style={compactButtonStyle} onClick={closeNow} title="Close and put the chart back">
            Cancel
          </button>
          <button type="button" style={{ ...compactPrimaryButtonStyle, opacity: hasInvalidNumericInputs ? 0.5 : 1 }} onClick={handleSave} disabled={hasInvalidNumericInputs}>
            OK
          </button>
        </div>
      )}
    </>
  );

  if (embedded) {
    return (
      <div
        ref={dialogRef}
        className="floating-indicator-settings-dialog"
        aria-describedby={discardRequested ? "indicator-settings-discard-warning" : undefined}
        tabIndex={-1}
        onKeyDown={handleDialogKeyDown}
        style={embeddedPanelStyle}
      >
        <DialogShell scroll={false} bodyStyle={shellBodyStyle}>{content}</DialogShell>
      </div>
    );
  }

  return (
    <>
      <div style={clearBackdropStyle} onMouseDown={() => requestClose()} aria-hidden="true" />
      <div
        ref={dialogRef}
        className="floating-indicator-settings-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="indicator-settings-title"
        aria-describedby={discardRequested ? "indicator-settings-discard-warning" : undefined}
        tabIndex={-1}
        onKeyDown={handleDialogKeyDown}
        style={{
          ...dialogPanelStyle,
          left: position.x,
          top: position.y,
          cursor: isDragging ? 'grabbing' : 'default',
        }}
        onMouseDown={(event) => event.stopPropagation()}
      >
        {header}
        {content}
      </div>
    </>
  );
}

/** A new indicator of the same kind, for Reset. Null for one that has no factory settings here. */
function freshIndicatorOf(indicator: OverlayIndicator): OverlayIndicator | null {
  return getIndicatorCatalogItemByKind(indicator.kind) ? (createIndicatorFromKind(indicator.kind) as OverlayIndicator) : null;
}

/** Only the tabs that have something in them. */
function settingsTabsOf(indicator: OverlayIndicator): Array<{ id: IndicatorSettingsTab; label: string }> {
  return [
    ...(indicatorInputFields(indicator.kind).length > 0 || hasDrawnValues(indicator) ? [{ id: 'inputs' as const, label: 'Inputs' }] : []),
    { id: 'style' as const, label: 'Style' },
    ...(indicator.placement === 'pane' ? [{ id: 'levels' as const, label: 'Levels' }] : []),
    { id: 'show' as const, label: 'Show' },
  ];
}

/** False for marks on candles, which have no line that could be moved or read. */
function hasDrawnValues(indicator: OverlayIndicator): boolean {
  return indicatorPlotRowsWithSmoothing(indicator).some((row) => row.type !== 'markers');
}

function DefaultsMenu({ kind, onChoose, canReset }: { kind: string; onChoose: (action: string) => void; canReset: boolean }) {
  const templates = indicatorTemplates(kind);
  const hasDefault = hasIndicatorDefault(kind);
  return (
    <select value="" aria-label="Defaults and templates" title="Defaults and templates" onChange={(event) => onChoose(event.target.value)} style={{ ...compactSelectStyle, width: 84 }}>
      <option value="" disabled hidden>Defaults</option>
      {canReset ? <option value="reset">Reset to default</option> : null}
      {hasDefault && canReset ? <option value="use-default">Use my default</option> : null}
      <option value="save-default">Save as my default</option>
      {hasDefault ? <option value="forget-default">Remove my default</option> : null}
      <option value="save-template">Save as template…</option>
      {templates.length > 0 ? (
        <optgroup label="Use a template">
          {templates.map((template) => <option key={template.id} value={`use:${template.id}`}>{template.name}</option>)}
        </optgroup>
      ) : null}
      {templates.length > 0 ? (
        <optgroup label="Delete a template">
          {templates.map((template) => <option key={template.id} value={`delete:${template.id}`}>{template.name}</option>)}
        </optgroup>
      ) : null}
      <optgroup label="This indicator">
        <option value="remove">Remove from the chart</option>
      </optgroup>
    </select>
  );
}

/** A name that leaves room for its field in one of the two columns. */
const SHORT_LABEL_LENGTH = 14;

function InputsPanel({ fields, draft, setDraft, allIndicators, sourceBars, numericTextOverrides, numericErrors, onNumericInputChange }: {
  fields: IndicatorFieldDefinition[];
  draft: OverlayIndicator;
  setDraft: SetDraft;
  allIndicators: OverlayIndicator[];
  sourceBars: OHLCBar[];
  numericTextOverrides: Readonly<Record<string, string>>;
  numericErrors: Readonly<Record<string, string>>;
  onNumericInputChange: (field: IndicatorFieldDefinition & { key: string }, text: string) => void;
}) {
  const smoothing = draft.presentation?.smoothing;
  const hasPatterns = fields.some((field) => field.kind === 'patterns');
  return (
    <div style={compactPanelStyle}>
      {hasPatterns ? <PatternField draft={draft} setDraft={setDraft} /> : null}
      <div style={compactInputGridStyle}>
        {fields.map((field) => {
          if (!field.key || field.kind === 'patterns') return null;
          const key = field.key;
          const value = readIndicatorValue(draft, key);
          if (field.kind === 'source') {
            return (
              <SourceField
                key={field.id}
                value={String(value ?? 'close')}
                sourceIndicatorId={draft.sourceIndicatorId}
                sourcePlotKey={draft.sourcePlotKey}
                allIndicators={allIndicators}
                sourceBars={sourceBars}
                currentIndicator={draft}
                onChange={(source, sourceIndicatorId, sourcePlotKey) => {
                  setDraft((prev) => ({
                    ...prev,
                    source: source as import('@/engine/types').IndicatorSource,
                    sourceIndicatorId,
                    sourcePlotKey,
                  } as OverlayIndicator));
                }}
              />
            );
          }
          if (field.kind === 'choice') {
            return (
              <InputCell key={field.id} label={field.label} wide={false}>
                {({ fieldId }) => (
                  <select id={fieldId} value={String(value ?? field.defaultValue)} style={{ ...compactSelectStyle, width: 72 }} onChange={(event) => {
                    const chosen = event.target.value;
                    setDraft((state) => withIndicatorValue(state, key, chosen));
                  }}>
                    {field.options?.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
                  </select>
                )}
              </InputCell>
            );
          }
          if (field.kind === 'date') {
            return (
              <InputCell key={field.id} label={field.label} wide fieldGrows>
                {({ fieldId }) => (
                  <>
                    <input
                      id={fieldId}
                      type="date"
                      value={typeof value === 'string' ? value.slice(0, 10) : ''}
                      onChange={(event) => {
                        const date = event.target.value;
                        setDraft((state) => withIndicatorValue(state, key, date === '' ? undefined : date));
                      }}
                      style={{ ...inputStyle, width: 124 }}
                    />
                    <span style={{ color: 'var(--text-dim)' }}>{value ? '' : 'the first bar loaded'}</span>
                  </>
                )}
              </InputCell>
            );
          }
          if (field.kind === 'toggle') {
            return (
              <TickName
                key={field.id}
                checked={Boolean(value ?? field.defaultValue)}
                label={field.label}
                onChange={(checked) => setDraft((state) => withIndicatorValue(state, key, checked))}
              />
            );
          }
          return (
            <NumberField
              key={field.id}
              label={field.label}
              value={Object.prototype.hasOwnProperty.call(numericTextOverrides, key)
                ? numericTextOverrides[key]
                : (Number.isFinite(value) ? Number(value) : (value === undefined && draft.kind === 'LSMA' && key === 'offset' ? 0 : ''))}
              step={field.step}
              min={field.min}
              max={field.max}
              error={numericErrors[key]}
              onChange={(text) => onNumericInputChange({ ...field, key }, text)}
            />
          );
        })}
      </div>
      {canSmoothIndicator(draft) ? (
        <SettingsRow label="Smoothing" title="An average drawn with the line">
          <CompactSelect<IndicatorSmoothingType | 'none'>
            value={smoothing?.type ?? 'none'}
            label="Smoothing"
            width={72}
            options={[{ value: 'none', label: 'None' }, { value: 'SMA', label: 'SMA' }, { value: 'EMA', label: 'EMA' }, { value: 'WMA', label: 'WMA' }]}
            onChange={(type) => setDraft((state) => withPresentationPatch(state, {
              smoothing: type === 'none' ? undefined : { type, length: state.presentation?.smoothing?.length ?? 9 },
            }))}
          />
          {smoothing ? (
            <WholeNumberInput
              value={smoothing.length}
              min={1}
              max={1000}
              label="Smoothing length"
              onChange={(length) => setDraft((state) => withPresentationPatch(state, {
                smoothing: { type: state.presentation?.smoothing?.type ?? 'SMA', length },
              }))}
            />
          ) : null}
        </SettingsRow>
      ) : null}
      {hasDrawnValues(draft) ? (
        <SettingsRow label="Shift" title="Moves the drawn lines to the right, or to the left below 0">
          <WholeNumberInput
            value={draft.presentation?.shift ?? 0}
            min={-MAX_INDICATOR_SHIFT}
            max={MAX_INDICATOR_SHIFT}
            label="Shift in bars"
            onChange={(shift) => setDraft((state) => withPresentationPatch(state, { shift: shift === 0 ? undefined : shift }))}
          />
          <span style={{ color: 'var(--text-dim)' }}>bars</span>
        </SettingsRow>
      ) : null}
    </div>
  );
}

function StylePanel({ draft, setDraft }: { draft: OverlayIndicator; setDraft: SetDraft }) {
  const rows = indicatorPlotRowsWithSmoothing(draft);
  const levelFill = draft.presentation?.levelFill;
  const canFillLevels = shownIndicatorLevels(draft).filter((level) => level.visible !== false).length > 1;
  const levelFillColor = levelFill?.color ?? (rows[0] ? parseColor(plotColorOf(draft, rows[0])).hex : DEFAULT_LEVEL_COLOR);
  return (
    <div style={compactPanelStyle}>
      {rows.map((row) => <PlotRow key={row.id} row={row} draft={draft} setDraft={setDraft} />)}
      {canFillLevels ? (
        <div style={compactLineStyle}>
          <TickName
            checked={levelFill?.visible === true}
            label="Fill between levels"
            onChange={(visible) => setDraft((state) => withPresentationPatch(state, {
              levelFill: visible ? { ...state.presentation?.levelFill, visible } : undefined,
            }))}
          />
          {levelFill?.visible ? (
            <>
              <ColorSwatch
                value={levelFillColor}
                allowAlpha={false}
                label="Color of the fill between levels"
                onChange={(color) => setDraft((state) => withPresentationPatch(state, { levelFill: { ...state.presentation?.levelFill, visible: true, color } }))}
              />
              <OpacityInput
                value={levelFill.opacity ?? DEFAULT_LEVEL_FILL_OPACITY}
                label="Opacity of the fill between levels"
                onChange={(opacity) => setDraft((state) => withPresentationPatch(state, { levelFill: { ...state.presentation?.levelFill, visible: true, opacity } }))}
              />
            </>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

/** One drawn part of the indicator in one line: shown or not, its colors, width, line style and plot type. */
function PlotRow({ row, draft, setDraft }: { row: IndicatorPlotRow; draft: OverlayIndicator; setDraft: SetDraft }) {
  const settings = plotSettingsOf(draft, row);
  const set = (patch: Parameters<typeof withPlotSettings>[2]) => setDraft((state) => withPlotSettings(state, row, patch));
  const swatches = row.colors.map((color) => (
    <ColorSwatch
      key={color.id}
      value={shownPlotColor(draft, row, color)}
      allowAlpha={row.type !== 'band'}
      label={row.colors.length > 1 ? `${row.label}: ${color.label}` : `${row.label} color`}
      onChange={(value) => setDraft((state) => withPlotColor(state, row, color, value))}
    />
  ));
  const manyColors = row.colors.length > 4;
  return (
    <>
      <div style={compactLineStyle}>
        <TickName checked={isPlotRowShown(draft, row)} label={row.label} onChange={(visible) => set({ visible })} />
        {manyColors ? null : swatches}
        {row.type === 'line' || row.type === 'points' ? (
          <LineWidthSelect
            value={settings?.lineWidth ?? row.lineWidth ?? 1.5}
            label={row.type === 'points' ? `${row.label} size` : `${row.label} width`}
            onChange={(lineWidth) => set({ lineWidth })}
          />
        ) : null}
        {row.type === 'line' ? (
          <>
            <LineStyleSelect value={settings?.lineStyle ?? row.lineStyle ?? 'solid'} label={`${row.label} line style`} onChange={(lineStyle) => set({ lineStyle })} />
            <PlotStyleSelect value={settings?.plotStyle ?? row.plotStyle ?? 'line'} label={`${row.label} plot type`} onChange={(plotStyle) => set({ plotStyle })} />
          </>
        ) : null}
        {row.type === 'band' ? (
          <OpacityInput
            value={bandFillOpacity(settings, plotColorOf(draft, row))}
            label={`${row.label} opacity`}
            onChange={(fillOpacity) => set({ fillOpacity })}
          />
        ) : null}
      </div>
      {manyColors ? <div style={{ ...compactLineStyle, flexWrap: 'wrap', paddingLeft: 20 }}>{swatches}</div> : null}
    </>
  );
}

function LevelsPanel({ draft, setDraft }: { draft: OverlayIndicator; setDraft: SetDraft }) {
  const levels = shownIndicatorLevels(draft);
  // The lines keep their places while a value is typed, and are sorted when the panel opens again.
  const [order, setOrder] = useState(() => levels.map((level) => level.id));
  const placed = [...levels].sort((a, b) => {
    const placeOf = (id: string) => (order.includes(id) ? order.indexOf(id) : order.length);
    return placeOf(a.id) - placeOf(b.id);
  });
  const set = (id: string, patch: Parameters<typeof withLevelSettings>[2]) => setDraft((state) => withLevelSettings(state, id, patch));
  return (
    <div style={compactPanelStyle}>
      {placed.length === 0 ? <SettingsNote>No level is drawn.</SettingsNote> : null}
      {placed.map((level) => {
        const name = level.label || 'Level';
        return (
          <div key={level.id} style={compactLineStyle}>
            <TickName checked={level.visible !== false} label={name} onChange={(visible) => set(level.id, { visible })} />
            <LevelValueInput value={level.value} label={`${name} value`} onChange={(value) => set(level.id, { value })} />
            <ColorSwatch value={level.color ?? DEFAULT_LEVEL_COLOR} label={`${name} color`} onChange={(color) => set(level.id, { color })} />
            <LineWidthSelect value={level.lineWidth ?? 1} label={`${name} width`} widths={[1, 2, 3, 4]} onChange={(lineWidth) => set(level.id, { lineWidth })} />
            <LineStyleSelect value={level.lineStyle ?? 'dashed'} label={`${name} line style`} onChange={(lineStyle) => set(level.id, { lineStyle })} />
            <button type="button" style={{ ...compactButtonStyle, padding: 0, width: 22, minWidth: 22 }} aria-label={`Remove level ${level.value}`} title="Remove" onClick={() => setDraft((state) => withoutLevel(state, level.id))}>
              ✕
            </button>
          </div>
        );
      })}
      <div style={{ display: 'flex', gap: 6 }}>
        <button
          type="button"
          style={compactButtonStyle}
          onClick={() => {
            setOrder(placed.map((level) => level.id));
            setDraft(withAddedLevel);
          }}
        >
          + Add level
        </button>
      </div>
    </div>
  );
}

const DECIMAL_OPTIONS = [
  { value: 'auto', label: 'Auto' },
  ...['0', '1', '2', '3', '4', '5'].map((value) => ({ value, label: value })),
];

function ShowPanel({ draft, setDraft, scaleMode, scaleValuesShown }: {
  draft: OverlayIndicator;
  setDraft: SetDraft;
  scaleMode?: IndicatorPaneScaleStatus;
  scaleValuesShown: boolean;
}) {
  const presentation = draft.presentation;
  const readable = hasDrawnValues(draft);
  return (
    <div style={compactPanelStyle}>
      <SettingsRow label="On the chart">
        <TickName
          grow={false}
          checked={draft.visible !== false}
          label="Visible"
          onChange={(visible) => setDraft((state) => ({ ...state, visible } as OverlayIndicator))}
        />
      </SettingsRow>
      {readable ? (
        <SettingsRow label="Price scale">
          <TickName
            grow={false}
            checked={scaleValuesShown && presentation?.scaleValue !== false}
            disabled={!scaleValuesShown}
            label={scaleValuesShown ? 'Last value' : 'Last value (off for all in Chart Settings)'}
            onChange={(shown) => setDraft((state) => withPresentationPatch(state, { scaleValue: shown ? undefined : false }))}
          />
        </SettingsRow>
      ) : null}
      <SettingsRow label="Legend">
        <TickName grow={false} checked={presentation?.legendName !== false} label="Name" onChange={(shown) => setDraft((state) => withPresentationPatch(state, { legendName: shown ? undefined : false }))} />
        <TickName grow={false} checked={presentation?.legendInputs !== false} label="Inputs" onChange={(shown) => setDraft((state) => withPresentationPatch(state, { legendInputs: shown ? undefined : false }))} />
        {readable ? (
          <label style={{ display: 'flex', alignItems: 'center', gap: 6, marginLeft: 'auto', color: 'var(--text-dim)' }}>
            <span>Decimals</span>
            <CompactSelect
              value={presentation?.decimals === undefined ? 'auto' : String(presentation.decimals)}
              label="Decimals"
              width={56}
              options={DECIMAL_OPTIONS}
              onChange={(value) => setDraft((state) => withPresentationPatch(state, { decimals: value === 'auto' ? undefined : Number(value) }))}
            />
          </label>
        ) : null}
      </SettingsRow>
      <SettingsRow label="Scale" title="Drag the scale of the chart to set it by hand. Use Fit to return to automatic scaling.">
        <strong style={{ fontWeight: 500 }}>{scaleMode === 'manual' ? 'Manual override' : scaleMode === 'automatic' ? 'Automatic' : 'Unavailable'}</strong>
      </SettingsRow>
      <SettingsRow label="Time frames" alignTop>
        <ToggleChips
          items={INDICATOR_TIMEFRAME_GROUPS}
          label="Time frames that show this indicator"
          isOn={(group) => presentation?.timeframes?.[group] !== false}
          onToggle={(group, shown) => setDraft((state) => withTimeframeShown(state, group, shown))}
        />
      </SettingsRow>
    </div>
  );
}

function readIndicatorValue(indicator: OverlayIndicator, key: string): unknown {
  return (indicator as unknown as Record<string, unknown>)[key];
}

const PATTERN_FIELD_CATEGORIES: { id: 'single' | 'double' | 'multi'; label: string }[] = [
  { id: 'single', label: 'Single-Candle Patterns' },
  { id: 'double', label: 'Two-Candle Patterns' },
  { id: 'multi', label: 'Multi-Candle Patterns' },
];

function PatternField({
  draft,
  setDraft,
}: {
  draft: OverlayIndicator;
  setDraft: SetDraft;
}) {
  const [direction, setDirection] = useState<PatternDirectionFilter>('all');
  const selectedPatterns =
    'patterns' in draft && Array.isArray(draft.patterns) ? draft.patterns : [];
  const shownPatterns = patternsForDirection(direction);

  const updatePatterns = (change: (current: string[]) => string[]) => {
    setDraft((state) => {
      const current = 'patterns' in state && Array.isArray(state.patterns) ? state.patterns : [];
      return { ...state, patterns: change(current) } as OverlayIndicator;
    });
  };

  return (
    <div>
      <div style={patternFilterRowStyle}>
        <div role="group" aria-label="Show patterns by direction" style={{ display: 'flex', gap: 4 }}>
          {PATTERN_DIRECTION_FILTERS.map((filter) => (
            <button
              key={filter.id}
              type="button"
              aria-pressed={direction === filter.id}
              onClick={() => setDirection(filter.id)}
              style={direction === filter.id ? activePatternFilterStyle : patternFilterStyle}
            >
              {filter.label}
            </button>
          ))}
        </div>
        <button
          type="button"
          onClick={() => updatePatterns(() => defaultPatternIds())}
          title="Tick the patterns a new indicator starts with, and clear the others"
          style={patternLinkButtonStyle}
        >
          Use defaults
        </button>
      </div>
      <div role="status" style={patternSummaryStyle}>
        {selectedPatterns.length === 0
          ? 'No pattern is ticked, so none is drawn.'
          : `${selectedPatterns.length} of ${SUPPORTED_PATTERNS.length} patterns are drawn.`}
      </div>
      <div style={patternListStyle}>
        {PATTERN_FIELD_CATEGORIES.map((cat) => {
          const catPatterns = shownPatterns.filter((p) => p.category === cat.id);
          if (catPatterns.length === 0) return null;
          const selectedCount = catPatterns.filter((p) => selectedPatterns.includes(p.id)).length;
          const allSelected = selectedCount === catPatterns.length;

          return (
            <div key={cat.id} style={{ marginBottom: 10 }}>
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  padding: '4px 0',
                  borderBottom: '1px solid var(--border2)',
                  marginBottom: 6,
                  fontWeight: 700,
                  fontSize: 11,
                  color: 'var(--text)',
                }}
              >
                <span>
                  {cat.label} ({selectedCount}/{catPatterns.length})
                </span>
                <button
                  type="button"
                  onClick={() => updatePatterns((current) => setPatternsTicked(current, catPatterns.map((p) => p.id), !allSelected))}
                  style={patternLinkButtonStyle}
                >
                  {allSelected ? 'Clear' : 'Select All'}
                </button>
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 4 }}>
                {catPatterns.map((pattern) => (
                  <label key={pattern.id} style={patternItemStyle}>
                    <input
                      type="checkbox"
                      checked={selectedPatterns.includes(pattern.id)}
                      onChange={(event) => {
                        const ticked = event.target.checked;
                        updatePatterns((current) => setPatternsTicked(current, [pattern.id], ticked));
                      }}
                    />
                    <span title={pattern.tooltip}>{pattern.label}</span>
                  </label>
                ))}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function NumberField({
  label,
  value,
  step = '1',
  min,
  max,
  error,
  onChange,
}: {
  label: string;
  value: number | string;
  error?: string;
  step?: string;
  min?: number;
  max?: number;
  onChange: (value: string) => void;
}) {
  return (
    <InputCell label={label} wide={label.length > SHORT_LABEL_LENGTH} error={error}>
      {({ fieldId, errorId }) => (
        <input
          id={fieldId}
          type="number"
          value={value}
          step={step}
          min={min}
          max={max}
          aria-invalid={Boolean(error)}
          aria-describedby={errorId}
          onChange={(event) => onChange(event.target.value)}
          style={inputStyle}
        />
      )}
    </InputCell>
  );
}

/** Keeps what is typed, also while it is not a number yet, and passes on the good values. */
function WholeNumberInput({ value, onChange, label, min, max }: { value: number; onChange: (value: number) => void; label: string; min: number; max: number }) {
  return <TypedNumberInput value={value} onChange={onChange} label={label} step={1} accept={(next) => Number.isInteger(next) && next >= min && next <= max} />;
}

function LevelValueInput({ value, onChange, label }: { value: number; onChange: (value: number) => void; label: string }) {
  return <TypedNumberInput value={value} onChange={onChange} label={label} step="any" accept={() => true} width={54} />;
}

function TypedNumberInput({ value, onChange, label, step, accept, width }: {
  value: number;
  onChange: (value: number) => void;
  label: string;
  step: number | 'any';
  accept: (value: number) => boolean;
  width?: number;
}) {
  const [text, setText] = useState<string | null>(null);
  return (
    <input
      type="number"
      step={step}
      value={text ?? value}
      aria-label={label}
      title={label}
      onChange={(event) => {
        const typed = event.target.value;
        const next = Number(typed);
        if (typed.trim() !== '' && Number.isFinite(next) && accept(next)) {
          setText(typed);
          onChange(next);
        } else {
          setText(typed);
        }
      }}
      onBlur={() => setText(null)}
      style={width ? { ...inputStyle, width } : inputStyle}
    />
  );
}

const SOURCE_OPTIONS = [
  { value: 'close', label: 'Close' },
  { value: 'open', label: 'Open' },
  { value: 'high', label: 'High' },
  { value: 'low', label: 'Low' },
  { value: 'hl2', label: 'HL/2' },
  { value: 'hlc3', label: 'HLC/3' },
  { value: 'ohlc4', label: 'OHLC/4' },
];

function SourceField({
  value,
  sourceIndicatorId,
  sourcePlotKey,
  allIndicators,
  sourceBars,
  currentIndicator,
  onChange,
}: {
  value: string | undefined;
  sourceIndicatorId?: string;
  sourcePlotKey?: string;
  allIndicators: OverlayIndicator[];
  sourceBars: OHLCBar[];
  currentIndicator: OverlayIndicator;
  onChange: (source: string, sourceIndicatorId?: string, sourcePlotKey?: string) => void;
}) {
  const choices = useMemo(
    () => getEligibleStudySourceChoices(sourceBars, allIndicators, currentIndicator),
    [allIndicators, currentIndicator.id, currentIndicator.kind, sourceBars],
  );
  const chosen = sourceIndicatorId
    ? choices.find((option) =>
        option.indicatorId === sourceIndicatorId &&
        (sourcePlotKey ? option.plotKey === sourcePlotKey : true))
    : undefined;
  const unavailableValue = sourceIndicatorId
    ? studySourceOptionValue(sourceIndicatorId, sourcePlotKey ?? '')
    : '';
  const currentVal = sourceIndicatorId
    ? (chosen?.value ?? unavailableValue)
    : (value ?? 'close');

  return (
    <InputCell label="Source" wide fieldGrows>
      {({ fieldId }) => <select
        id={fieldId}
        value={currentVal}
        onChange={(event) => {
          const selected = event.target.value;
          const choice = choices.find((option) => option.value === selected);
          if (choice) {
            onChange('close', choice.indicatorId, choice.plotKey);
            return;
          }
          if (SOURCE_OPTIONS.some((option) => option.value === selected)) {
            onChange(selected, undefined, undefined);
          }
        }}
        style={selectFieldStyle}
      >
        <optgroup label="Price Data">
          {SOURCE_OPTIONS.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </optgroup>
        {sourceIndicatorId && !chosen ? (
          <option value={unavailableValue} disabled>
            Unavailable saved study source — choose another source
          </option>
        ) : null}
        {choices.length > 0 ? (
          <optgroup label="Active Indicators (Study-as-Source)">
            {choices.map((choice) => (
              <option key={choice.value} value={choice.value}>
                {choice.label}
              </option>
            ))}
          </optgroup>
        ) : null}
      </select>}
    </InputCell>
  );
}

/** A copy to edit. A pattern list gets the names the tick boxes use, so opening it is not an edit. */
function createDraft(indicator: OverlayIndicator): OverlayIndicator {
  return withDrawnPatternIds(cloneIndicator(indicator));
}

function cloneIndicator(indicator: OverlayIndicator): OverlayIndicator {
  return JSON.parse(JSON.stringify(indicator)) as OverlayIndicator;
}

// PW2: inside the FloatingWindow, which is as tall as this panel.
const embeddedPanelStyle: React.CSSProperties = {
  minHeight: 0,
  display: 'flex',
  flexDirection: 'column',
  background: 'var(--bg2)',
  overflow: 'hidden',
};

const shellBodyStyle: React.CSSProperties = { padding: 0, display: 'flex', flexDirection: 'column', gap: 0 };

const footerMessageStyle: React.CSSProperties = {
  flex: 1,
  minWidth: 0,
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
  color: 'var(--text-dim)',
  fontSize: 11,
};

const clearBackdropStyle: React.CSSProperties = {
  position: 'fixed',
  inset: 0,
  background: 'transparent',
  zIndex: 900,
};

const dialogPanelStyle: React.CSSProperties = {
  position: 'fixed',
  width: COMPACT_SETTINGS_WIDTH,
  border: '1px solid var(--border2)',
  borderRadius: 6,
  background: 'var(--bg2)',
  boxShadow: 'var(--shadow-lg)',
  overflow: 'hidden',
  zIndex: 910,
};

const dialogHeaderStyle: React.CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  height: 28,
  padding: '0 4px 0 10px',
  borderBottom: '1px solid var(--border)',
  background: 'var(--bg2)',
  cursor: 'grab',
  touchAction: 'none',
};

const dialogTitleStyle: React.CSSProperties = { fontSize: 12, fontWeight: 600, color: 'var(--text)', userSelect: 'none' };

const headerButtonStyle: React.CSSProperties = {
  width: 22,
  height: 22,
  border: 'none',
  borderRadius: 4,
  background: 'transparent',
  color: 'var(--text-dim)',
  cursor: 'pointer',
  fontSize: 12,
};

const inputStyle: React.CSSProperties = { ...compactInputStyle, width: 62, flex: 'none' };

const selectFieldStyle: React.CSSProperties = { ...compactSelectStyle, flex: '1 1 0' };

const patternFilterRowStyle: React.CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: 8,
};

const patternFilterStyle: React.CSSProperties = {
  background: 'var(--control-bg)',
  border: '1px solid var(--border2)',
  borderRadius: 4,
  color: 'var(--text)',
  fontSize: 11,
  cursor: 'pointer',
  padding: '3px 8px',
};

const activePatternFilterStyle: React.CSSProperties = {
  ...patternFilterStyle,
  borderColor: 'var(--accent)',
  color: 'var(--accent-text)',
  fontWeight: 700,
};

const patternLinkButtonStyle: React.CSSProperties = {
  background: 'transparent',
  border: 'none',
  color: 'var(--accent-text)',
  fontSize: 10,
  cursor: 'pointer',
  padding: '2px 4px',
  textDecoration: 'underline',
};

const patternSummaryStyle: React.CSSProperties = {
  color: 'var(--text-dim)',
  fontSize: 11,
  margin: '6px 0',
};

const patternListStyle: React.CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 6,
  maxHeight: 220,
  overflowY: 'auto',
  padding: '6px 8px',
  background: 'var(--bg3)',
  border: '1px solid var(--border2)',
  borderRadius: 4,
};

const patternItemStyle: React.CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 8,
  cursor: 'pointer',
  fontSize: 11,
  color: 'var(--text)',
};
