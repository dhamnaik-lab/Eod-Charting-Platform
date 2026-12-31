import React, { useEffect, useRef } from 'react';
import { registerWindowCloseHandler, useWindowStore } from '@/store/windowStore';
import { getFloatingWindowArrowDelta } from '@/components/common/floatingWindowKeyboard';
import { useDialogFocus } from '@/features/app/useDialogFocus';

function getAppTitleBarHeight(): number {
  if (typeof document === 'undefined' || typeof getComputedStyle !== 'function') {
    return 0;
  }
  const parsed = Number.parseInt(
    getComputedStyle(document.documentElement).getPropertyValue('--app-titlebar-height'),
    10,
  );
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
}

interface FloatingWindowProps {
  id: string;
  children: React.ReactNode;
  onClose?: () => void;
  className?: string;
  style?: React.CSSProperties;
  /**
   * A minimized window keeps its contents, hidden, so what was typed or chosen
   * in it is there again when it is restored. This is the rule for every
   * window. `false` throws the contents away while minimized; no window of
   * the app asks for that.
   */
  preserveChildrenWhenMinimized?: boolean;
  /**
   * For a small settings window: it is as tall as its contents, up to the bottom of the screen,
   * so only its width can be changed and there is nothing to maximize.
   */
  autoHeight?: boolean;
  /** The title of what the window shows now, where one window serves several things in turn. */
  shownTitle?: string;
  /** A quieter second part of the title, such as the chart that the window belongs to. */
  subtitle?: string;
}

/** Room for the title bar and a few lines, however low the window is dragged. */
const MIN_AUTO_HEIGHT = 160;

