import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from 'react';
import { DialogFooter, DialogShell } from '@/components/common/DialogShell';
import {
  getDesktopApi,
  type QuoteExportProgressEvent,
  type QuoteExportScope,
  type QuoteExportSelectedRow,
  type QuoteExportSummary,
  type QuoteStoreKind,
  type QuoteTimezone,
} from '@/platform';
import {
  QUOTE_TIMEZONE_OFFSET_OPTIONS,
  formatUtcOffsetLabel,
} from '@/features/quoteEditor/intradayQuoteBatchStore';
import {
  QUOTE_EXPORT_DELIMITERS,
  QUOTE_EXPORT_FORMATS,
  QUOTE_EXPORT_PRESETS,
  QUOTE_EXPORT_STORE_OPTIONS,
  buildQuoteExportPreviewLines,
  buildQuoteExportRequest,
  defaultDelimiterForPreset,
  defaultIncludeHeaderForPreset,
  defaultSuggestedFileName,
  getAllowedResampleOptions,
  isAdjustedAllowedForStore,
  isDailyStore,
  isPresetAllowed,
  replaceFileExtension,
  splitQuoteTimezone,
  validateQuoteExportDraft,
  type QuoteExportDelimiter,
  type QuoteExportFormDraft,
  type QuoteExportTimezoneMode,
} from '@/features/quoteEditor/quoteExportModel';

export interface QuoteExportDialogProps {
  open: boolean;
  onClose: () => void;
  initialStore: QuoteStoreKind;
  initialExchange: string;
  initialSymbol: string;
  initialFromDate: string;
  initialToDate: string;
  initialTimezone: QuoteTimezone;
  resolvedOffsetMinutes: number;
  availableExchanges: string[];
  selectedRows: QuoteExportSelectedRow[];
  sampleRows: QuoteExportSelectedRow[];
  onExportComplete?: (summary: QuoteExportSummary) => void;
}

function createInitialDraft(props: QuoteExportDialogProps): QuoteExportFormDraft {
  const tz = splitQuoteTimezone(
    props.initialTimezone,
    props.resolvedOffsetMinutes || 330,
  );
  const symbol = props.initialSymbol.trim().toUpperCase();
  const exchange = props.initialExchange.trim().toUpperCase();
  return {
    format: 'csv',
    preset: 'generic',
    delimiter: ',',
    includeHeader: true,
    timezoneMode: tz.mode,
    customOffsetMinutes: tz.customOffsetMinutes,
    priceBasis: props.initialStore === 'daily_adj' ? 'adjusted' : 'raw',
    resampleTimeframe: 'native',
    store: props.initialStore,
    scope: symbol && exchange && exchange !== 'ALL' ? 'current_symbol' : 'entire_exchange',
    exchange: exchange || 'ALL',
    symbol,
    symbolListText: symbol && exchange && exchange !== 'ALL' ? `${exchange}:${symbol}` : '',
    fromDate: props.initialFromDate,
    toDate: props.initialToDate,
    fileLayout: 'single_file',
    targetPath: '',
    includeInactive: false,
  };
}

function createJobId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `quote-export-${Date.now()}-${Math.floor(Math.random() * 1_000_000)}`;
}

