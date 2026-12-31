import { Children, createElement, isValidElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  mode: 'allSymbolsSingleDate',
  dates: [] as string[],
  tree: null as unknown,
  confirm: vi.fn<(message: string) => Promise<boolean>>(),
  listQuotesByDate: vi.fn(),
  deleteQuoteDate: vi.fn(),
  deleteQuote: vi.fn(),
  listQuotes: vi.fn(),
}));

// There is no DOM in this suite: the dialog is rendered once, opened in the mode and with the
// delete dates of the test, and the handler of its own Delete button is called.
vi.mock('react', async (importActual) => {
  const actual = await importActual<typeof import('react')>();
  const useState = (initial: unknown) => {
    if (typeof initial === 'function' && initial.name === 'initialQuoteEditorMode') {
      return actual.useState(state.mode);
    }
    if (typeof initial === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(initial)) {
      return actual.useState(state.dates.shift() ?? initial);
    }
    return actual.useState(initial);
  };
  return { ...actual, useState };
});

vi.mock('@/platform', () => ({
  getDesktopApi: () => ({
    listQuotesByDate: state.listQuotesByDate,
    deleteQuoteDate: state.deleteQuoteDate,
    deleteQuote: state.deleteQuote,
    listQuotes: state.listQuotes,
  }),
}));
vi.mock('@/store/windowStore', () => ({
  useWindowStore: (selector: (value: Record<string, unknown>) => unknown) => selector({}),
}));
vi.mock('@/components/FloatingWindow', () => ({
  FloatingWindow: ({ children }: { children: ReactNode }) => {
    state.tree = children;
    return null;
  },
}));
vi.mock('@/components/common/useActionConfirmation', () => ({
  useActionConfirmation: () => ({ dialog: null, confirm: state.confirm }),
}));

import { QuoteEditorDialog } from '../QuoteEditorDialog';

function findDeleteButton(node: ReactNode): (() => void) | null {
  for (const child of Children.toArray(node)) {
    if (!isValidElement<{ children?: ReactNode; onClick?: () => void }>(child)) continue;
    if (child.type === 'button' && child.props.children === 'Delete') return child.props.onClick ?? null;
    const found = findDeleteButton(child.props.children);
    if (found) return found;
  }
  return null;
}

async function pressDelete(exchange: string, fromDate: string, toDate: string) {
  state.dates = [fromDate, toDate];
  const onRefresh = vi.fn(async () => {});
  renderToStaticMarkup(
    createElement(QuoteEditorDialog, {
      activeInstrument: { symbol: 'TCS', exchange },
      hasDatabase: true,
      onClose: vi.fn(),
      onRefresh,
      openRequestCount: 0,
      onReloadInstrument: vi.fn(async () => {}),
    }),
  );
  const press = findDeleteButton(state.tree as ReactNode);
  expect(press).not.toBeNull();
  press!();
  await new Promise((resolve) => setTimeout(resolve, 0));
  return onRefresh;
}

describe('Quote Editor: a delete by date asks first', () => {
  beforeEach(() => {
    state.mode = 'allSymbolsSingleDate';
    state.confirm.mockReset().mockResolvedValue(false);
    state.listQuotesByDate.mockReset().mockResolvedValue([
      { symbol: 'TCS', exchange: 'NSE', date: '2026-08-20' },
      { symbol: 'INFY', exchange: 'NSE', date: '2026-08-20' },
    ]);
    state.deleteQuoteDate.mockReset().mockResolvedValue({ success: true, deleted: 2 });
    state.deleteQuote.mockReset().mockResolvedValue({ success: true, deleted: 1 });
    state.listQuotes.mockReset().mockResolvedValue([]);
  });

  it.each(['NSE', 'BSE_INDEX', 'ALL'])('deletes nothing for %s when the answer is Cancel', async (exchange) => {
    const onRefresh = await pressDelete(exchange, '2026-08-20', '2026-08-20');
    expect(state.confirm).toHaveBeenCalledTimes(1);
    expect(state.deleteQuoteDate).not.toHaveBeenCalled();
    expect(onRefresh).not.toHaveBeenCalled();

    await pressDelete(exchange, '2026-08-20', '2026-08-22');
    expect(state.confirm).toHaveBeenCalledTimes(2);
    expect(state.deleteQuoteDate).not.toHaveBeenCalled();
  });

  it('names the exchange, the date and the count, then deletes the same as before', async () => {
    state.confirm.mockResolvedValue(true);
    await pressDelete('NSE', '2026-08-20', '2026-08-20');
    expect(state.confirm.mock.calls[0][0]).toContain('2026-08-20 from NSE?');
    expect(state.confirm.mock.calls[0][0]).toContain('Quotations in the list for this date: 2.');
    expect(state.deleteQuoteDate).toHaveBeenCalledExactlyOnceWith({
      exchange: 'NSE',
      date: '2026-08-20',
      toDate: undefined,
      symbols: ['TCS', 'INFY'],
    });
  });

  it('names a range in the right order and deletes the same as before', async () => {
    state.confirm.mockResolvedValue(true);
    await pressDelete('NSE', '2026-08-22', '2026-08-20');
    expect(state.confirm.mock.calls[0][0]).toContain('2026-08-20 to 2026-08-22 from NSE?');
    expect(state.deleteQuoteDate).toHaveBeenCalledExactlyOnceWith({
      exchange: 'NSE',
      date: '2026-08-20',
      toDate: '2026-08-22',
      symbols: undefined,
    });
  });

  it('does not ask when the date has no quotations', async () => {
    state.listQuotesByDate.mockResolvedValue([]);
    await pressDelete('NSE', '2026-08-20', '2026-08-20');
    expect(state.confirm).not.toHaveBeenCalled();
    expect(state.deleteQuoteDate).not.toHaveBeenCalled();
  });

  it('uses staged dailyRaw mode without an immediate All-Symbols Delete button', () => {
    state.mode = 'dailyRaw';
    state.dates = ['2026-08-20', '2026-08-20'];
    renderToStaticMarkup(
      createElement(QuoteEditorDialog, {
        activeInstrument: { symbol: 'TCS', exchange: 'NSE' },
        hasDatabase: true,
        onClose: vi.fn(),
        onRefresh: vi.fn(async () => {}),
        openRequestCount: 0,
        onReloadInstrument: vi.fn(async () => {}),
      }),
    );
    expect(findDeleteButton(state.tree as ReactNode)).toBeNull();
    expect(state.confirm).not.toHaveBeenCalled();
    expect(state.deleteQuoteDate).not.toHaveBeenCalled();
    expect(state.deleteQuote).not.toHaveBeenCalled();
  });
});
