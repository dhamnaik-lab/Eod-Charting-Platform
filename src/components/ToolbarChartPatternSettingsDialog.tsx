import { useRef, useState, type CSSProperties } from 'react';
import { useDialogFocus } from '@/features/app/useDialogFocus';
import { chartPatternScannerDefinitions } from '@/features/chartPatterns';
import { DEFAULT_TOOLBAR_CHART_PATTERN_IDS } from '@/features/chartPatterns/evaluation';
import {
  ALL_CHART_PATTERN_LIFECYCLE_STAGES,
  ALL_CHART_PATTERN_SCALES,
  CHART_PATTERN_SCALE_LABELS,
  CHART_PATTERN_STAGE_LABELS,
  DEFAULT_TOOLBAR_CHART_PATTERN_DRAWING_OPTIONS,
  DEFAULT_TOOLBAR_CHART_PATTERN_PREFERENCES,
  withToolbarPatternSet,
  type ToolbarChartPatternDrawingOptions,
  type ToolbarChartPatternLifecycleFilter,
  type ToolbarChartPatternPreferences,
  type ToolbarChartPatternSensitivity,
  type ToolbarChartPatternTargetDisplay,
  type ToolbarChartPatternViewMode,
} from '@/features/chartPatterns/toolbarPreferences';
import type { ChartPatternLifecycleStage, ChartPatternScale } from '@/features/chartPatterns/types';
import {
  BUILT_IN_PATTERN_SET_OPTIONS,
  createPatternSet,
  deletePatternSet,
  findSavedPatternSet,
  renamePatternSet,
  resolvePatternSetScannerIds,
  savePatternSetIds,
  validatePatternSetName,
  type PatternSetCatalogue,
  type PatternSetChange,
  type SavedPatternSet,
} from '@/features/scanner/patternSets';
import { updateSavedPatternSets } from '@/features/scanner/patternSetStore';

// P2: compact Chart Patterns settings. Same settings and storage as before; the rarely
// changed filters and the pattern list are folded away, and a pattern set (built-in or
// saved in the profile, shared with the Daily Scan) can be chosen, saved, renamed or deleted.

const CHART_PATTERN_IDS = chartPatternScannerDefinitions.map((definition) => definition.id);

/** The toolbar scans chart patterns only, so a set is reduced to its chart patterns. */
export const TOOLBAR_PATTERN_SET_CATALOGUE: PatternSetCatalogue = {
  chartPatternIds: CHART_PATTERN_IDS,
  availableScannerIds: new Set(CHART_PATTERN_IDS),
  chartPatternsOnly: true,
};

const DRAWING_OPTION_LABELS: ReadonlyArray<readonly [keyof ToolbarChartPatternDrawingOptions, string]> = [
  ['showBoundaries', 'Boundaries'],
  ['showLabels', 'Pattern names'],
  ['showBreakoutLevels', 'Breakout levels'],
  ['showNecklines', 'Necklines'],
  ['showInvalidationLevels', 'Invalidation levels'],
  ['showPivotPoints', 'Pivot points'],
];

/** How many status, size and drawing settings differ from the defaults. */
export function countChangedPatternFilters(preferences: ToolbarChartPatternPreferences): number {
  const stages = new Set(preferences.enabledStages ?? ALL_CHART_PATTERN_LIFECYCLE_STAGES);
  const scales = new Set(preferences.enabledScales);
  const drawing = preferences.drawingOptions ?? DEFAULT_TOOLBAR_CHART_PATTERN_DRAWING_OPTIONS;
  const defaults = DEFAULT_TOOLBAR_CHART_PATTERN_PREFERENCES;
  return (
    ALL_CHART_PATTERN_LIFECYCLE_STAGES.filter((stage) => stages.has(stage) !== defaults.enabledStages.includes(stage)).length +
    ALL_CHART_PATTERN_SCALES.filter((scale) => scales.has(scale) !== defaults.enabledScales.includes(scale)).length +
    DRAWING_OPTION_LABELS.filter(([key]) => drawing[key] !== DEFAULT_TOOLBAR_CHART_PATTERN_DRAWING_OPTIONS[key]).length
  );
}

