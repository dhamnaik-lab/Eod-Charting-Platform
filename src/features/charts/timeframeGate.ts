// UX-26: a time frame works only when the symbol has data fine enough for it.
//
// A click on 5m for a symbol with daily data only does nothing, as in AmiBroker: the chart stays
// as it is. The rule itself is `chartTimeframeAvailability`, which the time frame menu has always
// used. This file puts it in front of every way of choosing a time frame: the header buttons, the
// menu, a typed time frame, the command palette and the application menu.

import { isIntradayChartTimeframe } from '@/engine/chartTimeframeKind';
import type { ChartTimeframe } from '@/engine/types';
import {
  chartTimeframeAvailability,
  type FinestStoredTimeFrame,
} from '@/features/charts/chartTimeFrameMenu';
import type { DesktopApi, InstrumentKey } from '@/platform';
import type { ChartStoreState, ChartTabState } from '@/store/chartStoreTypes';

type CoverageApi = Pick<DesktopApi, 'getIntradayCoverage'>;

/**
 * The finest intraday data stored for the symbol: `1t`, `1m`, or null when it has none.
 * Undefined when it cannot be found out; then nothing is held back, as in the menu.
 */
export async function readFinestStoredTimeFrame(
  api: Partial<CoverageApi> | null | undefined,
  instrument: InstrumentKey,
): Promise<FinestStoredTimeFrame> {
  if (typeof api?.getIntradayCoverage !== 'function') return undefined;
  try {
    const { finestTimeFrame } = await api.getIntradayCoverage({
      version: 1, symbol: instrument.symbol, exchange: instrument.exchange,
    });
    return finestTimeFrame === '1t' || finestTimeFrame === '1m' ? finestTimeFrame : null;
  } catch {
    return undefined;
  }
}

interface TimeframeGateDeps {
  getApi: () => Partial<CoverageApi> | null;
  getState: () => Pick<ChartStoreState, 'chartTabs' | 'activeChartTabId'> & Partial<Pick<ChartStoreState, 'snapshot'>>;
  /** UX-27: the other charts of the tab that follow the time frame of the active one. None when absent. */
  getLinkedCharts?: () => readonly Pick<ChartTabState, 'id' | 'instrument' | 'requestedInstrument'>[];
  /** Changes the time frame of the active chart, and of the linked charts not in `keep`, without asking. */
  setTimeframe: (timeframe: ChartTimeframe, keep?: ReadonlySet<string>) => void;
}

/**
 * Returns the gated choice of a time frame. It resolves to true when the chart changed, and to
 * false when the click was ignored: the symbol has no data fine enough, or another chart,
 * symbol or database was shown by the time the answer came.
 */
export function createTimeframeGate(deps: TimeframeGateDeps) {
  const shown = () => {
    const state = deps.getState();
    const tab = state.chartTabs.find((candidate) => candidate.id === state.activeChartTabId) ?? null;
    return {
      tabId: tab?.id ?? null,
      instrument: tab?.instrument ?? tab?.requestedInstrument ?? null,
      databasePath: state.snapshot?.activeDatabasePath ?? null,
    };
  };

  /** The linked charts whose own symbol has no data fine enough. Each symbol is asked for once. */
  const linkedWithoutData = async (timeframe: ChartTimeframe): Promise<ReadonlySet<string>> => {
    const answers = new Map<string, Promise<FinestStoredTimeFrame>>();
    const keep = new Set<string>();
    await Promise.all((deps.getLinkedCharts?.() ?? []).map(async (chart) => {
      const instrument = chart.instrument ?? chart.requestedInstrument;
      if (!instrument) return;
      const key = `${instrument.exchange}|${instrument.symbol}`;
      const answer = answers.get(key) ?? readFinestStoredTimeFrame(deps.getApi(), instrument);
      answers.set(key, answer);
      if (!chartTimeframeAvailability(timeframe, await answer, instrument.symbol).available) keep.add(chart.id);
    }));
    return keep;
  };

  return async (timeframe: ChartTimeframe): Promise<boolean> => {
    const asked = shown();
    // Day and longer are built from the daily file, which every symbol with a chart has.
    if (!isIntradayChartTimeframe(timeframe)) {
      deps.setTimeframe(timeframe);
      return true;
    }
    const [finest, keep] = await Promise.all([
      // A chart without a symbol has nothing to ask about; it only remembers the time frame.
      asked.instrument ? readFinestStoredTimeFrame(deps.getApi(), asked.instrument) : undefined,
      linkedWithoutData(timeframe),
    ]);
    const now = shown();
    if (
      now.tabId !== asked.tabId
      || now.databasePath !== asked.databasePath
      || now.instrument?.symbol !== asked.instrument?.symbol
      || now.instrument?.exchange !== asked.instrument?.exchange
    ) {
      return false;
    }
    if (!chartTimeframeAvailability(timeframe, finest, asked.instrument?.symbol ?? null).available) return false;
    if (keep.size) deps.setTimeframe(timeframe, keep);
    else deps.setTimeframe(timeframe);
    return true;
  };
}

/** The words of the message when a chart goes back to Daily because its symbol lacks the data. */
export function dailyFallbackMessage(symbol: string, timeframe: ChartTimeframe, finest: FinestStoredTimeFrame): string {
  const reason = chartTimeframeAvailability(timeframe, finest, symbol).reason;
  return `${reason ?? `${symbol} has no data for this time frame`}. Its daily chart is shown.`;
}

const FALLBACK_NOTICE_PAUSE_MS = 10_000;

/**
 * The message for a chart that went back to Daily. The charts of one tab are read one after
 * another, so a tab of several charts gets one message for all of them, not one for each.
 */
export function createFallbackNotice(now: () => number = Date.now) {
  const said = new Map<string, number>();
  return (groupId: string | null, message: string): string | null => {
    if (groupId === null) return message;
    const at = now();
    const before = said.get(groupId);
    said.set(groupId, at);
    if (before !== undefined && at - before < FALLBACK_NOTICE_PAUSE_MS) return null;
    return 'This tab has charts without data for their time frame. Their daily charts are shown.';
  };
}
