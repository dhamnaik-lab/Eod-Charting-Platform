import { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { FloatingWindow } from '@/components/FloatingWindow';
import { openRegisteredWindow } from '@/components/common/registeredWindow';
import { PatternQuickViewPanel, type PatternQuickViewProps } from './PatternQuickView';

/**
 * PW3: the Scanner's pattern quick view as a full app window. A window first focuses its title
 * bar, where the arrow keys move the window, so the panel takes focus one tick after opening and
 * ← / → keep stepping through the results. Esc and the window's close button close it.
 * It is portalled to the page body, as the old popup was, so it is not stacked or hidden inside
 * the Scanner window; its mouse-downs stop there, so they do not bring the Scanner to the front.
 */
export const PATTERN_QUICK_VIEW_WINDOW_ID = 'pattern-quick-view';

export function PatternQuickViewWindow(props: PatternQuickViewProps) {
  const panelRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const close = openRegisteredWindow({
      id: PATTERN_QUICK_VIEW_WINDOW_ID,
      title: 'Pattern Quick View',
      width: 1000,
      height: 660,
      minWidth: 640,
      minHeight: 420,
    });
    const focusTimer = window.setTimeout(() => panelRef.current?.focus(), 0);
    return () => {
      window.clearTimeout(focusTimer);
      close();
    };
  }, []);
  return createPortal(
    <div onMouseDown={(event) => event.stopPropagation()}>
      <FloatingWindow id={PATTERN_QUICK_VIEW_WINDOW_ID} preserveChildrenWhenMinimized onClose={props.onClose}>
        <PatternQuickViewPanel {...props} panelRef={panelRef} embedded />
      </FloatingWindow>
    </div>,
    document.body,
  );
}
