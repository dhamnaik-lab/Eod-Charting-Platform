import { useEffect, useRef, type CSSProperties } from 'react';
import { topModal } from '@/features/app/useDialogFocus';
import {
  AUTO_DRAW_GROUP_LABELS,
  autoDrawGroupCounts,
  autoDrawItemsForGroups,
  type AutoDrawGroup,
  type AutoDrawItem,
} from '@/features/autoDraw';

export interface AutoDrawPanelProps {
  summary: string;
  items: readonly AutoDrawItem[];
  groups: readonly AutoDrawGroup[];
  bottomOffset: number;
  onChangeGroups: (groups: AutoDrawGroup[]) => void;
  onApply: (items: AutoDrawItem[]) => void;
  onCancel: () => void;
}

/**
 * Review item 8: true when the key was pressed inside an app window or dialog that the panel
 * is not part of. That window handles its own Escape (it closes), so the panel leaves the key
 * alone and the preview stays open.
 */
export function isEscapeForAnotherWindow(target: EventTarget | null, panel: Element | null): boolean {
  if (!(target instanceof Element)) return false;
  const owner = target.closest('[role="dialog"], [role="alertdialog"]');
  return Boolean(owner && !(panel && owner.contains(panel)));
}

/**
 * AD2: Auto Draw panel over the chart. Unticking a group hides it from the preview; Apply
 * adds the items as normal drawings. Escape cancels unless a modal is open, a control
 * already handled the key, or the key was pressed inside another window.
 */
export function AutoDrawPanel({ summary, items, groups, bottomOffset, onChangeGroups, onApply, onCancel }: AutoDrawPanelProps) {
  const cancelRef = useRef(onCancel);
  cancelRef.current = onCancel;
  const panelRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const handleKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing || topModal()) return;
      if (isEscapeForAnotherWindow(event.target, panelRef.current)) return;
      event.preventDefault();
      cancelRef.current();
    };
    document.addEventListener('keydown', handleKey);
    return () => document.removeEventListener('keydown', handleKey);
  }, []);

  const counts = autoDrawGroupCounts(items);
  const selectedItems = autoDrawItemsForGroups(items, groups);
  const toggle = (group: AutoDrawGroup) =>
    onChangeGroups(
      counts
        .map((entry) => entry.group)
        .filter((candidate) => (candidate === group ? !groups.includes(group) : groups.includes(candidate))),
    );

  return (
    <div
      ref={panelRef}
      role="region"
      aria-label="Auto Draw"
      data-testid="auto-draw-panel"
      style={{ ...panelStyle, bottom: bottomOffset }}
      onMouseDown={(event) => event.stopPropagation()}
      onWheel={(event) => event.stopPropagation()}
    >
      <div style={headerStyle}>
        <span style={{ fontWeight: 700 }}>Auto Draw (preview)</span>
        <button type="button" aria-label="Cancel Auto Draw" onClick={onCancel} style={closeButtonStyle}>
          ✕
        </button>
      </div>
      <div style={summaryStyle}>{summary}</div>
      <div style={groupListStyle}>
        {counts.map(({ group, count }) => (
          <label
            key={group}
            style={groupRowStyle}
            title={items.filter((item) => item.group === group).map((item) => item.label).join('\n')}
          >
            <input type="checkbox" checked={groups.includes(group)} onChange={() => toggle(group)} />
            <span>
              {AUTO_DRAW_GROUP_LABELS[group]} ({count})
            </span>
          </label>
        ))}
      </div>
      <div style={actionsStyle}>
        <button type="button" style={buttonStyle} onClick={() => onApply([...items])}>
          Apply all ({items.length})
        </button>
        <button
          type="button"
          style={buttonStyle}
          disabled={selectedItems.length === 0}
          onClick={() => onApply(selectedItems)}
        >
          Apply selected ({selectedItems.length})
        </button>
        <button type="button" style={buttonStyle} onClick={onCancel}>
          Cancel
        </button>
      </div>
      <div style={noteStyle}>Drawn by rules from the bars on screen. Not a trading signal.</div>
    </div>
  );
}

const panelStyle: CSSProperties = {
  position: 'absolute',
  left: 10,
  zIndex: 20,
  width: 300,
  padding: '8px 10px',
  borderRadius: 6,
  border: '1px solid var(--border)',
  background: 'var(--bg3)',
  color: 'var(--text)',
  fontSize: 12,
  boxShadow: '0 4px 16px rgba(0, 0, 0, 0.25)',
};
const headerStyle: CSSProperties = { display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 4 };
const closeButtonStyle: CSSProperties = { border: 'none', background: 'transparent', color: 'inherit', cursor: 'pointer', fontSize: 13 };
const summaryStyle: CSSProperties = { marginBottom: 6, lineHeight: 1.35 };
const groupListStyle: CSSProperties = { display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '2px 8px', marginBottom: 8 };
const groupRowStyle: CSSProperties = { display: 'flex', alignItems: 'center', gap: 4, cursor: 'pointer' };
const actionsStyle: CSSProperties = { display: 'flex', gap: 6, flexWrap: 'wrap' };
const buttonStyle: CSSProperties = {
  padding: '3px 8px',
  borderRadius: 4,
  border: '1px solid var(--border)',
  background: 'transparent',
  color: 'inherit',
  cursor: 'pointer',
  fontSize: 12,
};
const noteStyle: CSSProperties = { marginTop: 6, fontSize: 11, opacity: 0.7 };
