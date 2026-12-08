import { useEffect, useState } from 'react';
import { getDesktopApi } from './desktop';
import { DEFAULT_EXCHANGE_IDS, loadAvailableExchanges } from './exchanges';

/**
 * Discovers selectable exchanges for the active database. Until discovery resolves (and in
 * mocks, browser previews or older shells without `listExchanges`) the plain NSE/BSE tabs
 * remain available.
 */
export function useAvailableExchanges(
  databasePath?: string | null,
  enabled = true,
): string[] {
  const [exchanges, setExchanges] = useState<string[]>(() => [...DEFAULT_EXCHANGE_IDS]);

  useEffect(() => {
    if (!enabled) {
      return undefined;
    }

    let cancelled = false;
    void loadAvailableExchanges(getDesktopApi()).then((next) => {
      if (!cancelled) {
        setExchanges(next);
      }
    });

    return () => {
      cancelled = true;
    };
  }, [databasePath, enabled]);

  return exchanges;
}
