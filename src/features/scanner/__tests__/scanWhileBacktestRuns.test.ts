import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { BACKTEST_RUNNING_MESSAGE, runNativeOrTypeScriptScannerBatch, type NativeScannerRunDeps } from '@/features/scanner/nativeScannerRun';

// Backtester plan, section 6.8: a scan and a backtest do not run side by side, and the message
// says which one is running.

const refusal = { code: 'native-scan-run-already-active', message: 'A backtest is running; cancel it before starting a scan.' };
const scan = async (patch: Partial<NativeScannerRunDeps>, error: unknown = refusal) => {
  const runTypeScript = vi.fn(async () => ({ results: [], alertTriggers: [], errors: [], scannedSymbols: 1, cancelled: false }));
  const unsubscribe = vi.fn();
  const outcome = await runNativeOrTypeScriptScannerBatch(
    { targets: [{ exchange: 'NSE', symbol: 'TCS' }], scannerIds: ['chart_breakaway_gap'], lookbackBars: 250, evaluateHistory: false, alertRules: [] },
    { runTypeScript, start: async () => { throw error; }, subscribe: async () => unsubscribe, cancel: vi.fn(), ...patch },
  ).then((value) => ({ value, thrown: null }), (thrown: unknown) => ({ value: null, thrown }));
  return { ...outcome, runTypeScript, unsubscribe };
};

describe('a scan that is started while a backtest runs', () => {
  it('ends with that reason instead of running in TypeScript', async () => {
    const { thrown, runTypeScript, unsubscribe } = await scan({ isBacktestRunning: async () => true });
    expect(thrown).toEqual(new Error(BACKTEST_RUNNING_MESSAGE));
    expect(runTypeScript).not.toHaveBeenCalled();
    expect(unsubscribe).toHaveBeenCalled();
  });

  it('still runs in TypeScript beside another scan, after any other error, and where nothing asks', async () => {
    const isBacktestRunning = vi.fn(async () => true);
    expect((await scan({ isBacktestRunning: async () => false })).value?.backend).toBe('typescript-fallback');
    expect((await scan({ isBacktestRunning }, { code: 'other', message: 'x' })).value?.backend).toBe('typescript-fallback');
    expect(isBacktestRunning).not.toHaveBeenCalled();
    expect((await scan({})).value?.backend).toBe('typescript-fallback');
  });

  it('is asked by both scans of the Scanner window', () => {
    expect(readFileSync('src/components/ScannerWindow.tsx', 'utf8').match(/^\s+isBacktestRunning,$/gm)).toHaveLength(2);
    expect(readFileSync('src-tauri-shell/src/native_scanner/job.rs', 'utf8')).toContain('RUN_ALREADY_ACTIVE: &str = "native-scan-run-already-active"');
  });
});