export function FloatingWindow({
  id,
  children,
  onClose,
  className,
  style,
  preserveChildrenWhenMinimized = true,
  autoHeight = false,
  shownTitle,
  subtitle,
}: FloatingWindowProps) {
  const windowState = useWindowStore((state) => state.windows[id]);
  const dialogRef = useRef<HTMLDivElement>(null);
  useDialogFocus(dialogRef, () => onClose ? onClose() : useWindowStore.getState().closeWindow(id), false,
    Boolean(windowState?.isOpen && !windowState.isMinimized));
  // Review item 2: the window tray's ✕ closes through the host's onClose, as this window's ✕ does.
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const hasOnClose = Boolean(onClose);
  useEffect(() => {
    if (!hasOnClose) return undefined;
    return registerWindowCloseHandler(id, () => onCloseRef.current?.());
  }, [id, hasOnClose]);
  useEffect(() => {
    const fit = () => useWindowStore.getState().updateWindowBounds(id, {});
    window.addEventListener('resize', fit);
    return () => window.removeEventListener('resize', fit);
  }, [id]);
  const focusWindow = useWindowStore((state) => state.focusWindow);
  const moveWindow = useWindowStore((state) => state.moveWindow);
  const resizeWindow = useWindowStore((state) => state.resizeWindow);
  const closeWindowStore = useWindowStore((state) => state.closeWindow);
  const maximizeWindow = useWindowStore((state) => state.maximizeWindow);
  const restoreWindow = useWindowStore((state) => state.restoreWindow);
  const minimizeWindow = useWindowStore((state) => state.minimizeWindow);

  const dragRef = useRef<{ startX: number; startY: number; startWindowX: number; startWindowY: number } | null>(null);
  const resizeRef = useRef<{ startX: number; startY: number; startWidth: number; startHeight: number } | null>(null);
  const idRef = useRef(id);
  idRef.current = id;
  const windowStateRef = useRef(windowState);
  windowStateRef.current = windowState;
  const autoHeightRef = useRef(autoHeight);
  autoHeightRef.current = autoHeight;

  // Stable event handlers that use refs to access latest state and actions
  const moveWindowRef = useRef(moveWindow);
  const resizeWindowRef = useRef(resizeWindow);
  moveWindowRef.current = moveWindow;
  resizeWindowRef.current = resizeWindow;

  const handleMouseMoveStable = useRef((e: MouseEvent) => {
    if (dragRef.current && windowStateRef.current) {
      const deltaX = e.clientX - dragRef.current.startX;
      const deltaY = e.clientY - dragRef.current.startY;

      let nextX = dragRef.current.startWindowX + deltaX;
      let nextY = dragRef.current.startWindowY + deltaY;

      const viewportWidth = window.innerWidth;
      const viewportHeight = window.innerHeight;
      const minTop = getAppTitleBarHeight();

      nextX = Math.max(-windowStateRef.current.bounds.width + 100, Math.min(nextX, viewportWidth - 100));
      nextY = Math.max(minTop, Math.min(nextY, viewportHeight - 40));

      moveWindowRef.current(idRef.current, nextX, nextY);
    }
  }).current;

  const handleMouseUpStable = useRef(() => {
    dragRef.current = null;
    window.removeEventListener('mousemove', handleMouseMoveStable);
    window.removeEventListener('mouseup', handleMouseUpStable);
  }).current;

  const handleResizeMouseMoveStable = useRef((e: MouseEvent) => {
    if (resizeRef.current && windowStateRef.current) {
      const deltaX = e.clientX - resizeRef.current.startX;
      const deltaY = e.clientY - resizeRef.current.startY;

      let nextWidth = resizeRef.current.startWidth + deltaX;
      let nextHeight = resizeRef.current.startHeight + (autoHeightRef.current ? 0 : deltaY);

      const viewportWidth = window.innerWidth;
      const viewportHeight = window.innerHeight;

      if (windowStateRef.current.bounds.x + nextWidth > viewportWidth) {
        nextWidth = viewportWidth - windowStateRef.current.bounds.x;
      }
      if (windowStateRef.current.bounds.y + nextHeight > viewportHeight) {
        nextHeight = viewportHeight - windowStateRef.current.bounds.y;
      }

      resizeWindowRef.current(idRef.current, nextWidth, nextHeight);
    }
  }).current;

  const handleResizeMouseUpStable = useRef(() => {
    resizeRef.current = null;
    window.removeEventListener('mousemove', handleResizeMouseMoveStable);
    window.removeEventListener('mouseup', handleResizeMouseUpStable);
  }).current;

  const stopActiveInteractions = useRef(() => {
    dragRef.current = null;
    resizeRef.current = null;
    window.removeEventListener('mousemove', handleMouseMoveStable);
    window.removeEventListener('mouseup', handleMouseUpStable);
    window.removeEventListener('mousemove', handleResizeMouseMoveStable);
    window.removeEventListener('mouseup', handleResizeMouseUpStable);
  }).current;

  useEffect(() => {
    if (!windowState?.isOpen || windowState?.isMinimized || windowState?.isMaximized) {
      stopActiveInteractions();
    }
  }, [windowState?.isOpen, windowState?.isMinimized, windowState?.isMaximized, stopActiveInteractions]);

  useEffect(() => {
    window.addEventListener('blur', stopActiveInteractions);
    return () => {
      window.removeEventListener('blur', stopActiveInteractions);
      stopActiveInteractions();
    };
  }, [stopActiveInteractions]);

  if (!windowState || !windowState.isOpen) {
    return null;
  }

  if (windowState.isMinimized && !preserveChildrenWhenMinimized) {
    return null;
  }

  const { bounds, zIndex, isMaximized } = windowState;
  const title = shownTitle ?? windowState.title;

  const handleClose = () => {
    if (onClose) {
      onClose();
    } else {
      closeWindowStore(id);
    }
  };

  const handleMouseDown = () => {
    focusWindow(id);
  };

  const handleTitleMouseDown = (e: React.MouseEvent) => {
    if ((e.target as HTMLElement).closest('button')) return;

    if (isMaximized) return;
    e.preventDefault();
    dragRef.current = {
      startX: e.clientX,
      startY: e.clientY,
      startWindowX: bounds.x,
      startWindowY: bounds.y,
    };
    window.addEventListener('mousemove', handleMouseMoveStable);
    window.addEventListener('mouseup', handleMouseUpStable);
  };

  const handleTitleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.target !== event.currentTarget || isMaximized) return;
    const delta = getFloatingWindowArrowDelta(event.key);
    if (!delta) return;
    event.preventDefault();
    event.stopPropagation();
    focusWindow(id);
    moveWindow(
      id,
      Math.max(-bounds.width + 100, Math.min(bounds.x + delta.x, window.innerWidth - 100)),
      Math.max(getAppTitleBarHeight(), Math.min(bounds.y + delta.y, window.innerHeight - 40)),
    );
  };

  const handleResizeKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>) => {
    if (isMaximized) return;
    const delta = getFloatingWindowArrowDelta(event.key);
    if (!delta) return;
    event.preventDefault();
    event.stopPropagation();
    focusWindow(id);
    resizeWindow(
      id,
      Math.min(bounds.width + delta.x, Math.max(windowState.minWidth, window.innerWidth - bounds.x)),
      Math.min(bounds.height + (autoHeight ? 0 : delta.y), Math.max(windowState.minHeight, window.innerHeight - bounds.y)),
    );
  };

  const handleResizeMouseDown = (e: React.MouseEvent) => {
    if (isMaximized) return;
    e.preventDefault();
    e.stopPropagation();
    resizeRef.current = {
      startX: e.clientX,
      startY: e.clientY,
      startWidth: bounds.width,
      startHeight: bounds.height,
    };
    window.addEventListener('mousemove', handleResizeMouseMoveStable);
    window.addEventListener('mouseup', handleResizeMouseUpStable);
  };

  const containerStyle: React.CSSProperties = {
    position: 'fixed',
    left: isMaximized ? 0 : bounds.x,
    top: isMaximized ? 'var(--app-titlebar-height, 0px)' : bounds.y,
    width: isMaximized ? '100vw' : bounds.width,
    height: isMaximized ? 'calc(100vh - var(--app-titlebar-height, 0px))' : autoHeight ? 'auto' : bounds.height,
    ...(autoHeight && !isMaximized ? { maxHeight: `max(${MIN_AUTO_HEIGHT}px, calc(100vh - ${Math.round(bounds.y)}px))` } : {}),
    zIndex,
    display: windowState.isMinimized ? 'none' : 'flex',
    flexDirection: 'column',
    backgroundColor: 'var(--bg)',
    border: isMaximized ? 'none' : '1px solid var(--border)',
    borderRadius: isMaximized ? 0 : 'var(--panel-radius)',
    boxShadow: 'var(--shadow-lg)',
    overflow: 'hidden',
    overscrollBehavior: 'contain',
    ...style,
  };

  return (
    <div
      ref={dialogRef}
      tabIndex={-1}
      style={containerStyle}
      className={className}
      onMouseDown={handleMouseDown}
      onWheel={(event) => event.stopPropagation()}
      onFocusCapture={() => focusWindow(id)}
      role="dialog"
      aria-labelledby={`${id}-title`}
    >
      <div
        style={headerStyle}
        onMouseDown={handleTitleMouseDown}
        onDoubleClick={() => (isMaximized ? restoreWindow(id) : autoHeight ? undefined : maximizeWindow(id))}
        onKeyDown={handleTitleKeyDown}
        tabIndex={0}
        role="group"
        aria-label={`Move ${title} window with arrow keys`}
      >
        <div id={`${id}-title`} style={titleStyle} title={subtitle ? `${title}, ${subtitle}` : undefined}>
          <span style={titleTextStyle}>{title}</span>
          {subtitle ? <span style={subtitleStyle}>{subtitle}</span> : null}
        </div>
        <div style={actionsStyle}>
          <button
            type="button"
            style={actionButtonStyle}
            onClick={(e) => { e.stopPropagation(); minimizeWindow(id); }}
            title="Minimize"
            aria-label={`Minimize ${title}`}
          >
            —
          </button>
          {autoHeight && !isMaximized ? null : <button
            type="button"
            style={actionButtonStyle}
            onClick={(e) => { e.stopPropagation(); isMaximized ? restoreWindow(id) : maximizeWindow(id); }}
            title={isMaximized ? "Restore" : "Maximize"}
            aria-label={`${isMaximized ? "Restore" : "Maximize"} ${title}`}
          >
            {isMaximized ? '❒' : '☐'}
          </button>}
          <button
            type="button"
            style={{ ...actionButtonStyle, color: 'var(--red-text)' }}
            onClick={(e) => { e.stopPropagation(); handleClose(); }}
            title="Close"
            aria-label={`Close ${title}`}
          >
            ✕
          </button>
        </div>
      </div>
      <div style={autoHeight && !isMaximized ? autoHeightBodyStyle : bodyStyle}>
        {children}
      </div>
      {!isMaximized && (
        <button
          type="button"
          style={autoHeight ? widthHandleStyle : resizeHandleStyle}
          onMouseDown={handleResizeMouseDown}
          onKeyDown={handleResizeKeyDown}
          aria-label={`Resize ${title} window with arrow keys`}
          title={autoHeight ? 'Drag to change the width, or use arrow keys' : 'Drag to resize, or use arrow keys'}
        />
      )}
    </div>
  );
}

