import { describe, expect, it } from 'vitest';
import { classicSelection, filterClassicComponents, classicEmptyMessage, classicTotals } from '../workspace/corporateActionClassicModel';
import { beginFetch, fetchOutcome, readFetchAttempt, writeFetchAttempt, updateFetch } from '../workflow/corporateActionNormalFetchHistory';
import type { CorporateActionImportRow } from '@/platform';
import { CLASSIC_DEFAULT_SORT, classicIdentityLabel, classicVisibleEvents, classicVisibleReadyIds, groupClassicActionRows, type ClassicActionRow } from '../workspace/corporateActionClassicModel';

const row = (id: number, actionType = 'DIVIDEND', overrides: Partial<CorporateActionImportRow> = {}): ClassicActionRow => ({
  record: { id, actionType, exchange: 'NSE', symbol: 'ABC', isin: 'INE000000001', exDate: '2026-10-01',
    recordDate: null, source: 'NSE_API', sourceFile: null, purposeRaw: 'Bonus 1:1 and stock split 10 to 2',
    evidenceCount: 1, parseStatus: 'PARSED', ...overrides } as CorporateActionImportRow,
  ready: true, category: 'ready', status: 'Ready', terms: actionType,
});

describe('classic CA presentation and exact approval scope', () => {
  it.each(['SPLIT', 'BONUS'])('flags a companion hidden by %s even if blocked', type => {
    for (const blocked of [true, false]) {
      const pair = [row(1,'SPLIT'),row(2,'BONUS')];
      const hidden = pair.find(item => item.record.actionType !== type)!;
      if (blocked) Object.assign(hidden,{ ready:false, category:'waiting' });
      const events = groupClassicActionRows(pair);
      const ids = pair.filter(item => item !== hidden).map(item => item.record.id);
      const filtered = filterClassicComponents(events, new Set(ids));
      expect(filtered[0].category).toBe('review');
      expect(filtered[0].rows.map(item => item.record.id)).toEqual(ids);
      expect(classicVisibleReadyIds(filtered)).toEqual([]);
      expect(classicSelection(events, ids, null)).toBeNull();
      expect(classicVisibleReadyIds(events)).toEqual(blocked ? [] : [1,2]);
    }
  });

  it('freezes only reviewed IDs, terms and the latest requested window', () => {
    const split = row(1,'SPLIT');
    const events = groupClassicActionRows([split,row(2,'BONUS'),row(3,'RIGHTS',{exchange:'BSE',exDate:'2020-03-01'}),row(4)]);
    const attempt = beginFetch('NSE','2026-10-01','2026-10-31',false);
    const review = classicSelection(events,[1,2,3],attempt)!;
    split.record.symbol = 'CHANGED';
    expect(classicTotals(review.events)).toBe('2 events · 3 actions');
    expect(review.events.flatMap(event => event.rows.map(item => item.record.id))).toEqual([1,2,3]);
    expect(review.events[0].rows[0].record.symbol).toBe('ABC');
    expect(review.events[0].terms).toBe('SPLIT / BONUS');
    expect(review.events.map(event => event.outside)).toEqual([false,true]);
    expect(review.dates).toBe('2020-03-01 to 2026-10-01');
    expect(classicSelection(events,[3,99],attempt)).toBeNull();
    expect(classicSelection(events,[3,3],attempt)).toBeNull();
    expect(classicSelection(events,[3],null)?.events[0].outside).toBeNull();
  });

  it('distinguishes prerequisites, preparation, zero results, deferrals and filters', () => {
    const events = groupClassicActionRows([{...row(1), ready:false, category:'later'}]);
    const base = { hasDatabase:true, busy:false, validated:false, attempted:false, filtered:false, events:[] };
    expect(classicEmptyMessage({...base,hasDatabase:false})).toMatch(/Open a database/);
    expect(classicEmptyMessage(base)).toMatch(/Fetch/);
    expect(classicEmptyMessage({...base,attempted:true})).toMatch(/Load & Validate/);
    expect(classicEmptyMessage({...base,validated:true})).toMatch(/No pending/);
    expect(classicEmptyMessage({...base,events,validated:true})).toMatch(/deferred/i);
    expect(classicEmptyMessage({...base,events,validated:true,filtered:true})).toMatch(/Show all/);
  });

  it.each(['NSE','BSE'] as const)('retains %s failure and untouched venues per database', exchange => {
    const attempt = beginFetch('BOTH','2026-10-01','2026-10-02',false);
    const success = fetchOutcome(attempt,'NSE',{ exchange:'NSE',fromDate:attempt.fromDate,toDate:attempt.toDate,
      requestedDays:2,cachedDays:1,fetchedDays:1,rowsError:0,errors:[],rowsUnresolved:1 });
    expect(success.state).toBe('Complete');
    const partial = updateFetch(exchange === 'BSE' ? updateFetch(attempt,'NSE',success) : attempt,exchange,
      {state:'Failed',detail:'Unknown coverage'});
    const data = new Map<string,string>();
    const storage = {getItem:(key:string)=>data.get(key) ?? null,setItem:(k:string,v:string)=>{data.set(k,v);}};
    writeFetchAttempt('A',partial,storage);
    expect(readFetchAttempt('B',storage)).toBeNull();
    expect(readFetchAttempt('A',storage)?.results.map(item=>item.state)).toEqual(
      exchange === 'NSE' ? ['Failed','Not attempted'] : ['Complete','Failed']);
    expect(updateFetch(partial,exchange,{state:'Fetching',detail:''}).results.find(item=>item.exchange!==exchange))
      .toEqual(partial.results.find(item=>item.exchange!==exchange));
  });

  it('restores an interrupted request without recording success or changing its dates', () => {
    const attempt = updateFetch(beginFetch('BOTH','2026-10-01','2026-10-02',true),'NSE',{state:'Fetching',detail:''});
    const storage = {getItem:()=>JSON.stringify(attempt),setItem:()=>{}};
    const restored = readFetchAttempt('A',storage)!;
    expect(restored.results.map(item => item.state)).toEqual(['Interrupted','Not attempted']);
    expect(restored).toMatchObject({fromDate:'2026-10-01',toDate:'2026-10-02',forceRefresh:true});
    for (const change of [{scope:'ALL'},{toDate:'2026-02-31'},{results:[]},{forceRefresh:'true'}]) {
      expect(readFetchAttempt('A',{...storage,getItem:()=>JSON.stringify({...attempt,...change})})).toBeNull();
    }
  });

  it('never infers coverage from row errors, incomplete days or mismatched receipts', () => {
    const attempt = beginFetch('NSE','2026-10-01','2026-10-02',false);
    const result = {exchange:'NSE',fromDate:attempt.fromDate,toDate:attempt.toDate,
      requestedDays:2,cachedDays:2,fetchedDays:0,rowsError:0,errors:[],rowsUnresolved:0};
    expect(fetchOutcome(attempt,'NSE',result).state).toBe('Complete');
    expect(fetchOutcome(attempt,'NSE',{...result,errors:['Identity unavailable']})).toMatchObject({
      state:'Warning',detail:expect.stringContaining('Identity unavailable'),
    });
    for (const change of [{rowsError:1},{cachedDays:1},{requestedDays:1,cachedDays:1},{exchange:'BSE'}]) {
      expect(fetchOutcome(attempt,'NSE',{...result,...change}).state).toBe('Partial');
    }
  });
  it('shows the verified owner alongside the unchanged official symbol', () => {
    const input = row(1, 'SPLIT', { symbol: 'GUJGASLTD', verifiedAdjustmentTarget: 'GUJENERGY' }).record;
    expect(classicIdentityLabel(input)).toBe('GUJGASLTD → GUJENERGY');
    expect(input.symbol).toBe('GUJGASLTD');
    expect(classicIdentityLabel({ ...input, verifiedAdjustmentTarget: null })).toBe('GUJGASLTD');
  });
  it('filters exchanges locally while preserving the queue and visible approval scope', () => {
    const events = groupClassicActionRows([row(1),row(2,'DIVIDEND',{exchange:'BSE'}),
      {...row(3),ready:false,category:'waiting',status:'Waiting for EOD'}]);
    const nse = classicVisibleEvents(events,'all',CLASSIC_DEFAULT_SORT,'','NSE');
    const bse = classicVisibleEvents(events,'all',CLASSIC_DEFAULT_SORT,'','BSE');
    expect(nse.map(event=>event.key).sort()).toEqual([1,3]);
    expect(classicVisibleReadyIds(nse)).toEqual([1]);
    expect(classicVisibleReadyIds(bse)).toEqual([2]);
    expect(classicVisibleEvents(events,'waiting',CLASSIC_DEFAULT_SORT,'ABC','BSE')).toEqual([]);
    expect(classicVisibleEvents(events,'all',CLASSIC_DEFAULT_SORT,'absent','NSE')).toEqual([]);
    expect(classicVisibleEvents(events,'all',CLASSIC_DEFAULT_SORT,'','all')).toHaveLength(3);
    expect(events.map(event=>event.key)).toEqual([1,2,3]);
  });
  it('shows all-symbol Ready actions and routes genuine blockers to Issues without changing approval eligibility', () => {
    const events = groupClassicActionRows([
      row(1, 'DIVIDEND', { symbol: 'NSE_READY', exchange: 'NSE' }),
      row(2, 'SPLIT', { symbol: 'BSE_READY', exchange: 'BSE', purposeRaw: 'Split face value 10 to 5' }),
      { ...row(3, 'RIGHTS', { symbol: 'EOD_MISSING' }), ready: false, category: 'waiting', status: 'Waiting for EOD Data' },
      { ...row(4, 'DIVIDEND', { symbol: 'TERMS_MISSING' }), ready: false, category: 'review', status: 'Awaiting verified announcement terms' },
      { ...row(5, 'SPLIT', { symbol: 'CHECKING', purposeRaw: 'Split face value 10 to 5' }), ready: false, category: 'checking', status: 'Could not check' },
      { ...row(6, 'OTHER', { symbol: 'INFORMATIONAL' }), ready: false, category: 'informational', status: 'Informational' },
      { ...row(7, 'DIVIDEND', { symbol: 'PROCESSED' }), ready: false, category: 'processed', status: 'Already Processed' },
    ]);
    const ready = classicVisibleEvents(events, 'ready', CLASSIC_DEFAULT_SORT);
    const issues = classicVisibleEvents(events, 'issues', CLASSIC_DEFAULT_SORT);
    expect(ready.map(event => event.key).sort()).toEqual([1, 2]);
    expect(classicVisibleReadyIds(ready).sort()).toEqual([1, 2]);
    expect(issues.map(event => event.key).sort()).toEqual([3, 4, 5]);
    expect(classicVisibleReadyIds(issues)).toEqual([]);
    expect(classicVisibleEvents(events, 'issues', CLASSIC_DEFAULT_SORT, '', 'BSE')).toEqual([]);
    expect(classicVisibleEvents(events, 'all', CLASSIC_DEFAULT_SORT)).toHaveLength(7);
    expect(events).toHaveLength(7);
  });
  it('shows Later separately from Issues and suppresses stale ready selection without changing stored rows', () => {
    const deferred = { ...row(1), category: 'later' as const, status: 'Later' };
    const active = { ...row(2, 'SPLIT', { purposeRaw: 'Split 10 to 1' }), ready: false, category: 'review' as const };
    const events = groupClassicActionRows([deferred, active]);
    expect(classicVisibleEvents(events, 'later', CLASSIC_DEFAULT_SORT).map(event => event.key)).toEqual([1]);
    expect(classicVisibleEvents(events, 'issues', CLASSIC_DEFAULT_SORT).map(event => event.key)).toEqual([2]);
    expect(classicVisibleReadyIds(events)).toEqual([]);
    expect(deferred.ready).toBe(true);
    expect(deferred.record.actionType).toBe('DIVIDEND');
  });
  it('defaults to newest ISO ex-date first, with undated events last', () => {
    const events = groupClassicActionRows([
      row(1,'DIVIDEND',{exDate:'2026-01-31'}),row(2,'DIVIDEND',{exDate:'2025-12-30'}),
      row(3,'DIVIDEND',{exDate:'2026-10-01'}),row(4,'DIVIDEND',{exDate:null}),
    ]);
    expect(CLASSIC_DEFAULT_SORT).toEqual({column:'date',descending:true});
    expect(classicVisibleEvents(events,'all',CLASSIC_DEFAULT_SORT).map(event=>event.key)).toEqual([3,1,2,4]);
    expect(events.map(event=>event.key)).toEqual([1,2,3,4]);
  });
  it('sorts the true exchange without merging same-symbol events across exchanges', () => {
    const events = groupClassicActionRows([row(1),row(2,'DIVIDEND',{exchange:'BSE'})]);
    expect(classicVisibleEvents(events,'all',{column:'exchange',descending:false}).map(event=>event.rows[0].record.exchange)).toEqual(['BSE','NSE']);
    expect(classicVisibleEvents(events,'all',{column:'exchange',descending:true}).map(event=>event.key)).toEqual([1,2]);
    expect(classicVisibleReadyIds(events)).toEqual([1,2]);
  });
  it('shows retained BSE codes without pretending the row is matched', () => {
    const unmatched = row(1, 'DIVIDEND', { exchange: 'BSE', symbol: null, isin: null, bseScripCode: '544131' });
    expect(classicIdentityLabel(unmatched.record)).toBe('BSE 544131 (unmatched)');
    expect(classicIdentityLabel(row(2).record)).toBe('ABC');
    expect(classicIdentityLabel(row(3, 'DIVIDEND', { symbol: null }).record)).toBe('INE000000001');
    expect(classicIdentityLabel(row(4, 'DIVIDEND', { symbol: null, isin: null }).record)).toBe('Unmatched');
    expect(classicVisibleReadyIds(groupClassicActionRows([{ ...unmatched, ready: false, category: 'waiting' }]))).toEqual([]);
  });
  it('keeps already processed dividends visible and outside approval scope', () => {
    const events = groupClassicActionRows([{ ...row(1), ready: false, category: 'processed', status: 'Already Processed' }, row(2)]);
    const processed = classicVisibleEvents(events, 'processed', { column: 'date', descending: false });
    expect(processed.map(event => event.key)).toEqual([1]);
    expect(classicVisibleReadyIds(processed)).toEqual([]);
    expect(classicVisibleReadyIds(events)).toEqual([2]);
  });
  it('combines an exact Split/Bonus announcement without dropping either approval ID', () => {
    const events = groupClassicActionRows([row(1, 'SPLIT'), row(2, 'BONUS'), row(1, 'SPLIT')]);
    expect(events).toHaveLength(1);
    expect(events[0].action).toBe('Split + Bonus');
    expect(classicVisibleReadyIds(events)).toEqual([1, 2]);
  });
  it.each([
    { isin: 'INE000000002' }, { source: 'BSE_API' }, { exDate: '2026-10-02' },
    { evidenceCount: 0 }, { parseStatus: 'UNPARSED' }, { purposeRaw: 'Bonus 1:1' },
  ] as Partial<CorporateActionImportRow>[])('keeps unproven or different announcements separate: %j', overrides => {
    expect(groupClassicActionRows([row(1, 'SPLIT'), row(2, 'BONUS', overrides)])).toHaveLength(2);
  });
  it('does not merge ambiguous repeated components', () => {
    expect(groupClassicActionRows([row(1, 'SPLIT'), row(2, 'BONUS'), row(3, 'BONUS')])).toHaveLength(3);
  });
  it('never promotes a partly blocked compound event to Ready', () => {
    const events = groupClassicActionRows([row(1, 'SPLIT'), { ...row(2, 'BONUS'), ready: false, category: 'waiting', status: 'Waiting for EOD' }]);
    expect(events[0].status).toBe('Waiting for EOD');
    expect(classicVisibleReadyIds(events)).toEqual([]);
  });
  it('keeps hidden and blocked IDs outside the visible approval scope', () => {
    const events = groupClassicActionRows([row(1), { ...row(2), ready: false, category: 'review' }, row(3)]);
    const filtered = classicVisibleEvents(events, 'review', { column: 'date', descending: false });
    expect(filtered.map(event => event.key)).toEqual([2]);
    expect(classicVisibleReadyIds(filtered)).toEqual([]);
    expect(classicVisibleReadyIds(classicVisibleEvents(events, 'ready', { column: 'date', descending: false }))).toEqual([1, 3]);
    expect(events.map(event => event.key)).toEqual([1, 2, 3]);
  });
});
