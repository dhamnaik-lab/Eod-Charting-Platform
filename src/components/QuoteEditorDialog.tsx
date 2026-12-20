import { useEffect, useMemo, useRef, useState } from 'react';
import { getDesktopApi, type QuoteDeleteProgressEvent, type QuoteInput, type QuoteRow } from '@/platform';
import { useActionConfirmation } from '@/components/common/useActionConfirmation';
import { FloatingWindow } from '@/components/FloatingWindow';
import { useWindowStore } from '@/store/windowStore';
import { getSidebarListWindow } from '@/features/watchlists/sidebarListWindow';
import {
  QUOTE_EDITOR_TABLE_CELL_STYLE,
  buildAllExchangeDeleteConfirmation,
  buildQuoteEditorExchangeOptions,
  formatQuoteEditorAllLoadSummary,
  normalizeQuoteEditorExchangeScope,
  quoteEditorExchangeLabel,
  resolveQuoteEditorWriteExchange,
  summarizeQuoteEditorRowsByExchange,
} from '@/features/quoteEditor/quoteEditorExchangeScope';

const QUOTE_HEADER_HEIGHT = 34;
const QUOTE_ROW_HEIGHT = 30;


interface QuoteFormState {
  date: string;
  open: string;
  high: string;
  low: string;
  close: string;
  volume: string;
}

type QuoteEditorMode = 'currentSymbolAllQuotes' | 'allSymbolsSingleDate';

function initialQuoteEditorMode(): QuoteEditorMode {
  return 'currentSymbolAllQuotes';
}

type InstrumentReloadOptions = {
  forceReload?: boolean;
  preserveViewport?: boolean;
};

