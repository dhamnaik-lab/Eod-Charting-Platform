import { getDesktopApi } from '@/platform';
import type { ExternalPluginPackageDescriptor } from '@/types/desktop';
import {
  EXTERNAL_PLUGIN_EXECUTION_OWNER,
  PLUGIN_HOST_VERSION,
  RESERVED_INTERNAL_PLUGIN_IDS,
  pluginHost,
} from './registry';
import type {
  PluginEnabledMap,
  PluginManifest,
  PluginPermission,
  PluginType,
  RegisteredPlugin,
} from './types';

const ALLOWED_EXTERNAL_PLUGIN_TYPES: ReadonlySet<string> = new Set<PluginType>([
  'indicator',
  'scanner',
  'forecast',
  'data-import',
  'ui-window',
]);

const ALLOWED_EXTERNAL_PLUGIN_PERMISSIONS: ReadonlySet<string> = new Set<PluginPermission>([
  'data:read',
  'chart:draw',
  'ui:panel',
  'scanner:register',
  'indicator:register',
]);

export interface ExternalPluginCompatibilityResult {
  compatible: boolean;
  executionAllowed: false;
  executionOwner: typeof EXTERNAL_PLUGIN_EXECUTION_OWNER;
  issues: string[];
}

export function parseSemverTuple(raw: string): [number, number, number] | null {
  const trimmed = raw.trim();
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(trimmed);
  if (!match) return null;
  const major = Number(match[1]);
  const minor = Number(match[2]);
  const patch = Number(match[3]);
  if (!Number.isSafeInteger(major) || !Number.isSafeInteger(minor) || !Number.isSafeInteger(patch)) {
    return null;
  }
  return [major, minor, patch];
}

function compareSemver(a: [number, number, number], b: [number, number, number]): number {
  if (a[0] !== b[0]) return a[0] - b[0];
  if (a[1] !== b[1]) return a[1] - b[1];
  return a[2] - b[2];
}

function isValidLocalJsEntry(entry: string): boolean {
  const trimmed = entry.trim();
  return (
    trimmed.length > 0 &&
    !trimmed.includes('/') &&
    !trimmed.includes('\\') &&
    !trimmed.includes('..') &&
    trimmed.toLowerCase().endsWith('.js')
  );
}

export function evaluateExternalPluginCompatibility(
  desc: Pick<
    ExternalPluginPackageDescriptor,
    'id' | 'name' | 'version' | 'minHostVersion' | 'pluginType' | 'entry' | 'permissions'
  >,
  hostVersion: string = PLUGIN_HOST_VERSION,
): ExternalPluginCompatibilityResult {
  const issues: string[] = [];
  const trimmedId = typeof desc.id === 'string' ? desc.id.trim() : '';
  if (!trimmedId) {
    issues.push('Plugin ID is required.');
  } else {
    const lowerId = trimmedId.toLowerCase();
    for (const reserved of RESERVED_INTERNAL_PLUGIN_IDS) {
      if (reserved.toLowerCase() === lowerId) {
        issues.push(`External plugin ID "${trimmedId}" conflicts with a reserved internal plugin.`);
        break;
      }
    }
  }
  if (typeof desc.name !== 'string' || desc.name.trim().length === 0) {
    issues.push('Plugin name is required.');
  }
  if (typeof desc.version !== 'string' || desc.version.trim().length === 0) {
    issues.push('Plugin version is required.');
  }
  if (typeof desc.entry !== 'string' || !isValidLocalJsEntry(desc.entry)) {
    issues.push(`Plugin entry must be a local .js filename ("${desc.entry ?? ''}").`);
  }
  if (!ALLOWED_EXTERNAL_PLUGIN_TYPES.has(desc.pluginType)) {
    issues.push(`Unsupported plugin type "${desc.pluginType}".`);
  }
  for (const permission of desc.permissions ?? []) {
    if (!ALLOWED_EXTERNAL_PLUGIN_PERMISSIONS.has(permission)) {
      issues.push(`Unsupported plugin permission "${permission}".`);
    }
  }
  if (desc.minHostVersion !== undefined && desc.minHostVersion !== null) {
    const requiredTuple = parseSemverTuple(desc.minHostVersion);
    const hostTuple = parseSemverTuple(hostVersion);
    if (!requiredTuple) {
      issues.push(`Invalid minHostVersion "${desc.minHostVersion}" (expected MAJOR.MINOR.PATCH).`);
    } else if (!hostTuple || compareSemver(hostTuple, requiredTuple) < 0) {
      issues.push(`Requires host version >= ${desc.minHostVersion} (current host: ${hostVersion}).`);
    }
  }

  return {
    compatible: issues.length === 0,
    executionAllowed: false,
    executionOwner: EXTERNAL_PLUGIN_EXECUTION_OWNER,
    issues,
  };
}

