import { isValidElement, type ReactElement, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// ESC01: Escape closes the toolbar's Chart Patterns settings window and returns focus to
// the button that opened it. Vitest runs in Node (no DOM), so `react` hooks are stubbed
// and the shared useDialogFocus effect runs against a minimal fake document.

const hooks = vi.hoisted(() => ({
  refs: [] as Array<{ current: unknown }>,
  effects: [] as Array<() => void | (() => void)>,
  stateCalls: 0,
  stateOverrides: new Map<number, unknown>(),
  setters: [] as Array<ReturnType<typeof vi.fn>>,
}));

vi.mock('react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react')>();
  return {
    ...actual,
    useState: <T,>(initial: T | (() => T)) => {
      const index = hooks.stateCalls++;
      const value = hooks.stateOverrides.has(index)
        ? hooks.stateOverrides.get(index)
        : typeof initial === 'function' ? (initial as () => T)() : initial;
      const setter = vi.fn();
      hooks.setters[index] = setter;
      return [value as T, setter] as const;
    },
    useRef: <T,>(initial: T) => {
      const ref = { current: initial };
      hooks.refs.push(ref);
      return ref;
    },
    useEffect: (effect: () => void | (() => void)) => {
      hooks.effects.push(effect);
    },
  };
});

import { DEFAULT_TOOLBAR_CHART_PATTERN_PREFERENCES } from '@/features/chartPatterns/toolbarPreferences';
import {
  ToolbarChartPatternSettingsDialog,
  type ToolbarChartPatternSettingsDialogProps,
} from '@/components/ToolbarChartPatternSettingsDialog';

type AnyElement = ReactElement<Record<string, any>>;

function findElement(node: ReactNode, predicate: (element: AnyElement) => boolean): AnyElement | null {
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findElement(child, predicate);
      if (found) return found;
    }
    return null;
  }
  if (!isValidElement<Record<string, any>>(node)) return null;
  if (predicate(node)) return node;
  return node.props.children !== undefined ? findElement(node.props.children, predicate) : null;
}

/** React 18 keeps `ref` on the element, not in its props. */
function elementRef(element: AnyElement): { current: unknown } {
  return (element as unknown as { ref: { current: unknown } }).ref;
}

class FakeHTMLElement {
  isConnected = true;
  parentElement: FakeHTMLElement | null = null;
  focus = vi.fn(() => {
    fakeDocument.activeElement = this;
  });
  querySelectorAll() {
    return [];
  }
  getClientRects() {
    return [{}];
  }
  contains(node: unknown) {
    return node === this;
  }
}

type KeyListener = (event: Record<string, unknown>) => void;
const fakeDocument = {
  activeElement: null as unknown,
  body: {},
  listeners: new Map<string, Set<KeyListener>>(),
  root: null as FakeHTMLElement | null,
  addEventListener(type: string, listener: KeyListener) {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type)!.add(listener);
  },
  removeEventListener(type: string, listener: KeyListener) {
    this.listeners.get(type)?.delete(listener);
  },
  querySelectorAll() {
    return this.root ? [this.root] : [];
  },
  keydown(init: Record<string, unknown>) {
    const event = {
      key: 'Escape',
      defaultPrevented: false,
      isComposing: false,
      shiftKey: false,
      target: this.root,
      preventDefault: vi.fn(),
      stopPropagation: vi.fn(),
      ...init,
    };
    for (const listener of this.listeners.get('keydown') ?? []) listener(event);
    return event;
  },
};

function renderDialog(onClose: () => void, overrides: Partial<ToolbarChartPatternSettingsDialogProps> = {}) {
  const props: ToolbarChartPatternSettingsDialogProps = {
    enabledIds: [],
    autoEnabled: false,
    preferences: DEFAULT_TOOLBAR_CHART_PATTERN_PREFERENCES,
    savedPatternSets: [],
    onChangePreferences: vi.fn(),
    onToggleAuto: vi.fn(),
    search: '',
    onSearchChange: vi.fn(),
    onChangeIds: vi.fn(),
    onClose,
    onScanNow: vi.fn(),
    ...overrides,
  };
  return ToolbarChartPatternSettingsDialog(props) as ReactNode;
}

/** Opens the window from `opener`: renders it, attaches the dialog ref and runs its focus effect. */
function openFrom(opener: FakeHTMLElement, onClose: () => void) {
  const tree = renderDialog(onClose);
  const dialog = findElement(tree, (element) => element.props.role === 'dialog')!;
  const root = new FakeHTMLElement();
  fakeDocument.root = root;
  fakeDocument.activeElement = opener;
  elementRef(dialog).current = root;
  expect(hooks.effects).toHaveLength(1);
  const cleanup = hooks.effects[0]!();
  return { dialog, root, cleanup: cleanup as () => void };
}

beforeEach(() => {
  hooks.refs = [];
  hooks.effects = [];
  hooks.stateCalls = 0;
  hooks.stateOverrides = new Map();
  hooks.setters = [];
  fakeDocument.listeners = new Map();
  fakeDocument.root = null;
  fakeDocument.activeElement = null;
  vi.stubGlobal('document', fakeDocument);
  vi.stubGlobal('HTMLElement', FakeHTMLElement);
  vi.stubGlobal('getComputedStyle', () => ({ zIndex: 'auto', visibility: 'visible' }));
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('ESC01: Chart Patterns settings window and Escape', () => {
  it('marks the window as a modal dialog wired to the shared focus hook', () => {
    const tree = renderDialog(vi.fn());
    const dialog = findElement(tree, (element) => element.props.role === 'dialog')!;
    expect(dialog.props['aria-modal']).toBe('true');
    expect(elementRef(dialog)).toBe(hooks.refs[0]);
  });

  it('closes on Escape and returns focus to the button that opened it', () => {
    const opener = new FakeHTMLElement();
    const onClose = vi.fn();
    const { root, cleanup } = openFrom(opener, onClose);
    expect(root.focus).toHaveBeenCalled();

    const event = fakeDocument.keydown({});
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(event.preventDefault).toHaveBeenCalled();

    // Toolbar unmounts the window on close; the hook's cleanup restores focus.
    cleanup();
    expect(opener.focus).toHaveBeenCalledTimes(1);
    expect(fakeDocument.listeners.get('keydown')?.size ?? 0).toBe(0);
  });

  it('ignores Escape that a field or control has already handled, and other keys', () => {
    const onClose = vi.fn();
    const { cleanup } = openFrom(new FakeHTMLElement(), onClose);
    fakeDocument.keydown({ defaultPrevented: true });
    fakeDocument.keydown({ isComposing: true });
    fakeDocument.keydown({ key: 'Enter' });
    expect(onClose).not.toHaveBeenCalled();
    cleanup();
  });

  it('Escape in the set-name field cancels naming and keeps the window open', () => {
    // useState order in the dialog: setMessage, nameMode, nameDraft, confirmDelete, editedFromSetId.
    hooks.stateOverrides.set(1, 'new');
    const tree = renderDialog(vi.fn());
    const input = findElement(tree, (element) => element.props['aria-label'] === 'New pattern set name')!;
    expect(input).not.toBeNull();
    const event = { key: 'Escape', preventDefault: vi.fn() };
    input.props.onKeyDown(event);
    expect(event.preventDefault).toHaveBeenCalled();
    expect(hooks.setters[1]).toHaveBeenCalledWith(null);
  });
});