export function QuoteEditorDialog({
  activeInstrument,
  hasDatabase,
  onClose,
  onRefresh,
  openRequestCount,
  onReloadInstrument,
}: {
  activeInstrument: { symbol: string; exchange: string } | null;
  hasDatabase: boolean;
  onClose: () => void;
  onRefresh: () => Promise<void>;
  openRequestCount: number;
  onReloadInstrument: (
    symbol: string,
    exchange: string,
    options?: InstrumentReloadOptions,
  ) => Promise<void>;
}) {
  const api = getDesktopApi();
  const QUOTE_EDITOR_WINDOW_ID = 'quote-editor';
  const confirmation = useActionConfirmation();

  const registerWindow = useWindowStore((state) => state.registerWindow);
  const openWindow = useWindowStore((state) => state.openWindow);
  const focusWindow = useWindowStore((state) => state.focusWindow);
  const closeWindow = useWindowStore((state) => state.closeWindow);

  const [symbol, setSymbol] = useState(activeInstrument?.symbol ?? '');
  const [exchange, setExchange] = useState(activeInstrument?.exchange ?? 'ALL');
  const [availableExchanges, setAvailableExchanges] = useState<string[]>([]);
  const [selectedQuoteExchange, setSelectedQuoteExchange] = useState<string | null>(null);
  const [mode, setMode] = useState<QuoteEditorMode>(initialQuoteEditorMode);
  const [quotes, setQuotes] = useState<QuoteRow[]>([]);
  const [selectedQuoteKey, setSelectedQuoteKey] = useState<string | null>(null);
  const [form, setForm] = useState<QuoteFormState>(createEmptyQuoteForm());
  const [deleteFromDate, setDeleteFromDate] = useState(todayIso());
  const [deleteToDate, setDeleteToDate] = useState(todayIso());
  const [loadedAllSymbolsDate, setLoadedAllSymbolsDate] = useState<string | null>(null);
  const [loadedAllSymbolsCount, setLoadedAllSymbolsCount] = useState<number>(0);
  const [status, setStatus] = useState<string>('');
  const [quoteDeleteProgress, setQuoteDeleteProgress] = useState<QuoteDeleteProgressEvent | null>(null);
  const [busy, setBusy] = useState(false);
  const quotesBodyRef = useRef<HTMLDivElement | null>(null);
  const quotesScrollRafRef = useRef<number | null>(null);
  const [quotesScroll, setQuotesScroll] = useState({ top: 0, height: 500 });

  useEffect(() => {
    registerWindow({
      id: QUOTE_EDITOR_WINDOW_ID,
      title: 'Quotations Editor',
      bounds: {
        x: 100,
        y: 60,
        width: 1100,
        height: 700,
      },
      minWidth: 800,
      minHeight: 500,
    });
  }, [registerWindow]);

  useEffect(() => {
    const container = quotesBodyRef.current;
    if (!container) {
      return undefined;
    }

    const measure = () => {
      const nextHeight = container.clientHeight || 500;
      const nextTop = container.scrollTop;
      setQuotesScroll((current) =>
        current.height === nextHeight && current.top === nextTop
          ? current
          : { top: nextTop, height: nextHeight },
      );
    };
    measure();
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : null;
    observer?.observe(container);
    window.addEventListener('resize', measure);
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', measure);
      if (quotesScrollRafRef.current !== null) {
        window.cancelAnimationFrame(quotesScrollRafRef.current);
        quotesScrollRafRef.current = null;
      }
    };
  }, []);

  const resetQuotesScroll = () => {
    if (quotesBodyRef.current) {
      quotesBodyRef.current.scrollTop = 0;
    }
    setQuotesScroll((current) => (current.top === 0 ? current : { ...current, top: 0 }));
  };

  const handleQuotesScroll = () => {
    if (quotesScrollRafRef.current !== null) {
      return;
    }
    quotesScrollRafRef.current = window.requestAnimationFrame(() => {
      quotesScrollRafRef.current = null;
      const container = quotesBodyRef.current;
      if (!container) {
        return;
      }
      const nextTop = container.scrollTop;
      const nextHeight = container.clientHeight || 500;
      const nextRow = Math.floor(Math.max(0, nextTop - QUOTE_HEADER_HEIGHT) / QUOTE_ROW_HEIGHT);
      setQuotesScroll((current) => {
        const currentRow = Math.floor(Math.max(0, current.top - QUOTE_HEADER_HEIGHT) / QUOTE_ROW_HEIGHT);
        if (currentRow === nextRow && current.height === nextHeight) {
          return current;
        }
        return { top: nextTop, height: nextHeight };
      });
    });
  };

  useEffect(() => {
    if (!hasDatabase) {
      setStatus('Open a database first.');
      setQuotes([]);
      resetQuotesScroll();
      setSelectedQuoteKey(null);
      setSelectedQuoteExchange(null);
      setForm(createEmptyQuoteForm());
      setDeleteFromDate(todayIso());
      setDeleteToDate(todayIso());
      setLoadedAllSymbolsDate(null);
      setLoadedAllSymbolsCount(0);
      setQuoteDeleteProgress(null);
      return;
    }

    setStatus('');
  }, [hasDatabase]);

  useEffect(() => {
    if (!api) {
      return undefined;
    }

    return api.onQuoteDeleteProgress((event) => {
      setQuoteDeleteProgress(event);
      setStatus(event.message);
    });
  }, [api]);

  useEffect(() => {
    if (openRequestCount > 0) {
      openWindow(QUOTE_EDITOR_WINDOW_ID);
      focusWindow(QUOTE_EDITOR_WINDOW_ID);
    }
  }, [openRequestCount, openWindow, focusWindow]);

  useEffect(() => {
    if (!hasDatabase || !api || typeof api.listExchanges !== 'function') {
      setAvailableExchanges([]);
      return undefined;
    }

    let active = true;
    void api
      .listExchanges()
      .then((exchanges) => {
        if (!active) {
          return;
        }
        const cleaned = Array.from(
          new Set(
            (exchanges ?? [])
              .map((item) => normalizeQuoteEditorExchangeScope(item))
              .filter((item): item is string => Boolean(item) && item !== 'ALL'),
          ),
        );
        setAvailableExchanges(cleaned);
      })
      .catch(() => {
        if (active) {
          setAvailableExchanges([]);
        }
      });

    return () => {
      active = false;
    };
  }, [api, hasDatabase, openRequestCount]);

  const exchangeOptions = useMemo(
    () => buildQuoteEditorExchangeOptions(availableExchanges, exchange),
    [availableExchanges, exchange],
  );
  const showExchangeColumn =
    mode === 'allSymbolsSingleDate' && normalizeQuoteEditorExchangeScope(exchange) === 'ALL';
  const quoteRowWindow = getSidebarListWindow(
    quotes.length,
    quotesScroll.top,
    quotesScroll.height,
    QUOTE_ROW_HEIGHT,
    QUOTE_HEADER_HEIGHT,
  );

  const switchQuoteEditorMode = (nextMode: QuoteEditorMode) => {
    if (nextMode === mode) {
      return;
    }

    const nextDate = form.date || todayIso();
    setMode(nextMode);
    setQuotes([]);
    resetQuotesScroll();
    setSelectedQuoteKey(null);
    setSelectedQuoteExchange(null);
    setLoadedAllSymbolsDate(null);
    setLoadedAllSymbolsCount(0);
    setQuoteDeleteProgress(null);
    setStatus('');
    setDeleteFromDate(nextDate);
    setDeleteToDate(nextDate);

    if (nextMode === 'currentSymbolAllQuotes') {
      setSymbol(activeInstrument?.symbol ?? '');
      const activeExchange = activeInstrument?.exchange
        ? normalizeQuoteEditorExchangeScope(activeInstrument.exchange)
        : null;
      const currentScope = normalizeQuoteEditorExchangeScope(exchange);
      setExchange(
        (activeExchange && activeExchange !== 'ALL' ? activeExchange : null) ??
          (currentScope && currentScope !== 'ALL' ? currentScope : null) ??
          availableExchanges[0] ??
          'ALL',
      );
      setForm(createEmptyQuoteForm());
      return;
    }

    setExchange('ALL');
    setSymbol('');
    setForm(createEmptyQuoteForm(nextDate));
  };

  const loadQuotes = async () => {
    if (!api) {
      return;
    }

    setBusy(true);
    setQuoteDeleteProgress(null);
    setStatus(
      mode === 'currentSymbolAllQuotes'
        ? 'Loading symbol quotes...'
        : `Loading ${quoteEditorExchangeLabel(exchange)} quotes for ${form.date}...`,
    );
    try {
      const normalizedExchange = normalizeQuoteEditorExchangeScope(exchange) ?? 'ALL';
      let rows: QuoteRow[] = [];

      if (mode === 'currentSymbolAllQuotes') {
        if (!symbol.trim()) {
          setStatus('Enter a symbol to load quotes.');
          return;
        }

        if (normalizedExchange === 'ALL') {
          setStatus('Choose a concrete exchange before loading a single symbol.');
          return;
        }

        setLoadedAllSymbolsDate(null);
        setLoadedAllSymbolsCount(0);

        rows = await api.listQuotes({
          symbol: symbol.trim().toUpperCase(),
          exchange: normalizedExchange,
          limit: 500,
        });
      } else {
        rows = await api.listQuotesByDate({
          exchange: normalizedExchange,
          date: form.date,
          limit: normalizedExchange === 'ALL' ? 50000 : 10000,
        });
        setLoadedAllSymbolsDate(form.date);
        setLoadedAllSymbolsCount(rows.length);
      }

      setQuotes(rows);
      resetQuotesScroll();
      if (rows[0]) {
        selectQuoteRow(rows[0], setSelectedQuoteKey, setSymbol, setForm);
        setSelectedQuoteExchange(rows[0].exchange);
        setDeleteFromDate(rows[0].date);
        setDeleteToDate(rows[0].date);
        setStatus(
          mode === 'currentSymbolAllQuotes'
            ? `Loaded ${rows.length} quotes.`
            : normalizedExchange === 'ALL'
              ? formatQuoteEditorAllLoadSummary(
                  form.date,
                  rows.length,
                  summarizeQuoteEditorRowsByExchange(rows, availableExchanges),
                )
              : `Loaded ${rows.length} quotes for ${form.date}.`,
        );
      } else {
        setSelectedQuoteKey(null);
        setSelectedQuoteExchange(null);
        setSymbol(mode === 'currentSymbolAllQuotes' ? symbol : '');
        setForm(createEmptyQuoteForm(mode === 'allSymbolsSingleDate' ? form.date : todayIso()));
        const fallbackDate = mode === 'allSymbolsSingleDate' ? form.date : todayIso();
        setDeleteFromDate(fallbackDate);
        setDeleteToDate(fallbackDate);
        setStatus(
          mode === 'currentSymbolAllQuotes'
            ? 'No quotes found for this symbol.'
            : `No quotes found for ${normalizedExchange} on ${form.date}.`,
        );
      }
    } catch (error) {
      setStatus(error instanceof Error ? error.message : 'Could not load quotes.');
    } finally {
      setBusy(false);
    }
  };

  const saveQuote = async () => {
    if (!api) {
      return;
    }

    const normalizedSymbol = symbol.trim().toUpperCase();
    if (!normalizedSymbol) {
      setStatus(
        mode === 'currentSymbolAllQuotes'
          ? 'Enter a symbol before saving a quote.'
          : 'Select or enter a symbol before saving this date.',
      );
      return;
    }

    const writeExchange = resolveQuoteEditorWriteExchange(exchange, selectedQuoteExchange);
    if (!writeExchange) {
      setStatus('Choose a concrete exchange or select a row before saving while the exchange filter is ALL.');
      return;
    }

    const validationError = validateQuoteForm(form);
    if (validationError) {
      setStatus(validationError);
      return;
    }

    setBusy(true);
    setQuoteDeleteProgress(null);
    setStatus(
      mode === 'currentSymbolAllQuotes'
        ? 'Saving quote...'
        : `Saving ${normalizedSymbol} on ${form.date}...`,
    );
    try {
      const payload = buildQuotePayload(symbol, writeExchange, form);
      const saved = await api.upsertQuote(payload);
      const rows =
        mode === 'currentSymbolAllQuotes'
          ? await api.listQuotes({ symbol: payload.symbol, exchange: payload.exchange, limit: 500 })
          : upsertQuoteRowBySymbol(quotes, saved);
      setQuotes(rows);
      selectQuoteRow(saved, setSelectedQuoteKey, setSymbol, setForm);
      setSelectedQuoteExchange(saved.exchange);
      setDeleteFromDate(saved.date);
      setDeleteToDate(saved.date);
      if (mode === 'allSymbolsSingleDate') {
        setLoadedAllSymbolsDate(saved.date);
        setLoadedAllSymbolsCount(rows.length);
      }
      await onRefresh();
      await onReloadInstrument(payload.symbol, payload.exchange, { forceReload: true, preserveViewport: true });
      setStatus(
        mode === 'currentSymbolAllQuotes'
          ? `Saved ${payload.symbol} ${payload.date}.`
          : `Saved ${payload.symbol} on ${payload.date} and refreshed the date view.`,
      );
    } catch (error) {
      setStatus(error instanceof Error ? error.message : 'Could not save quote.');
    } finally {
      setBusy(false);
    }
  };

  const deleteQuoteRow = async () => {
    if (!api) {
      return;
    }

    const normalizedExchange = normalizeQuoteEditorExchangeScope(exchange) ?? 'ALL';
    const normalizedFromDate = deleteFromDate || form.date;
    const normalizedToDate = deleteToDate || normalizedFromDate;
    if (!normalizedFromDate || !normalizedToDate) {
      setStatus('Select a delete date or date range first.');
      return;
    }

    const [fromDate, toDate] =
      normalizedFromDate <= normalizedToDate
        ? [normalizedFromDate, normalizedToDate]
        : [normalizedToDate, normalizedFromDate];

    if (mode === 'allSymbolsSingleDate') {
      setBusy(true);
      setQuoteDeleteProgress(null);
      try {
        const singleDateDelete = fromDate === toDate;
        let rowsForDate = singleDateDelete && loadedAllSymbolsDate === fromDate ? quotes : [];
        if (singleDateDelete && (loadedAllSymbolsDate !== fromDate || rowsForDate.length === 0)) {
          setStatus(`Loading ${normalizedExchange} quotes for ${fromDate} before delete...`);
          rowsForDate = await api.listQuotesByDate({
            exchange: normalizedExchange,
            date: fromDate,
            limit: normalizedExchange === 'ALL' ? 50000 : 10000,
          });
          setLoadedAllSymbolsDate(fromDate);
          setLoadedAllSymbolsCount(rowsForDate.length);
          setQuotes(rowsForDate);
          resetQuotesScroll();
          if (rowsForDate[0]) {
            selectQuoteRow(rowsForDate[0], setSelectedQuoteKey, setSymbol, setForm);
            setSelectedQuoteExchange(rowsForDate[0].exchange);
          } else {
            setSelectedQuoteKey(null);
            setSelectedQuoteExchange(null);
            setSymbol('');
            setForm(createEmptyQuoteForm(fromDate));
          }
        }

        if (singleDateDelete && rowsForDate.length === 0) {
          setDeleteFromDate(fromDate);
          setDeleteToDate(fromDate);
          setStatus(`No quotes found for ${normalizedExchange} on ${fromDate}. Nothing to delete.`);
          return;
        }

        if (
          normalizedExchange === 'ALL' &&
          !await confirmation.confirm(
            buildAllExchangeDeleteConfirmation(fromDate, toDate, availableExchanges),
          )
        ) {
          setStatus('Delete cancelled.');
          return;
        }

        setStatus(
          singleDateDelete
            ? `Deleting ${rowsForDate.length} quote(s) on ${fromDate} across ${normalizedExchange}...`
            : `Deleting quotes from ${fromDate} to ${toDate} across ${normalizedExchange}...`,
        );
        const result = await api.deleteQuoteDate({
          exchange: normalizedExchange,
          date: fromDate,
          toDate: singleDateDelete ? undefined : toDate,
          symbols:
            singleDateDelete && normalizedExchange !== 'ALL'
              ? rowsForDate.map((row) => row.symbol)
              : undefined,
        });
        if (result.success) {
          setQuotes([]);
          resetQuotesScroll();
          setSelectedQuoteKey(null);
          setSelectedQuoteExchange(null);
          setSymbol('');
          setForm(createEmptyQuoteForm(singleDateDelete ? fromDate : toDate));
          setDeleteFromDate(fromDate);
          setDeleteToDate(singleDateDelete ? fromDate : toDate);
          setLoadedAllSymbolsDate(singleDateDelete ? fromDate : null);
          setLoadedAllSymbolsCount(0);
          await onRefresh();
          if (
            activeInstrument &&
            (normalizedExchange === 'ALL' ||
              normalizeQuoteEditorExchangeScope(activeInstrument.exchange) === normalizedExchange)
          ) {
            await onReloadInstrument(activeInstrument.symbol, activeInstrument.exchange, {
              forceReload: true,
              preserveViewport: true,
            });
          }
        } else {
          if (singleDateDelete) {
            setLoadedAllSymbolsDate(fromDate);
            setLoadedAllSymbolsCount(rowsForDate.length);
          }
        }
        setStatus(
          result.success
            ? singleDateDelete
              ? `Deleted ${result.deleted} quote(s) on ${fromDate} across ${normalizedExchange}.`
              : `Deleted ${result.deleted} quote(s) from ${fromDate} to ${toDate} across ${normalizedExchange}.`
            : singleDateDelete
              ? `No matching quotes were deleted on ${fromDate}.`
              : `No matching quotes were deleted from ${fromDate} to ${toDate}.`,
        );
        setQuoteDeleteProgress(null);
      } catch (error) {
        setStatus(error instanceof Error ? error.message : 'Could not delete quote.');
        setQuoteDeleteProgress(null);
      } finally {
        setBusy(false);
      }
      return;
    }

    const normalizedSymbol = symbol.trim().toUpperCase();
    if (!normalizedSymbol) {
      setStatus('Enter a symbol before deleting quotes.');
      return;
    }
    if (normalizedExchange === 'ALL') {
      setStatus('Choose a concrete exchange before deleting a single symbol.');
      return;
    }

    setBusy(true);
    setQuoteDeleteProgress(null);
    setStatus('');
    try {
      const result =
        fromDate === toDate
          ? await api.deleteQuote({
              symbol: normalizedSymbol,
              exchange: normalizedExchange,
              date: fromDate,
            })
          : await api.deleteQuoteRange({
              symbol: normalizedSymbol,
              exchange: normalizedExchange,
              fromDate,
              toDate,
            });
      const rows = await api.listQuotes({ symbol: normalizedSymbol, exchange: normalizedExchange, limit: 500 });
      setQuotes(rows);
      resetQuotesScroll();
      if (rows[0]) {
        selectQuoteRow(rows[0], setSelectedQuoteKey, setSymbol, setForm);
        setSelectedQuoteExchange(rows[0].exchange);
        setDeleteFromDate(rows[0].date);
        setDeleteToDate(rows[0].date);
      } else {
        setSelectedQuoteKey(null);
        setSelectedQuoteExchange(null);
        setForm(createEmptyQuoteForm());
        setDeleteFromDate(fromDate);
        setDeleteToDate(toDate);
      }
      await onRefresh();
      await onReloadInstrument(normalizedSymbol, normalizedExchange, { forceReload: true, preserveViewport: true });
      setStatus(
        result.success
          ? fromDate === toDate
            ? `Deleted ${fromDate}.`
            : `Deleted ${result.deleted} quote(s) from ${fromDate} to ${toDate}.`
          : fromDate === toDate
            ? 'No matching quote was deleted.'
            : 'No matching quotes were deleted in the selected range.',
      );
    } catch (error) {
      setStatus(error instanceof Error ? error.message : 'Could not delete quote.');
    } finally {
      setBusy(false);
    }
  };

  const jumpToSelected = () => {
    if (!selectedQuoteKey || !quotesBodyRef.current) {
      return;
    }

    const rowIndex = quotes.findIndex((row) => quoteRowKey(row) === selectedQuoteKey);
    if (rowIndex < 0) {
      return;
    }

    const container = quotesBodyRef.current;
    const rowTop = QUOTE_HEADER_HEIGHT + rowIndex * QUOTE_ROW_HEIGHT;
    const rowBottom = rowTop + QUOTE_ROW_HEIGHT;
    const visibleTop = container.scrollTop + QUOTE_HEADER_HEIGHT;
    const visibleBottom = container.scrollTop + container.clientHeight;
    let nextTop = container.scrollTop;
    if (rowTop < visibleTop) {
      nextTop = Math.max(0, rowTop - QUOTE_HEADER_HEIGHT);
    } else if (rowBottom > visibleBottom) {
      nextTop = Math.max(0, rowBottom - container.clientHeight);
    }
    if (nextTop !== container.scrollTop) {
      container.scrollTop = nextTop;
      setQuotesScroll((current) => (current.top === nextTop ? current : { ...current, top: nextTop }));
    }
  };

  const handleClose = () => {
    closeWindow(QUOTE_EDITOR_WINDOW_ID);
    onClose();
  };
  const quoteStatusMessage =
    status ||
    (mode === 'currentSymbolAllQuotes'
      ? 'Load a symbol, then edit the selected row from the left pane.'
      : 'Load one date to inspect quotes across all symbols on that session. Delete will auto-load a single date if needed, or delete a selected date range across the exchange.');
  const quoteProgressMessage =
    busy && quoteDeleteProgress
      ? `${quoteDeleteProgress.processedFiles}/${quoteDeleteProgress.totalFiles} files${
          quoteDeleteProgress.currentSymbol ? ` - ${quoteDeleteProgress.currentSymbol}` : ''
        } (${quoteDeleteProgress.percent}%)`
      : null;

  return (
    <FloatingWindow id={QUOTE_EDITOR_WINDOW_ID} onClose={handleClose}>
      {confirmation.dialog}
      <div style={quoteEditorWindowBodyStyle}>
        <div style={quoteEditorLayoutStyle}>
          <div style={quoteEditorLeftPaneStyle}>
            <div style={quoteModePanelStyle}>
              <div style={quotePanelTitleStyle}>Mode</div>
              <label style={utilityCheckboxRowStyle}>
                <input
                  type="radio"
                  checked={mode === 'currentSymbolAllQuotes'}
                  onChange={() => switchQuoteEditorMode('currentSymbolAllQuotes')}
                />
                <span>Single Symbol / Date Range</span>
              </label>
              <label style={utilityCheckboxRowStyle}>
                <input
                  type="radio"
                  checked={mode === 'allSymbolsSingleDate'}
                  onChange={() => switchQuoteEditorMode('allSymbolsSingleDate')}
                />
                <span>All Symbols / Date Tools</span>
              </label>
              <div style={quotePanelNoteStyle}>
                {mode === 'currentSymbolAllQuotes'
                  ? 'Load one symbol and edit its full local quote history.'
                  : 'Load one exchange/date to inspect symbols. Delete supports one date or a date range across all symbols.'}
              </div>
            </div>

            <div style={quoteEditorFormGridStyle}>
              <div style={utilityFieldLabelStyle}>Ticker:</div>
              <div style={quoteEditorTickerExchangeRowStyle}>
                <input
                  value={symbol}
                  onChange={(event) => {
                    setSymbol(event.target.value);
                    if (normalizeQuoteEditorExchangeScope(exchange) === 'ALL') {
                      setSelectedQuoteKey(null);
                      setSelectedQuoteExchange(null);
                    }
                  }}
                  style={utilityInputStyle}
                />
                <select
                  value={normalizeQuoteEditorExchangeScope(exchange) ?? 'ALL'}
                  onChange={(event) => {
                    setExchange(event.target.value);
                    setSelectedQuoteExchange(null);
                    setSelectedQuoteKey(null);
                    setQuotes([]);
                    resetQuotesScroll();
                    setLoadedAllSymbolsDate(null);
                    setLoadedAllSymbolsCount(0);
                    if (mode === 'allSymbolsSingleDate') {
                      setSymbol('');
                    }
                    setStatus('');
                  }}
                  style={utilityExchangeInputStyle}
                  aria-label="Quote Editor exchange filter"
                >
                  {exchangeOptions.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>
              </div>

              <div style={utilityFieldLabelStyle}>Date:</div>
              <input
                type="date"
                value={form.date}
                onChange={(event) => {
                  const value = event.target.value;
                  patchQuoteForm(setForm, 'date', value);
                  if (mode === 'allSymbolsSingleDate') {
                    setSelectedQuoteKey(null);
                    setSelectedQuoteExchange(null);
                    setSymbol('');
                    setDeleteFromDate(value);
                    if (!deleteToDate) {
                      setDeleteToDate(value);
                    }
                  } else if (!selectedQuoteKey) {
                    setDeleteFromDate(value);
                    setDeleteToDate(value);
                  }
                }}
                style={utilityInputStyle}
              />

              <div style={utilityFieldLabelStyle}>
                {mode === 'currentSymbolAllQuotes' ? 'Delete From:' : 'Delete From:'}
              </div>
              <input
                type="date"
                value={deleteFromDate}
                onChange={(event) => {
                  const value = event.target.value;
                  setDeleteFromDate(value);
                }}
                style={utilityInputStyle}
              />

              <>
                <div style={utilityFieldLabelStyle}>
                  {mode === 'currentSymbolAllQuotes' ? 'Delete To:' : 'Delete To:'}
                </div>
                <input
                  type="date"
                  value={deleteToDate}
                  onChange={(event) => setDeleteToDate(event.target.value)}
                  style={utilityInputStyle}
                />
              </>

              <div style={utilityFieldLabelStyle}>Open:</div>
              <input
                type="number"
                step="0.01"
                value={form.open}
                onChange={(event) => patchQuoteForm(setForm, 'open', event.target.value)}
                style={utilityInputStyle}
              />

              <div style={utilityFieldLabelStyle}>High:</div>
              <input
                type="number"
                step="0.01"
                value={form.high}
                onChange={(event) => patchQuoteForm(setForm, 'high', event.target.value)}
                style={utilityInputStyle}
              />

              <div style={utilityFieldLabelStyle}>Low:</div>
              <input
                type="number"
                step="0.01"
                value={form.low}
                onChange={(event) => patchQuoteForm(setForm, 'low', event.target.value)}
                style={utilityInputStyle}
              />

              <div style={utilityFieldLabelStyle}>Close:</div>
              <input
                type="number"
                step="0.01"
                value={form.close}
                onChange={(event) => patchQuoteForm(setForm, 'close', event.target.value)}
                style={utilityInputStyle}
              />

              <div style={utilityFieldLabelStyle}>Volume:</div>
              <input
                type="number"
                step="1"
                min="0"
                value={form.volume}
                onChange={(event) => patchQuoteForm(setForm, 'volume', event.target.value)}
                style={utilityInputStyle}
              />
            </div>

            <div style={quoteEditorActionGridStyle}>
              <button type="button" style={modalButtonStyle} onClick={() => void loadQuotes()} disabled={busy || !hasDatabase}>
                Load
              </button>
              <button
                type="button"
                style={modalButtonStyle}
                onClick={() => {
                  const nextDate =
                    mode === 'allSymbolsSingleDate' ? deleteFromDate || form.date || todayIso() : todayIso();
                  setSelectedQuoteKey(null);
                  setSelectedQuoteExchange(null);
                  if (mode === 'allSymbolsSingleDate') {
                    setSymbol('');
                  }
                  setForm(createEmptyQuoteForm(nextDate));
                  setDeleteFromDate(nextDate);
                  setDeleteToDate(nextDate);
                  setStatus(
                    mode === 'currentSymbolAllQuotes'
                      ? 'Ready to enter a new quote row.'
                      : `Ready to enter or review a single quote for ${nextDate}.`,
                  );
                }}
                disabled={busy}
              >
                New
              </button>
              <button
                type="button"
                style={primaryButtonStyle}
                onClick={() => void saveQuote()}
                disabled={busy || !hasDatabase || !symbol.trim()}
              >
                Save
              </button>
              <button
                type="button"
                style={modalButtonStyle}
                onClick={() => void deleteQuoteRow()}
                disabled={
                  busy ||
                  !hasDatabase ||
                  !deleteFromDate ||
                  !deleteToDate ||
                  (mode === 'currentSymbolAllQuotes' && !symbol.trim())
                }
              >
                Delete
              </button>
              <button type="button" style={modalButtonStyle} onClick={jumpToSelected} disabled={!selectedQuoteKey}>
                Go To Selected
              </button>
              <button type="button" style={modalButtonStyle} onClick={handleClose}>
                Close
              </button>
            </div>

          </div>

          <div style={quoteEditorRightPaneStyle}>
            <div style={quoteEditorHeaderRowStyle}>
              <span>
                {mode === 'currentSymbolAllQuotes'
                  ? symbol.trim()
                    ? `${quoteEditorExchangeLabel(exchange)}:${symbol.trim().toUpperCase()}`
                    : 'No symbol loaded'
                  : `${quoteEditorExchangeLabel(exchange)} ${form.date}`}
              </span>
              <span>{quotes.length} rows</span>
            </div>
            <div style={tableFrameStyle}>
              <div ref={quotesBodyRef} style={quotesBodyStyle} onScroll={handleQuotesScroll}>
                <div style={quoteEditorTableInnerStyle(showExchangeColumn)}>
                  <div style={quoteEditorStickyHeaderStyle(showExchangeColumn)}>
                    <span style={QUOTE_EDITOR_TABLE_CELL_STYLE}>Ticker</span>
                    {showExchangeColumn ? (
                      <span style={QUOTE_EDITOR_TABLE_CELL_STYLE}>Exchange</span>
                    ) : null}
                    <span style={QUOTE_EDITOR_TABLE_CELL_STYLE}>Date</span>
                    <span style={QUOTE_EDITOR_TABLE_CELL_STYLE}>Close</span>
                    <span style={QUOTE_EDITOR_TABLE_CELL_STYLE}>Open</span>
                    <span style={QUOTE_EDITOR_TABLE_CELL_STYLE}>High</span>
                    <span style={QUOTE_EDITOR_TABLE_CELL_STYLE}>Low</span>
                    <span style={QUOTE_EDITOR_TABLE_CELL_STYLE}>Volume</span>
                  </div>
                  {quoteRowWindow.topSpacer > 0 ? (
                    <div aria-hidden="true" style={{ height: quoteRowWindow.topSpacer, flex: '0 0 auto' }} />
                  ) : null}
                  {quotes.slice(quoteRowWindow.start, quoteRowWindow.end).map((row) => (
                    <button
                      key={quoteRowKey(row)}
                      type="button"
                      data-quote-key={quoteRowKey(row)}
                      style={quoteEditorGridStyle(
                        showExchangeColumn,
                        false,
                        selectedQuoteKey === quoteRowKey(row),
                      )}
                      onClick={() => {
                        selectQuoteRow(row, setSelectedQuoteKey, setSymbol, setForm);
                        setSelectedQuoteExchange(row.exchange);
                        setDeleteFromDate(row.date);
                        setDeleteToDate(row.date);
                      }}
                    >
                      <span style={QUOTE_EDITOR_TABLE_CELL_STYLE} title={row.symbol}>
                        {row.symbol}
                      </span>
                      {showExchangeColumn ? (
                        <span style={QUOTE_EDITOR_TABLE_CELL_STYLE} title={quoteEditorExchangeLabel(row.exchange)}>
                          {quoteEditorExchangeLabel(row.exchange)}
                        </span>
                      ) : null}
                      <span style={QUOTE_EDITOR_TABLE_CELL_STYLE} title={row.date}>{row.date}</span>
                      <span style={QUOTE_EDITOR_TABLE_CELL_STYLE}>{row.close.toFixed(2)}</span>
                      <span style={QUOTE_EDITOR_TABLE_CELL_STYLE}>{row.open.toFixed(2)}</span>
                      <span style={QUOTE_EDITOR_TABLE_CELL_STYLE}>{row.high.toFixed(2)}</span>
                      <span style={QUOTE_EDITOR_TABLE_CELL_STYLE}>{row.low.toFixed(2)}</span>
                      <span style={QUOTE_EDITOR_TABLE_CELL_STYLE}>{row.volume.toLocaleString()}</span>
                    </button>
                  ))}
                  {quoteRowWindow.bottomSpacer > 0 ? (
                    <div aria-hidden="true" style={{ height: quoteRowWindow.bottomSpacer, flex: '0 0 auto' }} />
                  ) : null}
                </div>
              </div>
            </div>
          </div>
        </div>
        <div style={quoteEditorStatusBarStyle}>
          <span style={quoteEditorStatusTextStyle}>{quoteStatusMessage}</span>
          {quoteProgressMessage ? <span style={quoteEditorProgressTextStyle}>{quoteProgressMessage}</span> : null}
        </div>
      </div>
    </FloatingWindow>
  );
}

