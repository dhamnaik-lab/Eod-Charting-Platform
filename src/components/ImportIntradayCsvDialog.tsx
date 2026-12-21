// The intraday CSV import dialog (IEOD-01).
//
// Design: docs/plans/2026-12-18_IST_INTRADAY_TICK_TO_EOD_DESIGN.md, section 8.
//
// The dialog reads tick files and 1-minute bar files. Nothing is written until
// the user has seen the first rows as they will be stored. No market is built
// in: the exchange is the name typed here, and the file's time zone is chosen
// here and never guessed.

import { useEffect, useId, useMemo, useRef, useState, type CSSProperties } from 'react';
import {
  getDesktopApi,
  type IntradayCsvImportProgress,
  type IntradayCsvImportReport,
  type IntradayCsvImportResult,
  type IntradayCsvPreviewResult,
} from '@/platform';
import { readExchangeChoices } from '@/features/app/appSettingsService';
import {
  buildImportInput,
  buildPreviewInput,
  canCancelAt,
  fileNameOf,
  formatCount,
  formatFileSize,
  formatTimeUs,
  formatTimeUsOnPcClock,
  kindLabel,
  MAX_SIZE_DECIMALS,
  pcUtcOffsetMinutes,
  progressFraction,
  progressText,
  reportItems,
  timeZoneLabel,
  valueFieldLabel,
  type IntradayImportForm,
} from '@/features/intraday/intradayImport';
import { notifyIntradayImported } from '@/features/intraday/intradayImportEvents';
import {
  intradayFileOutcome,
  type ImportPartOutcome,
  type ImportPartShared,
} from '@/features/importData/importData';
import { summarizeImportOutcomes } from '@/features/app/notificationCenter';
import { useChartStore } from '@/store/chartStore';
import { useUiStore } from '@/store/uiStore';
import { useWindowStore } from '@/store/windowStore';
import { FloatingWindow } from '@/components/FloatingWindow';
import { DialogShell } from '@/components/common/DialogShell';

export const IMPORT_INTRADAY_CSV_WINDOW_ID = 'import-intraday-csv';

const PREVIEW_DELAY_MS = 250;

type PreviewState =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'ready'; result: IntradayCsvPreviewResult }
  | { status: 'error'; error: string };

interface FileOutcome {
  filePath: string;
  result: IntradayCsvImportResult | null;
  error: string | null;
}

const INITIAL_FORM: IntradayImportForm = {
  kind: 'auto',
  exchange: '',
  symbol: '',
  fileTimeZone: '',
  offsetText: '',
  sizeDecimalsText: '0',
  sameTime: '',
};

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * The intraday import as a part of the one import screen (phase N2): that
 * screen picks the files and says what they are read as, so this part shows
 * no file picker and no data type choice. Everything else is the dialog's.
 */
export interface IntradayImportPanelProps {
  files: string[];
  kind: 'ticks' | 'bars';
  /** Closes the screen this part is shown in. */
  onClose: () => void;
  /** Told when an import starts and when it ends: the screen stays open while one runs. */
  onRunningChange?: (running: boolean) => void;
  /**
   * Phase N3: the screen has one exchange field and one Import button for all
   * its parts. This part then shows neither, takes the exchange name from the
   * screen, starts when the screen says so and reports what became of its files.
   */
  shared?: ImportPartShared;
}

const NO_FILES: ReadonlySet<string> = new Set();

export function ImportIntradayCsvDialog() {
  return <IntradayImport embedded={null} />;
}

export function IntradayImportPanel(props: IntradayImportPanelProps) {
  return <IntradayImport embedded={props} />;
}

