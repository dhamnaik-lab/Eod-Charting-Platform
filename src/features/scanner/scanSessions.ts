import type { DesktopApi } from '@/platform';
import type { BuiltDailySymbol } from '@/types/desktop';
import { resolveExchangeProfile } from '@/plugins/exchangeProfiles';
import { formatDailyScanDate } from './dailyScan';
import type { ScannerRunTarget } from './types';

/** What the database holds for the last two trading sessions of one exchange. */
export interface ExchangeSessions {
  latest: string;
  /** The trading day before `latest`; null when the exchange has no session list to tell from. */
  previous: string | null;
  /** Last bar date of the symbols that have no bar for `latest`, by symbol. */
  behind: ReadonlyMap<string, string>;
}

const LIST_LIMIT = 50_000;

/**
 * Reads which scanned symbols lack the latest session, so an older bar is never taken for
 * today's. Returns nothing for an exchange that cannot be read: the scan does not depend on it.
 */
export async function readScanSessions(
  api: Pick<DesktopApi, 'listRecentlyTradedSymbols'>,
  targets: readonly ScannerRunTarget[],
): Promise<Map<string, ExchangeSessions>> {
  const sessions = new Map<string, ExchangeSessions>();
  for (const exchange of new Set(targets.map((target) => target.exchange))) {
    if (sessions.has(exchange) || !exchange.trim()) continue;
    try {
      const request = { exchange, seriesFilter: 'all' as const, limit: LIST_LIMIT };
      const [current, twoSessions] = await Promise.all([
        api.listRecentlyTradedSymbols({ ...request, sessions: 1 }),
        api.listRecentlyTradedSymbols({ ...request, sessions: 2 }),
      ]);
      for (const cutoff of current.cutoffs) {
        if (!cutoff.latestDate) continue;
        const before = twoSessions.cutoffs.find((item) => item.exchange === cutoff.exchange);
        sessions.set(cutoff.exchange, {
          latest: cutoff.latestDate,
          previous:
            before?.basis === 'sessions' && before.cutoffDate && before.cutoffDate < cutoff.latestDate
              ? before.cutoffDate
              : null,
          behind: new Map(
            (current.excluded ?? [])
              .filter((item) => item.exchange === cutoff.exchange)
              .map((item) => [item.symbol, item.lastDate]),
          ),
        });
      }
    } catch {
      // Left out: the summary then says nothing about this exchange.
    }
  }
  return sessions;
}

const MAX_NAMED_SYMBOLS = 50;

/** One sentence for the summary and one line per exchange, with the symbols, for the warnings. */
export function describeTargetsBehind(
  targets: readonly ScannerRunTarget[],
  sessions: ReadonlyMap<string, ExchangeSessions>,
): { summary: string; warnings: string[] } {
  const summaries: string[] = [];
  const warnings: string[] = [];
  for (const [exchange, session] of sessions) {
    const behind = targets
      .filter((target) => target.exchange === exchange && session.behind.has(target.symbol))
      .map((target) => `${target.symbol} (${formatDailyScanDate(session.behind.get(target.symbol)!)})`);
    if (behind.length === 0) continue;
    const count = `${behind.length.toLocaleString('en-IN')} ${behind.length === 1 ? 'symbol has' : 'symbols have'}`;
    const day = formatDailyScanDate(session.latest);
    summaries.push(`${count} no bar for the latest ${exchange} session, ${day}: their matches are from an older day.`);
    warnings.push(`No ${exchange} bar for ${day}, with each last bar: ${nameSome(behind)}.`);
  }
  return { summary: summaries.join(' '), warnings };
}

export const BUILT_DAILY_TITLE =
  'These daily bars are built from intraday data or come from the broker. The app does not adjust them for splits or bonuses.';

/**
 * Reads which scanned symbols are read from daily bars built from intraday data. Returns nothing
 * when it cannot be read: the scan does not depend on it.
 */
