// Where the person put each window, kept on this PC (UX-13). Only a window
// that was moved or resized by hand is remembered.

import type { WindowBounds } from '@/store/windowStore';

export const WINDOW_PLACES_KEY = 'eod-chart.window-places.v1';
const WRITE_DELAY_MS = 300;
const MAX_WINDOWS = 80;

/** A window of one chart, such as its drawing properties, has one place for all charts. */
function placeKey(id: string): string {
  return id.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, '*');
}

function storage(): Storage | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage ?? null;
  } catch {
    return null;
  }
}

function isBounds(value: unknown): value is WindowBounds {
  if (typeof value !== 'object' || value === null) return false;
  const { x, y, width, height } = value as Record<string, unknown>;
  return [x, y, width, height].every((item) => typeof item === 'number' && Number.isFinite(item))
    && (width as number) > 0 && (height as number) > 0;
}

function readPlaces(): Record<string, WindowBounds> {
  try {
    const kept: unknown = JSON.parse(storage()?.getItem(WINDOW_PLACES_KEY) ?? '{}');
    if (typeof kept !== 'object' || kept === null || Array.isArray(kept)) return {};
    return Object.fromEntries(Object.entries(kept).filter((entry): entry is [string, WindowBounds] => isBounds(entry[1])));
  } catch {
    return {};
  }
}

const waiting = new Map<string, WindowBounds>();
let timer: ReturnType<typeof setTimeout> | null = null;

function writeWaiting(): void {
  timer = null;
  const places = readPlaces();
  for (const [key, bounds] of waiting) {
    // The newest is last, so that the oldest go first when there are too many.
    delete places[key];
    places[key] = { x: Math.round(bounds.x), y: Math.round(bounds.y), width: Math.round(bounds.width), height: Math.round(bounds.height) };
  }
  waiting.clear();
  try {
    storage()?.setItem(WINDOW_PLACES_KEY, JSON.stringify(Object.fromEntries(Object.entries(places).slice(-MAX_WINDOWS))));
  } catch {
    // The window opens where it always did.
  }
}

/** Called while a window is dragged, so the write waits for the hand to rest. */
export function rememberWindowPlace(id: string, bounds: WindowBounds): void {
  if (!storage()) return;
  waiting.set(placeKey(id), { ...bounds });
  if (timer !== null) clearTimeout(timer);
  timer = setTimeout(writeWaiting, WRITE_DELAY_MS);
}

export function rememberedWindowPlace(id: string): WindowBounds | null {
  const key = placeKey(id);
  return waiting.get(key) ?? readPlaces()[key] ?? null;
}