function createEmptyQuoteForm(date = todayIso()): QuoteFormState {
  return {
    date,
    open: '',
    high: '',
    low: '',
    close: '',
    volume: '0',
  };
}

function buildQuotePayload(symbol: string, exchange: string, form: QuoteFormState): QuoteInput {
  const normalizedExchange = normalizeQuoteEditorExchangeScope(exchange);
  if (!normalizedExchange || normalizedExchange === 'ALL') {
    throw new Error('A concrete exchange is required before saving a quote.');
  }
  return {
    symbol: symbol.trim().toUpperCase(),
    exchange: normalizedExchange,
    date: form.date,
    open: Number(form.open),
    high: Number(form.high),
    low: Number(form.low),
    close: Number(form.close),
    volume: Number(form.volume),
  };
}

function quoteRowKey(row: Pick<QuoteRow, 'exchange' | 'symbol' | 'date'>): string {
  return `${row.exchange}:${row.symbol}:${row.date}`;
}

function upsertQuoteRowBySymbol(rows: QuoteRow[], nextRow: QuoteRow): QuoteRow[] {
  const nextKey = `${nextRow.exchange}:${nextRow.symbol}`;
  const merged = rows.filter((row) => `${row.exchange}:${row.symbol}` !== nextKey);
  merged.push(nextRow);
  merged.sort((left, right) => left.exchange.localeCompare(right.exchange) || left.symbol.localeCompare(right.symbol));
  return merged;
}

