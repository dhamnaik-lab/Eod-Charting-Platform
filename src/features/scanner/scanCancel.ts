// UX-24: a scan has two parts. The symbols are scanned first, and then the chart patterns found
// are scored. A Cancel during the scoring is a cancelled scan too, and must read as one.

/** The status of a scan that was cancelled while its chart patterns were scored. The matches stay. */
export function formatScoringCancelledStatus(matchCount: number): string {
  return `Scan cancelled while scoring chart patterns; ${matchCount} match${matchCount === 1 ? '' : 'es'} kept without scores.`;
}

/**
 * Whether the pattern stage alerts were evaluated in this run. They are evaluated from the scored
 * results, so a Cancel during the scoring leaves them unevaluated, and they must not be recorded
 * as checked for the day.
 */
export function patternStageAlertsWereChecked(selectedChartPatternCount: number, scoringCancelled: boolean): boolean {
  return selectedChartPatternCount > 0 && !scoringCancelled;
}