export function normalizeExternalManifest(desc: ExternalPluginPackageDescriptor): PluginManifest {
  const normalizedType: PluginType = ALLOWED_EXTERNAL_PLUGIN_TYPES.has(desc.pluginType)
    ? (desc.pluginType as PluginType)
    : 'indicator';
  const normalizedPermissions: PluginPermission[] = (desc.permissions ?? []).filter(
    (permission): permission is PluginPermission => ALLOWED_EXTERNAL_PLUGIN_PERMISSIONS.has(permission),
  );
  return {
    id: desc.id.trim(),
    name: desc.name.trim(),
    version: desc.version.trim(),
    minHostVersion: desc.minHostVersion ?? undefined,
    entry: desc.entry.trim(),
    type: normalizedType,
    status: 'external',
    description: desc.description || 'External runtime plugin.',
    capabilities: desc.capabilities ?? [],
    permissions: normalizedPermissions,
  };
}

// Installation and discovery must never evaluate code, even when saved settings request enablement.
// Execution requires a future, separately approved isolated runtime (P5-F2/P5-F3).
export async function registerExternalPluginMetadata(
  desc: ExternalPluginPackageDescriptor,
): Promise<RegisteredPlugin> {
  const manifest = normalizeExternalManifest(desc);
  const existing = pluginHost.getPlugin(manifest.id);
  if (existing && existing.manifest.status !== 'external') {
    throw new Error(`External plugin ID conflicts with an existing plugin: ${manifest.id}`);
  }
  const compatibility = evaluateExternalPluginCompatibility(desc);
  if (!compatibility.compatible) {
    throw new Error(`Incompatible external plugin "${desc.id}": ${compatibility.issues.join(' ')}`);
  }
  if (existing) {
    if (!existing.instance && !existing.lifecycle &&
        JSON.stringify(existing.manifest) === JSON.stringify(manifest)) {
      return existing;
    }
    // Stop any older in-renderer instance before replacing its registration with inert metadata.
    await pluginHost.unregister(manifest.id);
  }
  const registered: RegisteredPlugin = {
    manifest,
    externalLoadingSupported: false,
    defaultEnabled: false,
  };
  pluginHost.register(registered);
  return registered;
}

// Keep the historical exported helper callable, but never execute the supplied JS.
export async function loadExternalPluginFromDescriptor(
  desc: ExternalPluginPackageDescriptor,
  _code: string,
  _defaultEnabled = false,
): Promise<RegisteredPlugin> {
  return registerExternalPluginMetadata(desc);
}

export async function discoverAndLoadExternalPlugins(
  enabledMap?: PluginEnabledMap | null,
): Promise<RegisteredPlugin[]> {
  const api = getDesktopApi();
  if (!api || typeof api.listExternalPlugins !== 'function') return [];
  const descriptors = await api.listExternalPlugins();
  const loaded: RegisteredPlugin[] = [];

  for (const desc of descriptors) {
    try {
      const reg = await registerExternalPluginMetadata(desc);
      loaded.push(reg);
    } catch (error) {
      if (pluginHost.getPlugin(desc.id)?.manifest.status === 'bundled') continue;
      const errorMessage = error instanceof Error ? error.message : String(error);
      const fallback: RegisteredPlugin = {
        manifest: { ...normalizeExternalManifest(desc), status: 'error' },
        externalLoadingSupported: false,
        defaultEnabled: false,
      };
      pluginHost.register(fallback);
      pluginHost.setPluginError(fallback.manifest.id, errorMessage);
    }
  }

  if (enabledMap) {
    await pluginHost.syncEnabledPlugins(enabledMap);
  }
  return loaded;
}

export async function installAndLoadExternalPlugin(): Promise<RegisteredPlugin | null> {
  const api = getDesktopApi();
  if (!api || typeof api.installExternalPluginPackage !== 'function') {
    throw new Error('External plugin installer is unavailable.');
  }
  const desc = await api.installExternalPluginPackage();
  if (!desc) return null;
  return registerExternalPluginMetadata(desc);
}

export async function uninstallExternalPluginById(pluginId: string): Promise<void> {
  const api = getDesktopApi();
  await pluginHost.unregister(pluginId);
  if (api && typeof api.uninstallExternalPlugin === 'function') {
    await api.uninstallExternalPlugin({ pluginId });
  }
}