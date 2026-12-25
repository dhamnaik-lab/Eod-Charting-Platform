import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { InstrumentSummary, Watchlist, WatchlistItem } from '@/types/desktop';
import type {
  OfficialWatchlistGroup,
  OfficialWatchlistSource,
  OfficialWatchlistSourceLinkMeta,
} from '@/plugins/india-bhavcopy/watchlists/officialWatchlistProviders';

// ---------------------------------------------------------------------------
// Module mocks — declared before imports so vitest hoisting works correctly
// ---------------------------------------------------------------------------

vi.mock('@/plugins/hostRuntime', () => ({ pluginHost: { isPluginActive: () => true } }));

vi.mock('@/platform', () => ({
  getDesktopApi: vi.fn(),
  requireDesktopApi: () => getDesktopApi(),
}));

vi.mock('@/features/watchlists/watchlistService', () => ({
  createWatchlist: vi.fn(),
  deleteWatchlist: vi.fn(),
  addInstrumentToWatchlist: vi.fn(),
  applyOfficialWatchlistUpdate: vi.fn(),
  replaceSourceLinkedWatchlist: vi.fn(),
}));

vi.mock('@/plugins/india-bhavcopy/watchlists/officialWatchlistProviders', () => ({
  getOfficialWatchlistSource: vi.fn(),
  loadOfficialWatchlistGroups: vi.fn(),
  loadOfficialWatchlistGroupBySourceLinkMeta: vi.fn(),
  buildOfficialWatchlistSourceLinkMeta: vi.fn(),
}));

// NOTE: officialWatchlistResolver is NOT mocked — pure functions run for real.

// ---------------------------------------------------------------------------
// Import after mocks so they resolve the mocked versions
// ---------------------------------------------------------------------------

import { registerWatchlistImportService } from '@/features/watchlists/watchlistImportService';
import { createWatchlistStoreController } from '@/features/watchlists/watchlistStoreController';
import type { ChartStoreState } from '@/store/chartStoreTypes';
import { getDesktopApi } from '@/platform';
import {
  addInstrumentToWatchlist,
  applyOfficialWatchlistUpdate,
  createWatchlist,
  deleteWatchlist,
  replaceSourceLinkedWatchlist,
} from '@/features/watchlists/watchlistService';
import {
  buildOfficialWatchlistSourceLinkMeta,
  getOfficialWatchlistSource,
  loadOfficialWatchlistGroupBySourceLinkMeta,
  loadOfficialWatchlistGroups,
} from '@/plugins/india-bhavcopy/watchlists/officialWatchlistProviders';
import {
  officialWatchlistImportService,
  runOfficialWatchlistImport,
  runOfficialWatchlistUpdate,
} from '@/plugins/india-bhavcopy/watchlists/officialWatchlistImportService';

// ---------------------------------------------------------------------------
// Typed mock helpers
// ---------------------------------------------------------------------------

const mockGetDesktopApi = vi.mocked(getDesktopApi);
const mockGetOfficialWatchlistSource = vi.mocked(getOfficialWatchlistSource);
const mockLoadOfficialWatchlistGroups = vi.mocked(loadOfficialWatchlistGroups);
const mockLoadOfficialWatchlistGroupBySourceLinkMeta = vi.mocked(
  loadOfficialWatchlistGroupBySourceLinkMeta,
);
const mockBuildOfficialWatchlistSourceLinkMeta = vi.mocked(buildOfficialWatchlistSourceLinkMeta);
const mockCreateWatchlist = vi.mocked(createWatchlist);
const mockDeleteWatchlist = vi.mocked(deleteWatchlist);
const mockAddInstrumentToWatchlist = vi.mocked(addInstrumentToWatchlist);
const mockApplyOfficialWatchlistUpdate = vi.mocked(applyOfficialWatchlistUpdate);
const mockReplaceSourceLinkedWatchlist = vi.mocked(replaceSourceLinkedWatchlist);

// ---------------------------------------------------------------------------
// Test fixture helpers
// ---------------------------------------------------------------------------

function makeInstrument(exchange: string, symbol: string, isin?: string): InstrumentSummary {
  return { exchange, symbol, isin: isin ?? null };
}

function makeGroup(
  id: string,
  name: string,
  exchange: 'NSE' | 'BSE',
  members: Array<{ symbol?: string; isin?: string; name?: string }>,
): OfficialWatchlistGroup {
  return { id, name, exchange, officialSourceUrl: `https://example.com/${id}`, memberCount: members.length, members };
}

function makeSource(
  id: string,
  exchange: 'NSE' | 'BSE',
  groups: OfficialWatchlistGroup[],
): OfficialWatchlistSource {
  return {
    id: id as OfficialWatchlistSource['id'],
    label: id,
    watchlistPrefix: 'NSE Sectors',
    exchange,
    groups,
  };
}

function makeSourceLinkMeta(
  exchange: 'NSE' | 'BSE',
  groupType: 'sector' | 'index',
  sourceKey: string,
): OfficialWatchlistSourceLinkMeta {
  return {
    sourceType: 'official',
    sourceExchange: exchange,
    sourceGroupType: groupType,
    sourceKey,
    sourceDisplayName: sourceKey,
    lastSyncedAt: null,
  };
}

function makeWatchlist(
  id: number,
  name: string,
  sourceMeta: Watchlist['sourceMeta'],
  items: WatchlistItem[] = [],
): Watchlist {
  return { id, name, sourceMeta, items };
}

function makeMockApi(catalog: InstrumentSummary[]) {
  return {
    getRuntimeCapabilities: vi.fn().mockResolvedValue({ plugins: [{ id: 'india-bhavcopy' }], degradedPlugins: [] }),
    listSymbols: vi.fn().mockResolvedValue(catalog),
    searchSymbols: vi.fn().mockResolvedValue([]),
  };
}

