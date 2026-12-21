import { Suspense, useEffect, useRef, useState } from 'react';
import {
  getDesktopApi,
  type CsvPreview,
  type ImportOptions,
  type ImportResult,
  type ManualImportRecoverySummary,
} from '@/platform';
import { readExchangeChoices } from '@/features/app/appSettingsService';
import {
  dailyImportOutcome,
  importFilesKey,
  notStartedOutcome,
  type ImportPartOutcome,
  type ImportPartShared,
} from '@/features/importData/importData';
import { useChartStore } from '@/store/chartStore';
import { useUiStore } from '@/store/uiStore';
import { useWindowStore } from '@/store/windowStore';
import { FloatingWindow } from '@/components/FloatingWindow';
import { DialogShell } from '@/components/common/DialogShell';
import { useActionConfirmation } from '@/components/common/useActionConfirmation';
import { pluginHost } from '@/plugins/hostRuntime';


/**
 * The daily import as a part of the one import screen (phase N2): that screen
 * picks the files, so this part shows no file picker. Everything else is the
 * dialog's, with its undo, its recovery history and the plugins' review panels.
 */
export interface DailyImportPanelProps {
  files: string[];
  /** Closes the screen this part is shown in. */
  onClose: () => void;
  /** Told while the screen must stay open, as the dialog itself stays open. */
  onBusyChange?: (busy: boolean) => void;
  /**
   * Phase N3: the screen has one exchange field and one Import button for all
   * its parts. This part then shows neither, takes the exchange name from the
   * screen, starts when the screen says so and reports what became of its files.
   */
  shared?: ImportPartShared;
  /**
   * Phase N4: only the recovery history with its undo and the plugins' review
   * panels, for a pick that holds no daily file. They were reached through
   * the daily import's own window before that window's menu entry went.
   */
  historyOnly?: boolean;
}

export function ImportCsvDialog() {
  return <DailyImport embedded={null} />;
}

export function DailyImportPanel(props: DailyImportPanelProps) {
  return <DailyImport embedded={props} />;
}

export function shouldClearDailyImportProgressOnFilesChange(params: {
  previousFilesKey: string;
  nextFilesKey: string;
  historyOnly: boolean;
  running: boolean;
}): boolean {
  return params.previousFilesKey !== params.nextFilesKey && !params.historyOnly && !params.running;
}

