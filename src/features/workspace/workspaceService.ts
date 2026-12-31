import { getDesktopApi, requireDesktopApi } from '@/platform';
import { storedWorkspaceHasChartGroups } from '@/features/workspace/chartGroups';
import { SYMBOL_DRAWINGS_SETTING_KEY, WORKSPACE_BEFORE_GROUPS_SETTING_KEY, WORKSPACE_SETTING_KEY } from '@/platform/workspaceSettingKey';

// Preserve the existing workspaceService export for its callers.
export { WORKSPACE_BEFORE_GROUPS_SETTING_KEY, WORKSPACE_SETTING_KEY } from '@/platform/workspaceSettingKey';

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

export async function readSymbolDrawingsSetting(): Promise<string | null> {
  return (await getDesktopApi()?.getSetting(SYMBOL_DRAWINGS_SETTING_KEY)) ?? null;
}

/** As with the layout, the backend refuses the write when another database is open. */
export async function writeSymbolDrawingsSetting(value: string, expectedDatabasePath: string): Promise<void> {
  await requireDesktopApi().setSetting({ key: SYMBOL_DRAWINGS_SETTING_KEY, value, expectedDatabasePath });
}

/**
 * UX-25: before the first save with chart groups, keeps the stored workspace as it is under its
 * own key. Done whenever the stored text has no groups; a text with groups is left alone.
 * The backend refuses the copy when the open database is not `expectedDatabasePath`, so it cannot
 * land in another database. It throws when the copy cannot be written; the caller must then not
 * save the new form. Returns true when a copy was written.
 */
export async function keepWorkspaceLayoutFromBeforeGroups(expectedDatabasePath: string): Promise<boolean> {
  const api = requireDesktopApi();
  const stored = await api.getSetting(WORKSPACE_SETTING_KEY);
  // A database without a stored workspace has nothing to keep.
  if (!stored || storedWorkspaceHasChartGroups(stored)) return false;
  await api.setSetting({
    key: WORKSPACE_BEFORE_GROUPS_SETTING_KEY,
    value: stored,
    expectedDatabasePath,
  });
  return true;
}

export interface WorkspaceLayoutWriter {
  /** Saves the workspace text for the database whose workspace was restored last. */
  write: (value: string, expectedDatabasePath: string) => Promise<void>;
  /** A workspace was restored: the stored layout is checked again at the next save. */
  workspaceRestored: () => void;
}

/**
 * UX-25: the writer of the workspace saves. Before the first save after a restore it checks the
 * stored text once, and copies it when it has no chart groups. Only then is the new text written.
 * A copy that fails stops the save, and the check is made again at the next try.
 */
export function createWorkspaceLayoutWriter(
  keepLayoutFromBeforeGroups: (expectedDatabasePath: string) => Promise<unknown> = keepWorkspaceLayoutFromBeforeGroups,
  writeLayout: (value: string, expectedDatabasePath: string) => Promise<void> = writeWorkspaceLayoutSetting,
): WorkspaceLayoutWriter {
  let checkedDatabasePath: string | null = null;
  return {
    write: async (value, expectedDatabasePath) => {
      if (checkedDatabasePath !== expectedDatabasePath) {
        await keepLayoutFromBeforeGroups(expectedDatabasePath);
        checkedDatabasePath = expectedDatabasePath;
      }
      await writeLayout(value, expectedDatabasePath);
    },
    workspaceRestored: () => {
      checkedDatabasePath = null;
    },
  };
}
