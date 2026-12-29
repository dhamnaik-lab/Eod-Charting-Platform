// The Intraday settings dialog (IEOD-01, phase I6).
//
// Design: docs/plans/2026-12-18_IST_INTRADAY_TICK_TO_EOD_DESIGN.md, section 5.
//
// No market is built in. The settings belong to the open database, and an
// exchange name can carry its own copy. The stored ticks and bars are never
// changed by a setting: the settings decide how bars are read and shown. The
// chart clock at the bottom is a setting of this app, not of the database.

import { useEffect, useId, useMemo, useState, type CSSProperties } from 'react';
import {
  getDesktopApi,
  type IntradaySettingsResult,
  type IntradaySettingsValues,
  type SaveIntradaySettingsInput,
} from '@/platform';
import { readExchangeChoices } from '@/features/app/appSettingsService';
import {
  BAR_TIME_SHOWS_CHOICES,
  buildRemoveCopyInput,
  buildSaveInput,
  chartClockChoices,
  chartClockFromForm,
  chartClockToForm,
  DAILY_BARS_USE_CHOICES,
  DAILY_CHARTS_READ_CHOICES,
  FILTERING_CHOICES,
  normalizeExchangeName,
  saveResultLines,
  scopeExchange,
  settingsNeedSaving,
  settingsSourceText,
  utcOffsetChoices,
  WEEKDAY_CHOICES,
  type ChartClockForm,
  type IntradaySettingsScope,
} from '@/features/intraday/intradaySettingsForm';
import {
  applySavedIntradaySettings,
  pcUtcOffsetMinutesNow,
  readChartClock,
  writeChartClock,
} from '@/features/intraday/intradayViewSettings';
import type { ChartClock } from '@/features/intraday/intradaySettings';
import { readDataSource, useDataSourceStore } from '@/features/dataSource/dataSourceStore';
import { useUiStore } from '@/store/uiStore';
import { useWindowStore } from '@/store/windowStore';
import { FloatingWindow } from '@/components/FloatingWindow';
import { IntradaySpikeFilterSection, IntradayStoredDataSection } from '@/components/IntradayDataSections';
import { getActiveChartTab, useChartStore } from '@/store/chartStore';

export const INTRADAY_SETTINGS_WINDOW_ID = 'intraday-settings';

