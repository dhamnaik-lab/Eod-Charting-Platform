import { pluginHost } from '@/plugins/hostRuntime';
import {
  getDesktopApi,
  type DesktopApi,
  type InstrumentKey,
  type InstrumentSummary,
  type Watchlist,
} from '@/platform';
import {
  applyOfficialWatchlistUpdate,
  createWatchlist,
  replaceSourceLinkedWatchlist,
} from '@/features/watchlists/watchlistService';
import {
  buildOfficialWatchlistSourceLinkMeta,
  getOfficialWatchlistSource,
  loadOfficialWatchlistGroupBySourceLinkMeta,
  loadOfficialWatchlistGroups,
  type OfficialWatchlistSourceId,
} from '@/plugins/india-bhavcopy/watchlists/officialWatchlistProviders';
import {
  buildOfficialWatchlistLookupMaps,
  buildUniqueWatchlistName,
  instrumentSymbolKey,
  instrumentIsinKey,
  normalizeLookupToken,
  officialWatchlistSourceSignature,
  pickOfficialWatchlistSearchCandidate,
  resolveOfficialWatchlistMember,
} from '@/plugins/india-bhavcopy/watchlists/officialWatchlistResolver';

export interface OfficialImportCreatedEntry {
  id: number;
  name: string;
  groupName: string;
  importedCount: number;
}

export interface OfficialImportReplacedEntry {
  id: number;
  name: string;
  groupName: string;
  importedCount: number;
}

export interface OfficialImportSkippedEntry {
  id: number;
  name: string;
  groupName: string;
}

export interface OfficialImportRemovedDuplicateEntry {
  id: number;
  name: string;
  groupName: string;
}

export interface OfficialImportUnresolvedEntry {
  groupName: string;
  symbol?: string;
  isin?: string;
  name?: string;
}

export interface OfficialImportResult {
  createdWatchlists: OfficialImportCreatedEntry[];
  replacedWatchlists: OfficialImportReplacedEntry[];
  skippedExistingWatchlists: OfficialImportSkippedEntry[];
  removedDuplicateWatchlists: OfficialImportRemovedDuplicateEntry[];
  unresolvedMembers: OfficialImportUnresolvedEntry[];
  /** id to select after import — first created, then first replaced, then first skipped */
  selectWatchlistId: number | null;
}

export interface OfficialUpdateResult {
  watchlistName: string;
  sourceKey: string | null | undefined;
  added: number;
  removed: number;
  unchanged: number;
  unresolvedCount: number;
}

function normalizeWatchlistName(name: string): string {
  return name.trim().toLowerCase();
}

function chooseCanonicalOfficialWatchlist(
  watchlists: Watchlist[],
  requestedName: string,
): Watchlist {
  return [...watchlists].sort((left, right) => {
    const leftExactName = normalizeWatchlistName(left.name) === normalizeWatchlistName(requestedName);
    const rightExactName = normalizeWatchlistName(right.name) === normalizeWatchlistName(requestedName);
    if (leftExactName !== rightExactName) {
      return leftExactName ? -1 : 1;
    }
    return left.id - right.id;
  })[0];
}

interface UnresolvedMemberRef {
  symbol?: string;
  isin?: string;
  name?: string;
}

interface IncompleteMembershipDetails {
  expectedCount: number;
  parsedCount: number;
  resolvedCount: number;
  unresolvedMembers: readonly UnresolvedMemberRef[];
}

const MAX_UNRESOLVED_DISPLAY = 5;

function formatUnresolvedMember(member: UnresolvedMemberRef): string {
  const symbol = member.symbol?.trim();
  const isin = member.isin?.trim();
  const name = member.name?.trim();
  if (symbol && isin) {
    return `${symbol} (${isin})`;
  }
  return symbol || isin || name || 'unknown';
}

function formatIncompleteMembershipError(
  label: string,
  tail: string,
  details: IncompleteMembershipDetails,
): string {
  const { expectedCount, parsedCount, resolvedCount, unresolvedMembers } = details;
  if (unresolvedMembers.length > 0) {
    console.warn('[official-watchlist] incomplete-membership', {
      label,
      expectedCount,
      parsedCount,
      resolvedCount,
      unresolvedMembers,
    });
    const preview = unresolvedMembers
      .slice(0, MAX_UNRESOLVED_DISPLAY)
      .map(formatUnresolvedMember)
      .join(', ');
    const remaining = unresolvedMembers.length - MAX_UNRESOLVED_DISPLAY;
    const suffix = remaining > 0 ? `, +${remaining} more` : '';
    return `Incomplete membership for ${label} (${unresolvedMembers.length} unresolved: ${preview}${suffix}). ${tail}`;
  }
  if (expectedCount !== parsedCount) {
    return `Incomplete membership for ${label} (source returned ${parsedCount} of ${expectedCount} expected rows). ${tail}`;
  }
  return `Incomplete membership for ${label} (0 symbols resolved). ${tail}`;
}

