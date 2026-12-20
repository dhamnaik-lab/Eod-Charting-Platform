import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ImportFileInspection } from '@/platform';
import {
  clearIdleDailyImportProgress,
  ImportDataDialog,
  IMPORT_DATA_WINDOW_ID,
} from '../ImportDataDialog';
import { ImportDataFilesTable } from '../ImportDataFilesTable';
import {
  DailyImportPanel,
  ImportCsvDialog,
  shouldClearDailyImportProgressOnFilesChange,
} from '../ImportCsvDialog';
import { IntradayImportPanel } from '../ImportIntradayCsvDialog';

// The one import screen, phase N2: what the screen shows before a file is
// chosen, the list of picked files, the two import forms as its parts, and
// how the screen is reached.

const IDLE_PROGRESS = {
  running: false,
  progress: 0,
  message: '',
  error: null as string | null,
  result: null as unknown,
};

const state = vi.hoisted(() => ({
  importDialogFiles: [] as string[],
  importProgress: {
    running: false,
    progress: 0,
    message: '',
    error: null as string | null,
    result: null as unknown,
  },
  setImportProgress: vi.fn(),
}));

vi.mock('@/platform', () => ({ getDesktopApi: () => null }));
vi.mock('@/store/uiStore', () => ({ useUiStore: (select: (value: unknown) => unknown) => select({
  importDataDialog: { open: true, openRequestCount: 1 },
  closeImportDataDialog: vi.fn(),
  intradayImportDialog: { open: false, openRequestCount: 0 },
  closeIntradayImportDialog: vi.fn(),
  importDialog: { open: true, filePaths: state.importDialogFiles, openRequestCount: 1 },
  closeImportDialog: vi.fn(),
  openImportDialog: vi.fn(),
}) }));
vi.mock('@/store/chartStore', () => {
  const getChartState = () => ({
    refreshSnapshot: vi.fn(),
    loadInstrument: vi.fn(),
    importProgress: state.importProgress,
    setImportProgress: state.setImportProgress,
  });
  return {
    useChartStore: Object.assign(
      (select: (value: unknown) => unknown) => select(getChartState()),
      { getState: getChartState },
    ),
  };
});
vi.mock('@/store/windowStore', () => ({ useWindowStore: (select: (value: unknown) => unknown) => select({
  registerWindow: vi.fn(), openWindow: vi.fn(), focusWindow: vi.fn(), closeWindow: vi.fn(),
}) }));
vi.mock('@/components/FloatingWindow', () => ({
  FloatingWindow: ({ id, children }: { id: string; children: ReactNode }) =>
    createElement('div', { 'data-window': id }, children),
}));
vi.mock('@/components/common/useActionConfirmation', () => ({
  useActionConfirmation: () => ({ dialog: null, confirm: vi.fn() }),
}));
vi.mock('@/plugins/hostRuntime', () => ({
  pluginHost: { listRegisteredPanels: () => [], subscribe: () => () => undefined },
}));
vi.mock('@/features/app/appSettingsService', () => ({
  readExchangeChoices: async () => ({ exchanges: [], defaultExchange: '' }),
}));

const source = (path: string) => readFileSync(resolve(process.cwd(), path), 'utf8').replace(/\r\n/g, '\n');

const TICKS: ImportFileInspection = {
  filePath: 'C:\\data\\BTCUSD_2026-10-01.csv', fileSizeBytes: 1000, kind: 'ticks',
  reason: 'a time of day, a price and a size', columns: [], rowsRead: 64,
  readers: [
    { kind: 'dailyBars', fits: false, message: 'The header row names no column for: symbol.' },
    { kind: 'minuteBars', fits: false, message: 'The file cannot be read as 1-minute bars. It needs an open column.' },
    { kind: 'ticks', fits: true, message: 'A time of day, a price and a size.' },
  ],
  error: null,
};
const MIDNIGHT: ImportFileInspection = {
  filePath: '/data/daily_midnight.csv', fileSizeBytes: 500, kind: null,
  reason: 'daily rows with a midnight time', columns: [], rowsRead: 3,
  readers: [
    { kind: 'dailyBars', fits: false, message: 'The column "Timestamp" holds a date and the time 00:00:00.' },
    { kind: 'minuteBars', fits: false, message: 'Every row read has the time 00:00:00, one row for each symbol and date.' },
    { kind: 'ticks', fits: false, message: 'The file cannot be read as ticks. It needs a price column.' },
  ],
  error: null,
};
const MISSING: ImportFileInspection = {
  filePath: '/data/missing.csv', fileSizeBytes: null, kind: null, reason: 'the file cannot be read',
  columns: [], rowsRead: 0, readers: [], error: 'Cannot open the file: not found',
};

