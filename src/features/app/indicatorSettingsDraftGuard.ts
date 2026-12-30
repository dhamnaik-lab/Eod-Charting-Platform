import type { OverlayIndicator } from '@/engine/types';

/** The same text for the same settings, in whatever order they were set. Absent and undefined are the same. */
function settingsText(value: unknown): string {
  return JSON.stringify(value, (_key, item: unknown) => (typeof item === 'object' && item !== null && !Array.isArray(item)
    ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
    : item));
}

/** Invalid text overrides are unsaved edits even when the last valid number is unchanged. */
export function hasUnsavedIndicatorSettingsChanges(
  original: OverlayIndicator,
  draft: OverlayIndicator,
  numericTextOverrides: Readonly<Record<string, string>>,
): boolean {
  return Object.keys(numericTextOverrides).length > 0 || settingsText(original) !== settingsText(draft);
}
