export type RovingOrientation = 'horizontal' | 'vertical';

/**
 * Smooth UI Phase 2 A1: shared roving-tabindex step. Returns the index that should receive focus
 * for `key`, or null when the key is not a navigation key for this orientation (caller then leaves
 * the event alone). Arrows wrap; Home/End jump to the ends. An unknown current index (-1) starts
 * from the first item for forward keys and the last for backward keys.
 */
export function nextRovingIndex(
  current: number,
  key: string,
  count: number,
  orientation: RovingOrientation = 'horizontal',
): number | null {
  if (!Number.isFinite(count) || count <= 0) {
    return null;
  }
  const forwardKey = orientation === 'horizontal' ? 'ArrowRight' : 'ArrowDown';
  const backwardKey = orientation === 'horizontal' ? 'ArrowLeft' : 'ArrowUp';
  if (key === 'Home') return 0;
  if (key === 'End') return count - 1;
  const valid = Number.isInteger(current) && current >= 0 && current < count;
  if (key === forwardKey) return valid ? (current + 1) % count : 0;
  if (key === backwardKey) return valid ? (current - 1 + count) % count : count - 1;
  return null;
}

interface RovingKeyEvent {
  key: string;
  altKey?: boolean;
  ctrlKey?: boolean;
  metaKey?: boolean;
  shiftKey?: boolean;
  target: EventTarget | null;
  currentTarget: EventTarget | null;
  preventDefault: () => void;
  stopPropagation: () => void;
}

/**
 * Moves DOM focus between the `selector` items inside the event's currentTarget container.
 * Disabled items are skipped. Returns the newly focused element, or null if the key was not handled.
 */
export function moveRovingFocus(
  event: RovingKeyEvent,
  selector: string,
  orientation: RovingOrientation,
): HTMLElement | null {
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) {
    return null;
  }
  const container = event.currentTarget as HTMLElement | null;
  const target = event.target as HTMLElement | null;
  if (!container || !target || typeof container.querySelectorAll !== 'function') {
    return null;
  }
  const items = Array.from(container.querySelectorAll<HTMLElement>(selector)).filter(
    (item) => !(item as HTMLButtonElement).disabled,
  );
  const current = items.findIndex((item) => item === target || item.contains(target));
  if (current < 0) {
    return null;
  }
  const next = nextRovingIndex(current, event.key, items.length, orientation);
  if (next === null) {
    return null;
  }
  event.preventDefault();
  event.stopPropagation();
  const element = items[next];
  element?.focus();
  return element ?? null;
}
