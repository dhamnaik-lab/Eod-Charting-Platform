import { useEffect, useRef, useState, type CSSProperties } from 'react';

import { moveRovingFocus } from '@/features/app/rovingFocus';
import { shownSheets, type ShownSheet } from '@/features/charts/chartSheetWorkspaceService';
import { useChartStore } from '@/store/chartStore';

export interface SheetPopoverRect {
  left: number;
  top: number;
  bottom: number;
}

export interface SheetPopoverPosition {
  left: number;
  bottom: number;
}

const SHEET_POPOVER_WIDTH = 292;
const SHEET_POPOVER_ESTIMATED_HEIGHT = 148;
const SHEET_POPOVER_MARGIN = 8;
const SHEET_POPOVER_GAP = 6;

export function computeSheetPopoverPosition(
  anchorRect: SheetPopoverRect | null,
  viewportWidth: number,
  viewportHeight: number,
): SheetPopoverPosition {
  const safeWidth = Number.isFinite(viewportWidth) && viewportWidth > 0 ? viewportWidth : 1200;
  const safeHeight = Number.isFinite(viewportHeight) && viewportHeight > 0 ? viewportHeight : 800;
  const maxLeft = Math.max(SHEET_POPOVER_MARGIN, safeWidth - SHEET_POPOVER_WIDTH - SHEET_POPOVER_MARGIN);
  const maxBottom = Math.max(SHEET_POPOVER_MARGIN, safeHeight - SHEET_POPOVER_ESTIMATED_HEIGHT - SHEET_POPOVER_MARGIN);

  if (!anchorRect) {
    return { left: SHEET_POPOVER_MARGIN, bottom: 38 };
  }

  const desiredLeft = Number.isFinite(anchorRect.left) ? anchorRect.left : SHEET_POPOVER_MARGIN;
  const desiredBottom = Number.isFinite(anchorRect.top)
    ? safeHeight - anchorRect.top + SHEET_POPOVER_GAP
    : 38;

  return {
    left: Math.min(Math.max(SHEET_POPOVER_MARGIN, Math.round(desiredLeft)), maxLeft),
    bottom: Math.min(Math.max(SHEET_POPOVER_MARGIN, Math.round(desiredBottom)), maxBottom),
  };
}

interface SheetTabsProps {
  tabId?: string;
  inline?: boolean;
}

