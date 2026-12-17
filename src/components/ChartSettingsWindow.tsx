import { useEffect } from 'react';
import { FloatingWindow } from '@/components/FloatingWindow';
import { openRegisteredWindow } from '@/components/common/registeredWindow';
import { ChartSettingsDialog, type ChartSettingsDialogProps } from './ChartSettingsDialog';

/**
 * PW2: Chart Settings as a full app window (drag, resize, minimize, maximize, close, Escape),
 * one per chart. Closing the window discards the draft, as Cancel does; OK applies it.
 */
export function chartSettingsWindowId(chartKey: string): string {
  return `chart-settings:${chartKey}`;
}

export function ChartSettingsWindow({ windowId, ...props }: ChartSettingsDialogProps & { windowId: string }) {
  useEffect(
    () => openRegisteredWindow({ id: windowId, title: 'Chart Settings', width: 920, height: 700, minWidth: 640, minHeight: 420 }),
    [windowId],
  );
  return (
    <FloatingWindow id={windowId} preserveChildrenWhenMinimized onClose={props.onClose}>
      <ChartSettingsDialog {...props} embedded />
    </FloatingWindow>
  );
}
