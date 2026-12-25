import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const source = (path: string) => readFileSync(resolve(process.cwd(), path), 'utf8');

describe('UX-11: the toolbar, the tabs and the tile headers follow the text size', () => {
  const css = source('src/styles/global.css');

  it('has a size for each density, never below 11px', () => {
    const sizes = [...css.matchAll(/--chrome-font: ([\d.]+)px/g)].map((match) => Number(match[1]));
    expect(sizes).toEqual([11, 11, 13]);
  });

  it('writes no smaller text of its own', () => {
    for (const path of ['Toolbar', 'ChartHeader', 'ChartTabs', 'SheetTabs', 'TileHeader', 'StatusBar', 'ChartDataStatusTag', 'ChartDateBar']) {
      const text = source(`src/components/${path}.tsx`);
      expect(text).toContain('var(--chrome-font)');
      const fixed = [...text.matchAll(/fontSize: ([\d.]+)/g)].map((match) => Number(match[1]));
      expect(Math.min(11, ...fixed)).toBe(11);
    }
  });
});