type SearchResultsCache = Map<string, Promise<InstrumentSummary[]>>;

function officialWatchlistSearchCacheKey(exchange: 'NSE' | 'BSE', query: string): string {
  return `${exchange}:${query.trim().toUpperCase()}`;
}

async function getCachedSearchResults(
  api: DesktopApi,
  exchange: 'NSE' | 'BSE',
  query: string,
  searchResultsCache: SearchResultsCache,
): Promise<InstrumentSummary[]> {
  const cacheKey = officialWatchlistSearchCacheKey(exchange, query);
  const cachedResult = searchResultsCache.get(cacheKey);
  if (cachedResult) {
    return cachedResult;
  }

  const pendingResult = api
    .searchSymbols({ query, exchange })
    .catch(() => [] satisfies InstrumentSummary[]);
  searchResultsCache.set(cacheKey, pendingResult);
  return pendingResult;
}

async function resolveOfficialWatchlistMemberWithFallback(
  api: DesktopApi,
  exchange: 'NSE' | 'BSE',
  member: Parameters<typeof resolveOfficialWatchlistMember>[1],
  lookupMaps: ReturnType<typeof buildOfficialWatchlistLookupMaps>,
  searchResultsCache: SearchResultsCache,
): Promise<InstrumentSummary | null> {
  const directMatch = resolveOfficialWatchlistMember(
    exchange,
    member,
    lookupMaps.bySymbol,
    lookupMaps.byIsin,
    lookupMaps.byName,
  );
  if (directMatch) {
    return directMatch;
  }

  const isin = normalizeLookupToken(member.isin);
  if (isin && lookupMaps.byIsin.has(instrumentIsinKey(exchange, isin))) return null;
  const fallbackQueries = [member.symbol, member.name]
    .map((value) => value?.trim())
    .filter((value): value is string => Boolean(value));

  for (const query of fallbackQueries) {
    const candidates = await getCachedSearchResults(api, exchange, query, searchResultsCache);
    const fallbackMatch = pickOfficialWatchlistSearchCandidate(exchange, member, candidates);
    if (fallbackMatch) {
      return fallbackMatch;
    }
  }

  return null;
}

async function requireProvider(api: DesktopApi) {
  if (!pluginHost.isPluginActive('india-bhavcopy')) throw new Error('India Bhavcopy provider unavailable.');
  const capabilities = await api.getRuntimeCapabilities?.({ forceRefresh: true });
  if (!capabilities?.plugins.some(plugin => plugin.id === 'india-bhavcopy')
    || capabilities.degradedPlugins.includes('india-bhavcopy')) {
    throw new Error('India Bhavcopy provider unavailable.');
  }
}

