import { describe, expect, it, vi } from 'vitest';
import type { CorporateActionImportRow, CorporateActionScanResultRow, CorporateActionValidationPlan } from '@/platform';
import { prepareCorporateActionPendingImports } from '../legacy/corporateActionImportOperations';

// FIXTURE rows. Symbols, dates and factors are invented.
function importRow(id: number): CorporateActionImportRow {
  return {
    id, exchange: 'NSE', source: 'OFFICIAL', sourceFile: null, symbol: `SYM${id}`, isin: null, bseScripCode: null,
    companyName: `Company ${id}`, purposeRaw: 'Split', exDate: '2026-09-01', recordDate: null, actionType: 'SPLIT',
    ratioNum: null, ratioDen: null, oldFaceValue: 10, newFaceValue: 5, cashAmount: null, factor: 2, priceFactor: 0.5,
    parseStatus: 'PARSED', reviewStatus: 'PENDING', message: null, approvedCorporateActionId: null,
    importedAt: '2026-09-01T00:00:00Z', approvedAt: null, evidenceCount: 1, evidenceSources: ['OFFICIAL'],
    latestEvidenceCapturedAt: null, latestEvidenceSourceLocator: null, latestEvidenceNote: null,
  };
}

function scanRow(importId: number, id = 1000 + importId): CorporateActionScanResultRow {
  return {
    id, scanRunId: 1, corporateActionImportId: importId, corporateActionId: null, symbol: `SYM${importId}`, exchange: 'NSE',
    scanStatus: 'MATCHED', prevTradeDate: '2026-08-31', exTradeDate: '2026-09-01', prevClose: 100, exOpen: 50, exClose: 51,
    expectedFactor: 2, actualOpenFactor: 2, actualCloseFactor: 1.96, confidence: 0.99, message: null,
    scannedAt: '2026-09-02T00:00:00Z',
  };
}

function plan(reuse: number[], recompute: number[], extra: Partial<CorporateActionValidationPlan> = {}): CorporateActionValidationPlan {
  return {
    rulesVersion: 'CA_VALIDATION_DEPENDENCY_V1', requested: reuse.length + recompute.length, reuse,
    recompute: recompute.map(importId => ({ importId, reasons: ['PRICE_WINDOW_CHANGED'] })),
    reused: reuse.length, recomputed: recompute.length, blocked: 0, failed: 0, fullRecheck: false, ...extra,
  };
}

function makeApi(ids: number[], options: {
  plan?: () => Promise<CorporateActionValidationPlan>;
  stored?: number[];
} = {}) {
  const rows = ids.map(importRow);
  return {
    listCorporateActionImports: vi.fn(async () => rows),
    listCorporateActionImportResolutionHints: vi.fn(async () => ({ requested: 0, hints: [], message: '' })),
    refreshCorporateActionImportClassifications: vi.fn(async (input: { importIds: number[] }) => input.importIds.map(importRow)),
    quickResolveCorporateActionImport: vi.fn(),
    runCorporateActionScan: vi.fn(async (input?: { importIds?: number[] | null } | null) => ({
      scanRun: null, results: (input?.importIds ?? []).map(id => scanRow(id, 2000 + id)),
    })),
    autoApproveCorporateActionImports: vi.fn(),
    getSetting: vi.fn(async () => null),
    planCorporateActionValidation: vi.fn(options.plan ?? (async () => plan([], ids))),
    recordCorporateActionValidationCheckpoints: vi.fn(async (input: { importIds: number[] }) => ({
      recorded: input.importIds.length, withoutResult: 0, totalCheckpoints: input.importIds.length,
    })),
    listCorporateActionScanResults: vi.fn(async (input?: { importIds?: number[] | null } | null) => ({
      scanRun: null,
      results: (input?.importIds ?? []).filter(id => (options.stored ?? ids).includes(id)).map(id => scanRow(id)),
    })),
  };
}

const scannedIds = (api: ReturnType<typeof makeApi>) =>
  api.runCorporateActionScan.mock.calls.flatMap(call => call[0]?.importIds ?? []);

