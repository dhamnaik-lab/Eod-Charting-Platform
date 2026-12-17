import { useWindowStore, type WindowBounds } from '@/store/windowStore';

/**
 * PW2: opens one of the app's FloatingWindows for a popup that was a blocking dialog.
 * Registers the window once per session (the store keeps its size and position after
 * that), opens and focuses it, and returns the cleanup that closes it. Uses the store's
 * actions directly, not store hooks, so components that call it from a single effect stay
 * usable in the hook-slot test harnesses.
 */
export interface RegisteredWindowConfig {
  id: string;
  title: string;
  width: number;
  height: number;
  minWidth: number;
  minHeight: number;
  /** Saved bounds to start from; a negative or missing x / y means centred. */
  initialBounds?: Partial<WindowBounds> | null;
  /** Called with the new bounds whenever the window is moved or resized (not while maximized). */
  onBoundsChange?: (bounds: WindowBounds) => void;
}

type WindowStoreApi = Pick<typeof useWindowStore, 'getState' | 'subscribe'>;

export function resolveRegisteredWindowBounds(
  config: Pick<RegisteredWindowConfig, 'width' | 'height' | 'minWidth' | 'minHeight' | 'initialBounds'>,
  viewport: { width: number; height: number },
): WindowBounds {
  const saved = config.initialBounds ?? {};
  const width = Math.max(config.minWidth, Number.isFinite(saved.width) ? Number(saved.width) : config.width);
  const height = Math.max(config.minHeight, Number.isFinite(saved.height) ? Number(saved.height) : config.height);
  const x = Number.isFinite(saved.x) && Number(saved.x) >= 0
    ? Number(saved.x)
    : Math.max(0, Math.round((viewport.width - width) / 2));
  const y = Number.isFinite(saved.y) && Number(saved.y) >= 0
    ? Number(saved.y)
    : Math.max(0, Math.round((viewport.height - height) / 3));
  return { x, y, width, height };
}

/**
 * Review item 10: a new window that would open exactly on top of an open one (two settings
 * windows of duplicated tabs share one saved position) is stepped down and right until its
 * top-left corner is free, while it still fits the viewport.
 */
export const REGISTERED_WINDOW_CASCADE_STEP = 28;

export function cascadeRegisteredWindowBounds(
  bounds: WindowBounds,
  occupied: readonly Pick<WindowBounds, 'x' | 'y'>[],
  viewport: { width: number; height: number },
): WindowBounds {
  let { x, y } = bounds;
  for (let step = 0; step < 8 && occupied.some((other) => other.x === x && other.y === y); step += 1) {
    const nextX = x + REGISTERED_WINDOW_CASCADE_STEP;
    const nextY = y + REGISTERED_WINDOW_CASCADE_STEP;
    if (nextX + bounds.width > viewport.width || nextY + bounds.height > viewport.height) break;
    x = nextX;
    y = nextY;
  }
  return x === bounds.x && y === bounds.y ? bounds : { ...bounds, x, y };
}

export function openRegisteredWindow(
  config: RegisteredWindowConfig,
  api: WindowStoreApi = useWindowStore,
  viewport: { width: number; height: number } = {
    width: typeof window !== 'undefined' ? window.innerWidth : 1280,
    height: typeof window !== 'undefined' ? window.innerHeight : 800,
  },
): () => void {
  const store = api.getState();
  const openElsewhere = Object.values(store.windows ?? {})
    .filter((other) => other.id !== config.id && other.isOpen && !other.isMinimized && !other.isMaximized)
    .map((other) => other.bounds);
  store.registerWindow({
    id: config.id,
    title: config.title,
    bounds: cascadeRegisteredWindowBounds(resolveRegisteredWindowBounds(config, viewport), openElsewhere, viewport),
    minWidth: config.minWidth,
    minHeight: config.minHeight,
  });
  store.openWindow(config.id);
  let unsubscribe: (() => void) | null = null;
  if (config.onBoundsChange) {
    let last = api.getState().windows[config.id]?.bounds;
    unsubscribe = api.subscribe((state) => {
      const win = state.windows[config.id];
      if (!win || win.isMaximized || win.bounds === last) return;
      last = win.bounds;
      config.onBoundsChange?.(win.bounds);
    });
  }
  return () => {
    unsubscribe?.();
    api.getState().closeWindow(config.id);
  };
}
