import { useEffect } from 'react';
import { FloatingWindow } from '@/components/FloatingWindow';
import { openRegisteredWindow } from '@/components/common/registeredWindow';
import {
  ChartDrawingPropertiesDialog,
  persistDrawingPropertiesDialogBounds,
  readDrawingPropertiesDialogBounds,
  type ChartDrawingPropertiesDialogProps,
} from './ChartDrawingPropertiesDialog';

/**
 * PW2: Drawing Properties as a full app window, one per chart. Its size and position are saved
 * as before (`eod.chart.drawing-properties.bounds.v1`). Closing discards the edit, as Cancel
 * does; Save applies it.
 */
export function drawingPropertiesWindowId(chartKey: string): string {
  return `drawing-properties:${chartKey}`;
}

export function DrawingPropertiesWindow({ windowId, ...props }: ChartDrawingPropertiesDialogProps & { windowId: string }) {
  useEffect(
    () => openRegisteredWindow({
      id: windowId,
      title: 'Drawing Properties',
      width: 720,
      height: 620,
      minWidth: 560,
      minHeight: 420,
      initialBounds: readDrawingPropertiesDialogBounds(),
      onBoundsChange: persistDrawingPropertiesDialogBounds,
    }),
    [windowId],
  );
  return (
    <FloatingWindow id={windowId} preserveChildrenWhenMinimized onClose={props.onClose}>
      <ChartDrawingPropertiesDialog {...props} embedded />
    </FloatingWindow>
  );
}
