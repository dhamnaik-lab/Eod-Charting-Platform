import { useEffect, useRef } from 'react';
import { FloatingWindow } from '@/components/FloatingWindow';
import { openRegisteredWindow } from '@/components/common/registeredWindow';
import { readStoredFloatingPosition, saveStoredFloatingPosition } from '@/components/common/useDraggableFloatingWindow';
import { COMPACT_SETTINGS_WIDTH } from '@/components/common/CompactSettings';
import { getIndicatorCatalogItemByKind } from '@/indicators/catalog';
import {
  IndicatorSettingsDialog,
  SETTINGS_DIALOG_POS_KEY,
  type IndicatorSettingsDialogProps,
} from './IndicatorSettingsDialog';

/**
 * PW2: an indicator's settings as a full app window, one per indicator. The window's close
 * button and Escape go through the dialog's guarded close, so unsaved changes still ask
 * "Discard unsaved indicator changes?" first.
 *
 * It is a small window: as tall as the open tab, so the chart that it changes stays in view. All
 * indicators share one place, where it was left; the first time that is the chart's top left.
 *
 * Review item 10: a duplicated chart tab keeps the same indicator ids, so the window id also
 * carries the chart tab (`windowScope`). In tiled view the two tabs then get two windows, and
 * closing one leaves the other open.
 */
export function indicatorSettingsWindowId(indicatorId: string, windowScope?: string | null): string {
  return windowScope ? `indicator-window:${windowScope}:${indicatorId}` : `indicator-window:${indicatorId}`;
}

export interface IndicatorSettingsWindowProps extends IndicatorSettingsDialogProps {
  /** Review item 10: the chart tab the window belongs to; part of the window id. */
  windowScope?: string | null;
  /** The chart that the window belongs to, for its title bar. */
  subtitle?: string;
  /** Where the window opens until the user has moved one. */
  openAt?: { x: number; y: number } | null;
}

const NOMINAL_HEIGHT = 260;

export function IndicatorSettingsWindow({ windowScope, subtitle, openAt, ...props }: IndicatorSettingsWindowProps) {
  const windowId = indicatorSettingsWindowId(props.indicator.id, windowScope);
  const name = getIndicatorCatalogItemByKind(props.indicator.kind)?.label ?? props.indicator.kind;
  const title = `${name} Settings`;
  const ownCloseRequestRef = useRef<((afterClose?: () => void) => void) | null>(null);
  const closeRequestRef = props.closeRequestRef ?? ownCloseRequestRef;
  useEffect(
    () => openRegisteredWindow({
      id: windowId,
      title,
      width: COMPACT_SETTINGS_WIDTH,
      height: NOMINAL_HEIGHT,
      minWidth: 340,
      minHeight: 200,
      initialBounds: readStoredFloatingPosition(SETTINGS_DIALOG_POS_KEY, COMPACT_SETTINGS_WIDTH, NOMINAL_HEIGHT) ?? openAt,
      onBoundsChange: (bounds) => saveStoredFloatingPosition(SETTINGS_DIALOG_POS_KEY, { x: bounds.x, y: bounds.y }),
    }),
    // The title belongs to the indicator id; it is fixed for that window.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [windowId],
  );
  return (
    <FloatingWindow id={windowId} autoHeight shownTitle={name} subtitle={subtitle} preserveChildrenWhenMinimized onClose={() => (closeRequestRef.current ?? props.onClose)()}>
      <IndicatorSettingsDialog {...props} embedded closeRequestRef={closeRequestRef} />
    </FloatingWindow>
  );
}
