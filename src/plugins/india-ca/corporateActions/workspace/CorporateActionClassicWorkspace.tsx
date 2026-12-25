import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import { topModal } from '@/features/app/useDialogFocus';
import { createPortal } from 'react-dom';
import { DismissibleDetails } from '@/components/DismissibleDetails';
import type { CorporateActionDividendPreparedScopeEvaluationEvidence, CorporateActionImportRow } from '@/platform';
import { CLASSIC_ACTION_TYPES, CLASSIC_DEFAULT_SORT, classicIdentityLabel, classicVisibleEvents, classicVisibleReadyIds,
  classicDetailsEvent, classicEmptyMessage, classicTotals, filterClassicComponents, groupClassicActionRows, type ClassicActionRow,
  type ClassicStatusFilter, type classicSelection, isClassicIssue } from './corporateActionClassicModel';
import type { FetchAttempt } from '../workflow/corporateActionNormalFetchHistory';
import './corporateActionClassicWorkspace.css';

export interface ClassicMenuItem { label: string; onClick: () => void; disabled?: boolean }
export function CorporateActionClassicMenu({ label, items, primary = false }: {
  label: string; items: ClassicMenuItem[]; primary?: boolean;
}) {
  const ref = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    const close = (event: PointerEvent) => { if (!ref.current?.contains(event.target as Node)) ref.current?.removeAttribute('open'); };
    document.addEventListener('pointerdown', close);
    return () => document.removeEventListener('pointerdown', close);
  }, []);
  return <details ref={ref} className={`ca-classic-menu ${primary ? 'ca-classic-menu-primary' : ''}`}
    onKeyDown={event => { if (event.key === 'Escape') { ref.current?.removeAttribute('open'); ref.current?.querySelector('summary')?.focus(); } }}
    onBlur={event => { if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget as Node)) ref.current?.removeAttribute('open'); }}>
    <summary>{label}</summary>
    <div className="ca-classic-menu-items" aria-label={label}>{items.map(item => <button key={item.label} type="button"
      disabled={item.disabled} onClick={() => { ref.current?.removeAttribute('open'); item.onClick(); }}>{item.label}</button>)}</div>
  </details>;
}

export function CorporateActionClassicDialog({ title, onClose, children, className = '' }: {
  title: string; onClose: () => void; children: React.ReactNode; className?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const closeRef = useRef(onClose); closeRef.current = onClose;
  const titleId = useId();
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    ref.current?.focus();
    const keydown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || topModal() !== ref.current) return;
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); closeRef.current(); }
      if (event.key !== 'Tab') return;
      const controls = Array.from(ref.current?.querySelectorAll<HTMLElement>('button:not(:disabled),input:not(:disabled),select:not(:disabled),textarea,[tabindex="0"],summary') ?? [])
        .filter(element => element.getClientRects().length > 0);
      const first = controls[0]; const last = controls.at(-1);
      if (!first) { event.preventDefault(); return; }
      if (event.shiftKey && (document.activeElement === first || document.activeElement === ref.current)) { event.preventDefault(); last?.focus(); }
      else if (!event.shiftKey && (document.activeElement === last || !ref.current?.contains(document.activeElement))) { event.preventDefault(); first.focus(); }
    };
    document.addEventListener('keydown', keydown, true);
    return () => { document.removeEventListener('keydown', keydown, true); if (previous?.isConnected) previous.focus(); };
  }, []);
  return <div className="ca-classic-dialog-backdrop"><div className={`ca-classic-dialog${className ? ` ${className}` : ''}`} role="dialog" aria-modal="true"
    aria-labelledby={titleId} tabIndex={-1} ref={ref}>
    <header><strong id={titleId}>{title}</strong><button type="button" onClick={onClose} aria-label={`Close ${title}`}>Close</button></header>
    <div className="ca-classic-dialog-body">{children}</div>
  </div></div>;
}

/** The values the last check used for a dividend. Approval calculates them again. */
type DividendBasis = Pick<CorporateActionDividendPreparedScopeEvaluationEvidence, 'cashAmount' | 'previousClose' | 'previousTradeDate' | 'computedFactor'>;

