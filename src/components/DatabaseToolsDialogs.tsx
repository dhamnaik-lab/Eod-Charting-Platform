import { getActiveChartTab, useChartStore } from '@/store/chartStore';
import { useUiStore } from '@/store/uiStore';
import { BinaryEodParityDialog } from './BinaryEodParityDialog';
import { QuoteEditorDialog } from './QuoteEditorDialog';
import { MergeSymbolsDialog } from './MergeSymbolsDialog';

function matchesInstrumentKey(
  instrument: { symbol: string; exchange: string } | null | undefined,
  symbol: string,
  exchange: string,
): boolean {
  if (!instrument) {
    return false;
  }

  return instrument.symbol === symbol && instrument.exchange === exchange;
}

function activeTabMatchesInstrument(
  activeTab: ReturnType<typeof getActiveChartTab>,
  symbol: string,
  exchange: string,
): boolean {
  return (
    matchesInstrumentKey(activeTab?.instrument, symbol, exchange) ||
    matchesInstrumentKey(activeTab?.requestedInstrument, symbol, exchange)
  );
}

export function DatabaseToolsDialogs() {
  const snapshot = useChartStore((state) => state.snapshot);
  const chartTabs = useChartStore((state) => state.chartTabs);
  const activeChartTabId = useChartStore((state) => state.activeChartTabId);
  const refreshSnapshot = useChartStore((state) => state.refreshSnapshot);
  const loadInstrument = useChartStore((state) => state.loadInstrument);
  const reloadInstrumentTabs = useChartStore((state) => state.reloadInstrumentTabs);

  const quoteEditorOpen = useUiStore((state) => state.quoteEditorOpen);
  const quoteEditorOpenRequestCount = useUiStore((state) => state.quoteEditorOpenRequestCount);
  const quoteEditorTarget = useUiStore((state) => state.quoteEditorTarget);
  const clearQuoteEditorTarget = useUiStore((state) => state.clearQuoteEditorTarget);
  const closeQuoteEditor = useUiStore((state) => state.closeQuoteEditor);

  const mergeSymbolsOpen = useUiStore((state) => state.mergeSymbolsOpen);
  const mergeSymbolsOpenRequestCount = useUiStore((state) => state.mergeSymbolsOpenRequestCount);
  const closeMergeSymbols = useUiStore((state) => state.closeMergeSymbols);


  const binaryEodParityOpen = useUiStore((state) => state.binaryEodParityOpen);

  const activeTab = getActiveChartTab(chartTabs, activeChartTabId);
  const activeInstrument = activeTab?.instrument ?? null;
  const hasDatabase = Boolean(snapshot?.activeDatabasePath);

  return (
    <>
      {quoteEditorOpen ? (
        <QuoteEditorDialog
          activeInstrument={activeInstrument}
          hasDatabase={hasDatabase}
          onClose={closeQuoteEditor}
          onRefresh={refreshSnapshot}
          openRequestCount={quoteEditorOpenRequestCount}
          navigationTarget={quoteEditorTarget}
          onConsumeNavigationTarget={clearQuoteEditorTarget}
          onReloadInstrument={async (symbol, exchange, options) => {
            await reloadInstrumentTabs({ symbol, exchange }, options);
          }}
        />
      ) : null}
      {mergeSymbolsOpen ? (
        <MergeSymbolsDialog
          activeInstrument={activeInstrument}
          hasDatabase={hasDatabase}
          onClose={closeMergeSymbols}
          onRefresh={refreshSnapshot}
          openRequestCount={mergeSymbolsOpenRequestCount}
          onReloadInstrument={async (sourceSymbol, sourceExchange, targetSymbol, targetExchange, options) => {
            if (!activeTab) {
              return;
            }

            if (
              activeTabMatchesInstrument(activeTab, sourceSymbol, sourceExchange) ||
              activeTabMatchesInstrument(activeTab, targetSymbol, targetExchange)
            ) {
              await loadInstrument({ symbol: targetSymbol, exchange: targetExchange }, null, options);
            }
          }}
        />
      ) : null}
      {binaryEodParityOpen ? <BinaryEodParityDialog /> : null}
    </>
  );
}