export interface ToolbarChartPatternSettingsDialogProps {
  enabledIds: string[];
  autoEnabled: boolean;
  preferences: ToolbarChartPatternPreferences;
  savedPatternSets: readonly SavedPatternSet[];
  onChangePreferences: (nextPrefs: ToolbarChartPatternPreferences, isDefault?: boolean) => void;
  onToggleAuto: (enabled: boolean) => void;
  search: string;
  onSearchChange: (value: string) => void;
  onChangeIds: (nextIds: string[], isDefault?: boolean) => void;
  onClose: () => void;
  onScanNow: () => void;
  /**
   * PW1: rendered inside its FloatingWindow (`ToolbarChartPatternSettingsWindow`): no backdrop,
   * own title bar or focus trap; the window provides drag, resize, minimize, maximize, close
   * and Escape.
   */
  embedded?: boolean;
}

export function ToolbarChartPatternSettingsDialog({
  enabledIds,
  autoEnabled,
  preferences,
  savedPatternSets,
  onChangePreferences,
  onToggleAuto,
  search,
  onSearchChange,
  onChangeIds,
  onClose,
  onScanNow,
  embedded = false,
}: ToolbarChartPatternSettingsDialogProps) {
  const [setMessage, setSetMessage] = useState<string | null>(null);
  const [nameMode, setNameMode] = useState<'new' | 'rename' | null>(null);
  const [nameDraft, setNameDraft] = useState('');
  const [confirmDelete, setConfirmDelete] = useState(false);
  // The saved set the list was taken from before it was edited, for "Save to".
  const [editedFromSetId, setEditedFromSetId] = useState<string | null>(null);
  // ESC01: Escape closes the window and focus returns to the ⚙ button that opened it.
  // Kept after the useState calls so the Toolbar test harnesses keep their hook slot order.
  const dialogRef = useRef<HTMLDivElement>(null);
  // PW1: inside its window the FloatingWindow handles focus and Escape (same hook, non-modal).
  useDialogFocus(dialogRef, onClose, true, !embedded);

  const enabledSet = new Set(enabledIds);
  const enabledScaleSet = new Set<ChartPatternScale>(preferences.enabledScales);
  const enabledStageSet = new Set<ChartPatternLifecycleStage>(
    preferences.enabledStages ?? ALL_CHART_PATTERN_LIFECYCLE_STAGES,
  );
  const drawingOpts = preferences.drawingOptions ?? DEFAULT_TOOLBAR_CHART_PATTERN_DRAWING_OPTIONS;
  const activeSetId = preferences.patternSetId ?? null;
  const activeSavedSet = findSavedPatternSet(savedPatternSets, activeSetId);
  const editedFromSet = activeSetId === null ? findSavedPatternSet(savedPatternSets, editedFromSetId) : undefined;
  const isHistory = preferences.viewMode === 'history';
  const isVisibleRange = preferences.viewMode === 'visible';
  const changedFilters = countChangedPatternFilters(preferences);

  const query = search.trim().toLowerCase();
  const categories = Array.from(
    chartPatternScannerDefinitions.reduce((map, def) => {
      if (query && !def.name.toLowerCase().includes(query) && !def.categoryName.toLowerCase().includes(query)) {
        return map;
      }
      const list = map.get(def.categoryName) ?? [];
      list.push(def);
      map.set(def.categoryName, list);
      return map;
    }, new Map<string, typeof chartPatternScannerDefinitions>()),
  );

  /** Any edit to the list makes it Custom (copied from the set it followed). */
  const changeIds = (nextIds: string[], isDefault = false) => {
    if (activeSetId !== null) {
      setEditedFromSetId(activeSavedSet ? activeSavedSet.id : null);
      onChangePreferences(withToolbarPatternSet(preferences, null));
    }
    onChangeIds(nextIds, isDefault);
  };

  const togglePattern = (id: string) => {
    const next = new Set(enabledSet);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    changeIds(CHART_PATTERN_IDS.filter((dId) => next.has(dId)));
  };

  const toggleCategory = (defs: typeof chartPatternScannerDefinitions) => {
    const allChecked = defs.every((d) => enabledSet.has(d.id));
    const next = new Set(enabledSet);
    defs.forEach((d) => (allChecked ? next.delete(d.id) : next.add(d.id)));
    changeIds(CHART_PATTERN_IDS.filter((dId) => next.has(dId)));
  };

  const toggleScale = (scale: ChartPatternScale) => {
    const next = new Set(enabledScaleSet);
    if (next.has(scale)) next.delete(scale);
    else next.add(scale);
    onChangePreferences({ ...preferences, enabledScales: ALL_CHART_PATTERN_SCALES.filter((s) => next.has(s)) });
  };

  const toggleStage = (stage: ChartPatternLifecycleStage) => {
    const next = new Set(enabledStageSet);
    if (next.has(stage)) next.delete(stage);
    else next.add(stage);
    onChangePreferences({ ...preferences, enabledStages: ALL_CHART_PATTERN_LIFECYCLE_STAGES.filter((s) => next.has(s)) });
  };

  const toggleDrawingOption = (key: keyof ToolbarChartPatternDrawingOptions) => {
    onChangePreferences({ ...preferences, drawingOptions: { ...drawingOpts, [key]: !drawingOpts[key] } });
  };

  const selectPatternSet = (id: string) => {
    setSetMessage(null);
    setNameMode(null);
    setConfirmDelete(false);
    if (!id) {
      onChangePreferences(withToolbarPatternSet(preferences, null));
      return;
    }
    const ids = resolvePatternSetScannerIds(id, savedPatternSets, TOOLBAR_PATTERN_SET_CATALOGUE);
    if (ids === null) return;
    setEditedFromSetId(null);
    onChangePreferences(withToolbarPatternSet(preferences, id));
    onChangeIds(ids);
  };

  const applySetChange = async (
    change: (current: readonly SavedPatternSet[]) => PatternSetChange,
    done: (set: SavedPatternSet | null) => void,
  ) => {
    try {
      const outcome = await updateSavedPatternSets(change);
      done(outcome.set);
    } catch (error) {
      setSetMessage(error instanceof Error ? error.message : 'The pattern set could not be saved.');
    }
  };

  const submitName = () => {
    const now = new Date().toISOString();
    const name = nameDraft.trim();
    if (nameMode === 'new') {
      const error = validatePatternSetName(savedPatternSets, name);
      if (error) {
        setSetMessage(error);
        return;
      }
      void applySetChange((current) => createPatternSet(current, name, enabledIds, now), (set) => {
        setNameMode(null);
        setEditedFromSetId(null);
        setSetMessage(`Saved "${name}".`);
        if (set) onChangePreferences(withToolbarPatternSet(preferences, set.id));
      });
    } else if (nameMode === 'rename' && activeSavedSet) {
      const error = validatePatternSetName(savedPatternSets, name, activeSavedSet.id);
      if (error) {
        setSetMessage(error);
        return;
      }
      const id = activeSavedSet.id;
      void applySetChange((current) => renamePatternSet(current, id, name, now), () => {
        setNameMode(null);
        setSetMessage(`Renamed to "${name}".`);
      });
    }
  };

  const saveToEditedSet = () => {
    if (!editedFromSet) return;
    const { id, name } = editedFromSet;
    const now = new Date().toISOString();
    void applySetChange((current) => savePatternSetIds(current, id, enabledIds, now), () => {
      setEditedFromSetId(null);
      setSetMessage(`Saved the changes to "${name}".`);
      onChangePreferences(withToolbarPatternSet(preferences, id));
    });
  };

  const deleteActiveSet = () => {
    if (!activeSavedSet) return;
    const { id, name } = activeSavedSet;
    void applySetChange((current) => deletePatternSet(current, id), () => {
      setConfirmDelete(false);
      setSetMessage(`Deleted "${name}"; the toolbar keeps its patterns as Custom.`);
      onChangePreferences(withToolbarPatternSet(preferences, null));
    });
  };

  const resetDefaults = () => {
    setEditedFromSetId(null);
    onChangeIds(DEFAULT_TOOLBAR_CHART_PATTERN_IDS, true);
    onChangePreferences(
      {
        ...DEFAULT_TOOLBAR_CHART_PATTERN_PREFERENCES,
        enabledScales: [...DEFAULT_TOOLBAR_CHART_PATTERN_PREFERENCES.enabledScales],
        enabledStages: [...DEFAULT_TOOLBAR_CHART_PATTERN_PREFERENCES.enabledStages],
        drawingOptions: { ...DEFAULT_TOOLBAR_CHART_PATTERN_DRAWING_OPTIONS },
      },
      true,
    );
  };

  const header = embedded ? null : (
        <div style={headerStyle}>
          <div style={{ fontWeight: 700, fontSize: 13 }}>
            Chart Patterns Settings ({enabledIds.length} / {chartPatternScannerDefinitions.length})
          </div>
          <button type="button" aria-label="Close" onClick={onClose} style={{ ...actionButtonStyle, padding: '0 6px' }}>
            ✕
          </button>
        </div>
  );

  const body = (
        <div style={bodyStyle}>
          <div style={rowStyle}>
            <label style={fieldStyle}>
              <span style={fieldLabelStyle}>Mode</span>
              <select
                data-testid="toolbar-chart-pattern-view-mode"
                value={preferences.viewMode}
                onChange={(event) =>
                  onChangePreferences({ ...preferences, viewMode: event.target.value as ToolbarChartPatternViewMode })
                }
                style={selectStyle}
                title="Current setups: the Daily Scan's latest-bar check. Latest completed: the most recent completed pattern in the visible range. History: every episode in the visible range. Visible range (auto size): several non-overlapping patterns across the bars on screen, each at its natural size."
              >
                <option value="current">Current setups</option>
                <option value="latest-completed">Latest completed</option>
                <option value="history">History (study)</option>
                <option value="visible">Visible range (auto size)</option>
              </select>
            </label>
            <label style={fieldStyle}>
              <span style={fieldLabelStyle}>Sensitivity</span>
              <select
                data-testid="toolbar-chart-pattern-sensitivity"
                value={preferences.sensitivity}
                onChange={(event) =>
                  onChangePreferences({ ...preferences, sensitivity: event.target.value as ToolbarChartPatternSensitivity })
                }
                style={selectStyle}
              >
                <option value="conservative">Conservative (75+)</option>
                <option value="balanced">Balanced (55+)</option>
                <option value="aggressive">Aggressive (All)</option>
              </select>
            </label>
            <label style={fieldStyle}>
              <span style={fieldLabelStyle}>Pattern set</span>
              <select
                data-testid="toolbar-chart-pattern-set"
                value={activeSetId ?? ''}
                onChange={(event) => selectPatternSet(event.target.value)}
                style={{ ...selectStyle, maxWidth: 170 }}
                title="The patterns the toolbar scans. Saved sets are shared with the Daily Scan."
              >
                <option value="">{editedFromSet ? `Custom (edited ${editedFromSet.name})` : 'Custom'}</option>
                {BUILT_IN_PATTERN_SET_OPTIONS.map((option) => (
                  <option key={option.id} value={option.id} title={option.description}>
                    {option.label}
                  </option>
                ))}
                {savedPatternSets.length > 0 ? (
                  <optgroup label="My sets">
                    {savedPatternSets.map((set) => (
                      <option key={set.id} value={set.id}>
                        {set.name}
                      </option>
                    ))}
                  </optgroup>
                ) : null}
              </select>
            </label>
            <button
              type="button"
              style={{ ...activeActionButtonStyle, marginLeft: 'auto' }}
              disabled={enabledIds.length === 0}
              onClick={onScanNow}
            >
              Scan Active Chart
            </button>
          </div>

          <div style={rowStyle}>
            <label style={checkStyle}>
              <input type="checkbox" checked={autoEnabled} onChange={(event) => onToggleAuto(event.target.checked)} />
              Auto-recognize on symbol &amp; timeframe changes
            </label>
            <label style={checkStyle}>
              <input
                type="checkbox"
                checked={preferences.showDeveloping}
                onChange={(event) => onChangePreferences({ ...preferences, showDeveloping: event.target.checked })}
              />
              Developing / near breakout
            </label>
            <label style={checkStyle} title="Avoid overlapping drawings (keep nested)">
              <input
                type="checkbox"
                checked={preferences.avoidOverlaps}
                onChange={(event) => onChangePreferences({ ...preferences, avoidOverlaps: event.target.checked })}
              />
              Avoid overlaps
            </label>
          </div>

          {isVisibleRange ? (
            <div style={rowStyle} data-testid="toolbar-chart-pattern-visible-options">
              <label
                style={checkStyle}
                title="Off: no two patterns overlap in time. On: also keep a smaller pattern lying wholly inside a larger one."
              >
                <input
                  type="checkbox"
                  data-testid="toolbar-chart-pattern-visible-nested"
                  checked={preferences.visibleShowNested === true}
                  onChange={(event) => {
                    const { visibleShowNested: _previous, ...rest } = preferences;
                    onChangePreferences(event.target.checked ? { ...rest, visibleShowNested: true } : rest);
                  }}
                />
                Show nested patterns
              </label>
              <span style={{ color: 'var(--text-dim)', fontSize: 11 }}>
                Double/Triple, Head &amp; Shoulders, triangles, wedges and Rectangle; redraws as you pan or zoom when Auto is on.
              </span>
            </div>
          ) : null}

          {isHistory ? (
            <div style={rowStyle} data-testid="toolbar-chart-pattern-history-options">
              <label style={checkStyle} title="Off: patterns ending in the visible range. On: the whole history.">
                <input
                  type="checkbox"
                  data-testid="toolbar-chart-pattern-full-history"
                  checked={preferences.fullHistory}
                  onChange={(event) => onChangePreferences({ ...preferences, fullHistory: event.target.checked })}
                />
                Full history
              </label>
              <label style={fieldStyle}>
                <span style={fieldLabelStyle}>Lifecycle</span>
                <select
                  value={preferences.lifecycleFilter}
                  onChange={(event) =>
                    onChangePreferences({
                      ...preferences,
                      lifecycleFilter: event.target.value as ToolbarChartPatternLifecycleFilter,
                    })
                  }
                  style={selectStyle}
                >
                  <option value="all">All stages</option>
                  <option value="active-and-developing">Active &amp; Developing</option>
                  <option value="developing-only">Developing only</option>
                  <option value="confirmed-only">Confirmed only</option>
                </select>
              </label>
              <label style={fieldStyle}>
                <span style={fieldLabelStyle}>Targets</span>
                <select
                  value={preferences.targetDisplay}
                  onChange={(event) =>
                    onChangePreferences({
                      ...preferences,
                      targetDisplay: event.target.value as ToolbarChartPatternTargetDisplay,
                    })
                  }
                  style={selectStyle}
                >
                  <option value="all">All targets</option>
                  <option value="awaiting">Awaiting targets</option>
                  <option value="reached">Reached targets</option>
                  <option value="none">Hide targets</option>
                </select>
              </label>
            </div>
          ) : null}

          <details style={sectionStyle} data-testid="toolbar-chart-pattern-filters">
            <summary style={summaryStyle}>
              Status, size &amp; drawing{changedFilters > 0 ? ` (${changedFilters} changed)` : ''}
            </summary>
            <div style={filterGridStyle}>
              <span style={fieldLabelStyle}>Status</span>
              <div style={chipRowStyle}>
                {ALL_CHART_PATTERN_LIFECYCLE_STAGES.map((stage) => (
                  <label key={stage} style={checkStyle}>
                    <input type="checkbox" checked={enabledStageSet.has(stage)} onChange={() => toggleStage(stage)} />
                    {CHART_PATTERN_STAGE_LABELS[stage]}
                  </label>
                ))}
              </div>
              <span style={fieldLabelStyle}>Size</span>
              <div style={chipRowStyle}>
                {ALL_CHART_PATTERN_SCALES.map((scale) => (
                  <label key={scale} style={checkStyle}>
                    <input type="checkbox" checked={enabledScaleSet.has(scale)} onChange={() => toggleScale(scale)} />
                    {CHART_PATTERN_SCALE_LABELS[scale]}
                  </label>
                ))}
              </div>
              <span style={fieldLabelStyle}>Drawing</span>
              <div style={chipRowStyle}>
                {DRAWING_OPTION_LABELS.map(([key, label]) => (
                  <label key={key} style={checkStyle}>
                    <input type="checkbox" checked={drawingOpts[key]} onChange={() => toggleDrawingOption(key)} />
                    {label}
                  </label>
                ))}
              </div>
            </div>
          </details>

          <details style={sectionStyle} open={activeSetId === null} data-testid="toolbar-chart-pattern-list">
            <summary style={summaryStyle}>
              Patterns ({enabledIds.length} / {chartPatternScannerDefinitions.length})
            </summary>
            <div style={{ display: 'grid', gap: 6, paddingTop: 6 }}>
              <div style={rowStyle}>
                <input
                  type="text"
                  value={search}
                  onChange={(e) => onSearchChange(e.target.value)}
                  placeholder="Filter chart patterns..."
                  style={searchStyle}
                />
                <button type="button" style={actionButtonStyle} onClick={() => changeIds([...CHART_PATTERN_IDS])}>
                  Select all
                </button>
                <button type="button" style={actionButtonStyle} onClick={() => changeIds([])}>
                  Clear
                </button>
                <button
                  type="button"
                  style={actionButtonStyle}
                  onClick={resetDefaults}
                  title="Restore the default 40 confirmed macro patterns and display settings"
                >
                  Reset defaults
                </button>
              </div>

              <div style={rowStyle} data-testid="toolbar-chart-pattern-set-actions">
                {nameMode ? (
                  <>
                    <input
                      type="text"
                      autoFocus
                      value={nameDraft}
                      maxLength={60}
                      aria-label={nameMode === 'new' ? 'New pattern set name' : 'Pattern set name'}
                      placeholder="Set name"
                      onChange={(event) => setNameDraft(event.target.value)}
                      onKeyDown={(event) => {
                        if (event.key === 'Enter') submitName();
                        // ESC01: Escape cancels naming only; the window stays open.
                        if (event.key === 'Escape') {
                          event.preventDefault();
                          setNameMode(null);
                        }
                      }}
                      style={{ ...searchStyle, flex: '0 1 200px' }}
                    />
                    <button type="button" style={activeActionButtonStyle} onClick={submitName}>
                      {nameMode === 'new' ? 'Save set' : 'Rename'}
                    </button>
                    <button type="button" style={actionButtonStyle} onClick={() => setNameMode(null)}>
                      Cancel
                    </button>
                  </>
                ) : (
                  <>
                    <button
                      type="button"
                      style={actionButtonStyle}
                      disabled={enabledIds.length === 0}
                      onClick={() => {
                        setNameDraft('');
                        setNameMode('new');
                        setSetMessage(null);
                      }}
                    >
                      Save as new set…
                    </button>
                    {editedFromSet ? (
                      <button type="button" style={actionButtonStyle} disabled={enabledIds.length === 0} onClick={saveToEditedSet}>
                        Save to "{editedFromSet.name}"
                      </button>
                    ) : null}
                    {activeSavedSet ? (
                      <>
                        <button
                          type="button"
                          style={actionButtonStyle}
                          onClick={() => {
                            setNameDraft(activeSavedSet.name);
                            setNameMode('rename');
                            setSetMessage(null);
                          }}
                        >
                          Rename
                        </button>
                        {confirmDelete ? (
                          <>
                            <button type="button" style={dangerButtonStyle} onClick={deleteActiveSet}>
                              Delete "{activeSavedSet.name}"
                            </button>
                            <button type="button" style={actionButtonStyle} onClick={() => setConfirmDelete(false)}>
                              Keep
                            </button>
                          </>
                        ) : (
                          <button type="button" style={actionButtonStyle} onClick={() => setConfirmDelete(true)}>
                            Delete
                          </button>
                        )}
                      </>
                    ) : null}
                  </>
                )}
                {setMessage ? (
                  <span role="status" style={messageStyle}>
                    {setMessage}
                  </span>
                ) : null}
              </div>

              <div style={{ display: 'grid', gap: 4 }}>
                {categories.map(([categoryName, defs]) => {
                  const checkedCount = defs.filter((d) => enabledSet.has(d.id)).length;
                  const allChecked = checkedCount === defs.length && defs.length > 0;
                  return (
                    <div key={categoryName} style={categoryRowStyle}>
                      <input
                        type="checkbox"
                        aria-label={`All ${categoryName}`}
                        checked={allChecked}
                        onChange={() => toggleCategory(defs)}
                        style={{ marginTop: 5 }}
                      />
                      <details open={query.length > 0}>
                        <summary style={categorySummaryStyle}>
                          {categoryName}{' '}
                          <span style={{ color: 'var(--text-dim)', fontWeight: 500 }}>
                            {checkedCount} / {defs.length}
                          </span>
                        </summary>
                        <div style={patternGridStyle}>
                          {defs.map((def) => {
                            const checked = enabledSet.has(def.id);
                            const dir = def.chartPattern?.signalDirection ?? 'neutral';
                            const badgeColor = dir === 'bullish' ? '#20d18b' : dir === 'bearish' ? '#ff5757' : '#f0c34e';
                            return (
                              <label
                                key={def.id}
                                style={{ ...patternRowStyle, background: checked ? 'var(--accent-soft)' : 'transparent' }}
                              >
                                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, minWidth: 0 }}>
                                  <input type="checkbox" checked={checked} onChange={() => togglePattern(def.id)} />
                                  <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                    {def.name}
                                  </span>
                                </span>
                                <span style={{ fontSize: 10, color: badgeColor, fontWeight: 600, flexShrink: 0 }}>
                                  {dir === 'bullish' ? 'Bull' : dir === 'bearish' ? 'Bear' : 'Neut'}
                                </span>
                              </label>
                            );
                          })}
                        </div>
                      </details>
                    </div>
                  );
                })}
              </div>
            </div>
          </details>
        </div>
  );

  if (embedded) {
    return (
      <div ref={dialogRef} data-testid="toolbar-chart-pattern-settings" style={embeddedRootStyle}>
        {body}
      </div>
    );
  }

  return (
    <div
      ref={dialogRef}
      role="dialog"
      aria-modal="true"
      aria-label="Chart Patterns Settings"
      data-testid="toolbar-chart-pattern-settings"
      onMouseDown={(e) => e.stopPropagation()}
      style={backdropStyle}
      onClick={onClose}
    >
      <div style={panelStyle} onClick={(e) => e.stopPropagation()}>
        {header}
        {body}
      </div>
    </div>
  );
}

