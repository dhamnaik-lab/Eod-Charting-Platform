import { useCallback, useEffect, useRef, useState } from 'react';
import {
  readAppSettings,
  subscribeAppSettingsChanges,
  updateAppSettings,
  type AppSettings,
} from '@/features/app/appSettingsService';
import type { EodAlertRule } from './eodAlerts';

/**
 * Settings for a window that edits alert rules while it stays open. It follows changes saved
 * elsewhere (a scan that records a trigger, an alert added from the chart), and each edit is
 * applied to the rules saved at that moment, so neither side undoes the other.
 */
export function useAlertSettings(active: boolean, reloadKey: number | string = 0) {
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [loadError, setLoadError] = useState('');
  const pendingEdits = useRef(0);

  useEffect(() => {
    if (!active) return undefined;
    let cancelled = false;
    let changedSinceLoad = false;
    setLoadError('');
    const unsubscribe = subscribeAppSettingsChanges((next) => {
      changedSinceLoad = true;
      // While edits made here are being saved, the window already shows their outcome.
      if (pendingEdits.current === 0) setSettings(next);
    });
    readAppSettings()
      .then((next) => {
        if (!cancelled && !changedSinceLoad && pendingEdits.current === 0) setSettings(next);
      })
      .catch((error) => {
        if (!cancelled) setLoadError(error instanceof Error ? error.message : 'Failed to load alert rules.');
      });
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [active, reloadKey]);

  const changeRules = useCallback(async (change: (rules: EodAlertRule[]) => EodAlertRule[]): Promise<void> => {
    setSettings((current) => (current ? { ...current, eodAlertRules: change(current.eodAlertRules) } : current));
    pendingEdits.current += 1;
    let saved: AppSettings | null = null;
    try {
      saved = await updateAppSettings((latest) => ({ ...latest, eodAlertRules: change(latest.eodAlertRules) }));
    } finally {
      pendingEdits.current -= 1;
      if (pendingEdits.current === 0) {
        const shown = saved ?? (await readAppSettings().catch(() => null));
        if (shown && pendingEdits.current === 0) setSettings(shown);
      }
    }
  }, []);

  return { settings, loadError, changeRules };
}