export async function runOfficialWatchlistImport(
  existingWatchlists: Watchlist[],
  sourceId: OfficialWatchlistSourceId,
  groupIds: string[],
  databaseIdentity: string,
): Promise<OfficialImportResult> {
  const api = getDesktopApi();
  if (!api) {
    throw new Error('Open a database before importing watchlist groups.');
  }

  await requireProvider(api);
  const source = getOfficialWatchlistSource(sourceId);
  if (!source) {
    throw new Error('The selected watchlist source is unavailable.');
  }

  const groups = await loadOfficialWatchlistGroups(sourceId, groupIds);
  if (!groups.length) {
    throw new Error('No watchlist groups were selected for import.');
  }

  const instrumentCatalog = await api.listSymbols({ exchange: source.exchange, limit: 50000 });
  const lookupMaps = buildOfficialWatchlistLookupMaps(instrumentCatalog);
  const searchResultsCache = new Map<string, Promise<InstrumentSummary[]>>();

  const existingNames = new Set(
    (existingWatchlists ?? []).map((watchlist) => normalizeWatchlistName(watchlist.name)),
  );
  const existingOfficialWatchlistsBySignature = new Map<string, Watchlist[]>();
  (existingWatchlists ?? []).forEach((watchlist) => {
    const signature = officialWatchlistSourceSignature(watchlist.sourceMeta);
    if (signature) {
      const sameSourceWatchlists = existingOfficialWatchlistsBySignature.get(signature) ?? [];
      sameSourceWatchlists.push(watchlist);
      existingOfficialWatchlistsBySignature.set(signature, sameSourceWatchlists);
    }
  });

  const createdWatchlists: OfficialImportCreatedEntry[] = [];
  const replacedWatchlists: OfficialImportReplacedEntry[] = [];
  const skippedExistingWatchlists: OfficialImportSkippedEntry[] = [];
  const removedDuplicateWatchlists: OfficialImportRemovedDuplicateEntry[] = [];
  const unresolvedMembers: OfficialImportUnresolvedEntry[] = [];

  const prepared = [];
  for (const group of groups) {
    const requestedName = `${source.watchlistPrefix} - ${group.name}`;
    const unresolvedBefore = unresolvedMembers.length;
    const sourceMetaTemplate = buildOfficialWatchlistSourceLinkMeta(sourceId, group, null);
    const sourceSignature = officialWatchlistSourceSignature(sourceMetaTemplate);
    const syncedAt = new Date().toISOString();
    const sourceMeta = {
      ...sourceMetaTemplate,
      lastSyncedAt: syncedAt,
    };
    const resolvedMembers = new Map<string, InstrumentKey>();

    for (const member of group.members) {
      const resolvedInstrument = await resolveOfficialWatchlistMemberWithFallback(
        api,
        source.exchange,
        member,
        lookupMaps,
        searchResultsCache,
      );
      if (!resolvedInstrument) {
        unresolvedMembers.push({
          groupName: group.name,
          symbol: member.symbol,
          isin: member.isin,
          name: member.name,
        });
        continue;
      }

      const instrumentKey = instrumentSymbolKey(
        resolvedInstrument.exchange,
        resolvedInstrument.symbol,
      );
      resolvedMembers.set(instrumentKey, {
        symbol: resolvedInstrument.symbol,
        exchange: resolvedInstrument.exchange,
      });
    }

    const groupUnresolved = unresolvedMembers.slice(unresolvedBefore);
    if (!group.members.length || group.memberCount !== group.members.length || groupUnresolved.length > 0) {
      throw new Error(
        formatIncompleteMembershipError(group.name, 'Import cancelled before writing.', {
          expectedCount: group.memberCount,
          parsedCount: group.members.length,
          resolvedCount: resolvedMembers.size,
          unresolvedMembers: groupUnresolved,
        }),
      );
    }
    prepared.push({ group, requestedName, sourceMeta, sourceSignature, importedMembers: [...resolvedMembers.values()] });
  }

  for (const { group, requestedName, sourceMeta, sourceSignature, importedMembers } of prepared) {
    if (!pluginHost.isPluginActive('india-bhavcopy')) throw new Error('India Bhavcopy provider unavailable.');
    const linkedWatchlists = sourceSignature
      ? [...(existingOfficialWatchlistsBySignature.get(sourceSignature) ?? [])]
      : [];
    if (linkedWatchlists.length) {
      const replaceTarget = chooseCanonicalOfficialWatchlist(linkedWatchlists, requestedName);
      await replaceSourceLinkedWatchlist({
        databaseIdentity,
        watchlistId: replaceTarget.id,
        members: importedMembers,
        sourceMeta,
      });

      replacedWatchlists.push({
        id: replaceTarget.id,
        name: replaceTarget.name,
        groupName: group.name,
        importedCount: importedMembers.length,
      });
      console.info('[official-watchlist-import] watchlist-replaced', {
        sourceId,
        group: group.name,
        watchlistId: replaceTarget.id,
        watchlistName: replaceTarget.name,
        symbolCount: importedMembers.length,
      });
      continue;
    }

    const watchlistName = buildUniqueWatchlistName(requestedName, existingNames);
    const watchlist = await createWatchlist({ name: watchlistName, databaseIdentity, members: importedMembers }, sourceMeta);
    if (sourceSignature) {
      existingOfficialWatchlistsBySignature.set(sourceSignature, [{
        ...watchlist,
        sourceMeta,
        items: [],
      }]);
    }

    createdWatchlists.push({
      id: watchlist.id,
      name: watchlistName,
      groupName: group.name,
      importedCount: importedMembers.length,
    });
    console.info('[official-watchlist-import] watchlist-created', {
      sourceId,
      group: group.name,
      watchlistName,
      symbolCount: importedMembers.length,
    });
  }

  return {
    createdWatchlists,
    replacedWatchlists,
    skippedExistingWatchlists,
    removedDuplicateWatchlists,
    unresolvedMembers,
    selectWatchlistId:
      createdWatchlists[0]?.id ??
      replacedWatchlists[0]?.id ??
      skippedExistingWatchlists[0]?.id ??
      null,
  };
}