function selectQuoteRow(
  row: QuoteRow,
  setSelectedQuoteKey: React.Dispatch<React.SetStateAction<string | null>>,
  setSymbol: React.Dispatch<React.SetStateAction<string>>,
  setForm: React.Dispatch<React.SetStateAction<QuoteFormState>>,
) {
  setSelectedQuoteKey(quoteRowKey(row));
  setSymbol(row.symbol);
  setForm({
    date: row.date,
    open: String(row.open),
    high: String(row.high),
    low: String(row.low),
    close: String(row.close),
    volume: String(row.volume),
  });
}

function patchQuoteForm(
  setForm: React.Dispatch<React.SetStateAction<QuoteFormState>>,
  key: keyof QuoteFormState,
  value: string,
) {
  setForm((state) => ({ ...state, [key]: value }));
}

function validateQuoteForm(form: QuoteFormState): string | null {
  const requiredFields: Array<[keyof QuoteFormState, string]> = [
    ['open', 'Open'],
    ['high', 'High'],
    ['low', 'Low'],
    ['close', 'Close'],
  ];

  for (const [key, label] of requiredFields) {
    if (!form[key].trim()) {
      return `${label} is required before saving a quote.`;
    }
  }

  const numericFields: Array<[keyof QuoteFormState, string]> = [
    ['open', 'Open'],
    ['high', 'High'],
    ['low', 'Low'],
    ['close', 'Close'],
  ];

  for (const [key, label] of numericFields) {
    const value = Number(form[key]);
    if (!Number.isFinite(value) || value <= 0) {
      return `${label} must be greater than zero.`;
    }
  }

  return null;
}

