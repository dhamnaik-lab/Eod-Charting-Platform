import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import paletteData from '../themePalettes.json';

/**
 * Slice D: the startup splash written into index.html, shown before any JavaScript runs.
 * Its per-theme colours must match themePalettes.json so it matches the chosen theme.
 */

const INDEX_HTML = readFileSync(resolve(process.cwd(), 'index.html'), 'utf8').replace(/\r\n/g, '\n');

interface PaletteFile {
  defaultThemeId: string;
  themes: Record<string, { mode: 'dark' | 'light'; css: Record<string, string> }>;
}

const palettes = paletteData as unknown as PaletteFile;

const BOOT_TO_PALETTE: Record<string, string> = {
  '--boot-bg': '--bg',
  '--boot-panel': '--bg2',
  '--boot-border': '--border2',
  '--boot-text': '--text',
  '--boot-text-dim': '--text-dim',
  '--boot-accent': '--accent',
};

function readBlock(selector: string): Record<string, string> | null {
  const start = INDEX_HTML.indexOf(`${selector} {`);
  if (start < 0) return null;
  const end = INDEX_HTML.indexOf('}', start);
  const body = INDEX_HTML.slice(INDEX_HTML.indexOf('{', start) + 1, end);
  const declarations: Record<string, string> = {};
  for (const match of body.matchAll(/([\w-]+)\s*:\s*([^;]+);/g)) {
    declarations[match[1]!] = match[2]!.trim();
  }
  return declarations;
}

function expectMatchesPalette(block: Record<string, string> | null, themeId: string) {
  const palette = palettes.themes[themeId]!;
  expect(block, `index.html must style theme ${themeId}`).not.toBeNull();
  for (const [bootToken, paletteToken] of Object.entries(BOOT_TO_PALETTE)) {
    expect(block![bootToken]?.toLowerCase(), `${themeId} ${bootToken}`).toBe(palette.css[paletteToken]?.toLowerCase());
  }
  expect(block!['color-scheme'], `${themeId} color-scheme`).toBe(palette.mode);
}

describe('slice D startup splash', () => {
  it('no longer links Google Fonts, which the CSP blocks', () => {
    expect(INDEX_HTML).not.toContain('fonts.googleapis.com');
    expect(INDEX_HTML).not.toContain('fonts.gstatic.com');
  });

  it('puts a static splash inside #root and keeps the theme boot script first', () => {
    const rootStart = INDEX_HTML.indexOf('<div id="root">');
    const moduleScript = INDEX_HTML.indexOf('<script type="module" src="/src/main.tsx">');
    expect(rootStart).toBeGreaterThan(0);
    const rootContent = INDEX_HTML.slice(rootStart, moduleScript);
    expect(rootContent).toContain('data-boot-splash');
    expect(rootContent).toContain('Starting EOD Chart');
    expect(rootContent).toContain('role="status"');
    expect(INDEX_HTML.indexOf('<script src="/theme-boot.js"></script>')).toBeLessThan(INDEX_HTML.indexOf('<style>'));
  });

  it('uses no inline script, so the CSP needs no change', () => {
    const scripts = [...INDEX_HTML.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)];
    expect(scripts).toHaveLength(2);
    for (const [, attributes, body] of scripts) {
      expect(attributes).toContain('src=');
      expect(body!.trim()).toBe('');
    }
  });

  it('gives every theme its palette colours, with the default theme on :root', () => {
    for (const themeId of Object.keys(palettes.themes)) {
      expectMatchesPalette(readBlock(`html[data-theme="${themeId}"]`), themeId);
    }
    expectMatchesPalette(readBlock(':root'), palettes.defaultThemeId);
  });

  it('keeps the progress bar still for reduced motion', () => {
    expect(INDEX_HTML).toMatch(/@media \(prefers-reduced-motion: reduce\)\s*\{\s*\.boot-splash-bar\s*\{\s*animation: none;/);
  });
});
