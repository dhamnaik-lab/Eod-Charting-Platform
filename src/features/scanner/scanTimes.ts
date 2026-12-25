import type { NativeScannerRunOutcome } from '@/features/scanner/nativeScannerRun';

export interface ScanTimes {
  /** From the resolved symbols to the last alert. */
  totalMs: number;
  /** The scan itself, in Rust or in TypeScript. */
  scanMs: number;
  native?: NativeScannerRunOutcome['nativeTimes'];
  /** Chart patterns: scores, lifecycles and developing setups, read and calculated in TypeScript. */
  scoringMs: number;
  /** Alerts evaluated after the scan. */
  alertsMs: number;
}

export function formatDuration(milliseconds: number): string {
  const totalSeconds = Math.max(0, Math.round(milliseconds / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return minutes > 0 ? `${minutes}m ${seconds}s` : `${seconds}s`;
}

const formatStep = (milliseconds: number) => (milliseconds < 500 ? '<1s' : formatDuration(milliseconds));

/**
 * One line with the time of each step. The workers of the Rust scan read and calculate side by
 * side, so its duration is divided in proportion to the time they spent on each step.
 */
export function formatScanTimes({ totalMs, scanMs, native, scoringMs, alertsMs }: ScanTimes): string {
  const steps: Array<[string, number]> = [];
  let scanAlertsMs = 0;
  let measuredMs = scoringMs + alertsMs;
  const worked = native ? native.steps.readMs + native.steps.rulesMs + native.steps.alertsMs : 0;
  if (native && worked > 0) {
    const share = (stepMs: number) => (native.durationMs * stepMs) / worked;
    steps.push(['reading', share(native.steps.readMs)], ['rules', share(native.steps.rulesMs)]);
    scanAlertsMs = share(native.steps.alertsMs);
    measuredMs += native.durationMs;
  } else {
    steps.push([native ? 'scan' : 'scan in TypeScript', scanMs]);
    measuredMs += scanMs;
  }
  steps.push(['scoring', scoringMs], ['alerts', scanAlertsMs + alertsMs]);
  const otherMs = totalMs - measuredMs;
  if (otherMs >= 1000) steps.push(['other', otherMs]);
  const workers = native ? ` (${native.workers} ${native.workers === 1 ? 'worker' : 'workers'})` : '';
  return `Time ${formatStep(totalMs)}: ${steps.map(([name, ms]) => `${name} ${formatStep(ms)}`).join(', ')}${workers}.`;
}
