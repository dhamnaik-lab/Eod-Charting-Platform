import { afterEach, describe, expect, it, vi } from 'vitest';
import type { IntradayCsvImportInput, IntradayCsvImportProgress, IntradayCsvPreviewInput } from '../types';

// IEOD-01 import dialog: the renderer side of `preview_intraday_csv`,
// `import_intraday_csv`, `cancel_intraday_csv_import` and the progress event.

const mock = vi.hoisted(() => ({ invoke: vi.fn(), listen: vi.fn(), unlisten: vi.fn() }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: mock.invoke }));
vi.mock('@tauri-apps/api/event', () => ({ listen: mock.listen }));
afterEach(() => { vi.unstubAllGlobals(); vi.resetAllMocks(); vi.resetModules(); });

async function api() {
  vi.stubGlobal('window', { __TAURI_INTERNALS__: {} });
  return (await import('../tauriDesktop')).getTauriDesktopApi()!;
}

describe('IEOD-01 intraday import bridge', () => {
  it('sends the preview only the fields of the contract', async () => {
    mock.invoke.mockResolvedValue({ version: 1, kind: 'ticks', rows: [] });
    const input = {
      version: 1, kind: 'auto', filePath: 'ticks.csv', fileUtcOffsetMinutes: 330, sizeDecimals: 3,
      exchange: 'XCH', extra: true,
    } as IntradayCsvPreviewInput;
    await expect((await api()).previewIntradayCsv(input)).resolves.toEqual({ version: 1, kind: 'ticks', rows: [] });
    // The backend refuses a field it does not know, and a symbol is sent only when typed.
    expect(mock.invoke).toHaveBeenCalledExactlyOnceWith('preview_intraday_csv', {
      input: { version: 1, kind: 'auto', filePath: 'ticks.csv', fileUtcOffsetMinutes: 330, sizeDecimals: 3 },
    });
    mock.invoke.mockClear();
    await (await api()).previewIntradayCsv({ ...input, symbol: 'ABC' });
    expect(mock.invoke.mock.calls[0]?.[1]).toEqual({
      input: {
        version: 1, kind: 'auto', filePath: 'ticks.csv', fileUtcOffsetMinutes: 330, sizeDecimals: 3, symbol: 'ABC',
      },
    });
  });

  it('sends a tick import without the bar options, and a bar import with them', async () => {
    mock.invoke.mockResolvedValue({ version: 1, status: 'imported', message: null, report: null });
    const ticks: IntradayCsvImportInput = {
      version: 1, kind: 'ticks', filePath: 'ticks.csv', exchange: 'XCH', fileUtcOffsetMinutes: 0, sizeDecimals: 0,
    };
    const desktop = await api();
    await desktop.importIntradayCsv(ticks);
    expect(mock.invoke).toHaveBeenLastCalledWith('import_intraday_csv', { input: ticks });
    const bars: IntradayCsvImportInput = {
      version: 1, kind: 'bars', filePath: 'bars.csv', exchange: 'XCH', symbol: 'ABC',
      fileUtcOffsetMinutes: 330, sizeDecimals: 0, sameTime: 'skip', sparseMinutesConfirmed: true,
    };
    await desktop.importIntradayCsv(bars);
    expect(mock.invoke).toHaveBeenLastCalledWith('import_intraday_csv', { input: bars });
  });

  it('passes a refusal of the backend on as it is', async () => {
    mock.invoke.mockRejectedValue('Another intraday import is running. Wait for it to finish, or cancel it.');
    await expect((await api()).importIntradayCsv({
      version: 1, kind: 'ticks', filePath: 'ticks.csv', exchange: 'XCH', fileUtcOffsetMinutes: 0, sizeDecimals: 0,
    })).rejects.toBe('Another intraday import is running. Wait for it to finish, or cancel it.');
  });

  it('asks the running import to stop, with no input', async () => {
    mock.invoke.mockResolvedValue({ cancelled: true });
    await expect((await api()).cancelIntradayCsvImport()).resolves.toEqual({ cancelled: true });
    expect(mock.invoke).toHaveBeenCalledExactlyOnceWith('cancel_intraday_csv_import', undefined);
  });

  it('does not treat an intraday import as a change to end-of-day prices', async () => {
    const source = await import('node:fs').then(({ readFileSync }) =>
      readFileSync(new URL('../tauriDesktop.ts', import.meta.url), 'utf8'));
    const mutating = /const MUTATING_EOD_COMMANDS = new Set\(\[(.*?)\]\)/s.exec(source)?.[1] ?? '';
    expect(mutating).toContain('"import_csv"');
    expect(mutating).not.toContain('intraday');
  });

  it('hands progress events to the listener and stops when unsubscribed', async () => {
    let emit!: (event: unknown) => void;
    mock.listen.mockImplementation(async (name: string, callback: (event: unknown) => void) => {
      expect(name).toBe('intraday-import:progress');
      emit = callback;
      return mock.unlisten;
    });
    const callback = vi.fn();
    const unsubscribe = (await api()).onIntradayImportProgress(callback);
    await vi.waitFor(() => expect(mock.listen).toHaveBeenCalledOnce());
    await Promise.resolve();
    const progress: IntradayCsvImportProgress = {
      kind: 'ticks', phase: 'reading', rowsRead: 65_536, bytesRead: 10, bytesTotal: 100,
      partitionsDone: 0, partitionsTotal: 0,
    };
    emit({ payload: progress });
    expect(callback).toHaveBeenCalledExactlyOnceWith(progress);
    unsubscribe();
    expect(mock.unlisten).toHaveBeenCalledOnce();
  });

  it('removes a listener that was unsubscribed before it was ready', async () => {
    let ready!: (unlisten: () => void) => void;
    mock.listen.mockImplementation(() => new Promise((resolve) => { ready = resolve; }));
    const unsubscribe = (await api()).onIntradayImportProgress(vi.fn());
    await vi.waitFor(() => expect(mock.listen).toHaveBeenCalledOnce());
    unsubscribe();
    ready(mock.unlisten);
    await vi.waitFor(() => expect(mock.unlisten).toHaveBeenCalledOnce());
  });
});
