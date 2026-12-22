import type { AppSettings } from './appSettingsService';

type PlainObject = Record<string, unknown>;

const DRAFT_FIELDS = [
  'theme',
  'defaultExchange',
  'candleUpColor',
  'candleDownColor',
  'gridColor',
  'crosshairColor',
  'chartColorsCustomized',
  'profileDirectory',
] as const satisfies readonly (keyof AppSettings)[];

/**
 * Applies what the Application Settings dialog changed (`draft` against the copy it loaded,
 * `base`) to the settings saved now (`latest`). The dialog does not edit alert rules, alert
 * history or the scanner workspace, so those always come from `latest`.
 */
export function mergeSettingsDraft(base: AppSettings, draft: AppSettings, latest: AppSettings): AppSettings {
  const merged: AppSettings = {
    ...latest,
    pluginEnabled: mergeKeys(base.pluginEnabled, draft.pluginEnabled, latest.pluginEnabled),
    pluginConfigurations: mergeKeys(
      base.pluginConfigurations,
      draft.pluginConfigurations,
      latest.pluginConfigurations,
      (baseValue, draftValue, latestValue) =>
        isPlainObject(draftValue) && isPlainObject(latestValue)
          ? mergeKeys(isPlainObject(baseValue) ? baseValue : {}, draftValue, latestValue)
          : draftValue,
    ),
  };
  for (const field of DRAFT_FIELDS) {
    if (draft[field] !== base[field]) {
      Object.assign(merged, { [field]: draft[field] });
    }
  }
  return merged;
}

function mergeKeys<T extends PlainObject>(
  base: T,
  draft: T,
  latest: T,
  mergeValue: (base: unknown, draft: unknown, latest: unknown) => unknown = (_base, draftValue) => draftValue,
): T {
  const merged: PlainObject = { ...latest };
  for (const key of new Set([...Object.keys(base), ...Object.keys(draft)])) {
    if (isSameValue(base[key], draft[key])) continue;
    if (key in draft) {
      merged[key] = mergeValue(base[key], draft[key], latest[key]);
    } else {
      delete merged[key];
    }
  }
  return merged as T;
}

function isPlainObject(value: unknown): value is PlainObject {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isSameValue(left: unknown, right: unknown): boolean {
  return left === right || JSON.stringify(left) === JSON.stringify(right);
}
