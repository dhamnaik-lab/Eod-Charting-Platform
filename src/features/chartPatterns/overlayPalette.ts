/**
 * OV-2 — Theme-aware colours for chart-pattern overlays and chart cards.
 *
 * The overlay colours were fixed values tuned for dark charts, so on a light theme the
 * neutral yellow and the light green were hard to read. A light background now gets darker
 * shades that stay readable on white as lines and as label text. Dark themes keep exactly
 * the colours they had.
 */

export interface PatternOverlayPalette {
  bullish: string;
  bearish: string;
  neutral: string;
  targetReached: string;
  failed: string;
  expired: string;
  target: string;
  stop: string;
  /** Breakout pivot dot on the chart cards. */
  breakoutAccent: string;
}

/** Main-chart colours for dark themes (unchanged from before OV-2). */
export const DARK_PATTERN_OVERLAY_PALETTE: Readonly<PatternOverlayPalette> = {
  bullish: '#20d18b',
  bearish: '#ff5757',
  neutral: '#f0c34e',
  targetReached: '#5a9e82',
  failed: '#a8646a',
  expired: '#7f8a99',
  target: '#22c55e',
  stop: '#ef4444',
  breakoutAccent: '#f59e0b',
};

/** Chart-card colours for dark themes (unchanged from before OV-2). */
export const DARK_PATTERN_CARD_PALETTE: Readonly<PatternOverlayPalette> = {
  bullish: '#10b981',
  bearish: '#ef4444',
  neutral: '#f59e0b',
  targetReached: '#5a9e82',
  failed: '#a8646a',
  expired: '#7f8a99',
  target: '#22c55e',
  stop: '#f87171',
  breakoutAccent: '#f59e0b',
};

/** Light themes: darker shades readable on white, for both the chart and the cards. */
export const LIGHT_PATTERN_OVERLAY_PALETTE: Readonly<PatternOverlayPalette> = {
  bullish: '#047857',
  bearish: '#b91c1c',
  neutral: '#b45309',
  targetReached: '#3f7a62',
  failed: '#9b4a52',
  expired: '#5b6472',
  target: '#15803d',
  stop: '#b91c1c',
  breakoutAccent: '#b45309',
};

/** Parses `#rgb`, `#rrggbb`, `#rrggbbaa`, `rgb()` and `rgba()`; null otherwise. */
export function parseCssColor(color: string | null | undefined): [number, number, number] | null {
  if (!color) return null;
  const value = color.trim().toLowerCase();
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/.exec(value);
  if (hex) {
    const digits = hex[1]!;
    if (digits.length === 3) {
      return [0, 1, 2].map((i) => parseInt(digits[i]! + digits[i]!, 16)) as [number, number, number];
    }
    return [0, 2, 4].map((i) => parseInt(digits.slice(i, i + 2), 16)) as [number, number, number];
  }
  const rgb = /^rgba?\(\s*([\d.]+)\s*[, ]\s*([\d.]+)\s*[, ]\s*([\d.]+)/.exec(value);
  if (rgb) {
    const channels = [rgb[1], rgb[2], rgb[3]].map((part) => Math.max(0, Math.min(255, Number(part))));
    return channels.every((channel) => Number.isFinite(channel))
      ? (channels as [number, number, number])
      : null;
  }
  return null;
}

/** WCAG relative luminance (0 = black, 1 = white). */
export function relativeLuminance([r, g, b]: [number, number, number]): number {
  const linear = (channel: number) => {
    const c = channel / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
}

/** True for a light background. Unknown colours count as dark (the previous behaviour). */
export function isLightBackground(background: string | null | undefined): boolean {
  const rgb = parseCssColor(background);
  return rgb !== null && relativeLuminance(rgb) > 0.4;
}

export function resolvePatternOverlayPalette(background: string | null | undefined): PatternOverlayPalette {
  return { ...(isLightBackground(background) ? LIGHT_PATTERN_OVERLAY_PALETTE : DARK_PATTERN_OVERLAY_PALETTE) };
}

export function resolvePatternCardPalette(background: string | null | undefined): PatternOverlayPalette {
  return { ...(isLightBackground(background) ? LIGHT_PATTERN_OVERLAY_PALETTE : DARK_PATTERN_CARD_PALETTE) };
}
