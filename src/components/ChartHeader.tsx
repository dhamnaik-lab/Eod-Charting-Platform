import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { ChartTimeframe } from '@/engine/types';
import { useIsSymbolOfFeed } from '@/features/dataSource/firstPrices';
import {
  CHART_TIMEFRAME_PREFERENCES_CHANGED_EVENT,
  addCustomChartTimeframe,
  chartTimeframeAvailability,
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
import { readFinestStoredTimeFrame } from '@/features/charts/timeframeGate';
import { onIntradayImported } from '@/features/intraday/intradayImportEvents';
import { getDesktopApi } from '@/platform';
import { getActiveChartTab, useChartStore } from '@/store/chartStore';
import { useUiStore } from '@/store/uiStore';
import { ChartTimeFrameMenuPanel, type ChartPriceStepState } from './ChartTimeFrameMenu';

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
 * The finest intraday data stored for the symbol. Undefined while it is not
 * known, and then no entry is held back. UX-26: it is asked for each symbol
 * shown, so that the header buttons can say what the symbol has, and asked
 * again after an import and when the menu opens.
 */
function useFinestStoredTimeFrame(
  symbol: string | null,
  exchange: string | null,
  enabled: boolean,
): FinestStoredTimeFrame {
  const [coverage, setCoverage] = useState<{ key: string; finest: FinestStoredTimeFrame } | null>(null);
  const [imports, setImports] = useState(0);
  const databasePath = useChartStore((state) => state.snapshot?.activeDatabasePath ?? null);
  const key = symbol && exchange ? `${databasePath ?? ''}|${exchange}|${symbol}` : null;
  useEffect(() => onIntradayImported(() => setImports((count) => count + 1)), []);
  useEffect(() => {
    if (!key || !symbol || !exchange) return;
    let active = true;
    void readFinestStoredTimeFrame(getDesktopApi(), { symbol, exchange }).then((finest) => {
      if (active) setCoverage(finest === undefined ? null : { key, finest });
    });
    return () => {
      active = false;
    };
    // `enabled` is the open menu: opening it reads again.
  }, [enabled, exchange, imports, key, symbol]);
  return coverage && coverage.key === key ? coverage.finest : undefined;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * IEOD-01 I8: the symbol's price step for range bars, asked for while the
 * menu is open. Undefined while it is not known, and then no range entry is
 * held back. `save` stores a step and reads every open intraday chart again.
 */
function useIntradayPriceStep(
  symbol: string | null,
  exchange: string | null,
  enabled: boolean,
): [ChartPriceStepState | undefined, (priceStep: string) => Promise<string | null>] {
  const [held, setHeld] = useState<{ key: string; state: ChartPriceStepState } | null>(null);
  const key = symbol && exchange ? `${exchange}|${symbol}` : null;
  useEffect(() => {
    if (!enabled || !key || !symbol || !exchange) return;
    const api = getDesktopApi();
    if (!api?.getIntradayPriceStep) return;
    let active = true;
    api
      .getIntradayPriceStep({ version: 1, symbol, exchange })
      .then((result) => {
        if (!active) return;
        setHeld({
          key,
          state: {
            priceStep: result.priceStep,
            suggestedPriceStep: result.suggestedPriceStep,
            hasTicks: result.hasTicks,
          },
        });
      })
      .catch(() => {
        if (active) setHeld(null);
      });
    return () => {
      active = false;
    };
  }, [enabled, exchange, key, symbol]);
  const save = useCallback(
    async (priceStep: string): Promise<string | null> => {
      const api = getDesktopApi();
      if (!api?.saveIntradayPriceStep || !key || !symbol || !exchange) {
        return 'The price step cannot be stored here.';
      }
      try {
        const result = await api.saveIntradayPriceStep({ version: 1, symbol, exchange, priceStep });
        setHeld({
          key,
          state: {
            priceStep: result.priceStep,
            suggestedPriceStep: result.suggestedPriceStep,
            hasTicks: result.hasTicks,
          },
        });
        // Range bars are cut by the step, so open intraday charts read again.
        useChartStore.getState().reloadIntradayCharts();
        return null;
      } catch (error) {
        return errorText(error);
      }
    },
    [exchange, key, symbol],
  );
  return [held && held.key === key ? held.state : undefined, save];
}

export function ChartHeader({ inline = false }: ChartHeaderProps) {
  const chartTabs = useChartStore((state) => state.chartTabs);
  const activeChartTabId = useChartStore((state) => state.activeChartTabId);
  const activeTab = getActiveChartTab(chartTabs, activeChartTabId);
  // UX-26: a time frame the symbol has no data for is ignored.
  const requestTimeframe = useChartStore((state) => state.requestTimeframe);
  const setTimeframe = (timeframe: ChartTimeframe) => { void requestTimeframe(timeframe); };
  const activeTimeframe: ChartTimeframe = activeTab?.timeframe ?? 'D';
  const symbol = activeTab?.instrument?.symbol ?? null;
  const exchange = activeTab?.instrument?.exchange ?? null;
  const isSymbolOfFeed = useIsSymbolOfFeed(activeTab?.instrument);

  const [preferences, updatePreferences] = useChartTimeframePreferences();
  const [menuOpen, setMenuOpen] = useState(false);
  const [menuPosition, setMenuPosition] = useState<{ left: number; top: number } | null>(null);
  const menuButtonRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const finestTimeFrame = useFinestStoredTimeFrame(symbol, exchange, menuOpen);
  const [priceStep, savePriceStep] = useIntradayPriceStep(symbol, exchange, menuOpen);
  const activeIsFavorite = preferences.favorites.includes(activeTimeframe);

  useLayoutEffect(() => {
    if (!menuOpen) return;
    const place = () => {
      const rect = menuButtonRef.current?.getBoundingClientRect();
      if (!rect) return;
      const left = Math.max(4, Math.min(rect.left, window.innerWidth - MENU_WIDTH - 8));
      setMenuPosition({ left, top: rect.bottom + 4 });
    };
    const onScroll = (event: Event) => {
      const target = event.target;
      if (target instanceof Node && menuRef.current?.contains(target)) return;
      place();
    };
    place();
    window.addEventListener('resize', place);
    window.addEventListener('scroll', onScroll, true);
    return () => {
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', onScroll, true);
    };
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
          {preferences.favorites.map((timeframe) => {
            // UX-26: a button the symbol has no data for looks unavailable and says why.
            const availability = chartTimeframeAvailability(timeframe, finestTimeFrame, symbol);
            return (
              <button
                key={timeframe}
                type="button"
                style={tfButtonStyle(activeTimeframe === timeframe, availability.available)}
                data-active={activeTimeframe === timeframe ? 'true' : undefined}
                aria-disabled={!availability.available}
                onClick={() => setTimeframe(timeframe)}
                title={availability.reason ?? chartTimeframeTooltip(timeframe)}
              >
                {chartTimeframeButtonLabel(timeframe)}
              </button>
            );
          })}
          <button
            ref={menuButtonRef}
            type="button"
            style={tfButtonStyle(!activeIsFavorite || menuOpen)}
            data-active={!activeIsFavorite || menuOpen ? 'true' : undefined}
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
            <div
              ref={menuRef}
              style={{ position: 'fixed', left: menuPosition.left, top: menuPosition.top, zIndex: 4000 }}
              onWheel={(event) => event.stopPropagation()}
            >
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
                awaitsPrices={isSymbolOfFeed}
                onOpenImportData={() => {
                  setMenuOpen(false);
                  useUiStore.getState().openImportDataDialog();
                }}
                priceStep={priceStep}
                onSavePriceStep={savePriceStep}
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
  background: 'transparent',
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
  flexShrink: 0,
};

const tfButtonStyle = (active: boolean, available = true): React.CSSProperties => ({
  minWidth: 26,
  height: 'var(--control-h)',
  border: '1px solid transparent',
  borderRadius: 'calc(var(--control-radius) - 1px)',
  fontSize: 'var(--chrome-font)',
  fontWeight: 700,
  cursor: available ? 'pointer' : 'not-allowed',
  opacity: available ? 1 : 0.45,
  background: active ? 'var(--accent-soft)' : 'transparent',
  color: active ? 'var(--accent-text)' : 'var(--text-dim)',
  padding: '0 6px',
  lineHeight: 'calc(var(--control-h) - 2px)',
  textAlign: 'center',
});