function todayIso(): string {
  return new Date().toISOString().slice(0, 10);
}

const quoteEditorLayoutStyle: React.CSSProperties = {
  display: 'grid',
  gridTemplateColumns: '280px minmax(0, 1fr)',
  gap: 14,
  height: '100%',
  minHeight: 0,
  flex: 1,
  overflow: 'hidden',
};

const quoteEditorWindowBodyStyle: React.CSSProperties = {
  boxSizing: 'border-box',
  display: 'flex',
  flexDirection: 'column',
  height: '100%',
  minHeight: 0,
  overflow: 'hidden',
  padding: 12,
};

const quoteEditorLeftPaneStyle: React.CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 10,
  minWidth: 0,
  minHeight: 0,
  overflow: 'auto',
  overscrollBehavior: 'contain',
  scrollbarGutter: 'stable',
  paddingRight: 4,
};

const quoteEditorRightPaneStyle: React.CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 8,
  minWidth: 0,
  minHeight: 0,
};

const quoteModePanelStyle: React.CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 6,
  padding: '8px 10px',
  border: '1px solid var(--border)',
  background: 'var(--control-bg)',
};

const quotePanelNoteStyle: React.CSSProperties = {
  color: 'var(--text-dim)',
  fontSize: 12,
};

const quoteEditorFormGridStyle: React.CSSProperties = {
  display: 'grid',
  gridTemplateColumns: '68px minmax(0, 1fr)',
  gap: '7px 10px',
  alignItems: 'center',
};