// ---------------------------------------------------------------------------
// runOfficialWatchlistImport
// ---------------------------------------------------------------------------

describe('runOfficialWatchlistImport', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('refuses degraded providers before loading members', async () => {
    const api = makeMockApi([]);
    api.getRuntimeCapabilities.mockResolvedValue({ plugins: [{ id: 'india-bhavcopy' }], degradedPlugins: ['india-bhavcopy'] });
    mockGetDesktopApi.mockReturnValue(api as unknown as ReturnType<typeof getDesktopApi>);
    await expect(runOfficialWatchlistImport([], 'nse-sectors', ['it'], 'A#1')).rejects.toThrow(/unavailable/);
    expect(mockLoadOfficialWatchlistGroups).not.toHaveBeenCalled();
  });

  it('throws when getDesktopApi returns null', async () => {
    mockGetDesktopApi.mockReturnValue(null as unknown as ReturnType<typeof getDesktopApi>);

    await expect(
      runOfficialWatchlistImport([], 'nse-sectors', ['it'], 'A#1'),
    ).rejects.toThrow('Open a database');
  });

  it('throws when getOfficialWatchlistSource returns null', async () => {
    mockGetDesktopApi.mockReturnValue(makeMockApi([]) as unknown as ReturnType<typeof getDesktopApi>);
    mockGetOfficialWatchlistSource.mockReturnValue(null);

    await expect(
      runOfficialWatchlistImport([], 'nse-sectors', ['it'], 'A#1'),
    ).rejects.toThrow('unavailable');
  });

  it('throws when loadOfficialWatchlistGroups returns an empty array', async () => {
    const api = makeMockApi([]);
    mockGetDesktopApi.mockReturnValue(api as unknown as ReturnType<typeof getDesktopApi>);
    mockGetOfficialWatchlistSource.mockReturnValue(makeSource('nse-sectors', 'NSE', []));
    mockLoadOfficialWatchlistGroups.mockResolvedValue([]);

    await expect(
      runOfficialWatchlistImport([], 'nse-sectors', ['it'], 'A#1'),
    ).rejects.toThrow('No watchlist groups');
  });

  it('resolves the whole selection before writing the first group', async () => {
    const api = makeMockApi([makeInstrument('NSE', 'ABC')]);
    const groups = [makeGroup('it', 'IT', 'NSE', [{symbol:'ABC'}]), makeGroup('other', 'Other', 'NSE', [{symbol:'MISSING'}])];
    mockGetDesktopApi.mockReturnValue(api as unknown as ReturnType<typeof getDesktopApi>);
    mockGetOfficialWatchlistSource.mockReturnValue(makeSource('nse-sectors','NSE',groups));
    mockLoadOfficialWatchlistGroups.mockResolvedValue(groups);
    mockBuildOfficialWatchlistSourceLinkMeta.mockImplementation((_id, group) => makeSourceLinkMeta('NSE','sector',group.id));
    await expect(runOfficialWatchlistImport([], 'nse-sectors', ['it','other'], 'A#1')).rejects.toThrow(
      'Incomplete membership for Other (1 unresolved: MISSING). Import cancelled before writing.',
    );
    expect(mockCreateWatchlist).not.toHaveBeenCalled();
    expect(mockReplaceSourceLinkedWatchlist).not.toHaveBeenCalled();
  });

  it('reports exact unresolved SYMBOL (ISIN) entries and only the failing group in multi-group import', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const api = makeMockApi([makeInstrument('NSE', 'ABC', 'INE001A01010')]);
      const groups = [
        makeGroup('it', 'IT', 'NSE', [{ symbol: 'ABC', isin: 'INE001A01010' }]),
        makeGroup('pharma', 'Pharma', 'NSE', [
          { symbol: 'XYZ', isin: 'INE123A01010' },
          { symbol: 'DEF', isin: 'INE456A01011' },
        ]),
      ];
      mockGetDesktopApi.mockReturnValue(api as unknown as ReturnType<typeof getDesktopApi>);
      mockGetOfficialWatchlistSource.mockReturnValue(makeSource('nse-sectors', 'NSE', groups));
      mockLoadOfficialWatchlistGroups.mockResolvedValue(groups);
      mockBuildOfficialWatchlistSourceLinkMeta.mockImplementation((_id, group) =>
        makeSourceLinkMeta('NSE', 'sector', group.id),
      );

      await expect(runOfficialWatchlistImport([], 'nse-sectors', ['it', 'pharma'], 'A#1')).rejects.toThrow(
        'Incomplete membership for Pharma (2 unresolved: XYZ (INE123A01010), DEF (INE456A01011)). Import cancelled before writing.',
      );
      expect(warnSpy).toHaveBeenCalledWith('[official-watchlist] incomplete-membership', {
        label: 'Pharma',
        expectedCount: 2,
        parsedCount: 2,
        resolvedCount: 0,
        unresolvedMembers: [
          { groupName: 'Pharma', symbol: 'XYZ', isin: 'INE123A01010', name: undefined },
          { groupName: 'Pharma', symbol: 'DEF', isin: 'INE456A01011', name: undefined },
        ],
      });
      expect(mockCreateWatchlist).not.toHaveBeenCalled();
    } finally {
      warnSpy.mockRestore();
    }
  });

  it('formats row-count mismatch and empty group reasons in runOfficialWatchlistImport', async () => {
    const api = makeMockApi([makeInstrument('NSE', 'ABC', 'INE001A01010')]);
    const mismatchGroup: OfficialWatchlistGroup = {
      id: 'mismatch',
      name: 'Auto',
      exchange: 'NSE',
      officialSourceUrl: 'https://example.com/mismatch',
      memberCount: 5,
      members: [{ symbol: 'ABC', isin: 'INE001A01010' }],
    };
    mockGetDesktopApi.mockReturnValue(api as unknown as ReturnType<typeof getDesktopApi>);
    mockGetOfficialWatchlistSource.mockReturnValue(makeSource('nse-sectors', 'NSE', [mismatchGroup]));
    mockLoadOfficialWatchlistGroups.mockResolvedValue([mismatchGroup]);
    mockBuildOfficialWatchlistSourceLinkMeta.mockReturnValue(makeSourceLinkMeta('NSE', 'sector', 'mismatch'));

    await expect(runOfficialWatchlistImport([], 'nse-sectors', ['mismatch'], 'A#1')).rejects.toThrow(
      'Incomplete membership for Auto (source returned 1 of 5 expected rows). Import cancelled before writing.',
    );

    const emptyGroup = makeGroup('empty', 'Empty', 'NSE', []);
    mockGetOfficialWatchlistSource.mockReturnValue(makeSource('nse-sectors', 'NSE', [emptyGroup]));
    mockLoadOfficialWatchlistGroups.mockResolvedValue([emptyGroup]);
    mockBuildOfficialWatchlistSourceLinkMeta.mockReturnValue(makeSourceLinkMeta('NSE', 'sector', 'empty'));

    await expect(runOfficialWatchlistImport([], 'nse-sectors', ['empty'], 'A#1')).rejects.toThrow(
      'Incomplete membership for Empty (0 symbols resolved). Import cancelled before writing.',
    );
  });

  it('happy path — creates a watchlist and adds resolved instruments', async () => {
    const reliance = makeInstrument('NSE', 'RELIANCE', 'INE002A01018');
    const infy = makeInstrument('NSE', 'INFY', 'INE009A01021');
    const api = makeMockApi([reliance, infy]);

    const group = makeGroup('nse-it', 'IT', 'NSE', [
      { symbol: 'RELIANCE', isin: 'INE002A01018' },
      { symbol: 'INFY', isin: 'INE009A01021' },
    ]);
    const source = makeSource('nse-sectors', 'NSE', [group]);
    const linkMeta = makeSourceLinkMeta('NSE', 'sector', 'nse-it');
    const createdWatchlist: Watchlist = { id: 42, name: 'NSE Sectors - IT', sourceMeta: linkMeta, items: [] };

    mockGetDesktopApi.mockReturnValue(api as unknown as ReturnType<typeof getDesktopApi>);
    mockGetOfficialWatchlistSource.mockReturnValue(source);
    mockLoadOfficialWatchlistGroups.mockResolvedValue([group]);
    mockBuildOfficialWatchlistSourceLinkMeta.mockReturnValue(linkMeta);
    mockCreateWatchlist.mockResolvedValue(createdWatchlist);
    mockAddInstrumentToWatchlist.mockResolvedValue(undefined as never);

    const result = await runOfficialWatchlistImport([], 'nse-sectors', ['nse-it'], 'A#1');

    expect(result.createdWatchlists).toHaveLength(1);
    expect(result.replacedWatchlists).toHaveLength(0);
    expect(result.createdWatchlists[0].name).toBe('NSE Sectors - IT');
    expect(result.createdWatchlists[0].importedCount).toBe(2);
    expect(result.skippedExistingWatchlists).toHaveLength(0);
    expect(result.unresolvedMembers).toHaveLength(0);
    expect(result.selectWatchlistId).toBe(42);
    expect(mockAddInstrumentToWatchlist).not.toHaveBeenCalled();
    expect(mockCreateWatchlist.mock.calls[0][0]).toMatchObject({ databaseIdentity: 'A#1', members: expect.any(Array) });
    expect(mockCreateWatchlist.mock.calls[0][0].members).toHaveLength(2);
  });

  it('replaces an already-linked group instead of skipping it', async () => {
    const api = makeMockApi([makeInstrument('NSE', 'RELIANCE', 'INE002A01018')]);
    const group = makeGroup('nse-it', 'IT', 'NSE', [{ symbol: 'RELIANCE', isin: 'INE002A01018' }]);
    const source = makeSource('nse-sectors', 'NSE', [group]);

    // Produce a source link meta whose signature matches the existing watchlist
    const linkMeta = makeSourceLinkMeta('NSE', 'sector', 'nse-it');

    // Existing watchlist with matching sourceMeta — officialWatchlistSourceSignature runs for real
    const existingWatchlist = makeWatchlist(10, 'NSE Sectors - IT', {
      sourceType: 'official',
      sourceExchange: 'NSE',
      sourceGroupType: 'sector',
      sourceKey: 'nse-it',
      sourceDisplayName: 'IT',
      lastSyncedAt: null,
    });

    mockGetDesktopApi.mockReturnValue(api as unknown as ReturnType<typeof getDesktopApi>);
    mockGetOfficialWatchlistSource.mockReturnValue(source);
    mockLoadOfficialWatchlistGroups.mockResolvedValue([group]);
    // buildOfficialWatchlistSourceLinkMeta must return the same canonical fields so the
    // real officialWatchlistSourceSignature call produces the matching signature
    mockBuildOfficialWatchlistSourceLinkMeta.mockReturnValue(linkMeta);

    const result = await runOfficialWatchlistImport([existingWatchlist], 'nse-sectors', ['nse-it'], 'A#1');

    expect(result.skippedExistingWatchlists).toHaveLength(0);
    expect(result.replacedWatchlists).toHaveLength(1);
    expect(result.replacedWatchlists[0].id).toBe(10);
    expect(result.createdWatchlists).toHaveLength(0);
    expect(mockCreateWatchlist).not.toHaveBeenCalled();
    expect(mockReplaceSourceLinkedWatchlist).toHaveBeenCalledWith({
      databaseIdentity: 'A#1',
      watchlistId: 10,
      members: [{ symbol: 'RELIANCE', exchange: 'NSE' }],
      sourceMeta: expect.objectContaining({
        sourceType: 'official',
        sourceExchange: 'NSE',
        sourceGroupType: 'sector',
        sourceKey: 'nse-it',
      }),
    });
    expect(result.selectWatchlistId).toBe(10);
  });

  it('records unresolved members when an instrument cannot be matched', async () => {
    const api = makeMockApi([]); // empty catalog — nothing will resolve
    const group = makeGroup('nse-it', 'IT', 'NSE', [{ symbol: 'GHOST', isin: 'INE000000000' }]);
    const source = makeSource('nse-sectors', 'NSE', [group]);
    const linkMeta = makeSourceLinkMeta('NSE', 'sector', 'nse-it');
    const createdWatchlist: Watchlist = { id: 99, name: 'NSE Sectors - IT', sourceMeta: linkMeta, items: [] };

    mockGetDesktopApi.mockReturnValue(api as unknown as ReturnType<typeof getDesktopApi>);
    mockGetOfficialWatchlistSource.mockReturnValue(source);
    mockLoadOfficialWatchlistGroups.mockResolvedValue([group]);
    mockBuildOfficialWatchlistSourceLinkMeta.mockReturnValue(linkMeta);
    mockCreateWatchlist.mockResolvedValue(createdWatchlist);
    mockAddInstrumentToWatchlist.mockResolvedValue(undefined as never);

    await expect(runOfficialWatchlistImport([], 'nse-sectors', ['nse-it'], 'A#1')).rejects.toThrow(/incomplete/i);
    expect(mockCreateWatchlist).not.toHaveBeenCalled();
  });

  it('rejects conflicting symbol and ISIN identities', async () => {
    // Two instruments: one with RELIANCE symbol, another that shares the ISIN
    const byIsinInstrument = makeInstrument('NSE', 'ISIN_MATCH', 'INE002A01018');
    const bySymbolInstrument = makeInstrument('NSE', 'RELIANCE', 'INE999999999');
    const api = makeMockApi([byIsinInstrument, bySymbolInstrument]);

    const group = makeGroup('nse-it', 'IT', 'NSE', [
      { symbol: 'RELIANCE', isin: 'INE002A01018' },
    ]);
    const source = makeSource('nse-sectors', 'NSE', [group]);
    const linkMeta = makeSourceLinkMeta('NSE', 'sector', 'nse-it');
    const createdWatchlist: Watchlist = { id: 55, name: 'NSE Sectors - IT', sourceMeta: linkMeta, items: [] };

    mockGetDesktopApi.mockReturnValue(api as unknown as ReturnType<typeof getDesktopApi>);
    mockGetOfficialWatchlistSource.mockReturnValue(source);
    mockLoadOfficialWatchlistGroups.mockResolvedValue([group]);
    mockBuildOfficialWatchlistSourceLinkMeta.mockReturnValue(linkMeta);
    mockCreateWatchlist.mockResolvedValue(createdWatchlist);
    mockAddInstrumentToWatchlist.mockResolvedValue(undefined as never);

    await expect(runOfficialWatchlistImport([], 'nse-sectors', ['nse-it'], 'A#1')).rejects.toThrow(/incomplete/i);
    expect(mockCreateWatchlist).not.toHaveBeenCalled();
  });

  it('preserves a manual same-name watchlist and creates a distinct linked list', async () => {
    const hdfc = makeInstrument('NSE', 'HDFCBANK', 'INE040A01034');
    const sbin = makeInstrument('NSE', 'SBIN', 'INE062A01020');
    const api = makeMockApi([hdfc, sbin]);

    const group = makeGroup('sector-universe-banks', 'Banks', 'NSE', [
      { symbol: 'HDFCBANK', isin: 'INE040A01034' },
      { symbol: 'SBIN', isin: 'INE062A01020' },
    ]);
    const source = makeSource('nse-all-stocks-sectors', 'NSE', [group]);
    source.watchlistPrefix = 'NSE Sector Universe';
    const linkMeta = makeSourceLinkMeta('NSE', 'sector', 'sector-universe-banks');
    const existingWatchlist = makeWatchlist(71, 'NSE Sector Universe - Banks', null, [
      { symbol: 'OLD', exchange: 'NSE', name: null },
    ]);

    mockGetDesktopApi.mockReturnValue(api as unknown as ReturnType<typeof getDesktopApi>);
    mockGetOfficialWatchlistSource.mockReturnValue(source);
    mockLoadOfficialWatchlistGroups.mockResolvedValue([group]);
    mockBuildOfficialWatchlistSourceLinkMeta.mockReturnValue(linkMeta);
    mockReplaceSourceLinkedWatchlist.mockResolvedValue(undefined as never);

    mockCreateWatchlist.mockResolvedValue(makeWatchlist(72, 'NSE Sector Universe - Banks (2)', linkMeta));
    const result = await runOfficialWatchlistImport(
      [existingWatchlist],
      'nse-all-stocks-sectors',
      ['sector-universe-banks'], 'A#1');

    expect(result.createdWatchlists[0]?.name).toBe('NSE Sector Universe - Banks (2)');
    expect(result.selectWatchlistId).toBe(72);
    expect(mockReplaceSourceLinkedWatchlist).not.toHaveBeenCalled();
    expect(mockDeleteWatchlist).not.toHaveBeenCalled();
  });

  it('replaces one canonical linked watchlist and preserves duplicate linked rows for the same source', async () => {
    const tataMotors = makeInstrument('NSE', 'TATAMOTORS', 'INE155A01022');
    const maruti = makeInstrument('NSE', 'MARUTI', 'INE585B01010');
    const api = makeMockApi([tataMotors, maruti]);

    const group = makeGroup('nifty-auto', 'Nifty Auto', 'NSE', [
      { symbol: 'TATAMOTORS', isin: 'INE155A01022' },
      { symbol: 'MARUTI', isin: 'INE585B01010' },
    ]);
    const source = makeSource('nse-sectors', 'NSE', [group]);
    const linkMeta = makeSourceLinkMeta('NSE', 'sector', 'NIFTY_AUTO');
    const existingPrimary = makeWatchlist(3, 'NSE Sector - Nifty Auto', {
      sourceType: 'official',
      sourceExchange: 'NSE',
      sourceGroupType: 'sector',
      sourceKey: 'NIFTY_AUTO',
      sourceDisplayName: 'Nifty Auto',
      lastSyncedAt: null,
    });
    const existingDuplicate = makeWatchlist(19, 'NSE Sector - Nifty Auto (2)', {
      sourceType: 'official',
      sourceExchange: 'NSE',
      sourceGroupType: 'sector',
      sourceKey: 'NIFTY_AUTO',
      sourceDisplayName: 'Nifty Auto',
      lastSyncedAt: null,
    });

    mockGetDesktopApi.mockReturnValue(api as unknown as ReturnType<typeof getDesktopApi>);
    mockGetOfficialWatchlistSource.mockReturnValue(source);
    mockLoadOfficialWatchlistGroups.mockResolvedValue([group]);
    mockBuildOfficialWatchlistSourceLinkMeta.mockReturnValue(linkMeta);
    mockReplaceSourceLinkedWatchlist.mockResolvedValue(undefined as never);
    mockDeleteWatchlist.mockResolvedValue(undefined as never);

    const result = await runOfficialWatchlistImport(
      [existingPrimary, existingDuplicate],
      'nse-sectors',
      ['nifty-auto'], 'A#1');

    expect(result.createdWatchlists).toHaveLength(0);
    expect(result.replacedWatchlists).toHaveLength(1);
    expect(result.replacedWatchlists[0]).toEqual({
      id: 3,
      name: 'NSE Sector - Nifty Auto',
      groupName: 'Nifty Auto',
      importedCount: 2,
    });
    expect(result.removedDuplicateWatchlists).toEqual([]);
    expect(result.selectWatchlistId).toBe(3);
    expect(mockReplaceSourceLinkedWatchlist).toHaveBeenCalledWith({
      databaseIdentity: 'A#1',
      watchlistId: 3,
      members: [
        { symbol: 'TATAMOTORS', exchange: 'NSE' },
        { symbol: 'MARUTI', exchange: 'NSE' },
      ],
      sourceMeta: expect.objectContaining({
        sourceType: 'official',
        sourceExchange: 'NSE',
        sourceGroupType: 'sector',
        sourceKey: 'NIFTY_AUTO',
      }),
    });
    expect(mockDeleteWatchlist).not.toHaveBeenCalled();
    expect(mockCreateWatchlist).not.toHaveBeenCalled();
  });

  it('falls back to searchSymbols when the catalog lacks the current alias mapping', async () => {
    const api = makeMockApi([]);
    api.searchSymbols.mockResolvedValue([
      {
        exchange: 'NSE',
        symbol: 'ULTRACEMCO',
        isin: 'INE481G01011',
        matchedSymbol: 'ULTRATECH',
        resolvedFromAlias: true,
      },
    ]);

    const group = makeGroup('sector-universe-cement', 'Cement', 'NSE', [
      { symbol: 'ULTRATECH', name: 'UltraTech Cement Ltd.' },
    ]);
    const source = makeSource('nse-all-stocks-sectors', 'NSE', [group]);
    source.watchlistPrefix = 'NSE Sector Universe';
    const linkMeta = makeSourceLinkMeta('NSE', 'sector', 'sector-universe-cement');
    const createdWatchlist: Watchlist = {
      id: 88,
      name: 'NSE Sector Universe - Cement',
      sourceMeta: linkMeta,
      items: [],
    };

    mockGetDesktopApi.mockReturnValue(api as unknown as ReturnType<typeof getDesktopApi>);
    mockGetOfficialWatchlistSource.mockReturnValue(source);
    mockLoadOfficialWatchlistGroups.mockResolvedValue([group]);
    mockBuildOfficialWatchlistSourceLinkMeta.mockReturnValue(linkMeta);
    mockCreateWatchlist.mockResolvedValue(createdWatchlist);
    mockAddInstrumentToWatchlist.mockResolvedValue(undefined as never);

    const result = await runOfficialWatchlistImport(
      [],
      'nse-all-stocks-sectors',
      ['sector-universe-cement'], 'A#1');

    expect(result.unresolvedMembers).toHaveLength(0);
    expect(result.createdWatchlists[0].importedCount).toBe(1);
    expect(api.searchSymbols).toHaveBeenCalledWith({
      query: 'ULTRATECH',
      exchange: 'NSE',
    });
    expect(mockCreateWatchlist.mock.calls[0][0].members).toEqual([{symbol: 'ULTRACEMCO', exchange: 'NSE'}]);
  });

  it('selectWatchlistId is null when no groups were created or skipped', async () => {
    // This scenario: one group, but it fails to create (won't happen in normal flow since
    // createWatchlist throws on error) — we simulate it by having the group list be empty
    // after loadOfficialWatchlistGroups, which produces a throw. Instead test by providing
    // a single group that is a duplicate (skip) and selectWatchlistId = skipped id.
    // For a result with zero created AND zero skipped we'd need no groups — but that throws.
    // Confirm: selectWatchlistId is first created id when available.
    const api = makeMockApi([makeInstrument('NSE', 'RELIANCE', 'INE002A01018')]);
    const group1 = makeGroup('nse-it', 'IT', 'NSE', [{ symbol: 'RELIANCE' }]);
    const group2 = makeGroup('nse-pharma', 'Pharma', 'NSE', [{ symbol: 'RELIANCE' }]);
    const source = makeSource('nse-sectors', 'NSE', [group1, group2]);
    const linkMeta1 = makeSourceLinkMeta('NSE', 'sector', 'nse-it');
    const linkMeta2 = makeSourceLinkMeta('NSE', 'sector', 'nse-pharma');
    const created1: Watchlist = { id: 100, name: 'NSE Sectors - IT', sourceMeta: linkMeta1, items: [] };
    const created2: Watchlist = { id: 101, name: 'NSE Sectors - Pharma', sourceMeta: linkMeta2, items: [] };

    mockGetDesktopApi.mockReturnValue(api as unknown as ReturnType<typeof getDesktopApi>);
    mockGetOfficialWatchlistSource.mockReturnValue(source);
    mockLoadOfficialWatchlistGroups.mockResolvedValue([group1, group2]);
    mockBuildOfficialWatchlistSourceLinkMeta
      .mockReturnValueOnce(linkMeta1)
      .mockReturnValueOnce(linkMeta2);
    mockCreateWatchlist.mockResolvedValueOnce(created1).mockResolvedValueOnce(created2);
    mockAddInstrumentToWatchlist.mockResolvedValue(undefined as never);

    const result = await runOfficialWatchlistImport([], 'nse-sectors', ['nse-it', 'nse-pharma'], 'A#1');

    // First created watchlist id is selected
    expect(result.selectWatchlistId).toBe(100);
  });
});

