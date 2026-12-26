import { useState, useEffect, type MutableRefObject } from 'react';
import { getDesktopApi } from '@/platform';
import { serializeWorkspaceState } from '@/features/workspace/workspacePersistence';
import { useChartStore } from '@/store/chartStore';
import { applyChartLayoutPreset, chartGridUnavailableReason } from '@/features/app/chartLayoutPresetActions';
import { applyChartArrangement } from '@/features/app/chartArrangementActions';
import { CHART_ARRANGEMENTS } from '@/features/charts/chartArrangement';
import { CHART_LAYOUT_PRESETS, getActiveChartLayoutPreset } from '@/features/charts/chartLayoutPresets';
import { findChartGroup } from '@/features/workspace/chartGroups';

interface SavedLayout {
  name: string;
  timestamp: string;
}

export interface LayoutManagerDialogProps {
  onClose: () => void;
  /** PW3: rendered inside a FloatingWindow (no backdrop, own title or close button). */
  embedded?: boolean;
  /** PW3: receives the guarded close (cancels an open delete confirmation first). */
  closeRequestRef?: MutableRefObject<(() => void) | null>;
}

export function LayoutManagerDialog({ onClose, embedded = false, closeRequestRef }: LayoutManagerDialogProps) {
  const api = getDesktopApi();
  const chartTabs = useChartStore((state) => state.chartTabs);
  const chartGroups = useChartStore((state) => state.chartGroups);
  const activeChartTabId = useChartStore((state) => state.activeChartTabId);
  const loadWorkspaceFromLayout = useChartStore((state) => state.loadWorkspaceFromLayout);
  const workspaceLayoutMode = useChartStore((state) => state.workspaceLayoutMode);
  // UX-26: the presets are the grid of the tab shown; each tab has its own.
  const activeGroup = findChartGroup(chartGroups, activeChartTabId);
  const activeGrid = activeGroup?.grid ?? 'single';
  const activePreset = activeGrid === 'single' ? 'single' : getActiveChartLayoutPreset(workspaceLayoutMode, activeGrid);
  const [layouts, setLayouts] = useState<SavedLayout[]>([]);
  const [newLayoutName, setNewLayoutName] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const [layoutPendingDelete, setLayoutPendingDelete] = useState<SavedLayout | null>(null);

  const loadLayouts = async () => {
    if (!api) return;
    try {
      const savedLayouts = await api.getSavedLayouts();
      setLayouts(savedLayouts);
    } catch (err) {
      console.error('Failed to load layouts:', err);
    }
  };

  useEffect(() => {
    void loadLayouts();
  }, []);

  const handleSaveLayout = async () => {
    if (!api || !newLayoutName.trim()) return;
    setIsLoading(true);
    try {
      // UX-26: a layout saved by name keeps its tabs: their charts, grids and names. The grid of
      // the tab shown is also named at the top, for a version from before the tabs.
      const layoutData = JSON.stringify(serializeWorkspaceState({
        chartTabs, activeChartTabId, chartGroups, ...(activeGrid === 'single' ? {} : { tilePreset: activeGrid }),
      }));
      await api.saveLayout(newLayoutName.trim(), layoutData);
      setNewLayoutName('');
      void loadLayouts();
    } catch (err) {
      console.error('Failed to save layout:', err);
    } finally {
      setIsLoading(false);
    }
  };

  const handleLoadLayout = async (name: string) => {
    if (!api) return;
    setIsLoading(true);
    try {
      const layoutData = await api.loadLayout(name);
      if (layoutData) {
        loadWorkspaceFromLayout(layoutData);
      }
      onClose();
    } catch (err) {
      console.error('Failed to load layout:', err);
    } finally {
      setIsLoading(false);
    }
  };

  const handleDeleteLayout = async (name: string) => {
    const layout = layouts.find((item) => item.name === name);
    if (!layout) return;
    setLayoutPendingDelete(layout);
  };

  const handleConfirmDeleteLayout = async () => {
    if (!api || !layoutPendingDelete) return;
    try {
      await api.deleteLayout(layoutPendingDelete.name);
      setLayoutPendingDelete(null);
      void loadLayouts();
    } catch (err) {
      console.error('Failed to delete layout:', err);
    }
  };

  // PW3: the window's close button and Escape cancel an open delete confirmation first.
  if (closeRequestRef) {
    closeRequestRef.current = () => {
      if (layoutPendingDelete) setLayoutPendingDelete(null);
      else onClose();
    };
  }

  const body = (
        <div style={contentStyle}>
          <div style={saveSectionStyle}>
            <h3 style={sectionTitleStyle}>Quick Arrangement</h3>
            <div style={presetRowStyle} role="group" aria-label="Chart layout presets">
              {CHART_LAYOUT_PRESETS.map((preset) => {
                const active = activePreset === preset.id;
                // A grid with fewer places than the tab has charts cannot be chosen.
                const unavailable = preset.id === 'single'
                  ? null
                  : chartGridUnavailableReason(activeGroup?.chartIds.length ?? 1, preset.id);
                return (
                  <button
                    key={preset.id}
                    type="button"
                    data-layout-preset={preset.id}
                    aria-pressed={active}
                    disabled={unavailable !== null}
                    title={unavailable ?? preset.description}
                    style={{ ...(active ? presetButtonActiveStyle : presetButtonStyle), ...(unavailable ? { opacity: 0.5, cursor: 'default' } : {}) }}
                    onClick={() => applyChartLayoutPreset(useChartStore.getState(), preset.id)}
                  >
                    {preset.label}
                  </button>
                );
              })}
            </div>
          </div>

          <div style={dividerStyle} />

          <div style={saveSectionStyle}>
            <h3 style={sectionTitleStyle}>Daily and Intraday</h3>
            <div style={presetRowStyle} role="group" aria-label="Chart arrangements">
              {CHART_ARRANGEMENTS.map((arrangement) => (
                <button
                  key={arrangement.id}
                  type="button"
                  data-arrangement={arrangement.id}
                  title={arrangement.description}
                  style={presetButtonStyle}
                  onClick={() => applyChartArrangement(useChartStore.getState(), arrangement.id)}
                >
                  {arrangement.label}
                </button>
              ))}
            </div>
          </div>

          <div style={dividerStyle} />

          <div style={saveSectionStyle}>
            <h3 style={sectionTitleStyle}>Save Current Layout</h3>
            <div style={saveFormStyle}>
              <input
                type="text"
                value={newLayoutName}
                onChange={(e) => setNewLayoutName(e.target.value)}
                placeholder="Layout name..."
                style={inputStyle}
                onKeyDown={(e) => e.key === 'Enter' && void handleSaveLayout()}
              />
              <button
                style={saveButtonStyle}
                onClick={() => void handleSaveLayout()}
                disabled={!newLayoutName.trim() || isLoading}
              >
                Save
              </button>
            </div>
          </div>

          <div style={dividerStyle} />

          <div style={listSectionStyle}>
            <h3 style={sectionTitleStyle}>Saved Layouts</h3>
            {layouts.length === 0 ? (
              <div style={emptyStyle}>No saved layouts yet.</div>
            ) : (
              <div style={listStyle}>
                {layouts.map((layout) => (
                  <div key={layout.name} style={layoutItemStyle}>
                    <div style={layoutInfoStyle}>
                      <span style={layoutNameStyle}>{layout.name}</span>
                      <span style={layoutDateStyle}>{new Date(layout.timestamp).toLocaleString()}</span>
                    </div>
                    <div style={layoutActionsStyle}>
                      <button
                        style={loadButtonStyle}
                        onClick={() => void handleLoadLayout(layout.name)}
                        disabled={isLoading}
                      >
                        Load
                      </button>
                      <button
                        style={deleteButtonStyle}
                        onClick={() => void handleDeleteLayout(layout.name)}
                        disabled={isLoading}
                      >
                        Delete
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
  );
  const deleteConfirmation = layoutPendingDelete ? (
        <div style={confirmBackdropStyle} onMouseDown={() => setLayoutPendingDelete(null)}>
          <div style={confirmDialogStyle} onMouseDown={(event) => event.stopPropagation()}>
            <div style={confirmTitleStyle}>Delete Layout</div>
            <div style={confirmBodyStyle}>
              Delete <strong>{layoutPendingDelete.name}</strong>? This removes the saved layout entry only.
            </div>
            <div style={confirmActionsStyle}>
              <button type="button" style={confirmCancelButtonStyle} onClick={() => setLayoutPendingDelete(null)}>
                Cancel
              </button>
              <button type="button" style={confirmDeleteButtonStyle} onClick={() => void handleConfirmDeleteLayout()}>
                Delete
              </button>
            </div>
          </div>
        </div>
  ) : null;

  if (embedded) {
    return (
      <div style={embeddedPanelStyle}>
        {body}
        {deleteConfirmation}
      </div>
    );
  }

  return (
    <div style={overlayStyle} onMouseDown={onClose}>
      <div style={windowStyle} onMouseDown={(e) => e.stopPropagation()}>
        <div style={headerStyle}>
          <h2 style={titleStyle}>Chart Layouts</h2>
          <button style={closeButtonStyle} onClick={onClose}>×</button>
        </div>

        {body}
      </div>
      {deleteConfirmation}
    </div>
  );
}

// PW3: fills the FloatingWindow body.
const embeddedPanelStyle: React.CSSProperties = {
  height: '100%',
  minHeight: 0,
  display: 'flex',
  flexDirection: 'column',
  backgroundColor: 'var(--bg2)',
  overflow: 'auto',
};

const overlayStyle: React.CSSProperties = {
  position: 'fixed',
  top: 0,
  left: 0,
  right: 0,
  bottom: 0,
  backgroundColor: 'var(--overlay-bg)',
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  zIndex: 1000,
};

const windowStyle: React.CSSProperties = {
  width: 480,
  maxHeight: '80vh',
  backgroundColor: 'var(--bg2)',
  borderRadius: 8,
  border: '1px solid var(--border)',
  display: 'flex',
  flexDirection: 'column',
  overflow: 'hidden',
};

const headerStyle: React.CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  padding: '12px 16px',
  borderBottom: '1px solid var(--border)',
  backgroundColor: 'var(--bg3)',
};

const titleStyle: React.CSSProperties = {
  margin: 0,
  fontSize: 16,
  fontWeight: 600,
  color: 'var(--text)',
};

const closeButtonStyle: React.CSSProperties = {
  width: 28,
  height: 28,
  border: 'none',
  borderRadius: 4,
  backgroundColor: 'transparent',
  color: 'var(--text-dim)',
  fontSize: 20,
  cursor: 'pointer',
};

const contentStyle: React.CSSProperties = {
  padding: 16,
  overflow: 'auto',
};

const saveSectionStyle: React.CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 10,
};

const sectionTitleStyle: React.CSSProperties = {
  margin: 0,
  fontSize: 13,
  fontWeight: 600,
  color: 'var(--text)',
};

const saveFormStyle: React.CSSProperties = {
  display: 'flex',
  gap: 8,
};

const inputStyle: React.CSSProperties = {
  flex: 1,
  height: 36,
  padding: '0 12px',
  border: '1px solid var(--border2)',
  borderRadius: 4,
  backgroundColor: 'var(--control-bg)',
  color: 'var(--text)',
  fontSize: 13,
};

const saveButtonStyle: React.CSSProperties = {
  height: 36,
  padding: '0 16px',
  border: '1px solid var(--accent)',
  borderRadius: 4,
  backgroundColor: 'var(--accent)',
  color: 'var(--accent-contrast)',
  fontSize: 13,
  cursor: 'pointer',
};

const dividerStyle: React.CSSProperties = {
  height: 1,
  backgroundColor: 'var(--border)',
  margin: '16px 0',
};

const presetRowStyle: React.CSSProperties = {
  display: 'flex',
  flexWrap: 'wrap',
  gap: 6,
};

const presetButtonStyle: React.CSSProperties = {
  padding: '6px 12px',
  border: '1px solid var(--border2)',
  borderRadius: 4,
  backgroundColor: 'var(--control-bg)',
  color: 'var(--text)',
  fontSize: 'var(--ui-font-size)',
  cursor: 'pointer',
};

const presetButtonActiveStyle: React.CSSProperties = {
  ...presetButtonStyle,
  borderColor: 'var(--accent)',
  backgroundColor: 'var(--accent)',
  color: 'var(--accent-contrast)',
};

const listSectionStyle: React.CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 10,
};

const emptyStyle: React.CSSProperties = {
  padding: '20px 0',
  textAlign: 'center',
  color: 'var(--text-dim)',
  fontSize: 13,
};

const listStyle: React.CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 8,
};

const layoutItemStyle: React.CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  padding: '10px 12px',
  backgroundColor: 'var(--control-bg)',
  borderRadius: 4,
  border: '1px solid var(--border)',
};

