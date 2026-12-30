import { useEffect } from 'react';
import { FloatingWindow } from '@/components/FloatingWindow';
import { COMPACT_SETTINGS_WIDTH } from '@/components/common/CompactSettings';
import { openRegisteredWindow } from '@/components/common/registeredWindow';
import { getDrawingKindTitle } from '@/engine/DrawingMetadata';
import {
  ChartDrawingPropertiesDialog,
  persistDrawingPropertiesDialogBounds,
  readDrawingPropertiesDialogBounds,
  type ChartDrawingPropertiesDialogProps,
} from './ChartDrawingPropertiesDialog';

/**
 * PW2: Drawing Properties as an app window, one per chart. It is as small as an indicator's
 * settings, so the drawing stays in view and follows each change. Its place is kept
 * (`eod.chart.drawing-properties.bounds.v2`). Closing puts the drawing back, as Cancel does; OK
 * keeps the change.
 */
export function drawingPropertiesWindowId(chartKey: string): string {
  return `drawing-window:${chartKey}`;
}

export function DrawingPropertiesWindow({ windowId, subtitle, openAt, ...props }: ChartDrawingPropertiesDialogProps & {
  windowId: string;
  /** The chart that the window belongs to, for its title bar. */
  subtitle?: string;
  /** Where the window opens until the user has moved one. */
  openAt?: { x: number; y: number } | null;
}) {
  useEffect(
    () => {
      const left = readDrawingPropertiesDialogBounds();
      return openRegisteredWindow({
        id: windowId,
        title: 'Drawing Properties',
        width: COMPACT_SETTINGS_WIDTH,
        height: 260,
        minWidth: 340,
        minHeight: 200,
        initialBounds: left.x < 0 && openAt ? { ...left, ...openAt } : left,
        onBoundsChange: persistDrawingPropertiesDialogBounds,
      });
    },
    // Where it opens matters only the first time.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [windowId],
  );
  return (
    <FloatingWindow
      id={windowId}
      autoHeight
      shownTitle={props.selectedDrawing ? `${getDrawingKindTitle(props.selectedDrawing.kind)} Properties` : undefined}
      subtitle={subtitle}
      preserveChildrenWhenMinimized
      onClose={props.onClose}
    >
      <ChartDrawingPropertiesDialog {...props} embedded />
    </FloatingWindow>
  );
}
