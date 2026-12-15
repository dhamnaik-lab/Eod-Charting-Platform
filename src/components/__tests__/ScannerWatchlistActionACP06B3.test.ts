import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement, isValidElement, type ReactElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { PatternChartCard } from '@/components/PatternChartCard';
import {
  ScannerWatchlistMenu,
  getEditableLocalWatchlists,
  isInstrumentInWatchlist,
} from '@/components/ScannerWatchlistMenu';
import type { ScannerResult } from '@/features/scanner/types';
import type { Watchlist } from '@/platform';

function makeWatchlist(overrides: Partial<Watchlist> & { id: number; name: string }): Watchlist {
  return {
    items: [],
    sourceMeta: null,
    ...overrides,
  };
}

type ElementProps = {
  children?: ReactNode;
  disabled?: boolean;
  onChange?: (event: { target: { value: string } }) => void;
  'data-testid'?: string;
};

function collectElements(
  node: ReactNode,
  predicate: (el: ReactElement<ElementProps>) => boolean,
): ReactElement<ElementProps>[] {
  const matches: ReactElement<ElementProps>[] = [];
  const visit = (current: ReactNode) => {
    if (Array.isArray(current)) {
      current.forEach(visit);
      return;
    }
    if (!isValidElement(current)) return;
    const element = current as ReactElement<ElementProps>;
    if (predicate(element)) matches.push(element);
    if (element.props.children !== undefined) visit(element.props.children);
  };
  visit(node);
  return matches;
}

describe('ACP-06B3: Scanner direct Add to Watchlist action', () => {
  it('filters out official source-linked watchlists and preserves editable local watchlists', () => {
    const localA = makeWatchlist({ id: 1, name: 'Swing Setups', sourceMeta: null });
    const official = makeWatchlist({
      id: 2,
      name: 'NIFTY 50',
      sourceMeta: {
        sourceType: 'official',
        sourceExchange: 'NSE',
        sourceGroupType: 'index',
        sourceKey: 'NIFTY 50',
        sourceDisplayName: 'NIFTY 50',
        lastSyncedAt: null,
      },
    });
    const localB = makeWatchlist({ id: 3, name: 'Breakouts' });

    const editable = getEditableLocalWatchlists([localA, official, localB]);
    expect(editable.map((w) => w.id)).toEqual([1, 3]);
  });

  it('detects duplicate instruments case-insensitively and scopes by exchange', () => {
    const watchlist = makeWatchlist({
      id: 1,
      name: 'Swing Setups',
      items: [{ exchange: 'NSE', symbol: 'RELIANCE', name: 'Reliance Industries' }],
    });

    expect(isInstrumentInWatchlist(watchlist, { exchange: 'NSE', symbol: 'RELIANCE' })).toBe(true);
    expect(isInstrumentInWatchlist(watchlist, { exchange: 'nse', symbol: 'reliance' })).toBe(true);
    expect(isInstrumentInWatchlist(watchlist, { exchange: 'BSE', symbol: 'RELIANCE' })).toBe(false);
    expect(isInstrumentInWatchlist(watchlist, { exchange: 'NSE', symbol: 'TCS' })).toBe(false);
  });

  it('renders ScannerWatchlistMenu with checkmark for existing memberships and invokes callback on selection', () => {
    const watchlists = [
      makeWatchlist({
        id: 10,
        name: 'Core Focus',
        items: [{ exchange: 'NSE', symbol: 'RELIANCE', name: null }],
      }),
      makeWatchlist({ id: 20, name: 'VCP Watch' }),
    ];

    const markup = renderToStaticMarkup(
      createElement(ScannerWatchlistMenu, {
        instrument: { exchange: 'NSE', symbol: 'RELIANCE' },
        editableWatchlists: watchlists,
        onAddToWatchlist: vi.fn(),
      }),
    );
    expect(markup).toContain('data-testid="scanner-add-watchlist-select"');
    expect(markup).toContain('+ Watchlist');
    expect(markup).toContain('Core Focus ✓');
    expect(markup).toContain('VCP Watch');

    const onAddToWatchlist = vi.fn();
    const element = ScannerWatchlistMenu({
      instrument: { exchange: 'NSE', symbol: 'RELIANCE' },
      editableWatchlists: watchlists,
      onAddToWatchlist,
    });
    const select = collectElements(
      element,
      (el) => el.props['data-testid'] === 'scanner-add-watchlist-select',
    )[0]!;
    expect(select.props.disabled).toBe(false);

    select.props.onChange?.({ target: { value: '' } });
    select.props.onChange?.({ target: { value: '20' } });
    expect(onAddToWatchlist).toHaveBeenCalledTimes(1);
    expect(onAddToWatchlist).toHaveBeenCalledWith(20, { exchange: 'NSE', symbol: 'RELIANCE' });

    const emptyElement = ScannerWatchlistMenu({
      instrument: { exchange: 'NSE', symbol: 'RELIANCE' },
      editableWatchlists: [],
      onAddToWatchlist: vi.fn(),
    });
    const emptySelect = collectElements(
      emptyElement,
      (el) => el.props['data-testid'] === 'scanner-add-watchlist-select',
    )[0]!;
    expect(emptySelect.props.disabled).toBe(true);
  });

  it('renders ScannerWatchlistMenu inside PatternChartCard and wires ScannerWindow Table & Card views', () => {
    const result: ScannerResult = {
      symbol: 'TCS',
      exchange: 'NSE',
      scannerId: 'chart_vcp_volatility_contraction',
      scannerName: 'VCP (Volatility Contraction)',
      categoryId: 'chart_patterns',
      categoryName: 'Chart Patterns',
      date: '2026-12-14',
      matched: true,
      direction: 'bullish',
      score: 88,
      generatedAt: '2026-12-15T00:00:00.000Z',
    };

    const cardMarkup = renderToStaticMarkup(
      createElement(PatternChartCard, {
        result,
        editableWatchlists: [makeWatchlist({ id: 5, name: 'Daily Ideas' })],
        onOpenChart: vi.fn(),
        onAddToWatchlist: vi.fn(),
      }),
    );
    expect(cardMarkup).toContain('data-testid="scanner-add-watchlist-select"');
    expect(cardMarkup).toContain('Daily Ideas');

    const scannerSource = readFileSync(resolve(process.cwd(), 'src/components/ScannerWindow.tsx'), 'utf8');
    expect(scannerSource).toContain('ScannerWatchlistMenu');
    expect(scannerSource).toContain('handleAddResultToWatchlist');
    expect(scannerSource).toContain('editableLocalWatchlists');
  });
});