const READ_DELAY_MS = 250;

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function IntradaySettingsDialog() {
  const dialog = useUiStore((state) => state.intradaySettingsDialog);
  const closeDialog = useUiStore((state) => state.closeIntradaySettingsDialog);
  const openLiveWindow = useUiStore((state) => state.openLiveWindow);

  const registerWindow = useWindowStore((state) => state.registerWindow);
  const openWindow = useWindowStore((state) => state.openWindow);
  const focusWindow = useWindowStore((state) => state.focusWindow);
  const closeWindow = useWindowStore((state) => state.closeWindow);

  const [scope, setScope] = useState<IntradaySettingsScope>({ kind: 'database' });
  const [loaded, setLoaded] = useState<IntradaySettingsResult | null>(null);
  const [values, setValues] = useState<IntradaySettingsValues | null>(null);
  const [knownExchanges, setKnownExchanges] = useState<string[]>([]);
  const [clockForm, setClockForm] = useState<ChartClockForm>(() => chartClockToForm(readChartClock()));
  const [reading, setReading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [savedLines, setSavedLines] = useState<string[]>([]);
  const [readCount, setReadCount] = useState(0);

  const api = getDesktopApi();
  // A database with a broker has one time zone, and its charts show it.
  const hasBroker = useDataSourceStore((state) => (state.source?.broker ?? null) !== null);
  // The stored-data section opens on the symbol of the chart.
  const chartInstrument = useChartStore(
    (state) => getActiveChartTab(state.chartTabs, state.activeChartTabId)?.instrument ?? null,
  );
  const exchangeListId = useId();
  const exchange = scopeExchange(scope);
  const waitingForName = scope.kind === 'exchange' && !exchange;
  const pcOffset = loaded?.pcUtcOffsetMinutes ?? pcUtcOffsetMinutesNow();

  useEffect(() => {
    registerWindow({
      id: INTRADAY_SETTINGS_WINDOW_ID,
      title: 'Intraday Settings',
      bounds: { x: 180, y: 80, width: 680, height: 660 },
      minWidth: 520,
      minHeight: 420,
    });
  }, [registerWindow]);

  useEffect(() => {
    if (dialog.open && dialog.openRequestCount > 0) {
      openWindow(INTRADAY_SETTINGS_WINDOW_ID);
      focusWindow(INTRADAY_SETTINGS_WINDOW_ID);
      setClockForm(chartClockToForm(readChartClock()));
      setSavedLines([]);
      setError(null);
      setReadCount((count) => count + 1);
    }
  }, [dialog.open, dialog.openRequestCount, openWindow, focusWindow]);

  useEffect(() => {
    if (!dialog.open) return;
    let active = true;
    // Only the names are offered. None is filled in.
    void readExchangeChoices().then(({ exchanges }) => {
      if (active) setKnownExchanges(exchanges);
    });
    return () => {
      active = false;
    };
  }, [dialog.open]);

  // The settings on screen follow the scope. A typed exchange name is read a
  // moment after the last key, so that each letter does not start a read.
  useEffect(() => {
    if (!api || !dialog.open || waitingForName) {
      if (waitingForName) {
        setLoaded(null);
        setValues(null);
      }
      return;
    }
    let active = true;
    setReading(true);
    const timer = setTimeout(() => {
      api
        .getIntradaySettings({ version: 1, exchange })
        .then((result) => {
          if (!active) return;
          setLoaded(result);
          setValues(result.settings);
          setError(null);
        })
        .catch((reason: unknown) => {
          if (!active) return;
          setLoaded(null);
          setValues(null);
          setError(messageOf(reason));
        })
        .finally(() => {
          if (active) setReading(false);
        });
    }, scope.kind === 'exchange' ? READ_DELAY_MS : 0);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [api, dialog.open, scope.kind, exchange, waitingForName, readCount]);

  const update = (changes: Partial<IntradaySettingsValues>) => {
    setValues((current) => (current ? { ...current, ...changes } : current));
    setError(null);
    setSavedLines([]);
  };

  const send = async (input: SaveIntradaySettingsInput, clock: ChartClock | null) => {
    if (!api || saving) return;
    setSaving(true);
    setError(null);
    setSavedLines([]);
    try {
      const result = await api.saveIntradaySettings(input);
      if (clock) writeChartClock(clock);
      setSavedLines(saveResultLines(result));
      await applySavedIntradaySettings(api);
      setReadCount((count) => count + 1);
      // Database Settings shows the time zone as well.
      void readDataSource(api).catch(() => undefined);
    } catch (reason) {
      setError(messageOf(reason));
    } finally {
      setSaving(false);
    }
  };

  const handleSave = () => {
    if (!values) return;
    const clock = chartClockFromForm(clockForm);
    if (!clock.ok) {
      setError(clock.message);
      return;
    }
    const input = buildSaveInput(scope, values);
    if (!input.ok) {
      setError(input.message);
      return;
    }
    if (!settingsNeedSaving(scope, loaded, values)) {
      setError(null);
      if (hasBroker) {
        setSavedLines(['Nothing was changed.']);
        return;
      }
      // Only the chart clock can have changed, and it is not kept in the database.
      writeChartClock(clock.clock);
      setSavedLines(['The chart clock is saved. The other settings were not changed.']);
      return;
    }
    void send(input.input, hasBroker ? null : clock.clock);
  };

  const handleRemoveCopy = () => {
    const input = buildRemoveCopyInput(scope);
    if (!input.ok) {
      setError(input.message);
      return;
    }
    void send(input.input, null);
  };

  const handleClose = () => {
    closeWindow(INTRADAY_SETTINGS_WINDOW_ID);
    closeDialog();
  };

  if (!dialog.open) return null;

  const disabled = saving || reading || !values;
  const exchangesWithCopies = loaded?.exchangesWithOwnSettings ?? [];
  const exchangeNames = [...new Set([...exchangesWithCopies, ...knownExchanges].map(normalizeExchangeName))]
    .filter(Boolean);

  return (
    <FloatingWindow id={INTRADAY_SETTINGS_WINDOW_ID} onClose={handleClose}>
      <div style={dialogBodyStyle}>
        <div style={referenceBoxStyle}>
          <div>These settings decide how intraday bars are read and shown. No market is built in.</div>
          <div style={{ marginTop: 6, color: 'var(--text-dim)' }}>
            Stored ticks and bars are always kept in UTC and no setting changes them.
          </div>
        </div>

        {!api ? <div style={errorBoxStyle} role="alert">The settings need the desktop app.</div> : null}

        <div style={sectionStyle}>
          <div style={sectionLabelStyle}>Settings of</div>
          <div style={settingsGridStyle}>
            <label style={fieldStyle}>
              <span>Applies to</span>
              <select
                value={scope.kind}
                disabled={saving}
                onChange={(event) => {
                  setScope(event.target.value === 'exchange' ? { kind: 'exchange', name: '' } : { kind: 'database' });
                  setSavedLines([]);
                  setError(null);
                }}
                style={inputStyle}
              >
                <option value="database">This database</option>
                <option value="exchange">One exchange name...</option>
              </select>
            </label>
            {scope.kind === 'exchange' ? (
              <label style={fieldStyle}>
                <span>Exchange name</span>
                <input
                  type="text"
                  value={scope.name}
                  disabled={saving}
                  list={exchangeListId}
                  onChange={(event) => {
                    setScope({ kind: 'exchange', name: event.target.value });
                    setSavedLines([]);
                    setError(null);
                  }}
                  placeholder="The name the symbols are stored under"
                  style={inputStyle}
                />
                <datalist id={exchangeListId}>
                  {exchangeNames.map((name) => (
                    <option key={name} value={name} />
                  ))}
                </datalist>
              </label>
            ) : null}
          </div>
          <div style={{ color: 'var(--text-dim)' }}>{settingsSourceText(scope, loaded)}</div>
          {exchangesWithCopies.length > 0 ? (
            <div style={{ color: 'var(--text-dim)' }}>
              Exchange names with their own settings: {exchangesWithCopies.join(', ')}
            </div>
          ) : null}
          {scope.kind === 'exchange' && loaded?.source === 'exchange' ? (
            <div>
              <button type="button" style={buttonStyle} disabled={disabled} onClick={handleRemoveCopy}>
                Use the database&apos;s settings for {exchange}
              </button>
            </div>
          ) : null}
        </div>

        {reading && !values ? <div style={hintBoxStyle}>Reading the settings...</div> : null}

        {values ? (
          <IntradaySettingsFields
            values={values}
            disabled={disabled}
            onChange={update}
            clockForm={clockForm}
            clockDisabled={saving}
            hasBroker={hasBroker}
            onClockChange={(next) => {
              setClockForm(next);
              setError(null);
              setSavedLines([]);
            }}
            pcUtcOffsetMinutes={pcOffset}
          />
        ) : null}

        {error ? (
          <div style={errorBoxStyle} role="alert">
            <strong>{values ? 'The settings were not saved' : 'The settings could not be read'}</strong>
            <span>{error}</span>
          </div>
        ) : null}

        {savedLines.length > 0 ? (
          <div style={summaryBoxStyle} role="status" aria-live="polite">
            {savedLines.map((line) => (
              <div key={line}>{line}</div>
            ))}
          </div>
        ) : null}

        <div style={footerStyle}>
          <button type="button" style={buttonStyle} onClick={handleClose}>Close</button>
          <button type="button" style={primaryButtonStyle} disabled={disabled || !api} onClick={handleSave}>
            {saving ? 'Saving...' : 'Save'}
          </button>
        </div>

        {/* IEOD-01: sections with buttons of their own; the Save above does not cover them. */}
        <IntradaySpikeFilterSection api={api} />
        <IntradayStoredDataSection
          api={api}
          initialExchange={chartInstrument?.exchange ?? ''}
          initialSymbol={chartInstrument?.symbol ?? ''}
        />
        <div style={sectionStyle}>
          <div style={sectionLabelStyle}>Live feed</div>
          <div style={{ color: 'var(--text-dim)' }}>
            The feed, the replay of a stored day and the live scan are together in the Live window.
          </div>
          <div>
            <button type="button" style={buttonStyle} onClick={openLiveWindow}>Open the Live window</button>
          </div>
        </div>
      </div>
    </FloatingWindow>
  );
}

export interface IntradaySettingsFieldsProps {
  values: IntradaySettingsValues;
  disabled: boolean;
  onChange: (changes: Partial<IntradaySettingsValues>) => void;
  clockForm: ChartClockForm;
  clockDisabled: boolean;
  /** The database has a broker: its charts show the time zone of the database, and there is no other clock. */
  hasBroker?: boolean;
  onClockChange: (next: ChartClockForm) => void;
  pcUtcOffsetMinutes: number;
}

/** The fields of design section 5.2, and the chart clock of this app below them. */
export function IntradaySettingsFields({
  values,
  disabled,
  onChange: update,
  clockForm,
  clockDisabled,
  hasBroker = false,
  onClockChange,
  pcUtcOffsetMinutes: pcOffset,
}: IntradaySettingsFieldsProps) {
  const offsetChoices = useMemo(() => utcOffsetChoices(), []);
  return (
    <>
      <div style={sectionStyle}>
        <div style={sectionLabelStyle}>Market time</div>
        <div style={settingsGridStyle}>
          <label style={fieldStyle}>
            <span>Market time zone</span>
            <select
              value={values.marketTimeZone}
              disabled={disabled}
              onChange={(event) => update({ marketTimeZone: event.target.value })}
              style={inputStyle}
            >
              {offsetChoices.map((choice) => (
                <option key={choice.value} value={choice.value}>{choice.label}</option>
              ))}
            </select>
          </label>
          <label style={fieldStyle}>
            <span>First day of week</span>
            <select
              value={values.firstDayOfWeek}
              disabled={disabled}
              onChange={(event) =>
                update({ firstDayOfWeek: event.target.value as IntradaySettingsValues['firstDayOfWeek'] })
              }
              style={inputStyle}
            >
              {WEEKDAY_CHOICES.map((choice) => (
                <option key={choice.value} value={choice.value}>{choice.label}</option>
              ))}
            </select>
          </label>
        </div>
        <div style={{ color: 'var(--text-dim)' }}>
          One fixed offset from UTC for the market. Session times and the market&apos;s days are on this clock.
        </div>
      </div>

      <div style={sectionStyle}>
        <div style={sectionLabelStyle}>Sessions</div>
        <div style={settingsGridStyle}>
          <SessionFields
            label="Day session"
            start={values.daySessionStart}
            end={values.daySessionEnd}
            disabled={disabled}
            onStart={(text) => update({ daySessionStart: text })}
            onEnd={(text) => update({ daySessionEnd: text })}
          />
          <SessionFields
            label="Night session"
            start={values.nightSessionStart}
            end={values.nightSessionEnd}
            disabled={disabled}
            onStart={(text) => update({ nightSessionStart: text })}
            onEnd={(text) => update({ nightSessionEnd: text })}
          />
        </div>
        <div style={{ color: 'var(--text-dim)' }}>
          00:00 to 00:00 means the session is not set. A night session may run through midnight.
          Which live prices are saved is set in Database &gt; Database Settings.
        </div>
        <div style={settingsGridStyle}>
          <label style={fieldStyle}>
            <span>Filtering</span>
            <select
              value={values.filtering}
              disabled={disabled}
              onChange={(event) =>
                update({ filtering: event.target.value as IntradaySettingsValues['filtering'] })
              }
              style={inputStyle}
            >
              {FILTERING_CHOICES.map((choice) => (
                <option key={choice.value} value={choice.value}>{choice.label}</option>
              ))}
            </select>
          </label>
          <label style={{ ...fieldStyle, flexDirection: 'row', alignItems: 'center', marginTop: 22 }}>
            <input
              type="checkbox"
              checked={values.filterWeekends}
              disabled={disabled}
              onChange={(event) => update({ filterWeekends: event.target.checked })}
            />
            <span>Filter weekends</span>
          </label>
        </div>
      </div>

      <div style={sectionStyle}>
        <div style={sectionLabelStyle}>Daily bars</div>
        <div style={settingsGridStyle}>
          <label style={fieldStyle}>
            <span>Daily bars use</span>
            <select
              value={values.dailyBarsUse}
              disabled={disabled}
              onChange={(event) =>
                update({ dailyBarsUse: event.target.value as IntradaySettingsValues['dailyBarsUse'] })
              }
              style={inputStyle}
            >
              {DAILY_BARS_USE_CHOICES.map((choice) => (
                <option key={choice.value} value={choice.value}>{choice.label}</option>
              ))}
            </select>
          </label>
          <label style={fieldStyle}>
            <span>Daily charts read</span>
            <select
              value={values.dailyChartsRead}
              disabled={disabled}
              onChange={(event) =>
                update({ dailyChartsRead: event.target.value as IntradaySettingsValues['dailyChartsRead'] })
              }
              style={inputStyle}
            >
              {DAILY_CHARTS_READ_CHOICES.map((choice) => (
                <option key={choice.value} value={choice.value}>{choice.label}</option>
              ))}
            </select>
          </label>
        </div>
        <div style={{ color: 'var(--text-dim)' }}>
          Daily files built from intraday data are built again when the market time zone or
          &quot;Daily bars use&quot; changes. A symbol&apos;s own daily file is never changed.
          The Scanner reads the same daily bars as the chart, without a last day that was imported
          before its session was over.
        </div>
      </div>

      <div style={sectionStyle}>
        <div style={sectionLabelStyle}>Bar times</div>
        <div style={settingsGridStyle}>
          <label style={fieldStyle}>
            <span>Bar time shows</span>
            <select
              value={values.barTimeShows}
              disabled={disabled}
              onChange={(event) =>
                update({ barTimeShows: event.target.value as IntradaySettingsValues['barTimeShows'] })
              }
              style={inputStyle}
            >
              {BAR_TIME_SHOWS_CHOICES.map((choice) => (
                <option key={choice.value} value={choice.value}>{choice.label}</option>
              ))}
            </select>
          </label>
        </div>
      </div>

      {hasBroker ? null : <div style={sectionStyle}>
        <div style={sectionLabelStyle}>This app</div>
        <div style={settingsGridStyle}>
          <label style={fieldStyle}>
            <span>Chart clock</span>
            <select
              value={clockForm.kind}
              disabled={clockDisabled}
              onChange={(event) =>
                onClockChange({ ...clockForm, kind: event.target.value as ChartClockForm['kind'] })
              }
              style={inputStyle}
            >
              {chartClockChoices(values.marketTimeZone, pcOffset).map((choice) => (
                <option key={choice.value} value={choice.value}>{choice.label}</option>
              ))}
            </select>
          </label>
          {clockForm.kind === 'offset' ? (
            <label style={fieldStyle}>
              <span>Offset from UTC</span>
              <input
                type="text"
                value={clockForm.offsetText}
                disabled={clockDisabled}
                onChange={(event) => onClockChange({ ...clockForm, offsetText: event.target.value })}
                placeholder="+05:30"
                style={inputStyle}
              />
            </label>
          ) : null}
        </div>
        <div style={{ color: 'var(--text-dim)' }}>
          The clock that intraday charts show their times on. It is kept with this app on this PC,
          for every local database. With a broker, charts show the time zone of the database.
        </div>
      </div>}
    </>
  );
}

function SessionFields(props: {
  label: string;
  start: string;
  end: string;
  disabled: boolean;
  onStart: (text: string) => void;
  onEnd: (text: string) => void;
}) {
  return (
    <div style={fieldStyle}>
      <span>{props.label}</span>
      <div style={sessionTimesGridStyle}>
        <input
          type="time"
          value={props.start}
          disabled={props.disabled}
          onChange={(event) => props.onStart(event.target.value)}
          aria-label={`${props.label} start`}
          style={inputStyle}
        />
        <span>to</span>
        <input
          type="time"
          value={props.end}
          disabled={props.disabled}
          onChange={(event) => props.onEnd(event.target.value)}
          aria-label={`${props.label} end`}
          style={inputStyle}
        />
      </div>
    </div>
  );
}

const dialogBodyStyle: CSSProperties = {
  padding: '16px',
  display: 'flex',
  flexDirection: 'column',
  gap: 12,
  minHeight: 0,
  minWidth: 0,
  flex: 1,
  overflow: 'auto',
  fontSize: 11,
};

const referenceBoxStyle: CSSProperties = {
  border: '1px solid var(--border2)',
  background: 'var(--bg3)',
  borderRadius: 4,
  padding: 10,
};

const sectionStyle: CSSProperties = {
  border: '1px solid var(--border2)',
  borderRadius: 4,
  padding: 10,
  display: 'flex',
  flexDirection: 'column',
  gap: 10,
};

const sectionLabelStyle: CSSProperties = {
  color: 'var(--text-dim)',
  fontSize: 10,
  letterSpacing: '0.06em',
  textTransform: 'uppercase',
};

// The columns may become narrower than a field's own width (`minmax(0, 1fr)`), and a field
// shrinks with its column. With plain `1fr` a time field keeps its full width, the two session
// columns grow past the dialog, and the dialog shows a sideways scroll bar.
const settingsGridStyle: CSSProperties = {
  display: 'grid',
  gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr)',
  gap: 10,
};

const sessionTimesGridStyle: CSSProperties = {
  display: 'grid',
  gridTemplateColumns: 'minmax(0, 1fr) auto minmax(0, 1fr)',
  alignItems: 'center',
  gap: 8,
};

const fieldStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 6,
  minWidth: 0,
  color: 'var(--text-dim)',
};

