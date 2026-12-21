import { describe, expect, it, vi } from 'vitest';
import { moveRovingFocus, nextRovingIndex } from '@/features/app/rovingFocus';

describe('A1: nextRovingIndex', () => {
  it('wraps horizontal arrows and ignores vertical arrows', () => {
    expect(nextRovingIndex(0, 'ArrowRight', 3)).toBe(1);
    expect(nextRovingIndex(2, 'ArrowRight', 3)).toBe(0);
    expect(nextRovingIndex(0, 'ArrowLeft', 3)).toBe(2);
    expect(nextRovingIndex(1, 'ArrowDown', 3)).toBeNull();
    expect(nextRovingIndex(1, 'ArrowUp', 3)).toBeNull();
  });

  it('wraps vertical arrows and ignores horizontal arrows', () => {
    expect(nextRovingIndex(0, 'ArrowDown', 4, 'vertical')).toBe(1);
    expect(nextRovingIndex(3, 'ArrowDown', 4, 'vertical')).toBe(0);
    expect(nextRovingIndex(0, 'ArrowUp', 4, 'vertical')).toBe(3);
    expect(nextRovingIndex(1, 'ArrowRight', 4, 'vertical')).toBeNull();
  });

  it('jumps to ends with Home/End in either orientation', () => {
    expect(nextRovingIndex(2, 'Home', 5)).toBe(0);
    expect(nextRovingIndex(2, 'End', 5)).toBe(4);
    expect(nextRovingIndex(2, 'Home', 5, 'vertical')).toBe(0);
    expect(nextRovingIndex(2, 'End', 5, 'vertical')).toBe(4);
  });

  it('handles an unknown current index and empty or non-navigation input', () => {
    expect(nextRovingIndex(-1, 'ArrowRight', 3)).toBe(0);
    expect(nextRovingIndex(-1, 'ArrowLeft', 3)).toBe(2);
    expect(nextRovingIndex(0, 'ArrowRight', 0)).toBeNull();
    expect(nextRovingIndex(0, 'Enter', 3)).toBeNull();
    expect(nextRovingIndex(0, 'Tab', 3)).toBeNull();
  });
});

describe('A1: moveRovingFocus', () => {
  function setup(key: string, startIndex: number, disabledIndex = -1, modifiers: Record<string, boolean> = {}) {
    const items = [0, 1, 2].map((index) => ({
      disabled: index === disabledIndex,
      focus: vi.fn(),
      contains: vi.fn(() => false),
    }));
    const container = { querySelectorAll: vi.fn(() => items) };
    const event = {
      key,
      ...modifiers,
      target: items[startIndex],
      currentTarget: container,
      preventDefault: vi.fn(),
      stopPropagation: vi.fn(),
    };
    const moved = moveRovingFocus(event as never, '.item', 'vertical');
    return { items, event, moved };
  }

  it('focuses the next item and consumes the event', () => {
    const { items, event, moved } = setup('ArrowDown', 0);
    expect(items[1].focus).toHaveBeenCalledOnce();
    expect(moved).toBe(items[1]);
    expect(event.preventDefault).toHaveBeenCalledOnce();
    expect(event.stopPropagation).toHaveBeenCalledOnce();
  });

  it('skips disabled items', () => {
    const { items } = setup('ArrowDown', 0, 1);
    expect(items[2].focus).toHaveBeenCalledOnce();
  });

  it('leaves non-navigation keys and modified keys untouched', () => {
    for (const run of [setup('Enter', 0), setup('ArrowDown', 0, -1, { shiftKey: true })]) {
      expect(run.moved).toBeNull();
      expect(run.event.preventDefault).not.toHaveBeenCalled();
      expect(run.event.stopPropagation).not.toHaveBeenCalled();
    }
  });
});
