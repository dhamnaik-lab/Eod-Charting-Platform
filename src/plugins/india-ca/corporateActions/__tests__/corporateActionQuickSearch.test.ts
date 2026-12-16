import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { CorporateActionImportRow } from '@/platform';
import { corporateActionSearchRank, normalizeCorporateActionSearch } from '../workspace/corporateActionQuickSearch';
import { CLASSIC_DEFAULT_SORT, classicVisibleEvents, classicVisibleReadyIds, groupClassicActionRows, type ClassicActionRow } from '../workspace/corporateActionClassicModel';
import { ClassicApprovalReview, CorporateActionClassicWorkspace, type CorporateActionClassicWorkspaceProps } from '../workspace/CorporateActionClassicWorkspace';
import { beginFetch, updateFetch } from '../workflow/corporateActionNormalFetchHistory';
import { classicSelection } from '../workspace/corporateActionClassicModel';

function row(id: number, symbol: string, extra: Partial<CorporateActionImportRow> = {}): ClassicActionRow {
  return { record: { id, symbol, exchange: 'NSE', companyName: symbol, actionType: 'DIVIDEND',
    exDate: '2026-10-23', isin: null, bseScripCode: null, ...extra } as CorporateActionImportRow,
    ready: true, category: 'ready', status: 'Ready', terms: 'Rs 7' };
}

