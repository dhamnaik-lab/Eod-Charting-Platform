import type { DesktopApi } from '@/platform';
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
    const named = behind.slice(0, MAX_NAMED_SYMBOLS).join(', ');
    const rest = behind.length - MAX_NAMED_SYMBOLS;
    warnings.push(`No ${exchange} bar for ${day}, with each last bar: ${named}${rest > 0 ? ` and ${rest} more` : ''}.`);
  }
  return { summary: summaries.join(' '), warnings };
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