// PW1: fills the FloatingWindow body; the inner bodyStyle is the single vertical scroller.
const embeddedRootStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  height: '100%',
  minHeight: 0,
  minWidth: 0,
  background: 'var(--bg2)',
  color: 'var(--text)',
  overflow: 'hidden',
};

const backdropStyle: CSSProperties = {
  position: 'fixed',
  inset: 0,
  zIndex: 999,
  background: 'rgba(0, 0, 0, 0.45)',
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
};

const panelStyle: CSSProperties = {
  width: 620,
  maxWidth: '94vw',
  maxHeight: '86vh',
  display: 'flex',
  flexDirection: 'column',
  background: 'var(--bg2)',
  border: '1px solid var(--border2)',
  borderRadius: 6,
  boxShadow: 'var(--shadow-lg)',
  color: 'var(--text)',
  overflow: 'hidden',
};

const headerStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  padding: '6px 12px',
  borderBottom: '1px solid var(--border)',
  background: 'var(--bg3)',
};

const bodyStyle: CSSProperties = {
  display: 'grid',
  alignContent: 'start',
  gap: 6,
  flex: 1,
  minHeight: 0,
  padding: '8px 12px 10px',
  overflowY: 'auto',
  overscrollBehavior: 'contain',
  fontSize: 11.5,
};

const rowStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 8,
  flexWrap: 'wrap',
};

const fieldStyle: CSSProperties = { display: 'inline-flex', alignItems: 'center', gap: 5 };
const fieldLabelStyle: CSSProperties = { color: 'var(--text-dim)', fontWeight: 600 };
const checkStyle: CSSProperties = { display: 'inline-flex', alignItems: 'center', gap: 4, cursor: 'pointer' };

const sectionStyle: CSSProperties = {
  border: '1px solid var(--border)',
  borderRadius: 5,
  padding: '4px 8px',
  background: 'var(--bg3)',
};

const summaryStyle: CSSProperties = { cursor: 'pointer', fontWeight: 700, fontSize: 12 };

const filterGridStyle: CSSProperties = {
  display: 'grid',
  gridTemplateColumns: 'auto 1fr',
  gap: '5px 10px',
  alignItems: 'center',
  paddingTop: 6,
};

const chipRowStyle: CSSProperties = { display: 'flex', flexWrap: 'wrap', gap: '3px 10px' };

const searchStyle: CSSProperties = {
  flex: 1,
  minWidth: 140,
  height: 24,
  padding: '0 8px',
  borderRadius: 4,
  border: '1px solid var(--border2)',
  background: 'var(--bg2)',
  color: 'var(--text)',
  fontSize: 12,
};

