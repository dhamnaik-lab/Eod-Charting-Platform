import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { chartHistoryCommandForKeys } from '@/features/app/useChartHistoryShortcuts';

const press = (key: string, held: Partial<Record<'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey', boolean>> = {}) =>
  chartHistoryCommandForKeys({ key, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...held });

describe('undo and redo keys', () => {
  it('reads Ctrl+Z, Ctrl+Y and Ctrl+Shift+Z, also with Caps Lock and with the Mac key', () => {
    expect(press('z', { ctrlKey: true })).toBe('undo');
    expect(press('Z', { ctrlKey: true })).toBe('undo');
    expect(press('z', { metaKey: true })).toBe('undo');
    expect(press('y', { ctrlKey: true })).toBe('redo');
    expect(press('Z', { ctrlKey: true, shiftKey: true })).toBe('redo');
  });

  it('leaves other keys alone', () => {
    expect(press('z')).toBeNull();
    expect(press('y')).toBeNull();
    expect(press('z', { ctrlKey: true, altKey: true })).toBeNull();
    expect(press('y', { ctrlKey: true, shiftKey: true })).toBeNull();
    expect(press('x', { ctrlKey: true })).toBeNull();
  });

  it('is switched on once, for the main window', () => {
    const root = readFileSync(resolve(process.cwd(), 'src/RootApp.tsx'), 'utf8');
    expect(root.match(/useChartHistoryShortcuts\(\)/g)).toHaveLength(1);
  });
});