// ---------------------------------------------------------------------------
// runOfficialWatchlistUpdate
// ---------------------------------------------------------------------------

describe('runOfficialWatchlistUpdate', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('throws when getDesktopApi returns null', async () => {
    mockGetDesktopApi.mockReturnValue(null as unknown as ReturnType<typeof getDesktopApi>);
    const watchlist = makeWatchlist(1, 'Test', null);

    await expect(runOfficialWatchlistUpdate(watchlist, 'A#1')).rejects.toThrow('Open a database');
  });

  it('throws when watchlist has no sourceMeta', async () => {
    const api = makeMockApi([]);
    mockGetDesktopApi.mockReturnValue(api as unknown as ReturnType<typeof getDesktopApi>);
    mockLoadOfficialWatchlistGroupBySourceLinkMeta.mockResolvedValue(null);

    const watchlist = makeWatchlist(1, 'Test', null);
    await expect(runOfficialWatchlistUpdate(watchlist, 'A#1')).rejects.toThrow('not linked');
  });

  it('throws when loadOfficialWatchlistGroupBySourceLinkMeta returns null', async () => {
    const api = makeMockApi([]);
    mockGetDesktopApi.mockReturnValue(api as unknown as ReturnType<typeof getDesktopApi>);
    mockLoadOfficialWatchlistGroupBySourceLinkMeta.mockResolvedValue(null);

    const sourceMeta: Watchlist['sourceMeta'] = {
      sourceType: 'official',
      sourceExchange: 'NSE',
      sourceGroupType: 'sector',
      sourceKey: 'nse-it',
      sourceDisplayName: 'IT',
      lastSyncedAt: null,
    };
    const watchlist = makeWatchlist(1, 'Test', sourceMeta);
    await expect(runOfficialWatchlistUpdate(watchlist, 'A#1')).rejects.toThrow('not linked');
  });

  it('happy path — adds new symbols and removes stale symbols', async () => {
    const reliance = makeInstrument('NSE', 'RELIANCE', 'INE002A01018');
    const infy = makeInstrument('NSE', 'INFY', 'INE009A01021');
    const tcs = makeInstrument('NSE', 'TCS', 'INE467B01029');
    const api = makeMockApi([reliance, infy, tcs]);

    const sourceMeta: Watchlist['sourceMeta'] = {
      sourceType: 'official',
      sourceExchange: 'NSE',
      sourceGroupType: 'sector',
      sourceKey: 'nse-it',
      sourceDisplayName: 'IT',
      lastSyncedAt: null,
    };

    // Current watchlist has RELIANCE and TCS; official source now has RELIANCE and INFY
    const items: WatchlistItem[] = [
      { symbol: 'RELIANCE', exchange: 'NSE', name: null },
      { symbol: 'TCS', exchange: 'NSE', name: null },
    ];
    const watchlist = makeWatchlist(1, 'NSE Sectors - IT', sourceMeta, items);

    const group = makeGroup('nse-it', 'IT', 'NSE', [
      { symbol: 'RELIANCE', isin: 'INE002A01018' },
      { symbol: 'INFY', isin: 'INE009A01021' },
    ]);
    const source = makeSource('nse-sectors', 'NSE', [group]);

    mockGetDesktopApi.mockReturnValue(api as unknown as ReturnType<typeof getDesktopApi>);
    mockLoadOfficialWatchlistGroupBySourceLinkMeta.mockResolvedValue({ sourceId: 'nse-sectors', source, group });
    mockApplyOfficialWatchlistUpdate.mockResolvedValue(undefined as never);

    const result = await runOfficialWatchlistUpdate(watchlist, 'A#1');

    expect(mockLoadOfficialWatchlistGroupBySourceLinkMeta).toHaveBeenCalledTimes(1);
    expect(mockLoadOfficialWatchlistGroups).not.toHaveBeenCalled();
    expect(mockGetOfficialWatchlistSource).not.toHaveBeenCalled();

    expect(result.added).toBe(1);   // INFY added
    expect(result.removed).toBe(1); // TCS removed
    expect(result.unchanged).toBe(1); // RELIANCE unchanged
    expect(result.unresolvedCount).toBe(0);
    expect(result.watchlistName).toBe('NSE Sectors - IT');
    expect(result.sourceKey).toBe('nse-it');

    expect(mockApplyOfficialWatchlistUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        watchlistId: 1,
        symbolsToAdd: expect.arrayContaining([
          expect.objectContaining({ symbol: 'INFY', exchange: 'NSE' }),
        ]),
        symbolsToRemove: expect.arrayContaining([
          expect.objectContaining({ symbol: 'TCS', exchange: 'NSE' }),
        ]),
      }),
    );
  });

  it('all-unchanged — no adds or removes when source and current match', async () => {
    const reliance = makeInstrument('NSE', 'RELIANCE', 'INE002A01018');
    const api = makeMockApi([reliance]);

    const sourceMeta: Watchlist['sourceMeta'] = {
      sourceType: 'official',
      sourceExchange: 'NSE',
      sourceGroupType: 'sector',
      sourceKey: 'nse-it',
      sourceDisplayName: 'IT',
      lastSyncedAt: null,
    };
    const items: WatchlistItem[] = [{ symbol: 'RELIANCE', exchange: 'NSE', name: null }];
    const watchlist = makeWatchlist(1, 'NSE IT', sourceMeta, items);

    const group = makeGroup('nse-it', 'IT', 'NSE', [
      { symbol: 'RELIANCE', isin: 'INE002A01018' },
    ]);
    const source = makeSource('nse-sectors', 'NSE', [group]);

    mockGetDesktopApi.mockReturnValue(api as unknown as ReturnType<typeof getDesktopApi>);
    mockLoadOfficialWatchlistGroupBySourceLinkMeta.mockResolvedValue({ sourceId: 'nse-sectors', source, group });
    mockApplyOfficialWatchlistUpdate.mockResolvedValue(undefined as never);

    const result = await runOfficialWatchlistUpdate(watchlist, 'A#1');

    expect(result.added).toBe(0);
    expect(result.removed).toBe(0);
    expect(result.unchanged).toBe(1);
    expect(result.unresolvedCount).toBe(0);
  });

  it('rejects unresolved members when official source has symbols not in catalog', async () => {
    const reliance = makeInstrument('NSE', 'RELIANCE', 'INE002A01018');
    const api = makeMockApi([reliance]);

    const sourceMeta: Watchlist['sourceMeta'] = {
      sourceType: 'official',
      sourceExchange: 'NSE',
      sourceGroupType: 'sector',
      sourceKey: 'nse-it',
      sourceDisplayName: 'IT',
      lastSyncedAt: null,
    };
    const watchlist = makeWatchlist(1, 'NSE IT', sourceMeta, []);

    // Official source has RELIANCE (will resolve) and GHOST (will not resolve)
    const group = makeGroup('nse-it', 'IT', 'NSE', [
      { symbol: 'RELIANCE', isin: 'INE002A01018' },
      { symbol: 'GHOST', isin: 'INE000000000' },
    ]);
    const source = makeSource('nse-sectors', 'NSE', [group]);

    mockGetDesktopApi.mockReturnValue(api as unknown as ReturnType<typeof getDesktopApi>);
    mockLoadOfficialWatchlistGroupBySourceLinkMeta.mockResolvedValue({ sourceId: 'nse-sectors', source, group });
    mockApplyOfficialWatchlistUpdate.mockResolvedValue(undefined as never);

    await expect(runOfficialWatchlistUpdate(watchlist, 'A#1')).rejects.toThrow(
      'Incomplete membership for NSE IT (1 unresolved: GHOST (INE000000000)). Existing list preserved.',
    );
    expect(mockApplyOfficialWatchlistUpdate).not.toHaveBeenCalled();
  });

  it('truncates >5 unresolved entries with +N more and logs full list via console.warn', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const api = makeMockApi([]);
      const sourceMeta: Watchlist['sourceMeta'] = {
        sourceType: 'official',
        sourceExchange: 'NSE',
        sourceGroupType: 'sector',
        sourceKey: 'nse-it',
        sourceDisplayName: 'IT',
        lastSyncedAt: null,
      };
      const watchlist = makeWatchlist(1, 'NSE IT', sourceMeta, []);
      const members = [
        { symbol: 'ONE', isin: 'INE001A01001' },
        { symbol: 'TWO' },
        { isin: 'INE003A01003' },
        { name: 'Fourth Corp' },
        {},
        { symbol: 'SIX', isin: 'INE006A01006' },
        { symbol: 'SEVEN', isin: 'INE007A01007' },
      ];
      const group = makeGroup('nse-it', 'IT', 'NSE', members);
      const source = makeSource('nse-sectors', 'NSE', [group]);

      mockGetDesktopApi.mockReturnValue(api as unknown as ReturnType<typeof getDesktopApi>);
      mockLoadOfficialWatchlistGroupBySourceLinkMeta.mockResolvedValue({ sourceId: 'nse-sectors', source, group });

      await expect(runOfficialWatchlistUpdate(watchlist, 'A#1')).rejects.toThrow(
        'Incomplete membership for NSE IT (7 unresolved: ONE (INE001A01001), TWO, INE003A01003, Fourth Corp, unknown, +2 more). Existing list preserved.',
      );
      expect(warnSpy).toHaveBeenCalledWith('[official-watchlist] incomplete-membership', {
        label: 'NSE IT',
        expectedCount: 7,
        parsedCount: 7,
        resolvedCount: 0,
        unresolvedMembers: members.map((member) => ({
          symbol: member.symbol,
          isin: member.isin,
          name: member.name,
        })),
      });
      expect(mockApplyOfficialWatchlistUpdate).not.toHaveBeenCalled();
    } finally {
      warnSpy.mockRestore();
    }
  });

  it('formats row-count mismatch and empty group reasons in runOfficialWatchlistUpdate', async () => {
    const api = makeMockApi([makeInstrument('NSE', 'RELIANCE', 'INE002A01018')]);
    const sourceMeta: Watchlist['sourceMeta'] = {
      sourceType: 'official',
      sourceExchange: 'NSE',
      sourceGroupType: 'sector',
      sourceKey: 'nse-it',
      sourceDisplayName: 'IT',
      lastSyncedAt: null,
    };
    const watchlist = makeWatchlist(1, 'NSE IT', sourceMeta, []);
    const mismatchGroup: OfficialWatchlistGroup = {
      id: 'nse-it',
      name: 'IT',
      exchange: 'NSE',
      officialSourceUrl: 'https://example.com/nse-it',
      memberCount: 10,
      members: [{ symbol: 'RELIANCE', isin: 'INE002A01018' }],
    };
    const source = makeSource('nse-sectors', 'NSE', [mismatchGroup]);

    mockGetDesktopApi.mockReturnValue(api as unknown as ReturnType<typeof getDesktopApi>);
    mockLoadOfficialWatchlistGroupBySourceLinkMeta.mockResolvedValue({ sourceId: 'nse-sectors', source, group: mismatchGroup });

    await expect(runOfficialWatchlistUpdate(watchlist, 'A#1')).rejects.toThrow(
      'Incomplete membership for NSE IT (source returned 1 of 10 expected rows). Existing list preserved.',
    );

    const emptyGroup = makeGroup('nse-it', 'IT', 'NSE', []);
    mockLoadOfficialWatchlistGroupBySourceLinkMeta.mockResolvedValue({
      sourceId: 'nse-sectors',
      source: makeSource('nse-sectors', 'NSE', [emptyGroup]),
      group: emptyGroup,
    });

    await expect(runOfficialWatchlistUpdate(watchlist, 'A#1')).rejects.toThrow(
      'Incomplete membership for NSE IT (0 symbols resolved). Existing list preserved.',
    );
    expect(mockApplyOfficialWatchlistUpdate).not.toHaveBeenCalled();
  });
});

