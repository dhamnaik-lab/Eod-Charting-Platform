import { create } from 'zustand';
import { rememberWindowPlace, rememberedWindowPlace } from '@/store/windowPlaces';

export interface WindowBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface FloatingWindowState {
  id: string;
  title: string;
  isOpen: boolean;
  isMinimized: boolean;
  isMaximized: boolean;
  zIndex: number;
  bounds: WindowBounds;
  previousBounds?: WindowBounds; // Bounds before maximize
  minWidth: number;
  minHeight: number;
  maxWidth?: number;
  maxHeight?: number;
}

interface WindowStoreState {
  windows: Record<string, FloatingWindowState>;
  activeWindowId: string | null;
  registerWindow: (window: Omit<FloatingWindowState, 'zIndex' | 'isMinimized' | 'isMaximized' | 'isOpen'>) => void;
  unregisterWindow: (id: string) => void;
  openWindow: (id: string) => void;
  closeWindow: (id: string) => void;
  focusWindow: (id: string) => void;
  moveWindow: (id: string, x: number, y: number) => void;
  resizeWindow: (id: string, width: number, height: number) => void;
  maximizeWindow: (id: string) => void;
  restoreWindow: (id: string) => void;
  /** SA-1: un-minimize only; keeps isMaximized and bounds (tray / sidebar restore). */
  unminimizeWindow: (id: string) => void;
  minimizeWindow: (id: string) => void;
  updateWindowBounds: (id: string, bounds: Partial<WindowBounds>) => void;
}

function fitWindowToViewport(bounds: WindowBounds): WindowBounds {
  if (typeof window === 'undefined' || window.innerWidth <= 0 || window.innerHeight <= 0) return bounds;
  const width = Math.min(bounds.width, window.innerWidth);
  const height = Math.min(bounds.height, window.innerHeight);
  return {
    width,
    height,
    x: Math.max(0, Math.min(bounds.x, window.innerWidth - width)),
    y: Math.max(0, Math.min(bounds.y, window.innerHeight - height)),
  };
}

/** UX-13: where the person left the window, or its own place the first time. */
function placeOfWindow({ id, bounds, minWidth, minHeight, maxWidth, maxHeight }: Pick<
  FloatingWindowState, 'id' | 'bounds' | 'minWidth' | 'minHeight' | 'maxWidth' | 'maxHeight'
>): WindowBounds {
  const left = rememberedWindowPlace(id);
  if (!left) return bounds;
  return {
    ...left,
    width: Math.min(Math.max(left.width, minWidth), maxWidth ?? Infinity),
    height: Math.min(Math.max(left.height, minHeight), maxHeight ?? Infinity),
  };
}