const layoutInfoStyle: React.CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 4,
};

const layoutNameStyle: React.CSSProperties = {
  fontSize: 14,
  fontWeight: 500,
  color: 'var(--text)',
};

const layoutDateStyle: React.CSSProperties = {
  fontSize: 11,
  color: 'var(--text-dim)',
};

const layoutActionsStyle: React.CSSProperties = {
  display: 'flex',
  gap: 6,
};

const loadButtonStyle: React.CSSProperties = {
  height: 28,
  padding: '0 12px',
  border: '1px solid var(--border2)',
  borderRadius: 4,
  backgroundColor: 'var(--control-bg)',
  color: 'var(--text)',
  fontSize: 12,
  cursor: 'pointer',
};

const deleteButtonStyle: React.CSSProperties = {
  height: 28,
  padding: '0 12px',
  border: '1px solid var(--red)',
  borderRadius: 4,
  backgroundColor: 'transparent',
  color: 'var(--red-text)',
  fontSize: 12,
  cursor: 'pointer',
};

const confirmBackdropStyle: React.CSSProperties = {
  position: 'fixed',
  inset: 0,
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  backgroundColor: 'var(--overlay-bg)',
  zIndex: 1100,
};

const confirmDialogStyle: React.CSSProperties = {
  width: 360,
  maxWidth: 'calc(100vw - 32px)',
  display: 'flex',
  flexDirection: 'column',
  gap: 14,
  padding: 18,
  borderRadius: 10,
  border: '1px solid var(--border)',
  backgroundColor: 'var(--bg2)',
  boxShadow: 'var(--shadow-lg)',
};

const confirmTitleStyle: React.CSSProperties = {
  color: 'var(--text)',
  fontSize: 16,
  fontWeight: 700,
};

const confirmBodyStyle: React.CSSProperties = {
  color: 'var(--text-dim)',
  fontSize: 12,
  lineHeight: 1.5,
};

const confirmActionsStyle: React.CSSProperties = {
  display: 'flex',
  justifyContent: 'flex-end',
  gap: 10,
};

const confirmCancelButtonStyle: React.CSSProperties = {
  minWidth: 88,
  height: 34,
  border: '1px solid var(--border)',
  borderRadius: 6,
  backgroundColor: 'var(--control-bg)',
  color: 'var(--text)',
  cursor: 'pointer',
};

const confirmDeleteButtonStyle: React.CSSProperties = {
  minWidth: 88,
  height: 34,
  border: '1px solid var(--red)',
  borderRadius: 6,
  backgroundColor: 'var(--control-bg)',
  color: 'var(--red-text)',
  cursor: 'pointer',
};
