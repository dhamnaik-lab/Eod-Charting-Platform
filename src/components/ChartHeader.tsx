import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { ChartTimeframe } from '@/engine/types';
import {
  CHART_TIMEFRAME_PREFERENCES_CHANGED_EVENT,
  addCustomChartTimeframe,
  chartTimeframeButtonLabel,
  chartTimeframeTooltip,
  readChartTimeframePreferences,
  removeCustomChartTimeframe,
  toggleCollapsedChartTimeframeGroup,
  toggleFavoriteChartTimeframe,
  writeChartTimeframePreferences,
  type ChartTimeframePreferences,
  type FinestStoredTimeFrame,
} from '@/features/charts/chartTimeFrameMenu';
import { getDesktopApi } from '@/platform';
import { getActiveChartTab, useChartStore } from '@/store/chartStore';
import { useUiStore } from '@/store/uiStore';
import { ChartTimeFrameMenuPanel } from './ChartTimeFrameMenu';

interface ChartHeaderProps {
  inline?: boolean;
}

const MENU_WIDTH = 268;

/** The favourites and custom intervals kept on this PC, shared by every chart header. */
function useChartTimeframePreferences(): [
  ChartTimeframePreferences,
  (update: (current: ChartTimeframePreferences) => ChartTimeframePreferences) => void,
] {
  const [preferences, setPreferences] = useState(() => readChartTimeframePreferences());
  useEffect(() => {
    const reload = () => setPreferences(readChartTimeframePreferences());
    window.addEventListener(CHART_TIMEFRAME_PREFERENCES_CHANGED_EVENT, reload);
    window.addEventListener('storage', reload);
    return () => {
      window.removeEventListener(CHART_TIMEFRAME_PREFERENCES_CHANGED_EVENT, reload);
      window.removeEventListener('storage', reload);
    };
  }, []);
  const update = useCallback(
    (change: (current: ChartTimeframePreferences) => ChartTimeframePreferences) => {
      setPreferences(writeChartTimeframePreferences(change(readChartTimeframePreferences())));
    },
    [],
  );
  return [preferences, update];
}

/**
 * The finest intraday data stored for the symbol, asked for while the menu is
 * open. Undefined while it is not known, and then no entry is held back.
 */
function useFinestStoredTimeFrame(
  symbol: string | null,
  exchange: string | null,
  enabled: boolean,
): FinestStoredTimeFrame {
  const [coverage, setCoverage] = useState<{ key: string; finest: FinestStoredTimeFrame } | null>(null);
  const key = symbol && exchange ? `${exchange}|${symbol}` : null;
  useEffect(() => {
    if (!enabled || !key || !symbol || !exchange) return;
    const api = getDesktopApi();
    if (!api?.getIntradayCoverage) return;
    let active = true;
    api
      .getIntradayCoverage({ version: 1, symbol, exchange })
      .then((result) => {
        if (!active) return;
        const finest = result.finestTimeFrame;
        setCoverage({ key, finest: finest === '1t' || finest === '1m' ? finest : null });
      })
      .catch(() => {
        if (active) setCoverage(null);
      });
    return () => {
      active = false;
    };
  }, [enabled, exchange, key, symbol]);
  return coverage && coverage.key === key ? coverage.finest : undefined;
}

