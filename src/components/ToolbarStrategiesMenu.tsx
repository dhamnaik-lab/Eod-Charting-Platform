import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import type { ChartIndicator } from '@/engine/types';
import {
  INDICATOR_CATALOG,
  getIndicatorSubcategory,
  type IndicatorCatalogItem,
} from '@/indicators/catalog';

const MENU_WIDTH = 240;

const STRATEGY_ITEMS: readonly IndicatorCatalogItem[] = INDICATOR_CATALOG
  .filter((item) => getIndicatorSubcategory(item.kind, item.placement) === 'strategies')
  .slice()
  .sort((a, b) => a.label.localeCompare(b.label));

/**
 * Groups the chart-plottable strategies behind one "Strategies" toolbar trigger.
 * Mirrors ToolbarPatternsMenu: only useState/useRef/useEffect are used so the Toolbar
 * hook-slot harnesses can run it. While closed the items stay in the DOM (hidden).
 */
export function ToolbarStrategiesMenu({
  activeIndicators,
  onToggleStrategy,
  triggerStyle,
  activeTriggerStyle,
}: {
  activeIndicators: readonly ChartIndicator[];
  onToggleStrategy: (item: IndicatorCatalogItem) => void;
  triggerStyle: CSSProperties;
  activeTriggerStyle: CSSProperties;
}) {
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

  const activeKinds = new Set(activeIndicators.map((ind) => ind.kind));
  const activeCount = STRATEGY_ITEMS.filter((item) => activeKinds.has(item.kind)).length;
  const highlighted = open || activeCount > 0;

  const panel = (
    <div
      ref={panelRef}
      className="eod-strategies-menu-panel"
      role="group"
      aria-label="Chart strategies"
      onClick={(event) => {
        if ((event.target as HTMLElement).closest('button')) setPosition(null);
      }}
      style={position ? { ...panelStyle, left: position.left, top: position.top } : panelStyle}
    >
      {STRATEGY_ITEMS.map((item) => {
        const active = activeKinds.has(item.kind);
        return (
          <button
            key={item.id}
            type="button"
            aria-pressed={active}
            title={item.description}
            onClick={() => onToggleStrategy(item)}
            style={{
              ...(active ? activeTriggerStyle : triggerStyle),
              width: '100%',
              justifyContent: 'flex-start',
              textAlign: 'left',
            }}
          >
            {item.label}
          </button>
        );
      })}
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
        style={{ ...(highlighted ? activeTriggerStyle : triggerStyle), minWidth: 88, gap: 5 }}
        title={activeCount > 0 ? `Chart strategies (${activeCount} active on chart)` : 'Plot chart strategies directly (no backtest run needed)'}
      >
        Strategies
        {activeCount > 0 ? <span style={badgeStyle}>{activeCount}</span> : null}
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