describe('the one import screen before a file is chosen', () => {
  const html = renderToStaticMarkup(createElement(ImportDataDialog));

  it('says what it reads and that a kind is shown before anything is stored', () => {
    expect(html).toContain(`data-window="${IMPORT_DATA_WINDOW_ID}"`);
    expect(html).toContain('Daily bars: one row per symbol and day');
    expect(html).toContain('1-minute bars: one bar a row');
    expect(html).toContain('Ticks: one trade a row');
    expect(html).toContain('Each one is shown with what it looks like before anything is stored');
    expect(html).toContain('No file chosen.');
  });

  it('shows no import form and no list until files are chosen', () => {
    expect(html).not.toContain('<table');
    expect(html).not.toContain('<section');
    // Phase N3: the exchange field and the report come with the files.
    expect(html).not.toContain('aria-label="Exchange the symbols are stored under"');
    expect(html).not.toContain('Report:');
    expect(html).not.toMatch(/>Import[^<]*<\/button>/);
    expect(html).toContain('>Choose Files...</button>');
    expect(html).toContain('>Close</button>');
  });

  it('names no market', () => {
    expect(html).not.toMatch(/\b(NSE|BSE|NASDAQ|NYSE|CME)\b/);
  });
});

describe('the list of picked files', () => {
  const render = (choices: Record<string, 'dailyBars' | 'minuteBars' | 'ticks' | 'leaveOut'>, disabled = false) =>
    renderToStaticMarkup(createElement(ImportDataFilesTable, {
      inspections: [TICKS, MIDNIGHT, MISSING], choices, disabled, onReadAs: vi.fn(),
    }));
  const row = (html: string, name: string) => {
    const rows = html.split('<tr>').filter((part) => part.includes(`>${name}</div>`));
    expect(rows).toHaveLength(1);
    return rows[0]!;
  };

  it('shows the kind, the reason and "Read as" for a file whose kind is told', () => {
    const ticks = row(render({}), 'BTCUSD_2026-10-01.csv');
    expect(ticks).toContain('<strong>Ticks</strong>');
    expect(ticks).toContain('A time of day, a price and a size.');
    expect(ticks).toContain('aria-label="Read BTCUSD_2026-10-01.csv as"');
    expect(ticks).toContain('<option value="ticks" selected="">Ticks</option>');
    expect(ticks).toContain('<option value="dailyBars">Daily bars</option>');
    expect(ticks).toContain('<option value="minuteBars">1-minute bars</option>');
    expect(ticks).toContain('<option value="leaveOut">Leave out</option>');
    // A file read as what it looks like needs no reader's words under it.
    expect(ticks).not.toContain('<li');
  });

  it('leaves a file out whose kind is not decided, and shows what each reader said', () => {
    const midnight = row(render({}), 'daily_midnight.csv');
    expect(midnight).toContain('<strong>Not decided</strong>');
    expect(midnight).toContain('Daily rows with a midnight time.');
    expect(midnight).toContain('<option value="leaveOut" selected="">Leave out</option>');
    expect(midnight).toContain('As daily bars: The column &quot;Timestamp&quot; holds a date and the time 00:00:00.');
    expect(midnight).toContain('As 1-minute bars: Every row read has the time 00:00:00');
    expect(midnight).toContain('As ticks: The file cannot be read as ticks.');
    expect(midnight).not.toMatch(/<select[^>]*disabled/);
  });

  it('shows the chosen reader\'s words when a file is read as another kind', () => {
    const ticks = row(render({ [TICKS.filePath]: 'minuteBars' }), 'BTCUSD_2026-10-01.csv');
    expect(ticks).toContain('<option value="minuteBars" selected="">1-minute bars</option>');
    expect(ticks).toContain('As 1-minute bars: The file cannot be read as 1-minute bars. It needs an open column.');
    expect(ticks).not.toContain('As daily bars');
  });

  it('cannot import a file that cannot be read', () => {
    const missing = row(render({ [MISSING.filePath]: 'ticks' }), 'missing.csv');
    expect(missing).toContain('<strong>Cannot be read</strong>');
    expect(missing).toContain('Cannot open the file: not found.');
    expect(missing).toMatch(/<select[^>]*disabled=""/);
    expect(missing).toContain('<option value="leaveOut" selected="">Leave out</option>');
  });

  it('locks every choice while an import runs', () => {
    const html = render({}, true);
    expect(html.match(/<select[^>]*disabled=""/g)).toHaveLength(3);
  });
});