function DailyImport({ embedded }: { embedded: DailyImportPanelProps | null }) {
  const confirmation = useActionConfirmation();
  const IMPORT_CSV_WINDOW_ID = 'import-csv';
  const isEmbedded = embedded !== null;

  const importDialog = useUiStore((state) => state.importDialog);
  const closeImportDialog = useUiStore((state) => state.closeImportDialog);
  const openImportDialog = useUiStore((state) => state.openImportDialog);
  const refreshSnapshot = useChartStore((state) => state.refreshSnapshot);
  const loadInstrument = useChartStore((state) => state.loadInstrument);
  const importProgress = useChartStore((state) => state.importProgress);
  const setImportProgress = useChartStore((state) => state.setImportProgress);

  const registerWindow = useWindowStore((state) => state.registerWindow);
  const openWindow = useWindowStore((state) => state.openWindow);
  const focusWindow = useWindowStore((state) => state.focusWindow);
  const closeWindow = useWindowStore((state) => state.closeWindow);

  const [preview, setPreview] = useState<CsvPreview | null>(null);
  const [availableExchanges, setAvailableExchanges] = useState<string[]>([]);
  const [exchange, setExchange] = useState('');
  const [customExchange, setCustomExchange] = useState('');
  const [dateFormat, setDateFormat] = useState<ImportOptions['dateFormat']>('auto');
  const [onDuplicate, setOnDuplicate] = useState<ImportOptions['onDuplicate']>('skip');
  const [hasHeader, setHasHeader] = useState(true);
  const [trimWhitespace, setTrimWhitespace] = useState(true);
  const [recoveryHistory, setRecoveryHistory] = useState<ManualImportRecoverySummary[]>([]);
  const [undoBusySessionId, setUndoBusySessionId] = useState<string | null>(null);
  const [recoveryMessage, setRecoveryMessage] = useState<string | null>(null);
  const [historicalBusy, setHistoricalBusy] = useState(false);
  const [reviewPanels, setReviewPanels] = useState(() => pluginHost.listRegisteredPanels());

  useEffect(() => {
    const refresh = () => setReviewPanels(pluginHost.listRegisteredPanels());
    const unsubscribe = pluginHost.subscribe(refresh);
    refresh();
    return unsubscribe;
  }, []);

  const shared = embedded?.shared ?? null;
  const isShared = shared !== null;
  const historyOnly = embedded?.historyOnly === true;
  const seenRunRequest = useRef(shared?.runRequest ?? 0);
  const ownExchange = exchange === 'CUSTOM'
    ? customExchange.trim().toUpperCase().replace(/-/g, '_')
    : exchange;
  // Phase N3: the screen's one exchange field names the exchange for every part.
  const effectiveExchange = shared ? shared.exchange : ownExchange;
  const filePaths = embedded ? embedded.files : importDialog.filePaths;
  const filesKey = importFilesKey(filePaths);
  const previousFilesKeyRef = useRef(filesKey);
  const shown = isEmbedded || importDialog.open;
  const onBusyChange = embedded?.onBusyChange;
  const primaryFile = filePaths[0] ?? null;
  const hasFinishedImport = !importProgress.running && (Boolean(importProgress.result) || Boolean(importProgress.error));
  const completedResult = importProgress.result ?? null;
  const sampleImportedSymbol = completedResult?.sampleSymbols[0] ?? null;
  const secondaryActionLabel = hasFinishedImport ? 'Close' : 'Cancel';
  const primaryActionLabel = hasFinishedImport ? 'Import Again' : 'Import';
  const api = getDesktopApi();
  const knownExchanges = Array.from(new Set([
    ...availableExchanges,
    ...(pluginHost.listExchangeProfiles?.() ?? []).map((profile) => profile.exchange),
    ...(effectiveExchange && effectiveExchange !== 'OTHER' ? [effectiveExchange] : []),
  ]));
  const detectedSourceExchanges = detectSourceExchangeHints(filePaths, knownExchanges);
  const sourceExchangeMismatchBanner = formatSourceExchangeMismatchWarning(
    detectedSourceExchanges,
    effectiveExchange,
    'banner',
  );
  const sourceExchangeMismatchConfirm = formatSourceExchangeMismatchWarning(
    detectedSourceExchanges,
    effectiveExchange,
    'confirm',
  );
  const sourceExchangeMismatch = sourceExchangeMismatchBanner !== null;

  useEffect(() => {
    if (isEmbedded) return;
    registerWindow({
      id: IMPORT_CSV_WINDOW_ID,
      title: 'Import CSV / TXT Data',
      bounds: {
        x: 120,
        y: 80,
        width: 740,
        height: 680,
      },
      minWidth: 600,
      minHeight: 500,
    });
  }, [isEmbedded, registerWindow]);

  useEffect(() => {
    if (!isEmbedded && importDialog.open) {
      openWindow(IMPORT_CSV_WINDOW_ID);
      focusWindow(IMPORT_CSV_WINDOW_ID);
    }
  }, [isEmbedded, importDialog.open, openWindow, focusWindow]);

  useEffect(() => {
    if (!isEmbedded && importDialog.openRequestCount > 0) {
      openWindow(IMPORT_CSV_WINDOW_ID);
      focusWindow(IMPORT_CSV_WINDOW_ID);
    }
  }, [isEmbedded, importDialog.openRequestCount, openWindow, focusWindow]);

  useEffect(() => {
    onBusyChange?.(historicalBusy);
  }, [onBusyChange, historicalBusy]);

  useEffect(() => {
    if (!shown) return;
    let active = true;
    void readExchangeChoices().then(({ exchanges, defaultExchange }) => {
      if (!active) return;
      setAvailableExchanges(exchanges);
      setExchange((current) => current || defaultExchange);
    });
    return () => {
      active = false;
    };
  }, [api, shown]);

  useEffect(() => {
    if (!api || !primaryFile) {
      setPreview(null);
      return;
    }

    void api.previewCsv(primaryFile).then(setPreview).catch(() => setPreview(null));
  }, [api, primaryFile]);

  useEffect(() => {
    const previousFilesKey = previousFilesKeyRef.current;
    if (previousFilesKey === filesKey) {
      return;
    }
    previousFilesKeyRef.current = filesKey;
    if (
      shouldClearDailyImportProgressOnFilesChange({
        previousFilesKey,
        nextFilesKey: filesKey,
        historyOnly,
        running: importProgress.running,
      })
    ) {
      setImportProgress({ progress: 0, message: '', error: null, result: null });
    }
  }, [filesKey, historyOnly, importProgress.running, setImportProgress]);

  useEffect(() => {
    if (!api || !shown) {
      return;
    }
    void api
      .listManualImportRecoveryHistory()
      .then(setRecoveryHistory)
      .catch(() => setRecoveryHistory([]));
  }, [api, shown, importDialog.openRequestCount]);

  const handleUndoRecovery = async (recovery: ManualImportRecoverySummary) => {
    if (!api || !recovery.undoable || undoBusySessionId || importProgress.running || historicalBusy) {
      return;
    }
    const confirmed = await confirmation.confirm(
      `Undo Manual Import ${recovery.sessionId}?\n\n` +
        `Exchange: ${recovery.exchange}\n` +
        `Files: ${recovery.fileCount}\n` +
        `Inserted rows: ${recovery.rowsInserted}\n` +
        `Date range: ${recovery.dateFrom ?? '—'} to ${recovery.dateTo ?? '—'}\n\n` +
        'Rows changed after this import will be preserved as conflicts rather than overwritten.',
    );
    if (!confirmed) {
      return;
    }

    setUndoBusySessionId(recovery.sessionId);
    setRecoveryMessage(`Undoing Manual Import ${recovery.sessionId}...`);
    try {
      const result = await api.undoManualImportRecovery({ sessionId: recovery.sessionId });
      setRecoveryMessage(result.message);
      await refreshSnapshot();
      setRecoveryHistory(await api.listManualImportRecoveryHistory());
    } catch (error) {
      setRecoveryMessage(error instanceof Error ? error.message : String(error));
    } finally {
      setUndoBusySessionId(null);
    }
  };

  /** Runs the daily import of the picked files and says what became of them. */
  const runImport = async (): Promise<ImportPartOutcome> => {
    if (!effectiveExchange || !filePaths.length) {
      return notStartedOutcome(filePaths, 'Not started. The exchange name is missing');
    }
    if (sourceExchangeMismatch && sourceExchangeMismatchConfirm) {
      const confirmed = await confirmation.confirm(sourceExchangeMismatchConfirm);
      if (!confirmed) {
        return filePaths.map((filePath) => ({
          filePath,
          status: 'cancelled' as const,
          text: 'Not imported. The exchange mismatch was not confirmed.',
        }));
      }
    }

    setImportProgress({ running: true, progress: 0, message: 'Starting import', error: null, result: null });
    let imported: ImportResult | null = null;
    try {
      if (!api) {
        throw new Error('Desktop API not available');
      }

      const result = await api.importCsv({
        filePaths,
        exchange: effectiveExchange,
        dateFormat,
        onDuplicate,
        hasHeader,
        trimWhitespace,
        allowExchangeMismatch: sourceExchangeMismatch,
      });
      imported = result;
      setImportProgress({
        running: false,
        progress: 100,
        message: `Inserted ${result.rowsInserted}, skipped ${result.rowsSkipped}, errors ${result.rowsError}`,
        result,
      });
      setRecoveryMessage(null);
      setRecoveryHistory(await api.listManualImportRecoveryHistory());
      await refreshSnapshot();
      return dailyImportOutcome(filePaths, result, null);
    } catch (error) {
      setImportProgress({
        running: false,
        error: error instanceof Error ? error.message : String(error),
        message: error instanceof Error ? error.message : String(error),
      });
      try {
        if (api) {
          setRecoveryHistory(await api.listManualImportRecoveryHistory());
        }
      } catch {
        // Preserve the import error as the primary failure surface.
      }
      // The rows are stored when the import itself answered; what failed came after it.
      return dailyImportOutcome(
        filePaths,
        imported,
        imported ? null : error instanceof Error ? error.message : String(error),
      );
    }
  };

  // Phase N3: the screen's Import button starts this part and is told the outcome.
  const runRequest = shared?.runRequest ?? 0;
  useEffect(() => {
    if (!isShared || runRequest === seenRunRequest.current) return;
    seenRunRequest.current = runRequest;
    void runImport().then((outcome) => shared?.onOutcome(outcome));
    // Started by the request alone: the form as it stands at that moment is used.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isShared, runRequest]);

  // Phase N3: why the screen's Import button cannot start this part now.
  const notReadyReason = ((): string | null => {
    if (!isShared) return null;
    if (!api) return 'the desktop app is not available';
    if (importProgress.running) return 'a daily import is running';
    if (undoBusySessionId) return 'an undo is running';
    if (historicalBusy) return 'a review of this part is busy';
    return null;
  })();
  const onReadyChange = shared?.onReadyChange;
  useEffect(() => {
    onReadyChange?.(notReadyReason === null, notReadyReason);
  }, [onReadyChange, notReadyReason]);

  const handleClose = () => {
    if (historicalBusy) return;
    if (embedded) {
      embedded.onClose();
      return;
    }
    closeWindow(IMPORT_CSV_WINDOW_ID);
    closeImportDialog();
  };

  const body = (
    <>
      {confirmation.dialog}
      <div style={isEmbedded ? panelBodyStyle : dialogBodyStyle}>
        {isEmbedded ? null : (
        <div style={referenceBoxStyle}>
          <div style={{ color: 'var(--text-dim)', marginBottom: 6 }}>Expected Format</div>
          <div style={{ color: 'var(--accent-text)' }}>symbol, date, open, high, low, close, volume</div>
          <div style={{ marginTop: 6 }}>RELIANCE, 20240318, 2814.50, 2856.80, 2808.10, 2847.30, 1240000</div>
        </div>
        )}

        {isEmbedded ? null : (
        <div style={dropZoneStyle}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 4, minWidth: 0 }}>
            <div>{filePaths.length ? `${filePaths.length} files selected` : 'Click to browse CSV / TXT / TSV files'}</div>
            {filePaths.length ? (
              <div style={selectedFilesStyle}>
                {filePaths.map((filePath) => (
                  <span key={filePath} style={selectedFileChipStyle} title={basename(filePath)}>
                    {selectedFileLabel(filePath)}
                  </span>
                ))}
              </div>
            ) : null}
          </div>
          <button
            type="button"
            style={buttonStyle}
            onClick={async () => {
              if (!api) {
                return;
              }

              const pickedPaths = await api.pickCsvFiles();
              if (pickedPaths.length > 0) openImportDialog(pickedPaths);
            }}
          >
            Browse
          </button>
        </div>
        )}

        {historyOnly ? null : (
        <>
        {sourceExchangeMismatchBanner ? (
          <div style={errorBoxStyle}>
            <div style={summarySectionLabelStyle}>Exchange Mismatch Warning</div>
            <div>{sourceExchangeMismatchBanner}</div>
          </div>
        ) : null}

        <div style={settingsGridStyle}>
          {isShared ? null : (
          <label style={fieldStyle}>
            <span>Exchange</span>
            <select value={exchange} onChange={(event) => setExchange(event.target.value)} style={inputStyle}>
              <option value="" disabled>Select exchange...</option>
              {exchange && !['CUSTOM', 'OTHER'].includes(exchange) && !availableExchanges.includes(exchange) && (
                <option value={exchange}>{exchange}</option>
              )}
              {availableExchanges.map((ex) => (
                <option key={ex} value={ex}>{ex}</option>
              ))}
              {!availableExchanges.includes('OTHER') ? <option value="OTHER">Other</option> : null}
              <option value="CUSTOM">Custom venue...</option>
            </select>
            {exchange === 'CUSTOM' ? (
              <input
                type="text"
                value={customExchange}
                onChange={(event) => setCustomExchange(event.target.value)}
                placeholder="e.g. NASDAQ, CRYPTO"
                aria-label="Custom exchange venue"
                style={inputStyle}
              />
            ) : null}
          </label>
          )}
          <label style={fieldStyle}>
            <span>Date Format</span>
            <select
              value={dateFormat}
              onChange={(event) => setDateFormat(event.target.value as ImportOptions['dateFormat'])}
              style={inputStyle}
            >
              <option value="auto">Auto-detect</option>
              <option value="YYYYMMDD">YYYYMMDD</option>
              <option value="YYYY-MM-DD">YYYY-MM-DD</option>
              <option value="YYYY/MM/DD">YYYY/MM/DD</option>
              <option value="DD-MM-YYYY">DD-MM-YYYY</option>
              <option value="DD/MM/YYYY">DD/MM/YYYY</option>
              <option value="DD-MMM-YYYY">DD-MMM-YYYY</option>
            </select>
          </label>
          <label style={fieldStyle}>
            <span>On Duplicate</span>
            <select
              value={onDuplicate}
              onChange={(event) => setOnDuplicate(event.target.value as ImportOptions['onDuplicate'])}
              style={inputStyle}
            >
              <option value="skip">Skip</option>
              <option value="overwrite">Overwrite</option>
              <option value="error">Error</option>
            </select>
          </label>
          <div style={{ ...fieldStyle, justifyContent: 'flex-end' }}>
            <label style={checkboxStyle}>
              <input type="checkbox" checked={hasHeader} onChange={(event) => setHasHeader(event.target.checked)} />
              <span>Has header row</span>
            </label>
            <label style={checkboxStyle}>
              <input
                type="checkbox"
                checked={trimWhitespace}
                onChange={(event) => setTrimWhitespace(event.target.checked)}
              />
              <span>Trim whitespace</span>
            </label>
          </div>
        </div>

        {preview ? (
          <div style={{ border: '1px solid var(--border)', borderRadius: 4, overflow: 'hidden' }}>
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                padding: '8px 10px',
                background: 'var(--bg3)',
                color: 'var(--text)',
              }}
            >
              <span>Preview {primaryFile ? `(${basename(primaryFile)})` : ''}</span>
              <span style={{ color: 'var(--green-text)' }}>~{preview.totalEstimatedRows} rows</span>
            </div>
            <div style={previewTableWrapStyle}>
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 11 }}>
                <thead>
                  <tr>
                    {preview.headers.map((header) => (
                      <th key={header} style={thStyle}>
                        {header}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {preview.rows.map((row, index) => (
                    <tr key={`${index}-${row.join('|')}`}>
                      {row.map((value, cellIndex) => (
                        <td key={`${index}-${cellIndex}`} style={tdStyle}>
                          {value}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {filePaths.length > 1 ? (
              <div style={previewFooterStyle}>
                Preview shows the first file only. Import will process all selected files in sequence.
              </div>
            ) : null}
          </div>
        ) : null}

        {importProgress.message ? (
          <div style={{ color: importProgress.error ? 'var(--red)' : 'var(--text-dim)', fontSize: 11 }}>
            {importProgress.running ? `${importProgress.progress}% ${importProgress.message}` : importProgress.message}
          </div>
        ) : null}

        {completedResult ? (
          <div style={summaryBoxStyle}>
            <div style={summaryHeaderStyle}>
              <span>{completedResult.rowsError > 0 ? 'Import Completed With Errors' : 'Import Completed'}</span>
              <span style={{ color: completedResult.rowsError > 0 ? 'var(--accent)' : 'var(--green)' }}>
                {formatDuration(completedResult.durationMs)}
              </span>
            </div>
            <div style={summaryGridStyle}>
              <SummaryItem label="Files" value={String(filePaths.length)} />
              <SummaryItem label="Inserted" value={completedResult.rowsInserted.toLocaleString()} />
              <SummaryItem label="Skipped" value={completedResult.rowsSkipped.toLocaleString()} />
              <SummaryItem label="Errors" value={completedResult.rowsError.toLocaleString()} />
              <SummaryItem label="Symbols" value={completedResult.symbolCount.toLocaleString()} />
              <SummaryItem label="Date Range" value={formatDateRange(completedResult.dateRange)} />
            </div>
            {completedResult.binaryDiagnostics ? (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <div style={summarySectionLabelStyle}>Binary Diagnostics</div>
                <pre style={diagnosticsTextStyle}>
                  {formatImportBinaryDiagnostics(completedResult.binaryDiagnostics)}
                </pre>
              </div>
            ) : null}
            {completedResult.sampleSymbols.length > 0 ? (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <div style={summarySectionLabelStyle}>Imported Symbols</div>
                <div style={summaryChipRowStyle}>
                  {completedResult.sampleSymbols.map((item) => (
                    <button
                      key={`${item.exchange}:${item.symbol}`}
                      type="button"
                      style={summaryChipStyle}
                      onClick={async () => {
                        await loadInstrument(item, null);
                        handleClose();
                      }}
                    >
                      {item.exchange}:{item.symbol}
                    </button>
                  ))}
                </div>
              </div>
            ) : null}
            {completedResult.errors.length > 0 ? (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <div style={summarySectionLabelStyle}>Import Messages</div>
                <div style={summaryErrorListStyle}>
                  {completedResult.errors.slice(0, 3).map((error) => (
                    <div key={error}>{error}</div>
                  ))}
                </div>
              </div>
            ) : null}
          </div>
        ) : null}

        {importProgress.error && !completedResult ? (
          <div style={errorBoxStyle}>
            <div style={summarySectionLabelStyle}>Import Error</div>
            <div>{importProgress.error}</div>
          </div>
        ) : null}
        </>
        )}

        {historyOnly && recoveryHistory.length === 0 ? (
          <div style={{ color: 'var(--text-dim)', fontSize: 11 }}>
            No daily import of this database can be undone now.
          </div>
        ) : null}

        {recoveryHistory.length > 0 ? (
          <div style={summaryBoxStyle}>
            <div style={summaryHeaderStyle}>
              <span>Manual Import Recovery History (Binary)</span>
              <span style={{ color: 'var(--text-dim)' }}>{recoveryHistory.length} session(s)</span>
            </div>
            <div style={{ color: 'var(--text-dim)', fontSize: 11, lineHeight: 1.45 }}>
              Sessions are stored with the active database and survive app restart. Undo targets only the selected recorded
              import, restores overwritten before-images, and preserves conflicting current rows.
            </div>
            {recoveryMessage ? (
              <div style={{ color: 'var(--text)', fontSize: 11 }}>{recoveryMessage}</div>
            ) : null}
            <div style={recoveryHistoryListStyle}>
              {recoveryHistory.map((recovery) => {
                const undoing = undoBusySessionId === recovery.sessionId;
                return (
                  <div key={recovery.sessionId} style={recoveryHistoryItemStyle}>
                    <div style={summaryHeaderStyle}>
                      <span style={{ fontSize: 11 }}>{formatRecoveryTimestamp(recovery.createdAt)}</span>
                      <span style={{ color: recoveryStatusColor(recovery) }}>{recovery.status}</span>
                    </div>
                    <div style={summaryGridStyle}>
                      <SummaryItem label="Exchange" value={recovery.exchange} />
                      <SummaryItem label="Files" value={String(recovery.fileCount)} />
                      <SummaryItem label="Inserted" value={recovery.rowsInserted.toLocaleString()} />
                      <SummaryItem label="Skipped" value={recovery.rowsSkipped.toLocaleString()} />
                      <SummaryItem label="Changes" value={recovery.plannedChanges.toLocaleString()} />
                      <SummaryItem
                        label="Date Range"
                        value={
                          recovery.dateFrom && recovery.dateTo
                            ? `${recovery.dateFrom} → ${recovery.dateTo}`
                            : '—'
                        }
                      />
                    </div>
                    <div style={{ color: 'var(--text-dim)', fontSize: 10, overflowWrap: 'anywhere' }}>
                      {recovery.sessionId}
                    </div>
                    {recovery.errorSummary ? (
                      <div style={{ color: 'var(--accent-text)', fontSize: 11 }}>{recovery.errorSummary}</div>
                    ) : null}
                    {recovery.undoable ? (
                      <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                        <button
                          type="button"
                          style={buttonStyle}
                          disabled={Boolean(undoBusySessionId) || importProgress.running}
                          onClick={() => void handleUndoRecovery(recovery)}
                        >
                          {undoing ? 'Undoing…' : 'Undo This Import'}
                        </button>
                      </div>
                    ) : null}
                  </div>
                );
              })}
            </div>
          </div>
        ) : null}

        {reviewPanels.map((panel) => {
          if (panel.location !== 'import-review') return null;
          const Review = panel.component;
          return (
            <details key={panel.id}>
              <summary>{panel.title}</summary>
              <Suspense fallback={<p>Loading review…</p>}>
                <Review
                  disabled={importProgress.running || Boolean(undoBusySessionId)}
                  onBusyChange={setHistoricalBusy}
                />
              </Suspense>
            </details>
          );
        })}

        {historyOnly ? null : (
        <div style={footerStyle}>
          <div style={{ color: 'var(--text-dim)', fontSize: 11 }}>
            Target: {effectiveExchange || 'not set'} | Files {filePaths.length} | Rows ~{preview?.totalEstimatedRows ?? 0}
          </div>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
            {sampleImportedSymbol ? (
              <button
                type="button"
                style={buttonStyle}
                onClick={async () => {
                  await loadInstrument(sampleImportedSymbol, null);
                  handleClose();
                }}
              >
                Open Imported Symbol
              </button>
            ) : null}
            {isEmbedded ? null : (
            <button type="button" style={buttonStyle} onClick={handleClose}>
              {secondaryActionLabel}
            </button>
            )}
            {isShared ? null : (
            <button
              type="button"
              style={buttonStyle}
              disabled={!effectiveExchange || !filePaths.length || importProgress.running || Boolean(undoBusySessionId) || historicalBusy}
              onClick={() => void runImport()}
            >
              {isEmbedded ? `${primaryActionLabel} Daily Bars` : primaryActionLabel}
            </button>
            )}
          </div>
        </div>
        )}
      </div>
    </>
  );

  if (isEmbedded) return body;
  return (
    <FloatingWindow id={IMPORT_CSV_WINDOW_ID} onClose={handleClose}>
      <DialogShell scroll={false}>{body}</DialogShell>
    </FloatingWindow>
  );
}

/** In the one import screen the screen scrolls, not this part. */
const panelBodyStyle: React.CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 12,
  minWidth: 0,
};

const dialogBodyStyle: React.CSSProperties = {
  padding: '16px',
  display: 'flex',
  flexDirection: 'column',
  gap: 12,
  minHeight: 0,
  flex: 1,
  overflow: 'auto',
};

const referenceBoxStyle: React.CSSProperties = {
  border: '1px solid var(--border)',
  background: 'var(--bg3)',
  padding: 10,
  fontSize: 11,
};

const dropZoneStyle: React.CSSProperties = {
  border: '1px dashed var(--border2)',
  padding: 12,
  display: 'grid',
  gridTemplateColumns: '1fr auto',
  alignItems: 'start',
  gap: 12,
  fontSize: 11,
};

const settingsGridStyle: React.CSSProperties = {
  display: 'grid',
  gridTemplateColumns: '1fr 1fr',
  gap: 10,
};

const selectedFilesStyle: React.CSSProperties = {
  display: 'flex',
  flexWrap: 'wrap',
  gap: 4,
  maxHeight: 84,
  overflowY: 'auto',
  minWidth: 0,
  alignItems: 'flex-start',
};

const selectedFileChipStyle: React.CSSProperties = {
  border: '1px solid var(--border2)',
  background: 'var(--bg3)',
  color: 'var(--text)',
  borderRadius: 999,
  padding: '2px 8px',
  fontSize: 10,
  lineHeight: 1.4,
  whiteSpace: 'nowrap',
};

const fieldStyle: React.CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 6,
  fontSize: 11,
  color: 'var(--text-dim)',
};

const checkboxStyle: React.CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 6,
  color: 'var(--text)',
};

const inputStyle: React.CSSProperties = {
  height: 30,
  border: '1px solid var(--border2)',
  background: 'var(--bg3)',
  color: 'var(--text)',
  borderRadius: 4,
  padding: '0 8px',
};

const buttonStyle: React.CSSProperties = {
  border: '1px solid var(--border2)',
  background: 'var(--bg3)',
  color: 'var(--text)',
  borderRadius: 4,
  padding: '0 10px',
  height: 30,
  cursor: 'pointer',
};

const thStyle: React.CSSProperties = {
  textAlign: 'left',
  padding: '6px 8px',
  background: 'var(--bg3)',
  borderBottom: '1px solid var(--border)',
};

const tdStyle: React.CSSProperties = {
  padding: '6px 8px',
  borderBottom: '1px solid var(--border)',
  color: 'var(--text)',
};

const previewTableWrapStyle: React.CSSProperties = {
  maxHeight: 180,
  overflow: 'auto',
};

const previewFooterStyle: React.CSSProperties = {
  borderTop: '1px solid var(--border)',
  padding: '8px 10px',
  color: 'var(--text-dim)',
  fontSize: 10,
  background: 'var(--bg3)',
};

const summaryBoxStyle: React.CSSProperties = {
  border: '1px solid var(--border2)',
  background: 'var(--bg3)',
  borderRadius: 4,
  padding: 10,
  display: 'flex',
  flexDirection: 'column',
  gap: 10,
};

const summaryHeaderStyle: React.CSSProperties = {
  display: 'flex',
  justifyContent: 'space-between',
  alignItems: 'center',
  color: 'var(--text)',
};

const summaryGridStyle: React.CSSProperties = {
  display: 'grid',
  gridTemplateColumns: 'repeat(3, minmax(0, 1fr))',
  gap: 8,
};

const summarySectionLabelStyle: React.CSSProperties = {
  color: 'var(--text-dim)',
  fontSize: 10,
  letterSpacing: '0.06em',
  textTransform: 'uppercase',
};

const summaryChipRowStyle: React.CSSProperties = {
  display: 'flex',
  flexWrap: 'wrap',
  gap: 6,
};

const summaryChipStyle: React.CSSProperties = {
  border: '1px solid var(--border2)',
  background: 'var(--bg3)',
  color: 'var(--text)',
  borderRadius: 999,
  padding: '4px 10px',
  cursor: 'pointer',
};

const summaryErrorListStyle: React.CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 4,
  color: 'var(--accent-text)',
  fontSize: 11,
};

const diagnosticsTextStyle: React.CSSProperties = {
  margin: 0,
  padding: '8px 10px',
  border: '1px solid var(--border)',
  borderRadius: 6,
  background: 'var(--panel-soft)',
  color: 'var(--text-dim)',
  fontSize: 10,
  lineHeight: 1.45,
  whiteSpace: 'pre-wrap',
  userSelect: 'text',
  overflowX: 'auto',
};

const errorBoxStyle: React.CSSProperties = {
  border: '1px solid var(--red)',
  background: 'var(--control-bg)',
  borderRadius: 4,
  padding: 10,
  display: 'flex',
  flexDirection: 'column',
  gap: 6,
  color: 'var(--red-text)',
};

const footerStyle: React.CSSProperties = {
  display: 'flex',
  justifyContent: 'space-between',
  alignItems: 'center',
  gap: 12,
  padding: '12px 0 0',
  borderTop: '1px solid var(--border)',
  background: 'transparent',
};

function formatRecoveryTimestamp(value: string): string {
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) {
    return value;
  }
  return parsed.toLocaleString();
}