export function ClassicApprovalReview({ database, review, evidence, dividendBasis }: {
  database: string;
  dividendBasis?: (importId: number) => DividendBasis | null | undefined;
  review: NonNullable<ReturnType<typeof classicSelection>>;
  evidence: (row: CorporateActionImportRow) => string;
}) {
  const { events, attempt } = review;
  return <div className="ca-classic-review">
    <strong>{classicTotals(events)} · {review.exchanges} · {review.types}</strong>
    <p>Database <b>{database}</b><br />Selected ex-dates {review.dates}</p>
    <p>{attempt ? <>Latest request · {attempt.fromDate} to {attempt.toDate} · {attempt.results.map(item =>
      `${item.exchange} (${item.state})`).join(', ')}. Dates alone cannot prove a source match.</> : 'Latest fetch window unknown.'}</p>
    {events.some(event => event.outside) && <strong role="alert">Includes events outside the latest fetch request.</strong>}
    {events.map(event => <section key={event.key}>
      <strong>{event.rows[0].record.exchange} · {classicIdentityLabel(event.rows[0].record)} · {event.rows[0].record.exDate ?? 'Ex-date unknown'}
        {event.outside ? ' · Outside latest fetch' : event.outside == null ? ' · Scope unknown' : ''}</strong>
      {event.rows.map(({record:r,terms}) => { const dividend = r.actionType === 'DIVIDEND' ? dividendBasis?.(r.id) : null; return <div key={r.id}>
        <p>#{r.id} · {r.actionType} · {terms}<br />ISIN {r.isin ?? 'unknown'}{r.bseScripCode && ` · BSE code ${r.bseScripCode}`}</p>
        {r.actionType === 'SPLIT' || r.actionType === 'BONUS'
          ? <p>{r.factor != null && r.factor > 0 ? `Indicative earlier prices ÷ ${r.factor}, volume × ${r.factor}` : 'Price and volume factor unknown'}</p>
          : <p>Price factor {r.priceFactor ?? r.rightsApproval?.calculation?.priceFactor.toFixed(6)
            ?? (dividend ? (1 / dividend.computedFactor).toFixed(6) : 'unknown')} · volume unchanged
            {dividend && <><br />{`(${dividend.previousClose} − ${dividend.cashAmount}) ÷ ${dividend.previousClose} · close of ${dividend.previousTradeDate}`}</>}</p>}
        {r.rightsApproval?.calculation && <p>{r.rightsApproval.calculation.formula}<br />{r.rightsApproval.explanation}
          {r.rightsSavedTerms?.terms.document && ` · Source ${r.rightsSavedTerms.terms.document.name} (${r.rightsSavedTerms.terms.document.date})`}</p>}
        <details><summary>{r.source} · Evidence for #{r.id}</summary>
          <p>{r.purposeRaw}</p><div style={{whiteSpace:'pre-wrap'}}>{evidence(r)}</div>
        </details>
      </div>; })}
    </section>)}
  </div>;
}

export interface CorporateActionClassicWorkspaceProps {
  fetchCoverage?: import('@/types/desktop').CorporateActionFetchCoverage[] | null;
  onUseFetchGap?: (exchange: 'NSE' | 'BSE', from: string, to: string) => void;
  visibleIds?: ReadonlySet<number>;
  validated?: boolean;
  attempt?: FetchAttempt | null;
  priorSuccess?: string;
  onRetry?: (exchange: 'NSE' | 'BSE') => void;
  onOpenDatabase?: () => void;
  rows: readonly ClassicActionRow[];
  loadedCount: number;
  selectedIds: ReadonlySet<number>;
  busy: boolean;
  hasDatabase: boolean;
  approved: boolean;
  exchange: string;
  fromDate: string;
  toDate: string;
  types: readonly string[];
  search: string;
  filterResetKey?: number;
  message: string;
  progress?: { startedAt: number; endedAt: number | null; completed: number; total: number | null };
  canCancel: boolean;
  onCancel: () => void;
  onFetch: () => void;
  /** CA-06: `true` checks every pending action again, ignoring saved checks. */
  onValidate: (fullRecheck?: boolean) => void;
  readOnly?: boolean;
  onClearFilters: (showAll?: boolean) => void;
  onExchangeChange: (value: string) => void;
  fetchDateMode: 'recent' | 'custom';
  onFetchDateModeChange: (mode: 'recent' | 'custom') => void;
  onDateChange: (from: string, to: string) => void;
  onTypesChange: (value: string[]) => void;
  onSearchChange: (value: string) => void;
  onCurrentSymbol: () => void;
  onToggleMany: (ids: number[], checked: boolean) => void;
  onFilterChange: () => void;
  onApprove: (mode: 'selected' | 'all-ready', visibleReadyIds: number[]) => void;
  renderDetails: (row: CorporateActionImportRow) => React.ReactNode;
}

