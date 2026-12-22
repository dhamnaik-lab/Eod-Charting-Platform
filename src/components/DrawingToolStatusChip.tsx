import { useEffect, useRef, useState } from 'react';
import type { DrawingTool } from '@/engine/types';
import { getDrawingToolLabel } from '@/features/charts/drawingToolLabels';
import { getActiveChartTab, useChartStore } from '@/store/chartStore';
import { useUiStore } from '@/store/uiStore';

// Smooth UI Phase 2 B3: status-bar feedback only. Reads tool/drawing state; never
// writes drawings, geometry or persistence.

export const SAVED_PULSE_MS = 1200;

/** Chip text for the active drawing tool, or null while no drawing tool is picked. */
export function drawingToolStatusLabel(tool: DrawingTool | null | undefined, magnetEnabled: boolean | null | undefined): string | null {
  if (!tool || tool === 'cursor' || tool === 'crosshair') {
    return null;
  }
  const base = `✎ ${getDrawingToolLabel(tool)} · Esc to cancel`;
  return magnetEnabled ? `${base} · Snap` : base;
}

/**
 * True when Esc pressed inside the tool dock should cancel the active drawing tool, matching the
 * chip's "Esc to cancel" promise. An open flyout consumes Esc first (it closes the flyout).
 */
export function shouldDockEscapeCancelDrawingTool(
  key: string,
  defaultPrevented: boolean,
  flyoutOpen: boolean,
  tool: DrawingTool | null | undefined,
): boolean {
  return key === 'Escape' && !defaultPrevented && !flyoutOpen && drawingToolStatusLabel(tool, false) !== null;
}

export interface DrawingsSnapshot {
  tabId: string | null;
  /** Instrument scope; a symbol switch swaps drawings without saving any. */
  scopeKey?: string | null;
  drawings: readonly unknown[] | null;
  /** Displayed bars; a data load replaces these together with the drawings, a user edit never does. */
  bars?: readonly unknown[] | null;
}

/**
 * True when the active tab's committed drawings changed (not a tab switch or data load)
 * and background workspace saving is healthy.
 */
export function shouldPulseDrawingSaved(
  previous: DrawingsSnapshot | null,
  next: DrawingsSnapshot,
  autosaveError: string | null | undefined,
): boolean {
  if (!previous || autosaveError) {
    return false;
  }
  if (!previous.tabId || previous.tabId !== next.tabId || (previous.scopeKey ?? null) !== (next.scopeKey ?? null)) {
    return false;
  }
  if ((previous.bars ?? null) !== (next.bars ?? null)) {
    return false;
  }
  return previous.drawings !== null && next.drawings !== null && previous.drawings !== next.drawings;
}

export function DrawingToolStatusChip() {
  const tool = useUiStore((state) => state.activeDrawingTool);
  const magnetEnabled = useUiStore((state) => state.magnetEnabled);
  const activeTab = useChartStore((state) => getActiveChartTab(state.chartTabs ?? [], state.activeChartTabId));
  const autosaveError = useChartStore((state) => state.workspaceAutosaveError);
  const tabId = activeTab?.id ?? null;
  const scopeKey = activeTab?.instrument ? `${activeTab.instrument.exchange}:${activeTab.instrument.symbol}` : null;
  const drawings = activeTab?.drawings ?? null;
  const bars = activeTab?.displayBars ?? null;
  const previousRef = useRef<DrawingsSnapshot | null>(null);
  const [pulseKey, setPulseKey] = useState(0);

  useEffect(() => {
    const next: DrawingsSnapshot = { tabId, scopeKey, drawings, bars };
    const pulse = shouldPulseDrawingSaved(previousRef.current, next, autosaveError);
    previousRef.current = next;
    if (!pulse) {
      // The cleanup already cancelled a running pulse's timer, so end that pulse here.
      setPulseKey(0);
      return undefined;
    }
    setPulseKey((key) => key + 1);
    const timer = window.setTimeout(() => setPulseKey(0), SAVED_PULSE_MS);
    return () => window.clearTimeout(timer);
  }, [tabId, scopeKey, drawings, bars, autosaveError]);

  const label = drawingToolStatusLabel(tool, magnetEnabled);
  if (!label && pulseKey === 0) {
    return null;
  }

  return (
    <>
      {label ? (
        <span
          className="eod-status-item"
          style={chipStyle}
          role="status"
          aria-live="polite"
          title="Press Esc to put the drawing tool down"
          data-drawing-tool-chip=""
        >
          {label}
        </span>
      ) : null}
      {pulseKey > 0 ? (
        <span key={pulseKey} className="eod-status-item eod-saved-pulse" style={savedStyle} aria-live="polite">
          Saved
        </span>
      ) : null}
    </>
  );
}

const chipStyle: React.CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 5,
  padding: '0 8px',
  borderRadius: 3,
  border: '1px solid var(--accent)',
  background: 'var(--accent-soft)',
  color: 'var(--accent-text)',
  fontSize: 10.5,
  lineHeight: '18px',
};

const savedStyle: React.CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  padding: '0 8px',
  borderRadius: 3,
  color: 'var(--green)',
  fontSize: 10.5,
  fontWeight: 600,
  lineHeight: '18px',
};