const headerStyle: React.CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  // SA-1: compact title bar (about 28px: 3 + 22 + 3 + 1px border).
  padding: '3px 8px',
  backgroundColor: 'var(--bg2)',
  borderBottom: '1px solid var(--border)',
  cursor: 'default',
  userSelect: 'none',
};

const titleStyle: React.CSSProperties = {
  fontSize: 12,
  fontWeight: 600,
  color: 'var(--text)',
  whiteSpace: 'nowrap',
  overflow: 'hidden',
  display: 'flex',
  minWidth: 0,
  marginRight: 12,
};

const titleTextStyle: React.CSSProperties = {
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  minWidth: 40,
};

// Which chart a window belongs to is read before the rest of a long name.
const subtitleStyle: React.CSSProperties = {
  marginLeft: 8,
  flex: 'none',
  maxWidth: '70%',
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  fontWeight: 400,
  color: 'var(--text-dim)',
};

const actionsStyle: React.CSSProperties = {
  display: 'flex',
  gap: 4,
};

const actionButtonStyle: React.CSSProperties = {
  background: 'transparent',
  border: 'none',
  color: 'var(--text-mute)',
  fontSize: 14,
  cursor: 'pointer',
  padding: '0 6px',
  borderRadius: 4,
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  minWidth: 22,
  height: 22,
  transition: 'background-color 0.2s',
};

const bodyStyle: React.CSSProperties = {
  flex: 1,
  display: 'flex',
  flexDirection: 'column',
  minHeight: 0,
  minWidth: 0,
  overflow: 'hidden',
  position: 'relative',
};

const resizeHandleStyle: React.CSSProperties = {
  position: 'absolute',
  border: 'none',
  background: 'transparent',
  padding: 0,
  right: 0,
  bottom: 0,
  width: 16,
  height: 16,
  cursor: 'nwse-resize',
  zIndex: 10,
};

const autoHeightBodyStyle: React.CSSProperties = { ...bodyStyle, flex: '0 1 auto' };

const widthHandleStyle: React.CSSProperties = {
  ...resizeHandleStyle,
  top: 28,
  width: 5,
  height: 'auto',
  cursor: 'ew-resize',
};
