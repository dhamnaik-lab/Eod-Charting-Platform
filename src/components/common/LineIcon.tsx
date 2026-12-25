import type { CSSProperties } from 'react';

// Drawn icons in the color of the text beside them (UX-14). An emoji looks
// different on each PC and does not follow the theme.

const PATHS = {
  search: 'M7 2.5a4.5 4.5 0 1 0 0 9a4.5 4.5 0 0 0 0-9M10.4 10.4L14 14',
  calendar: 'M2.5 3.5h11v10h-11zM2.5 6.5h11M5.5 2v3M10.5 2v3',
  bell: 'M4 11V7a4 4 0 0 1 8 0v4l1.2 1.5H2.8zM6.7 14.2h2.6',
  edit: 'M3 13l.6-2.8L10.8 3l2.2 2.2l-7.2 7.2zM9.4 4.4l2.2 2.2',
  merge: 'M3 3l5 5l5-5M8 8v6',
  import: 'M8 2v7.5M5 6.8l3 3l3-3M2.5 11.5v2h11v-2',
  signal: 'M8 9.2a1.2 1.2 0 1 0 0-2.4a1.2 1.2 0 0 0 0 2.4M5.2 10.8a4 4 0 0 1 0-5.6M10.8 5.2a4 4 0 0 1 0 5.6M3 13a7 7 0 0 1 0-10M13 3a7 7 0 0 1 0 10',
  clock: 'M8 2a6 6 0 1 0 0 12A6 6 0 0 0 8 2M8 4.8V8l2.4 1.6',
  star: 'M8 2l1.8 3.8l4.2.5l-3.1 2.9l.8 4.1L8 11.3l-3.7 2l.8-4.1L2 6.3l4.2-.5z',
  layout: 'M2.5 3h11v10h-11zM8.5 3v10M8.5 8h5',
  plus: 'M8 3v10M3 8h10',
  single: 'M2.5 3h11v10h-11z',
  grid: 'M2.5 3h11v10h-11zM8 3v10M2.5 8h11',
  curve: 'M2 12c2.5 0 2.5-8 5-8s2.5 6 4 6s1.5-2.5 3-3.5',
  compare: 'M2.5 5h10M10 2.5L12.5 5L10 7.5M13.5 11h-10M6 8.5L3.5 11L6 13.5',
  chart: 'M2.5 2.5v11h11M5 10.5l2.5-3.5l2 2l3.5-4.5',
  bars: 'M3 13.5V9M6.3 13.5V5M9.7 13.5V7.5M13 13.5V2.5',
  crosshair: 'M8 1.5v13M1.5 8h13M8 4.5a3.5 3.5 0 1 0 0 7a3.5 3.5 0 0 0 0-7',
  sidebar: 'M2.5 3h11v10h-11zM6.5 3v10',
  statusbar: 'M2.5 3h11v10h-11zM2.5 10.5h11',
  folder: 'M2 12.5v-9h4l1.5 1.5H14v7.5z',
  sparkle: 'M8 2l1.4 4.6L14 8l-4.6 1.4L8 14l-1.4-4.6L2 8l4.6-1.4z',
  save: 'M3 3h8l2 2v8H3zM5.5 3v3.5h5V3M5.5 13V9.5h5V13',
  close: 'M4 4l8 8M12 4l-8 8',
  trash: 'M3 4.5h10M6 4.5v-2h4v2M4.5 4.5l.7 9h5.6l.7-9M6.8 7v4M9.2 7v4',
  scale: 'M8 2.5v11M5 13.5h6M3 4.5h10M3 4.5L1.5 9h3zM13 4.5L11.5 9h3z',
  settings: 'M2.5 5h6M11.5 5h2M10 3.5v3M2.5 11h2M7.5 11h6M6 9.5v3',
  keyboard: 'M1.5 4h13v8h-13zM4 6.5h.01M6.7 6.5h.01M9.3 6.5h.01M12 6.5h.01M5 9.5h6',
  help: 'M8 2a6 6 0 1 0 0 12A6 6 0 0 0 8 2M6.3 6.3a1.7 1.7 0 1 1 2.5 1.5c-.6.3-.8.7-.8 1.2M8 11.2v.01',
  info: 'M8 2a6 6 0 1 0 0 12A6 6 0 0 0 8 2M8 7.3v3.7M8 5v.01',
  check: 'M2.5 3h11v10h-11zM5 8l2.2 2.2L11 6',
  plugin: 'M6 2.5v3M10 2.5v3M4 5.5h8v3a4 4 0 0 1-8 0zM8 12.5v1.5',
  command: 'M3 4l4 4l-4 4M8.5 12h4.5',
  ban: 'M8 2a6 6 0 1 0 0 12A6 6 0 0 0 8 2M3.8 3.8l8.4 8.4',
  building: 'M3.5 13.5v-11h9v11M2 13.5h12M6 5.5h1M9 5.5h1M6 8.5h1M9 8.5h1M7 13.5v-2.5h2v2.5',
  file: 'M4 2h5l3 3v9H4zM9 2v3h3',
  window: 'M2.5 3h11v10h-11zM2.5 6h11',
  up: 'M2.5 12l4-4.5l2.5 2.5l4.5-6M10 4h3.5v3.5',
  down: 'M2.5 4l4 4.5l2.5-2.5l4.5 6M10 12h3.5V8.5',
  high: 'M2.5 3h11M8 13.5V6M5 8.5l3-3l3 3',
  low: 'M2.5 13h11M8 2.5V10M5 7.5l3 3l3-3',
} as const;

export type LineIconName = keyof typeof PATHS;

/** The emoji that a plugin may still name for its command or window. */
const EMOJI_ICONS: Readonly<Record<string, LineIconName>> = {
  '🏢': 'building', '📥': 'import', '⭐': 'star', '🧩': 'plugin', '🔍': 'search', '📊': 'bars', '📁': 'folder',
};

export function isLineIconName(name: string): name is LineIconName {
  return Object.prototype.hasOwnProperty.call(PATHS, name);
}

/** The icon of this name. A name that is not drawn here, such as a plugin's own sign, is shown as text. */
export function LineIcon({ name, size = 16, style }: { name: string; size?: number; style?: CSSProperties }) {
  const known = isLineIconName(name) ? name : EMOJI_ICONS[name.replace(/\uFE0F/g, '')];
  if (!known) return <span aria-hidden="true" style={style}>{name}</span>;
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.3}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      data-line-icon={known}
      style={{ display: 'inline-block', verticalAlign: '-0.15em', flexShrink: 0, ...style }}
    >
      <path d={PATHS[known]} />
    </svg>
  );
}