const quoteEditorActionGridStyle: React.CSSProperties = {
  display: 'grid',
  gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
  gap: 7,
};

const quoteEditorStatusBarStyle: React.CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: 12,
  flexShrink: 0,
  minHeight: 34,
  marginTop: 10,
  padding: '0 10px',
  border: '1px solid var(--border)',
  background: 'var(--control-bg)',
  color: 'var(--text-dim)',
  fontSize: 12,
  lineHeight: 1.35,
  overflow: 'hidden',
};

const quoteEditorStatusTextStyle: React.CSSProperties = {
  minWidth: 0,
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
};

const quoteEditorProgressTextStyle: React.CSSProperties = {
  flexShrink: 0,
  color: 'var(--accent-text)',
  fontVariantNumeric: 'tabular-nums',
  whiteSpace: 'nowrap',
};

const quoteEditorHeaderRowStyle: React.CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: 12,
  color: 'var(--text-dim)',
  fontSize: 12,
};

function quoteEditorGridStyle(
  showExchange: boolean,
  header: boolean,
  active = false,
): React.CSSProperties {
  return {
    display: 'grid',
    gridTemplateColumns: showExchange
      ? 'minmax(150px, 1.35fr) 84px 100px repeat(4, minmax(76px, 1fr)) 100px'
      : 'minmax(150px, 1.35fr) 100px repeat(4, minmax(76px, 1fr)) 100px',
    gap: 8,
    alignItems: 'center',
    boxSizing: 'border-box',
    width: '100%',
    flexShrink: 0,
    height: header ? QUOTE_HEADER_HEIGHT : QUOTE_ROW_HEIGHT,
    minHeight: header ? QUOTE_HEADER_HEIGHT : QUOTE_ROW_HEIGHT,
    padding: '0 10px',
    border: '0',
    borderBottom: '1px solid var(--border)',
    background: header ? 'var(--bg2)' : active ? 'var(--blue-dim)' : 'transparent',
    color: header ? 'var(--text-dim)' : 'var(--text)',
    cursor: header ? 'default' : 'pointer',
    textAlign: 'left',
    fontSize: 12,
    textTransform: header ? 'uppercase' : undefined,
    letterSpacing: header ? '0.04em' : undefined,
  };
}

