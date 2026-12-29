import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import type { Watchlist } from '@/platform';
import type { NormalizedMoverRecord } from './marketMoversTypes';
import { marketMoversStyles } from './marketMoversStyles';

export const MARKET_MOVERS_MENU_WIDTH = 180;
export const MARKET_MOVERS_MENU_HEIGHT = 148;
export const MARKET_MOVERS_SUBMENU_WIDTH = 164;
export const MARKET_MOVERS_SUBMENU_ROW_HEIGHT = 28;
export const MARKET_MOVERS_SUBMENU_MAX_HEIGHT = 220;

export function computeSubmenuPosition(
  menuX: number,
  menuY: number,
  menuWidth: number,
  submenuWidth: number,
  submenuHeight: number,
  viewportWidth: number,
  viewportHeight: number,
  margin = 8,
): { left: number; top: number; opensLeft: boolean } {
  const rightCandidate = menuX + menuWidth;
  const opensLeft = rightCandidate + submenuWidth + margin > viewportWidth;
  const rawLeft = opensLeft ? menuX - submenuWidth : rightCandidate;
  const maxLeft = Math.max(margin, viewportWidth - submenuWidth - margin);
  const left = Math.max(margin, Math.min(maxLeft, rawLeft));

  const maxTop = Math.max(margin, viewportHeight - submenuHeight - margin);
  const top = Math.max(margin, Math.min(maxTop, menuY));
  return { left, top, opensLeft };
}

interface MarketMoversContextMenuProps {
  menuRef: React.RefObject<HTMLDivElement>;
  x: number;
  y: number;
  record: NormalizedMoverRecord;
  watchlists: readonly Watchlist[];
  onOpenActive: (record: NormalizedMoverRecord) => void;
  onOpenNewTab: (record: NormalizedMoverRecord) => void;
  onAddToWatchlist: (watchlist: Watchlist, record: NormalizedMoverRecord) => void;
  onCopySymbol: (record: NormalizedMoverRecord) => void;
  onClose: () => void;
}

export function MarketMoversContextMenu({
  menuRef,
  x,
  y,
  record,
  watchlists,
  onOpenActive,
  onOpenNewTab,
  onAddToWatchlist,
  onCopySymbol,
  onClose,
}: MarketMoversContextMenuProps) {
  const [submenuOpen, setSubmenuOpen] = useState(false);

  useEffect(() => {
    setSubmenuOpen(false);
  }, [x, y, record.exchange, record.symbol]);

  const submenuHeight = Math.min(
    MARKET_MOVERS_SUBMENU_MAX_HEIGHT,
    Math.max(40, watchlists.length * MARKET_MOVERS_SUBMENU_ROW_HEIGHT + 8),
  );
  const viewportWidth = typeof window !== 'undefined' ? window.innerWidth : 1280;
  const viewportHeight = typeof window !== 'undefined' ? window.innerHeight : 720;
  const submenuPos = computeSubmenuPosition(
    x,
    y + 52,
    MARKET_MOVERS_MENU_WIDTH,
    MARKET_MOVERS_SUBMENU_WIDTH,
    submenuHeight,
    viewportWidth,
    viewportHeight,
  );

  return createPortal(
    <>
      <div
        ref={menuRef}
        role="menu"
        style={{
          ...marketMoversStyles.contextMenu,
          minWidth: MARKET_MOVERS_MENU_WIDTH,
          left: x,
          top: y,
        }}
        onClick={(event) => event.stopPropagation()}
        onWheel={(event) => event.stopPropagation()}
      >
        <button
          type="button"
          role="menuitem"
          style={marketMoversStyles.contextMenuButton}
          onClick={() => {
            onOpenActive(record);
            onClose();
          }}
        >
          Open in active chart
        </button>
        <button
          type="button"
          role="menuitem"
          style={marketMoversStyles.contextMenuButton}
          onClick={() => {
            onOpenNewTab(record);
            onClose();
          }}
        >
          Open in new tab
        </button>
        {watchlists.length > 0 ? (
          <div
            style={{ position: 'relative' }}
            onMouseEnter={() => setSubmenuOpen(true)}
            onMouseLeave={() => setSubmenuOpen(false)}
          >
            <button
              type="button"
              role="menuitem"
              aria-haspopup="menu"
              aria-expanded={submenuOpen}
              style={{
                ...marketMoversStyles.contextMenuButton,
                width: '100%',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 8,
              }}
              onClick={() => setSubmenuOpen((open) => !open)}
            >
              <span>Add to Watchlist</span>
              <span style={{ fontSize: 9, color: 'var(--text-dim)' }}>▶</span>
            </button>
            {submenuOpen ? (
              <div
                role="menu"
                aria-label="Watchlists"
                data-opens-left={submenuPos.opensLeft ? 'true' : 'false'}
                style={{
                  ...marketMoversStyles.submenuPanel,
                  position: 'fixed',
                  left: submenuPos.left,
                  top: submenuPos.top,
                  width: MARKET_MOVERS_SUBMENU_WIDTH,
                  maxHeight: MARKET_MOVERS_SUBMENU_MAX_HEIGHT,
                }}
                onMouseEnter={() => setSubmenuOpen(true)}
                onMouseLeave={() => setSubmenuOpen(false)}
                onWheel={(event) => event.stopPropagation()}
              >
                {watchlists.map((wl) => (
                  <button
                    key={wl.id}
                    type="button"
                    role="menuitem"
                    style={marketMoversStyles.contextMenuButton}
                    onClick={() => {
                      onAddToWatchlist(wl, record);
                      onClose();
                    }}
                  >
                    {wl.name}
                  </button>
                ))}
              </div>
            ) : null}
          </div>
        ) : null}
        <div style={marketMoversStyles.contextMenuDivider} />
        <button
          type="button"
          role="menuitem"
          style={marketMoversStyles.contextMenuButton}
          onClick={() => {
            onCopySymbol(record);
            onClose();
          }}
        >
          Copy symbol
        </button>
      </div>
    </>,
    document.body,
  );
}
