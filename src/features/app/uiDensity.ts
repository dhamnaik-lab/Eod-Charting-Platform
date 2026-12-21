/**
 * Smooth UI Phase 2 D2: app-wide UI density. The chosen density is persisted in the `eod.ui`
 * preference bag and applied as `<html data-ui-density="...">`; `global.css` maps it onto the
 * `--ui-font-size`, `--control-h`, `--row-h` and padding tokens. Pure helpers only (no React).
 */

export type UiDensity = 'compact' | 'normal' | 'large';

export const DEFAULT_UI_DENSITY: UiDensity = 'normal';

export const UI_DENSITY_OPTIONS: ReadonlyArray<{ id: UiDensity; label: string }> = [
  { id: 'compact', label: 'Compact' },
  { id: 'normal', label: 'Normal' },
  { id: 'large', label: 'Large' },
];

/**
 * Pixel offset applied on top of the per-watchlist C1 row height, so the watchlist density
 * (compact/comfortable) stays a relative choice inside the app-wide density.
 */
export const UI_DENSITY_ROW_OFFSETS: Readonly<Record<UiDensity, number>> = {
  compact: -2,
  normal: 0,
  large: 4,
};

export function isUiDensity(value: unknown): value is UiDensity {
  return value === 'compact' || value === 'normal' || value === 'large';
}

export function normalizeUiDensity(value: unknown): UiDensity {
  return isUiDensity(value) ? value : DEFAULT_UI_DENSITY;
}

export function getUiDensityLabel(density: UiDensity): string {
  return UI_DENSITY_OPTIONS.find((option) => option.id === density)?.label ?? 'Normal';
}

/** Applies the density to the document root as `data-ui-density`; `normal` uses the `:root` tokens. */
export function applyUiDensityToElement(
  element: { dataset: Record<string, string | undefined> } | null | undefined,
  density: UiDensity,
): void {
  if (!element) {
    return;
  }
  element.dataset.uiDensity = normalizeUiDensity(density);
}
