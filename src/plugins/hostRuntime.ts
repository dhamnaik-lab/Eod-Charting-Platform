import { useSyncExternalStore } from 'react';
import { PluginHost } from '@/plugins/pluginHost';

// Lightweight shared host: avoids importing bundled plugin definitions from indicator/scanner code.
export const pluginHost = new PluginHost();

const subscribe = (listener: () => void) => pluginHost.subscribe(listener);
export function usePluginActive(id: string) {
  return useSyncExternalStore(subscribe, () => pluginHost.isPluginActive(id));
}