export async function runOfficialWatchlistUpdate(watchlist: Watchlist, databaseIdentity: string): Promise<OfficialUpdateResult> {
  const api = getDesktopApi();
  if (!api) {
    throw new Error('Open a database before updating an imported watchlist.');
  }

  await requireProvider(api);
  const sourceMeta = watchlist.sourceMeta;
  const resolvedSource = sourceMeta
    ? await loadOfficialWatchlistGroupBySourceLinkMeta(sourceMeta)
    : null;
  if (!sourceMeta || !resolvedSource) {
    throw new Error('The selected watchlist is not linked to a supported source.');
  }

  const instrumentCatalog = await api.listSymbols({ exchange: resolvedSource.source.exchange, limit: 50000 });
  const lookupMaps = buildOfficialWatchlistLookupMaps(instrumentCatalog);
  const searchResultsCache = new Map<string, Promise<InstrumentSummary[]>>();
  const unresolvedMembers: Array<{ symbol?: string; isin?: string; name?: string }> = [];
  const resolvedMembers = new Map<string, InstrumentKey>();

  for (const member of resolvedSource.group.members) {
    const resolvedInstrument = await resolveOfficialWatchlistMemberWithFallback(
      api,
      resolvedSource.source.exchange,
      member,
      lookupMaps,
      searchResultsCache,
    );

    if (!resolvedInstrument) {
      unresolvedMembers.push({
        symbol: member.symbol,
        isin: member.isin,
        name: member.name,
      });
      continue;
    }

    const instrumentKey = instrumentSymbolKey(
      resolvedInstrument.exchange,
      resolvedInstrument.symbol,
    );
    resolvedMembers.set(instrumentKey, {
      symbol: resolvedInstrument.symbol,
      exchange: resolvedInstrument.exchange,
    });
  }

  if (!resolvedMembers.size || resolvedSource.group.memberCount !== resolvedSource.group.members.length || unresolvedMembers.length) {
    throw new Error(
      formatIncompleteMembershipError(watchlist.name, 'Existing list preserved.', {
        expectedCount: resolvedSource.group.memberCount,
        parsedCount: resolvedSource.group.members.length,
        resolvedCount: resolvedMembers.size,
        unresolvedMembers,
      }),
    );
  }

  const currentMembers = new Map<string, InstrumentKey>();
  watchlist.items.forEach((item) => {
    currentMembers.set(instrumentSymbolKey(item.exchange, item.symbol), {
      symbol: item.symbol,
      exchange: item.exchange,
    });
  });

  const symbolsToAdd = [...resolvedMembers.entries()]
    .filter(([key]) => !currentMembers.has(key))
    .map(([, instrument]) => instrument);
  const symbolsToRemove = [...currentMembers.entries()]
    .filter(([key]) => !resolvedMembers.has(key))
    .map(([, instrument]) => instrument);
  const unchangedCount = [...resolvedMembers.keys()].filter((key) => currentMembers.has(key)).length;
  const lastSyncedAt = new Date().toISOString();

  if (!pluginHost.isPluginActive('india-bhavcopy')) throw new Error('India Bhavcopy provider unavailable.');
  await applyOfficialWatchlistUpdate({
    databaseIdentity,
    sourceMeta,
    watchlistId: watchlist.id,
    expectedMembers: [...resolvedMembers.values()],
    symbolsToAdd,
    symbolsToRemove,
    lastSyncedAt,
  });

  console.info('[official-watchlist-update] summary', {
    watchlistName: watchlist.name,
    sourceKey: sourceMeta.sourceKey,
    added: symbolsToAdd.length,
    removed: symbolsToRemove.length,
    unchanged: unchangedCount,
    unresolved: unresolvedMembers.length,
  });

  return {
    watchlistName: watchlist.name,
    sourceKey: sourceMeta.sourceKey,
    added: symbolsToAdd.length,
    removed: symbolsToRemove.length,
    unchanged: unchangedCount,
    unresolvedCount: unresolvedMembers.length,
  };
}
