import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const css = readFileSync('src/styles/global.css', 'utf8');
const tokens = readFileSync('src/styles/theme-tokens.generated.css', 'utf8');
const read = (name: string) => readFileSync(`src/components/${name}`, 'utf8');

describe('Smooth UI Phase 2 A1: shared focus ring and roving keyboard navigation', () => {
  it('extends the token focus ring to non-button controls with zero-specificity :where()', () => {
    const start = css.indexOf(':where(');
    expect(start).toBeGreaterThanOrEqual(0);
    const rule = css.slice(start, css.indexOf('}', start));
    expect(rule).toMatch(/\):focus-visible\s*\{/);
    for (const selector of ['select', 'input', 'textarea', 'a[href]', '[role="tab"]', '[role="menuitem"]', '[role="button"]', '[tabindex]:not([tabindex="-1"])']) {
      expect(rule).toContain(selector);
    }
    expect(rule).toContain('outline: 2px solid var(--focus-ring, var(--accent));');
    expect(rule).not.toContain('!important');
  });

  it('defines --focus-ring for every generated theme palette', () => {
    expect(tokens.match(/--focus-ring:\s*#[0-9a-fA-F]{3,8};/g)?.length).toBeGreaterThanOrEqual(5);
  });

  it('keeps a single reduced-motion block', () => {
    expect(css.split('@media (prefers-reduced-motion: reduce)')).toHaveLength(2);
  });

  it('wires roving focus into the dock, rail, menubar and theme menu', () => {
    expect(read('ChartToolDock.tsx')).toContain("moveRovingFocus(event, '.eod-dock-btn', 'vertical')");
    expect(read('Sidebar.tsx')).toContain("moveRovingFocus(event, '.eod-rail-btn', 'vertical')");
    const titleBar = read('AppTitleBar.tsx');
    expect(titleBar).toContain("moveRovingFocus(event, '.app-menubar-trigger', 'horizontal')");
    expect(titleBar).toMatch(/moveRovingFocus\(\s*event,\s*'[^']*\.app-menu-item[^']*',\s*'vertical',?\s*\)/);
    expect(read('TitleBarThemeSwitcher.tsx')).toContain("moveRovingFocus(event, '.app-menu-item', 'vertical')");
    expect(read('SheetTabs.tsx')).toContain("'.sheet-tab-activation', 'horizontal'");
    expect(read('ChartTabs.tsx')).toContain('nextRovingIndex(');
  });

  it('returns focus to the invoking control when Escape closes a popover', () => {
    expect(read('TitleBarThemeSwitcher.tsx')).toContain('triggerRef.current?.focus()');
    expect(read('AppTitleBar.tsx')).toContain(".app-menubar-trigger')[openIndex]");
    expect(read('ChartToolDock.tsx')).toContain(".querySelector<HTMLElement>('.eod-dock-group-menu')");
    expect(read('ChartTabs.tsx')).toContain(`querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')?.focus()`);
    expect(read('SheetTabs.tsx')).toContain('restorePopoverTriggerFocus()');
  });
});