export const useWindowStore = create<WindowStoreState>((set, get) => ({
  windows: {},
  activeWindowId: null,

  registerWindow: (windowConfig) =>
    set((state) => {
      if (state.windows[windowConfig.id]) return state;

      const maxZIndex = Object.values(state.windows).reduce((max, w) => Math.max(max, w.zIndex), 300);

      return {
        windows: {
          ...state.windows,
          [windowConfig.id]: {
            ...windowConfig,
            bounds: fitWindowToViewport(placeOfWindow(windowConfig)),
            isOpen: false,
            isMinimized: false,
            isMaximized: false,
            zIndex: maxZIndex + 1,
          },
        },
      };
    }),

  unregisterWindow: (id) =>
    set((state) => {
      if (!state.windows[id]) return state;
      const { [id]: _, ...remainingWindows } = state.windows;
      return {
        windows: remainingWindows,
        activeWindowId: state.activeWindowId === id ? null : state.activeWindowId,
      };
    }),

  openWindow: (id) => {
    if (!get().windows[id]) return;
    get().focusWindow(id);
    set((state) => ({
      windows: {
        ...state.windows,
        [id]: { ...state.windows[id], isOpen: true, isMinimized: false },
      },
    }));
  },

  closeWindow: (id) =>
    set((state) => {
      if (!state.windows[id]) return state;
      return {
        windows: {
          ...state.windows,
          [id]: { ...state.windows[id], isOpen: false },
        },
      };
    }),

  focusWindow: (id) =>
    set((state) => {
      if (!state.windows[id]) return state;

      // Re-rank instead of increasing forever into the modal/confirmation tiers.
      const ordered = Object.values(state.windows).filter(win => win.id !== id).sort((a, b) => a.zIndex - b.zIndex);
      ordered.push(state.windows[id]);
      return {
        activeWindowId: id,
        windows: Object.fromEntries(ordered.map((win, index) => [win.id, { ...win, zIndex: 301 + index }])),
      };
    }),

  moveWindow: (id, x, y) => {
    set((state) => {
      if (!state.windows[id]) return state;
      return {
        windows: {
          ...state.windows,
          [id]: {
            ...state.windows[id],
            bounds: { ...state.windows[id].bounds, x, y },
          },
        },
      };
    });
    const moved = get().windows[id];
    if (moved) rememberWindowPlace(id, moved.bounds);
  },

  resizeWindow: (id, width, height) => {
    set((state) => {
      const win = state.windows[id];
      if (!win) return state;

      let nextWidth = Math.max(win.minWidth, width);
      let nextHeight = Math.max(win.minHeight, height);

      if (win.maxWidth) nextWidth = Math.min(nextWidth, win.maxWidth);
      if (win.maxHeight) nextHeight = Math.min(nextHeight, win.maxHeight);

      return {
        windows: {
          ...state.windows,
          [id]: {
            ...win,
            bounds: fitWindowToViewport({
              ...win.bounds,
              width: nextWidth,
              height: nextHeight,
            }),
          },
        },
      };
    });
    const resized = get().windows[id];
    if (resized) rememberWindowPlace(id, resized.bounds);
  },

  maximizeWindow: (id) =>
    set((state) => {
      const window = state.windows[id];
      if (!window || window.isMaximized) return state;

      return {
        windows: {
          ...state.windows,
          [id]: {
            ...window,
            isMaximized: true,
            isMinimized: false,
            previousBounds: { ...window.bounds },
          },
        },
      };
    }),

  restoreWindow: (id) =>
    set((state) => {
      const window = state.windows[id];
      if (!window) return state;

      return {
        windows: {
          ...state.windows,
          [id]: {
            ...window,
            isMaximized: false,
            isMinimized: false,
            bounds: fitWindowToViewport(window.previousBounds ?? window.bounds),
          },
        },
      };
    }),

  unminimizeWindow: (id) =>
    set((state) => {
      const window = state.windows[id];
      if (!window || !window.isMinimized) return state;
      return {
        windows: {
          ...state.windows,
          [id]: { ...window, isMinimized: false },
        },
      };
    }),

  minimizeWindow: (id) =>
    set((state) => {
      if (!state.windows[id]) return state;
      return {
        windows: {
          ...state.windows,
          [id]: { ...state.windows[id], isMinimized: true },
        },
      };
    }),

  updateWindowBounds: (id, newBounds) =>
    set((state) => {
      if (!state.windows[id]) return state;
      return {
        windows: {
          ...state.windows,
          [id]: {
            ...state.windows[id],
            bounds: fitWindowToViewport({ ...state.windows[id].bounds, ...newBounds }),
          },
        },
      };
    }),
}));

/**
 * Review item 2: a mounted FloatingWindow registers its own close (the host's onClose, which
 * also clears the host's "open" state and keeps any unsaved-changes guard). The window tray
 * closes through it, so the host does not keep thinking the window is open and the window
 * can be opened again. Kept outside the store state: handlers are not data to persist.
 */
const windowCloseHandlers = new Map<string, () => void>();

export function registerWindowCloseHandler(id: string, handler: () => void): () => void {
  windowCloseHandlers.set(id, handler);
  return () => {
    if (windowCloseHandlers.get(id) === handler) windowCloseHandlers.delete(id);
  };
}

/**
 * Close a window the way its own ✕ does. A minimized window is restored first, so a
 * "Discard unsaved changes?" question from the host is visible. Falls back to the store's
 * plain close when no window has registered a handler.
 */
export function requestWindowClose(id: string, api: Pick<typeof useWindowStore, 'getState'> = useWindowStore): void {
  const handler = windowCloseHandlers.get(id);
  if (!handler) {
    api.getState().closeWindow(id);
    return;
  }
  const store = api.getState();
  if (store.windows[id]?.isMinimized) store.unminimizeWindow(id);
  handler();
}

/**
 * Review item 4: opening a window that is already open brings it back (restores it if
 * minimized and puts it in front) instead of doing nothing. Returns true when the window was
 * already open, so a host can skip work that would reset the open window (such as a draft).
 */
export function raiseOpenWindow(id: string, api: Pick<typeof useWindowStore, 'getState'> = useWindowStore): boolean {
  const store = api.getState();
  const win = store.windows[id];
  if (!win?.isOpen) return false;
  if (win.isMinimized) store.unminimizeWindow(id);
  api.getState().focusWindow(id);
  return true;
}
