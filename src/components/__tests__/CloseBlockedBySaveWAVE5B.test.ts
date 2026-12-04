import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const shellMock = vi.hoisted(() => ({ api: null as null | { confirmAppClose?: (mode: string) => Promise<{ success: boolean }> } }));

vi.mock('@/platform/shell', () => ({
  getDesktopShellApi: () => shellMock.api,
}));

import { requestAppClose } from '@/components/CloseBlockedBySaveDialog';
import { registerMenuCommandRouter, type MenuRouterChartHandle } from '@/features/app/menuCommandRouter';
import { getUiStoreState } from '@/store/uiStore';
import type { DesktopShellApi } from '@/platform/types';

const root = resolve(__dirname, '../../..');

describe('AUD-H-03 close while prices are being saved', () => {
  beforeEach(() => {
    shellMock.api = null;
    getUiStoreState().closeCloseBlockedBySaveDialog();
  });

  it('opens the close dialog when the shell defers a close', () => {
    let route: ((command: string, payload?: unknown) => void) | null = null;
    const shell = {
      onMenuCommand: (callback: (command: string, payload?: unknown) => void) => {
        route = callback;
        return () => undefined;
      },
    } as unknown as DesktopShellApi;
    registerMenuCommandRouter(shell, () => ({}) as MenuRouterChartHandle);
    expect(getUiStoreState().closeBlockedBySaveDialogOpen).toBe(false);
    route!('menu:closeBlockedBySave');
    expect(getUiStoreState().closeBlockedBySaveDialogOpen).toBe(true);
    getUiStoreState().closeCloseBlockedBySaveDialog();
    expect(getUiStoreState().closeBlockedBySaveDialogOpen).toBe(false);
  });

  it('sends the chosen close mode to the desktop shell', async () => {
    const confirmAppClose = vi.fn().mockResolvedValue({ success: true });
    shellMock.api = { confirmAppClose };
    await requestAppClose('whenDone');
    await requestAppClose('now');
    expect(confirmAppClose.mock.calls).toEqual([['whenDone'], ['now']]);
  });

  it('fails clearly without the desktop close control', async () => {
    await expect(requestAppClose('now')).rejects.toThrow('Desktop close control is unavailable.');
  });

  it('keeps the shell bridge, store and root wiring in place', () => {
    const shell = readFileSync(resolve(root, 'src/platform/shell.ts'), 'utf8');
    const app = readFileSync(resolve(root, 'src/RootApp.tsx'), 'utf8');
    const main = readFileSync(resolve(root, 'src-tauri-shell/src/main.rs'), 'utf8');
    expect(shell).toContain("invoke<{ success: boolean }>('confirm_app_close', { mode })");
    expect(app).toContain('<CloseBlockedBySaveDialog onClose={closeCloseBlockedBySaveDialog} />');
    const dialog = readFileSync(resolve(root, 'src/components/CloseBlockedBySaveDialog.tsx'), 'utf8');
    // Every choice is a framed button (owner report, 4 December 2026).
    expect(dialog.match(/<button type="button" style=\{/g)).toHaveLength(3);
    expect(dialog).toContain("border: '1px solid var(--border)'");
    expect(main).toContain('emit_menu_command(window.app_handle(), "menu:closeBlockedBySave", None);');
    expect(main).toContain('"now" =>');
    expect(main).toContain('"whenDone" =>');
  });
});