export function SheetTabs({ tabId, inline = false }: SheetTabsProps) {
  const activateChartTab = useChartStore((state) => state.activateChartTab);
  const chartTabs = useChartStore((state) => state.chartTabs);
  const activeTab = tabId ? chartTabs.find((tab) => tab.id === tabId) : null;

  // A chart always shows a sheet: without stored sheets it shows its first sheet, "1".
  const { sheets, activeSheetId, canDelete } = activeTab
    ? shownSheets(activeTab)
    : { sheets: [], activeSheetId: null, canDelete: false };
  const loadSheet = useChartStore((state) => state.loadSheet);
  const deleteSheet = useChartStore((state) => state.deleteSheet);
  const renameSheet = useChartStore((state) => state.renameSheet);
  const saveCurrentAsSheet = useChartStore((state) => state.saveCurrentAsSheet);
  const sheetBarRef = useRef<HTMLDivElement | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const popoverReturnFocusRef = useRef<HTMLElement | null>(null);
  const [sheetDialog, setSheetDialog] = useState<SheetDialogState | null>(null);

  const restorePopoverTriggerFocus = () => {
    const trigger = popoverReturnFocusRef.current;
    popoverReturnFocusRef.current = null;
    if (trigger?.isConnected) {
      trigger.focus();
    }
  };

  useEffect(() => {
    if (!sheetDialog) {
      return;
    }

    const onMouseDown = (event: MouseEvent) => {
      if (popoverRef.current && event.target instanceof Node && !popoverRef.current.contains(event.target)) {
        setSheetDialog(null);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        setSheetDialog(null);
        restorePopoverTriggerFocus();
      }
    };
    window.addEventListener('mousedown', onMouseDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('mousedown', onMouseDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [sheetDialog]);

  if (!tabId || !activeTab) {
    return null;
  }

  const resolvePopoverPosition = (): SheetPopoverPosition => {
    popoverReturnFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    return computeSheetPopoverPosition(
      sheetBarRef.current?.getBoundingClientRect() ?? null,
      window.innerWidth,
      window.innerHeight,
    );
  };

  const focusTab = () => {
    activateChartTab(tabId);
  };

  const selectSheet = (sheetId: string) => {
    focusTab();
    loadSheet(tabId, sheetId);
  };

function formatSheetLabel(name: string): string {
  const match = /^Sheet\s*(\d+)$/i.exec(name);
  if (match) {
    return match[1];
  }
  return name;
}

  const handleNewSheet = () => {
    // The first sheet counts, also while nothing is stored for it: the new sheet of such a chart is "2".
    const num = sheets.length + 1;
    setSheetDialog({
      mode: 'create',
      value: `${num}`,
      position: resolvePopoverPosition(),
    });
  };

  const handleRename = (sheet: ShownSheet) => {
    setSheetDialog({
      mode: 'rename',
      sheet,
      value: sheet.name,
      position: resolvePopoverPosition(),
    });
  };

  const handleDelete = (sheet: ShownSheet) => {
    setSheetDialog({
      mode: 'delete',
      sheet,
      value: sheet.name,
      position: resolvePopoverPosition(),
    });
  };

  const closeDialog = () => {
    setSheetDialog(null);
    restorePopoverTriggerFocus();
  };

  const handleSubmitSheetName = () => {
    if (!sheetDialog || (sheetDialog.mode !== 'create' && sheetDialog.mode !== 'rename')) {
      return;
    }

    const nextName = sheetDialog.value.trim();
    if (!nextName) {
      return;
    }

    focusTab();
    if (sheetDialog.mode === 'create') {
      saveCurrentAsSheet(tabId, nextName);
    } else if (sheetDialog.sheet && nextName !== sheetDialog.sheet.name) {
      renameSheet(tabId, sheetDialog.sheet.id, nextName);
    }
    closeDialog();
  };

  const handleConfirmDelete = () => {
    if (!sheetDialog || sheetDialog.mode !== 'delete' || !sheetDialog.sheet) {
      return;
    }

    focusTab();
    deleteSheet(tabId, sheetDialog.sheet.id);
    closeDialog();
  };

  return (
    <>
      <div ref={sheetBarRef} style={inline ? inlineSheetBarStyle : sheetBarStyle}>
        <div
          style={sheetStripStyle(inline)}
          className="tab-strip-scroll"
          onKeyDown={(event) => {
            moveRovingFocus(event, '.sheet-tab-activation', 'horizontal')?.scrollIntoView({ inline: 'nearest', block: 'nearest' });
          }}
        >
          {sheets.map((sheet, sheetIndex) => (
            <div
              key={sheet.id}
              className="sheet-tab-activation"
              style={sheetTabStyle(sheet.id === activeSheetId, inline)}
              role="button"
              tabIndex={sheetTabRovingTabIndex(sheet.id, sheetIndex, sheets, activeSheetId)}
              aria-label={`Load sheet ${sheet.name}`}
              aria-pressed={sheet.id === activeSheetId}
              onClick={() => selectSheet(sheet.id)}
              onKeyDown={(event) => activateSheetTabOnKeyDown(event, () => selectSheet(sheet.id))}
              onDoubleClick={() => handleRename(sheet)}
              title="Double-click to rename. Click or press Enter/Space to load."
            >
              <span style={sheetLabelStyle(sheet.id === activeSheetId, inline)}>{formatSheetLabel(sheet.name)}</span>
              {canDelete && sheet.id === activeSheetId ? (
                <button
                  type="button"
                  style={sheetCloseBtnStyle(inline)}
                  onClick={(event) => {
                    event.stopPropagation();
                    handleDelete(sheet);
                  }}
                  title="Delete sheet"
                >
                  x
                </button>
              ) : null}
            </div>
          ))}
            <button
              type="button"
              className="eod-tab-strip-btn"
              style={newSheetBtnStyle(inline)}
            onClick={handleNewSheet}
            title="Create new plain candle sheet"
          >
            +
          </button>
        </div>
      </div>
      {sheetDialog ? (
        <div
          ref={popoverRef}
          role="dialog"
          aria-label={sheetDialog.mode === 'delete' ? 'Delete Sheet' : sheetDialog.mode === 'create' ? 'New Sheet' : 'Rename Sheet'}
          style={sheetPopoverStyle(sheetDialog.position)}
          onMouseDown={(event) => event.stopPropagation()}
        >
          <div style={popoverHeaderStyle}>
            <div style={dialogTitleStyle}>
              {sheetDialog.mode === 'delete' ? 'Delete Sheet' : sheetDialog.mode === 'create' ? 'New Sheet' : 'Rename Sheet'}
            </div>
            <button
              type="button"
              style={popoverCloseButtonStyle}
              onClick={closeDialog}
              aria-label="Close sheet dialog"
              title="Close"
            >
              ×
            </button>
          </div>
          {sheetDialog.mode === 'delete' ? (
            <>
              <div style={dialogBodyStyle}>
                Delete <strong>{sheetDialog.sheet?.name ?? 'this sheet'}</strong>? Its indicators and drawings are removed with it,
                and the sheet next to it is shown.
              </div>
              <div style={dialogActionsStyle}>
                <button type="button" style={dialogButtonStyle} onClick={closeDialog}>
                  Cancel
                </button>
                <button type="button" style={dialogDangerButtonStyle} onClick={handleConfirmDelete}>
                  Delete
                </button>
              </div>
            </>
          ) : (
            <>
              <label style={dialogLabelStyle}>
                <span>{sheetDialog.mode === 'create' ? 'Plain candle sheet name' : 'Rename sheet'}</span>
                <input
                  autoFocus
                  value={sheetDialog.value}
                  onFocus={(event) => event.currentTarget.select()}
                  onChange={(event) =>
                    setSheetDialog((current) =>
                      current && current.mode !== 'delete'
                        ? {
                            ...current,
                            value: event.target.value,
                          }
                        : current,
                    )
                  }
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') {
                      event.preventDefault();
                      handleSubmitSheetName();
                    }
                    if (event.key === 'Escape') {
                      event.preventDefault();
                      closeDialog();
                    }
                  }}
                  autoComplete="off"
                  autoCorrect="off"
                  autoCapitalize="off"
                  spellCheck={false}
                  style={dialogInputStyle}
                />
              </label>
              <div style={dialogActionsStyle}>
                <button type="button" style={dialogButtonStyle} onClick={closeDialog}>
                  Cancel
                </button>
                <button
                  type="button"
                  style={dialogPrimaryButtonStyle}
                  onClick={handleSubmitSheetName}
                  disabled={!sheetDialog.value.trim()}
                >
                  {sheetDialog.mode === 'create' ? 'Create' : 'Save'}
                </button>
              </div>
            </>
          )}
        </div>
      ) : null}
    </>
  );
}

