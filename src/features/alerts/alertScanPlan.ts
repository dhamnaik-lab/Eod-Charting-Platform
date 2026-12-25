import type { ScannerRunOutput, ScannerRunTarget } from '@/features/scanner/types';
import type { NativeScannerRunOutcome } from '@/features/scanner/nativeScannerRun';
import { isTooFewBarsWarning } from '@/features/scanner/scanWarnings';
import type { EodAlertRule } from './eodAlerts';

export interface AlertScanPass {
  targets: ScannerRunTarget[];
  rules: EodAlertRule[];
}

export interface AlertScanPlan {
  /** The chosen symbols, with every rule that applies to them. Absent when no rule applies to any symbol. */
  universe: AlertScanPass | null;
  /**
   * Symbols that have their own alerts but are not in `universe`. They are read on their own,
   * with only their own rules, so an "any scanned symbol" rule never fires for a symbol the
   * user did not choose.
   */
  ownSymbols: AlertScanPass | null;
  /** Enabled rules no pass can check, with the reason shown to the user. */
  notChecked: Array<{ rule: EodAlertRule; reason: string }>;
}

const keyOf = (exchange: unknown, symbol: unknown): string => `${normalize(exchange)}:${normalize(symbol)}`;
const normalize = (value: unknown): string => (typeof value === 'string' ? value.trim().toUpperCase() : '');

/**
 * Decides what "Run alert scan" reads. A rule for one symbol is checked on that symbol whatever
 * is chosen in the window; only rules for any scanned symbol follow the chosen universe.
 */
export function planAlertScan(rules: readonly EodAlertRule[], universe: readonly ScannerRunTarget[]): AlertScanPlan {
  const notChecked: AlertScanPlan['notChecked'] = [];
  const anySymbolRules: EodAlertRule[] = [];
  const ownSymbolRules: EodAlertRule[] = [];

  for (const rule of rules) {
    if (!rule.enabled) continue;
    if (rule.conditionType === 'pattern_stage') {
      notChecked.push({ rule, reason: 'pattern stage alerts are checked by the Daily Scan or a scan on the Run tab' });
    } else if (rule.conditionType === 'drawing' && rule.drawingStatus === 'missing') {
      notChecked.push({ rule, reason: 'its drawing was deleted' });
    } else if (rule.scope === 'any-scanned-symbol') {
      anySymbolRules.push(rule);
    } else if (normalize(rule.exchange) && normalize(rule.symbol)) {
      ownSymbolRules.push(rule);
    } else {
      notChecked.push({ rule, reason: 'it names no symbol' });
    }
  }

  const readsUniverse = anySymbolRules.length > 0 && universe.length > 0;
  if (anySymbolRules.length > 0 && !readsUniverse) {
    anySymbolRules.forEach((rule) => notChecked.push({ rule, reason: 'no symbols are chosen for the scan' }));
  }
  const universeByKey = new Map(universe.map((target) => [keyOf(target.exchange, target.symbol), target]));
  const extraTargets = new Map<string, ScannerRunTarget>();
  const universeOwnRules: EodAlertRule[] = [];
  const extraRules: EodAlertRule[] = [];
  for (const rule of ownSymbolRules) {
    const key = keyOf(rule.exchange, rule.symbol);
    const chosen = universeByKey.get(key);
    if (readsUniverse && chosen) {
      universeOwnRules.push(rule);
      continue;
    }
    extraRules.push(rule);
    if (!extraTargets.has(key)) {
      extraTargets.set(key, chosen ?? { exchange: rule.exchange!.trim(), symbol: rule.symbol!.trim() });
    }
  }

  return {
    universe: readsUniverse ? { targets: [...universe], rules: [...anySymbolRules, ...universeOwnRules] } : null,
    ownSymbols: extraRules.length > 0 ? { targets: [...extraTargets.values()], rules: extraRules } : null,
    notChecked,
  };
}

/**
 * Which of these rules had no chance to fire because their own symbol could not be read. An
 * "any scanned symbol" rule still ran on the other symbols, so it is not listed here.
 */
export function findRulesOnUnreadSymbols(
  rules: readonly EodAlertRule[],
  unreadTargets: ScannerRunOutput['unreadTargets'],
): AlertScanPlan['notChecked'] {
  const reasons = new Map((unreadTargets ?? []).map((target) => [keyOf(target.exchange, target.symbol), target]));
  return rules.flatMap((rule) => {
    const unread = rule.scope === 'current-chart' ? reasons.get(keyOf(rule.exchange, rule.symbol)) : undefined;
    return unread ? [{ rule, reason: `${unread.exchange}:${unread.symbol} was not read (${unread.reason})` }] : [];
  });
}

/**
 * Adds to the line of a symbol that could not be read that the alerts for any scanned symbol were
 * not checked on it. Those alerts count as checked, because they ran on the other symbols. An
 * alert for that one symbol has its own line. A short history is an answer, not a failed read.
 */
