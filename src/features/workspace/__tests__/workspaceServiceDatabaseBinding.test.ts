import { afterEach, describe, expect, it, vi } from 'vitest';

describe('workspaceService database binding (AUD-E-02)', () => {
  afterEach(() => {
    vi.doUnmock('@/platform');
    vi.resetModules();
  });

  it('names the expected database on every workspace layout write', async () => {
    const setSetting = vi.fn(async () => ({ success: true }));
    vi.resetModules();
    vi.doMock('@/platform', () => ({
      getDesktopApi: () => null,
      requireDesktopApi: () => ({ setSetting }),
    }));
    const { writeWorkspaceLayoutSetting } = await import('@/features/workspace/workspaceService');

    await writeWorkspaceLayoutSetting('{"version":1}', 'E:/DB/One');

    expect(setSetting).toHaveBeenCalledWith({
      key: 'workspace.chartLayout.v1',
      value: '{"version":1}',
      expectedDatabasePath: 'E:/DB/One',
    });
  });
});