describe('the parts under the screen\'s one exchange field and one Import button (phase N3)', () => {
  const shared = (exchange: string) => ({ exchange, runRequest: 0, onReadyChange: vi.fn(), onOutcome: vi.fn() });

  it('asks the daily part for no exchange and gives it no Import button', () => {
    const html = renderToStaticMarkup(createElement(DailyImportPanel, {
      files: ['C:\\data\\one.csv'], onClose: vi.fn(), shared: shared('CRYPTO'),
    }));
    expect(html).not.toContain('Select exchange...');
    expect(html).not.toMatch(/>Import[^<]*<\/button>/);
    expect(html).toContain('Target: CRYPTO | Files 1 |');
    // The daily questions that are the part's own stay.
    expect(html).toContain('Date Format');
    expect(html).toContain('On Duplicate');
  });

  it('asks the intraday part for no exchange and gives it no Import button', () => {
    const html = renderToStaticMarkup(createElement(IntradayImportPanel, {
      files: ['ticks.csv'], kind: 'ticks', onClose: vi.fn(), shared: shared('CRYPTO'),
    }));
    expect(html).not.toContain('placeholder="The name the symbols are stored under"');
    expect(html).not.toMatch(/>Import[^<]*<\/button>/);
    // The time zone is the part's own question and is still not guessed.
    expect(html).toContain('<option value="" disabled="" selected="">Choose the time zone...</option>');
    expect(html).toContain('Size decimals to keep');
  });

  it('tells the screen whether a part can be started', () => {
    // Static markup runs no effect, so the wiring is read from the source.
    for (const file of ['src/components/ImportCsvDialog.tsx', 'src/components/ImportIntradayCsvDialog.tsx']) {
      const text = source(file);
      expect(text).toContain('onReadyChange?.(notReadyReason === null, notReadyReason);');
      expect(text).toContain('if (!isShared || runRequest === seenRunRequest.current) return;');
    }
    const screen = source('src/components/ImportDataDialog.tsx');
    expect(screen).toContain('const queue = importPartsToRun(groups, records);');
    expect(screen).toContain('nextImportPart(queue, kind, importOutcomeComplete(files, outcome))');
    expect(screen).toContain('disabled={!api || locked || runBlocker !== null}');
    for (const kind of ['dailyBars', 'minuteBars', 'ticks']) {
      expect(screen).toContain(`shared={sharedOf('${kind}')}`);
    }
  });
});

describe('the daily import history without a daily file (phase N4)', () => {
  it('shows the history alone: no form, no footer, no Import button', () => {
    const html = renderToStaticMarkup(createElement(DailyImportPanel, {
      files: [], onClose: vi.fn(), historyOnly: true,
    }));
    expect(html).toContain('No daily import of this database can be undone now.');
    expect(html).not.toContain('Date Format');
    expect(html).not.toContain('Select exchange...');
    expect(html).not.toContain('Target:');
    expect(html).not.toMatch(/<button/);
  });

  it('is on the screen before a file is chosen, closed until it is opened', () => {
    const html = renderToStaticMarkup(createElement(ImportDataDialog));
    expect(html).toMatch(/<details[^>]*><summary[^>]*>Daily import history, undo and reviews<\/summary>/);
    expect(html).not.toMatch(/<details[^>]*open/);
    expect(html).toContain('An intraday import has no undo; a daily import can be undone from its history.');
    expect(html).not.toContain('The two older entries');
  });
});