const inputStyle: CSSProperties = {
  height: 30,
  minWidth: 0,
  maxWidth: '100%',
  border: '1px solid var(--border2)',
  background: 'var(--bg3)',
  color: 'var(--text)',
  borderRadius: 4,
  padding: '0 8px',
};

const buttonStyle: CSSProperties = {
  border: '1px solid var(--border2)',
  background: 'var(--bg3)',
  color: 'var(--text)',
  borderRadius: 4,
  padding: '0 10px',
  height: 30,
  cursor: 'pointer',
};

const primaryButtonStyle: CSSProperties = {
  ...buttonStyle,
  border: '1px solid var(--accent)',
  minWidth: 90,
};

const footerStyle: CSSProperties = {
  display: 'flex',
  justifyContent: 'flex-end',
  gap: 8,
};

const hintBoxStyle: CSSProperties = {
  border: '1px solid var(--border2)',
  borderRadius: 4,
  padding: 10,
  color: 'var(--text-dim)',
};

const summaryBoxStyle: CSSProperties = {
  border: '1px solid var(--border2)',
  background: 'var(--bg3)',
  borderRadius: 4,
  padding: 10,
  display: 'flex',
  flexDirection: 'column',
  gap: 6,
};

const errorBoxStyle: CSSProperties = {
  border: '1px solid var(--red)',
  background: 'var(--control-bg)',
  borderRadius: 4,
  padding: 10,
  display: 'flex',
  flexDirection: 'column',
  gap: 6,
  color: 'var(--red-text)',
};