export function ChartHeader({ inline = false }: ChartHeaderProps) {
  const chartTabs = useChartStore((state) => state.chartTabs);
  const activeChartTabId = useChartStore((state) => state.activeChartTabId);
  const activeTab = getActiveChartTab(chartTabs, activeChartTabId);
  const setTimeframe = useChartStore((state) => state.setTimeframe);
  const activeTimeframe: ChartTimeframe = activeTab?.timeframe ?? 'D';
  const symbol = activeTab?.instrument?.symbol ?? null;
  const exchange = activeTab?.instrument?.exchange ?? null;

  const [preferences, updatePreferences] = useChartTimeframePreferences();
  const [menuOpen, setMenuOpen] = useState(false);
  const [menuPosition, setMenuPosition] = useState<{ left: number; top: number } | null>(null);
  const menuButtonRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const finestTimeFrame = useFinestStoredTimeFrame(symbol, exchange, menuOpen);
  const activeIsFavorite = preferences.favorites.includes(activeTimeframe);

  useLayoutEffect(() => {
    if (!menuOpen) return;
    const place = () => {
      const rect = menuButtonRef.current?.getBoundingClientRect();
      if (!rect) return;
      const left = Math.max(4, Math.min(rect.left, window.innerWidth - MENU_WIDTH - 8));
      setMenuPosition({ left, top: rect.bottom + 4 });
    };
    place();
    window.addEventListener('resize', place);
    return () => window.removeEventListener('resize', place);
  }, [menuOpen]);

  useEffect(() => {
    if (!menuOpen) return;
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target as Node | null;
      if (target && (menuRef.current?.contains(target) || menuButtonRef.current?.contains(target))) return;
      setMenuOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        setMenuOpen(false);
      }
    };
    window.addEventListener('mousedown', onPointerDown, true);
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('mousedown', onPointerDown, true);
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [menuOpen]);

  return (
    <div style={inline ? inlineHeaderStyle : headerStyle}>
      <div style={inline ? inlineTimeframeGroupStyle : timeframeGroupStyle}>
        <div style={timeframeSectionStyle}>
          {preferences.favorites.map((timeframe) => (
            <button
              key={timeframe}
              type="button"
              style={tfButtonStyle(activeTimeframe === timeframe)}
              onClick={() => setTimeframe(timeframe)}
              title={chartTimeframeTooltip(timeframe)}
            >
              {chartTimeframeButtonLabel(timeframe)}
            </button>
          ))}
          <button
            ref={menuButtonRef}
            type="button"
            style={tfButtonStyle(!activeIsFavorite || menuOpen)}
            onClick={() => setMenuOpen((open) => !open)}
            title="Time frames"
            aria-label="Time frames"
            aria-haspopup="menu"
            aria-expanded={menuOpen}
          >
            {activeIsFavorite ? '▾' : `${chartTimeframeButtonLabel(activeTimeframe)} ▾`}
          </button>
        </div>
      </div>
      {menuOpen && menuPosition && typeof document !== 'undefined' && document.body
        ? createPortal(
            <div ref={menuRef} style={{ position: 'fixed', left: menuPosition.left, top: menuPosition.top, zIndex: 4000 }}>
              <ChartTimeFrameMenuPanel
                activeTimeframe={activeTimeframe}
                preferences={preferences}
                finestTimeFrame={finestTimeFrame}
                symbol={symbol}
                onSelect={(timeframe) => {
                  setTimeframe(timeframe);
                  setMenuOpen(false);
                }}
                onToggleFavorite={(timeframe) =>
                  updatePreferences((current) => toggleFavoriteChartTimeframe(current, timeframe))
                }
                onToggleGroup={(group) =>
                  updatePreferences((current) => toggleCollapsedChartTimeframeGroup(current, group))
                }
                onAddCustom={(timeframe) =>
                  updatePreferences((current) => addCustomChartTimeframe(current, timeframe))
                }
                onRemoveCustom={(timeframe) =>
                  updatePreferences((current) => removeCustomChartTimeframe(current, timeframe))
                }
                onOpenIntradaySettings={() => {
                  setMenuOpen(false);
                  useUiStore.getState().openIntradaySettingsDialog();
                }}
              />
            </div>,
            document.body,
          )
        : null}
    </div>
  );
}

const headerStyle: React.CSSProperties = {
  display: 'flex',
  justifyContent: 'flex-end',
  alignItems: 'center',
  minHeight: 34,
  padding: '6px 8px 3px',
  color: 'var(--text)',
  background: 'transparent',
};

const inlineHeaderStyle: React.CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'flex-start',
  minWidth: 0,
};

const timeframeGroupStyle: React.CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 7,
  minHeight: 30,
  padding: '4px 6px',
  border: '1px solid var(--border)',
  background: 'var(--bg2)',
  borderRadius: 'var(--panel-radius)',
  boxShadow: 'inset 0 1px 0 rgba(255,255,255,0.03)',
};

const inlineTimeframeGroupStyle: React.CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 4,
};

const timeframeSectionStyle: React.CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 2,
  padding: '1px',
  borderRadius: 'var(--control-radius)',
  background: 'var(--control-bg)',
  border: '1px solid var(--border)',
  flexShrink: 0,
};

const tfButtonStyle = (active: boolean): React.CSSProperties => ({
  minWidth: 26,
  height: 24,
  border: active ? '1px solid var(--accent)' : '1px solid transparent',
  borderRadius: 'calc(var(--control-radius) - 1px)',
  fontSize: 11,
  fontWeight: 700,
  cursor: 'pointer',
  background: active ? 'var(--control-bg-active)' : 'transparent',
  color: active ? 'var(--text)' : 'var(--text-dim)',
  padding: '0 6px',
  lineHeight: '22px',
  textAlign: 'center',
  boxShadow: active ? 'inset 0 1px 0 rgba(255,255,255,0.08)' : 'none',
  transition: 'background 0.15s, color 0.15s, border-color 0.15s',
});
