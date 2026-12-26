import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { ChartTabState } from '@/store/chartStoreTypes';
import { useChartStore } from '@/store/chartStore';
import { moveRovingFocus } from '@/features/app/rovingFocus';
import { clampChartTabContextMenuPosition } from '@/features/charts/chartTabContextMenuLayout';
import { chartGroupHasRoom } from '@/features/workspace/chartGroupActions';
import { TAB_FULL_MESSAGE, chartGroupAutoName, findChartGroup, type ChartGroupState } from '@/features/workspace/chartGroups';
import { useChartHover } from '@/features/charts/chartHoverStore';
import { changeReferenceOf } from '@/engine/barChange';
import { isIntradayChartTimeframe } from '@/engine/chartTimeframeKind';
import { chartTabTimeframeLabel, chartTimeframeTooltip } from '@/features/charts/chartTimeFrameMenu';
import { intradayChangeTooltip } from '@/features/charts/intradayPreviousClose';
import { resolveExchangeProfile } from '@/plugins/exchangeProfiles';

interface TileHeaderProps {
  tab: ChartTabState;
  isActive?: boolean;
  isMaximized?: boolean;
}

/** UX-26: the name of a tab in the "Move to another tab" list. */
export function chartGroupMenuLabel(group: ChartGroupState, chartTabs: readonly ChartTabState[]): string {
  const first = chartTabs.find((tab) => tab.id === group.chartIds[0]);
  if (group.title) return group.title;
  const several = chartGroupAutoName(group, first);
  if (several) return several;
  return [first?.instrument?.symbol ?? first?.title ?? 'Chart', first ? chartTabTimeframeLabel(first) : ''].filter(Boolean).join(' ');
}