function quoteEditorStickyHeaderStyle(showExchange: boolean): React.CSSProperties {
  return {
    ...quoteEditorGridStyle(showExchange, true),
    position: 'sticky',
    top: 0,
    zIndex: 2,
  };
}

function quoteEditorTableInnerStyle(showExchange: boolean): React.CSSProperties {
  return {
    display: 'flex',
    flexDirection: 'column',
    width: '100%',
    minWidth: showExchange ? 814 : 722,
  };
}

const quoteEditorTickerExchangeRowStyle: React.CSSProperties = {
  display: 'grid',
  gridTemplateColumns: 'minmax(0, 1fr) 112px',
  gap: 8,
  minWidth: 0,
};

const quotePanelTitleStyle: React.CSSProperties = {
  color: 'var(--text)',
  fontSize: 13,
  fontWeight: 600,
};

const modalInputStyle: React.CSSProperties = {
  height: 34,
  border: '1px solid var(--border2)',
  borderRadius: 4,
  background: 'var(--control-bg)',
  color: 'var(--text)',
  padding: '0 10px',
  fontSize: 14,
};

const modalButtonStyle: React.CSSProperties = {
  height: 34,
  minWidth: 92,
  border: '1px solid var(--border2)',
  borderRadius: 4,
  background: 'var(--control-bg)',
  color: 'var(--text)',
  cursor: 'pointer',
  fontSize: 14,
};

