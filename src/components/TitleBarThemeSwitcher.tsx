import { useCallback, useEffect, useRef, useState } from 'react';
import paletteData from '@/features/app/themePalettes.json';
import {
  APP_THEME_OPTIONS,
  SYSTEM_THEME_ID,
  applyAppTheme,
  normalizeAppThemeSelection,
  resolveAppTheme,
  type AppThemeId,
  type AppThemeSelectionId,
} from '@/features/app/themeService';
import {
  readAppSettings,
  subscribeAppSettingsChanges,
  writeAppSettings,
} from '@/features/app/appSettingsService';
import { useUiStore } from '@/store/uiStore';
import { moveRovingFocus } from '@/features/app/rovingFocus';

type PaletteTheme = { mode: string; css: Record<string, string> };
const palettes = paletteData.themes as unknown as Record<AppThemeId, PaletteTheme>;

const DARK_THEMES = APP_THEME_OPTIONS.filter((option) => palettes[option.id]?.mode !== 'light');
const LIGHT_THEMES = APP_THEME_OPTIONS.filter((option) => palettes[option.id]?.mode === 'light');

/** Applies a theme immediately, then persists only the theme field of the latest settings. */
export async function applyAndPersistThemeSelection(
  next: AppThemeSelectionId,
  setCurrentTheme: (theme: AppThemeId) => void,
): Promise<AppThemeSelectionId> {
  const normalized = normalizeAppThemeSelection(next);
  setCurrentTheme(resolveAppTheme(normalized));
  applyAppTheme(normalized);
  try {
    // Re-read so only the theme changes; the broadcast keeps RootApp and Settings in sync.
    const latest = await readAppSettings();
    if (latest.theme !== normalized) {
      await writeAppSettings({ ...latest, theme: normalized });
    }
  } catch {
    // Outside the desktop shell the change stays session-only.
  }
  return normalized;
}

export function TitleBarThemeSwitcher() {
  const setCurrentTheme = useUiStore((state) => state.setCurrentTheme);
  const currentTheme = useUiStore((state) => state.currentTheme);
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const [selection, setSelection] = useState<AppThemeSelectionId | null>(null);
  const [customColors, setCustomColors] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let cancelled = false;
    void readAppSettings()
      .then((settings) => {
        if (!cancelled) {
          setSelection(settings.theme);
          setCustomColors(settings.chartColorsCustomized === true);
        }
      })
      .catch(() => undefined);
    const unsubscribe = subscribeAppSettingsChanges((settings) => {
      setSelection(settings.theme);
      setCustomColors(settings.chartColorsCustomized === true);
    });
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, []);

  useEffect(() => {
    if (!open) {
      return;
    }
    const handlePointerDown = (event: MouseEvent) => {
      const target = event.target;
      if (target instanceof Node && rootRef.current?.contains(target)) {
        return;
      }
      setOpen(false);
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    const handleBlur = () => setOpen(false);
    window.addEventListener('mousedown', handlePointerDown, true);
    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('blur', handleBlur);
    return () => {
      window.removeEventListener('mousedown', handlePointerDown, true);
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('blur', handleBlur);
    };
  }, [open]);

  const activeSelection: AppThemeSelectionId = selection ?? currentTheme;

  const chooseTheme = useCallback(
    async (next: AppThemeSelectionId) => {
      setOpen(false);
      setSelection(normalizeAppThemeSelection(next));
      await applyAndPersistThemeSelection(next, setCurrentTheme);
    },
    [setCurrentTheme],
  );

  const renderOption = (id: AppThemeSelectionId, label: string, swatch?: PaletteTheme) => {
    const checked = activeSelection === id;
    return (
      <button
        key={id}
        type="button"
        role="menuitemradio"
        aria-checked={checked}
        className="app-menu-item"
        data-testid={`theme-option-${id}`}
        onClick={() => void chooseTheme(id)}
      >
        <span className="app-menu-check" aria-hidden="true">
          {checked ? '✓' : ''}
        </span>
        {swatch ? (
          <span
            className="app-theme-swatch"
            aria-hidden="true"
            style={{ background: swatch.css['--bg'], borderColor: swatch.css['--accent'] }}
          >
            <span style={{ background: swatch.css['--accent'] }} />
          </span>
        ) : (
          <span className="app-theme-swatch app-theme-swatch-system" aria-hidden="true" />
        )}
        <span className="app-menu-label">{label}</span>
      </button>
    );
  };

  return (
    <div ref={rootRef} className="app-titlebar-theme">
      <button
        ref={triggerRef}
        type="button"
        className="app-titlebar-control-btn app-titlebar-theme-btn"
        data-testid="titlebar-theme-switcher"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label="Change theme"
        title="Theme"
        onClick={() => setOpen((value) => !value)}
      >
        <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <path
            d="M8 1.5a6.5 6.5 0 1 0 0 13c.9 0 1.4-.6 1.4-1.3 0-.4-.2-.7-.4-1-.2-.3-.4-.6-.4-1 0-.7.6-1.3 1.3-1.3h1.6a3 3 0 0 0 3-3C14.5 3.9 11.6 1.5 8 1.5Z"
            stroke="currentColor"
            strokeWidth="1.2"
          />
          <circle cx="4.6" cy="7.4" r="1" fill="currentColor" />
          <circle cx="6.6" cy="4.6" r="1" fill="currentColor" />
          <circle cx="10" cy="4.6" r="1" fill="var(--accent)" />
        </svg>
      </button>
      {open ? (
        <div
          className="app-menu-dropdown app-theme-dropdown"
          role="menu"
          aria-label="Theme"
          onKeyDown={(event) => {
            moveRovingFocus(event, '.app-menu-item', 'vertical');
          }}
        >
          <div className="app-theme-group-label">Dark</div>
          {DARK_THEMES.map((option) => renderOption(option.id, option.label, palettes[option.id]))}
          <div className="app-menu-separator" role="separator" />
          <div className="app-theme-group-label">Light</div>
          {LIGHT_THEMES.map((option) => renderOption(option.id, option.label, palettes[option.id]))}
          <div className="app-menu-separator" role="separator" />
          {renderOption(SYSTEM_THEME_ID, 'System (follow OS)')}
          {customColors ? (
            <div className="app-theme-note">Custom chart colours stay applied.</div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