function recoveryStatusColor(recovery: ManualImportRecoverySummary): string {
  if (recovery.status === 'PARTIAL_CONFLICT' || recovery.status === 'RECOVERY_ERROR' || recovery.status === 'FAILED') {
    return 'var(--warning, var(--accent))';
  }
  if (recovery.undoable) {
    return 'var(--accent)';
  }
  return 'var(--text-dim)';
}

const recoveryHistoryListStyle = {
  display: 'flex',
  flexDirection: 'column',
  gap: 8,
  maxHeight: 360,
  overflowY: 'auto',
  paddingRight: 4,
} as const;

const recoveryHistoryItemStyle = {
  display: 'flex',
  flexDirection: 'column',
  gap: 8,
  padding: 10,
  border: '1px solid var(--border)',
  borderRadius: 4,
  background: 'var(--bg-elevated, rgba(255, 255, 255, 0.02))',
} as const;

function normalizeExchangeFolderToken(value: string): string {
  return value.trim().toUpperCase().replace(/-/g, '_');
}

export function detectSourceExchangeHints(
  filePaths: readonly string[],
  knownExchanges: readonly string[],
): string[] {
  const knownSet = new Set(
    knownExchanges
      .map(normalizeExchangeFolderToken)
      .filter((item) => Boolean(item) && item !== 'OTHER' && item !== 'CUSTOM' && item !== 'ALL'),
  );
  if (knownSet.size === 0) {
    return [];
  }
  const detected: string[] = [];
  const seen = new Set<string>();
  for (const filePath of filePaths) {
    const segments = filePath.replace(/\\/g, '/').split('/').slice(0, -1);
    for (const segment of segments) {
      const normalized = normalizeExchangeFolderToken(segment);
      if (knownSet.has(normalized) && !seen.has(normalized)) {
        seen.add(normalized);
        detected.push(normalized);
      }
    }
  }
  return detected;
}