export function noteAlertsOnUnreadSymbols(
  errors: readonly string[],
  rules: readonly EodAlertRule[],
  unreadTargets: ScannerRunOutput['unreadTargets'],
): string[] {
  const hasRule = rules.some(
    (rule) => rule.enabled && rule.scope === 'any-scanned-symbol' && rule.conditionType !== 'pattern_stage',
  );
  if (!hasRule || !unreadTargets?.length) return [...errors];
  const lines = new Set(
    unreadTargets.flatMap(({ exchange, symbol, reason }) => [reason, `${exchange}:${symbol}: ${reason}`]),
  );
  return errors.map((error) =>
    lines.has(error) && !isTooFewBarsWarning(error)
      ? `${error.replace(/\.$/, '')}. Your alerts for any scanned symbol were not checked on it.`
      : error,
  );
}

/** The enabled rules that a Daily Scan or a Run really evaluated, for the record of checked days. */
export function selectCheckedAlertRules(
  rules: readonly EodAlertRule[],
  scan: {
    targets: readonly ScannerRunTarget[];
    scannerIds: readonly string[];
    includesChartPatterns: boolean;
    unreadTargets: ScannerRunOutput['unreadTargets'];
    notChecked: AlertScanPlan['notChecked'];
  },
): EodAlertRule[] {
  const targetKeys = new Set(scan.targets.map((target) => keyOf(target.exchange, target.symbol)));
  const missed = new Set(
    [...findRulesOnUnreadSymbols(rules, scan.unreadTargets), ...scan.notChecked].map(({ rule }) => rule.id),
  );
  return rules.filter((rule) => {
    if (!rule.enabled || missed.has(rule.id)) return false;
    if (rule.conditionType === 'drawing' && rule.drawingStatus === 'missing') return false;
    if (rule.conditionType === 'pattern_stage' && !scan.includesChartPatterns) return false;
    if (rule.conditionType === 'scanner_match' && rule.scannerId && !scan.scannerIds.includes(rule.scannerId)) return false;
    return rule.scope === 'any-scanned-symbol' || targetKeys.has(keyOf(rule.exchange, rule.symbol));
  });
}

/** One outcome for the status line. A TypeScript fallback in either pass is kept visible. */
export function mergeAlertScanOutputs(
  outputs: ReadonlyArray<ScannerRunOutput | NativeScannerRunOutcome>,
): ScannerRunOutput | NativeScannerRunOutcome {
  if (outputs.length === 1) return outputs[0]!;
  const calculatedTargets = outputs.flatMap((output) => output.calculatedTargets ?? []);
  const merged: ScannerRunOutput = {
    results: outputs.flatMap((output) => output.results),
    alertTriggers: outputs.flatMap((output) => output.alertTriggers),
    errors: outputs.flatMap((output) => output.errors),
    scannedSymbols: outputs.reduce((sum, output) => sum + output.scannedSymbols, 0),
    cancelled: outputs.some((output) => output.cancelled),
    ...(calculatedTargets.length > 0 ? { calculatedTargets } : {}),
  };
  const native = outputs.filter((output): output is NativeScannerRunOutcome => 'backend' in output);
  const fallback = native.find((output) => output.backend === 'typescript-fallback');
  if (fallback) {
    return { ...merged, backend: 'typescript-fallback', fallbackReason: fallback.fallbackReason };
  }
  if (outputs.length === 0 || native.length < outputs.length) return merged;
  const counts = native.flatMap((output) => (output.nativeCounts ? [output.nativeCounts] : []));
  const sum = (pick: (count: (typeof counts)[number]) => number) =>
    counts.reduce((total, count) => total + pick(count), 0);
  return {
    ...merged,
    backend: 'native',
    ...(counts.length === native.length
      ? {
          nativeCounts: {
            targets: sum((count) => count.targets),
            matched: sum((count) => count.matched),
            noMatch: sum((count) => count.noMatch),
            skipped: sum((count) => count.skipped),
            failed: sum((count) => count.failed),
          },
        }
      : {}),
  };
}

/** Says which alerts the scan covered, so an alert that was not checked never looks like a quiet one. */
export function formatAlertScanCoverage(options: {
  enabledRuleCount: number;
  notCheckedRuleIds: ReadonlySet<string>;
  ownSymbolCount: number;
}): string {
  const missed = options.notCheckedRuleIds.size;
  const checked = Math.max(0, options.enabledRuleCount - missed);
  const parts = [`Checked ${checked} of ${options.enabledRuleCount} enabled alert${options.enabledRuleCount === 1 ? '' : 's'}`];
  if (options.ownSymbolCount > 0) {
    parts.push(
      `including ${options.ownSymbolCount} symbol${options.ownSymbolCount === 1 ? '' : 's'} with ${options.ownSymbolCount === 1 ? 'its' : 'their'} own alerts`,
    );
  }
  const text = `${parts.join(', ')}.`;
  return missed > 0 ? `${text} ${missed} not checked: see the data warnings.` : text;
}

export function describeUncheckedAlert(rule: EodAlertRule, reason: string): string {
  return `Alert "${rule.name}" was not checked: ${reason.replace(/\.$/, '')}.`;
}
