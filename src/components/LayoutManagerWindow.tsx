import { useEffect, useRef } from 'react';
import { FloatingWindow } from '@/components/FloatingWindow';
import { openRegisteredWindow } from '@/components/common/registeredWindow';
import { LayoutManagerDialog, type LayoutManagerDialogProps } from './LayoutManagerDialog';

/**
 * PW3: Chart Layouts as a full app window. The window's close button and Escape cancel an open
 * "Delete Layout" confirmation first (the confirmation itself stays blocking); otherwise they
 * close the window. Loading a layout still closes it.
 */
export const LAYOUT_MANAGER_WINDOW_ID = 'layout-manager';

export function LayoutManagerWindow(props: LayoutManagerDialogProps) {
  const closeRequestRef = useRef<(() => void) | null>(null);
  useEffect(
    () => openRegisteredWindow({
      id: LAYOUT_MANAGER_WINDOW_ID,
      title: 'Chart Layouts',
      width: 480,
      height: 520,
      minWidth: 380,
      minHeight: 320,
    }),
    [],
  );
  return (
    <FloatingWindow id={LAYOUT_MANAGER_WINDOW_ID} preserveChildrenWhenMinimized onClose={() => (closeRequestRef.current ?? props.onClose)()}>
      <LayoutManagerDialog {...props} embedded closeRequestRef={closeRequestRef} />
    </FloatingWindow>
  );
}
