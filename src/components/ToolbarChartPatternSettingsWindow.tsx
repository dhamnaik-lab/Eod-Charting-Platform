import { useEffect } from 'react';
import { FloatingWindow } from '@/components/FloatingWindow';
import { useWindowStore } from '@/store/windowStore';
import {
  ToolbarChartPatternSettingsDialog,
  type ToolbarChartPatternSettingsDialogProps,
} from './ToolbarChartPatternSettingsDialog';

/**
 * PW1: the toolbar's Chart Patterns settings as a full app window (drag, resize, minimize to
 * the window tray, maximize, close, Escape). The settings themselves are unchanged
 * (`ToolbarChartPatternSettingsDialog`, embedded). The window does not block the chart.
 * Size and position are kept for the session (the window store keeps a registered window).
 */
export const CHART_PATTERN_SETTINGS_WINDOW_ID = 'chart-pattern-settings';
export const CHART_PATTERN_SETTINGS_WINDOW_TITLE = 'Chart Patterns Settings';
const DEFAULT_WIDTH = 680;
const DEFAULT_HEIGHT = 560;

type WindowStoreActions = Pick<
  ReturnType<typeof useWindowStore.getState>,
  'registerWindow' | 'openWindow' | 'closeWindow'
>;

/**
 * Registers (once per session) and opens the settings window; returns the cleanup that
 * closes it. Uses the store's actions directly, not store hooks, so the Toolbar test
 * harnesses that call components as plain functions keep working.
 */
export function openChartPatternSettingsWindow(
  store: WindowStoreActions = useWindowStore.getState(),
  viewport: { width: number; height: number } = {
    width: typeof window !== 'undefined' ? window.innerWidth : 1280,
    height: typeof window !== 'undefined' ? window.innerHeight : 800,
  },
): () => void {
  store.registerWindow({
    id: CHART_PATTERN_SETTINGS_WINDOW_ID,
    title: CHART_PATTERN_SETTINGS_WINDOW_TITLE,
    bounds: {
      x: Math.max(0, Math.round((viewport.width - DEFAULT_WIDTH) / 2)),
      y: Math.max(0, Math.round((viewport.height - DEFAULT_HEIGHT) / 3)),
      width: DEFAULT_WIDTH,
      height: DEFAULT_HEIGHT,
    },
    minWidth: 520,
    minHeight: 360,
  });
  store.openWindow(CHART_PATTERN_SETTINGS_WINDOW_ID);
  return () => store.closeWindow(CHART_PATTERN_SETTINGS_WINDOW_ID);
}

export function ToolbarChartPatternSettingsWindow(props: ToolbarChartPatternSettingsDialogProps) {
  // The Toolbar unmounts this component when the settings close; the cleanup closes the window.
  useEffect(() => openChartPatternSettingsWindow(), []);

  return (
    <FloatingWindow id={CHART_PATTERN_SETTINGS_WINDOW_ID} preserveChildrenWhenMinimized onClose={props.onClose}>
      <ToolbarChartPatternSettingsDialog {...props} embedded />
    </FloatingWindow>
  );
}