export function QuoteExportDialog(props: QuoteExportDialogProps) {
  const {
    open,
    onClose,
    resolvedOffsetMinutes,
    availableExchanges,
    selectedRows,
    sampleRows,
    onExportComplete,
  } = props;
  const api = getDesktopApi();

  const [draft, setDraft] = useState<QuoteExportFormDraft>(() => createInitialDraft(props));
  const [exporting, setExporting] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [progress, setProgress] = useState<QuoteExportProgressEvent | null>(null);
  const [summary, setSummary] = useState<QuoteExportSummary | null>(null);
  const [runtimeError, setRuntimeError] = useState<string | null>(null);

  const prevOpenRef = useRef(false);
  const activeJobIdRef = useRef<string | null>(null);
  const unlistenRef = useRef<(() => void) | null>(null);

  const cleanupProgressListener = useCallback(() => {
    if (unlistenRef.current) {
      unlistenRef.current();
      unlistenRef.current = null;
    }
  }, []);

  useEffect(() => {
    if (open && !prevOpenRef.current) {
      setDraft(createInitialDraft(props));
      setExporting(false);
      setCancelling(false);
      setProgress(null);
      setSummary(null);
      setRuntimeError(null);
      activeJobIdRef.current = null;
      cleanupProgressListener();
    } else if (!open && prevOpenRef.current) {
      cleanupProgressListener();
      activeJobIdRef.current = null;
    }
    prevOpenRef.current = open;
  }, [cleanupProgressListener, open, props]);

  useEffect(() => {
    return () => {
      cleanupProgressListener();
      activeJobIdRef.current = null;
    };
  }, [cleanupProgressListener]);

  const handleClose = useCallback(() => {
    if (exporting) return;
    onClose();
  }, [exporting, onClose]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !exporting) {
        event.preventDefault();
        handleClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [exporting, handleClose, open]);

  const exchangeOptions = useMemo(() => {
    const set = new Set<string>();
    for (const ex of availableExchanges) {
      const upper = ex.trim().toUpperCase();
      if (upper && upper !== 'ALL') set.add(upper);
    }
    const currentEx = draft.exchange.trim().toUpperCase();
    if (currentEx && currentEx !== 'ALL') set.add(currentEx);
    return ['ALL', ...Array.from(set).sort()];
  }, [availableExchanges, draft.exchange]);

  const allowedResamples = useMemo(
    () => getAllowedResampleOptions(draft.store),
    [draft.store],
  );
  const adjustedAllowed = isAdjustedAllowedForStore(draft.store);
  const showTimezoneControls = !isDailyStore(draft.store);
  const isDelimited = draft.format === 'csv' || draft.format === 'txt';

  const validation = useMemo(
    () => validateQuoteExportDraft(draft, selectedRows.length),
    [draft, selectedRows.length],
  );

  const previewLines = useMemo(
    () => buildQuoteExportPreviewLines(draft, sampleRows, resolvedOffsetMinutes),
    [draft, resolvedOffsetMinutes, sampleRows],
  );

  const updateStore = (nextStore: QuoteStoreKind) => {
    setDraft((prev) => {
      const nextResamples = getAllowedResampleOptions(nextStore);
      const resampleTimeframe = nextResamples.includes(prev.resampleTimeframe)
        ? prev.resampleTimeframe
        : 'native';
      const preset = isPresetAllowed(prev.preset, nextStore, resampleTimeframe)
        ? prev.preset
        : 'generic';
      const priceBasis =
        nextStore === 'daily_adj'
          ? 'adjusted'
          : isAdjustedAllowedForStore(nextStore)
            ? prev.priceBasis
            : 'raw';
      return {
        ...prev,
        store: nextStore,
        resampleTimeframe,
        preset,
        priceBasis,
      };
    });
  };

  const handleBrowseTarget = async () => {
    if (!api) {
      setRuntimeError('Desktop API is unavailable.');
      return;
    }
    setRuntimeError(null);
    try {
      const result = await api.pickQuoteExportTarget({
        fileLayout: draft.fileLayout,
        format: draft.format,
        suggestedFileName:
          draft.fileLayout === 'single_file' ? defaultSuggestedFileName(draft) : null,
      });
      if (result.selectedPath) {
        setDraft((prev) => ({ ...prev, targetPath: result.selectedPath ?? '' }));
      }
    } catch (error) {
      setRuntimeError(error instanceof Error ? error.message : String(error));
    }
  };

  const handleStartExport = async () => {
    if (!validation.valid || exporting) return;
    if (!api) {
      setRuntimeError('Desktop API is unavailable.');
      return;
    }
    setRuntimeError(null);
    setSummary(null);
    setProgress(null);
    setCancelling(false);

    const jobId = createJobId();
    activeJobIdRef.current = jobId;
    cleanupProgressListener();

    unlistenRef.current = api.onQuoteExportProgress((event) => {
      if (event.jobId !== activeJobIdRef.current) return;
      setProgress(event);
    });

    setExporting(true);
    try {
      const request = buildQuoteExportRequest(draft, jobId, selectedRows);
      const result = await api.exportQuotes(request);
      if (activeJobIdRef.current === jobId) {
        setSummary(result);
        onExportComplete?.(result);
      }
    } catch (error) {
      if (activeJobIdRef.current === jobId) {
        setRuntimeError(error instanceof Error ? error.message : String(error));
      }
    } finally {
      if (activeJobIdRef.current === jobId) {
        activeJobIdRef.current = null;
        cleanupProgressListener();
        setExporting(false);
        setCancelling(false);
      }
    }
  };

  const handleCancelExport = async () => {
    const jobId = activeJobIdRef.current;
    if (!api || !jobId || cancelling) return;
    setCancelling(true);
    try {
      await api.cancelQuoteExport(jobId);
    } catch (error) {
      setRuntimeError(error instanceof Error ? error.message : String(error));
      setCancelling(false);
    }
  };

  if (!open) return null;

  const progressPercent = progress ? Math.max(0, Math.min(100, progress.percent)) : 0;

  return (
    <div style={overlayStyle} role="dialog" aria-modal="true" aria-label="Export Quotes to Disk">
      <div style={cardStyle}>
        <DialogShell
          title="Export Quotes to Disk"
          subtitle="Streams directly from read-only storage via buffered Rust disk writer."
          onClose={handleClose}
          closeLabel="Close export dialog"
          footer={
            <DialogFooter
              status={
                exporting ? (
                  <span style={footerStatusStyle}>
                    {progress?.message ?? 'Preparing streaming export…'}
                  </span>
                ) : summary ? (
                  <span style={footerStatusStyle}>
                    {summary.status === 'cancelled'
                      ? `Cancelled (${summary.writtenRows.toLocaleString()} rows written)`
                      : `Complete · ${summary.writtenRows.toLocaleString()} rows · ${summary.writtenFiles} file(s)`}
                  </span>
                ) : (
                  <span style={footerStatusStyle}>
                    {validation.valid
                      ? `Ready · ${draft.format.toUpperCase()} (${draft.preset})`
                      : `${validation.errors.length} issue(s) to resolve`}
                  </span>
                )
              }
              secondary={
                exporting ? (
                  <button
                    type="button"
                    style={compactButtonStyle}
                    onClick={() => void handleCancelExport()}
                    disabled={cancelling}
                  >
                    {cancelling ? 'Cancelling…' : 'Cancel Export'}
                  </button>
                ) : (
                  <button type="button" style={compactButtonStyle} onClick={handleClose}>
                    Close
                  </button>
                )
              }
              primary={
                <button
                  type="button"
                  style={
                    exporting || !validation.valid
                      ? disabledPrimaryButtonStyle
                      : primaryButtonStyle
                  }
                  disabled={exporting || !validation.valid}
                  onClick={() => void handleStartExport()}
                >
                  {exporting ? 'Exporting…' : 'Start Export'}
                </button>
              }
            />
          }
        >
          <div style={contentStyle}>
            {/* Row 1: Format & Preset */}
            <div style={gridRowStyle}>
              <div style={fieldGroupStyle}>
                <span style={fieldLabelStyle}>Format</span>
                <div style={pillStripStyle}>
                  {QUOTE_EXPORT_FORMATS.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      disabled={exporting}
                      style={pillButtonStyle(draft.format === item.id, false)}
                      onClick={() =>
                        setDraft((prev) => ({
                          ...prev,
                          format: item.id,
                          targetPath:
                            prev.fileLayout === 'single_file'
                              ? replaceFileExtension(prev.targetPath, item.id)
                              : prev.targetPath,
                        }))
                      }
                    >
                      {item.label}
                    </button>
                  ))}
                </div>
              </div>

              <div style={fieldGroupStyle}>
                <span style={fieldLabelStyle}>Preset</span>
                <div style={pillStripStyle}>
                  {QUOTE_EXPORT_PRESETS.map((item) => {
                    const allowed = isPresetAllowed(
                      item.id,
                      draft.store,
                      draft.resampleTimeframe,
                    );
                    return (
                      <button
                        key={item.id}
                        type="button"
                        disabled={exporting || !allowed}
                        title={
                          allowed
                            ? item.label
                            : 'Raw Tick preset requires Ticks store with Native timeframe.'
                        }
                        style={pillButtonStyle(draft.preset === item.id, !allowed)}
                        onClick={() =>
                          setDraft((prev) => ({
                            ...prev,
                            preset: item.id,
                            delimiter: defaultDelimiterForPreset(item.id),
                            includeHeader: defaultIncludeHeaderForPreset(item.id),
                          }))
                        }
                      >
                        {item.label}
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>

            {/* Row 2: Delimiter, Header, Store, Price Basis */}
            <div style={gridRowStyle}>
              <label style={fieldGroupStyle}>
                <span style={fieldLabelStyle}>Delimiter</span>
                <select
                  value={draft.delimiter}
                  disabled={exporting || !isDelimited}
                  onChange={(event) =>
                    setDraft((prev) => ({
                      ...prev,
                      delimiter: event.target.value as QuoteExportDelimiter,
                    }))
                  }
                  style={selectStyle}
                >
                  {QUOTE_EXPORT_DELIMITERS.map((d) => (
                    <option key={d.label} value={d.value}>
                      {d.label}
                    </option>
                  ))}
                </select>
              </label>

              <label style={checkboxFieldStyle}>
                <input
                  type="checkbox"
                  checked={draft.includeHeader}
                  disabled={exporting || !isDelimited}
                  onChange={(event) =>
                    setDraft((prev) => ({ ...prev, includeHeader: event.target.checked }))
                  }
                />
                <span>Include Header Row</span>
              </label>

              <label style={fieldGroupStyle}>
                <span style={fieldLabelStyle}>Store</span>
                <select
                  value={draft.store}
                  disabled={exporting}
                  onChange={(event) => updateStore(event.target.value as QuoteStoreKind)}
                  style={selectStyle}
                >
                  {QUOTE_EXPORT_STORE_OPTIONS.map((opt) => (
                    <option key={opt.id} value={opt.id}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </label>

              <div style={fieldGroupStyle}>
                <span style={fieldLabelStyle}>Price Basis</span>
                <div style={pillStripStyle}>
                  <button
                    type="button"
                    disabled={exporting || draft.store === 'daily_adj'}
                    style={pillButtonStyle(
                      draft.store !== 'daily_adj' && draft.priceBasis === 'raw',
                      draft.store === 'daily_adj',
                    )}
                    onClick={() => setDraft((prev) => ({ ...prev, priceBasis: 'raw' }))}
                  >
                    Raw
                  </button>
                  <button
                    type="button"
                    disabled={exporting || !adjustedAllowed}
                    title={
                      adjustedAllowed
                        ? 'Corporate-action adjusted prices'
                        : 'Adjusted price basis is only available for Daily Raw / Daily Adjusted stores.'
                    }
                    style={pillButtonStyle(
                      draft.store === 'daily_adj' || draft.priceBasis === 'adjusted',
                      !adjustedAllowed,
                    )}
                    onClick={() => setDraft((prev) => ({ ...prev, priceBasis: 'adjusted' }))}
                  >
                    Adjusted
                  </button>
                </div>
              </div>
            </div>

            {/* Row 3: Resample & Timezone */}
            <div style={gridRowStyle}>
              <label style={fieldGroupStyle}>
                <span style={fieldLabelStyle}>Resample</span>
                <select
                  value={draft.resampleTimeframe}
                  disabled={exporting}
                  onChange={(event) => {
                    const next = event.target.value as QuoteExportFormDraft['resampleTimeframe'];
                    setDraft((prev) => ({
                      ...prev,
                      resampleTimeframe: next,
                      preset: isPresetAllowed(prev.preset, prev.store, next)
                        ? prev.preset
                        : 'generic',
                    }));
                  }}
                  style={selectStyle}
                >
                  {allowedResamples.map((tf) => (
                    <option key={tf} value={tf}>
                      {tf === 'native' ? 'Native (no resample)' : tf}
                    </option>
                  ))}
                </select>
              </label>

              {showTimezoneControls ? (
                <>
                  <label style={fieldGroupStyle}>
                    <span style={fieldLabelStyle}>Timezone</span>
                    <select
                      value={draft.timezoneMode}
                      disabled={exporting}
                      onChange={(event) =>
                        setDraft((prev) => ({
                          ...prev,
                          timezoneMode: event.target.value as QuoteExportTimezoneMode,
                        }))
                      }
                      style={selectStyle}
                    >
                      <option value="MARKET">Market</option>
                      <option value="UTC">UTC</option>
                      <option value="LOCAL">Local</option>
                      <option value="OFFSET">Custom Offset</option>
                    </select>
                  </label>
                  {draft.timezoneMode === 'OFFSET' ? (
                    <label style={fieldGroupStyle}>
                      <span style={fieldLabelStyle}>UTC Offset</span>
                      <select
                        value={draft.customOffsetMinutes}
                        disabled={exporting}
                        onChange={(event) =>
                          setDraft((prev) => ({
                            ...prev,
                            customOffsetMinutes: Number(event.target.value),
                          }))
                        }
                        style={selectStyle}
                      >
                        {QUOTE_TIMEZONE_OFFSET_OPTIONS.map((offset) => (
                          <option key={offset} value={offset}>
                            {formatUtcOffsetLabel(offset)}
                          </option>
                        ))}
                      </select>
                    </label>
                  ) : null}
                </>
              ) : null}

              <label style={fieldGroupStyle}>
                <span style={fieldLabelStyle}>From Date</span>
                <input
                  type="date"
                  value={draft.fromDate}
                  disabled={exporting}
                  onChange={(event) =>
                    setDraft((prev) => ({ ...prev, fromDate: event.target.value }))
                  }
                  style={inputStyle}
                />
              </label>

              <label style={fieldGroupStyle}>
                <span style={fieldLabelStyle}>To Date</span>
                <input
                  type="date"
                  value={draft.toDate}
                  disabled={exporting}
                  onChange={(event) =>
                    setDraft((prev) => ({ ...prev, toDate: event.target.value }))
                  }
                  style={inputStyle}
                />
              </label>
            </div>

            {/* Row 4: Scope */}
            <div style={sectionBoxStyle}>
              <div style={gridRowStyle}>
                <label style={fieldGroupStyle}>
                  <span style={fieldLabelStyle}>Scope</span>
                  <select
                    value={draft.scope}
                    disabled={exporting}
                    onChange={(event) =>
                      setDraft((prev) => ({
                        ...prev,
                        scope: event.target.value as QuoteExportScope,
                      }))
                    }
                    style={selectStyle}
                  >
                    <option value="current_symbol">Current Symbol</option>
                    <option value="selected_rows">
                      Selected Rows ({selectedRows.length})
                    </option>
                    <option value="symbol_list">Symbol List</option>
                    <option value="entire_exchange">Entire Exchange</option>
                  </select>
                </label>

                {draft.scope === 'current_symbol' || draft.scope === 'entire_exchange' ? (
                  <label style={fieldGroupStyle}>
                    <span style={fieldLabelStyle}>Exchange</span>
                    <select
                      value={draft.exchange}
                      disabled={exporting}
                      onChange={(event) =>
                        setDraft((prev) => ({ ...prev, exchange: event.target.value }))
                      }
                      style={selectStyle}
                    >
                      {exchangeOptions.map((ex) => (
                        <option key={ex} value={ex}>
                          {ex}
                        </option>
                      ))}
                    </select>
                  </label>
                ) : null}

                {draft.scope === 'current_symbol' ? (
                  <label style={fieldGroupStyle}>
                    <span style={fieldLabelStyle}>Symbol</span>
                    <input
                      type="text"
                      value={draft.symbol}
                      disabled={exporting}
                      placeholder="TCS"
                      onChange={(event) =>
                        setDraft((prev) => ({ ...prev, symbol: event.target.value }))
                      }
                      style={inputStyle}
                    />
                  </label>
                ) : null}

                {draft.scope === 'entire_exchange' ? (
                  <label style={checkboxFieldStyle}>
                    <input
                      type="checkbox"
                      checked={draft.includeInactive}
                      disabled={exporting}
                      onChange={(event) =>
                        setDraft((prev) => ({
                          ...prev,
                          includeInactive: event.target.checked,
                        }))
                      }
                    />
                    <span>Include Inactive</span>
                  </label>
                ) : null}
              </div>

              {draft.scope === 'symbol_list' ? (
                <label style={{ ...fieldGroupStyle, width: '100%' }}>
                  <span style={fieldLabelStyle}>
                    Symbols (one per line or comma-separated, e.g. NSE:TCS, CRYPTO:BTCUSD)
                  </span>
                  <textarea
                    value={draft.symbolListText}
                    disabled={exporting}
                    rows={3}
                    placeholder="NSE:TCS&#10;NSE:INFY"
                    onChange={(event) =>
                      setDraft((prev) => ({ ...prev, symbolListText: event.target.value }))
                    }
                    style={textareaStyle}
                  />
                </label>
              ) : null}
            </div>

            {/* Row 5: Layout & Target Path */}
            <div style={sectionBoxStyle}>
              <div style={gridRowStyle}>
                <div style={fieldGroupStyle}>
                  <span style={fieldLabelStyle}>File Layout</span>
                  <div style={pillStripStyle}>
                    <button
                      type="button"
                      disabled={exporting}
                      style={pillButtonStyle(draft.fileLayout === 'single_file', false)}
                      onClick={() =>
                        setDraft((prev) => ({
                          ...prev,
                          fileLayout: 'single_file',
                          targetPath: '',
                        }))
                      }
                    >
                      Single File
                    </button>
                    <button
                      type="button"
                      disabled={exporting}
                      style={pillButtonStyle(draft.fileLayout === 'per_symbol_folder', false)}
                      onClick={() =>
                        setDraft((prev) => ({
                          ...prev,
                          fileLayout: 'per_symbol_folder',
                          targetPath: '',
                        }))
                      }
                    >
                      Per-Symbol Folder
                    </button>
                  </div>
                </div>

                <label style={{ ...fieldGroupStyle, flex: 1, minWidth: 260 }}>
                  <span style={fieldLabelStyle}>
                    {draft.fileLayout === 'single_file'
                      ? 'Destination File'
                      : 'Destination Folder'}
                  </span>
                  <div style={pathRowStyle}>
                    <input
                      type="text"
                      value={draft.targetPath}
                      disabled={exporting}
                      placeholder={
                        draft.fileLayout === 'single_file'
                          ? 'Choose output file path…'
                          : 'Choose output folder path…'
                      }
                      onChange={(event) =>
                        setDraft((prev) => ({ ...prev, targetPath: event.target.value }))
                      }
                      style={{ ...inputStyle, flex: 1 }}
                    />
                    <button
                      type="button"
                      disabled={exporting}
                      style={compactButtonStyle}
                      onClick={() => void handleBrowseTarget()}
                    >
                      Browse…
                    </button>
                  </div>
                </label>
              </div>
            </div>

            {/* Live Preview */}
            <div style={previewBoxStyle}>
              <div style={previewTitleStyle}>
                Live Preview (up to 6 lines · {draft.format.toUpperCase()} / {draft.preset})
              </div>
              <pre style={previewPreStyle}>{previewLines.join('\n')}</pre>
            </div>

            {/* Validation Errors */}
            {!validation.valid ? (
              <div style={errorBannerStyle} role="alert">
                {validation.errors.map((err) => (
                  <div key={err}>• {err}</div>
                ))}
              </div>
            ) : null}

            {/* Runtime Error */}
            {runtimeError ? (
              <div style={errorBannerStyle} role="alert">
                {runtimeError}
              </div>
            ) : null}

            {/* Progress Bar */}
            {exporting ? (
              <div style={progressBoxStyle}>
                <div style={progressTrackStyle}>
                  <div style={{ ...progressFillStyle, width: `${progressPercent}%` }} />
                </div>
                <div style={progressTextStyle}>
                  <span>{progress?.message ?? 'Starting export…'}</span>
                  <span>
                    {progressPercent}% · {(progress?.writtenRows ?? 0).toLocaleString()} rows
                  </span>
                </div>
              </div>
            ) : null}

            {/* Completion / Cancel Banner */}
            {summary && !exporting ? (
              <div
                style={
                  summary.status === 'cancelled'
                    ? warningBannerStyle
                    : successBannerStyle
                }
              >
                <strong>
                  {summary.status === 'cancelled' ? 'Export Cancelled:' : 'Export Complete:'}
                </strong>{' '}
                {summary.writtenRows.toLocaleString()} rows across {summary.writtenFiles} file(s) (
                {summary.processedSymbols}/{summary.totalSymbols} symbols
                {summary.skippedSymbols > 0 ? `, ${summary.skippedSymbols} empty skipped` : ''}) in{' '}
                {summary.elapsedMs.toLocaleString()} ms → {summary.targetPath}
              </div>
            ) : null}
          </div>
        </DialogShell>
      </div>
    </div>
  );
}

const overlayStyle: CSSProperties = {
  position: 'fixed',
  inset: 0,
  zIndex: 60,
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  background: 'var(--overlay-bg)',
  padding: 16,
};

const cardStyle: CSSProperties = {
  width: 'min(780px, calc(100vw - 32px))',
  maxHeight: 'calc(100vh - 32px)',
  display: 'flex',
  flexDirection: 'column',
  background: 'var(--bg)',
  border: '1px solid var(--border2)',
  borderRadius: 6,
  boxShadow: 'var(--shadow-lg)',
  overflow: 'hidden',
};

const contentStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 10,
  padding: 12,
};

const gridRowStyle: CSSProperties = {
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'flex-end',
  gap: 10,
};

const sectionBoxStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 8,
  padding: 10,
  borderRadius: 4,
  border: '1px solid var(--border)',
  background: 'var(--bg2)',
};

const fieldGroupStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 4,
  minWidth: 110,
};

const fieldLabelStyle: CSSProperties = {
  fontSize: 11,
  fontWeight: 600,
  color: 'var(--text-dim)',
};

const checkboxFieldStyle: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 6,
  height: 28,
  fontSize: 12,
  color: 'var(--text)',
  cursor: 'pointer',
};

const inputStyle: CSSProperties = {
  height: 28,
  padding: '0 8px',
  border: '1px solid var(--border)',
  borderRadius: 4,
  background: 'var(--control-bg)',
  color: 'var(--text)',
  fontSize: 12,
  minWidth: 120,
};

const selectStyle: CSSProperties = {
  height: 28,
  padding: '0 6px',
  border: '1px solid var(--border)',
  borderRadius: 4,
  background: 'var(--control-bg)',
  color: 'var(--text)',
  fontSize: 12,
};

const textareaStyle: CSSProperties = {
  width: '100%',
  padding: 8,
  border: '1px solid var(--border)',
  borderRadius: 4,
  background: 'var(--control-bg)',
  color: 'var(--text)',
  fontSize: 12,
  fontFamily: 'monospace',
  resize: 'vertical',
};

const pathRowStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 6,
};