const columns = [ ['exchange', 'Exchange'], ['symbol', 'Symbol'], ['company', 'Company'], ['action', 'Action'], ['date', 'Ex-date'], ['terms', 'Terms'], ['status', 'Status'] ] as const;
const rowHeight = 32;
function ClassicTypeFilter({types,onChange}: {types: readonly string[];onChange:(types:string[])=>void}) {
  const ref=useRef<HTMLDetailsElement>(null);
  const popupRef=useRef<HTMLDivElement>(null);
  const [position,setPosition]=useState<{left:number;top:number}|null>(null);
  useEffect(()=>{
    const close=(event:PointerEvent)=>{if(!ref.current?.contains(event.target as Node)&&!popupRef.current?.contains(event.target as Node))ref.current?.removeAttribute('open');};
    const resize=()=>ref.current?.removeAttribute('open');
    document.addEventListener('pointerdown',close);
    window.addEventListener('resize',resize);
    return()=>{document.removeEventListener('pointerdown',close);window.removeEventListener('resize',resize);};
  },[]);
  const all=CLASSIC_ACTION_TYPES.every(type=>types.includes(type));
  const label=all?'All':types.length===0?'None':types.length===1?types[0].charAt(0)+types[0].slice(1).toLowerCase()
    :types.length===2&&types.includes('SPLIT')&&types.includes('BONUS')?'Split + Bonus':`${types.length} selected`;
  return <details ref={ref} className="ca-classic-menu ca-classic-types"
    onToggle={event=>{const bounds=event.currentTarget.getBoundingClientRect();setPosition(event.currentTarget.open?{left:Math.max(8,Math.min(bounds.left,window.innerWidth-286)),top:bounds.bottom}:null);}}
    onKeyDown={event=>{
      if(event.key==='Escape'){ref.current?.removeAttribute('open');ref.current?.querySelector('summary')?.focus();}
      if(event.key==='Tab'&&!event.shiftKey&&event.target===ref.current?.querySelector('summary')&&position){event.preventDefault();popupRef.current?.querySelector('button')?.focus();}
    }}
    onBlur={event=>{if(event.relatedTarget&&!event.currentTarget.contains(event.relatedTarget as Node)&&!popupRef.current?.contains(event.relatedTarget as Node))ref.current?.removeAttribute('open');}}>
    <summary aria-label={`Filter action types: ${label}`}>Types: {label}</summary>
    {position?createPortal(<div ref={popupRef} className="ca-classic-menu ca-classic-menu-items ca-classic-types-popup" role="group" aria-label="Action type filters"
      style={{position:'fixed',...position,zIndex:100000,maxHeight:Math.max(100,window.innerHeight-position.top-12),overflowY:'auto',overscrollBehavior:'contain'}}
      onWheel={event=>event.stopPropagation()}
      onKeyDown={event=>{
        const controls=popupRef.current?.querySelectorAll<HTMLElement>('button,input');
        if(event.key==='Tab'&&event.shiftKey&&event.target===controls?.[0]){event.preventDefault();ref.current?.querySelector('summary')?.focus();}
        else if(event.key==='Tab'&&!event.shiftKey&&event.target===controls?.[controls.length-1]){event.preventDefault();ref.current?.removeAttribute('open');ref.current?.closest('.ca-classic-toolbar')?.querySelector<HTMLSelectElement>('[aria-label="Action status"]')?.focus();}
      }}>
      <div className="ca-classic-type-presets" role="group" aria-label="Quick type filters">
        <button type="button" onClick={()=>onChange([...CLASSIC_ACTION_TYPES])}>All</button>
        <button type="button" onClick={()=>onChange(['SPLIT','BONUS'])}>Split + Bonus</button>
        <button type="button" onClick={()=>onChange(['DIVIDEND'])}>Dividends</button>
        <button type="button" onClick={()=>onChange([])}>None</button>
      </div>
      {CLASSIC_ACTION_TYPES.map(type=><label key={type}><input type="checkbox" checked={types.includes(type)}
        onChange={event=>onChange(event.target.checked?[...types,type]:types.filter(item=>item!==type))}/>
        {type.charAt(0)+type.slice(1).toLowerCase()}</label>)}
    </div>,document.body):null}
  </details>;
}
function ClassicProgress({ progress }: { progress: NonNullable<CorporateActionClassicWorkspaceProps['progress']> }) {
  const [now,setNow] = useState(Date.now);
  useEffect(()=>{if(progress.endedAt!=null)return;const timer=window.setInterval(()=>setNow(Date.now()),1000);return()=>window.clearInterval(timer);},[progress.endedAt]);
  const seconds=Math.max(0,Math.floor(((progress.endedAt??now)-progress.startedAt)/1000));
  return <span>{Math.floor(seconds/60)}m {seconds%60}s · {progress.completed}/{progress.total??'…'}</span>;
}
export function CorporateActionClassicWorkspace(p: CorporateActionClassicWorkspaceProps) {
  const reviewOnly = p.readOnly || p.approved;
  const [statusFilter, setStatusFilter] = useState<ClassicStatusFilter>(reviewOnly ? 'all' : 'ready');
  const [tableExchange, setTableExchange] = useState<'all' | 'NSE' | 'BSE'>('all');
  const [sort, setSort] = useState<{column: typeof columns[number][0]; descending: boolean}>(CLASSIC_DEFAULT_SORT);
  const [focusedId, setFocusedId] = useState<number | null>(null);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewport, setViewport] = useState({width:1200,height:600});
  const [columnWidths, setColumnWidths] = useState<Record<string,number>>({});
  const drag = useRef<{column:string;x:number;width:number} | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const scrollRafRef = useRef<number | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const allEvents = useMemo(() => groupClassicActionRows(p.rows), [p.rows]);
  const events = useMemo(() => {
    const filtered = p.visibleIds ? filterClassicComponents(allEvents, p.visibleIds) : allEvents;
    return classicVisibleEvents(filtered, 'all', sort, p.search, tableExchange);
  }, [allEvents,p.visibleIds,sort,p.search,tableExchange]);
  const visible = useMemo(() => events.filter(event => statusFilter === 'all' ||
    (statusFilter === 'issues' ? isClassicIssue(event) : statusFilter === event.category)),[events,statusFilter]);
  const outcomes = [['ready','Ready'],['checking','Unchecked'],['waiting','Waiting'],['review','Review'],
    ['later','Deferred'],['setaside','No proof'],['processed','Processed'],['informational','Info'],['approved','Approved']] as const;
  const counts = useMemo(() => {
    const totals = new Map<ClassicStatusFilter,number>();
    for (const event of events) totals.set(event.category, (totals.get(event.category) ?? 0) + 1);
    return totals;
  },[events]);
  const readyIds = useMemo(() => classicVisibleReadyIds(visible),[visible]);
  const laterCount = useMemo(() => events.filter(event => event.category === 'later').length, [events]);
  const issueCount = useMemo(() => events.filter(isClassicIssue).length, [events]);
  const readyEvents = visible.filter(event => event.ready);
  const selectedEvents = readyEvents.filter(event => event.rows.every(item => p.selectedIds.has(item.record.id)));
  const selected = classicVisibleReadyIds(selectedEvents);
  const showAll = () => {
    p.onClearFilters(true);
    setTableExchange('all');
    setStatusFilter('all');
    setSort(CLASSIC_DEFAULT_SORT);
  };
  const filtered = Boolean(p.search.trim() || statusFilter !== 'ready' || tableExchange !== 'all' ||
    p.types.length !== CLASSIC_ACTION_TYPES.length || (p.visibleIds && p.visibleIds.size !== p.rows.length));
  const attempt = p.attempt;
  // Saving terms can move the open event to another status. Keep showing it.
  const focused = classicDetailsEvent(visible, events, focusedId, detailsOpen);
  const start = Math.max(0, Math.min(visible.length - 1, Math.floor(scrollTop / rowHeight) - 8));
  const end = Math.min(visible.length, start + Math.ceil(viewport.height / rowHeight) + 16);
  const allSelected = readyIds.length > 0 && selected.length === readyIds.length;
  useEffect(() => {
    const element = scrollRef.current; if (!element) return;
    const observer = new ResizeObserver(() => setViewport({width:rootRef.current?.clientWidth ?? 1200,height:element.clientHeight}));
    observer.observe(element); return () => observer.disconnect();
  }, []);
  useEffect(() => () => {
    if (scrollRafRef.current !== null && typeof window !== 'undefined' && typeof window.cancelAnimationFrame === 'function') {
      window.cancelAnimationFrame(scrollRafRef.current);
      scrollRafRef.current = null;
    }
  }, []);
  useEffect(() => { if (scrollRef.current) scrollRef.current.scrollTop=0; setScrollTop(0); },[statusFilter,tableExchange,sort,p.search,p.types,p.approved]);
  useEffect(()=>{setFocusedId(null);},[statusFilter,tableExchange,p.search,p.types]);
  useEffect(()=>{setStatusFilter(reviewOnly ? 'all' : 'ready');},[reviewOnly,p.filterResetKey]);
  useEffect(()=>{setSort(CLASSIC_DEFAULT_SORT);},[p.filterResetKey]);
  useEffect(()=>{setTableExchange('all');},[p.filterResetKey]);
  const dateFields = <><span title="These dates limit official source collection. Load & Validate checks all outstanding pending dates.">Fetch dates only:</span>
    <select aria-label="Official fetch date range" value={p.fetchDateMode} disabled={p.busy}
      onChange={event => p.onFetchDateModeChange(event.target.value === 'custom' ? 'custom' : 'recent')}>
      <option value="recent">Recent (90 days back through today)</option>
      <option value="custom">Custom History</option>
    </select>
    <input aria-label="Official fetch from date" type="date" value={p.fromDate} max={p.toDate || undefined}
      disabled={p.busy} onChange={event => p.onDateChange(event.target.value,p.toDate)} />
    <span>to</span><input aria-label="Official fetch to date" type="date" value={p.toDate} min={p.fromDate || undefined}
      disabled={p.busy} onChange={event => p.onDateChange(p.fromDate,event.target.value)} /></>;
  // Details opens on the first event when none was chosen. Working in it chooses that event.
  const details = focused ? <div onClickCapture={() => setFocusedId(focused.key)}>
    <h3>{focused.rows[0].record.exchange}:{classicIdentityLabel(focused.rows[0].record)}</h3>
    <p>{focused.rows[0].record.companyName}</p>
    {focused.rows.map(item => <section key={item.record.id}><h4>{item.record.actionType} · {item.record.exDate}</h4>
      <p>{item.terms}</p><strong>{item.status}</strong>{p.renderDetails(item.record)}</section>)}
  </div> : <p>Select an action to see its evidence.</p>;
  return <div className="ca-classic-workspace" ref={rootRef} onKeyDown={event => {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'f') { event.preventDefault(); searchRef.current?.focus(); }
  }}>
    {!reviewOnly && <div className="ca-classic-toolbar" aria-label="Corporate Action commands">
      <button type="button" title="Fetch from Officials for the selected exchange and dates" disabled={p.busy || !p.hasDatabase || !p.fromDate || !p.toDate || p.fromDate > p.toDate} onClick={p.onFetch}>Fetch Data</button>
      <button type="button" title="Check all outstanding pending dates. Table exchange, Type, Status and Find only filter the table." disabled={p.busy || !p.hasDatabase} onClick={() => p.onValidate(false)}>Load &amp; Validate</button>
      {!p.approved && <button type="button" title="Check every pending action again, ignoring saved checks. Use after a restore, or when a result looks out of date. Slower." disabled={p.busy || !p.hasDatabase} onClick={() => p.onValidate(true)}>Full recheck</button>}
      <CorporateActionClassicMenu label="Approve Ready…" primary items={[
        {label:`Approve selected (${classicTotals(selectedEvents)})`,disabled:p.busy || !p.hasDatabase || p.approved || selected.length === 0,onClick:()=>p.onApprove('selected',selected)},
        {label:`Approve all filtered Ready (${classicTotals(readyEvents)})`,disabled:p.busy || !p.hasDatabase || p.approved || readyIds.length === 0,onClick:()=>p.onApprove('all-ready',readyIds)},
      ]} />
      <label className="ca-classic-exchange">Exchange:<select aria-label="Official fetch exchange scope" value={p.exchange} disabled={p.busy} onChange={event=>p.onExchangeChange(event.target.value)}>
        <option value="BOTH">NSE + BSE</option><option value="NSE">NSE</option><option value="BSE">BSE</option>
      </select></label>
      <div className="ca-classic-inline-dates">{dateFields}</div>
      <DismissibleDetails className="ca-classic-menu ca-classic-fetch-options"><summary>Fetch dates only</summary><div className="ca-classic-menu-items ca-classic-date-popup">{dateFields}</div></DismissibleDetails>
    </div>}
    {!reviewOnly && p.hasDatabase && p.fetchCoverage === null && <div className="ca-classic-receipts" role="status">
      Saved fetch coverage is unavailable for these dates.
    </div>}
    {!reviewOnly && p.hasDatabase && p.fetchCoverage && <div className="ca-classic-receipts">
      {p.fetchCoverage.some(coverage => coverage.missingRanges.length > 0) ? <details>
        <summary>Dates without saved fetch coverage</summary>
        <p>Choose dates and an exchange for the next fetch.</p>
        {p.fetchCoverage.map(({exchange, missingRanges}) => <div key={exchange}>
          <strong>{exchange}</strong>
          {missingRanges.length === 0 ? <p>Selected dates are covered.</p> : <ul>
            {missingRanges.map(({fromDate, toDate}) => <li key={fromDate}>
              <button type="button" disabled={p.busy} onClick={() => p.onUseFetchGap?.(exchange, fromDate, toDate)}>
                Use {exchange} {fromDate}{fromDate !== toDate ? ` to ${toDate}` : ''}
              </button>
            </li>)}
          </ul>}
        </div>)}
      </details> : <span>Saved fetch coverage spans the selected dates.</span>}
    </div>}
    {!reviewOnly && p.hasDatabase && (attempt || p.priorSuccess) && <div className="ca-classic-receipts" aria-label="Official collection results">
      <div className="ca-fetch-line">
        {attempt && <span>{attempt.fromDate} to {attempt.toDate}{attempt.forceRefresh && ' · forced'}</span>}
        {attempt?.results.map(item => {
          const retryable = item.state !== 'Complete' && item.state !== 'Fetching';
          return <div key={item.exchange} className="ca-fetch-result" data-state={item.state}>
            <strong>{item.exchange} · {item.state}</strong>
            {item.detail && !retryable && <span>{item.detail}</span>}
            {item.detail.includes('BSE security-code identity source unavailable') && <span>Security-code mapping unavailable</span>}
            {p.onRetry && retryable &&
              <button type="button" disabled={p.busy} onClick={()=>p.onRetry?.(item.exchange)}>
                {attempt.forceRefresh ? 'Retry forced fetch' : 'Retry'} {item.exchange}
              </button>}
          </div>;
        })}
      </div>
      {attempt ? <details className="ca-fetch-log">
        <summary>Fetch details &amp; history</summary>
        {attempt.results.map(item => <p key={item.exchange}><strong>{item.exchange} · {item.state}</strong> {item.detail}</p>)}
        {p.priorSuccess && <p>Last successful fetch · {p.priorSuccess} · history only, coverage may differ</p>}
      </details> : <span>Last successful fetch · {p.priorSuccess} · history only, coverage may differ</span>}
    </div>}
    <div className="ca-classic-toolbar ca-classic-filters" aria-label="Corporate Action filters">
      <ClassicTypeFilter types={p.types} onChange={types=>{p.onFilterChange();p.onTypesChange(types);}} />
      <label>Table exchange:<select aria-label="Table exchange filter" value={tableExchange}
        title="Filter loaded events only; does not change source scope or run validation."
        onChange={event=>{p.onFilterChange();setTableExchange(event.target.value as 'all'|'NSE'|'BSE');}}>
        <option value="all">All exchanges</option><option value="NSE">NSE</option><option value="BSE">BSE</option>
      </select></label>
      <label>Status:<select aria-label="Action status" value={statusFilter} onChange={event=>{p.onFilterChange();setStatusFilter(event.target.value as ClassicStatusFilter);}}>
        <option value="ready">Ready</option><option value="issues">Issues ({issueCount})</option><option value="later">Deferred types ({laterCount})</option><option value="setaside">No official proof</option><option value="all">All (diagnostics)</option><option value="waiting">Waiting for evidence/data</option><option value="review">Needs review</option>
        <option value="checking">Not validated / checking</option><option value="informational">Informational</option><option value="approved">Approved</option><option value="processed">Already Processed</option>
      </select></label>
      <div className="ca-classic-search-box">
        <input ref={searchRef} aria-label="Find corporate actions" className="ca-classic-search" placeholder="Find symbol, company, ISIN or BSE code"
          title="Search loaded events. Exact symbols first, then symbol prefixes and other identity matches. Esc clears."
          autoComplete="off" spellCheck={false} value={p.search} onChange={event=>p.onSearchChange(event.target.value)}
          onKeyDown={event=>{if(event.key==='Escape'){event.preventDefault();event.stopPropagation();p.onSearchChange('');}}} />
        {p.search.length>0?<button type="button" className="ca-classic-search-clear" aria-label="Clear corporate action search" title="Clear search (Esc)"
          onClick={()=>{p.onSearchChange('');searchRef.current?.focus();}}>×</button>:null}
      </div>
      <button type="button" disabled={!p.hasDatabase} onClick={p.onCurrentSymbol}>Current symbol</button>
      <button type="button" aria-pressed={detailsOpen} onClick={()=>setDetailsOpen(!detailsOpen)}>Details</button>
      <button type="button" onClick={()=>p.onClearFilters()}>Clear filters</button>
    </div>
    {events.some(event => event.incomplete) && <div className="ca-classic-receipts" role="status">
      Split/bonus companion hidden by filters. Show all to review both actions.
    </div>}
    {p.hasDatabase && <div className="ca-classic-toolbar ca-classic-outcomes" aria-label="Event counts before status filtering">
      <button type="button" onClick={showAll}>Show all</button>
      <span>Events</span>
      {outcomes.map(([key,label]) => <button type="button" key={key} disabled={!counts.get(key)}
        aria-pressed={statusFilter===key} onClick={()=>{p.onFilterChange();setStatusFilter(key);}}>
        {label} {(counts.get(key) ?? 0).toLocaleString('en-IN')}
      </button>)}
    </div>}
    <div className="ca-classic-content">
      <div
        className="ca-classic-grid-scroll"
        ref={scrollRef}
        onScroll={event=>{
          const fallbackTop = event.currentTarget.scrollTop;
          const commitScroll = (nextTop: number) => {
            const nextRow = Math.floor(nextTop / rowHeight);
            setScrollTop(current => (Math.floor(current / rowHeight) === nextRow ? current : nextTop));
          };
          if (typeof window === 'undefined' || typeof window.requestAnimationFrame !== 'function') {
            commitScroll(fallbackTop);
            return;
          }
          if (scrollRafRef.current !== null) return;
          scrollRafRef.current = window.requestAnimationFrame(() => {
            scrollRafRef.current = null;
            commitScroll(scrollRef.current?.scrollTop ?? fallbackTop);
          });
        }}
      >
        <table className="ca-classic-table" aria-label="Corporate Actions" aria-rowcount={visible.length+1} tabIndex={0}
          onKeyDown={event=>{
            if (event.target!==event.currentTarget || !visible.length) return;
            const current=Math.max(0,visible.findIndex(item=>item.key===focused?.key));
            if (['ArrowDown','ArrowUp','PageDown','PageUp','Home','End'].includes(event.key)) {
              event.preventDefault();
              const pageStep = Math.max(1, Math.floor((scrollRef.current?.clientHeight || viewport.height) / rowHeight) - 1);
              const delta = event.key==='ArrowDown' ? 1 : event.key==='ArrowUp' ? -1 : event.key==='PageDown' ? pageStep : -pageStep;
              const index=event.key==='Home'?0:event.key==='End'?visible.length-1:Math.max(0,Math.min(visible.length-1,current+delta));
              setFocusedId(visible[index].key);
              const element=scrollRef.current;
              if (element && index*rowHeight<element.scrollTop) element.scrollTop=index*rowHeight;
              else if (element && (index+2)*rowHeight>element.scrollTop+element.clientHeight) element.scrollTop=(index+2)*rowHeight-element.clientHeight;
            } else if (event.key==='Enter') { event.preventDefault();setDetailsOpen(true); }
            else if (event.key===' ' && focused?.ready && !p.busy && !reviewOnly) { event.preventDefault();p.onToggleMany(focused.rows.map(row=>row.record.id),!focused.rows.every(item=>p.selectedIds.has(item.record.id))); }
          }}>
          <colgroup><col style={{width:38}} />{columns.map(([key])=><col key={key} style={{width:columnWidths[key] ?? ({exchange:95,symbol:145,company:240,action:130,date:125,terms:220,status:240})[key]}} />)}</colgroup>
          <thead><tr><th scope="col"><input type="checkbox" aria-label="Select all visible Ready actions" checked={allSelected}
            ref={element=>{if(element)element.indeterminate=selected.length>0&&!allSelected;}} disabled={p.busy || reviewOnly || readyIds.length===0}
            onChange={event=>p.onToggleMany(readyIds,event.target.checked)} /></th>
            {columns.map(([key,label])=><th key={key} scope="col" aria-sort={sort.column===key?(sort.descending?'descending':'ascending'):'none'}>
              <button type="button" onClick={()=>setSort({column:key,descending:sort.column===key&&!sort.descending})}>{label}</button>
              <span role="separator" aria-orientation="vertical" aria-label={`Resize ${label} column`} tabIndex={0} className="ca-classic-column-resize"
                onKeyDown={event=>{if(['ArrowLeft','ArrowRight'].includes(event.key)){event.preventDefault();setColumnWidths(old=>({...old,[key]:Math.max(90,(old[key]??event.currentTarget.parentElement!.offsetWidth)+(event.key==='ArrowRight'?10:-10))}));}}}
                onPointerDown={event=>{event.currentTarget.setPointerCapture(event.pointerId);drag.current={column:key,x:event.clientX,width:event.currentTarget.parentElement!.offsetWidth};}}
                onPointerMove={event=>{if(drag.current?.column===key){const d=drag.current;setColumnWidths(old=>({...old,[key]:Math.max(90,d.width+event.clientX-d.x)}));}}}
                onPointerUp={()=>{drag.current=null;}} onLostPointerCapture={()=>{drag.current=null;}} />
            </th>)}
          </tr></thead>
          <tbody>
            {start>0?<tr aria-hidden="true"><td colSpan={columns.length+1} style={{height:start*rowHeight,padding:0,border:0}} /></tr>:null}
            {visible.slice(start,end).map((event,index)=>{const r=event.rows[0].record;return <tr key={event.key} aria-rowindex={start+index+2}
              className={focusedId===event.key?'ca-classic-row-focused':undefined} onClick={()=>setFocusedId(event.key)} onDoubleClick={()=>{setFocusedId(event.key);setDetailsOpen(true);}}>
              <td><input type="checkbox" aria-label={`Select ${r.exchange}:${classicIdentityLabel(r)} ${r.exDate} ${event.action}`} checked={event.ready&&event.rows.every(row=>p.selectedIds.has(row.record.id))}
                disabled={p.busy||reviewOnly||!event.ready} onChange={e=>p.onToggleMany(event.rows.map(row=>row.record.id),e.target.checked)} /></td>
              <td>{r.exchange}</td><td title={`${r.exchange}:${classicIdentityLabel(r)}`}>{classicIdentityLabel(r)}</td><td title={r.companyName??''}>{r.companyName??'—'}</td>
              <td>{event.rows.length>1?<button type="button" className="ca-classic-component-button" onClick={()=>{setFocusedId(event.key);setDetailsOpen(true);}}>{event.action}</button>:event.action}</td>
              <td>{r.exDate?r.exDate.split('-').reverse().join('-'):'—'}</td><td title={event.terms}>{event.terms}</td>
              <td title={event.status} data-status={event.category}><span className={`ca-classic-status ca-classic-status-${event.category}`}>{event.status}</span></td>
            </tr>;})}
            {end<visible.length?<tr aria-hidden="true"><td colSpan={columns.length+1} style={{height:(visible.length-end)*rowHeight,padding:0,border:0}} /></tr>:null}
          </tbody>
        </table>
        {!visible.length && <p className="ca-classic-empty" role="status">
          {reviewOnly && p.hasDatabase ? (p.loadedCount ? 'No matching events. Show all loaded records.' : 'No records loaded in this report.')
            : classicEmptyMessage({hasDatabase:p.hasDatabase,busy:p.busy,validated:Boolean(p.validated),
                attempted:Boolean(attempt || p.priorSuccess),filtered,events:allEvents})}
          {!p.hasDatabase && p.onOpenDatabase && <button type="button" disabled={p.busy} onClick={p.onOpenDatabase}>Open database</button>}
        </p>}
      </div>
      {detailsOpen && viewport.width>=1100?<aside className="ca-classic-inspector"><header><strong>Action details</strong><button type="button" onClick={()=>setDetailsOpen(false)}>Close</button></header>{details}</aside>:null}
    </div>
    <footer className="ca-classic-statusbar">
      <span>Loaded {p.loadedCount.toLocaleString('en-IN')} actions · Shown {classicTotals(visible)} · Ready {readyIds.length.toLocaleString('en-IN')} actions · Selected {classicTotals(selectedEvents)}</span>
      <span role="status" aria-live="polite" title={p.message}>{p.message}</span>
      {p.progress?<ClassicProgress progress={p.progress} />:null}
      {p.canCancel?<button type="button" onClick={p.onCancel}>Cancel after current check</button>:null}
    </footer>
    {detailsOpen && viewport.width<1100?<CorporateActionClassicDialog title="Action details" onClose={()=>setDetailsOpen(false)}>{details}</CorporateActionClassicDialog>:null}
  </div>;
}