export function formatSourceExchangeMismatchWarning(
  detectedExchanges: readonly string[],
  targetExchange: string,
  mode: 'banner' | 'confirm',
): string | null {
  const target = normalizeExchangeFolderToken(targetExchange);
  if (!target || target === 'OTHER' || detectedExchanges.length === 0) {
    return null;
  }
  if (detectedExchanges.length === 1 && detectedExchanges[0] === target) {
    return null;
  }
  if (detectedExchanges.length > 1) {
    return mode === 'confirm'
      ? `Exchange mismatch: selected files appear to include multiple exchange source folders (${detectedExchanges.join(', ')}), but the target Exchange is ${target}.\n\nContinue anyway?`
      : `Selected files appear to include multiple exchange source folders (${detectedExchanges.join(', ')}), while Manual Import targets ${target}. Verify the Exchange and file selection before importing.`;
  }
  return mode === 'confirm'
    ? `Exchange mismatch: the selected files appear to come from ${detectedExchanges[0]}, but the target Exchange is ${target}.\n\nContinue anyway?`
    : `Selected files appear to come from ${detectedExchanges[0]}, but Manual Import is targeting ${target}. Verify the Exchange and file selection before importing.`;
}

function basename(filePath: string): string {
  const normalized = filePath.replaceAll('\\', '/');
  return normalized.split('/').filter(Boolean).pop() ?? filePath;
}