describe('the import forms as parts of the screen', () => {
  it('shows the intraday form without a file picker and without a data type choice', () => {
    const html = renderToStaticMarkup(createElement(IntradayImportPanel, {
      files: ['C:\\data\\a.csv', 'C:\\data\\b.csv'], kind: 'bars', onClose: vi.fn(),
    }));
    expect(html).not.toContain('Choose Files...');
    expect(html).not.toContain('Work it out from the header row');
    expect(html).not.toContain('>Close</button>');
    expect(html).toContain('The preview below is of a.csv.');
    // The kind comes from the screen: a bar import asks about a stored minute.
    expect(html).toContain('A different bar for a stored minute');
    expect(html).toContain('Volume decimals to keep');
    expect(html).toMatch(/<button type="button"[^>]*disabled=""[^>]*>Import 1-Minute Bars \(2 Files\)<\/button>/);
    // The time zone and the exchange are still asked, and none is guessed.
    expect(html).toContain('<option value="" disabled="" selected="">Choose the time zone...</option>');
    expect(html).toMatch(/placeholder="The name the symbols are stored under"[^>]*value=""/);

    const ticks = renderToStaticMarkup(createElement(IntradayImportPanel, {
      files: ['ticks.csv'], kind: 'ticks', onClose: vi.fn(),
    }));
    expect(ticks).toContain('>Import Ticks</button>');
    expect(ticks).toContain('Size decimals to keep');
    expect(ticks).not.toContain('A different bar for a stored minute');
    expect(ticks).not.toContain('The preview below is of');
  });

  it('shows the daily form without a file picker, with the files the screen gives it', () => {
    const html = renderToStaticMarkup(createElement(DailyImportPanel, {
      files: ['C:\\data\\one.csv', 'C:\\data\\two.csv'], onClose: vi.fn(),
    }));
    expect(html).not.toContain('>Browse</button>');
    expect(html).not.toContain('Expected Format');
    expect(html).not.toContain('>Cancel</button>');
    expect(html).toContain('Files 2 |');
    expect(html).toContain('>Import Daily Bars</button>');
    // The daily questions are the dialog's own.
    expect(html).toContain('Select exchange...');
  });

  it('leaves the daily dialog itself as it was', () => {
    state.importDialogFiles = ['C:\\data\\one.csv'];
    const html = renderToStaticMarkup(createElement(ImportCsvDialog));
    state.importDialogFiles = [];
    expect(html).toContain('data-window="import-csv"');
    expect(html).toContain('Expected Format');
    expect(html).toContain('>Browse</button>');
    expect(html).toContain('1 files selected');
    expect(html).toContain('>Cancel</button>');
    expect(html).toContain('>Import</button>');
    expect(html).toContain('Files 1 |');
  });
});

