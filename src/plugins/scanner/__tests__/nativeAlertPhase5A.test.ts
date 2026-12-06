import { describe, expect, it, vi } from 'vitest';
import type { EodAlertRule, EodAlertTrigger } from '@/features/alerts/eodAlerts';
import {
  applyEodAlertTriggersToRules,
  appendEodAlertHistoryEvents,
  createEodAlertHistoryEvents,
} from '@/features/alerts/eodAlerts';
import {
  canPrecheckNativeAlertRules,
  canRunAlertScanNatively,
  canRunNatively,
  classifyNativeAlertRules,
  describeNativeUnsupportedScanners,
  formatAlertScanCompletionStatus,
  formatNativeScannerStatus,
  formatScannerCompletionStatus,
  runNativeOrTypeScriptScannerBatch,
  type NativeScannerRunDeps,
} from '@/plugins/scanner/nativeScannerRun';
import { ACTIVE_CUSTOM_SIGNAL_SCANNER_ID } from '@/plugins/scanner/signalScanners';
import {
  createNativeScannerCapabilitiesV1,
  type NativeScanCompleteEventV1,
  type NativeScanErrorEventV1,
  type NativeScanMatchBatchEventV1,
} from '@/features/scanner/nativeScanContract';
import type { ScannerRunOutput } from '@/plugins/scanner/types';