const pillStripStyle: CSSProperties = {
  display: 'inline-flex',
  border: '1px solid var(--border)',
  borderRadius: 4,
  overflow: 'hidden',
};

function pillButtonStyle(active: boolean, disabled: boolean): CSSProperties {
  return {
    height: 28,
    padding: '0 10px',
    border: 0,
    borderRight: '1px solid var(--border)',
    background: active ? 'var(--accent-soft)' : 'var(--control-bg)',
    color: disabled
      ? 'var(--text-mute)'
      : active
        ? 'var(--accent-text)'
        : 'var(--text)',
    fontSize: 12,
    fontWeight: active ? 600 : 500,
    cursor: disabled ? 'not-allowed' : 'pointer',
  };
}

const compactButtonStyle: CSSProperties = {
  height: 28,
  padding: '0 12px',
  border: '1px solid var(--border2)',
  borderRadius: 4,
  background: 'var(--control-bg)',
  color: 'var(--text)',
  fontSize: 12,
  cursor: 'pointer',
};

const primaryButtonStyle: CSSProperties = {
  height: 28,
  padding: '0 14px',
  border: '1px solid var(--accent)',
  borderRadius: 4,
  background: 'var(--accent)',
  color: 'var(--accent-contrast)',
  fontSize: 12,
  fontWeight: 600,
  cursor: 'pointer',
};

