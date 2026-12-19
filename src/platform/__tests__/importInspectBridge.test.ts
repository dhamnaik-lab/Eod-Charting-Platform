import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ImportInspectInput, ImportInspectResult } from '../types';

// One import screen, phase N1: the renderer side of `inspect_import_files`.

const mock = vi.hoisted(() => ({ invoke: vi.fn(), listen: vi.fn() }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: mock.invoke }));
vi.mock('@tauri-apps/api/event', () => ({ listen: mock.listen }));
afterEach(() => { vi.unstubAllGlobals(); vi.resetAllMocks(); vi.resetModules(); });

async function api() {
  vi.stubGlobal('window', { __TAURI_INTERNALS__: {} });
  return (await import('../tauriDesktop')).getTauriDesktopApi()!;
}

const RESULT: ImportInspectResult = {
  version: 1,
  rowLimit: 64,
  files: [
    {
      filePath: 'ticks.csv', fileSizeBytes: 48, kind: 'ticks', reason: 'a time of day, a price and a size',
      columns: [{ field: 'price', header: 'price' }], rowsRead: 1,
      readers: [
        { kind: 'dailyBars', fits: false, message: 'The header row names no column for: symbol.' },
        { kind: 'minuteBars', fits: false, message: 'The file cannot be read as 1-minute bars.' },
        { kind: 'ticks', fits: true, message: 'A time of day, a price and a size.' },
      ],
      error: null,
    },
    {
      filePath: 'missing.csv', fileSizeBytes: null, kind: null, reason: 'the file cannot be read',
      columns: [], rowsRead: 0, readers: [], error: 'Cannot open the file: not found',
    },
  ],
};

describe('one import screen: the bridge of the file inspection', () => {
  it('sends only the fields of the contract and returns the result as it is', async () => {
    mock.invoke.mockResolvedValue(RESULT);
    const filePaths = ['ticks.csv', 'missing.csv'];
    const input = { version: 1, filePaths, exchange: 'XCH' } as ImportInspectInput;
    await expect((await api()).inspectImportFiles(input)).resolves.toEqual(RESULT);
    expect(mock.invoke).toHaveBeenCalledExactlyOnceWith('inspect_import_files', {
      input: { version: 1, filePaths: ['ticks.csv', 'missing.csv'] },
    });
    // The list that is sent is a copy: the caller's list is not handed on.
    expect(mock.invoke.mock.calls[0]?.[1].input.filePaths).not.toBe(filePaths);
  });

  it('passes a refusal of the backend on as it is', async () => {
    mock.invoke.mockRejectedValue('Unsupported import inspection version 2; this build reads version 1.');
    await expect((await api()).inspectImportFiles({ version: 1, filePaths: [] }))
      .rejects.toBe('Unsupported import inspection version 2; this build reads version 1.');
  });
});