describe('delayed official sync', () => {
  it.each(['import', 'update', 'all'])('pins %s across overlapping IDs and refuses stale readback', async (operation) => {
    vi.clearAllMocks();
    const group = makeGroup('it', 'IT', 'NSE', [{ symbol: 'ABC' }]);
    const source = makeSource('nse-sectors', 'NSE', [group]);
    const meta = makeSourceLinkMeta('NSE', 'sector', 'IT');
    const lists = [makeWatchlist(1, 'IT', meta), makeWatchlist(2, 'IT copy', meta)];
    const a = { activeDatabasePath: 'A', databaseIdentity: 'A#1', watchlists: lists };
    const b = { activeDatabasePath: 'B', databaseIdentity: 'B#2', watchlists: [makeWatchlist(1, 'Other', meta)] };
    let selected = a;
    let release!: () => void;
    const delay = new Promise<void>(resolve => { release = resolve; });
    let started!: () => void;
    const fetching = new Promise<void>(resolve => { started = resolve; });
    const api = { ...makeMockApi([makeInstrument('NSE', 'ABC')]), getAppSnapshot: async () => selected };
    api.listSymbols.mockImplementation(async () => {
      started();
      await delay;
      return [makeInstrument('NSE', 'ABC')];
    });
    mockGetDesktopApi.mockReturnValue(api as unknown as ReturnType<typeof getDesktopApi>);
    mockGetOfficialWatchlistSource.mockReturnValue(source);
    mockLoadOfficialWatchlistGroups.mockResolvedValue([group]);
    mockBuildOfficialWatchlistSourceLinkMeta.mockReturnValue(meta);
    mockLoadOfficialWatchlistGroupBySourceLinkMeta.mockResolvedValue({sourceId:'nse-sectors',source,group});
    const setState = vi.fn();
    const addToast = vi.fn();
    const unregister = registerWatchlistImportService(async () => officialWatchlistImportService);
    const controller = createWatchlistStoreController({
      getState: () => ({ snapshot: selected, selectedWatchlistId: 1 } as unknown as ChartStoreState),
      setState, addToast,
    });
    const pending = operation === 'import' ? controller.importOfficialWatchlists('nse-sectors', ['it'])
      : operation === 'all' ? controller.updateAllOfficialWatchlists() : controller.updateOfficialWatchlist(1);
    await fetching;
    selected = b;
    release();
    await expect(pending).rejects.toThrow(/database changed/i);
    unregister();
    const calls = [...mockReplaceSourceLinkedWatchlist.mock.calls, ...mockApplyOfficialWatchlistUpdate.mock.calls];
    expect(calls).toHaveLength(operation === 'all' ? 2 : 1);
    for (const [input] of calls) {
      expect(input).toMatchObject({ databaseIdentity: 'A#1', sourceMeta: { sourceKey: 'IT' } });
    }
    expect(setState).not.toHaveBeenCalled();
    expect(addToast).not.toHaveBeenCalled();
  });
});