function selectedFileLabel(filePath: string): string {
  const base = basename(filePath);
  const stem = base.replace(/\.(csv|txt|tsv)$/i, '');

  if (/^\d{4}-\d{2}$/.test(stem)) {
    return stem;
  }

  if (/^\d{8}$/.test(stem)) {
    return `${stem.slice(0, 4)}-${stem.slice(4, 6)}-${stem.slice(6, 8)}`;
  }

  if (/^\d{4}-\d{2}-\d{2}$/.test(stem)) {
    return stem;
  }

  return stem;
}

function SummaryItem({ label, value }: { label: string; value: string }) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
      <span style={summarySectionLabelStyle}>{label}</span>
      <span style={{ color: 'var(--text)' }}>{value}</span>
    </div>
  );
}

function formatDateRange(dateRange: { from: string; to: string } | null): string {
  if (!dateRange) {
    return '-';
  }

  return dateRange.from === dateRange.to ? dateRange.from : `${dateRange.from} to ${dateRange.to}`;
}

function formatMicrosecondsAsMilliseconds(valueUs: number): string {
  return `${(valueUs / 1_000).toFixed(3)} ms`;
}

function formatImportBinaryDiagnostics(
  diagnostics: NonNullable<ImportResult['binaryDiagnostics']>,
): string {
  return [
    `workers ${diagnostics.workers}; parse/prepare ${diagnostics.parsePrepareMs} ms; binary filter ${diagnostics.binaryFilterMs} ms; binary write ${diagnostics.binaryWriteMs} ms`,
    `paths: new file ${diagnostics.newFiles}; append newest ${diagnostics.appendNewest}; rewrite tail ${diagnostics.rewriteTail}; update existing ${diagnostics.updateExisting}; insert historical ${diagnostics.insertHistorical}; no-op ${diagnostics.noOp}`,
    `dates: inserted ${diagnostics.insertedDates}; changed ${diagnostics.changedDates}; unchanged ${diagnostics.unchangedDates}; errors ${diagnostics.binaryErrors}`,
    `sync_data ${formatMicrosecondsAsMilliseconds(diagnostics.syncDataUs)} / ${diagnostics.syncDataCalls} calls; flush ${formatMicrosecondsAsMilliseconds(diagnostics.flushUs)} / ${diagnostics.flushCalls} calls`,
    `parallel-summed symbol ${formatMicrosecondsAsMilliseconds(diagnostics.parallelSummedSymbolUs)}; p50 ${formatMicrosecondsAsMilliseconds(diagnostics.p50SymbolUs)}; p95 ${formatMicrosecondsAsMilliseconds(diagnostics.p95SymbolUs)}; max ${formatMicrosecondsAsMilliseconds(diagnostics.maxSymbolUs)}`,
    `detail: exists ${formatMicrosecondsAsMilliseconds(diagnostics.existsUs)}; open ${formatMicrosecondsAsMilliseconds(diagnostics.openUs)}; header read ${formatMicrosecondsAsMilliseconds(diagnostics.headerReadUs)}; last-date read ${formatMicrosecondsAsMilliseconds(diagnostics.lastDateReadUs)}; sort ${formatMicrosecondsAsMilliseconds(diagnostics.sortUs)}; lookup ${formatMicrosecondsAsMilliseconds(diagnostics.lookupUs)}; tail read ${formatMicrosecondsAsMilliseconds(diagnostics.tailReadUs)}; new-file write ${formatMicrosecondsAsMilliseconds(diagnostics.newFileWriteUs)}; seek ${formatMicrosecondsAsMilliseconds(diagnostics.seekUs)}; data write ${formatMicrosecondsAsMilliseconds(diagnostics.dataWriteUs)}; byte shift ${formatMicrosecondsAsMilliseconds(diagnostics.byteShiftUs)}; set-len ${formatMicrosecondsAsMilliseconds(diagnostics.setLenUs)}; header write ${formatMicrosecondsAsMilliseconds(diagnostics.headerWriteUs)}`,
  ].join('\n');
}

function formatDuration(durationMs: number): string {
  if (durationMs < 1_000) {
    return `${durationMs} ms`;
  }

  if (durationMs < 60_000) {
    return `${(durationMs / 1_000).toFixed(1)} s`;
  }

  return `${(durationMs / 60_000).toFixed(1)} min`;
}
