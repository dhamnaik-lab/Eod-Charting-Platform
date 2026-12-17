import { useEffect, useRef } from 'react';
import { FloatingWindow } from '@/components/FloatingWindow';
import { openRegisteredWindow } from '@/components/common/registeredWindow';
import { CompareOverlayDialog, type CompareOverlayDialogProps } from './CompareOverlayDialog';

/**
 * PW3: Compare as a full app window (drag, resize, minimize, maximize, close, Escape). It works
 * on the active chart tab. The window's close button and Escape go through the dialog's close,
 * which clears the symbol search first, as Cancel does.
 */
export const COMPARE_OVERLAY_WINDOW_ID = 'compare-overlay';

export function CompareOverlayWindow(props: CompareOverlayDialogProps) {
  const closeRequestRef = useRef<(() => void) | null>(null);
  useEffect(
    () => openRegisteredWindow({
      id: COMPARE_OVERLAY_WINDOW_ID,
      title: 'Compare',
      width: 860,
      height: 600,
      minWidth: 620,
      minHeight: 420,
    }),
    [],
  );
  return (
    <FloatingWindow id={COMPARE_OVERLAY_WINDOW_ID} preserveChildrenWhenMinimized onClose={() => (closeRequestRef.current ?? props.onClose)()}>
      <CompareOverlayDialog {...props} embedded closeRequestRef={closeRequestRef} />
    </FloatingWindow>
  );
}
