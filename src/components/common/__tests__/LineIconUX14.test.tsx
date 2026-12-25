import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { LineIcon, isLineIconName } from '../LineIcon';

const source = (path: string) => readFileSync(resolve(process.cwd(), path), 'utf8');

describe('UX-14: drawn icons in place of emoji', () => {
  it('draws a known name in the color of the text, and hides it from a screen reader', () => {
    const html = renderToStaticMarkup(<LineIcon name="search" />);
    expect(html).toContain('stroke="currentColor"');
    expect(html).toContain('aria-hidden="true"');
  });

  it('draws the emoji that the plugins of the app name, and shows any other sign as it is', () => {
    expect(renderToStaticMarkup(<LineIcon name="🏢" />)).toContain('data-line-icon="building"');
    expect(renderToStaticMarkup(<LineIcon name="📥" />)).toContain('data-line-icon="import"');
    expect(renderToStaticMarkup(<LineIcon name="Σ" />)).toContain('>Σ</span>');
    // A word that every object has is no icon.
    expect(isLineIconName('constructor')).toBe(false);
  });

  it('names only icons that exist, in the command search and for minimized windows', () => {
    const palette = source('src/components/CommandPalette.tsx');
    const commands = palette.slice(palette.indexOf('const PALETTE_COMMANDS'), palette.indexOf('\n];', palette.indexOf('const PALETTE_COMMANDS')));
    const names = [...commands.matchAll(/icon: '([^']+)'/g)].map((match) => match[1]);
    expect(names.length).toBeGreaterThan(25);
    expect(names.filter((name) => !isLineIconName(name))).toEqual([]);
    for (const path of ['src/components/CommandPalette.tsx', 'src/components/Sidebar.tsx', 'src/components/ScannerWindow.tsx']) {
      expect(source(path)).not.toMatch(/[\u{1F300}-\u{1FAFF}]/u);
    }
  });
});
