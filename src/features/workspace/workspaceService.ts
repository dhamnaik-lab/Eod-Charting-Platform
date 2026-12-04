import { getDesktopApi, requireDesktopApi } from '@/platform';
import { WORKSPACE_SETTING_KEY } from '@/platform/workspaceSettingKey';

// Preserve the existing workspaceService export for its callers.
export { WORKSPACE_SETTING_KEY } from '@/platform/workspaceSettingKey';

export async function readWorkspaceLayoutSetting(): Promise<string | null> {
  const api = getDesktopApi();
  if (!api) {
    return null;
  }

  return api.getSetting(WORKSPACE_SETTING_KEY);
}

export const WORKSPACE_BACKUP_SETTING_KEY = `${WORKSPACE_SETTING_KEY}.backup`;

/** Keeps the raw text of a layout that could not be fully read. */
export async function backupWorkspaceLayoutSetting(rawValue: string): Promise<void> {
  await requireDesktopApi().setSetting({
    key: WORKSPACE_BACKUP_SETTING_KEY,
    value: rawValue,
  });
}

/** The backend refuses the write when the open database is not `expectedDatabasePath` (AUD-E-02). */
export async function writeWorkspaceLayoutSetting(value: string, expectedDatabasePath: string): Promise<void> {
  await requireDesktopApi().setSetting({
    key: WORKSPACE_SETTING_KEY,
    value,
    expectedDatabasePath,
  });
}