const primaryButtonStyle: React.CSSProperties = {
  ...modalButtonStyle,
  borderColor: 'var(--accent)',
  color: 'var(--text)',
};

const tableFrameStyle: React.CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  minHeight: 0,
  minWidth: 0,
  flex: 1,
  overflow: 'hidden',
  border: '1px solid var(--border)',
  background: 'var(--control-bg)',
};

const quotesBodyStyle: React.CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  flex: 1,
  minHeight: 0,
  minWidth: 0,
  overflow: 'auto',
  overscrollBehavior: 'contain',
  scrollbarGutter: 'stable',
};

const checkboxRowStyle: React.CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 8,
  color: 'var(--text)',
  fontSize: 13,
};

const utilityFieldLabelStyle: React.CSSProperties = {
  color: 'var(--text)',
  fontSize: 13,
  lineHeight: 1.25,
};

const utilityInputStyle: React.CSSProperties = {
  ...modalInputStyle,
  height: 30,
  fontSize: 13,
};

const utilityExchangeInputStyle: React.CSSProperties = {
  ...utilityInputStyle,
  padding: '0 8px',
  textTransform: 'uppercase',
};

const utilityCheckboxRowStyle: React.CSSProperties = {
  ...checkboxRowStyle,
  fontSize: 13,
};
