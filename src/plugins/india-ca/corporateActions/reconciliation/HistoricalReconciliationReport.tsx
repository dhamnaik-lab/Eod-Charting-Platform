import { useEffect, useRef, useState } from 'react';
import type { CorporateActionHistoricalReport, DesktopApi } from '@/platform/types';

type Report = CorporateActionHistoricalReport;
type View = 'exceptions' | 'ledger' | 'imports';
type Api = Pick<DesktopApi, 'previewCorporateActionHistory' | 'onDatabaseChanged' | 'saveTextExport'>;
const PAGE_SIZE = 50;

export const reportLabel = (code: string) => code.replaceAll('_', ' ').toLowerCase();
const number = (n: number) => n.toLocaleString('en-IN');

export function reportRows(report: Report, view: View) {
  return view === 'imports' ? report.imports
    : view === 'ledger' ? report.ledger : report.ledger.filter(row => row.outcome !== 'REPRODUCIBLE');
}

export function HistoricalReportSummary({ report }: { report: Report }) {
  return <>
    <p>Database {report.databasePath} · {report.databaseId}<br />
      Build {report.build?.buildNumber ?? 'unknown'} · Rule {report.ruleVersion}</p>
    <p>{number(report.imports.length)} source rows · {number(report.eventCount)} source events · {number(report.componentCount)} components
      {' · '}{number(report.approvedLinkCount)} ledger links · {number(report.ledger.length)} ledger actions · {number(report.revokedActionCount)} revocation records</p>
    <p>Source outcomes · {Object.entries(report.sourceOutcomes).map(([key, count]) => `${reportLabel(key)} ${number(count)}`).join(' · ') || 'none'}</p>
    <p>Ledger assessments · {Object.entries(report.ledgerOutcomes).map(([key, count]) => `${reportLabel(key)} ${number(count)}`).join(' · ') || 'none'}</p>
    <details>
      <summary>Stored official fetch coverage</summary>
      <p>Earliest and latest recorded bounds can contain gaps.</p>
      {report.coverage.map(c => <p key={JSON.stringify([c.exchange, c.source])}>{c.exchange} · {c.source} · {c.earliest} to {c.latest} ({number(c.ranges)} ranges)</p>)}
      {report.coverage.length === 0 && <p>No stored fetch coverage.</p>}
    </details>
  </>;
}

export function HistoricalReconciliationReport({ api, databasePath }: { api: Api; databasePath: string }) {
  const [report, setReport] = useState<Report | null>(null);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [view, setView] = useState<View>('exceptions');
  const [page, setPage] = useState(0);
  const generation = useRef(0);
  useEffect(() => {
    const stop = api.onDatabaseChanged(() => {
      generation.current += 1;
      setReport(null);
      setBusy(false);
      setMessage('Database context changed. Run the report again.');
    });
    return () => { generation.current += 1; stop(); };
  }, [api]);

  async function run() {
    const request = ++generation.current;
    setBusy(true);
    setReport(null);
    setPage(0);
    setMessage('Reading the database and exact raw price windows…');
    try {
      const result = await api.previewCorporateActionHistory(databasePath);
      if (generation.current !== request) return;
      setReport(result);
      setMessage('Historical report ready.');
    } catch (error) {
      if (generation.current === request) setMessage(String(error));
    } finally {
      if (generation.current === request) setBusy(false);
    }
  }

  async function save() {
    if (!report) return;
    const request = generation.current;
    setBusy(true);
    try {
      const result = await api.saveTextExport({
        title: 'Save historical reconciliation', suggestedFileName: 'corporate-action-history.json',
        content: JSON.stringify(report, null, 2), defaultExtension: 'json',
        filterName: 'JSON', filterExtensions: ['json'],
      });
      if (generation.current === request) setMessage(result.success ? 'Saved the full historical report.' : 'Export cancelled.');
    } catch (error) {
      if (generation.current === request) setMessage(String(error));
    } finally {
      if (generation.current === request) setBusy(false);
    }
  }

  const rows = report ? reportRows(report, view) : [];
  const pages = Math.max(1, Math.ceil(rows.length / PAGE_SIZE));
  return <section aria-label="Historical reconciliation" className="ca-diagnostics">
    <h3>Historical reconciliation</h3>
    <p>Read-only report for the entire active database. It compares linked source terms with the ledger and checks cash factors against the current raw close for the exact symbol. Scheme authority and identity disputes require review.</p>
    <button type="button" disabled={busy} onClick={() => void run()}>Run historical report</button>{' '}
    <button type="button" disabled={busy || !report} onClick={() => void save()}>Export full report</button>
    <p role="status">{message}</p>
    {report && <>
      <HistoricalReportSummary report={report} />
      <label>Show <select value={view} onChange={e => { setView(e.target.value as View); setPage(0); }}>
        <option value="exceptions">Ranked ledger exceptions</option>
        <option value="ledger">All ledger assessments</option>
        <option value="imports">All source outcomes</option>
      </select></label>
      <p>{number(rows.length)} rows · page {page + 1} of {pages}{' '}
        <button type="button" disabled={page === 0} onClick={() => setPage(i => i - 1)}>Previous</button>{' '}
        <button type="button" disabled={page + 1 >= pages} onClick={() => setPage(i => i + 1)}>Next</button>
      </p>
      <div className="ca-diagnostic-scroll"><table aria-label="Historical reconciliation results">
        <thead><tr><th scope="col">Record</th><th scope="col">Outcome and reason</th><th scope="col">Evidence and next action</th></tr></thead>
        <tbody>{rows.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE).map(row => 'actionId' in row
          ? <tr key={row.actionId}>
            <td>Adjustment #{row.actionId} · {row.exchange}:{row.symbol}<br />{row.actionType} · {row.exDate}</td>
            <td>{reportLabel(row.outcome)}<br />{reportLabel(row.reason)}</td>
            <td>Stored factor {row.storedFactor ?? 'unknown'} · Comparison {row.comparisonFactor ?? 'unavailable'}<br />
              {row.previousDate && <>Raw close {row.previousClose} on {row.previousDate}<br /></>}
              Imports {row.importIds.join(', ') || 'none'}<br />{row.owner === 'None' ? '' : `${row.owner} · `}{row.nextAction}</td>
          </tr>
          : <tr key={row.importId}>
            <td>Import #{row.importId} · {row.exchange}:{row.symbol ?? 'Unmatched'}<br />{row.actionType} · {row.exDate ?? 'No ex-date'}</td>
            <td>{reportLabel(row.decision.outcome)} · {row.reviewStatus}<br />{reportLabel(row.decision.primaryReason)}</td>
            <td>{row.decision.owner === 'None' ? '' : `${row.decision.owner} · `}{row.decision.nextAction}<br />
              Review again when {row.decision.retryTrigger.toLowerCase()}.
              {row.decision.ledgerActionId !== null && <> Ledger #{row.decision.ledgerActionId}.</>}
              {row.decision.evidenceId !== null && <> Evidence #{row.decision.evidenceId}.</>}
            </td>
          </tr>)}</tbody>
      </table></div>
    </>}
  </section>;
}
