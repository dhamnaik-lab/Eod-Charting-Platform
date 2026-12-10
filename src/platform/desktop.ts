import type { DesktopApi, DesktopPluginClientApi } from './types';
import { getTauriDesktopApi } from './tauriDesktop';
import {
  getRuntimeCapabilities,
  invokePluginCommand,
  onPluginEvent,
} from './pluginClient';

let cachedDesktopApi: DesktopApi | null = null;
let cachedBaseTauriApi: DesktopApi | null = null;

const pluginClientApi: DesktopPluginClientApi = {
  getRuntimeCapabilities,
  invokePluginCommand,
  onPluginEvent,
};

export function getDesktopApi(): DesktopApi | null {
  const baseApi = getTauriDesktopApi();
  if (!baseApi) {
    return null;
  }
  if (cachedDesktopApi && cachedBaseTauriApi === baseApi) {
    return cachedDesktopApi;
  }
  cachedBaseTauriApi = baseApi;
  cachedDesktopApi = {
    ...baseApi,
    ...pluginClientApi,
  };
  return cachedDesktopApi;
}

export function getPluginClient(): DesktopPluginClientApi | null {
  if (!getTauriDesktopApi()) {
    return null;
  }

  return pluginClientApi;
}

export function requireDesktopApi(): DesktopApi {
  const api = getDesktopApi();
  if (!api) {
    throw new Error('Desktop API bridge is unavailable.');
  }

  return api;
}

export function hasDesktopApi(): boolean {
  return getDesktopApi() !== null;
}