describe('how the one import screen is reached', () => {
  it('is the only import entry of the File menu and the command palette (phase N4)', () => {
    expect(IMPORT_DATA_WINDOW_ID).toBe('import-data');
    const router = source('src/features/app/menuCommandRouter.ts');
    expect(router).toContain("command === 'menu:importData') ui.openImportDataDialog();");
    expect(router).toContain("command === 'menu:importCsv') ui.openImportDialog();");
    expect(router).toContain("command === 'menu:importIntradayCsv') ui.openIntradayImportDialog();");
    const palette = source('src/components/CommandPalette.tsx');
    expect(palette).toContain("name: 'Import Data...'");
    expect(palette).toContain('openImportDataDialog()');
    expect(palette).not.toContain('openImportDialog()');
    expect(palette).not.toContain('openIntradayImportDialog()');
    expect(palette.match(/name: 'Import [^']*'/g)).toEqual(["name: 'Import Data...'"]);
    const shell = source('src-tauri-shell/src/main.rs');
    expect(shell).toContain('.text(MENU_IMPORT_DATA, "Import Data")');
    expect(shell).not.toContain('.text(MENU_IMPORT_CSV');
    expect(shell).not.toContain('.text(MENU_IMPORT_INTRADAY_CSV');
    expect(shell.match(/\.text\(MENU_IMPORT_[A-Z_]+, "[^"]*"\)/g)).toEqual(['.text(MENU_IMPORT_DATA, "Import Data")']);
    // The texts of the app point to the one entry.
    expect(source('src/features/charts/chartIntradayBarsService.ts')).toContain('with File > Import Data.');
    expect(source('src/plugins/india-bhavcopy/components/NiftyHistoryReview.tsx')).not.toContain('Import CSV');
    expect(shell).toContain('MENU_IMPORT_DATA => emit_menu_command(app, "menu:importData", None)');
    expect(shell).toMatch(/const STATIC_MENU_IDS: &\[&str\] = &\[\n\s+MENU_IMPORT_DATA,/);
    expect(shell).toMatch(/\n\s+inspect_import_files,\n/);
    expect(source('src/RootApp.tsx')).toContain('<LazyImportDataDialog />');
  });

  it('reaches the desktop only through the platform layer, and stores nothing itself', () => {
    for (const path of [
      'src/components/ImportDataDialog.tsx',
      'src/components/ImportDataFilesTable.tsx',
      'src/features/importData/importData.ts',
    ]) {
      const text = source(path);
      expect(text).not.toContain('@tauri-apps');
      // The screen runs the two imports that exist; it calls no import command of its own.
      expect(text).not.toMatch(/\.importCsv\(|\.importIntradayCsv\(/);
    }
    const screen = source('src/components/ImportDataDialog.tsx');
    expect(screen).toContain("from '@/platform'");
    expect(screen).toContain('api.inspectImportFiles({ version: 1, filePaths: picked })');
  });
});

describe('clearing stale daily import progress on file change', () => {
  afterEach(() => {
    state.importProgress = { ...IDLE_PROGRESS };
    state.setImportProgress = vi.fn();
  });

  it('clears stale idle progress in handlePickFiles helper and refuses while running', () => {
    state.importProgress = {
      running: false,
      progress: 100,
      message: 'Previous import failed',
      error: 'Previous import failed',
      result: null,
    };

    expect(clearIdleDailyImportProgress(false)).toBe(true);
    expect(state.setImportProgress).toHaveBeenCalledTimes(1);
    expect(state.setImportProgress).toHaveBeenCalledWith({
      progress: 0,
      message: '',
      error: null,
      result: null,
    });

    state.setImportProgress.mockClear();
    expect(clearIdleDailyImportProgress(true)).toBe(false);
    expect(state.setImportProgress).not.toHaveBeenCalled();

    state.importProgress = { ...state.importProgress, running: true };
    expect(clearIdleDailyImportProgress(false)).toBe(false);
    expect(state.setImportProgress).not.toHaveBeenCalled();
  });

  it('decides whether DailyImport should clear progress on file change', () => {
    expect(
      shouldClearDailyImportProgressOnFilesChange({
        previousFilesKey: 'C:\\data\\a.csv',
        nextFilesKey: 'C:\\data\\b.csv',
        historyOnly: false,
        running: false,
      }),
    ).toBe(true);
    expect(
      shouldClearDailyImportProgressOnFilesChange({
        previousFilesKey: 'C:\\data\\a.csv',
        nextFilesKey: 'C:\\data\\a.csv',
        historyOnly: false,
        running: false,
      }),
    ).toBe(false);
    expect(
      shouldClearDailyImportProgressOnFilesChange({
        previousFilesKey: 'C:\\data\\a.csv',
        nextFilesKey: 'C:\\data\\b.csv',
        historyOnly: false,
        running: true,
      }),
    ).toBe(false);
    expect(
      shouldClearDailyImportProgressOnFilesChange({
        previousFilesKey: 'C:\\data\\a.csv',
        nextFilesKey: 'C:\\data\\b.csv',
        historyOnly: true,
        running: false,
      }),
    ).toBe(false);
  });

  it('wires both ImportDataDialog handlePickFiles and DailyImport file-change effect', () => {
    const screen = source('src/components/ImportDataDialog.tsx');
    const recordsIndex = screen.indexOf('setRecords({});');
    const clearIndex = screen.indexOf('clearIdleDailyImportProgress(dailyImportRunning);');
    expect(recordsIndex).toBeGreaterThan(-1);
    expect(clearIndex).toBeGreaterThan(recordsIndex);

    const daily = source('src/components/ImportCsvDialog.tsx');
    expect(daily).toContain('const filesKey = importFilesKey(filePaths);');
    expect(daily).toContain('const previousFilesKeyRef = useRef(filesKey);');
    const refUpdateIndex = daily.indexOf('previousFilesKeyRef.current = filesKey;');
    const guardIndex = daily.indexOf('shouldClearDailyImportProgressOnFilesChange({');
    expect(refUpdateIndex).toBeGreaterThan(-1);
    expect(guardIndex).toBeGreaterThan(refUpdateIndex);
    expect(daily).toContain('setImportProgress({ progress: 0, message: \'\', error: null, result: null });');
  });

  it('shows Import Error when error is set and omits it once cleared', () => {
    state.importProgress = {
      running: false,
      progress: 0,
      message: 'Bad header row',
      error: 'Bad header row',
      result: null,
    };
    const withError = renderToStaticMarkup(createElement(DailyImportPanel, {
      files: ['C:\\data\\one.csv'], onClose: vi.fn(),
    }));
    expect(withError).toContain('Import Error');
    expect(withError).toContain('Bad header row');

    state.importProgress = { ...IDLE_PROGRESS };
    const cleared = renderToStaticMarkup(createElement(DailyImportPanel, {
      files: ['C:\\data\\two.csv'], onClose: vi.fn(),
    }));
    expect(cleared).not.toContain('Import Error');
    expect(cleared).not.toContain('Bad header row');
  });
});
