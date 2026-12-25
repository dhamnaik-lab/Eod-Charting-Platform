/**
 * Groups the warnings of a scan for the Warnings section. Warnings are plain text, so only
 * texts that are known to be harmless are set aside; every other text needs attention.
 */

export interface ScanWarningGroup {
  title: string;
  warnings: string[];
}

export interface GroupedScanWarnings {
  attention: string[];
  information: ScanWarningGroup[];
}

/** The texts of the native scan and of `scannerRunner.ts` for a symbol with a short history. */
const TOO_FEW_BARS =
  /^\S+:.+ has (?:fewer than 2 completed bars|no completed bars at or before the requested (?:window start|date)|\d+ completed bar\(s\); no selected rule (?:can be evaluated yet \(shortest needs \d+\)|has enough warm-up data))\.$/;
/** The text of `describeTargetsBehind`. */
const NO_LATEST_BAR = /^No (\S+) bar for (.+?), with each last bar: (.+)\.$/;
/** The text of `describeBuiltDaily`. */
const BUILT_DAILY = /^Scanned on daily bars built from intraday data, not adjusted for splits or bonuses: (.+)\.$/;

const CALCULATED_PRICES =
  /^Adjusted price file missing or out of date, so the adjusted prices were calculated from the raw file: (.+)\.$/;

/** One line that names every symbol scanned on calculated adjusted prices. */
export function describeCalculatedPrices(
  targets: ReadonlyArray<{ exchange: string; symbol: string }> | undefined,
): string[] {
  if (!targets?.length) return [];
  const names = [...new Set(targets.map((target) => `${target.exchange}:${target.symbol}`))];
  return [
    `Adjusted price file missing or out of date, so the adjusted prices were calculated from the raw file: ${names.join(', ')}.`,
  ];
}

export function isTooFewBarsWarning(warning: string): boolean {
  return TOO_FEW_BARS.test(warning);
}

export function groupScanWarnings(warnings: readonly string[]): GroupedScanWarnings {
  const attention: string[] = [];
  const tooFewBars: string[] = [];
  const information: ScanWarningGroup[] = [];
  for (const warning of warnings) {
    const behind = NO_LATEST_BAR.exec(warning);
    const built = BUILT_DAILY.exec(warning);
    const calculated = CALCULATED_PRICES.exec(warning);
    if (isTooFewBarsWarning(warning)) {
      tooFewBars.push(warning);
    } else if (behind) {
      const [, exchange, day, names] = behind;
      const count = countNames(names!);
      information.push({ title: `${symbols(count)} no ${exchange} bar for ${day}`, warnings: [warning] });
    } else if (built) {
      information.push({ title: `${symbols(countNames(built[1]!))} daily bars built from intraday data`, warnings: [warning] });
    } else if (calculated) {
      information.push({ title: `${symbols(countNames(calculated[1]!))} adjusted prices calculated from the raw file`, warnings: [warning] });
    } else {
      attention.push(warning);
    }
  }
  if (tooFewBars.length > 0) {
    information.unshift({ title: `${symbols(tooFewBars.length)} too few bars for this scan`, warnings: tooFewBars });
  }
  return { attention, information };
}

function symbols(count: number): string {
  return `${count.toLocaleString('en-IN')} ${count === 1 ? 'symbol has' : 'symbols have'}`;
}

/** Counts "A, B and 12 more", the form in which `scanSessions.ts` shortens a long list. */
function countNames(names: string): number {
  const more = / and (\d+) more$/.exec(names);
  const listed = more ? names.slice(0, more.index) : names;
  return listed.split(', ').length + (more ? Number(more[1]) : 0);
}
