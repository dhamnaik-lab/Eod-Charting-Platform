import type { DesktopApi } from '@/platform';
import { mapEodRowsToScannerBars, type ScannerRunRequest, type ScannerRunTarget } from '@/features/scanner/types';
import {
  evaluateDrawingEodAlertRules,
  type EodAlertRule,
  type EodAlertTrigger,
} from './eodAlerts';

/** How far back a line's own symbol is read when the line starts before the scan's look-back. */
export const LINE_ALERT_HISTORY_BARS = 5000;

export interface LineAlertHistoryOutput {
  alertTriggers: EodAlertTrigger[];
  notChecked: Array<{ rule: EodAlertRule; reason: string }>;
}

type LineAlertHistoryRequest = Pick<
  ScannerRunRequest,
  | 'targets'
  | 'lookbackBars'
  | 'toDate'
  | 'priceBasis'
  | 'includeDividendAdjustments'
  | 'includeRightsAdjustments'
  | 'databasePath'
  | 'shouldCancel'
> & { alertRules: readonly EodAlertRule[] };

/**
 * Checks sloped-line alerts whose line starts or ends before the bars the scan read. Both scan
 * backends leave those alone, because a line cannot be placed without its own bars. Only the
 * symbols that have such a line are read again, on the same prices and to the same date.
 */
export async function checkLineAlertsBeyondLookback(
  api: Pick<DesktopApi, 'getEodData'>,
  request: LineAlertHistoryRequest,
): Promise<LineAlertHistoryOutput> {
  const output: LineAlertHistoryOutput = { alertTriggers: [], notChecked: [] };
  const targets = new Map<string, ScannerRunTarget>(
    request.targets.map((target) => [instrumentKey(target.exchange, target.symbol), target]),
  );
  const rulesByTarget = new Map<ScannerRunTarget, EodAlertRule[]>();
  for (const rule of request.alertRules) {
    const target = isDatedLineRule(rule) ? targets.get(instrumentKey(rule.exchange, rule.symbol)) : undefined;
    if (target) rulesByTarget.set(target, [...(rulesByTarget.get(target) ?? []), rule]);
  }

  const adjusted = request.priceBasis === 'adjusted';
  const depth = request.lookbackBars === null ? null : Math.max(LINE_ALERT_HISTORY_BARS, request.lookbackBars);
  for (const [target, rules] of rulesByTarget) {
    if (request.shouldCancel?.()) break;
    try {
      const data = await api.getEodData({
        symbol: target.symbol,
        exchange: target.exchange,
        to: request.toDate || undefined,
        databasePath: request.databasePath ?? undefined,
        ...(adjusted
          ? {
              adjusted: true,
              includeDividendAdjustments: request.includeDividendAdjustments ?? false,
              includeRightsAdjustments: request.includeRightsAdjustments ?? true,
            }
          : {}),
      });
      const bars = mapEodRowsToScannerBars(target.symbol, data.bars, depth);
      if (bars.length < 2) {
        rules.forEach((rule) =>
          output.notChecked.push({ rule, reason: `${target.exchange}:${target.symbol} has fewer than 2 daily bars` }),
        );
        continue;
      }
      const scannedFrom = request.lookbackBars === null ? 0 : Math.max(0, bars.length - Math.max(2, request.lookbackBars));
      const indexByDate = new Map(bars.map((bar, index) => [bar.date, index]));
      const olderLines: EodAlertRule[] = [];
      for (const rule of rules) {
        const dates = [rule.drawingStartDate, rule.drawingEndDate].filter((date): date is string => Boolean(date));
        const missingDate = dates.find((date) => !indexByDate.has(date));
        if (missingDate) {
          output.notChecked.push({
            rule,
            reason: `its line is placed by the bar of ${missingDate}, which is not in the daily bars read (${bars[0]!.date} to ${bars[bars.length - 1]!.date})`,
          });
        } else if (dates.some((date) => indexByDate.get(date)! < scannedFrom)) {
          olderLines.push(rule);
        }
      }
      output.alertTriggers.push(
        ...evaluateDrawingEodAlertRules(olderLines, { exchange: target.exchange, symbol: target.symbol, bars }),
      );
    } catch (error) {
      const reason = error instanceof Error ? error.message : 'the symbol could not be read';
      rules.forEach((rule) =>
        output.notChecked.push({ rule, reason: `${target.exchange}:${target.symbol} could not be read (${reason})` }),
      );
    }
  }
  return output;
}

function isDatedLineRule(rule: EodAlertRule): boolean {
  return (
    rule.enabled &&
    rule.conditionType === 'drawing' &&
    rule.scope === 'current-chart' &&
    rule.drawingStatus !== 'missing' &&
    (rule.drawingKind === 'trendline' || rule.drawingKind === 'ray') &&
    Boolean(rule.drawingStartDate || rule.drawingEndDate)
  );
}

function instrumentKey(exchange: unknown, symbol: unknown): string {
  const normalize = (value: unknown) => (typeof value === 'string' ? value.trim().toUpperCase() : '');
  return `${normalize(exchange)}:${normalize(symbol)}`;
}
