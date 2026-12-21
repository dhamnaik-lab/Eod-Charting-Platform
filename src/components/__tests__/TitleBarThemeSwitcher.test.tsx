import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const settingsMock = vi.hoisted(() => ({
  readAppSettings: vi.fn(),
  writeAppSettings: vi.fn(),
  subscribeAppSettingsChanges: vi.fn(() => () => undefined),
}));
const themeMock = vi.hoisted(() => ({ applyAppTheme: vi.fn() }));

vi.mock('@/features/app/appSettingsService', () => settingsMock);
vi.mock('@/features/app/themeService', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/features/app/themeService')>()),
  applyAppTheme: themeMock.applyAppTheme,
}));

import {
  TitleBarThemeSwitcher,
  applyAndPersistThemeSelection,
} from '@/components/TitleBarThemeSwitcher';

describe('TitleBarThemeSwitcher', () => {
  beforeEach(() => {
    settingsMock.readAppSettings.mockReset();
    settingsMock.writeAppSettings.mockReset();
    themeMock.applyAppTheme.mockReset();
  });

  it('renders a closed, accessible theme button', () => {
    const markup = renderToStaticMarkup(<TitleBarThemeSwitcher />);
    expect(markup).toContain('data-testid="titlebar-theme-switcher"');
    expect(markup).toContain('aria-haspopup="menu"');
    expect(markup).toContain('aria-expanded="false"');
    expect(markup).not.toContain('role="menu"');
  });

  it('sits outside the drag region, just before the window controls', () => {
    const source = readFileSync(resolve(process.cwd(), 'src/components/AppTitleBar.tsx'), 'utf8');
    const switcher = source.indexOf('<TitleBarThemeSwitcher />');
    expect(switcher).toBeGreaterThan(source.indexOf('className="app-titlebar-drag"'));
    expect(switcher).toBeLessThan(source.indexOf('className="app-titlebar-controls"'));
  });

  it('applies immediately and persists only the theme of the latest settings', async () => {
    const latest = { theme: 'midnight-slate-pro', defaultExchange: 'NSE', chartColorsCustomized: true };
    settingsMock.readAppSettings.mockResolvedValue(latest);
    settingsMock.writeAppSettings.mockResolvedValue(undefined);
    const setCurrentTheme = vi.fn();

    await applyAndPersistThemeSelection('classic-light', setCurrentTheme);

    expect(setCurrentTheme).toHaveBeenCalledWith('classic-light');
    expect(themeMock.applyAppTheme).toHaveBeenCalledWith('classic-light');
    expect(settingsMock.writeAppSettings).toHaveBeenCalledWith({ ...latest, theme: 'classic-light' });
  });

  it('keeps the system selection and stays session-only when persistence is unavailable', async () => {
    settingsMock.readAppSettings.mockRejectedValue(new Error('desktop API unavailable'));
    const setCurrentTheme = vi.fn();

    await expect(applyAndPersistThemeSelection('system', setCurrentTheme)).resolves.toBe('system');

    expect(themeMock.applyAppTheme).toHaveBeenCalledWith('system');
    expect(setCurrentTheme).toHaveBeenCalledTimes(1);
    expect(settingsMock.writeAppSettings).not.toHaveBeenCalled();
  });
});
