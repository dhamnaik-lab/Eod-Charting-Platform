import { describe, expect, it } from 'vitest';
import { formatScanTimes } from '@/features/scanner/scanTimes';

describe('the time line of a scan', () => {
  const native = { durationMs: 160_000, workers: 2, steps: { readMs: 48_000, rulesMs: 270_000, alertsMs: 2_000 } };

  it('divides the duration of the Rust scan by the time of its workers, not by their sum', () => {
    expect(formatScanTimes({ totalMs: 188_000, scanMs: 160_200, native, scoringMs: 20_000, alertsMs: 1_000 })).toBe(
      'Time 3m 8s: reading 24s, rules 2m 15s, scoring 20s, alerts 2s, other 7s (2 workers).',
    );
  });

  it('leaves out a short rest and says less than a second', () => {
    const quick = { durationMs: 1_000, workers: 1, steps: { readMs: 0, rulesMs: 900, alertsMs: 0 } };
    expect(formatScanTimes({ totalMs: 1_300, scanMs: 1_100, native: quick, scoringMs: 0, alertsMs: 0 })).toBe(
      'Time 1s: reading <1s, rules 1s, scoring <1s, alerts <1s (1 worker).',
    );
  });

  it('has one time for a scan in TypeScript, and for a Rust scan without step times', () => {
    expect(formatScanTimes({ totalMs: 800_000, scanMs: 780_000, scoringMs: 20_000, alertsMs: 0 })).toBe(
      'Time 13m 20s: scan in TypeScript 13m 0s, scoring 20s, alerts <1s.',
    );
    const none = { durationMs: 3_000, workers: 2, steps: { readMs: 0, rulesMs: 0, alertsMs: 0 } };
    expect(formatScanTimes({ totalMs: 3_000, scanMs: 3_000, native: none, scoringMs: 0, alertsMs: 0 })).toBe(
      'Time 3s: scan 3s, scoring <1s, alerts <1s (2 workers).',
    );
  });
});
