import { useEffect, useRef } from 'react';
import { FloatingWindow } from '@/components/FloatingWindow';
import { openRegisteredWindow } from '@/components/common/registeredWindow';
import { readStoredFloatingPosition, saveStoredFloatingPosition } from '@/components/common/useDraggableFloatingWindow';
import { getIndicatorCatalogItemByKind } from '@/indicators/catalog';
import {
  IndicatorSettingsDialog,
  SETTINGS_DIALOG_POS_KEY,
  type IndicatorSettingsDialogProps,
} from './IndicatorSettingsDialog';

/**
 * PW2: an indicator's settings as a full app window, one per indicator. The window's close
 * button and Escape go through the dialog's guarded close, so unsaved changes still ask
 * "Discard unsaved indicator changes?" first. The position is saved as before.
 *
 * Review item 10: a duplicated chart tab keeps the same indicator ids, so the window id also
 * carries the chart tab (`windowScope`). In tiled view the two tabs then get two windows, and
 * closing one leaves the other open.
 */
export function indicatorSettingsWindowId(indicatorId: string, windowScope?: string | null): string {
  return windowScope ? `indicator-settings:${windowScope}:${indicatorId}` : `indicator-settings:${indicatorId}`;
}

export interface IndicatorSettingsWindowProps extends IndicatorSettingsDialogProps {
  /** Review item 10: the chart tab the window belongs to; part of the window id. */
  windowScope?: string | null;
}

export function IndicatorSettingsWindow({ windowScope, ...props }: IndicatorSettingsWindowProps) {
  const windowId = indicatorSettingsWindowId(props.indicator.id, windowScope);
  const title = `${getIndicatorCatalogItemByKind(props.indicator.kind)?.label ?? props.indicator.kind} Settings`;
  const closeRequestRef = useRef<(() => void) | null>(null);
  useEffect(
    () => openRegisteredWindow({
      id: windowId,
      title,
      width: 460,
      height: 560,
      minWidth: 400,
      minHeight: 360,
      initialBounds: readStoredFloatingPosition(SETTINGS_DIALOG_POS_KEY, 460, 560),
      onBoundsChange: (bounds) => saveStoredFloatingPosition(SETTINGS_DIALOG_POS_KEY, { x: bounds.x, y: bounds.y }),
    }),
    // The title belongs to the indicator id; it is fixed for that window.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [windowId],
  );
  return (
    <FloatingWindow id={windowId} preserveChildrenWhenMinimized onClose={() => (closeRequestRef.current ?? props.onClose)()}>
      <IndicatorSettingsDialog {...props} embedded closeRequestRef={closeRequestRef} />
    </FloatingWindow>
  );
}
