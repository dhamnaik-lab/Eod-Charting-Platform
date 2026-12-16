import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { CorporateActionHostDialog } from '../../components/CorporateActionHostDialog';
import { CorporateActionClassicWorkspace } from '../workspace/CorporateActionClassicWorkspace';

const chart = vi.hoisted(() => ({ snapshot: { activeDatabasePath: '' as string | null }, chartTabs: [] }));
vi.mock('@/store/chartStore', () => ({
  useChartStore: (select: (state: typeof chart) => unknown) => select(chart),
  getActiveChartTab: () => null,
}));
vi.mock('@/store/uiStore', () => ({ useUiStore: () => 1 }));
vi.mock('@/plugins/hostRuntime', () => ({ pluginHost: {} }));
vi.mock('@/platform', () => ({ getDesktopApi: () => null }));
vi.mock('../workspace/CorporateActionManagedWindow', () => ({
  CORPORATE_ACTION_WINDOW_ID: 'corporate-actions',
  CorporateActionManagedWindow: ({ children }: React.PropsWithChildren) => children,
}));

// Static HTML omits keys. Inspect the host's actual Actions siblings before rendering them.
const siblings: React.ReactElement[] = [];
vi.mock('../workspace/CorporateActionWorkspace', () => ({
  CorporateActionWorkspace: ({ children }: React.PropsWithChildren) => {
    siblings.length = 0;
    React.Children.forEach(children, section => {
      if (!React.isValidElement<React.PropsWithChildren>(section) || section.type !== React.Fragment) return;
      React.Children.forEach(section.props.children, child => {
        if (React.isValidElement(child)) siblings.push(child);
      });
    });
    return children;
  },
}));

it('keeps the checklist and table keys distinct, stable and specific to the open database', () => {
  function render(path: string | null) {
    chart.snapshot.activeDatabasePath = path;
    const html = renderToStaticMarkup(<CorporateActionHostDialog windowId="corporate-actions" onClose={vi.fn()} />);
    expect(html.match(/Fetch from Officials with Fetch Data/g) ?? []).toHaveLength(path ? 1 : 0);
    expect(html.match(/>Fetch Data<\/button>/g)).toHaveLength(1);
    const checklist = siblings.find(child => child.type === 'details');
    const table = siblings.find(child => child.type === CorporateActionClassicWorkspace);
    expect(table).toBeDefined();
    if (path) {
      expect(checklist).toBeDefined();
      expect(checklist?.key).not.toBe(table?.key);
    }
    return { checklist: checklist?.key, table: table?.key };
  }

  const first = render('DB-A');
  expect(render('DB-A')).toEqual(first);
  const next = render('DB-B');
  expect(next.checklist).not.toBe(first.checklist);
  expect(next.table).not.toBe(first.table);
  expect(render(null).checklist).toBeUndefined();
});

it('loads fetch exchange preferences by database and defaults to both exchanges', () => {
  const getItem = vi.fn((key: string) => key === 'eod-chart.ca.fetch-exchange.v1:DB-A' ? 'BSE' : null);
  vi.stubGlobal('window', { localStorage: { getItem } });
  try {
    for (const [database, exchange] of [['DB-A', 'BSE'], ['DB-B', 'BOTH']]) {
      chart.snapshot.activeDatabasePath = database;
      const html = renderToStaticMarkup(<CorporateActionHostDialog windowId="corporate-actions" onClose={vi.fn()} />);
      const table = siblings.find(child => child.type === CorporateActionClassicWorkspace);
      expect(table?.props).toMatchObject({ exchange, fetchDateMode: 'recent' });
      expect(html).toContain('Custom History');
    }
  } finally {
    vi.unstubAllGlobals();
    chart.snapshot.activeDatabasePath = null;
  }
});
