/** Keep chart-only shortcuts bound to the explicitly focused viewport, not bubbling child controls. */
export function shouldHandleChartViewportShortcut(
  event: Pick<KeyboardEvent, 'defaultPrevented' | 'target' | 'currentTarget'>,
): boolean {
  return !event.defaultPrevented && event.currentTarget !== null && event.target === event.currentTarget;
}

/** A menu that is over the chart closes by Escape while one of its own entries has the focus. The key is used up. */
export function closeMenuOnEscape(
  event: Pick<KeyboardEvent, 'key' | 'preventDefault' | 'stopPropagation'>,
  close: () => void,
): void {
  if (event.key !== 'Escape') return;
  event.preventDefault();
  event.stopPropagation();
  close();
}

/**
 * Whether the chart takes the keys back when a field or a panel of it closes: from nobody, and from the button that
 * opened the panel. A field, a window or another chart that has them by now keeps them.
 */
export function chartTakesKeysBack(active: EventTarget | null, body: EventTarget, opener: EventTarget | null): boolean {
  return active !== null && (active === body || active === opener);
}