function makeRule(overrides: Partial<EodAlertRule>): EodAlertRule {
  return {
    id: 'rule-1',
    enabled: true,
    locked: true,
    name: 'Breakaway Gap match',
    scope: 'any-scanned-symbol',
    conditionType: 'scanner_match',
    frequency: 'once_per_symbol_date',
    exchange: null,
    symbol: null,
    scannerId: 'chart_breakaway_gap',
    scannerName: 'Breakaway Gap',
    message: '',
    lastTriggeredKey: null,
    lastTriggeredAt: null,
    triggeredKeys: [],
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

function tsOutput(overrides: Partial<ScannerRunOutput> = {}): ScannerRunOutput {
  return {
    results: [],
    alertTriggers: [],
    errors: [],
    scannedSymbols: 2,
    cancelled: false,
    ...overrides,
  };
}

function baseOptions(overrides: Record<string, unknown> = {}) {
  return {
    targets: [
      { exchange: 'NSE', symbol: 'INFY' },
      { exchange: 'NSE', symbol: 'TCS' },
    ],
    scannerIds: ['chart_breakaway_gap'],
    lookbackBars: 800,
    toDate: null,
    evaluateHistory: false,
    alertRules: [] as EodAlertRule[],
    ...overrides,
  } as Parameters<typeof runNativeOrTypeScriptScannerBatch>[0];
}

function createNativeHarness(config: {
  matches?: Array<{ exchange: string; symbol: string; ruleId: string; date: string; score?: number }>;
  cancelled?: boolean;
  error?: { code: string; message: string };
  databaseIdentity?: string;
} = {}) {
  const matches = config.matches ?? [
    { exchange: 'NSE', symbol: 'INFY', ruleId: 'chart_breakaway_gap', date: '2026-01-03', score: 88 },
    { exchange: 'NSE', symbol: 'TCS', ruleId: 'chart_breakaway_gap', date: '2026-01-02', score: 82 },
  ];
  const dbId = config.databaseIdentity ?? 'db#1';
  const runTypeScript = vi.fn(async () => tsOutput());
  const start = vi.fn<NonNullable<NativeScannerRunDeps['start']>>(async () => {
    setTimeout(() => {
      if (config.error) {
        onError?.({
          eventVersion: 1,
          runId: 'native-alert-run',
          sequence: 2,
          databaseIdentity: dbId,
          code: config.error.code,
          message: config.error.message,
          counts: { targets: 2, matched: 0, noMatch: 0, skipped: 0, failed: 2 },
          diagnostics: [],
        });
        return;
      }
      onComplete?.({
        eventVersion: 1,
        runId: 'native-alert-run',
        sequence: 2,
        databaseIdentity: dbId,
        cancelled: config.cancelled === true,
        durationMs: 10,
        counts: { targets: 2, matched: matches.length, noMatch: Math.max(0, 2 - matches.length), skipped: 0, failed: 0 },
        diagnostics: [],
      });
    }, 0);
    return {
      accepted: true as const,
      runId: 'native-alert-run',
      schemaVersion: 1 as const,
      databaseIdentity: dbId,
      workerCount: 2,
      totalTargets: 2,
    };
  });

  let onComplete: ((event: NativeScanCompleteEventV1) => void) | undefined;
  let onError: ((event: NativeScanErrorEventV1) => void) | undefined;

  const subscribe: NonNullable<NativeScannerRunDeps['subscribe']> = vi.fn(async (_runId, handlers) => {
    onComplete = handlers.onComplete;
    onError = handlers.onError;
    if (matches.length > 0) {
      const batch: NativeScanMatchBatchEventV1 = {
        eventVersion: 1,
        runId: 'native-alert-run',
        sequence: 1,
        databaseIdentity: dbId,
        matches,
      };
      handlers.onMatches?.(batch);
    }
    return () => undefined;
  });

  return {
    runTypeScript,
    start,
    subscribe,
    cancel: vi.fn(async () => ({ runId: 'native-alert-run', cancelRequested: true, alreadyFinished: false })),
    newRunId: () => 'native-alert-run',
  };
}

describe('WP-05 Phase 5A alert classification and precheck', () => {
  const targets = [
    { exchange: 'NSE', symbol: 'INFY' },
    { exchange: 'NSE', symbol: 'TCS' },
  ];

  it('ignores disabled rules, missing drawings, and out-of-scope current-chart rules', () => {
    const disabledPrice = makeRule({ id: 'r1', enabled: false, conditionType: 'price', value: 100 });
    const missingDrawing = makeRule({
      id: 'r2',
      conditionType: 'drawing',
      drawingKind: 'hline',
      drawingStatus: 'missing',
      scope: 'current-chart',
      exchange: 'NSE',
      symbol: 'INFY',
    });
    const outOfScopePrice = makeRule({
      id: 'r3',
      conditionType: 'price',
      scope: 'current-chart',
      exchange: 'nse',
      symbol: 'reliance',
      value: 2500,
    });

    const classified = classifyNativeAlertRules([disabledPrice, missingDrawing, outOfScopePrice], targets, false);
    expect(classified.scannerMatchRules).toEqual([]);
    expect(classified.unsupportedRules).toEqual([]);
  });

  it('fails closed on historical scanner_match and malformed rules while compiling valid bar alerts', () => {
    const inScopePrice = makeRule({
      id: 'r-price',
      conditionType: 'price',
      scope: 'current-chart',
      exchange: 'NSE',
      symbol: 'INFY',
      value: 1500,
    });
    const anyIndicator = makeRule({
      id: 'r-ind',
      conditionType: 'indicator',
      scope: 'any-scanned-symbol',
      indicatorLeft: 'rsi.14',
      indicatorValue: 70,
    });
    const scannerMatch = makeRule({ id: 'r-match' });
    const malformed = {} as EodAlertRule;

    expect(classifyNativeAlertRules([inScopePrice], targets, false).barAlertRules).toHaveLength(1);
    expect(classifyNativeAlertRules([anyIndicator], targets, false).barAlertRules).toHaveLength(1);
    expect(classifyNativeAlertRules([inScopePrice], targets, true).unsupportedRules).toHaveLength(1);
    expect(classifyNativeAlertRules([inScopePrice], targets, false, null).unsupportedRules).toHaveLength(1);
    expect(classifyNativeAlertRules([scannerMatch], targets, true).unsupportedRules).toHaveLength(1);
    expect(classifyNativeAlertRules([malformed], targets, false).unsupportedRules).toHaveLength(1);
    expect(canPrecheckNativeAlertRules([scannerMatch], false)).toBe(true);
    expect(canPrecheckNativeAlertRules([scannerMatch], true)).toBe(false);
    expect(canPrecheckNativeAlertRules([inScopePrice], false)).toBe(true);
    expect(canPrecheckNativeAlertRules([inScopePrice], true)).toBe(false);
    expect(canPrecheckNativeAlertRules([malformed], false)).toBe(false);
  });
});

describe('WP-05 Phase 5A native run alert execution', () => {
  it('runs natively when only disabled or out-of-scope alert rules exist', async () => {
    const harness = createNativeHarness();
    const outcome = await runNativeOrTypeScriptScannerBatch(
      baseOptions({
        alertRules: [
          makeRule({ id: 'disabled-price', enabled: false, conditionType: 'price', value: 100 }),
          makeRule({
            id: 'other-symbol-price',
            conditionType: 'price',
            scope: 'current-chart',
            exchange: 'NSE',
            symbol: 'RELIANCE',
            value: 2500,
          }),
        ],
      }),
      harness,
    );

    expect(outcome.backend).toBe('native');
    expect(harness.start).toHaveBeenCalledOnce();
    expect(harness.runTypeScript).not.toHaveBeenCalled();
    expect(outcome.results).toHaveLength(2);
    expect(outcome.alertTriggers).toEqual([]);
    expect(formatNativeScannerStatus(outcome, 2)).not.toContain('alert');
  });

  it('evaluates latest-only scanner_match alerts over accepted native results with exact suppression', async () => {
    const harness = createNativeHarness();
    const anyRule = makeRule({
      id: 'match-any',
      frequency: 'once_per_symbol_date',
      triggeredKeys: ['match-any:NSE:TCS:2026-01-02'],
    });
    const alreadyFiredOnce = makeRule({
      id: 'match-once-done',
      frequency: 'once_until_reset',
      lastTriggeredKey: 'match-once-done:NSE:INFY:2026-01-01',
      lastTriggeredAt: '2026-01-01T10:00:00.000Z',
    });
    const everyScanRule = makeRule({
      id: 'match-every',
      scope: 'current-chart',
      exchange: 'NSE',
      symbol: 'INFY',
      frequency: 'every_scan',
      triggeredKeys: ['match-every:NSE:INFY:2026-01-03'],
    });

    const outcome = await runNativeOrTypeScriptScannerBatch(
      baseOptions({ alertRules: [anyRule, alreadyFiredOnce, everyScanRule] }),
      harness,
    );

    expect(outcome.backend).toBe('native');
    expect(harness.runTypeScript).not.toHaveBeenCalled();
    expect(outcome.alertTriggers.map((t) => t.id)).toEqual([
      'match-any:NSE:INFY:2026-01-03',
      'match-every:NSE:INFY:2026-01-03',
    ]);
    expect(formatScannerCompletionStatus(outcome, 2)).toContain('2 alerts');

    // Persisting rule state flips once_per_symbol_date key so a second run suppresses it.
    const updatedRules = applyEodAlertTriggersToRules([anyRule, alreadyFiredOnce, everyScanRule], outcome.alertTriggers);
    const history = appendEodAlertHistoryEvents([], createEodAlertHistoryEvents(outcome.alertTriggers, '2026-01-03T12:00:00.000Z'));
    expect(history).toHaveLength(2);

    const secondHarness = createNativeHarness();
    const secondOutcome = await runNativeOrTypeScriptScannerBatch(
      baseOptions({ alertRules: updatedRules }),
      secondHarness,
    );
    expect(secondOutcome.backend).toBe('native');
    expect(secondOutcome.alertTriggers.map((t) => t.id)).toEqual(['match-every:NSE:INFY:2026-01-03']);
  });

  it('publishes zero alert triggers on cancelled native runs', async () => {
    const harness = createNativeHarness({ cancelled: true });
    const outcome = await runNativeOrTypeScriptScannerBatch(
      baseOptions({ alertRules: [makeRule({ id: 'match-cancel' })] }),
      harness,
    );

    expect(outcome.backend).toBe('native');
    expect(outcome.cancelled).toBe(true);
    expect(outcome.results).toEqual([]);
    expect(outcome.alertTriggers).toEqual([]);
  });

  it('discards alert triggers and skips TS fallback on database switch or ABA revision change', async () => {
    const harness = createNativeHarness({
      error: { code: 'native-scan-database-changed', message: 'Database changed.' },
    });
    const outcome = await runNativeOrTypeScriptScannerBatch(
      baseOptions({
        alertRules: [makeRule({ id: 'match-db' })],
        expectedDatabasePath: 'E:\\dbA',
        getActiveDatabasePath: () => 'E:\\dbA',
      }),
      harness,
    );

    expect(outcome.backend).toBe('native');
    expect(outcome.cancelled).toBe(true);
    expect(outcome.results).toEqual([]);
    expect(outcome.alertTriggers).toEqual([]);
    expect(harness.runTypeScript).not.toHaveBeenCalled();
  });

  it('falls back cleanly to TypeScript once on native error without double-emitting alerts', async () => {
    const tsTrigger: EodAlertTrigger = {
      id: 'match-fb:NSE:INFY:2026-01-03',
      ruleId: 'match-fb',
      ruleName: 'Breakaway Gap match',
      exchange: 'NSE',
      symbol: 'INFY',
      date: '2026-01-03',
      condition: 'Breakaway Gap match',
      triggerValue: 88,
      message: 'Breakaway Gap matched NSE:INFY',
      scannerId: 'chart_breakaway_gap',
      scannerName: 'Breakaway Gap',
      generatedAt: '2026-01-03T12:00:00.000Z',
    };
    const harness = createNativeHarness({
      error: { code: 'native-scan-io-error', message: 'Transient read error.' },
    });
    harness.runTypeScript.mockResolvedValueOnce(tsOutput({ alertTriggers: [tsTrigger] }));

    const outcome = await runNativeOrTypeScriptScannerBatch(
      baseOptions({ alertRules: [makeRule({ id: 'match-fb' })] }),
      harness,
    );

    expect(outcome.backend).toBe('typescript-fallback');
    expect(harness.runTypeScript).toHaveBeenCalledOnce();
    expect(outcome.alertTriggers).toEqual([tsTrigger]);
  });

  it('keeps All History scans with scanner_match alerts on TypeScript', async () => {
    const harness = createNativeHarness();
    const outcome = await runNativeOrTypeScriptScannerBatch(
      baseOptions({
        evaluateHistory: true,
        lookbackBars: null,
        alertRules: [makeRule({ id: 'match-history' })],
      }),
      harness,
    );

    expect(outcome.backend).toBe('typescript-fallback');
    expect(harness.start).not.toHaveBeenCalled();
    expect(harness.runTypeScript).toHaveBeenCalledOnce();
  });

  it('evaluates bar-level alerts natively when capability is advertised and hydrates with TS suppression', async () => {
    const harness = createNativeHarness();
    const priceRule = makeRule({
      id: 'price-infy',
      name: 'INFY close above 1500',
      conditionType: 'price',
      scope: 'current-chart',
      exchange: 'NSE',
      symbol: 'INFY',
      priceField: 'close',
      operator: 'above',
      value: 1500,
    });
    const matchRule = makeRule({
      id: 'match-any',
      conditionType: 'scanner_match',
      scope: 'any-scanned-symbol',
    });

    const outcome = await runNativeOrTypeScriptScannerBatch(
      baseOptions({ alertRules: [priceRule, matchRule] }),
      {
        ...harness,
        readCapabilities: async () => ({
          ...createNativeScannerCapabilitiesV1(2),
          barAlerts: { evaluatorVersion: 1, maxRules: 128, maxHits: 4096 },
        }),
        subscribe: async (_runId, handlers) => {
          handlers.onMatches?.({
            eventVersion: 1,
            runId: 'native-alert-run',
            sequence: 1,
            databaseIdentity: 'db#1',
            matches: [{ exchange: 'NSE', symbol: 'INFY', ruleId: 'chart_breakaway_gap', date: '2026-01-03', score: 90 }],
          });
          setTimeout(() => {
            handlers.onComplete?.({
              eventVersion: 1,
              runId: 'native-alert-run',
              sequence: 2,
              databaseIdentity: 'db#1',
              cancelled: false,
              durationMs: 8,
              counts: { targets: 2, matched: 1, noMatch: 1, skipped: 0, failed: 0 },
              diagnostics: [],
              barAlertHits: [
                { ruleId: 'price-infy', exchange: 'NSE', symbol: 'INFY', date: '2026-01-03', triggerValue: 1525.5 },
              ],
            });
          }, 0);
          return () => undefined;
        },
      },
    );

    expect(outcome.backend).toBe('native');
    expect(harness.start).toHaveBeenCalledOnce();
    expect(harness.start.mock.calls[0]?.[1]?.barAlerts?.rules).toHaveLength(1);
    expect(outcome.alertTriggers.map((t) => t.id)).toEqual([
      'price-infy:NSE:INFY:2026-01-03',
      'match-any:NSE:INFY:2026-01-03',
    ]);
    expect(outcome.alertTriggers[0]?.condition).toBe('Close above 1500');
  });

  it('falls back wholly to TypeScript when executable lacks barAlerts capability or returns a forged hit', async () => {
    const priceRule = makeRule({
      id: 'price-infy',
      conditionType: 'price',
      scope: 'current-chart',
      exchange: 'NSE',
      symbol: 'INFY',
      priceField: 'close',
      operator: 'above',
      value: 1500,
    });
    const harnessOld = createNativeHarness();
    const oldOutcome = await runNativeOrTypeScriptScannerBatch(
      baseOptions({ alertRules: [priceRule] }),
      {
        ...harnessOld,
        readCapabilities: async () => createNativeScannerCapabilitiesV1(2),
      },
    );
    expect(oldOutcome.backend).toBe('typescript-fallback');
    expect(harnessOld.start).not.toHaveBeenCalled();

    // Forged hit: must fall back WITHOUT calling onResultChunk.
    const chunked: unknown[] = [];
    const harnessForged = createNativeHarness();
    const forgedOutcome = await runNativeOrTypeScriptScannerBatch(
      baseOptions({ alertRules: [priceRule], onResultChunk: (c: unknown) => chunked.push(c) }),
      {
        ...harnessForged,
        readCapabilities: async () => ({
          ...createNativeScannerCapabilitiesV1(2),
          barAlerts: { evaluatorVersion: 1, maxRules: 128, maxHits: 4096 },
        }),
        subscribe: async (_runId, handlers) => {
          handlers.onMatches?.({
            eventVersion: 1,
            runId: 'native-alert-run',
            sequence: 1,
            databaseIdentity: 'db#1',
            matches: [{ exchange: 'NSE', symbol: 'INFY', ruleId: 'chart_breakaway_gap', date: '2026-01-03', score: 90 }],
          });
          setTimeout(() => {
            handlers.onComplete?.({
              eventVersion: 1,
              runId: 'native-alert-run',
              sequence: 2,
              databaseIdentity: 'db#1',
              cancelled: false,
              durationMs: 8,
              counts: { targets: 2, matched: 1, noMatch: 1, skipped: 0, failed: 0 },
              diagnostics: [],
              barAlertHits: [
                { ruleId: 'unrequested-rule', exchange: 'NSE', symbol: 'INFY', date: '2026-01-03', triggerValue: 1525.5 },
              ],
            });
          }, 0);
          return () => undefined;
        },
      },
    );
    expect(forgedOutcome.backend).toBe('typescript-fallback');
    expect(chunked).toEqual([]);
    expect(harnessForged.runTypeScript).toHaveBeenCalledOnce();
  });

  it('WP-05 Phase 5C: canRunAlertScanNatively gates alert-only, native scanner_match, All History, and custom-signal rules', () => {
    const priceRule = makeRule({
      id: 'price-1',
      conditionType: 'price',
      priceField: 'close',
      operator: 'above',
      value: 100,
    });
    const scannerRule = makeRule({
      id: 'match-1',
      conditionType: 'scanner_match',
      scannerId: 'chart_breakaway_gap',
    });

    expect(canRunAlertScanNatively([], [priceRule], 250)).toBe(true);
    expect(canRunAlertScanNatively(['chart_breakaway_gap'], [scannerRule, priceRule], 250)).toBe(true);
    expect(canRunAlertScanNatively([], [priceRule], null)).toBe(false);
    expect(canRunAlertScanNatively(['chart_breakaway_gap'], [scannerRule], null)).toBe(false);
    expect(canRunAlertScanNatively([ACTIVE_CUSTOM_SIGNAL_SCANNER_ID], [scannerRule], 250)).toBe(false);
    expect(canRunAlertScanNatively(['unknown_ts_scanner'], [scannerRule], 250)).toBe(false);
    expect(
      canRunAlertScanNatively(
        [],
        [makeRule({ id: 'bad', conditionType: 'price', value: Number.NaN })],
        250,
      ),
    ).toBe(false);
  });

  it('WP-05 Phase 5C: executes dedicated alert-only runs natively when alertOnly capability is advertised', async () => {
    const priceRule = makeRule({
      id: 'price-infy',
      conditionType: 'price',
      scope: 'current-chart',
      exchange: 'NSE',
      symbol: 'INFY',
      priceField: 'close',
      operator: 'above',
      value: 1500,
    });
    const harness = createNativeHarness();
    const outcome = await runNativeOrTypeScriptScannerBatch(
      baseOptions({ scannerIds: [], alertRules: [priceRule] }),
      {
        ...harness,
        readCapabilities: async () => ({
          ...createNativeScannerCapabilitiesV1(2),
          barAlerts: { evaluatorVersion: 1, maxRules: 128, maxHits: 4096, alertOnly: true },
        }),
        subscribe: async (_runId, handlers) => {
          setTimeout(() => {
            handlers.onComplete?.({
              eventVersion: 1,
              runId: 'native-alert-run',
              sequence: 1,
              databaseIdentity: 'db#1',
              cancelled: false,
              durationMs: 6,
              counts: { targets: 2, matched: 0, noMatch: 2, skipped: 0, failed: 0 },
              diagnostics: [],
              barAlertHits: [
                { ruleId: 'price-infy', exchange: 'NSE', symbol: 'INFY', date: '2026-01-03', triggerValue: 1525.5 },
              ],
            });
          }, 0);
          return () => undefined;
        },
      },
    );

    expect(outcome.backend).toBe('native');
    expect(harness.start).toHaveBeenCalledOnce();
    expect(harness.start.mock.calls[0]?.[0]?.rules).toEqual([]);
    expect(harness.start.mock.calls[0]?.[1]?.barAlerts?.rules).toHaveLength(1);
    expect(outcome.results).toEqual([]);
    expect(outcome.alertTriggers.map((t) => t.id)).toEqual(['price-infy:NSE:INFY:2026-01-03']);
    expect(formatAlertScanCompletionStatus(outcome, 2)).toBe(
      'Native alert scan: 2 symbols; 1 alert triggered.',
    );
  });

  it('WP-05 Phase 5C: alert-only runs fall back cleanly on older shells, All History, or out-of-scope rules', async () => {
    const priceRule = makeRule({
      id: 'price-infy',
      conditionType: 'price',
      scope: 'current-chart',
      exchange: 'NSE',
      symbol: 'INFY',
      priceField: 'close',
      operator: 'above',
      value: 1500,
    });

    // Older Phase 5B shell advertising barAlerts without alertOnly: true.
    const harnessNoAlertOnly = createNativeHarness();
    const noAlertOnlyOutcome = await runNativeOrTypeScriptScannerBatch(
      baseOptions({ scannerIds: [], alertRules: [priceRule] }),
      {
        ...harnessNoAlertOnly,
        readCapabilities: async () => ({
          ...createNativeScannerCapabilitiesV1(2),
          barAlerts: { evaluatorVersion: 1, maxRules: 128, maxHits: 4096 },
        }),
      },
    );
    expect(noAlertOnlyOutcome.backend).toBe('typescript-fallback');
    expect(harnessNoAlertOnly.start).not.toHaveBeenCalled();
    expect(formatAlertScanCompletionStatus(noAlertOnlyOutcome, 2)).toContain(
      'Used the TypeScript scanner backend.',
    );

    // All History (lookbackBars: null) must stay on TypeScript.
    const harnessHistory = createNativeHarness();
    const historyOutcome = await runNativeOrTypeScriptScannerBatch(
      baseOptions({ scannerIds: [], lookbackBars: null, alertRules: [priceRule] }),
      harnessHistory,
    );
    expect(historyOutcome.backend).toBe('typescript-fallback');
    expect(harnessHistory.start).not.toHaveBeenCalled();

    // Out-of-scope current-chart rule with no other bar alerts falls back cleanly without empty Rust batch.
    const outOfScopeRule = makeRule({
      id: 'price-other',
      conditionType: 'price',
      scope: 'current-chart',
      exchange: 'NSE',
      symbol: 'SBIN',
      priceField: 'close',
      operator: 'above',
      value: 500,
    });
    const harnessOutOfScope = createNativeHarness();
    const outOfScopeOutcome = await runNativeOrTypeScriptScannerBatch(
      baseOptions({ scannerIds: [], alertRules: [outOfScopeRule] }),
      harnessOutOfScope,
    );
    expect(outOfScopeOutcome.backend).toBe('typescript-fallback');
    expect(harnessOutOfScope.start).not.toHaveBeenCalled();
  });

  it('WP-05 Phase 5C: formatAlertScanCompletionStatus preserves TS wording and native cancel/incomplete formats', () => {
    expect(formatAlertScanCompletionStatus(tsOutput({ scannedSymbols: 5 }), 5)).toBe(
      'Alert scan checked 5 symbols; 0 alerts triggered.',
    );
    expect(formatAlertScanCompletionStatus(tsOutput({ scannedSymbols: 2, cancelled: true }), 5)).toBe(
      'Alert scan cancelled after 2 symbols.',
    );
    expect(
      formatAlertScanCompletionStatus(
        {
          backend: 'native',
          results: [],
          alertTriggers: [],
          errors: [],
          scannedSymbols: 4,
          cancelled: true,
          nativeCounts: { targets: 4, matched: 0, noMatch: 2, skipped: 2, failed: 0 },
        },
        4,
      ),
    ).toBe('Native alert scan cancelled. 4 target symbols (2 skipped, 0 failed).');
    expect(
      formatAlertScanCompletionStatus(
        {
          backend: 'native',
          results: [],
          alertTriggers: [],
          errors: ['NSE:SHORT has fewer than 2 completed bars.'],
          scannedSymbols: 2,
          cancelled: false,
          nativeCounts: { targets: 2, matched: 0, noMatch: 1, skipped: 1, failed: 0 },
        },
        2,
      ),
    ).toBe('Native alert scan (incomplete): 2 symbols; 0 alerts triggered; 1 skipped; 1 diagnostic.');
  });

  it('WP-07A1: pre-gates lookbackBars > 5000 cleanly to TypeScript for normal and alert-only scans', async () => {
    const priceRule = makeRule({
      id: 'price-infy',
      conditionType: 'price',
      scope: 'current-chart',
      exchange: 'NSE',
      symbol: 'INFY',
      priceField: 'close',
      operator: 'above',
      value: 1500,
    });

    expect(canRunNatively(['gap_up'], undefined, false, 5000)).toBe(true);
    expect(canRunNatively(['gap_up'], undefined, false, 5001)).toBe(false);
    expect(canRunNatively(['chart_common_gap'], undefined, false, 5001)).toBe(false);
    expect(canRunNatively(['chart_common_gap'], undefined, true, null)).toBe(true);
    expect(describeNativeUnsupportedScanners(['gap_up'], false, 5001)).toContain('5,000 bars');

    expect(canRunAlertScanNatively([], [priceRule], 5000)).toBe(true);
    expect(canRunAlertScanNatively([], [priceRule], 5001)).toBe(false);

    const harnessScan = createNativeHarness();
    const scanOutcome = await runNativeOrTypeScriptScannerBatch(
      baseOptions({ scannerIds: ['gap_up'], lookbackBars: 5001, alertRules: [] }),
      harnessScan,
    );
    expect(scanOutcome.backend).toBe('typescript-fallback');
    expect(scanOutcome.fallbackReason).toContain('5,000 bars');
    expect(harnessScan.start).not.toHaveBeenCalled();

    const harnessAlertOnly = createNativeHarness();
    const alertOnlyOutcome = await runNativeOrTypeScriptScannerBatch(
      baseOptions({ scannerIds: [], lookbackBars: 5001, alertRules: [priceRule] }),
      harnessAlertOnly,
    );
    expect(alertOnlyOutcome.backend).toBe('typescript-fallback');
    expect(alertOnlyOutcome.fallbackReason).toContain('5,000 bars');
    expect(harnessAlertOnly.start).not.toHaveBeenCalled();
  });
});
