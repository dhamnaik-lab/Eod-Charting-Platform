import { createElement, type ReactNode } from 'react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';

const mockState = vi.hoisted(() => ({
  activeTab: null as {
    instrument: { symbol: string; exchange: string } | null;
    viewport: { startIndex: number; endIndex: number };
    displayBars: unknown[];
  } | null,
  commandPaletteOpen: true,
  commandPaletteMode: 'symbol' as 'all' | 'symbol',
  binaryEodParityOpen: true,
  listExchanges: vi.fn<() => Promise<string[]>>(),
}));

vi.mock('@/platform', () => ({
  getDesktopApi: () => ({
    listExchanges: mockState.listExchanges,
    getRuntimeCapabilities: vi.fn().mockResolvedValue({ plugins: [], degradedPlugins: [] }),
    listManualImportRecoveryHistory: vi.fn().mockResolvedValue([]),
  }),
  hasDesktopApi: () => false,
}));

vi.mock('@/store/chartStore', () => ({
  getActiveChartTab: () => mockState.activeTab,
  useChartStore: (selector: (state: Record<string, unknown>) => unknown) =>
    selector({
      snapshot: { activeDatabasePath: '/db/test.sqlite' },
      chartTabs: mockState.activeTab ? [mockState.activeTab] : [],
      activeChartTabId: mockState.activeTab ? 'tab-1' : '',
      searchResults: [],
      runSearch: vi.fn(),
      clearSearch: vi.fn(),
      loadInstrument: vi.fn(),
      refreshSnapshot: vi.fn(),
      importProgress: { running: false, progress: 0, message: '', error: null, result: null },
      setImportProgress: vi.fn(),
      isDatabaseTransitioning: false,
      databaseTransitionMessage: null,
      downloadProgress: { running: false, error: null },
      workspaceAutosaveError: null,
    }),
}));

vi.mock('@/store/uiStore', () => ({
  getUiStoreState: () => ({
    commandPaletteOpen: mockState.commandPaletteOpen,
    commandPaletteMode: mockState.commandPaletteMode,
    setCommandPaletteOpen: vi.fn(),
    toggleCommandPalette: vi.fn(),
  }),
  useUiStore: (selector: (state: Record<string, unknown>) => unknown) =>
    selector({
      commandPaletteOpen: mockState.commandPaletteOpen,
      commandPaletteMode: mockState.commandPaletteMode,
      setCommandPaletteOpen: vi.fn(),
      binaryEodParityOpen: mockState.binaryEodParityOpen,
      binaryEodParityOpenRequestCount: 1,
      closeBinaryEodParity: vi.fn(),
    }),
}));

vi.mock('@/store/windowStore', () => ({
  useWindowStore: (selector: (state: Record<string, unknown>) => unknown) =>
    selector({
      registerWindow: vi.fn(),
      openWindow: vi.fn(),
      focusWindow: vi.fn(),
      closeWindow: vi.fn(),
    }),
}));

vi.mock('@/components/FloatingWindow', () => ({
  FloatingWindow: ({ id, children }: { id: string; children: ReactNode }) =>
    createElement('div', { 'data-window': id }, children),
}));

vi.mock('@/components/common/useActionConfirmation', () => ({
  useActionConfirmation: () => ({ dialog: null, confirm: vi.fn() }),
}));

import {
  detectSourceExchangeHints,
  formatSourceExchangeMismatchWarning,
} from '../ImportCsvDialog';
import {
  MergeSymbolsDialog,
  canSubmitMergeSymbolsForm,
} from '../MergeSymbolsDialog';
import { CommandPalette } from '../CommandPalette';
import { StatusBar } from '../StatusBar';
import { BinaryEodParityDialog } from '../BinaryEodParityDialog';

afterEach(() => {
  mockState.activeTab = null;
  mockState.commandPaletteOpen = true;
  mockState.commandPaletteMode = 'symbol';
  mockState.binaryEodParityOpen = true;
  mockState.listExchanges.mockReset();
});