describe('Corporate Actions local quick search', () => {
  it('renders both terms and only frozen IDs, including an older other-exchange event', () => {
    const shared = { isin:'TEST', evidenceCount:1, parseStatus:'PARSED', purposeRaw:'Split and Bonus' };
    const events = groupClassicActionRows([
      {...row(1,'ABC',{...shared,actionType:'SPLIT',factor:5}),terms:'10 → 2'},
      {...row(2,'ABC',{...shared,actionType:'BONUS',factor:2}),terms:'1 for 1'},
      row(3,'XYZ',{actionType:'RIGHTS',exchange:'BSE',exDate:'2020-01-02'}),row(4,'EXCLUDED'),
    ]);
    const review = classicSelection(events,[1,2,3],beginFetch('NSE','2026-10-01','2026-10-31',false))!;
    const markup = renderToStaticMarkup(React.createElement(ClassicApprovalReview, {
      database:'Test DB', review, evidence:r=>'Proof '+r.id,
    }));
    for (const term of ['Test DB','2 events · 3 actions','10 → 2','1 for 1','BSE','2020-01-02','Outside latest fetch','Proof 3','volume × 5'])
      expect(markup).toContain(term);
    expect(markup).not.toContain('EXCLUDED');
  });
  it('normalizes case and whitespace for all four identity fields', () => {
    const item = row(1, 'ICICIGI', { companyName: 'ICICI Lombard General Insurance',
      isin: 'INE765G01017', bseScripCode: '540716' }).record;
    expect(normalizeCorporateActionSearch('  icici   lombard ')).toBe('ICICI LOMBARD');
    expect(corporateActionSearchRank(item, '  icicigi ')).toBe(0);
    expect(corporateActionSearchRank(item, 'ici')).toBe(1);
    expect(corporateActionSearchRank(item, ' lombard   general ')).toBe(2);
    expect(corporateActionSearchRank(item, 'ine765g01017')).toBe(2);
    expect(corporateActionSearchRank(item, ' 540716 ')).toBe(2);
    expect(corporateActionSearchRank(item, 'absent')).toBeNull();
  });

  it('does not match source URLs, evidence notes, messages or action terms', () => {
    const unrelated = row(1, 'HDBFS', { companyName: 'HDB Financial Services',
      purposeRaw: 'ici', message: 'ici', evidenceSources: ['ICI'],
      latestEvidenceSourceLocator: 'https://official.example/ici', latestEvidenceNote: 'ici' });
    expect(corporateActionSearchRank(unrelated.record, 'ici')).toBeNull();
  });

  it('ranks exact symbols, then prefixes, then broader matches regardless of date direction', () => {
    const events = groupClassicActionRows([row(1, 'XYZ', { companyName: 'ICICI company', exDate: '2026-10-23' }),
      row(2, 'ICICIGI', { exDate: '2026-10-22' }), row(3, 'ICI', { exDate: '2026-10-21' })]);
    expect(classicVisibleEvents(events, 'all', CLASSIC_DEFAULT_SORT, 'ici').map(item => item.key)).toEqual([3, 2, 1]);
    expect(classicVisibleEvents(events, 'all', { column: 'date', descending: false }, 'ici').map(item => item.key)).toEqual([3, 2, 1]);
    expect(classicVisibleEvents(events, 'all', CLASSIC_DEFAULT_SORT).map(item => item.key)).toEqual([1, 2, 3]);
  });

  it('keeps normal date sorting inside each relevance tier', () => {
    const events = groupClassicActionRows([row(1, 'ICI', { exDate: '2026-10-22' }), row(2, 'ICI')]);
    expect(classicVisibleEvents(events, 'all', CLASSIC_DEFAULT_SORT, 'ici').map(item => item.key)).toEqual([2, 1]);
  });

  it('returns no unrelated results and restores the original queue when cleared', () => {
    const events = groupClassicActionRows([row(1, 'ICICIGI'), row(2, 'HDBFS')]);
    expect(classicVisibleEvents(events, 'all', CLASSIC_DEFAULT_SORT, 'missing')).toEqual([]);
    expect(classicVisibleReadyIds(classicVisibleEvents(events, 'all', CLASSIC_DEFAULT_SORT, 'ici'))).toEqual([1]);
    expect(classicVisibleReadyIds(classicVisibleEvents(events, 'all', CLASSIC_DEFAULT_SORT, ' '))).toEqual([2, 1]);
    expect(events).toHaveLength(2);
  });

  it('intersects search with status and does not promote blocked results', () => {
    const blocked = { ...row(1, 'HDBFS'), ready: false, category: 'review' as const, status: 'Needs evidence' };
    const events = groupClassicActionRows([blocked, row(2, 'HDBFS'), row(3, 'OTHER')]);
    expect(classicVisibleEvents(events, 'review', CLASSIC_DEFAULT_SORT, 'hdb').map(item => item.key)).toEqual([1]);
    expect(classicVisibleReadyIds(classicVisibleEvents(events, 'all', CLASSIC_DEFAULT_SORT, 'hdb'))).toEqual([2]);
  });

  it('keeps search results correct when the approved row leaves the queue', () => {
    const rows = [row(1, 'HDBFS'), row(2, 'HDBFS'), row(3, 'OTHER')];
    expect(classicVisibleEvents(groupClassicActionRows(rows.slice(1)), 'all', CLASSIC_DEFAULT_SORT, 'hdb')
      .map(item => item.key)).toEqual([2]);
    expect(classicVisibleEvents(groupClassicActionRows(rows.slice(2)), 'all', CLASSIC_DEFAULT_SORT, 'hdb')).toEqual([]);
  });

  it('defaults the actual Classic pending screen to Ready across symbols with separate Issues access', () => {
    const operation = vi.fn();
    const props: CorporateActionClassicWorkspaceProps = {
      rows: [
        row(1, 'NSE_READY'),
        row(2, 'BSE_READY', { exchange: 'BSE' }),
        { ...row(3, 'WAITING'), ready: false, category: 'waiting', status: 'Waiting for EOD Data' },
      ],
      loadedCount: 3, selectedIds: new Set(), busy: false,
      hasDatabase: true, approved: false, exchange: 'BOTH', fromDate: '', toDate: '',
      types: ['DIVIDEND'], search: '', message: '', canCancel: false,
      onCancel: operation, onFetch: operation, onValidate: operation,
      onClearFilters: operation, onExchangeChange: operation, onDateChange: operation,
      fetchDateMode: 'recent', onFetchDateModeChange: operation,
      onTypesChange: operation, onSearchChange: operation, onCurrentSymbol: operation,
      onToggleMany: operation, onFilterChange: operation, onApprove: operation,
      renderDetails: () => null,
    };
    const pending = renderToStaticMarkup(React.createElement(CorporateActionClassicWorkspace, props));
    expect(pending).toContain('title="NSE:NSE_READY"');
    expect(pending).toContain('title="BSE:BSE_READY"');
    expect(pending).not.toContain('title="NSE:WAITING"');
    expect(pending).toContain('Issues (1)');
    expect(pending).toContain('Shown 2 events');
    const coverage = renderToStaticMarkup(React.createElement(CorporateActionClassicWorkspace, {
      ...props,
      fromDate: '2026-10-01',
      toDate: '2026-10-31',
      fetchCoverage: [
        { exchange: 'NSE', missingRanges: [{ fromDate: '2026-10-07', toDate: '2026-10-09' }] },
        { exchange: 'BSE', missingRanges: [] },
      ],
      onUseFetchGap: operation,
    }));
    expect(coverage).toContain('Use NSE 2026-10-07 to 2026-10-09');
    expect(coverage).toContain('Selected dates are covered.');
    expect(coverage).not.toContain('Use BSE');
    const unavailable = renderToStaticMarkup(React.createElement(CorporateActionClassicWorkspace, {
      ...props,
      fetchCoverage: null,
    }));
    expect(unavailable).toContain('Saved fetch coverage is unavailable');
    expect(unavailable).not.toContain('Dates without saved fetch coverage');
    const attempt = updateFetch(beginFetch('BOTH','2026-10-01','2026-10-31',false),'NSE',{state:'Failed',detail:'Network error'});
    const failed = renderToStaticMarkup(React.createElement(CorporateActionClassicWorkspace, {
      ...props, attempt, priorSuccess:'Yesterday', onRetry:operation, rows:[], loadedCount:0,
    }));
    for (const term of ['NSE · Failed','BSE · Not attempted','Retry NSE','Retry BSE','Yesterday','Show all','Pending queue not validated'])
      expect(failed).toContain(term);
    const warning = updateFetch(attempt, 'BSE', {
      state:'Warning', detail:'BSE security-code identity source unavailable. Direct request timed out.',
    });
    const receipt = renderToStaticMarkup(React.createElement(CorporateActionClassicWorkspace, {
      ...props, attempt:warning, onRetry:operation,
    }));
    const [summary, log] = receipt.split('<details class="ca-fetch-log">');
    expect(summary).toContain('Security-code mapping unavailable');
    expect(summary).toContain('Retry BSE');
    expect(summary).not.toContain('Direct request timed out');
    expect(log).toContain('Direct request timed out');
    const blocked = renderToStaticMarkup(React.createElement(CorporateActionClassicWorkspace, {
      ...props, hasDatabase:false, onOpenDatabase:operation, rows:[], loadedCount:0,
    }));
    expect(blocked).toContain('Open database</button>');
    expect(blocked).not.toContain('No fetch recorded');
    const shared = {isin:'TEST',evidenceCount:1,parseStatus:'PARSED',purposeRaw:'Split and Bonus'};
    const filtered = renderToStaticMarkup(React.createElement(CorporateActionClassicWorkspace, {
      ...props, rows:[row(1,'ABC',{...shared,actionType:'SPLIT'}),row(2,'ABC',{...shared,actionType:'BONUS'})],
      loadedCount:2,visibleIds:new Set([1]),types:['SPLIT'],validated:true,
    }));
    expect(filtered).toContain('companion hidden');
    expect(filtered).toContain('Ready 0 actions');
    expect(filtered).not.toContain('Select NSE:ABC');
    expect(pending).toContain('Ready 2 actions');
    const approved = renderToStaticMarkup(React.createElement(CorporateActionClassicWorkspace, {
      ...props, approved: true,
    }));
    expect(approved).toContain('title="NSE:WAITING"');
    expect(operation).not.toHaveBeenCalled();
  });

  it('renders an explicit empty result and accessible clearing without invoking operations', () => {
    const operation = vi.fn();
    const props: CorporateActionClassicWorkspaceProps = {
      rows: [row(1, 'HDBFS')], loadedCount: 1, selectedIds: new Set(), busy: false,
      hasDatabase: true, approved: false, exchange: 'BOTH', fromDate: '', toDate: '', types: ['DIVIDEND'],
      search: 'ici', message: '', canCancel: false, onCancel: operation, onFetch: operation,
      onValidate: operation, onClearFilters: operation, onExchangeChange: operation, onDateChange: operation,
      fetchDateMode: 'recent', onFetchDateModeChange: operation,
      onTypesChange: operation, onSearchChange: operation, onCurrentSymbol: operation, onToggleMany: operation,
      onFilterChange: operation, onApprove: operation, renderDetails: () => null,
    };
    const markup = renderToStaticMarkup(React.createElement(CorporateActionClassicWorkspace, props));
    expect(markup).toContain('aria-label="Table exchange filter"');
    expect(markup).toContain('aria-label="Official fetch exchange scope"');
    expect(markup).toContain('No matching events.');
    expect(markup).not.toMatch(/<td\b[^>]*>HDBFS<\/td>/);
    expect(markup).toContain('aria-label="Clear corporate action search"');
    expect(markup).toContain('spellcheck="false"');
    expect(operation).not.toHaveBeenCalled();
    const cleared = renderToStaticMarkup(React.createElement(CorporateActionClassicWorkspace, { ...props, search: '' }));
    expect(cleared).toMatch(/<td\b[^>]*>HDBFS<\/td>/);
    expect(cleared).not.toContain('aria-label="Clear corporate action search"');
  });
});