// Nested Delete buttons must not activate the sheet through bubbled keydown events.
/** A1 roving tabindex: only the active sheet (or the first sheet when none is active) is in the Tab order. */
export function sheetTabRovingTabIndex(
  sheetId: string,
  sheetIndex: number,
  sheets: readonly { id: string }[],
  activeSheetId: string | null,
): 0 | -1 {
  const hasActive = activeSheetId !== null && sheets.some((sheet) => sheet.id === activeSheetId);
  return (hasActive ? sheetId === activeSheetId : sheetIndex === 0) ? 0 : -1;
}

export function activateSheetTabOnKeyDown(
  event: { key: string; target: EventTarget; currentTarget: EventTarget; preventDefault: () => void },
  selectSheet: () => void,
): void {
  if (event.target !== event.currentTarget) {
    return;
  }
  if (event.key === 'Enter' || event.key === ' ') {
    event.preventDefault();
    selectSheet();
  }
}

type SheetDialogState =
  | {
      mode: 'create';
      value: string;
      position: SheetPopoverPosition;
    }
  | {
      mode: 'rename';
      sheet: ShownSheet;
      value: string;
      position: SheetPopoverPosition;
    }
  | {
      mode: 'delete';
      sheet: ShownSheet;
      value: string;
      position: SheetPopoverPosition;
    };

const sheetBarStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'flex-start',
  padding: '0 8px',
  background: 'var(--bg2)',
  borderTop: '1px solid var(--border)',
  minHeight: 32,
  flex: '0 0 auto',
};

const inlineSheetBarStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'flex-start',
  minWidth: 0,
  maxWidth: '100%',
  padding: 0,
  minHeight: 24,
  flex: '0 1 auto',
};

function sheetStripStyle(inline: boolean): CSSProperties {
  return {
    display: 'flex',
    alignItems: inline ? 'center' : 'flex-end',
    gap: 3,
    minWidth: 0,
    maxWidth: '100%',
    overflowX: 'auto',
    overflowY: 'hidden',
    paddingTop: inline ? 0 : 4,
    scrollbarWidth: 'none',
    msOverflowStyle: 'none',
  };
}

