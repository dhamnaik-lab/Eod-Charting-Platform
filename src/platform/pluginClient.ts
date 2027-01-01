/**
 * Unified backend plugin IPC client (`host_api_v1`).
 *
 * Keeps all plugin `invoke` and `listen` calls strictly behind `src/platform/*`
 * and drives EOD cache invalidation from backend plugin manifests or explicit
 * caller overrides without breaking legacy `MUTATING_EOD_COMMANDS`.
 */

import {
  getTauriCore,
  getTauriEvent,
  invalidateTauriEodDataCache,
} from './tauriDesktop';
import type {
  InvokePluginCommandOptions,
  PluginEventEnvelope,
  RuntimeCapabilitiesV1,
} from './types';

let cachedCapabilities: RuntimeCapabilitiesV1 | null = null;
let inFlightCapabilities: Promise<RuntimeCapabilitiesV1> | null = null;
const mutatingActionKeys = new Set<string>();

function mutatingActionKey(pluginId: string, action: string): string {
  return `${pluginId}\0${action}`;
}

function rebuildMutatingActionIndex(capabilities: RuntimeCapabilitiesV1): void {
  mutatingActionKeys.clear();
  for (const plugin of capabilities.plugins) {
    if (!plugin || typeof plugin.id !== 'string' || !Array.isArray(plugin.mutatingActions)) {
      continue;
    }
    for (const action of plugin.mutatingActions) {
      if (typeof action === 'string' && action.trim().length > 0) {
        mutatingActionKeys.add(mutatingActionKey(plugin.id, action));
      }
    }
  }
}

function normalizeCapabilities(raw: Partial<RuntimeCapabilitiesV1> | null | undefined): RuntimeCapabilitiesV1 {
  return {
    hostApiVersion: typeof raw?.hostApiVersion === 'string' ? raw.hostApiVersion : '1.0',
    buildProfile: typeof raw?.buildProfile === 'string' ? raw.buildProfile : 'unknown',
    dataMode: typeof raw?.dataMode === 'string' ? raw.dataMode : 'system',
    plugins: Array.isArray(raw?.plugins) ? raw.plugins : [],
    degradedPlugins: Array.isArray(raw?.degradedPlugins) ? raw.degradedPlugins : [],
    offeredExchanges: Array.isArray(raw?.offeredExchanges) ? raw.offeredExchanges : [],
  };
}

export function getCachedRuntimeCapabilities(): RuntimeCapabilitiesV1 | null {
  return cachedCapabilities;
}

export function clearRuntimeCapabilitiesCache(): void {
  cachedCapabilities = null;
  inFlightCapabilities = null;
  mutatingActionKeys.clear();
}

export function isPluginActionMutating(pluginId: string, action: string): boolean {
  return mutatingActionKeys.has(mutatingActionKey(pluginId.trim(), action.trim()));
}

export async function getRuntimeCapabilities(
  options?: { forceRefresh?: boolean },
): Promise<RuntimeCapabilitiesV1> {
  const forceRefresh = options?.forceRefresh === true;
  if (!forceRefresh) {
    if (cachedCapabilities) {
      return cachedCapabilities;
    }
    if (inFlightCapabilities) {
      return inFlightCapabilities;
    }
  }

  const request = (async () => {
    const { invoke } = await getTauriCore();
    const raw = await invoke<RuntimeCapabilitiesV1>('get_runtime_capabilities');
    const normalized = normalizeCapabilities(raw);
    cachedCapabilities = normalized;
    rebuildMutatingActionIndex(normalized);
    return normalized;
  })().finally(() => {
    if (inFlightCapabilities === request) {
      inFlightCapabilities = null;
    }
  });

  inFlightCapabilities = request;
  return request;
}

export async function refreshRuntimeCapabilities(): Promise<RuntimeCapabilitiesV1> {
  return getRuntimeCapabilities({ forceRefresh: true });
}

export async function invokePluginCommand<TRes = unknown>(
  pluginId: string,
  action: string,
  payload?: unknown,
  opts?: InvokePluginCommandOptions,
): Promise<TRes> {
  const normalizedPluginId = pluginId.trim();
  if (!normalizedPluginId) {
    throw new Error('pluginId is required to invoke a plugin command.');
  }
  const normalizedAction = action.trim();
  if (!normalizedAction) {
    throw new Error('action is required to invoke a plugin command.');
  }

  const { invoke } = await getTauriCore();
  const result = await invoke<TRes>('plugin_command', {
    input: {
      pluginId: normalizedPluginId,
      action: normalizedAction,
      payload: payload === undefined ? null : payload,
    },
  });

  if (opts?.mutatesPrices === true || isPluginActionMutating(normalizedPluginId, normalizedAction)) {
    invalidateTauriEodDataCache();
  }

  return result;
}

export function getPluginEventChannel(pluginId: string): string {
  const normalizedPluginId = pluginId.trim();
  if (!normalizedPluginId) {
    throw new Error('pluginId is required to subscribe to plugin events.');
  }
  return `plugin:event:${normalizedPluginId}`;
}

export function onPluginEvent<TPayload = unknown>(
  pluginId: string,
  eventName: string,
  handler: (payload: TPayload) => void,
): () => void {
  const channel = getPluginEventChannel(pluginId);
  const normalizedEventName = eventName.trim();
  if (!normalizedEventName) {
    throw new Error('eventName is required to subscribe to plugin events.');
  }

  let unlisten: (() => void) | null = null;
  let disposed = false;

  void getTauriEvent()
    .then(({ listen }) =>
      listen<PluginEventEnvelope<TPayload>>(channel, (event) => {
        if (disposed) {
          return;
        }
        const raw =
          event && typeof event === 'object' && 'payload' in event
            ? (event as { payload: unknown }).payload
            : event;
        if (!raw || typeof raw !== 'object') {
          return;
        }
        const envelope = raw as Partial<PluginEventEnvelope<TPayload>> & { event?: string };
        const incomingName =
          typeof envelope.eventName === 'string'
            ? envelope.eventName
            : typeof envelope.event === 'string'
              ? envelope.event
              : null;
        if (incomingName !== normalizedEventName) {
          return;
        }
        handler(envelope.payload as TPayload);
      }),
    )
    .then((nextUnlisten) => {
      if (disposed) {
        try {
          nextUnlisten();
        } catch {
          // Best-effort cleanup when unsubscribed before listener registration resolved.
        }
        return;
      }
      unlisten = nextUnlisten;
    })
    .catch(() => {
      // Leave an inert unsubscribe when listener setup fails.
    });

  return () => {
    disposed = true;
    if (unlisten) {
      try {
        unlisten();
      } catch {
        // Best-effort cleanup.
      }
      unlisten = null;
    }
  };
}
