import { useEffect, useMemo, useRef, useState } from 'react';
import { getDesktopApi, type MarketHoliday } from '@/platform';
import type {
  OfficialHolidayAcceptedSnapshot, OfficialHolidayCsvPreview, OfficialHolidayEntry,
  HolidaySourceRow, OfficialHolidaySyncPreview,
} from '@/types/desktop';
import { notifyMarketHolidaysChanged } from '@/features/charts/marketHolidaysService';
import { useChartStore } from '@/store/chartStore';
import { getErrorMessage } from './formatError';
import { ManualHolidays } from './ManualHolidays';
import {
  dateInputStyle,
  marketHolidayCardStyle,
  marketHolidayHeaderStyle,
  marketHolidayPageStyle,
  marketHolidayScrollBodyStyle,
  marketHolidayStatusStyle,
  modeSelectStyle,
  sectionTitleStyle,
  secondaryButtonStyle,
} from './BhavcopyDownloadWindow.styles';

type HolidayStatusKind = 'info' | 'success' | 'error';
type HolidayStatus = { kind: HolidayStatusKind; message: string; time: string };

export function OfficialHolidays({ active }: { active: boolean }) {
  const api = getDesktopApi();
  const activeDatabasePath = useChartStore((state) => state.snapshot?.activeDatabasePath ?? null);
  const [holidays, setHolidays] = useState<MarketHoliday[]>([]);
  const [holidayDatabasePath, setHolidayDatabasePath] = useState<string | null>(null);
  const holidayRequestIdRef = useRef(0);
  const visibleHolidays = holidayDatabasePath === activeDatabasePath ? holidays : [];
  const [holidaysLoading, setHolidaysLoading] = useState(false);
  const [newHolidayDate, setNewHolidayDate] = useState('');
  const [newHolidayName, setNewHolidayName] = useState('');
  const [, setHolidayError] = useState<string | null>(null);
  const [holidayStatus, setHolidayStatus] = useState<HolidayStatus>({ kind: 'info', message: 'Press Refresh to load the holiday list.', time: '' });
  const [holidayMutationPending, setHolidayMutationPending] = useState<'add' | number | null>(null);
  const holidayMutationInFlightRef = useRef(false);
  const holidayMutationVersionRef = useRef(0);
  const [deleteConfirmId, setDeleteConfirmId] = useState<number | null>(null);
  const [officialPreview, setOfficialPreview] = useState<OfficialHolidaySyncPreview | null>(null);
  const [officialCoverage, setOfficialCoverage] = useState<OfficialHolidayAcceptedSnapshot[]>([]);
  const [officialBusy, setOfficialBusy] = useState(false);
  const [officialReviewed, setOfficialReviewed] = useState(false);
  const [officialSelected, setOfficialSelected] = useState<{NSE: boolean; BSE: boolean}>({NSE: true,BSE: true});
  const officialRequestVersionRef = useRef(0);
  const [officialPreviewDbPath, setOfficialPreviewDbPath] = useState<string | null>(null);
  // HOL-06: year-scoped official calendars, rendered per exchange.
  const [holidayYear, setHolidayYear] = useState<number>(new Date().getFullYear());
  // HOL-06: years that actually hold an accepted calendar, so the selector can
  // never hide data the database already has.
  const [availableHolidayYears, setAvailableHolidayYears] = useState<number[]>([]);
  // HOL-06: nothing loads automatically on tab entry; Refresh (or a year change)
  // is the only trigger. 0 means "not requested yet".
  const [holidayRefreshVersion, setHolidayRefreshVersion] = useState(0);
  // HOL-06: the legacy manual list follows the selected year, because the year
  // selector must control what the operator sees.
  const [manualShowAllYears, setManualShowAllYears] = useState(false);
  const manualHolidaysForYear = manualShowAllYears
    ? visibleHolidays
    : visibleHolidays.filter((row) => row.date.startsWith(`${holidayYear}`));
  // Years offered in the selector: everything the database holds, plus the
  // current and next year so a new calendar can be registered before it exists.
  const holidayYearOptions = useMemo(() => {
    const current = new Date().getFullYear();
    const years = new Set<number>([current, current + 1, holidayYear, ...availableHolidayYears]);
    return [...years].sort((left, right) => right - left);
  }, [availableHolidayYears, holidayYear]);
  const [officialEntries, setOfficialEntries] = useState<OfficialHolidayEntry[]>([]);
  const [holidaySources, setHolidaySources] = useState<HolidaySourceRow[]>([]);
  // HOL-06: CSV import of official calendars (preview, then explicit Import).
  const [csvPreview, setCsvPreview] = useState<OfficialHolidayCsvPreview | null>(null);
  const [csvText, setCsvText] = useState<string | null>(null);
  const [csvBusy, setCsvBusy] = useState(false);
  const csvInputRef = useRef<HTMLInputElement | null>(null);
  // HOL-06: inline editor for the per-exchange source URL.
  const [editingSourceExchange, setEditingSourceExchange] = useState<string | null>(null);
  const [sourceUrlDraft, setSourceUrlDraft] = useState('');
  const [sourceFragmentsDraft, setSourceFragmentsDraft] = useState('');
  const [sourceSaving, setSourceSaving] = useState(false);

  const reportHolidayStatus = (kind: HolidayStatusKind, message: string) => {
    setHolidayStatus({ kind, message, time: new Date().toLocaleTimeString() });
  };

  const loadHolidays = async () => {
    const databasePath = useChartStore.getState().snapshot?.activeDatabasePath ?? null;
    const requestId = ++holidayRequestIdRef.current;
    const isCurrentRequest = () => requestId === holidayRequestIdRef.current &&
      (useChartStore.getState().snapshot?.activeDatabasePath ?? null) === databasePath;
    if (!api) {
      const message = 'Holiday service is unavailable.';
      setHolidayError(message);
      reportHolidayStatus('error', message);
      return;
    }
    setHolidaysLoading(true);
    setHolidayError(null);
    reportHolidayStatus('info', 'Refreshing holiday list...');
    try {
      const rows = await api.listMarketHolidays();
      if (!isCurrentRequest()) return;
      setHolidays(rows);
      setHolidayDatabasePath(databasePath);
      reportHolidayStatus('success', `Holiday list refreshed: ${rows.length} records.`);
    } catch (err) {
      if (isCurrentRequest()) {
        const message = getErrorMessage(err);
        setHolidayError(message);
        reportHolidayStatus('error', `Unable to refresh holidays: ${message}`);
      }
    } finally {
      if (isCurrentRequest()) setHolidaysLoading(false);
    }
  };

  useEffect(() => {
    // Never retain rows or pending responses from a previously active database.
    // Also clear operation status and mutation guards before loading the next database.
    holidayRequestIdRef.current += 1;
    holidayMutationVersionRef.current += 1;
    holidayMutationInFlightRef.current = false;
    setHolidayMutationPending(null);
    setHolidays([]);
    setHolidayDatabasePath(null);
    setOfficialCoverage([]);
    setHolidayError(null);
    setDeleteConfirmId(null);
    officialRequestVersionRef.current += 1;
    setOfficialPreview(null);
    setOfficialPreviewDbPath(null);
    setOfficialReviewed(false);
    setOfficialBusy(false);
    setHolidaysLoading(false);
    reportHolidayStatus('info', 'Holiday database changed; press Refresh to load.');
  }, [activeDatabasePath]);

  // The charts count the days ahead with these holidays, so they read them again after a change here.
  useEffect(() => notifyMarketHolidaysChanged(), [holidays, officialCoverage, officialEntries]);

  const handlePreviewOfficialHolidays = async () => {
    if (!api || officialBusy || holidayMutationInFlightRef.current) return;
    const databasePath = useChartStore.getState().snapshot?.activeDatabasePath ?? null;
    const version = ++officialRequestVersionRef.current;
    const stillActive = () => version === officialRequestVersionRef.current &&
      databasePath === (useChartStore.getState().snapshot?.activeDatabasePath ?? null);
    setOfficialBusy(true);
    setOfficialPreview(null);
    setOfficialPreviewDbPath(null);
    setOfficialReviewed(false);
    reportHolidayStatus('info', 'Checking official NSE/BSE equity holiday sources...');
    try {
      // HOL-06: sync the year the operator selected, so a new year can be
      // captured from the UI without a release.
      const result = await api.previewOfficialExchangeHolidays(holidayYear);
      if (!stillActive()) return;
      setOfficialPreview(result);
      setOfficialPreviewDbPath(databasePath);
      const verified = result.exchanges.filter((x) => x.verified).length;
      reportHolidayStatus(verified === 2 ? 'success' : 'info',
        `Official preview: ${verified}/2 exchanges verified for ${result.year}. Review before accepting.`);
    } catch (error) {
      if (stillActive()) reportHolidayStatus('error', `Official calendar check failed: ${getErrorMessage(error)}`);
    } finally {
      if (stillActive()) setOfficialBusy(false);
    }
  };

  const handleAcceptOfficialHolidays = async () => {
    if (!api || !officialPreview || !officialReviewed || officialBusy || holidayMutationInFlightRef.current) return;
    const databasePath = useChartStore.getState().snapshot?.activeDatabasePath ?? null;
    if (databasePath !== officialPreviewDbPath) return;
    const exchanges = officialPreview.exchanges.filter((x) => x.verified &&
      officialSelected[x.exchange]).map((x) => x.exchange);
    if (exchanges.length === 0) {
      reportHolidayStatus('error', 'Select at least one verified exchange for acceptance.');
      return;
    }
    const version = ++officialRequestVersionRef.current;
    const stillActive = () => version === officialRequestVersionRef.current &&
      databasePath === (useChartStore.getState().snapshot?.activeDatabasePath ?? null);
    setOfficialBusy(true);
    reportHolidayStatus('info', `Accepting official ${exchanges.join(' and ')} holidays...`);
    try {
      const result = await api.applyOfficialExchangeHolidays(officialPreview.token, exchanges);
      if (!stillActive()) return;
      setOfficialPreview(null);
      setOfficialPreviewDbPath(null);
      try {
        const coverage = await api.listOfficialExchangeHolidaySnapshots(result.year);
        if (stillActive()) setOfficialCoverage(coverage);
      } catch { /* Keep accepted result; a subsequent Refresh will retry coverage listing. */ }
      if (!stillActive()) return;
      reportHolidayStatus('success', `Accepted ${result.records} official ${result.year} records: ${result.accepted.join(', ')}. Shared/user holidays retained.`);
    } catch (error) {
      if (stillActive()) reportHolidayStatus('error', `Official calendar acceptance failed: ${getErrorMessage(error)}`);
    } finally {
      if (stillActive()) setOfficialBusy(false);
    }
  };

  const handleAddHoliday = async () => {
    if (holidayMutationInFlightRef.current) return;
    if (!newHolidayDate || !newHolidayName.trim()) {
      reportHolidayStatus('error', 'Enter a valid date and holiday name.');
      return;
    }
    if (!api) {
      reportHolidayStatus('error', 'Holiday service is unavailable.');
      return;
    }
    const databasePath = useChartStore.getState().snapshot?.activeDatabasePath ?? null;
    const mutationVersion = holidayMutationVersionRef.current;
    const isCurrentMutation = () => mutationVersion === holidayMutationVersionRef.current &&
      (useChartStore.getState().snapshot?.activeDatabasePath ?? null) === databasePath;
    holidayMutationInFlightRef.current = true;
    setHolidayMutationPending('add');
    setHolidayError(null);
    reportHolidayStatus('info', 'Adding holiday...');
    try {
      const added = await api.addMarketHoliday(newHolidayDate, newHolidayName);
      if (!isCurrentMutation()) return;
      // An earlier read must not overwrite the newly added row.
      holidayRequestIdRef.current += 1;
      setHolidaysLoading(false);
      setHolidays((prev) => [...(holidayDatabasePath === databasePath ? prev : []), added]
        .sort((a, b) => a.date.localeCompare(b.date)));
      setHolidayDatabasePath(databasePath);
      setNewHolidayDate('');
      setNewHolidayName('');
      reportHolidayStatus('success', `Holiday added: ${added.date} — ${added.name}.`);
    } catch (err) {
      if (isCurrentMutation()) {
        const message = getErrorMessage(err);
        setHolidayError(message);
        reportHolidayStatus('error', `Unable to add holiday: ${message}`);
      }
    } finally {
      if (isCurrentMutation()) {
        holidayMutationInFlightRef.current = false;
        setHolidayMutationPending(null);
      }
    }
  };

  const handleDeleteHoliday = async (id: number) => {
    if (holidayMutationInFlightRef.current) return;
    if (!api) {
      reportHolidayStatus('error', 'Holiday service is unavailable.');
      return;
    }
    const deleted = visibleHolidays.find((row) => row.id === id);
    const databasePath = useChartStore.getState().snapshot?.activeDatabasePath ?? null;
    const mutationVersion = holidayMutationVersionRef.current;
    const isCurrentMutation = () => mutationVersion === holidayMutationVersionRef.current &&
      (useChartStore.getState().snapshot?.activeDatabasePath ?? null) === databasePath;
    holidayMutationInFlightRef.current = true;
    setHolidayMutationPending(id);
    setHolidayError(null);
    reportHolidayStatus('info', 'Removing holiday...');
    try {
      await api.deleteMarketHoliday(id);
      if (!isCurrentMutation()) return;
      holidayRequestIdRef.current += 1;
      setHolidaysLoading(false);
      setHolidays((prev) => prev.filter((h) => h.id !== id));
      setDeleteConfirmId(null);
      reportHolidayStatus('success', deleted
        ? `Holiday removed: ${deleted.date} — ${deleted.name}.`
        : 'Holiday removed successfully.');
    } catch (err) {
      if (isCurrentMutation()) {
        const message = getErrorMessage(err);
        setHolidayError(message);
        reportHolidayStatus('error', `Unable to remove holiday: ${message}`);
      }
    } finally {
      if (isCurrentMutation()) {
        holidayMutationInFlightRef.current = false;
        setHolidayMutationPending(null);
      }
    }
  };

  // HOL-06: one read-only call returns the official entries, the registered
  // sources and the accepted snapshots for the selected year. This used to be
  // three separate IPC calls, each opening its own SQLite connection, which is
  // what made opening this tab feel slow. It reads the database only - no
  // network happens until the operator presses Sync.
  useEffect(() => {
    if (!active || !activeDatabasePath || !api) return;
    let cancelled = false;
    const databasePath = activeDatabasePath;
    void (async () => {
      try {
        const view = await api.getHolidayCalendarView(holidayYear);
        if (cancelled) return;
        if ((useChartStore.getState().snapshot?.activeDatabasePath ?? null) !== databasePath) return;
        setOfficialEntries(view.officialEntries);
        setAvailableHolidayYears(view.availableYears);
        setHolidaySources(view.sources);
        setOfficialCoverage(view.snapshots);
      } catch (err) {
        if (cancelled) return;
        setOfficialEntries([]);
        setHolidaySources([]);
        setOfficialCoverage([]);
        reportHolidayStatus('error', err instanceof Error ? err.message : String(err));
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, activeDatabasePath, holidayYear, holidayRefreshVersion]);

  const saveHolidaySourceUrl = async (exchange: string) => {
    if (!api || sourceSaving) return;
    setSourceSaving(true);
    try {
      const fragments = sourceFragmentsDraft
        .split('\n')
        .map((line) => line.trim())
        .filter((line) => line.length > 0);
      const saved = await api.upsertHolidaySourceUrl({
        exchange,
        year: holidayYear,
        url: sourceUrlDraft,
        requiredFragments: fragments.length > 0 ? fragments : undefined,
      });
      setHolidaySources((rows) => {
        const kept = rows.filter((row) => !(row.exchange === exchange && row.documentIndex === saved.documentIndex));
        return [...kept, saved].sort(
          (a, b) => a.exchange.localeCompare(b.exchange) || a.documentIndex - b.documentIndex,
        );
      });
      setEditingSourceExchange(null);
      reportHolidayStatus(
        'success',
        `${exchange} ${holidayYear} source saved. Run Sync Official Holidays to fetch and validate it.`,
      );
    } catch (err) {
      reportHolidayStatus('error', err instanceof Error ? err.message : String(err));
    } finally {
      setSourceSaving(false);
    }
  };

  const handleCsvFile = async (file: File) => {
    if (!api) return;
    setCsvBusy(true);
    setCsvPreview(null);
    setCsvText(null);
    try {
      const text = await file.text();
      const preview = await api.previewOfficialHolidayCsv(text);
      setCsvText(text);
      setCsvPreview(preview);
      reportHolidayStatus(
        'info',
        `CSV validated: ${preview.totalRows} rows in ${preview.groups.length} exchange/year blocks. Review, then Import.`,
      );
    } catch (err) {
      reportHolidayStatus('error', err instanceof Error ? err.message : String(err));
    } finally {
      setCsvBusy(false);
    }
  };

  const handleCsvImport = async () => {
    if (!api || !csvPreview || !csvText) return;
    setCsvBusy(true);
    try {
      const result = await api.applyOfficialHolidayCsv(csvText, csvPreview.sha256);
      setCsvPreview(null);
      setCsvText(null);
      reportHolidayStatus(
        'success',
        `Imported ${result.rows} official rows across ${result.groups} blocks (years ${result.years.join(', ')}).`,
      );
      setHolidayRefreshVersion((version) => version + 1);
    } catch (err) {
      reportHolidayStatus('error', err instanceof Error ? err.message : String(err));
    } finally {
      setCsvBusy(false);
    }
  };

  if (!active) return null;
  return (
    <div style={marketHolidayPageStyle}>
      <div style={marketHolidayHeaderStyle}>
        <div style={{ minWidth: 0 }}>
          <div style={sectionTitleStyle}>Market Holiday</div>
          <div style={{ marginTop: 3, color: 'var(--text-dim)', fontSize: 12 }}>
            Manage holiday dates excluded from bhavcopy downloads.
          </div>
        </div>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexShrink: 0 }}>
          <button
            type="button"
            aria-label="Sync official NSE and BSE holidays"
            style={{ ...secondaryButtonStyle, borderRadius: 14, padding: '4px 12px' }}
            disabled={officialBusy || holidaysLoading || holidayMutationPending !== null}
            onClick={() => void handlePreviewOfficialHolidays()}
            title={`Fetch and validate the official ${holidayYear} calendar from the registered sources`}
          >{officialBusy ? 'Checking...' : `Sync Official Holidays (${holidayYear})`}</button>
        <button
          type="button"
          aria-label="Refresh market holidays"
          style={{ ...secondaryButtonStyle, flexShrink: 0, borderRadius: 14, padding: '4px 12px' }}
          onClick={() => {
            setHolidayRefreshVersion((version) => version + 1);
            void loadHolidays();
          }}
          disabled={holidaysLoading || holidayMutationPending !== null}
        >
          {holidaysLoading ? 'Refreshing...' : 'Refresh'}
        </button>
        </div>
      </div>

      <div style={marketHolidayScrollBodyStyle}>
      <div style={marketHolidayCardStyle} aria-label="Official holiday calendar by year">
        <div style={{ display: 'flex', alignItems: 'baseline', gap: 8, flexWrap: 'wrap' }}>
          <span style={{ ...sectionTitleStyle, fontSize: 12 }}>Official calendars</span>
          <span style={{ color: 'var(--text-dim)', fontSize: 11 }}>Accepted exchange data only</span>
          <input
            ref={csvInputRef}
            type="file"
            accept=".csv,text/csv"
            style={{ display: 'none' }}
            onChange={(event) => {
              const file = event.target.files?.[0];
              event.target.value = '';
              if (file) void handleCsvFile(file);
            }}
          />
          <button
            type="button"
            style={{ ...secondaryButtonStyle, marginLeft: 'auto', borderRadius: 12, padding: '3px 10px', fontSize: 11 }}
            disabled={csvBusy}
            onClick={() => csvInputRef.current?.click()}
          >{csvBusy ? 'Working...' : 'Import official CSV'}</button>
        </div>
        <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
          <label htmlFor="official-holiday-year" style={{ fontSize: 12 }}>Calendar year</label>
          <select
            id="official-holiday-year"
            value={holidayYear}
            onChange={(event) => {
              setHolidayYear(Number(event.target.value));
              setHolidayRefreshVersion((version) => version + 1);
            }}
            style={{ ...modeSelectStyle, width: 104 }}
          >
            {holidayYearOptions.map((year) => (
              <option key={year} value={year}>{year}</option>
            ))}
          </select>
          <span style={{ color: 'var(--text-dim)', fontSize: 11 }}>
            Only accepted official calendars are used. Nothing before 2026 is stored unless it came from an official source.
          </span>
        </div>
        {csvPreview && (
          <div
            style={{ border: '1px solid var(--border2)', borderRadius: 5, padding: '7px 9px', fontSize: 11 }}
            aria-label="Official holiday CSV preview"
          >
            <div style={{ fontWeight: 600, marginBottom: 4 }}>
              CSV preview — {csvPreview.totalRows} rows, SHA-256 {csvPreview.sha256.slice(0, 12)}…
            </div>
            {csvPreview.groups.map((group) => (
              <div key={`${group.exchange}-${group.year}`} style={{ display: 'flex', gap: 8 }}>
                <span style={{ fontFamily: 'monospace' }}>{group.exchange} {group.year}</span>
                <span>{group.rows} rows</span>
                <span style={{ color: 'var(--text-dim)' }}>replaces {group.replacesExisting} stored</span>
              </div>
            ))}
            <div style={{ display: 'flex', gap: 6, marginTop: 6 }}>
              <button
                type="button"
                style={{ ...secondaryButtonStyle, borderRadius: 12, padding: '2px 10px' }}
                disabled={csvBusy}
                onClick={() => void handleCsvImport()}
              >{csvBusy ? 'Importing...' : 'Import into database'}</button>
              <button
                type="button"
                style={{ ...secondaryButtonStyle, borderRadius: 12, padding: '2px 10px' }}
                disabled={csvBusy}
                onClick={() => { setCsvPreview(null); setCsvText(null); }}
              >Cancel</button>
            </div>
          </div>
        )}
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
          {(['NSE', 'BSE'] as const).map((exchange) => {
            const baseSource = holidaySources.find((row) => row.exchange === exchange && row.documentIndex === 0);
            const rows = officialEntries.filter((entry) => entry.exchange === exchange);
            const accepted = officialCoverage.find(
              (row) => row.exchange === exchange && row.year === holidayYear,
            );
            return (
              <div key={exchange} style={{ minWidth: 0 }}>
                <div style={{ fontWeight: 600, fontSize: 12, marginBottom: 3 }}>
                  {exchange} equity — {rows.length} {rows.length === 1 ? 'holiday' : 'holidays'}
                </div>
                <div
                  style={{
                    fontSize: 11,
                    marginBottom: 3,
                    overflowWrap: 'anywhere',
                    color: baseSource ? 'var(--text-dim)' : 'var(--red-text)',
                  }}
                >
                  {baseSource
                    ? `Source: ${baseSource.url}`
                    : `No official source registered for ${exchange} ${holidayYear}.`}
                </div>
                {baseSource && (
                  <div style={{ fontSize: 10, color: 'var(--text-mute)', marginBottom: 4 }}>
                    {baseSource.parser} ·{' '}
                    {baseSource.expectedRows === null
                      ? 'row count not pinned'
                      : `expected ${baseSource.expectedRows} rows`}{' '}
                    · updated {baseSource.updatedAt}
                  </div>
                )}
                {accepted && (
                  <div style={{ fontSize: 10, color: 'var(--text-dim)', marginBottom: 4 }}>
                    Accepted {accepted.acceptedAt} · {accepted.recordCount} records · SHA-256{' '}
                    {accepted.sourceSha256.slice(0, 12)}…
                  </div>
                )}
                {editingSourceExchange === exchange ? (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 4, marginBottom: 6 }}>
                    <input
                      value={sourceUrlDraft}
                      onChange={(event) => setSourceUrlDraft(event.target.value)}
                      aria-label={`${exchange} holiday source URL`}
                      placeholder="https://www.nseindia.com/... or https://www.bseindia.com/..."
                      style={{ ...dateInputStyle, fontFamily: 'monospace', fontSize: 11 }}
                    />
                    {exchange === 'BSE' && (
                      <textarea
                        value={sourceFragmentsDraft}
                        onChange={(event) => setSourceFragmentsDraft(event.target.value)}
                        aria-label={`${exchange} holiday source required fragments`}
                        placeholder={'One required notice fragment per line, e.g.\nNotice No. 20251212-8'}
                        rows={3}
                        style={{ ...dateInputStyle, fontFamily: 'monospace', fontSize: 11, resize: 'vertical' }}
                      />
                    )}
                    <div style={{ fontSize: 10, color: 'var(--text-mute)' }}>
                      https only, host limited to nseindia.com / bseindia.com.
                      {exchange === 'BSE' && ' Fragments pin the notice identity so a changed notice fails closed.'}
                    </div>
                    <div style={{ display: 'flex', gap: 6 }}>
                      <button
                        type="button"
                        style={{ ...secondaryButtonStyle, borderRadius: 12, padding: '2px 10px' }}
                        disabled={sourceSaving || sourceUrlDraft.trim().length === 0}
                        onClick={() => void saveHolidaySourceUrl(exchange)}
                      >{sourceSaving ? 'Saving...' : 'Save source'}</button>
                      <button
                        type="button"
                        style={{ ...secondaryButtonStyle, borderRadius: 12, padding: '2px 10px' }}
                        disabled={sourceSaving}
                        onClick={() => setEditingSourceExchange(null)}
                      >Cancel</button>
                    </div>
                  </div>
                ) : (
                  <button
                    type="button"
                    style={{ ...secondaryButtonStyle, borderRadius: 12, padding: '2px 10px', marginBottom: 6, fontSize: 11 }}
                    onClick={() => {
                      setEditingSourceExchange(exchange);
                      setSourceUrlDraft(baseSource?.url ?? '');
                      setSourceFragmentsDraft((baseSource?.requiredFragments ?? []).join('\n'));
                    }}
                  >{baseSource ? 'Edit source URL' : 'Register source URL'}</button>
                )}
                {rows.length === 0 ? (
                  <div style={{ fontSize: 12, color: 'var(--text-dim)' }}>Not yet accepted for {holidayYear}.</div>
                ) : (
                  rows.map((entry) => (
                    <div
                      key={`${entry.exchange}-${entry.date}`}
                      style={{ display: 'flex', gap: 8, fontSize: 11, fontFamily: 'monospace' }}
                    >
                      <span style={{ color: 'var(--text-dim)' }}>{entry.date}</span>
                      <span style={{ overflowWrap: 'anywhere' }}>{entry.name}</span>
                    </div>
                  ))
                )}
              </div>
            );
          })}
        </div>
      </div>

      {officialPreview && officialPreviewDbPath === activeDatabasePath && (
        <div style={{ ...marketHolidayCardStyle, maxHeight: 200, overflowY: 'auto', fontSize: 12 }}
          aria-label="Official holiday sync preview">
          <div style={{ fontWeight: 600, marginBottom: 5 }}>Official {officialPreview.year} cash-market holidays — preview only, no changes yet</div>
          {officialPreview.exchanges.map((entry) => (
            <div key={entry.exchange} style={{ marginBottom: 6 }}>
              <label style={{ display: 'flex', gap: 7, alignItems: 'center' }}>
                <input type="checkbox" checked={entry.verified && officialSelected[entry.exchange]}
                  disabled={!entry.verified || officialBusy}
                  onChange={(e) => setOfficialSelected((old) => ({ ...old, [entry.exchange]: e.target.checked }))}/>
                <strong>{entry.exchange} equity</strong>
                <span>{entry.verified ? `${entry.holidays.length} holidays; ${entry.newDates.length} additions, ${entry.changedNames.length} name differences, ${entry.legacyOnlyDates.length} local-only dates` : 'Unavailable — not eligible for acceptance'}</span>
              </label>
              <div style={{ paddingLeft: 22, color: entry.verified ? 'var(--text-dim)' : 'var(--red)' }}>{entry.message}</div>
              {entry.sourceUrls.map((url) => <div key={url} style={{ paddingLeft: 22, overflowWrap: 'anywhere' }}><a href={url} target="_blank" rel="noreferrer">{url}</a></div>)}
              {entry.verified && entry.sourceSha256 && <div style={{ paddingLeft: 22, color: 'var(--text-dim)' }}>Source SHA-256: {entry.sourceSha256}</div>}
              {entry.verified && <details style={{ paddingLeft: 22, marginTop: 3 }}>
                <summary>Review all {entry.holidays.length} dated official records</summary>
                {entry.holidays.map((row) => <div key={row.date}>{row.date} — {row.name}</div>)}
              </details>}
              {entry.verified && entry.newDates.length > 0 && <div style={{ paddingLeft: 22 }}>New dates: {entry.newDates.join(', ')}</div>}
              {entry.verified && entry.legacyOnlyDates.length > 0 && <div style={{ paddingLeft: 22 }}>Local-only: {entry.legacyOnlyDates.join(', ')} (not deleted)</div>}
              {entry.verified && entry.changedNames.length > 0 && <div style={{ paddingLeft: 22 }}>Different names: {entry.changedNames.join(', ')}</div>}
            </div>
          ))}
          <label style={{ display: 'block', marginBottom: 5 }}>
            <input type="checkbox" checked={officialReviewed} disabled={officialBusy}
              onChange={(e) => setOfficialReviewed(e.target.checked)}/>
            I reviewed the official records, year and linked exchange notices (including possible amendments).
          </label>
          <button type="button" style={secondaryButtonStyle}
            disabled={officialBusy || !officialReviewed || !officialPreview.exchanges.some((x) => x.verified && officialSelected[x.exchange])}
            onClick={() => void handleAcceptOfficialHolidays()}>Accept selected official calendars</button>
          <button type="button" style={{ ...secondaryButtonStyle, marginLeft: 6 }}
            disabled={officialBusy} onClick={() => { setOfficialPreview(null); setOfficialPreviewDbPath(null); }}>
            Cancel</button>
        </div>
      )}

      <ManualHolidays
        manualShowAllYears={manualShowAllYears}
        holidayYear={holidayYear}
        setManualShowAllYears={setManualShowAllYears}
        manualHolidaysForYear={manualHolidaysForYear}
        holidaysLoading={holidaysLoading}
        deleteConfirmId={deleteConfirmId}
        holidayMutationPending={holidayMutationPending}
        handleDeleteHoliday={handleDeleteHoliday}
        setDeleteConfirmId={setDeleteConfirmId}
        newHolidayDate={newHolidayDate}
        setNewHolidayDate={setNewHolidayDate}
        newHolidayName={newHolidayName}
        setNewHolidayName={setNewHolidayName}
        handleAddHoliday={handleAddHoliday}
      />
      </div>

      <div
        style={marketHolidayStatusStyle}
        role={holidayStatus.kind === 'error' ? 'alert' : 'status'}
        aria-live={holidayStatus.kind === 'error' ? 'assertive' : 'polite'}
        aria-atomic="true"
      >
        <span style={{ color: holidayStatus.kind === 'success' ? 'var(--green)' : holidayStatus.kind === 'error' ? 'var(--red)' : 'var(--text-dim)', fontSize: 12 }} aria-hidden="true">
          ●
        </span>
        <span style={{ flex: 1, minWidth: 0, overflowWrap: 'anywhere' }}>{holidayStatus.message}</span>
        {holidayStatus.time && <span style={{ whiteSpace: 'nowrap', color: 'var(--text-dim)' }}>{holidayStatus.time}</span>}
      </div>
    </div>
  );
}