describe('CA-06 incremental validation in Load & Validate', () => {
  it('keeps the earlier behaviour when reuse is not requested', async () => {
    const api = makeApi([1, 2, 3]);
    const result = await prepareCorporateActionPendingImports({ api, expectedDatabasePath: 'db', explicitApprovalOnly: true });
    expect(scannedIds(api)).toEqual([1, 2, 3]);
    expect(api.planCorporateActionValidation).not.toHaveBeenCalled();
    expect(api.recordCorporateActionValidationCheckpoints).not.toHaveBeenCalled();
    expect(result.validationReuse).toBeUndefined();
  });

  it('checks only what changed and still returns a result for every import', async () => {
    const api = makeApi([1, 2, 3, 4], { plan: async () => plan([1, 2, 4], [3]) });
    const result = await prepareCorporateActionPendingImports({
      api, expectedDatabasePath: 'db', explicitApprovalOnly: true, validationReuse: 'incremental',
    });
    expect(scannedIds(api)).toEqual([3]);
    expect(result.validationRows.map(row => row.corporateActionImportId).sort()).toEqual([1, 2, 3, 4]);
    expect(result.validationImportIds).toEqual([1, 2, 3, 4]);
    expect(result.validationReuse).toMatchObject({ mode: 'incremental', reused: 3, recomputed: 1, checkpointsRecorded: 1, planUnavailable: false });
    expect(api.recordCorporateActionValidationCheckpoints).toHaveBeenCalledWith({ expectedDatabasePath: 'db', importIds: [3] });
    expect(result.message).toContain('3 reused, 1 checked again');
    expect(result.complete).toBe(true);
    expect(api.autoApproveCorporateActionImports).not.toHaveBeenCalled();
  });

  it('checks an import again when its stored result cannot be found', async () => {
    // The plan says 1 and 2 are current, but the stored row for 2 is gone.
    const api = makeApi([1, 2], { plan: async () => plan([1, 2], []), stored: [1] });
    const result = await prepareCorporateActionPendingImports({
      api, expectedDatabasePath: 'db', explicitApprovalOnly: true, validationReuse: 'incremental',
    });
    expect(scannedIds(api)).toEqual([2]);
    expect(result.validationReuse).toMatchObject({ reused: 1, recomputed: 1 });
    expect(result.validationRows).toHaveLength(2);
  });

  it('ignores ids the plan was not asked about and checks everything when the plan fails', async () => {
    const foreign = makeApi([1, 2], { plan: async () => plan([1, 99], [2]) });
    await prepareCorporateActionPendingImports({
      api: foreign, expectedDatabasePath: 'db', explicitApprovalOnly: true, validationReuse: 'incremental',
    });
    expect(scannedIds(foreign)).toEqual([2]);

    const broken = makeApi([1, 2], { plan: async () => { throw new Error('plan unavailable'); } });
    const result = await prepareCorporateActionPendingImports({
      api: broken, expectedDatabasePath: 'db', explicitApprovalOnly: true, validationReuse: 'incremental',
    });
    expect(scannedIds(broken)).toEqual([1, 2]);
    expect(result.validationReuse).toMatchObject({ reused: 0, recomputed: 2, planUnavailable: true });
    expect(result.complete).toBe(true);
    expect(result.message).toContain('saved checks could not be read');
  });

  it('a full recheck reuses nothing and records fresh checkpoints', async () => {
    const api = makeApi([1, 2, 3]);
    const result = await prepareCorporateActionPendingImports({
      api, expectedDatabasePath: 'db', explicitApprovalOnly: true, validationReuse: 'full',
    });
    expect(api.planCorporateActionValidation).not.toHaveBeenCalled();
    expect(scannedIds(api)).toEqual([1, 2, 3]);
    expect(result.validationReuse).toMatchObject({ mode: 'full', reused: 0, recomputed: 3, checkpointsRecorded: 3 });
  });

  it('never reuses without a database context or in the legacy automatic mode', async () => {
    const noDatabase = makeApi([1]);
    await prepareCorporateActionPendingImports({
      api: noDatabase, expectedDatabasePath: '', explicitApprovalOnly: true, validationReuse: 'incremental',
    });
    expect(noDatabase.planCorporateActionValidation).not.toHaveBeenCalled();

    const legacy = makeApi([1]);
    const result = await prepareCorporateActionPendingImports({
      api: legacy, expectedDatabasePath: 'db', explicitApprovalOnly: false, validationReuse: 'incremental',
    });
    expect(legacy.planCorporateActionValidation).not.toHaveBeenCalled();
    expect(result.validationReuse).toBeUndefined();
  });

  it('a failed checkpoint write only means the next run checks again', async () => {
    const api = makeApi([1, 2]);
    api.recordCorporateActionValidationCheckpoints.mockRejectedValueOnce(new Error('settings write failed'));
    const result = await prepareCorporateActionPendingImports({
      api, expectedDatabasePath: 'db', explicitApprovalOnly: true, validationReuse: 'incremental',
    });
    expect(result.complete).toBe(true);
    expect(result.errors).toEqual([]);
    expect(result.validationReuse).toMatchObject({ recomputed: 2, checkpointsRecorded: 0 });
  });
});