const messageStyle: CSSProperties = { color: 'var(--text-dim)', fontSize: 11 };

const categoryRowStyle: CSSProperties = {
  display: 'grid',
  gridTemplateColumns: 'auto 1fr',
  gap: 6,
  alignItems: 'start',
};

const categorySummaryStyle: CSSProperties = { cursor: 'pointer', fontWeight: 600, padding: '2px 0' };

const patternGridStyle: CSSProperties = {
  display: 'grid',
  gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
  gap: '2px 8px',
  padding: '4px 0 6px',
};

const patternRowStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: 6,
  padding: '2px 5px',
  borderRadius: 4,
  cursor: 'pointer',
};

const actionButtonStyle: CSSProperties = {
  height: 24,
  minWidth: 24,
  padding: '0 8px',
  border: '1px solid var(--border2)',
  background: 'var(--bg3)',
  color: 'var(--text)',
  borderRadius: 'calc(var(--control-radius) - 1px)',
  cursor: 'pointer',
  fontSize: 11,
  fontWeight: 600,
  lineHeight: '22px',
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
};

const activeActionButtonStyle: CSSProperties = {
  ...actionButtonStyle,
  border: '1px solid var(--accent)',
  background: 'var(--accent-soft)',
};

const dangerButtonStyle: CSSProperties = {
  ...actionButtonStyle,
  border: '1px solid var(--danger, #ef5350)',
  color: 'var(--danger, #ef5350)',
};

const selectStyle: CSSProperties = {
  height: 24,
  minWidth: 86,
  padding: '0 20px 0 8px',
  border: '1px solid var(--border2)',
  background: 'var(--bg3)',
  color: 'var(--text)',
  borderRadius: 'calc(var(--control-radius) - 1px)',
  fontSize: 11,
  fontWeight: 600,
  outline: 'none',
  cursor: 'pointer',
};
