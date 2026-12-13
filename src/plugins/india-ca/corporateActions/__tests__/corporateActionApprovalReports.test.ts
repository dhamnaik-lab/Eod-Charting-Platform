import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { APPROVAL_HISTORY_PAGE_SIZE, appendApprovalHistoryPage, describeDividendDispatchFailure, formatApprovalTime } from '../legacy/corporateActionApprovalReports';

import { beginApprovalReport, outcomeIds, readApprovalReport, reconcileUnknown, refreshDividendCharts, saveApprovalReport, type ApprovalReport } from '../legacy/corporateActionApprovalReports';
import type { CorporateActionImportRow } from '@/platform';

describe('approval reports and rollback wording', () => {
  it('recovers an interrupted dispatch by database and exact approved link only', () => {
    let saved = '';
    const store = {getItem:()=>saved,setItem:(_:string,v:string)=>{saved=v;}};
    const report: ApprovalReport = {databasePath:'fixture',at:new Date().toISOString(),message:'',
      outcomes:{1:'Confirmed',2:'Unknown',3:'Unknown',4:'Not attempted',5:'Unknown'}};
    expect(saveApprovalReport(report,store)).toBe(true);
    expect(readApprovalReport('other',store)).toBeNull();
    const recovered = reconcileUnknown(readApprovalReport('fixture',store)!,[
      {id:2,reviewStatus:'APPROVED',approvedCorporateActionId:21},
      {id:3,reviewStatus:'PENDING',approvedCorporateActionId:null},
      {id:4,reviewStatus:'APPROVED',approvedCorporateActionId:42},
      {id:5,reviewStatus:'APPROVED',approvedCorporateActionId:null},
    ] as CorporateActionImportRow[]);
    expect(outcomeIds(recovered,'Approved in history')).toEqual([2]);
    expect(outcomeIds(recovered,'Pending in history')).toEqual([3]);
    expect(outcomeIds(recovered,'Unknown')).toEqual([5]);
    expect(outcomeIds(recovered,'Not attempted')).toEqual([4]);
    expect(report.outcomes[2]).toBe('Unknown');
    expect(()=>beginApprovalReport('fixture',[5],recovered)).toThrow(/unresolved/);
    expect(beginApprovalReport('fixture',[6],recovered).outcomes).toEqual({5:'Unknown',6:'Not attempted'});
    expect(beginApprovalReport('other',[5],recovered).outcomes).toEqual({5:'Not attempted'});
  });

  it('refreshes a verified dividend target once even if snapshot notification fails, and stops on switch', async () => {
    const rows = [{symbol:'OLD',verifiedAdjustmentTarget:'NEW',exchange:'NSE'},
      {symbol:'NEW',exchange:'NSE'},{symbol:'NEW',exchange:'BSE'}] as CorporateActionImportRow[];
    const calls:string[] = [];
    await expect(refreshDividendCharts(rows,()=>true,async()=>{throw Error();},async(s,e)=>{calls.push(e+s);}))
      .rejects.toThrow(/Do not repeat approval/);
    expect(calls).toEqual(['NSENEW','BSENEW']);
    let current = true;
    await refreshDividendCharts(rows,()=>current,async()=>{current=false;},async()=>{calls.push('stale');});
    expect(calls).toHaveLength(2);
  });
  it('pages beyond 200 without a display retention cap', () => {
    const first = appendApprovalHistoryPage(null,Array.from({length:200},(_,id)=>({id})));
    expect(APPROVAL_HISTORY_PAGE_SIZE).toBe(200);
    expect(first.hasMore).toBe(true);
    const next = appendApprovalHistoryPage(first,Array.from({length:200},(_,id)=>({id:id+200})));
    expect(next.rows).toHaveLength(400);
    expect(next.offset).toBe(400);
    expect(next.hasMore).toBe(true);
    expect(first.rows).toHaveLength(200);
  });
  it('deduplicates overlapping pages but advances by fetched count', () => {
    const first = appendApprovalHistoryPage(null,[{id:1},{id:2}]);
    const next = appendApprovalHistoryPage(first,[{id:2},{id:3},{id:3}]);
    expect(next.rows.map(row=>row.id)).toEqual([1,2,3]);
    expect(next.offset).toBe(5);
    expect(next.hasMore).toBe(false);
  });
  it('detects the end on an empty or short page without dropping loaded rows', () => {
    const full = appendApprovalHistoryPage(null,Array.from({length:200},(_,id)=>({id})));
    const end = appendApprovalHistoryPage(full,[]);
    expect(end.rows).toEqual(full.rows);
    expect(end.offset).toBe(200);
    expect(end.hasMore).toBe(false);
    expect(appendApprovalHistoryPage(null,[])).toEqual({rows:[],offset:0,hasMore:false});
  });
  it('distinguishes a confirmed batch rollback from transport uncertainty', () => {
    const message = describeDividendDispatchFailure('CA_DIVIDEND_ROLLBACK_CONFIRMED: import 44 (HEGAM): Missing EOD');
    expect(message).toContain('No approvals from this batch were saved');
    expect(message).toContain('HEGAM');
    expect(message).toContain('Earlier batches may have committed');
    expect(message).not.toContain('uncertain after dispatch');
    expect(describeDividendDispatchFailure('Disconnected')).toContain('uncertain after dispatch');
    expect(describeDividendDispatchFailure('Dividend rollback unconfirmed')).toContain('Do not retry');
  });
  it('does not treat a marker embedded inside another error as confirmation', () => {
    expect(describeDividendDispatchFailure('Transport failed: CA_DIVIDEND_ROLLBACK_CONFIRMED: unknown'))
      .toContain('uncertain after dispatch');
  });
  it('displays UTC SQLite and offset timestamps consistently in IST', () => {
    expect(formatApprovalTime('2026-10-24 14:00:00')).toBe(formatApprovalTime('2026-10-24T19:30:00+05:30'));
    expect(formatApprovalTime('2026-10-24T14:00:00')).toBe(formatApprovalTime('2026-10-24 14:00:00'));
    expect(formatApprovalTime(null)).toBe('Not recorded');
    expect(formatApprovalTime('invalid')).toBe('invalid');
  });
  it('keeps report snapshots separate from readiness and scopes history by database', () => {
    const source = readFileSync('src/plugins/india-ca/components/CorporateActionHostDialog.tsx', 'utf8');
    expect(source).toContain('?? lastScanReport?.summary');
    expect(source).toContain('Readiness may have changed');
    expect(source).toContain('lastScanReportRef.current?.databasePath === activeDatabasePath');
    expect(source).toContain("reviewStatus:'APPROVED',limit:APPROVAL_HISTORY_PAGE_SIZE,offset:previous?.offset ?? 0");
    expect(source).toContain('recentApprovalRequestRef.current');
    expect(source).toContain('officialPreparationGenerationRef.current === generation');
    expect(source).toContain('rows:previous?.rows ?? []');
    expect(source).toContain('Load more approved actions');
    expect(source).toContain('setOfficialDividendPreparedScopeOutcome(null)');
    expect(source).toContain("setOfficialPreparationComplete(false)");
    const finalizer = source.slice(source.indexOf('const confirmOfficialImportApproval ='), source.indexOf('const approveSelectedOfficialImports ='));
    expect(finalizer).toContain('pendingReviewRef.current = null');
    expect(finalizer).toContain('officialPreparationGenerationRef.current += 1');
  });
  it('wires Exchange and newest-date sorting into the virtual queue', () => {
    const source = readFileSync('src/plugins/india-ca/corporateActions/workspace/CorporateActionClassicWorkspace.tsx','utf8');
    expect(source).toContain("['exchange', 'Exchange']");
    expect(source).toContain('<td>{r.exchange}</td>');
    expect(source).toContain('colSpan={columns.length+1}');
    expect(source).toContain('>(CLASSIC_DEFAULT_SORT)');
    expect(source).toContain('setSort(CLASSIC_DEFAULT_SORT)');
    expect(source).toContain('disabled={p.busy||reviewOnly||!event.ready}');
  });
});
