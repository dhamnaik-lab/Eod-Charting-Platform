import { useEffect, type ReactNode } from 'react';
import { FloatingWindow } from '@/components/FloatingWindow';
import { openRegisteredWindow } from '@/components/common/registeredWindow';

/**
 * PW3: the sidebar's Symbol series settings as a full app window. It first opens where the
 * popup used to (next to the sidebar). The sidebar keeps the draft and its Reset / Apply; the
 * window's close button and Escape discard the draft, as the old close button did.
 */
export const SYMBOL_SERIES_SETTINGS_WINDOW_ID = 'symbol-series-settings';

export function SymbolSeriesSettingsWindow({ onClose, children }: { onClose: () => void; children: ReactNode }) {
  useEffect(
    () => openRegisteredWindow({
      id: SYMBOL_SERIES_SETTINGS_WINDOW_ID,
      title: 'Series Settings',
      width: 320,
      height: 520,
      minWidth: 280,
      minHeight: 320,
      initialBounds: { x: 44, y: 86 },
    }),
    [],
  );
  return (
    <FloatingWindow id={SYMBOL_SERIES_SETTINGS_WINDOW_ID} preserveChildrenWhenMinimized onClose={onClose}>
      {children}
    </FloatingWindow>
  );
}