describe('Wave 2 exchange decoupling across dialogs, CommandPalette, and StatusBar', () => {
  it('detects dynamic exchange source folders and formats neutral mismatch warnings in ImportCsvDialog', () => {
    expect(
      detectSourceExchangeHints(['C:\\data\\crypto\\btc.csv'], ['CRYPTO', 'NASDAQ']),
    ).toEqual(['CRYPTO']);
    expect(
      detectSourceExchangeHints(
        ['/imports/CRYPTO/btc.csv', '/imports/NASDAQ/aapl.csv'],
        ['CRYPTO', 'NASDAQ'],
      ),
    ).toEqual(['CRYPTO', 'NASDAQ']);
    expect(
      detectSourceExchangeHints(['/imports/NSE/tcs.csv', '/imports/BSE/infy.csv'], ['NSE', 'BSE']),
    ).toEqual(['NSE', 'BSE']);
    expect(
      detectSourceExchangeHints(['/imports/NSE/tcs.csv'], ['CRYPTO', 'NASDAQ']),
    ).toEqual([]);

    expect(formatSourceExchangeMismatchWarning(['CRYPTO'], 'CRYPTO', 'banner')).toBeNull();
    expect(formatSourceExchangeMismatchWarning(['CRYPTO'], 'NASDAQ', 'banner')).toBe(
      'Selected files appear to come from CRYPTO, but Manual Import is targeting NASDAQ. Verify the Exchange and file selection before importing.',
    );
    expect(formatSourceExchangeMismatchWarning(['CRYPTO', 'NASDAQ'], 'NYSE', 'banner')).toBe(
      'Selected files appear to include multiple exchange source folders (CRYPTO, NASDAQ), while Manual Import targets NYSE. Verify the Exchange and file selection before importing.',
    );
    expect(formatSourceExchangeMismatchWarning(['CRYPTO', 'NASDAQ'], 'NYSE', 'confirm')).toContain(
      'multiple exchange source folders (CRYPTO, NASDAQ)',
    );
  });

  it('requires explicit exchange inputs in MergeSymbolsDialog with no NSE fallback', () => {
    expect(
      canSubmitMergeSymbolsForm(
        { sourceSymbol: 'BTC', sourceExchange: '', targetSymbol: 'BTCUSD', targetExchange: 'CRYPTO' },
        true,
        false,
      ),
    ).toBe(false);
    expect(
      canSubmitMergeSymbolsForm(
        { sourceSymbol: 'BTC', sourceExchange: 'CRYPTO', targetSymbol: 'BTCUSD', targetExchange: 'CRYPTO' },
        true,
        false,
      ),
    ).toBe(true);

    const noInstrumentHtml = renderToStaticMarkup(
      createElement(MergeSymbolsDialog, {
        activeInstrument: null,
        hasDatabase: true,
        onClose: vi.fn(),
        onRefresh: vi.fn(async () => {}),
        openRequestCount: 1,
        onReloadInstrument: vi.fn(async () => {}),
      }),
    );
    expect(noInstrumentHtml).not.toContain('value="NSE"');
    expect(noInstrumentHtml).toContain('placeholder="Exchange"');
    expect(noInstrumentHtml).toMatch(/<button[^>]*disabled=""[^>]*>OK<\/button>/);

    const cryptoHtml = renderToStaticMarkup(
      createElement(MergeSymbolsDialog, {
        activeInstrument: { symbol: 'BTCUSD', exchange: 'CRYPTO' },
        hasDatabase: true,
        onClose: vi.fn(),
        onRefresh: vi.fn(async () => {}),
        openRequestCount: 1,
        onReloadInstrument: vi.fn(async () => {}),
      }),
    );
    expect(cryptoHtml).toContain('value="CRYPTO"');
    expect(cryptoHtml).toContain('value="BTCUSD"');

    const mergeSource = readFileSync(resolve(process.cwd(), 'src/components/MergeSymbolsDialog.tsx'), 'utf8');
    expect(mergeSource).not.toContain("'NSE'");
  });

  it('renders CommandPalette symbol mode without hardcoded NSE/BSE filter pills when empty', () => {
    mockState.listExchanges.mockResolvedValue([]);
    const html = renderToStaticMarkup(createElement(CommandPalette));
    expect(html).toContain('Ticker search');
    expect(html).toContain('Type to search all instruments...');
    expect(html).toContain('>All Exchanges</button>');
    expect(html).not.toContain('>NSE</button>');
    expect(html).not.toContain('>BSE</button>');
    expect(html).not.toContain('NSE &amp; BSE');
  });

  it('renders StatusBar with UTC when no chart symbol is loaded and IST for India exchanges', () => {
    mockState.activeTab = null;
    expect(renderToStaticMarkup(createElement(StatusBar))).toContain('UTC');

    for (const exchange of ['NSE', 'BSE', 'MCX']) {
      mockState.activeTab = {
        instrument: { symbol: 'TEST', exchange },
        viewport: { startIndex: 0, endIndex: 0 },
        displayBars: [],
      };
      expect(renderToStaticMarkup(createElement(StatusBar))).toContain('IST');
    }
  });

  it('initializes BinaryEodParityDialog cleanly without hardcoded NSE defaults or placeholder', () => {
    mockState.activeTab = {
      instrument: { symbol: 'BTCUSD', exchange: 'CRYPTO' },
      viewport: { startIndex: 0, endIndex: 0 },
      displayBars: [],
    };
    expect(renderToStaticMarkup(createElement(BinaryEodParityDialog))).toContain('data-window="binary-parity-audit"');

    const paritySource = readFileSync(resolve(process.cwd(), 'src/components/BinaryEodParityDialog.tsx'), 'utf8');
    expect(paritySource).not.toContain("useState('NSE')");
    expect(paritySource).not.toContain('placeholder="NSE"');
    expect(paritySource).toContain('placeholder="Exchange"');
    expect(paritySource).toContain('api.listExchanges()');
  });
});