export async function readBuiltDailySymbols(
  api: Pick<DesktopApi, 'listBuiltDailySymbols'>,
  targets: readonly ScannerRunTarget[],
): Promise<BuiltDailySymbol[]> {
  try {
    return await api.listBuiltDailySymbols({
      targets: targets.map(({ exchange, symbol }) => ({ exchange, symbol })),
    });
  } catch {
    return [];
  }
}

/** Joins what the summary and the warnings say about the daily bars that were scanned. */
export function describeScanData(
  targets: readonly ScannerRunTarget[],
  sessions: ReadonlyMap<string, ExchangeSessions>,
  builtDaily: readonly BuiltDailySymbol[],
  toDate?: string | null,
): { summary: string; warnings: string[] } {
  const behind = describeTargetsBehind(targets, sessions);
  const built = describeBuiltDaily(builtDaily, toDate);
  return {
    summary: [behind.summary, built.summary].filter(Boolean).join(' '),
    warnings: [...behind.warnings, ...built.warnings],
  };
}

function describeBuiltDaily(
  builtDaily: readonly BuiltDailySymbol[],
  toDate?: string | null,
): { summary: string; warnings: string[] } {
  if (builtDaily.length === 0) return { summary: '', warnings: [] };
  const name = (item: BuiltDailySymbol) => `${item.exchange}:${item.symbol}`;
  const warnings: string[] = [];
  const built = builtDaily.filter((item) => !item.brokerDays);
  if (built.length > 0) {
    warnings.push(
      `Scanned on daily bars built from intraday data, not adjusted for splits or bonuses: ${nameSome(built.map(name))}.`,
    );
  }
  for (const adjusted of [true, false]) {
    const ofBroker = builtDaily.filter((item) => item.brokerDays?.adjusted === adjusted);
    if (ofBroker.length === 0) continue;
    warnings.push(
      `Scanned on daily bars of ${ofBroker[0].brokerDays!.brokerName}, ${adjusted ? 'which adjusts them' : 'not adjusted'} for splits and bonuses: ${nameSome(ofBroker.map(name))}.`,
    );
  }
  const unfinished = builtDaily.filter((item) => item.unfinishedDate && (!toDate || item.unfinishedDate <= toDate));
  if (unfinished.length === 0) return { summary: '', warnings };
  const symbols = `${unfinished.length.toLocaleString('en-IN')} ${unfinished.length === 1 ? 'symbol' : 'symbols'}`;
  warnings.push(
    `Last day left out, because it was imported before the day was over: ${nameSome(
      unfinished.map((item) => `${name(item)} (${formatDailyScanDate(item.unfinishedDate!)})`),
    )}. Import the rest of the day and scan again. A day ends at the session times in Intraday Settings, or at midnight when none are set.`,
  );
  return {
    summary: `The last day of ${symbols} was left out, because it was imported before the day was over.`,
    warnings,
  };
}

function nameSome(names: readonly string[]): string {
  const rest = names.length - MAX_NAMED_SYMBOLS;
  return `${names.slice(0, MAX_NAMED_SYMBOLS).join(', ')}${rest > 0 ? ` and ${rest} more` : ''}`;
}

/** Says that a scan took the first symbols of a longer list, or nothing when it took them all. */
export async function describeSymbolCut(
  api: Pick<DesktopApi, 'listSymbols'>,
  options: { universeSource: string; exchange: string; maxSymbols: number },
  targetCount: number,
): Promise<string> {
  if (options.universeSource !== 'symbol-list' || targetCount < options.maxSymbols) return '';
  try {
    const listed = await api.listSymbols({
      exchange: options.exchange,
      limit: LIST_LIMIT,
      seriesFilter: resolveExchangeProfile(options.exchange).defaultScannerSeriesFilter ?? 'all',
    });
    if (listed.length <= targetCount) return '';
    return `This covered the first ${targetCount.toLocaleString('en-IN')} of ${listed.length.toLocaleString('en-IN')} symbols, A to Z. Raise Max symbols, or use a watchlist or the Daily Scan, for the rest.`;
  } catch {
    return '';
  }
}
