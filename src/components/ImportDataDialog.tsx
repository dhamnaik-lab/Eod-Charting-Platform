// The one import screen, File > Import Data (phase N2).
//
// Design: docs/plans/2026-12-19_IST_ONE_IMPORT_SCREEN_DESIGN.md.
//
// The user picks files. The app says what each file looks like (daily bars,
// 1-minute bars or ticks) and why, and the user may read a file as something
// else or leave it out. Below the list, each kind in the pick has the form of
// the import that exists for it: the daily import and the intraday import,
// with their own questions, previews, rules and reports. Nothing is stored
// before the user has seen what a file is read as and has pressed that
// part's Import button. No market is built in.

import { useCallback, useEffect, useMemo, useState, type CSSProperties } from 'react';
import { getDesktopApi, type ImportFileInspection, type ImportFileKind } from '@/platform';
import {
  groupImportFiles,
  IMPORT_KINDS,
  importGroupsSummary,
  importPartHeading,
  intradayKindOf,
  type ReadAs,
  type ReadAsChoices,
} from '@/features/importData/importData';
import { useChartStore } from '@/store/chartStore';
import { useUiStore } from '@/store/uiStore';
import { useWindowStore } from '@/store/windowStore';
import { FloatingWindow } from '@/components/FloatingWindow';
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

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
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

  const api = getDesktopApi();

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
  const cannotClose = busy.dailyBars || busy.minuteBars || busy.ticks;
  // What the files are read as does not change under a running import.
  const locked = cannotClose || dailyImportRunning || inspect.status === 'inspecting';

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
        dailyBars: current.dailyBars && groups.dailyBars.length > 0,
        minuteBars: current.minuteBars && groups.minuteBars.length > 0,
        ticks: current.ticks && groups.ticks.length > 0,
      };
      return IMPORT_KINDS.every((kind) => next[kind] === current[kind]) ? current : next;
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
  const nothingToImport =
    inspections.length > 0 &&
    groups.dailyBars.length + groups.minuteBars.length + groups.ticks.length === 0;

  return (
    <FloatingWindow id={IMPORT_DATA_WINDOW_ID} onClose={handleClose}>
      <div style={dialogBodyStyle}>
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

        {groups.dailyBars.length > 0 ? (
          <section style={partStyle} aria-label="Daily bars">
            <h3 style={partHeadingStyle}>{importPartHeading('dailyBars', groups.dailyBars.length)}</h3>
            <DailyImportPanel files={groups.dailyBars} onClose={handleClose} onBusyChange={setDailyBusy} />
          </section>
        ) : null}

        {groups.minuteBars.length > 0 ? (
          <section style={partStyle} aria-label="1-minute bars">
            <h3 style={partHeadingStyle}>{importPartHeading('minuteBars', groups.minuteBars.length)}</h3>
            <IntradayImportPanel
              files={groups.minuteBars}
              kind={intradayKindOf('minuteBars')}
              onClose={handleClose}
              onRunningChange={setBarsBusy}
            />
          </section>
        ) : null}

        {groups.ticks.length > 0 ? (
          <section style={partStyle} aria-label="Ticks">
            <h3 style={partHeadingStyle}>{importPartHeading('ticks', groups.ticks.length)}</h3>
            <IntradayImportPanel
              files={groups.ticks}
              kind={intradayKindOf('ticks')}
              onClose={handleClose}
              onRunningChange={setTicksBusy}
            />
          </section>
        ) : null}

        <div style={footerStyle}>
          <span style={{ color: 'var(--text-dim)', fontSize: 11 }}>
            Each kind is imported with its own button. The two older entries of the File menu open the same imports.
          </span>
          <button type="button" style={buttonStyle} disabled={cannotClose} onClick={handleClose}>
            Close
          </button>
        </div>
      </div>
    </FloatingWindow>
  );
}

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

const footerStyle: CSSProperties = {
  display: 'flex',
  justifyContent: 'space-between',
  alignItems: 'center',
  gap: 12,
  padding: '12px 0 0',
  borderTop: '1px solid var(--border)',
};
