// The one import screen, File > Import Data (phases N2 to N4).
//
// Design: docs/plans/2026-12-19_IST_ONE_IMPORT_SCREEN_DESIGN.md.
//
// The user picks files. The app says what each file looks like (daily bars,
// 1-minute bars or ticks) and why, and the user may read a file as something
// else or leave it out. Below the list, each kind in the pick has the form of
// the import that exists for it: the daily import and the intraday import,
// with their own questions, previews, rules and reports.
//
// Phase N3: the screen has one exchange field for all parts, one Import
// button that starts the parts one after the other, daily bars first, and one
// report that lists every picked file. Nothing is stored before the user has
// seen what a file is read as and has pressed Import. No market is built in.
//
// Phase N4: this is the only import entry of the app. The daily import's
// history, its undo and the plugins' reviews stay reachable here when the
// pick holds no daily file.

import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { getDesktopApi, type ImportFileInspection, type ImportFileKind } from '@/platform';
import { readExchangeChoices } from '@/features/app/appSettingsService';
import {
  groupImportFiles,
  IMPORT_KINDS,
  importExchangeName,
  importFilesKey,
  importOutcomeComplete,
  importGroupsSummary,
  importPartHeading,
  importPartsToRun,
  importReportRows,
  importReportSummary,
  importRunBlocker,
  importRunButtonLabel,
  importStatusLabel,
  intradayKindOf,
  isImportPartDone,
  nextImportPart,
  type ImportGroups,
  type ImportPartOutcome,
  type ImportPartRecords,
  type ImportPartShared,
  type ImportReadiness,
  type ReadAs,
  type ReadAsChoices,
} from '@/features/importData/importData';
import { useChartStore } from '@/store/chartStore';
import { summarizeImportOutcomes } from '@/features/app/notificationCenter';
import { useUiStore } from '@/store/uiStore';
import { useWindowStore } from '@/store/windowStore';
import { FloatingWindow } from '@/components/FloatingWindow';
import { DialogFooter, DialogShell } from '@/components/common/DialogShell';
import { DailyImportPanel } from '@/components/ImportCsvDialog';
import { ImportDataFilesTable } from '@/components/ImportDataFilesTable';
import { IntradayImportPanel } from '@/components/ImportIntradayCsvDialog';

export const IMPORT_DATA_WINDOW_ID = 'import-data';

type InspectState =
  | { status: 'idle' }
  | { status: 'inspecting'; fileCount: number }
  | { status: 'error'; error: string };

type BusyParts = Readonly<Record<ImportFileKind, boolean>>;

const NOT_BUSY: BusyParts = { dailyBars: false, minuteBars: false, ticks: false };

type RunRequests = Readonly<Record<ImportFileKind, number>>;

const NO_RUN_REQUESTS: RunRequests = { dailyBars: 0, minuteBars: 0, ticks: 0 };

type PartCallbacks = Readonly<Record<ImportFileKind, Pick<ImportPartShared, 'onReadyChange' | 'onOutcome'>>>;

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function clearIdleDailyImportProgress(dailyImportRunning: boolean): boolean {
  const store = useChartStore.getState();
  if (dailyImportRunning || store.importProgress.running) {
    return false;
  }
  store.setImportProgress({ progress: 0, message: '', error: null, result: null });
  return true;
}

