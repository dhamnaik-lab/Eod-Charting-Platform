import { useEffect } from 'react';
import { FloatingWindow } from '@/components/FloatingWindow';
import { openRegisteredWindow } from '@/components/common/registeredWindow';
import {
  CustomFormulaDialog,
  customFormulaDialogTitle,
  type CustomFormulaDialogProps,
} from './CustomFormulaDialog';

/**
 * PW3: the Custom Formula dialog as a full app window: one for adding a formula, one per edited
 * formula indicator. Closing the window discards the draft, as Cancel does; Add / Save applies it.
 *
 * Review item 10: a duplicated chart tab keeps the same indicator ids, so a window opened from
 * a chart also carries that chart tab (`windowScope`) in its id: one window per tab.
 */
export function customFormulaWindowId(indicatorId?: string | null, windowScope?: string | null): string {
  return windowScope && indicatorId
    ? `custom-formula:${windowScope}:${indicatorId}`
    : `custom-formula:${indicatorId ?? 'new'}`;
}

export interface CustomFormulaWindowProps extends CustomFormulaDialogProps {
  /** Review item 10: the chart tab the window belongs to; part of the window id when editing. */
  windowScope?: string | null;
}

export function CustomFormulaWindow({ windowScope, ...props }: CustomFormulaWindowProps) {
  const windowId = customFormulaWindowId(props.indicator?.id, windowScope);
  const title = customFormulaDialogTitle(props.indicator);
  useEffect(
    () => openRegisteredWindow({ id: windowId, title, width: 760, height: 640, minWidth: 560, minHeight: 420 }),
    // The title belongs to the window id (new or an indicator); it is fixed for that window.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [windowId],
  );
  return (
    <FloatingWindow id={windowId} preserveChildrenWhenMinimized onClose={props.onClose}>
      <CustomFormulaDialog {...props} embedded />
    </FloatingWindow>
  );
}
