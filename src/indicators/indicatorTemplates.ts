import type { OverlayIndicator } from '@/engine/types';

/**
 * Settings that the user keeps for a kind of indicator: one default, used when such an indicator is
 * added to a chart, and any number of named templates. They are kept on this PC.
 */

export const INDICATOR_TEMPLATES_KEY = 'eod-chart.indicator-templates.v1';
const MAX_TEMPLATES_PER_KIND = 40;

type SavedSettings = Record<string, unknown>;

export interface IndicatorTemplate {
  id: string;
  name: string;
  kind: string;
  settings: SavedSettings;
}

interface KeptIndicatorSettings {
  defaults: Record<string, SavedSettings>;
  templates: IndicatorTemplate[];
}

/** What belongs to one indicator on one chart, and so never to a default or a template. */
const NOT_KEPT = new Set(['id', 'kind', 'placement', 'visible', 'sourceIndicatorId', 'sourcePlotKey', 'anchorDate', 'anchorIndex']);

function getStorage(): Storage | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage ?? null;
  } catch {
    return null;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function read(): KeptIndicatorSettings {
  try {
    const parsed: unknown = JSON.parse(getStorage()?.getItem(INDICATOR_TEMPLATES_KEY) ?? '{}');
    const kept = isRecord(parsed) ? parsed : {};
    return {
      defaults: Object.fromEntries(
        Object.entries(isRecord(kept.defaults) ? kept.defaults : {}).filter((entry): entry is [string, SavedSettings] => isRecord(entry[1])),
      ),
      templates: (Array.isArray(kept.templates) ? kept.templates : []).filter((item): item is IndicatorTemplate =>
        isRecord(item) && typeof item.id === 'string' && typeof item.name === 'string' && typeof item.kind === 'string' && isRecord(item.settings)),
    };
  } catch {
    return { defaults: {}, templates: [] };
  }
}

/** False when the PC did not keep it, so that the window can say so. */
function write(kept: KeptIndicatorSettings): boolean {
  const storage = getStorage();
  if (!storage) return false;
  try {
    storage.setItem(INDICATOR_TEMPLATES_KEY, JSON.stringify(kept));
    return true;
  } catch {
    return false;
  }
}

function settingsOf(indicator: OverlayIndicator): SavedSettings {
  return JSON.parse(JSON.stringify(Object.fromEntries(
    Object.entries(indicator).filter(([key]) => !NOT_KEPT.has(key)),
  ))) as SavedSettings;
}

/**
 * The indicator with kept settings in place of its own. A setting that the kept ones do not have
 * goes back to `fresh`, a new indicator of the kind, so that nothing of the old style stays behind.
 */
export function withKeptSettings(indicator: OverlayIndicator, fresh: OverlayIndicator, settings: SavedSettings): OverlayIndicator {
  const kept = Object.fromEntries(Object.entries(settings).filter(([key]) => !NOT_KEPT.has(key)));
  const own = Object.fromEntries(Object.entries(indicator).filter(([key]) => NOT_KEPT.has(key)));
  return { ...fresh, ...JSON.parse(JSON.stringify(kept)), ...own } as OverlayIndicator;
}

export function hasIndicatorDefault(kind: string): boolean {
  return read().defaults[kind] !== undefined;
}

export function saveIndicatorDefault(indicator: OverlayIndicator): boolean {
  const kept = read();
  return write({ ...kept, defaults: { ...kept.defaults, [indicator.kind]: settingsOf(indicator) } });
}

export function forgetIndicatorDefault(kind: string): boolean {
  const kept = read();
  const { [kind]: _forgotten, ...defaults } = kept.defaults;
  return write({ ...kept, defaults });
}

/** A new indicator with the user's default for its kind, if there is one. */
export function withIndicatorDefault<T extends OverlayIndicator>(fresh: T): T {
  const settings = read().defaults[fresh.kind];
  return settings ? (withKeptSettings(fresh, fresh, settings) as T) : fresh;
}

export function indicatorTemplates(kind: string): IndicatorTemplate[] {
  return read().templates.filter((template) => template.kind === kind);
}

/** Keeps a template. One of the same name for the same kind is replaced. */
export function saveIndicatorTemplate(name: string, indicator: OverlayIndicator): boolean {
  const label = name.trim().slice(0, 40);
  if (!label) return false;
  const kept = read();
  const isSame = (template: IndicatorTemplate) => template.kind === indicator.kind && template.name.toLowerCase() === label.toLowerCase();
  const others = kept.templates.filter((template) => !isSame(template));
  if (others.filter((template) => template.kind === indicator.kind).length >= MAX_TEMPLATES_PER_KIND) return false;
  const id = kept.templates.find(isSame)?.id ?? `${indicator.kind}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
  return write({ ...kept, templates: [...others, { id, name: label, kind: indicator.kind, settings: settingsOf(indicator) }] });
}

export function deleteIndicatorTemplate(id: string): boolean {
  const kept = read();
  return write({ ...kept, templates: kept.templates.filter((template) => template.id !== id) });
}