function IntradayImport({ embedded }: { embedded: IntradayImportPanelProps | null }) {
  const dialog = useUiStore((state) => state.intradayImportDialog);
  const closeDialog = useUiStore((state) => state.closeIntradayImportDialog);

  const registerWindow = useWindowStore((state) => state.registerWindow);
  const openWindow = useWindowStore((state) => state.openWindow);
  const focusWindow = useWindowStore((state) => state.focusWindow);
  const closeWindow = useWindowStore((state) => state.closeWindow);

  const [ownFiles, setFiles] = useState<string[]>([]);
  const [ownForm, setForm] = useState<IntradayImportForm>(INITIAL_FORM);
  const files = embedded ? embedded.files : ownFiles;
  const embeddedKind = embedded?.kind ?? null;
  const shared = embedded?.shared ?? null;
  const isShared = shared !== null;
  const sharedExchange = shared?.exchange ?? null;
  const form = useMemo<IntradayImportForm>(
    () => ({
      ...ownForm,
      ...(embeddedKind ? { kind: embeddedKind } : {}),
      ...(sharedExchange !== null ? { exchange: sharedExchange } : {}),
    }),
    [ownForm, embeddedKind, sharedExchange],
  );
  const isEmbedded = embedded !== null;
  const shown = isEmbedded || dialog.open;
  const embeddedFilesKey = embedded ? embedded.files.join('\n') : '';
  const onRunningChange = embedded?.onRunningChange;
  const [knownExchanges, setKnownExchanges] = useState<string[]>([]);
  const [preview, setPreview] = useState<PreviewState>({ status: 'idle' });
  const [running, setRunning] = useState(false);
  const [runningFile, setRunningFile] = useState<string | null>(null);
  const [progress, setProgress] = useState<IntradayCsvImportProgress | null>(null);
  const [cancelRequested, setCancelRequested] = useState(false);
  const [outcomes, setOutcomes] = useState<FileOutcome[]>([]);
  const [formError, setFormError] = useState<string | null>(null);
  // Phase N3: what became of each file of this part, for the screen's report,
  // and the files the user confirmed as 1-minute data with gaps.
  const latestOutcomes = useRef(new Map<string, FileOutcome>());
  const sparseConfirmed = useRef(new Set<string>());
  const seenRunRequest = useRef(shared?.runRequest ?? 0);

  const api = getDesktopApi();
  const exchangeListId = useId();
  const pcOffset = useMemo(() => pcUtcOffsetMinutes(), []);
  const primaryFile = files[0] ?? null;

  const update = (changes: Partial<IntradayImportForm>) => {
    setForm((current) => ({ ...current, ...changes }));
    setFormError(null);
  };

  useEffect(() => {
    if (isEmbedded) return;
    registerWindow({
      id: IMPORT_INTRADAY_CSV_WINDOW_ID,
      title: 'Import Intraday CSV',
      bounds: { x: 140, y: 70, width: 860, height: 700 },
      minWidth: 640,
      minHeight: 500,
    });
  }, [isEmbedded, registerWindow]);

  useEffect(() => {
    if (!isEmbedded && dialog.open && dialog.openRequestCount > 0) {
      openWindow(IMPORT_INTRADAY_CSV_WINDOW_ID);
      focusWindow(IMPORT_INTRADAY_CSV_WINDOW_ID);
    }
  }, [isEmbedded, dialog.open, dialog.openRequestCount, openWindow, focusWindow]);

  // Other files from the screen: the reports of the files before them go.
  useEffect(() => {
    if (!isEmbedded) return;
    setOutcomes([]);
    setFormError(null);
    latestOutcomes.current.clear();
    sparseConfirmed.current.clear();
  }, [isEmbedded, embeddedFilesKey]);

  useEffect(() => {
    onRunningChange?.(running);
  }, [onRunningChange, running]);

  useEffect(() => {
    if (!shown) return;
    let active = true;
    // Only the names are offered. None is filled in: the venue is typed or chosen.
    void readExchangeChoices().then(({ exchanges }) => {
      if (active) setKnownExchanges(exchanges);
    });
    return () => {
      active = false;
    };
  }, [shown]);

  useEffect(() => {
    if (!api) return;
    return api.onIntradayImportProgress(setProgress);
  }, [api]);

  // The preview follows the file and the settings it depends on. The exchange
  // and the same-minute choice are not among them: a preview stores nothing.
  const previewInput = primaryFile ? buildPreviewInput(form, primaryFile, pcOffset) : null;
  const previewKey = previewInput?.ok ? JSON.stringify(previewInput.value) : '';

  useEffect(() => {
    if (!api || !previewKey) {
      setPreview({ status: 'idle' });
      return;
    }
    let active = true;
    setPreview({ status: 'loading' });
    const timer = setTimeout(() => {
      api
        .previewIntradayCsv(JSON.parse(previewKey))
        .then((result) => {
          if (active) setPreview({ status: 'ready', result });
        })
        .catch((error: unknown) => {
          if (active) setPreview({ status: 'error', error: messageOf(error) });
        });
    }, PREVIEW_DELAY_MS);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [api, previewKey]);

  const previewResult = preview.status === 'ready' ? preview.result : null;
  const fileOffset = previewInput?.ok ? previewInput.value.fileUtcOffsetMinutes : null;
  const isBars = previewResult?.kind === 'bars' || (previewResult === null && form.kind === 'bars');
  const canImport =
    Boolean(api) && !running && previewResult !== null && previewResult.rowsReadable > 0;

  const handlePickFiles = async () => {
    if (!api || running) return;
    try {
      const picked = await api.pickCsvFiles();
      if (picked.length > 0) {
        setFiles(picked);
        setOutcomes([]);
        setFormError(null);
      }
    } catch (error) {
      setFormError(messageOf(error));
    }
  };

  /**
   * Imports the files one after another. Returns what became of the files it
   * started, or null when it could not start; the reason is then shown.
   */
  const importFiles = async (
    targets: string[],
    sparseMinutesConfirmed: ReadonlySet<string>,
  ): Promise<FileOutcome[] | null> => {
    if (!api || running || previewResult === null) return null;
    const inputs = [];
    for (const filePath of targets) {
      const input = buildImportInput(
        form, filePath, previewResult.kind, pcOffset, sparseMinutesConfirmed.has(filePath),
      );
      if (!input.ok) {
        setFormError(input.error);
        return null;
      }
      inputs.push(input.value);
    }
    setFormError(null);
    setRunning(true);
    setCancelRequested(false);
    setOutcomes((current) => current.filter((outcome) => !targets.includes(outcome.filePath)));
    let importedAny = false;
    const started: FileOutcome[] = [];
    try {
      for (const input of inputs) {
        setRunningFile(input.filePath);
        setProgress(null);
        let outcome: FileOutcome;
        try {
          const result = await api.importIntradayCsv(input);
          outcome = { filePath: input.filePath, result, error: null };
        } catch (error) {
          outcome = { filePath: input.filePath, result: null, error: messageOf(error) };
        }
        setOutcomes((current) => [...current, outcome]);
        started.push(outcome);
        latestOutcomes.current.set(outcome.filePath, outcome);
        // A cancelled or failed file ends the run: the files after it are not started.
        if (outcome.error !== null || outcome.result?.status !== 'imported') break;
        importedAny = true;
      }
    } finally {
      if (importedAny) {
        // IEOD-01 I6: open intraday charts read the new bars, and the symbol
        // list and daily charts pick up a symbol that is new or has new days.
        notifyIntradayImported();
      }
      setRunning(false);
      setRunningFile(null);
      setProgress(null);
      // Smooth UI Phase 2 B1: the Import data screen toasts its whole run; this window toasts its own.
      if (!isShared) {
        const summary = summarizeImportOutcomes(
          started.map((outcome) => ({ status: outcome.error === null ? outcome.result?.status ?? 'failed' : 'failed' })),
        );
        if (summary) {
          useChartStore.getState().addToast(summary.message, summary.type, summary.title, { source: 'import' });
        }
      }
    }
    return started;
  };

  /** Every file of this part with what became of it, for the screen's one report. */
  const partOutcome = (notStartedText: string): ImportPartOutcome =>
    files.map((filePath) => {
      const outcome = latestOutcomes.current.get(filePath);
      return outcome
        ? intradayFileOutcome(filePath, outcome.result, outcome.error)
        : { filePath, status: 'notStarted' as const, text: notStartedText };
    });

  /** Phase N3: an import the screen's report is told about. */
  const importForScreen = async (targets: string[]) => {
    const started = await importFiles(targets, sparseConfirmed.current);
    shared?.onOutcome(partOutcome(started === null ? 'Not started. See this part for the reason.' : 'Not started.'));
  };

  // Phase N3: the screen's Import button starts this part. Files that were
  // imported in an earlier run of the same pick are not imported again.
  const runRequest = shared?.runRequest ?? 0;
  useEffect(() => {
    if (!isShared || runRequest === seenRunRequest.current) return;
    seenRunRequest.current = runRequest;
    const rest = files.filter((filePath) => {
      const outcome = latestOutcomes.current.get(filePath);
      return !(outcome && outcome.error === null && outcome.result?.status === 'imported');
    });
    void importForScreen(rest);
    // Started by the request alone: the form as it stands at that moment is used.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isShared, runRequest]);

  const confirmSparseMinutes = (filePath: string) => {
    if (isShared) {
      sparseConfirmed.current.add(filePath);
      void importForScreen([filePath]);
      return;
    }
    void importFiles([filePath], new Set([filePath]));
  };

  // Phase N3: why the screen's Import button cannot start this part now.
  const notReadyReason = ((): string | null => {
    if (!isShared) return null;
    if (!api) return 'the desktop app is not available';
    if (running) return 'an import is running';
    if (primaryFile && previewInput && !previewInput.ok) return previewInput.error;
    if (preview.status === 'error') return `the file cannot be previewed. ${preview.error}`;
    if (previewResult === null || !primaryFile) return 'the first rows are being read';
    if (previewResult.rowsReadable === 0) return 'no row of the preview can be read';
    const input = buildImportInput(form, primaryFile, previewResult.kind, pcOffset);
    return input.ok ? null : input.error;
  })();
  const onReadyChange = shared?.onReadyChange;
  useEffect(() => {
    onReadyChange?.(notReadyReason === null, notReadyReason);
  }, [onReadyChange, notReadyReason]);

  const handleCancelImport = async () => {
    if (!api || !running) return;
    setCancelRequested(true);
    try {
      await api.cancelIntradayCsvImport();
    } catch (error) {
      setFormError(messageOf(error));
    }
  };

  const handleClose = () => {
    // A running import is stopped with Cancel import, not by closing the window.
    if (running) return;
    if (embedded) {
      embedded.onClose();
      return;
    }
    closeWindow(IMPORT_INTRADAY_CSV_WINDOW_ID);
    closeDialog();
  };

  const fraction = progress ? progressFraction(progress) : null;

  const body = (
      <div style={isEmbedded ? panelBodyStyle : dialogBodyStyle}>
        {isEmbedded ? null : (
        <div style={referenceBoxStyle}>
          <div style={{ color: 'var(--text-dim)', marginBottom: 6 }}>What this reads</div>
          <div>Ticks: one trade a row, with a time, a price and a size.</div>
          <div>1-minute bars: one bar a row, with a time and open, high, low, close.</div>
          <div style={{ marginTop: 6, color: 'var(--text-dim)' }}>
            The first rows are shown as they will be stored before anything is written.
          </div>
        </div>
        )}

        {isEmbedded ? null : (
        <div style={dropZoneStyle}>
          <div style={{ minWidth: 0 }}>
            {files.length === 0 ? (
              <div style={{ color: 'var(--text-dim)' }}>No file chosen.</div>
            ) : (
              files.map((filePath, index) => (
                <div key={filePath} title={filePath} style={fileLineStyle}>
                  {fileNameOf(filePath)}
                  {index === 0 && files.length > 1 ? ' (previewed below)' : ''}
                </div>
              ))
            )}
            {files.length > 1 ? (
              <div style={{ color: 'var(--text-dim)', marginTop: 6 }}>
                The files are imported one after another with the same settings.
              </div>
            ) : null}
          </div>
          <button type="button" style={buttonStyle} disabled={!api || running} onClick={() => void handlePickFiles()}>
            Choose Files...
          </button>
        </div>
        )}

        {isEmbedded && files.length > 1 ? (
          <div style={{ color: 'var(--text-dim)' }}>
            The preview below is of {fileNameOf(files[0] ?? '')}. The files are imported one after another with the same settings.
          </div>
        ) : null}

        <div style={settingsGridStyle}>
          {isEmbedded ? null : (
          <label style={fieldStyle}>
            <span>Data type</span>
            <select
              value={form.kind}
              disabled={running}
              onChange={(event) => update({ kind: event.target.value as IntradayImportForm['kind'] })}
              style={inputStyle}
            >
              <option value="auto">Work it out from the header row</option>
              <option value="ticks">Ticks</option>
              <option value="bars">1-minute bars</option>
            </select>
          </label>
          )}
          {isShared ? null : (
          <label style={fieldStyle}>
            <span>Exchange</span>
            <input
              type="text"
              value={form.exchange}
              disabled={running}
              list={exchangeListId}
              onChange={(event) => update({ exchange: event.target.value })}
              placeholder="The name the symbols are stored under"
              style={inputStyle}
            />
            <datalist id={exchangeListId}>
              {knownExchanges.map((name) => (
                <option key={name} value={name} />
              ))}
            </datalist>
          </label>
          )}
          <label style={fieldStyle}>
            <span>Symbol</span>
            <input
              type="text"
              value={form.symbol}
              disabled={running}
              onChange={(event) => update({ symbol: event.target.value })}
              placeholder="Only when the file has no symbol column"
              style={inputStyle}
            />
          </label>
          <label style={fieldStyle}>
            <span>The file&apos;s times are in</span>
            <select
              value={form.fileTimeZone}
              disabled={running}
              onChange={(event) =>
                update({ fileTimeZone: event.target.value as IntradayImportForm['fileTimeZone'] })
              }
              style={inputStyle}
            >
              <option value="" disabled>Choose the time zone...</option>
              <option value="utc">UTC</option>
              <option value="pcLocal">This PC&apos;s time ({timeZoneLabel(pcOffset)})</option>
              <option value="offset">Another offset from UTC...</option>
            </select>
            {form.fileTimeZone === 'offset' ? (
              <input
                type="text"
                value={form.offsetText}
                disabled={running}
                onChange={(event) => update({ offsetText: event.target.value })}
                placeholder="+05:30"
                aria-label="The file's offset from UTC"
                style={inputStyle}
              />
            ) : null}
          </label>
          <label style={fieldStyle}>
            <span>{isBars ? 'Volume decimals to keep' : 'Size decimals to keep'}</span>
            <input
              type="number"
              min={0}
              max={MAX_SIZE_DECIMALS}
              step={1}
              value={form.sizeDecimalsText}
              disabled={running}
              onChange={(event) => update({ sizeDecimalsText: event.target.value })}
              style={inputStyle}
            />
          </label>
          {isBars ? (
            <label style={fieldStyle}>
              <span>A different bar for a stored minute</span>
              <select
                value={form.sameTime}
                disabled={running}
                onChange={(event) =>
                  update({ sameTime: event.target.value as IntradayImportForm['sameTime'] })
                }
                style={inputStyle}
              >
                <option value="" disabled>Choose...</option>
                <option value="replace">Replaces the stored bar</option>
                <option value="skip">Is skipped, the stored bar stays</option>
              </select>
            </label>
          ) : null}
        </div>

        {primaryFile && previewInput && !previewInput.ok ? (
          <div style={hintBoxStyle}>{previewInput.error}</div>
        ) : null}

        {preview.status === 'loading' ? <div style={hintBoxStyle}>Reading the first rows...</div> : null}

        {preview.status === 'error' ? (
          <div style={errorBoxStyle} role="alert">
            <strong>The file cannot be previewed</strong>
            <span>{preview.error}</span>
          </div>
        ) : null}

        {previewResult && fileOffset !== null ? (
          <PreviewSection
            preview={previewResult}
            fileOffset={fileOffset}
            pcOffset={pcOffset}
            sizeDecimalsText={form.sizeDecimalsText}
            disabled={running}
            onUseSizeDecimals={(decimals) => update({ sizeDecimalsText: String(decimals) })}
          />
        ) : null}

        {running ? (
          <div style={summaryBoxStyle} role="status" aria-live="polite">
            <div style={summaryHeaderStyle}>
              <strong>Importing {runningFile ? fileNameOf(runningFile) : ''}</strong>
              <button
                type="button"
                style={buttonStyle}
                disabled={cancelRequested || !canCancelAt(progress)}
                onClick={() => void handleCancelImport()}
              >
                {cancelRequested ? 'Cancelling...' : 'Cancel Import'}
              </button>
            </div>
            <div>{progress ? progressText(progress) : 'Starting...'}</div>
            <div style={progressTrackStyle}>
              <div
                style={{
                  ...progressBarStyle,
                  width: `${Math.round((fraction ?? (progress ? 1 : 0)) * 100)}%`,
                  opacity: fraction === null ? 0.5 : 1,
                }}
              />
            </div>
            {!canCancelAt(progress) ? (
              <div style={{ color: 'var(--text-dim)' }}>
                The import is saving. It finishes this step so that every file is whole.
              </div>
            ) : null}
          </div>
        ) : null}

        {outcomes.map((outcome) => (
          <OutcomeSection
            key={outcome.filePath}
            outcome={outcome}
            pcOffset={pcOffset}
            fileOffset={fileOffset}
            disabled={running || previewResult === null}
            onConfirmSparseMinutes={() => confirmSparseMinutes(outcome.filePath)}
          />
        ))}

        {formError ? (
          <div style={errorBoxStyle} role="alert">
            <span>{formError}</span>
          </div>
        ) : null}

        <div style={footerStyle}>
          <span style={{ color: 'var(--text-dim)', fontSize: 11 }}>
            Imported intraday data is stored and checked. To see it, open the symbol and choose an intraday time frame on its chart.
          </span>
          <div style={{ display: 'flex', gap: 8 }}>
            {isEmbedded ? null : (
            <button type="button" style={buttonStyle} disabled={running} onClick={handleClose}>
              Close
            </button>
            )}
            {isShared ? null : (
            <button
              type="button"
              style={buttonStyle}
              disabled={!canImport}
              onClick={() => void importFiles(files, NO_FILES)}
            >
              {importButtonLabel(files.length, embeddedKind)}
            </button>
            )}
          </div>
        </div>
      </div>
  );

  if (isEmbedded) return body;
  return (
    <FloatingWindow id={IMPORT_INTRADAY_CSV_WINDOW_ID} onClose={handleClose}>
      <DialogShell scroll={false}>{body}</DialogShell>
    </FloatingWindow>
  );
}

/** In the one import screen the button names what it imports, since other parts have a button too. */
function importButtonLabel(fileCount: number, embeddedKind: 'ticks' | 'bars' | null): string {
  if (embeddedKind === null) return fileCount > 1 ? `Import ${fileCount} Files` : 'Import';
  const what = embeddedKind === 'ticks' ? 'Ticks' : '1-Minute Bars';
  return fileCount > 1 ? `Import ${what} (${fileCount} Files)` : `Import ${what}`;
}

function PreviewSection({
  preview,
  fileOffset,
  pcOffset,
  sizeDecimalsText,
  disabled,
  onUseSizeDecimals,
}: {
  preview: IntradayCsvPreviewResult;
  fileOffset: number;
  pcOffset: number;
  sizeDecimalsText: string;
  disabled: boolean;
  onUseSizeDecimals: (decimals: number) => void;
}) {
  const fileZone = timeZoneLabel(fileOffset);
  const seen = preview.sizeDecimalsSeen;
  const suggestDecimals = seen !== null && seen > preview.sizeDecimals && String(seen) !== sizeDecimalsText;
  return (
    <div style={summaryBoxStyle}>
      <div style={summaryHeaderStyle}>
        <strong>
          Preview: {kindLabel(preview.kind)}, first {formatCount(preview.rows.length)} rows
        </strong>
        <span style={{ color: 'var(--text-dim)' }}>{formatFileSize(preview.fileSizeBytes)}</span>
      </div>
      <div style={{ color: 'var(--text-dim)' }}>
        {formatCount(preview.rowsReadable)} readable, {formatCount(preview.rowsRejected)} rejected.
        Columns read: {preview.columns.map((column) => `${column.field} from "${column.header}"`).join(', ')}.
      </div>
      <div style={{ color: 'var(--text-dim)' }}>
        {preview.marketTimeZone === null
          ? `This database has no market time zone yet. The first import sets it to the file's time zone, ${fileZone}.`
          : `This database's market time zone is UTC${preview.marketTimeZone}.`}
      </div>
      {suggestDecimals ? (
        <div style={hintBoxStyle}>
          <span>
            Sizes in these rows use up to {seen} decimals, and {preview.sizeDecimals} are kept. Rows
            with more decimals are rejected.{' '}
          </span>
          <button type="button" style={buttonStyle} disabled={disabled} onClick={() => onUseSizeDecimals(seen)}>
            Keep {seen} decimals
          </button>
        </div>
      ) : null}
      <div style={previewTableWrapStyle}>
        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 11 }}>
          <thead>
            <tr>
              <th style={thStyle}>Line</th>
              <th style={thStyle}>Symbol</th>
              <th style={thStyle}>Time in the file ({fileZone})</th>
              <th style={thStyle}>Chart clock (this PC, {timeZoneLabel(pcOffset)})</th>
              {preview.valueFields.map((field) => (
                <th key={field} style={thStyle}>{valueFieldLabel(field)}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {preview.rows.map((row) =>
              row.error !== null || row.timeUs === null ? (
                <tr key={row.line}>
                  <td style={tdStyle}>{row.line}</td>
                  <td style={{ ...tdStyle, color: 'var(--red-text)' }} colSpan={3 + preview.valueFields.length}>
                    Rejected: {row.error ?? 'the row has no time'}
                  </td>
                </tr>
              ) : (
                <tr key={row.line}>
                  <td style={tdStyle}>{row.line}</td>
                  <td style={tdStyle}>{row.symbol ?? ''}</td>
                  <td style={tdStyle}>{formatTimeUs(row.timeUs, fileOffset)}</td>
                  <td style={tdStyle}>{formatTimeUsOnPcClock(row.timeUs)}</td>
                  {preview.valueFields.map((field, index) => (
                    <td key={field} style={tdStyle}>{row.values[index] ?? ''}</td>
                  ))}
                </tr>
              ),
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function OutcomeSection({
  outcome,
  pcOffset,
  fileOffset,
  disabled,
  onConfirmSparseMinutes,
}: {
  outcome: FileOutcome;
  pcOffset: number;
  fileOffset: number | null;
  disabled: boolean;
  onConfirmSparseMinutes: () => void;
}) {
  const name = fileNameOf(outcome.filePath);
  if (outcome.error !== null || outcome.result === null) {
    return (
      <div style={errorBoxStyle} role="alert">
        <strong>{name} was not imported</strong>
        <span>{outcome.error ?? 'The import returned no result.'}</span>
      </div>
    );
  }
  const { result } = outcome;
  if (result.status === 'needsSparseMinutesConfirmation') {
    return (
      <div style={errorBoxStyle} role="alert">
        <strong>{name} looks like another bar size. Nothing was stored.</strong>
        <span>{result.message}</span>
        <div>
          <button type="button" style={buttonStyle} disabled={disabled} onClick={onConfirmSparseMinutes}>
            Import as 1-minute data with gaps
          </button>
        </div>
      </div>
    );
  }
  if (result.status === 'cancelled') {
    return (
      <div style={summaryBoxStyle} role="status">
        <strong>{name}: the import was cancelled. Nothing of this file was stored.</strong>
      </div>
    );
  }
  if (result.report === null) {
    return (
      <div style={summaryBoxStyle} role="status">
        <strong>{name}: imported.</strong>
      </div>
    );
  }
  return <ReportSection name={name} report={result.report} pcOffset={pcOffset} fileOffset={fileOffset} />;
}

function ReportSection({
  name,
  report,
  pcOffset,
  fileOffset,
}: {
  name: string;
  report: IntradayCsvImportReport;
  pcOffset: number;
  fileOffset: number | null;
}) {
  const range = (timeUs: number | null) => {
    if (timeUs === null) return 'none';
    const onPc = `${formatTimeUsOnPcClock(timeUs)} on this PC (${timeZoneLabel(pcOffset)})`;
    return fileOffset === null
      ? onPc
      : `${formatTimeUs(timeUs, fileOffset)} in the file (${timeZoneLabel(fileOffset)}), ${onPc}`;
  };
  return (
    <div style={summaryBoxStyle} role="status">
      <div style={summaryHeaderStyle}>
        <strong>
          {name}: {kindLabel(report.kind)} imported under {report.exchange}
        </strong>
      </div>
      <div style={summaryGridStyle}>
        {reportItems(report).map((item) => (
          <SummaryItem key={item.label} label={item.label} value={item.value} />
        ))}
      </div>
      <div>
        <span style={summarySectionLabelStyle}>First time</span> {range(report.firstTimeUs)}
      </div>
      <div>
        <span style={summarySectionLabelStyle}>Last time</span> {range(report.lastTimeUs)}
      </div>
      {report.marketTimeZoneSet !== null ? (
        <div>
          This import set the database&apos;s market time zone to UTC{report.marketTimeZoneSet}.
        </div>
      ) : null}
      {report.bars.cancelled ? (
        <div style={{ color: 'var(--red-text)' }}>
          The rows are stored, but building the bars was stopped. Import the file again to finish the bars.
        </div>
      ) : null}
      {report.symbols.length > 0 ? (
        <div style={{ color: 'var(--text-dim)' }}>
          {report.symbols
            .slice(0, 8)
            .map((symbol) => `${symbol.symbol} (${formatCount(symbol.rowsStored)} stored)`)
            .join(', ')}
          {report.symbols.length > 8 ? `, and ${formatCount(report.symbols.length - 8)} more` : ''}
        </div>
      ) : null}
      {report.rejected.length > 0 ? (
        <div>
          <div style={summarySectionLabelStyle}>
            Rejected rows
            {report.rowsRejected > report.rejected.length
              ? ` (the first ${formatCount(report.rejected.length)} of ${formatCount(report.rowsRejected)})`
              : ''}
          </div>
          <div style={rejectedListStyle}>
            {report.rejected.map((row) => (
              <div key={row.line}>
                Line {row.line}: {row.reason}
              </div>
            ))}
          </div>
        </div>
      ) : null}
    </div>
  );
}

function SummaryItem({ label, value }: { label: string; value: string }) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
      <span style={summarySectionLabelStyle}>{label}</span>
      <span style={{ color: 'var(--text)' }}>{value}</span>
    </div>
  );
}

// The same look as the end-of-day import dialog.
const dialogBodyStyle: CSSProperties = {
  padding: '16px',
  display: 'flex',
  flexDirection: 'column',
  gap: 12,
  minHeight: 0,
  flex: 1,
  overflow: 'auto',
  fontSize: 11,
};

/** In the one import screen the screen scrolls, not this part. */
const panelBodyStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 12,
  minWidth: 0,
};

const referenceBoxStyle: CSSProperties = {
  border: '1px solid var(--border2)',
  background: 'var(--bg3)',
  borderRadius: 4,
  padding: 10,
};

const dropZoneStyle: CSSProperties = {
  border: '1px dashed var(--border2)',
  padding: 12,
  display: 'grid',
  gridTemplateColumns: '1fr auto',
  alignItems: 'start',
  gap: 12,
};

const fileLineStyle: CSSProperties = {
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
  color: 'var(--text)',
};

const settingsGridStyle: CSSProperties = {
  display: 'grid',
  gridTemplateColumns: '1fr 1fr',
  gap: 10,
};

const fieldStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 6,
  color: 'var(--text-dim)',
};

const inputStyle: CSSProperties = {
  height: 30,
  border: '1px solid var(--border2)',
  background: 'var(--bg3)',
  color: 'var(--text)',
  borderRadius: 4,
  padding: '0 8px',
};

const buttonStyle: CSSProperties = {
  border: '1px solid var(--border2)',
  background: 'var(--bg3)',
  color: 'var(--text)',
  borderRadius: 4,
  padding: '0 10px',
  height: 30,
  cursor: 'pointer',
};

const thStyle: CSSProperties = {
  textAlign: 'left',
  padding: '6px 8px',
  background: 'var(--bg3)',
  borderBottom: '1px solid var(--border)',
  position: 'sticky',
  top: 0,
  whiteSpace: 'nowrap',
};

const tdStyle: CSSProperties = {
  padding: '6px 8px',
  borderBottom: '1px solid var(--border)',
  color: 'var(--text)',
  whiteSpace: 'nowrap',
};

const previewTableWrapStyle: CSSProperties = {
  maxHeight: 220,
  overflow: 'auto',
  border: '1px solid var(--border)',
};

const summaryBoxStyle: CSSProperties = {
  border: '1px solid var(--border2)',
  background: 'var(--bg3)',
  borderRadius: 4,
  padding: 10,
  display: 'flex',
  flexDirection: 'column',
  gap: 10,
};

const summaryHeaderStyle: CSSProperties = {
  display: 'flex',
  justifyContent: 'space-between',
  alignItems: 'center',
  gap: 12,
};

const summaryGridStyle: CSSProperties = {
  display: 'grid',
  gridTemplateColumns: 'repeat(3, minmax(0, 1fr))',
  gap: 8,
};

const summarySectionLabelStyle: CSSProperties = {
  color: 'var(--text-dim)',
  fontSize: 10,
  letterSpacing: '0.06em',
  textTransform: 'uppercase',
};

const hintBoxStyle: CSSProperties = {
  border: '1px solid var(--border2)',
  borderRadius: 4,
  padding: 10,
  color: 'var(--text-dim)',
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: 12,
};

const errorBoxStyle: CSSProperties = {
  border: '1px solid var(--red)',
  background: 'var(--control-bg)',
  borderRadius: 4,
  padding: 10,
  display: 'flex',
  flexDirection: 'column',
  gap: 6,
  color: 'var(--red-text)',
};

const rejectedListStyle: CSSProperties = {
  maxHeight: 120,
  overflow: 'auto',
  color: 'var(--text)',
  marginTop: 4,
};

const progressTrackStyle: CSSProperties = {
  height: 6,
  background: 'var(--border)',
  borderRadius: 3,
  overflow: 'hidden',
};

const progressBarStyle: CSSProperties = {
  height: '100%',
  background: 'var(--accent)',
  transition: 'width 120ms linear',
};

const footerStyle: CSSProperties = {
  display: 'flex',
  justifyContent: 'space-between',
  alignItems: 'center',
  gap: 12,
  padding: '12px 0 0',
  borderTop: '1px solid var(--border)',
};
