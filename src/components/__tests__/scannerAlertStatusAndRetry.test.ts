import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { formatTypeScriptFallbackProgress } from '@/features/scanner/nativeScannerRun';

const read = (path: string) => readFileSync(path, 'utf8').replace(/\r\n/g, '\n');
const source = read('src/components/ScannerWindow.tsx');
const section = (start: string, end: string) => {
  const from = source.indexOf(start);
  const to = source.indexOf(end, from + start.length);
  expect(from, start).toBeGreaterThan(-1);
  expect(to, end).toBeGreaterThan(from);
  return source.slice(from, to);
};

describe('Alerts section: the alert scan says what happened where it was started', () => {
  const alerts = section("{activeSection === 'alerts' ? (\n            <div style={alertSectionStackStyle}>", "{activeSection === 'library' ? (");

  it('shows the whole status line under the Run alert scan button', () => {
    const status = alerts.indexOf('data-testid="scanner-alert-status"');
    expect(status).toBeGreaterThan(alerts.indexOf("'Run alert scan'"));
    expect(status).toBeLessThan(alerts.indexOf('data-testid="scanner-pattern-stage-alert"'));
    expect(alerts).toContain('role="status" style={alertStatusStyle}');
    const style = section('const alertStatusStyle', '};');
    expect(style).not.toContain('nowrap');
    expect(style).not.toContain('ellipsis');
  });

  it('opens the Warnings section, as Results does, and lists the warnings only there', () => {
    expect(alerts).toContain("renderWarningsButton('scanner-alert-warnings')");
    const button = section('const renderWarningsButton', '  return (\n    <FloatingWindow');
    expect(button).toContain('groupedWarnings.attention.length > 0 ? (');
    expect(button).toContain("setActiveSection('warnings')");
    const warnings = section("{activeSection === 'warnings' ? (", "{activeSection === 'library' ? (");
    expect(warnings).toContain('<ScannerWarningsSection');
    expect(source.match(/<ScannerWarningsSection/g)).toHaveLength(1);
  });
});

describe('TypeScript scan in place of the native one', () => {
  it('names the scanner first, then the progress, then the reason', () => {
    expect(formatTypeScriptFallbackProgress('It was incomplete.')).toBe('Using the TypeScript scanner. It was incomplete.');
    expect(formatTypeScriptFallbackProgress('It was incomplete.', 'Scanning 1/9...'))
      .toBe('Using the TypeScript scanner. Scanning 1/9... It was incomplete.');
    expect(formatTypeScriptFallbackProgress(undefined)).toBe('Using the TypeScript scanner.');
  });

  it.each([
    ['const handleRun = async', 'const handleRunAlertScan = async'],
    ['const handleRunAlertScan = async', 'const showDailyChartForResult'],
  ])('reports at once and keeps reporting, but not over a cancellation (%s)', (start, end) => {
    const run = section(start, end);
    const fallback = run.slice(run.indexOf('runTypeScript: (reason) => {'));
    const notice = fallback.indexOf('setStatus(formatTypeScriptFallbackProgress(reason));');
    const scan = fallback.indexOf('return runCoreEodScannerBatch(api, {');
    expect(notice).toBeGreaterThan(-1);
    expect(scan).toBeGreaterThan(notice);
    expect(fallback.slice(scan)).toMatch(/^[^;]*?onProgress: /);
    expect(run).toMatch(/if \(!?shouldCancel\(\)\) (return|setStatus)/);
  });
});

it('recognizes the texts that Rust gives for a target with fewer than two bars', () => {
  // `isTooShortSignalSkip` compares whole texts. A changed text brings back the second full scan.
  expect(read('src-tauri-shell/src/native_scanner/custom_signals.rs')).toContain('"{} has fewer than 2 completed bars."');
  const scan = read('src-tauri-shell/src/native_scanner/scan.rs');
  expect(scan).toContain('"{} has no completed bars at or before the requested window start."');
  expect(scan).toContain('"{} has {} completed bar(s); no selected rule can be evaluated yet (shortest needs {needed})."');
});
