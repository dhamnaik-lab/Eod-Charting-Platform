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
 */
export function customFormulaWindowId(indicatorId?: string | null): string {
  return `custom-formula:${indicatorId ?? 'new'}`;
}

export function CustomFormulaWindow(props: CustomFormulaDialogProps) {
  const windowId = customFormulaWindowId(props.indicator?.id);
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