export function TileHeader({ tab, isActive = false, isMaximized = false }: TileHeaderProps) {
  const activateChartTab = useChartStore((state) => state.activateChartTab);
  const toggleChartMaximize = useChartStore((state) => state.toggleChartMaximize);
  // UX-26: the x closes only this chart. The last chart of a tab closes the tab.
  const closeChart = useChartStore((state) => state.closeChart);
  const canCloseChartTab = useChartStore((state) => (state.chartTabs?.length ?? 0) > 1);
  const chartGroups = useChartStore((state) => state.chartGroups);
  const moveChartInGroup = useChartStore((state) => state.moveChartInGroup);
  const moveChartToNewGroup = useChartStore((state) => state.moveChartToNewGroup);
  const moveChartToGroup = useChartStore((state) => state.moveChartToGroup);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const menuButtonRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const ownGroup = findChartGroup(chartGroups, tab.id);
  const placeInGroup = ownGroup ? ownGroup.chartIds.indexOf(tab.id) : -1;
  const otherGroups = (chartGroups ?? []).filter((group) => group !== ownGroup);

  useEffect(() => {
    if (!menu) return;
    // The menu of a chart low on the screen would run below the window. Now that it is drawn, its
    // size is known, and it is moved up or left until the whole of it is inside.
    const drawn = menuRef.current?.getBoundingClientRect();
    if (drawn) {
      const inside = clampChartTabContextMenuPosition(menu.x, menu.y, window.innerWidth, window.innerHeight, drawn);
      if (inside.x !== menu.x || inside.y !== menu.y) {
        setMenu(inside);
        return;
      }
    }
    menuRef.current?.querySelector<HTMLElement>('[role="menuitem"]:not(:disabled)')?.focus();
    const close = () => setMenu(null);
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        setMenu(null);
        menuButtonRef.current?.focus();
      } else if (event.key === 'Tab') {
        setMenu(null);
      }
    };
    window.addEventListener('mousedown', close);
    window.addEventListener('blur', close);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('mousedown', close);
      window.removeEventListener('blur', close);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [menu]);

  const toggleMenu = () => {
    if (menu) {
      setMenu(null);
      return;
    }
    const rect = menuButtonRef.current?.getBoundingClientRect();
    setMenu(clampChartTabContextMenuPosition(rect?.left ?? 0, rect?.bottom ?? 0, window.innerWidth, window.innerHeight));
  };
  const menuItems: Array<{ key: string; label: string; disabled?: boolean; title?: string; separatorBefore?: boolean; run: () => void }> = [
    // UX-28: a small chart shows only this menu button, so the menu holds maximize and close too.
    { key: 'maximize', label: isMaximized ? 'Restore tiled charts' : 'Maximize chart', run: () => toggleChartMaximize(tab.id) },
    { key: 'close', label: 'Close this chart', disabled: !canCloseChartTab, run: () => closeChart(tab.id) },
    { key: 'left', label: 'Move left', separatorBefore: true, disabled: placeInGroup <= 0, run: () => moveChartInGroup(tab.id, -1) },
    {
      key: 'right', label: 'Move right',
      disabled: placeInGroup < 0 || placeInGroup >= (ownGroup?.chartIds.length ?? 0) - 1,
      run: () => moveChartInGroup(tab.id, 1),
    },
    {
      key: 'new', label: 'Move to a new tab',
      disabled: (ownGroup?.chartIds.length ?? 0) <= 1,
      run: () => moveChartToNewGroup(tab.id),
    },
  ];
  const chartTabsForLabels = menu ? useChartStore.getState().chartTabs : [];
  const hoverBar = useChartHover(tab);
  const latestBar = tab.displayBars[tab.displayBars.length - 1] ?? null;
  const bar = hoverBar ?? latestBar;
  const symbol = tab.instrument?.symbol ?? '---';
  const exchange = tab.instrument?.exchange ?? '--';
  const timeframeLabel = chartTabTimeframeLabel(tab);
  const suppressPrevCloseFallback =
    resolveExchangeProfile(tab.instrument?.exchange).suppressPrevCloseFallback === true;
  const intraday = isIntradayChartTimeframe(tab.timeframe);
  const referenceClose = bar
    ? changeReferenceOf(bar, { intraday, suppressOpenFallback: suppressPrevCloseFallback })
    : null;
  const priceLabel = bar ? bar.close.toFixed(2) : '--';
  const change = bar && referenceClose !== null ? bar.close - referenceClose : null;
  const changePct =
    change !== null && referenceClose !== null && referenceClose !== 0 ? (change / referenceClose) * 100 : null;
  const isUp = (change ?? 0) >= 0;

  return (
    <div className="eod-tile-header" style={tileHeaderStyle(isActive)} onClick={() => activateChartTab(tab.id)}>
      <div className="eod-tile-group" style={{ ...tileGroupStyle, ...tileIdentityGroupStyle }}>
        {isActive ? <span className="eod-tile-wide" style={activeDotStyle} title="Active Chart" /> : null}
        <span style={tileSymbolStyle} title={tab.instrument ? `${exchange}:${symbol}` : undefined}>{symbol}</span>
        <span className="eod-tile-wide" style={tileBadgeStyle}>{exchange}</span>
        {timeframeLabel ? (
          <span data-tile-timeframe style={tileTimeframeStyle} title={chartTimeframeTooltip(tab.timeframe)}>{timeframeLabel}</span>
        ) : null}
      </div>

      <div className="eod-tile-group" style={{ ...tileGroupStyle, ...tilePriceGroupStyle }}>
        <span className="eod-tile-roomy" style={tilePriceStyle}>{priceLabel}</span>
        <span title={intraday && bar ? intradayChangeTooltip(bar) : undefined} style={change === null ? { ...tileChangeStyle(isUp), color: 'var(--text-dim)' } : tileChangeStyle(isUp)}>
          {change === null ? (bar ? 'Change unavailable' : '--') : (
            <>
              <span className="eod-tile-wide">{`${formatSigned(change)} (${formatSigned(changePct ?? 0)}%)`}</span>
              <span className="eod-tile-narrow">{`${formatSigned(changePct ?? 0)}%`}</span>
            </>
          )}
        </span>
      </div>
      <button type="button" data-tile-control="maximize" className="eod-tile-roomy" style={tileControlStyle}
        title={isMaximized ? 'Restore tiled charts' : 'Maximize chart'}
        aria-label={isMaximized ? `Restore ${symbol} chart` : `Maximize ${symbol} chart`}
        onClick={(event) => { event.stopPropagation(); toggleChartMaximize(tab.id); }}>
        {isMaximized ? '❐' : '□'}
      </button>
      {canCloseChartTab ? (
        <button type="button" data-tile-control="close" className="eod-tile-roomy" style={tileControlStyle}
          title="Close this chart" aria-label={`Close ${symbol} chart`}
          onClick={(event) => { event.stopPropagation(); closeChart(tab.id); }}>
          ×
        </button>
      ) : null}
      <button ref={menuButtonRef} type="button" data-tile-control="menu" style={tileControlStyle}
        title="Maximize, close or move this chart" aria-label={`Menu of ${symbol} chart`}
        aria-haspopup="menu" aria-expanded={menu !== null}
        onMouseDown={(event) => event.stopPropagation()}
        onClick={(event) => { event.stopPropagation(); toggleMenu(); }}>
        ⋯
      </button>
      {/* UX-28: drawn on the page itself. The header is a size container, and a chart cuts off what
          stands outside it, so a menu drawn inside the header could be placed wrongly or cut off. */}
      {menu && typeof document !== 'undefined' && document.body ? createPortal(
        <div ref={menuRef} role="menu" aria-label="Chart menu" style={tileMenuStyle(menu.x, menu.y)}
          onMouseDown={(event) => event.stopPropagation()}
          onClick={(event) => event.stopPropagation()}
          onKeyDown={(event) => moveRovingFocus(event, '[role="menuitem"]', 'vertical')}>
          {menuItems.map((item) => (
            <div key={item.key}>
              {item.separatorBefore ? <div role="separator" style={tileMenuDividerStyle} /> : null}
              <button type="button" role="menuitem" data-tile-control="menu-item"
                disabled={item.disabled} title={item.title} style={tileMenuItemStyle(item.disabled)}
                onClick={() => { setMenu(null); item.run(); }}>
                {item.label}
              </button>
            </div>
          ))}
          <div role="separator" style={tileMenuDividerStyle} />
          <div style={tileMenuHeadingStyle}>Move to another tab</div>
          {otherGroups.length === 0 ? (
            <div style={tileMenuEmptyStyle}>No other tab is open</div>
          ) : otherGroups.map((group) => {
            const full = !chartGroupHasRoom(group);
            return (
              <button key={group.id} type="button" role="menuitem" data-tile-control="menu-item"
                data-move-to-group={group.id}
                disabled={full} title={full ? TAB_FULL_MESSAGE : undefined} style={tileMenuItemStyle(full)}
                onClick={() => { setMenu(null); moveChartToGroup(tab.id, group.id); }}>
                {chartGroupMenuLabel(group, chartTabsForLabels)}
              </button>
            );
          })}
        </div>,
        document.body,
      ) : null}
    </div>
  );
}

