import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const source = (path: string) => readFileSync(resolve(process.cwd(), path), 'utf8').replace(/\r\n/g, '\n');

describe('the help names what the tabs can do', () => {
  const faq = source('src/components/FAQDialog.tsx');
  const keys = source('src/components/KeyboardShortcutsDialog.tsx');

  it('explains several charts in one tab, the links, moving, renaming and reopening', () => {
    for (const text of [
      'title="Tabs with Several Charts"', 'How do I put several charts in one tab?', 'How do I choose the grid?',
      'What do the links Symbol, Time frame and Crosshair do?', 'How do I move, maximize or close one chart?',
      'How do I rename a tab?', 'I closed a tab by mistake.', 'Why are some time frame buttons dimmed?',
      'How do I see a whole watchlist at once?', 'Why is a price dimmed?',
    ]) expect(faq).toContain(text);
  });

  it('takes the limit and the name of the menu entry from the code, so that they stay true', () => {
    expect(faq.match(/\$\{MAX_CHARTS_IN_TAB\}/g)).toHaveLength(2);
    expect(faq).toContain('${TIME_FRAME_TAB.label}');
  });

  it('uses the words that stand on the buttons and in the menus', () => {
    const tabs = source('src/components/ChartTabs.tsx');
    expect(tabs).toContain('Add chart');
    expect(tabs).toContain("event.key === 'F2'");
    expect(source('src/components/ChartGroupBar.tsx')).toContain('+ Add chart');
    expect(source('src/components/Sidebar.tsx')).toContain('Open as one tab');
    expect(keys).toContain("keys: 'F2', action: 'Rename the chart tab'");
    expect(keys).toContain("action: 'Reopen the tab or chart that was closed last'");
  });
});
