import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useChartStore } from '@/store/chartStore';
import { useUiStore } from '@/store/uiStore';

const MENU_WIDTH = 220;

/**
 * Smooth UI 2.1: groups the pattern tools behind one "Patterns" toolbar trigger.
 * The Toolbar keeps owning every action; this component only owns open state, placement and
 * dismissal. Only useState/useRef/useEffect are used so the Toolbar hook-slot harnesses can run it.
 * While closed the items stay in the DOM (hidden) so static markup still exposes their state.
 */
export function ToolbarPatternsMenu({
  activeCount,
  busy = false,
  triggerStyle,
  activeTriggerStyle,
  children,
}: {
  activeCount: number;
  busy?: boolean;
  triggerStyle: CSSProperties;
  activeTriggerStyle: CSSProperties;
  children: ReactNode;
}) {
  const autoDrawPreview = useUiStore((state) => state.autoDrawPreview);
  const activeChartTabId = useChartStore((state) => state.activeChartTabId);
  const autoDrawActive = Boolean(autoDrawPreview && autoDrawPreview.tabId === activeChartTabId);
  const totalActiveCount = activeCount + (autoDrawActive ? 1 : 0);

  const [position, setPosition] = useState<{ left: number; top: number } | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const open = position != null;

  const measure = () => {
    const rect = triggerRef.current?.getBoundingClientRect();
    if (!rect) return null;
    const left = Math.max(4, Math.min(rect.left, window.innerWidth - MENU_WIDTH - 8));
    return { left, top: rect.bottom + 4 };
  };

  useEffect(() => {
    if (!open) return;
    const place = () => {
      const next = measure();
      if (next) setPosition(next);
    };
    const onScroll = (event: Event) => {
      const target = event.target;
      if (target instanceof Node && panelRef.current?.contains(target)) return;
      place();
    };
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target as Node | null;
      if (target && (panelRef.current?.contains(target) || triggerRef.current?.contains(target))) return;
      setPosition(null);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        setPosition(null);
        triggerRef.current?.focus();
      }
    };
    window.addEventListener('resize', place);
    window.addEventListener('scroll', onScroll, true);
    window.addEventListener('mousedown', onPointerDown, true);
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('mousedown', onPointerDown, true);
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [open]);

  const highlighted = open || totalActiveCount > 0;
  const panel = (
    <div
      ref={panelRef}
      className="eod-patterns-menu-panel"
      role="group"
      aria-label="Pattern tools"
      onClick={(event) => {
        if ((event.target as HTMLElement).closest('button')) setPosition(null);
      }}
      style={position ? { ...panelStyle, left: position.left, top: position.top } : panelStyle}
    >
      {children}
    </div>
  );

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        aria-haspopup="true"
        aria-expanded={open}
        onClick={() => setPosition(open ? null : measure())}
        style={{ ...(highlighted ? activeTriggerStyle : triggerStyle), minWidth: 84, gap: 5 }}
        title={totalActiveCount > 0 ? `Pattern tools (${totalActiveCount} active on chart)` : 'Pattern tools'}
      >
        {busy ? 'Scanning...' : 'Patterns'}
        {totalActiveCount > 0 ? <span style={badgeStyle}>{totalActiveCount}</span> : null}
        <span aria-hidden="true">▾</span>
      </button>
      {open && typeof document !== 'undefined' && document.body
        ? createPortal(panel, document.body)
        : <div hidden>{panel}</div>}
    </>
  );
}

const panelStyle: CSSProperties = {
  position: 'fixed',
  zIndex: 4000,
  width: MENU_WIDTH,
  display: 'grid',
  gap: 2,
  padding: 6,
  border: '1px solid var(--border)',
  borderRadius: 'var(--panel-radius)',
  background: 'var(--bg2)',
  boxShadow: 'var(--shadow-lg)',
};

const badgeStyle: CSSProperties = {
  minWidth: 16,
  height: 16,
  padding: '0 4px',
  borderRadius: 8,
  background: 'var(--accent)',
  color: 'var(--accent-contrast)',
  fontSize: 10,
  fontWeight: 700,
  lineHeight: '16px',
  textAlign: 'center',
};
