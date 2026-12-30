import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { OverlayIndicator } from '@/engine/types';
import { IndicatorSettingsDialog } from '@/components/IndicatorSettingsDialog';
import { getModalTabWrapTarget } from '../modalFocusNavigation';
import { hasUnsavedIndicatorSettingsChanges } from '../indicatorSettingsDraftGuard';

const original: Extract<OverlayIndicator, { kind: 'RSI' }> = { id: 'b18-rsi', kind: 'RSI', placement: 'pane', period: 14, source: 'close', color: '#123456' };
const code = readFileSync('src/components/IndicatorSettingsDialog.tsx', 'utf8');

describe('B18 indicator settings modal and dirty-draft protection', () => {
  it('does not request discard when the cloned draft is identical', () => {
    expect(hasUnsavedIndicatorSettingsChanges(original, { ...original }, {})).toBe(false);
  });
  it('detects changed fields and reverted edits without mutating the original', () => {
    const changed = { ...original, period: 21 };
    expect(hasUnsavedIndicatorSettingsChanges(original, changed, {})).toBe(true);
    expect(hasUnsavedIndicatorSettingsChanges(original, { ...changed, period: 14 }, {})).toBe(false);
    expect(original.period).toBe(14);
  });
  it('detects invalid text overrides even if numeric state is unchanged', () => {
    expect(hasUnsavedIndicatorSettingsChanges(original, original, { period: '' })).toBe(true);
    expect(hasUnsavedIndicatorSettingsChanges(original, original, { period: 'invalid' })).toBe(true);
  });
  it('uses existing modal Tab wrapping for backward, forward and outside focus', () => {
    const items = ['reset', 'close', 'field', 'cancel', 'save'];
    expect(getModalTabWrapTarget(items, 'save', false)).toBe('reset');
    expect(getModalTabWrapTarget(items, 'reset', true)).toBe('save');
    expect(getModalTabWrapTarget(items, 'field', false)).toBeNull();
    expect(getModalTabWrapTarget(items, null, false)).toBe('reset');
  });
  it('renders accessible dialog title, modal semantics and the OK, Cancel and Remove actions', () => {
    const html = renderToStaticMarkup(createElement(IndicatorSettingsDialog, {
      indicator: original, onSave: () => undefined, onRemove: () => undefined, onClose: () => undefined,
    }));
    expect(html).toContain('role="dialog"');
    expect(html).toContain('aria-modal="true"');
    expect(html).toContain('aria-labelledby="indicator-settings-title"');
    expect(html).toContain('id="indicator-settings-title"');
    for (const action of ['OK</button>', 'Cancel</button>']) expect(html).toContain(action);
    // Remove is in the Defaults menu, which does nothing before one of its lines is pressed.
    expect(html).toMatch(/aria-haspopup="menu"[^>]*>Defaults/);
    expect(code).toContain("{ kind: 'action', id: 'remove', label: 'Remove from the chart', tone: 'danger' }");
    expect(code).toContain("else if (action === 'remove') onRemove(draft.id);");
  });
  it('routes clean close, dirty Escape, backdrop and Close through one guarded request', () => {
    expect(code).toContain('const requestClose = (afterClose?: () => void) =>');
    expect(code).toContain('if (hasUnsavedChanges)');
    expect(code).toContain('onMouseDown={() => requestClose()}');
    expect(code).toContain('onClick={() => requestClose()}');
    expect(code).toContain("event.key === 'Escape'");
    expect(code).toContain('getModalTabWrapTarget(focusable, document.activeElement');
  });
  it('requires explicit discard confirmation and restores focus after an actual close', () => {
    expect(code).toContain('Discard unsaved indicator changes?');
    expect(code).toContain('Keep editing');
    expect(code).toContain('Discard changes');
    // Discard changes, and Cancel, which says itself that it puts the chart back.
    expect(code.split('onClick={closeNow}').length - 1).toBe(2);
    expect(code).toContain('closeButtonRef.current?.focus()');
    expect(code).toContain('opener.focus()');
    expect(code).toContain('opener.isConnected');
  });
  it('retains numeric Save guard, chart-local Save and floating placement', () => {
    expect(code).toContain('if (hasInvalidNumericInputs)');
    expect(code).not.toContain('saveCandlestickSettings(');
    expect(code).toContain('onSave(draft);');
    expect(code).toContain('useDraggableFloatingWindow({');
    expect(code).toContain('onPointerDown={handlePointerDown}');
  });
});