const tileMenuStyle = (x: number, y: number): React.CSSProperties => ({
  position: 'fixed',
  left: x,
  top: y,
  zIndex: 100,
  minWidth: 170,
  maxHeight: '60vh',
  overflowY: 'auto',
  padding: 4,
  border: '1px solid var(--border2)',
  borderRadius: 'var(--control-radius)',
  background: 'var(--bg2)',
  boxShadow: 'var(--shadow-lg)',
  cursor: 'default',
});

function tileMenuItemStyle(disabled = false): React.CSSProperties {
  return {
    display: 'block',
    width: '100%',
    minHeight: 28,
    padding: '0 10px',
    border: 'none',
    borderRadius: 'var(--control-radius)',
    background: 'transparent',
    color: disabled ? 'var(--text-mute)' : 'var(--text)',
    opacity: disabled ? 0.5 : 1,
    cursor: disabled ? 'default' : 'pointer',
    fontSize: 'var(--chrome-font)',
    fontWeight: 600,
    textAlign: 'left',
    whiteSpace: 'nowrap',
  };
}

const tileMenuDividerStyle: React.CSSProperties = {
  height: 1,
  margin: '4px 6px',
  background: 'var(--border)',
};

const tileMenuHeadingStyle: React.CSSProperties = {
  padding: '2px 10px',
  color: 'var(--text-dim)',
  fontSize: 'var(--chrome-font)',
  fontWeight: 600,
};

