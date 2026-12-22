import {
  getPluginScopedConfiguration,
  setPluginScopedConfiguration,
  type AppSettings,
} from '@/features/app/appSettingsService';
import { formatDailyScanDate } from '@/features/scanner/dailyScan';
import type { ExchangeSessions } from '@/features/scanner/scanSessions';
import type { EodAlertRule } from './eodAlerts';

/** Where the profile keeps the session through which each alert was last checked. */
export const ALERT_CHECK_LOG_PLUGIN_ID = 'eod.alerts';

type CheckLog = Record<string, string>;

export interface AlertCheckScope {
  /** The exchange of the chosen symbols, for rules on any scanned symbol. */
  exchange: string;
  /** Names the chosen symbols, so a rule is compared only with an earlier scan of the same ones. */
  universe: string;
}

function readLog(settings: AppSettings): CheckLog {
  const bag = getPluginScopedConfiguration(settings.pluginConfigurations, ALERT_CHECK_LOG_PLUGIN_ID);
  const log = bag.checkedThrough;
  if (!log || typeof log !== 'object' || Array.isArray(log)) return {};
  return Object.fromEntries(
    Object.entries(log).filter(([, date]) => typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date)),
  ) as CheckLog;
}

/** A price above or below a level still shows on the next scan; only events of one day can be missed. */
function canBeMissed(rule: EodAlertRule): boolean {
  return rule.conditionType !== 'price' || rule.operator === 'crosses_above' || rule.operator === 'crosses_below';
}

function entryFor(rule: EodAlertRule, scope: AlertCheckScope): { key: string; exchange: string } | null {
  if (!canBeMissed(rule)) return null;
  if (rule.scope === 'any-scanned-symbol') {
    return scope.universe ? { key: `${rule.id}|${scope.universe}`, exchange: scope.exchange } : null;
  }
  return rule.exchange ? { key: rule.id, exchange: rule.exchange } : null;
}

/**
 * Alerts look at the latest bar only, so a crossing on a day without a scan is not reported.
 * Names the alerts for which trading days passed since they were last checked.
 */
export function describeSkippedAlertDays(
  settings: AppSettings,
  rules: readonly EodAlertRule[],
  scope: AlertCheckScope,
  sessions: ReadonlyMap<string, ExchangeSessions>,
): string[] {
  const log = readLog(settings);
  const groups = new Map<string, { checked: string; latest: string; names: string[] }>();
  for (const rule of rules) {
    const entry = entryFor(rule, scope);
    const session = entry ? sessions.get(entry.exchange) : undefined;
    const checked = entry ? log[entry.key] : undefined;
    if (!session?.previous || !checked || checked >= session.previous) continue;
    const key = `${checked}|${session.latest}`;
    const group = groups.get(key) ?? { checked, latest: session.latest, names: [] };
    group.names.push(`"${rule.name}"`);
    groups.set(key, group);
  }
  return [...groups.values()].map(
    ({ checked, latest, names }) =>
      `Not checked on the trading days between ${formatDailyScanDate(checked)} and ${formatDailyScanDate(latest)}: ${names.join(', ')}. To check one of those days, set To date to it and run the alert scan.`,
  );
}

/** Settings with these alerts marked as checked through the latest session of their exchange. */
export function recordCheckedAlerts(
  settings: AppSettings,
  rules: readonly EodAlertRule[],
  scope: AlertCheckScope,
  sessions: ReadonlyMap<string, ExchangeSessions>,
): AppSettings {
  const before = readLog(settings);
  const ruleIds = new Set(settings.eodAlertRules.map((rule) => rule.id));
  const log = Object.fromEntries(Object.entries(before).filter(([key]) => ruleIds.has(key.split('|')[0]!)));
  for (const rule of rules) {
    const entry = entryFor(rule, scope);
    const latest = entry ? sessions.get(entry.exchange)?.latest : undefined;
    if (entry && latest && ruleIds.has(rule.id) && !(log[entry.key]! > latest)) log[entry.key] = latest;
  }
  if (JSON.stringify(log) === JSON.stringify(before)) return settings;
  return {
    ...settings,
    pluginConfigurations: setPluginScopedConfiguration(settings.pluginConfigurations, ALERT_CHECK_LOG_PLUGIN_ID, {
      checkedThrough: log,
    }),
  };
}