function sheetTabStyle(active: boolean, inline: boolean): CSSProperties {
  return {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    gap: inline ? 4 : 6,
    minWidth: inline ? 32 : 44,
    maxWidth: 164,
    height: inline ? 'calc(var(--control-h) - 2px)' : 28,
    padding: inline ? '0 6px' : '0 10px',
    background: active ? 'var(--accent-soft)' : 'transparent',
    border: '1px solid transparent',
    borderRadius: inline ? 'var(--control-radius)' : 999,
    cursor: 'pointer',
    flex: '0 0 auto',
    transition: 'background-color 0.1s ease',
  };
}

function sheetLabelStyle(active: boolean, inline: boolean): CSSProperties {
  return {
    color: active ? 'var(--accent-text)' : 'var(--text-dim)',
    fontSize: inline ? 'calc(var(--chrome-font) + 0.5px)' : 12,
    fontWeight: active ? 600 : 500,
    whiteSpace: 'nowrap',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    lineHeight: 1,
    textAlign: 'center',
  };
}

function sheetCloseBtnStyle(inline: boolean): CSSProperties {
  return {
    width: inline ? 12 : 14,
    height: inline ? 12 : 14,
    border: 'none',
    background: 'transparent',
    color: 'var(--text-mute)',
    borderRadius: 3,
    cursor: 'pointer',
    fontSize: 'var(--chrome-font)',
    lineHeight: 1,
    padding: 0,
    flex: '0 0 auto',
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    opacity: 0.65,
  };
}

function newSheetBtnStyle(inline: boolean): CSSProperties {
  return {
    minWidth: inline ? 22 : 28,
    height: inline ? 'calc(var(--control-h) - 2px)' : 28,
    border: 'none',
    background: 'transparent',
    color: 'var(--text-dim)',
    borderRadius: inline ? 'var(--control-radius)' : 999,
    cursor: 'pointer',
    flex: '0 0 auto',
    fontSize: inline ? 14 : 16,
    fontWeight: 600,
    lineHeight: 1,
    padding: inline ? '0 6px' : '0 10px',
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
  };
}

function sheetPopoverStyle(position: SheetPopoverPosition): CSSProperties {
  return {
    position: 'fixed',
    left: position.left,
    bottom: position.bottom,
    width: SHEET_POPOVER_WIDTH,
    maxWidth: 'calc(100vw - 16px)',
    display: 'flex',
    flexDirection: 'column',
    gap: 8,
    padding: '10px 12px',
    borderRadius: 'var(--panel-radius)',
    border: '1px solid var(--border2)',
    background: 'var(--bg)',
    boxShadow: 'var(--shadow-lg)',
    zIndex: 1200,
  };
}

const popoverHeaderStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: 8,
};

const popoverCloseButtonStyle: CSSProperties = {
  width: 22,
  height: 22,
  border: 'none',
  background: 'transparent',
  color: 'var(--text-dim)',
  borderRadius: 4,
  cursor: 'pointer',
  fontSize: 14,
  lineHeight: 1,
  padding: 0,
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
};

const dialogTitleStyle: CSSProperties = {
  color: 'var(--text)',
  fontSize: 12,
  fontWeight: 700,
};

const dialogBodyStyle: CSSProperties = {
  color: 'var(--text-dim)',
  fontSize: 11,
  lineHeight: 1.45,
};

const dialogLabelStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 6,
  color: 'var(--text-dim)',
  fontSize: 11,
};

const dialogInputStyle: CSSProperties = {
  width: '100%',
  height: 28,
  border: '1px solid var(--border2)',
  borderRadius: 'var(--control-radius)',
  background: 'var(--bg2)',
  color: 'var(--text)',
  padding: '0 8px',
  fontSize: 12,
  outline: 'none',
};

const dialogActionsStyle: CSSProperties = {
  display: 'flex',
  justifyContent: 'flex-end',
  gap: 8,
};

const dialogButtonStyle: CSSProperties = {
  minWidth: 72,
  height: 28,
  border: '1px solid var(--border)',
  borderRadius: 'var(--control-radius)',
  background: 'var(--bg3)',
  color: 'var(--text)',
  fontSize: 11,
  fontWeight: 600,
  cursor: 'pointer',
};

const dialogPrimaryButtonStyle: CSSProperties = {
  ...dialogButtonStyle,
  borderColor: 'var(--accent)',
  color: 'var(--text)',
  background: 'var(--accent-soft)',
};

const dialogDangerButtonStyle: CSSProperties = {
  ...dialogButtonStyle,
  borderColor: 'var(--red)',
  color: 'var(--red-text)',
  background: 'transparent',
};