const tileMenuEmptyStyle: React.CSSProperties = {
  padding: '2px 10px 4px',
  color: 'var(--text-mute)',
  fontSize: 'var(--chrome-font)',
};

function tileHeaderStyle(isActive: boolean): React.CSSProperties {
  return {
    display: 'flex',
    alignItems: 'center',
    gap: 6,
    padding: '3px 8px',
    background: isActive ? 'var(--control-bg)' : 'var(--bg2)',
    borderBottom: isActive ? '1px solid var(--accent)' : '1px solid var(--border)',
    minHeight: 'var(--row-h)',
    cursor: 'pointer',
  };
}

const activeDotStyle: React.CSSProperties = {
  width: 6,
  height: 6,
  borderRadius: '50%',
  background: 'var(--accent)',
  flexShrink: 0,
  display: 'inline-block',
};

const tileControlStyle: React.CSSProperties = {
  flex: '0 0 auto',
  height: 'calc(var(--control-h) - 2px)',
  minWidth: 23,
  border: '1px solid var(--border)',
  background: 'var(--control-bg)',
  color: 'var(--text)',
  borderRadius: 4,
  cursor: 'pointer',
  fontSize: 14,
  lineHeight: 1,
};

const tileGroupStyle: React.CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 5,
  minHeight: 'calc(var(--control-h) - 2px)',
  padding: '0 7px',
  border: '1px solid var(--border)',
  borderRadius: 7,
  background: 'var(--control-bg)',
};

const tileIdentityGroupStyle: React.CSSProperties = {
  minWidth: 0,
  flex: '1 1 auto',
};

const tileSymbolStyle: React.CSSProperties = {
  color: 'var(--text)',
  fontSize: 'var(--chrome-font)',
  fontWeight: 800,
  whiteSpace: 'nowrap',
  minWidth: 0,
  overflow: 'hidden',
  textOverflow: 'ellipsis',
};

/** Not in capitals: 1m is one minute and M is one month. */
const tileTimeframeStyle: React.CSSProperties = {
  flex: '0 0 auto',
  color: 'var(--text)',
  fontSize: 'var(--chrome-font)',
  fontWeight: 700,
  whiteSpace: 'nowrap',
};

const tileBadgeStyle: React.CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  minHeight: 16,
  padding: '0 5px',
  borderRadius: 999,
  background: 'var(--accent-soft)',
  color: 'var(--text)',
  fontSize: 'var(--chrome-font)',
  fontWeight: 700,
  letterSpacing: '0.04em',
  textTransform: 'uppercase',
  whiteSpace: 'nowrap',
};

const tilePriceGroupStyle: React.CSSProperties = {
  flex: '0 0 auto',
};

const tilePriceStyle: React.CSSProperties = {
  color: 'var(--text)',
  fontSize: 'var(--chrome-font)',
  fontWeight: 800,
  whiteSpace: 'nowrap',
};

const tileChangeStyle = (up: boolean): React.CSSProperties => ({
  color: up ? 'var(--green-text)' : 'var(--red-text)',
  fontSize: 'var(--chrome-font)',
  fontWeight: 700,
  whiteSpace: 'nowrap',
  overflow: 'hidden',
  textOverflow: 'ellipsis',
});

function formatSigned(value: number): string {
  if (value > 0) {
    return `+${value.toFixed(2)}`;
  }
  return value.toFixed(2);
}