export function ImportDataDialog() {
  const dialog = useUiStore((state) => state.importDataDialog);
  const closeDialog = useUiStore((state) => state.closeImportDataDialog);
  const dailyImportRunning = useChartStore((state) => state.importProgress.running);

  const registerWindow = useWindowStore((state) => state.registerWindow);
  const openWindow = useWindowStore((state) => state.openWindow);
  const focusWindow = useWindowStore((state) => state.focusWindow);
  const closeWindow = useWindowStore((state) => state.closeWindow);

  const [inspections, setInspections] = useState<ImportFileInspection[]>([]);
  const [choices, setChoices] = useState<ReadAsChoices>({});
  const [inspect, setInspect] = useState<InspectState>({ status: 'idle' });
  const [busy, setBusy] = useState<BusyParts>(NOT_BUSY);
  // Phase N3: the one exchange field, and the run of the parts.
  const [exchangeText, setExchangeText] = useState('');
  const [exchangeChoices, setExchangeChoices] = useState<string[]>([]);
  const [readiness, setReadiness] = useState<ImportReadiness>({});
  const [records, setRecords] = useState<ImportPartRecords>({});
  const [runRequests, setRunRequests] = useState<RunRequests>(NO_RUN_REQUESTS);
  const [runningPart, setRunningPart] = useState<ImportFileKind | null>(null);
  const runQueue = useRef<ImportFileKind[] | null>(null);
  const groupsRef = useRef<ImportGroups | null>(null);
  // Smooth UI Phase 2 B1: the outcomes of the parts of one Import run, for its one toast.
  const runOutcomes = useRef<ImportPartOutcome[]>([]);

  const api = getDesktopApi();

  // The exchange field starts empty unless the app's settings or a plugin
  // supply a name (design default E6). What the user typed is kept.
  useEffect(() => {
    if (!dialog.open) return;
    let active = true;
    void readExchangeChoices()
      .then(({ exchanges, defaultExchange }) => {
        if (!active) return;
        setExchangeChoices(exchanges);
        setExchangeText((current) => current || defaultExchange);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [dialog.open, dialog.openRequestCount]);

  useEffect(() => {
    registerWindow({
      id: IMPORT_DATA_WINDOW_ID,
      title: 'Import Data',
      bounds: { x: 130, y: 60, width: 900, height: 740 },
      minWidth: 660,
      minHeight: 500,
    });
  }, [registerWindow]);

  useEffect(() => {
    if (dialog.open && dialog.openRequestCount > 0) {
      openWindow(IMPORT_DATA_WINDOW_ID);
      focusWindow(IMPORT_DATA_WINDOW_ID);
    }
  }, [dialog.open, dialog.openRequestCount, openWindow, focusWindow]);

  const groups = useMemo(() => groupImportFiles(inspections, choices), [inspections, choices]);
  // The screen stays open while a part cannot be left: an intraday import
  // that runs, or the daily part's own busy state. A daily import goes on in
  // the background when its window closes, as it does in the daily dialog.
  // A run of several parts is not left either: the next part starts when the
  // one before it has answered.
  const cannotClose = busy.dailyBars || busy.minuteBars || busy.ticks || runningPart !== null;
  // What the files are read as does not change under a running import.
  const locked = cannotClose || dailyImportRunning || inspect.status === 'inspecting';
  groupsRef.current = groups;

  // Phase N3: what each part tells the screen. The functions keep their
  // identity, so a part is not told again on every render of the screen.
  const partCallbacks = useMemo<PartCallbacks>(() => {
    const callbacksOf = (kind: ImportFileKind): PartCallbacks[ImportFileKind] => ({
      onReadyChange: (ready, reason) =>
        setReadiness((current) => {
          const before = current[kind];
          if (before && before.ready === ready && before.reason === reason) return current;
          return { ...current, [kind]: { ready, reason } };
        }),
      onOutcome: (outcome: ImportPartOutcome) => {
        const files = groupsRef.current?.[kind] ?? [];
        setRecords((current) => ({ ...current, [kind]: { filesKey: importFilesKey(files), outcome } }));
        const queue = runQueue.current;
        if (queue === null) return;
        runOutcomes.current.push(outcome);
        const next = nextImportPart(queue, kind, importOutcomeComplete(files, outcome));
        if (next === null) {
          runQueue.current = null;
          setRunningPart(null);
          const summary = summarizeImportOutcomes(runOutcomes.current.flat());
          runOutcomes.current = [];
          if (summary) {
            useChartStore.getState().addToast(summary.message, summary.type, summary.title, { source: 'import' });
          }
          return;
        }
        setRunningPart(next);
        setRunRequests((current) => ({ ...current, [next]: current[next] + 1 }));
      },
    });
    return { dailyBars: callbacksOf('dailyBars'), minuteBars: callbacksOf('minuteBars'), ticks: callbacksOf('ticks') };
  }, []);

  const exchange = importExchangeName(exchangeText);
  const sharedOf = (kind: ImportFileKind): ImportPartShared => ({
    exchange,
    runRequest: runRequests[kind],
    onReadyChange: partCallbacks[kind].onReadyChange,
    onOutcome: partCallbacks[kind].onOutcome,
  });

  const runBlocker = locked && runningPart === null
    ? 'An import or a check is running.'
    : importRunBlocker(groups, records, readiness, exchangeText);
  const reportRows = importReportRows(groups, records);

  const handleRun = () => {
    if (!api || locked || runBlocker !== null) return;
    const queue = importPartsToRun(groups, records);
    const first = queue[0];
    if (first === undefined) return;
    runQueue.current = queue;
    runOutcomes.current = [];
    setRunningPart(first);
    setRunRequests((current) => ({ ...current, [first]: current[first] + 1 }));
  };

  const setDailyBusy = useCallback(
    (value: boolean) => setBusy((current) => ({ ...current, dailyBars: value })), [],
  );
  const setBarsBusy = useCallback(
    (value: boolean) => setBusy((current) => ({ ...current, minuteBars: value })), [],
  );
  const setTicksBusy = useCallback(
    (value: boolean) => setBusy((current) => ({ ...current, ticks: value })), [],
  );

  // A part that leaves the screen cannot report that it is no longer busy.
  useEffect(() => {
    setBusy((current) => {
      const next = {
        // The daily part is always on the screen: with its form, or with its history alone.
        dailyBars: current.dailyBars,
        minuteBars: current.minuteBars && groups.minuteBars.length > 0,
        ticks: current.ticks && groups.ticks.length > 0,
      };
      return IMPORT_KINDS.every((kind) => next[kind] === current[kind]) ? current : next;
    });
    // A part that comes back says anew whether it can be started.
    setReadiness((current) => {
      const gone = IMPORT_KINDS.filter((kind) => groups[kind].length === 0 && current[kind] !== undefined);
      if (gone.length === 0) return current;
      const next = { ...current };
      for (const kind of gone) delete next[kind];
      return next;
    });
  }, [groups]);

  const handlePickFiles = async () => {
    if (!api || locked) return;
    let picked: string[];
    try {
      picked = await api.pickCsvFiles();
    } catch (error) {
      setInspect({ status: 'error', error: messageOf(error) });
      return;
    }
    if (picked.length === 0) return;
    setInspect({ status: 'inspecting', fileCount: picked.length });
    try {
      const result = await api.inspectImportFiles({ version: 1, filePaths: picked });
      setInspections(result.files);
      setChoices({});
      // A part that stays on the screen has said whether it can be started, and says so again only on a change.
      setRecords({});
      clearIdleDailyImportProgress(dailyImportRunning);
      setInspect({ status: 'idle' });
    } catch (error) {
      setInspect({ status: 'error', error: messageOf(error) });
    }
  };

  const handleReadAs = (filePath: string, readAs: ReadAs) => {
    if (locked) return;
    setChoices((current) => ({ ...current, [filePath]: readAs }));
  };

  const handleClose = useCallback(() => {
    if (cannotClose) return;
    closeWindow(IMPORT_DATA_WINDOW_ID);
    closeDialog();
  }, [cannotClose, closeWindow, closeDialog]);

  const summary = importGroupsSummary(groups);
  const anythingToImport = IMPORT_KINDS.some((kind) => groups[kind].length > 0);
  const nothingToImport = inspections.length > 0 && !anythingToImport;
  // Beside a part's heading: where the part stands in the screen's run.
  const partNote = (kind: ImportFileKind): string => {
    if (runningPart === kind) return ' (importing)';
    return isImportPartDone(kind, groups, records) ? ' (imported)' : '';
  };

  return (
    <FloatingWindow id={IMPORT_DATA_WINDOW_ID} onClose={handleClose}>
      <DialogShell
        bodyStyle={dialogBodyStyle}
        footer={
          <DialogFooter
            status={
              <span style={{ color: 'var(--text-dim)', fontSize: 11 }}>
                Nothing is stored before you press Import. An intraday import has no undo; a daily import can be undone from its history.
              </span>
            }
            secondary={
              <button type="button" style={buttonStyle} disabled={cannotClose} onClick={handleClose}>
                Close
              </button>
            }
          />
        }
      >
        <div style={referenceBoxStyle}>
          <div style={{ color: 'var(--text-dim)', marginBottom: 6 }}>What this reads</div>
          <div>Daily bars: one row per symbol and day, with a date and open, high, low, close.</div>
          <div>1-minute bars: one bar a row, with a date, a time of day and open, high, low, close.</div>
          <div>Ticks: one trade a row, with a date, a time of day, a price and a size.</div>
          <div style={{ marginTop: 6, color: 'var(--text-dim)' }}>
            Choose the files. Each one is shown with what it looks like before anything is stored, and you can read it as something else.
          </div>
        </div>

        <div style={pickRowStyle}>
          <div style={{ minWidth: 0 }}>
            {inspect.status === 'inspecting' ? (
              <span role="status">
                Looking at {inspect.fileCount.toLocaleString('en-US')} {inspect.fileCount === 1 ? 'file' : 'files'}...
              </span>
            ) : inspections.length === 0 ? (
              <span style={{ color: 'var(--text-dim)' }}>No file chosen.</span>
            ) : (
              <span>{summary}</span>
            )}
          </div>
          <button
            type="button"
            style={buttonStyle}
            disabled={!api || locked}
            onClick={() => void handlePickFiles()}
          >
            Choose Files...
          </button>
        </div>

        {inspect.status === 'error' ? (
          <div style={errorBoxStyle} role="alert">
            <strong>The files could not be looked at</strong>
            <span>{inspect.error}</span>
          </div>
        ) : null}

        {inspections.length > 0 ? (
          <ImportDataFilesTable
            inspections={inspections}
            choices={choices}
            disabled={locked}
            onReadAs={handleReadAs}
          />
        ) : null}

        {nothingToImport ? (
          <div style={hintBoxStyle}>
            No file is set to be imported. Choose what a file is read as in the list above, or choose other files.
          </div>
        ) : null}

        {anythingToImport ? (
          <label style={exchangeFieldStyle}>
            <span>Exchange</span>
            <input
              type="text"
              value={exchangeText}
              onChange={(event) => setExchangeText(event.target.value)}
              disabled={locked}
              list="import-data-exchanges"
              placeholder="The name the symbols are stored under"
              aria-label="Exchange the symbols are stored under"
              style={inputStyle}
            />
            <datalist id="import-data-exchanges">
              {exchangeChoices.map((name) => (
                <option key={name} value={name} />
              ))}
            </datalist>
            <span style={{ color: 'var(--text-dim)' }}>
              {exchange
                ? `Every file of this pick is stored under ${exchange}.`
                : 'One name for every file of this pick. The symbols are stored under it.'}
            </span>
          </label>
        ) : null}

        {groups.dailyBars.length > 0 ? (
          <section style={partStyle} aria-label="Daily bars">
            <h3 style={partHeadingStyle}>
              {importPartHeading('dailyBars', groups.dailyBars.length)}
              {partNote('dailyBars')}
            </h3>
            <DailyImportPanel
              files={groups.dailyBars}
              onClose={handleClose}
              onBusyChange={setDailyBusy}
              shared={sharedOf('dailyBars')}
            />
          </section>
        ) : null}

        {groups.minuteBars.length > 0 ? (
          <section style={partStyle} aria-label="1-minute bars">
            <h3 style={partHeadingStyle}>
              {importPartHeading('minuteBars', groups.minuteBars.length)}
              {partNote('minuteBars')}
            </h3>
            <IntradayImportPanel
              files={groups.minuteBars}
              kind={intradayKindOf('minuteBars')}
              onClose={handleClose}
              onRunningChange={setBarsBusy}
              shared={sharedOf('minuteBars')}
            />
          </section>
        ) : null}

        {groups.ticks.length > 0 ? (
          <section style={partStyle} aria-label="Ticks">
            <h3 style={partHeadingStyle}>
              {importPartHeading('ticks', groups.ticks.length)}
              {partNote('ticks')}
            </h3>
            <IntradayImportPanel
              files={groups.ticks}
              kind={intradayKindOf('ticks')}
              onClose={handleClose}
              onRunningChange={setTicksBusy}
              shared={sharedOf('ticks')}
            />
          </section>
        ) : null}

        {anythingToImport ? (
          <div style={runRowStyle}>
            <span style={{ color: 'var(--text-dim)', minWidth: 0 }} role="status">
              {runningPart !== null
                ? `Importing: ${importPartHeading(runningPart, groups[runningPart].length)}. The kinds run one after the other, daily bars first.`
                : runBlocker ?? 'Import stores every file of the list, one kind after the other, daily bars first.'}
            </span>
            <button
              type="button"
              style={primaryButtonStyle}
              disabled={!api || locked || runBlocker !== null}
              onClick={handleRun}
            >
              {importRunButtonLabel(groups, records)}
            </button>
          </div>
        ) : null}

        {reportRows.length > 0 ? (
          <section style={partStyle} aria-label="Import report">
            <h3 style={partHeadingStyle}>Report: {importReportSummary(reportRows)}</h3>
            <div style={{ overflowX: 'auto', overscrollBehavior: 'contain' }}>
              <table style={reportTableStyle}>
                <thead>
                  <tr>
                    <th style={reportHeadStyle}>File</th>
                    <th style={reportHeadStyle}>Read as</th>
                    <th style={reportHeadStyle}>Result</th>
                    <th style={reportHeadStyle}>What happened</th>
                  </tr>
                </thead>
                <tbody>
                  {reportRows.map((row) => (
                    <tr key={row.filePath}>
                      <td style={reportCellStyle} title={row.filePath}>{row.fileName}</td>
                      <td style={reportCellStyle}>{row.readAs}</td>
                      <td style={{ ...reportCellStyle, color: reportStatusColor(row.status) }}>
                        {importStatusLabel(row.status)}
                      </td>
                      <td style={reportCellStyle}>{row.result}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <span style={{ color: 'var(--text-dim)' }}>
              Each part above keeps its own full report with the rejected rows and their reasons.
            </span>
          </section>
        ) : null}

        {groups.dailyBars.length === 0 ? (
          <details style={partStyle}>
            <summary style={{ cursor: 'pointer' }}>Daily import history, undo and reviews</summary>
            <DailyImportPanel files={NO_FILES} onClose={handleClose} onBusyChange={setDailyBusy} historyOnly />
          </details>
        ) : null}
      </DialogShell>
    </FloatingWindow>
  );
}

const dialogBodyStyle: CSSProperties = {
  padding: 'var(--dialog-pad)',
  gap: 'var(--dialog-gap)',
  fontSize: 11,
};

const referenceBoxStyle: CSSProperties = {
  border: '1px solid var(--border2)',
  background: 'var(--bg3)',
  borderRadius: 4,
  padding: 10,
};

const pickRowStyle: CSSProperties = {
  border: '1px dashed var(--border2)',
  padding: 12,
  display: 'grid',
  gridTemplateColumns: 'minmax(0, 1fr) auto',
  alignItems: 'center',
  gap: 12,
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

const NO_FILES: string[] = [];

function reportStatusColor(status: ReturnType<typeof importReportRows>[number]['status']): string {
  if (status === 'imported') return 'var(--green-text)';
  if (status === 'failed') return 'var(--red-text)';
  return 'var(--text)';
}

const primaryButtonStyle: CSSProperties = {
  ...buttonStyle,
  border: '1px solid var(--accent)',
  minWidth: 110,
  fontWeight: 600,
};

const inputStyle: CSSProperties = {
  border: '1px solid var(--border2)',
  background: 'var(--control-bg)',
  color: 'var(--text)',
  borderRadius: 4,
  padding: '0 8px',
  height: 28,
  width: 220,
  maxWidth: '100%',
};

const exchangeFieldStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 6,
  alignItems: 'flex-start',
};

const runRowStyle: CSSProperties = {
  display: 'grid',
  gridTemplateColumns: 'minmax(0, 1fr) auto',
  alignItems: 'center',
  gap: 12,
  border: '1px solid var(--border2)',
  borderRadius: 4,
  padding: 12,
};

const reportTableStyle: CSSProperties = {
  width: '100%',
  borderCollapse: 'collapse',
  fontSize: 11,
};

const reportHeadStyle: CSSProperties = {
  textAlign: 'left',
  padding: '4px 8px',
  borderBottom: '1px solid var(--border2)',
  color: 'var(--text-dim)',
  fontWeight: 600,
  whiteSpace: 'nowrap',
};

const reportCellStyle: CSSProperties = {
  padding: '4px 8px',
  borderBottom: '1px solid var(--border)',
  verticalAlign: 'top',
};

const hintBoxStyle: CSSProperties = {
  border: '1px solid var(--border2)',
  borderRadius: 4,
  padding: 10,
  color: 'var(--text-dim)',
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

const partStyle: CSSProperties = {
  border: '1px solid var(--border2)',
  borderRadius: 4,
  padding: 12,
  display: 'flex',
  flexDirection: 'column',
  gap: 12,
  minWidth: 0,
};

const partHeadingStyle: CSSProperties = {
  margin: 0,
  fontSize: 12,
  fontWeight: 600,
};