const disabledPrimaryButtonStyle: CSSProperties = {
  ...primaryButtonStyle,
  opacity: 0.45,
  cursor: 'not-allowed',
};

const footerStatusStyle: CSSProperties = {
  fontSize: 11.5,
  color: 'var(--text-dim)',
  fontVariantNumeric: 'tabular-nums',
};

const previewBoxStyle: CSSProperties = {
  border: '1px solid var(--border)',
  borderRadius: 4,
  background: 'var(--bg3)',
  padding: 8,
  display: 'flex',
  flexDirection: 'column',
  gap: 6,
};

const previewTitleStyle: CSSProperties = {
  fontSize: 11,
  fontWeight: 600,
  color: 'var(--text-dim)',
};

const previewPreStyle: CSSProperties = {
  margin: 0,
  fontSize: 11,
  fontFamily: 'monospace',
  color: 'var(--text)',
  overflowX: 'auto',
  whiteSpace: 'pre',
  lineHeight: 1.45,
};

const errorBannerStyle: CSSProperties = {
  padding: '7px 10px',
  borderRadius: 4,
  border: '1px solid var(--red)',
  background: 'color-mix(in srgb, var(--red) 14%, transparent)',
  color: 'var(--red-text)',
  fontSize: 11.5,
};

const warningBannerStyle: CSSProperties = {
  padding: '7px 10px',
  borderRadius: 4,
  border: '1px solid var(--yellow-text)',
  background: 'color-mix(in srgb, var(--yellow-text) 16%, transparent)',
  color: 'var(--yellow-text)',
  fontSize: 12,
};

const successBannerStyle: CSSProperties = {
  padding: '7px 10px',
  borderRadius: 4,
  border: '1px solid var(--green)',
  background: 'color-mix(in srgb, var(--green) 14%, transparent)',
  color: 'var(--green-text)',
  fontSize: 12,
};

const progressBoxStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 5,
  padding: 8,
  borderRadius: 4,
  border: '1px solid var(--border)',
  background: 'var(--bg2)',
};

const progressTrackStyle: CSSProperties = {
  width: '100%',
  height: 6,
  borderRadius: 3,
  background: 'var(--bg4)',
  overflow: 'hidden',
};

const progressFillStyle: CSSProperties = {
  height: '100%',
  background: 'var(--accent)',
  transition: 'width 120ms linear',
};

const progressTextStyle: CSSProperties = {
  display: 'flex',
  justifyContent: 'space-between',
  gap: 8,
  fontSize: 11,
  color: 'var(--text-dim)',
  fontVariantNumeric: 'tabular-nums',
};
