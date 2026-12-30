// The data source in the status bar: the broker, how it stands, and always the
// database that its prices are saved into. A click opens a small menu, as the
// plugin status of AmiBroker does.

import { useEffect, useRef, useState, type CSSProperties, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { useRunningFeedStore } from '@/features/intraday/liveFeedStore';
import { getDesktopApi } from '@/platform';
import { useUiStore } from '@/store/uiStore';
import { connectDataSource, disconnectDataSource, useDataSourceStore } from './dataSourceStore';
import { dataSourceStatus, dataSourceToneColors, pastPricesText, type DataSourceStatusText } from './dataSourceTexts';
import { usePastPricesStore } from './pastPrices';

export function DataSourceStatus() {
  const source = useDataSourceStore((state) => state.source);
  const busy = useDataSourceStore((state) => state.busy);
  const feed = useRunningFeedStore((state) => state.feed);
  const openSettings = useUiStore((state) => state.openDatabaseSettingsDialog);
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const [place, setPlace] = useState<{ left: number; bottom: number } | null>(null);
  const past = usePastPricesStore((state) => state.past);
  const status = dataSourceStatus(source, feed);
  const loading = past?.loading ? pastPricesText(past, source?.feedDatabase?.path ?? null) : '';
  const open = place !== null;

  useEffect(() => {
    if (!open) return;
    menu.current?.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus();
    const onPointer = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!menu.current?.contains(target) && !button.current?.contains(target)) setPlace(null);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.stopPropagation();
      setPlace(null);
      button.current?.focus();
    };
    document.addEventListener('pointerdown', onPointer, true);
    document.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('pointerdown', onPointer, true);
      document.removeEventListener('keydown', onKey, true);
    };
  }, [open]);

  if (!status) return null;
  const api = getDesktopApi();
  const isReplay = feed?.state === 'replaying';

  const act = (work: (() => Promise<boolean>) | null) => {
    setPlace(null);
    if (!work) {
      openSettings();
      return;
    }
    // What went wrong stands in the window.
    void work().then((worked) => {
      if (!worked) openSettings();
    });
  };

  return (
    <>
      <DataSourceStatusItem
        buttonRef={button}
        status={status}
        loading={loading}
        open={open}
        onClick={() => {
          const box = button.current?.getBoundingClientRect();
          setPlace(open || !box ? null : { left: box.left, bottom: window.innerHeight - box.top + 4 });
        }}
      />
      {place
        ? createPortal(
          <div ref={menu} role="menu" aria-label="Data source" style={{ ...menuStyle, ...place }}>
            {status.running ? (
              <button
                type="button"
                role="menuitem"
                style={menuItemStyle}
                disabled={!api || busy || isReplay}
                onClick={() => act(() => disconnectDataSource(api!))}
              >
                Disconnect
              </button>
            ) : (
              <button
                type="button"
                role="menuitem"
                style={menuItemStyle}
                disabled={!api || busy}
                onClick={() => act(() => connectDataSource(api!))}
              >
                Connect
              </button>
            )}
            <button type="button" role="menuitem" style={menuItemStyle} onClick={() => act(null)}>
              Database Settings…
            </button>
          </div>,
          document.body,
        )
        : null}
    </>
  );
}

/** The item itself, in the colours of its tone. It reads no store, so a test can draw it. */
export function DataSourceStatusItem({ status, loading, open, onClick, buttonRef }: {
  status: DataSourceStatusText;
  loading: string;
  open: boolean;
  onClick?: () => void;
  buttonRef?: RefObject<HTMLButtonElement>;
}) {
  const colors = dataSourceToneColors(status.tone);
  return (
    <button
      ref={buttonRef}
      type="button"
      className="eod-status-item"
      aria-haspopup="menu"
      aria-expanded={open}
      data-tone={status.tone}
      style={{ ...itemStyle, background: colors.background, border: `1px solid ${colors.border}` }}
      title={`${status.explanation} Click for Connect, Disconnect and Database Settings.`}
      onClick={onClick}
    >
      <span aria-hidden="true" style={{ ...dotStyle, background: colors.dot }} />
      <span style={{ color: colors.text, fontWeight: 600 }}>{status.text}</span>
      {loading ? <span style={{ color: dataSourceToneColors('quiet').text }}>{loading}</span> : null}
    </button>
  );
}

const itemStyle: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 5,
  flexShrink: 0,
  padding: '1px 8px',
  borderRadius: 3,
  border: '1px solid transparent',
  background: 'transparent',
  color: 'inherit',
  font: 'inherit',
  lineHeight: '18px',
  cursor: 'pointer',
};

const dotStyle: CSSProperties = { width: 6, height: 6, borderRadius: '50%', flexShrink: 0 };

const menuStyle: CSSProperties = {
  position: 'fixed',
  zIndex: 10_000,
  minWidth: 180,
  display: 'flex',
  flexDirection: 'column',
  padding: 4,
  border: '1px solid var(--border2)',
  borderRadius: 4,
  background: 'var(--bg2)',
  color: 'var(--text)',
  boxShadow: '0 6px 20px rgba(0, 0, 0, 0.25)',
};

const menuItemStyle: CSSProperties = {
  border: 0,
  borderRadius: 3,
  padding: '6px 10px',
  background: 'transparent',
  color: 'inherit',
  font: 'inherit',
  textAlign: 'left',
  cursor: 'pointer',
};
