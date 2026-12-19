// Two sections of the Intraday settings dialog (IEOD-01, the gaps found by
// the design review of 19 December 2026): the spike filter of the database
// (design section 7), and the stored intraday data of one symbol with its
// delete (decision D4).
//
// Each section reads and saves by itself, with its own buttons: neither is
// part of the dialog's Save. The rules are in
// features/intraday/intradayMaintenance.ts; this file only draws them.

import { useEffect, useState, type CSSProperties } from 'react';
import {
  deleteConfirmMatches,
  deleteResultLines,
  hasStoredIntradayData,
  rebuildResultLines,
  spikeFilterFormFromSetting,
  spikeFilterLabel,
  spikeFilterSettingFromForm,
  storedDataLines,
  type SpikeFilterForm,
} from '@/features/intraday/intradayMaintenance';
import { notifyBuiltDailyFilesChanged } from '@/features/intraday/intradayViewSettings';
import type { DesktopApi, IntradayBarRebuildResult, IntradayStoredData } from '@/platform';
import { useChartStore } from '@/store/chartStore';

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** After bars or files changed on disk: open charts read again. */
function chartsReadAgain(dailyFilesChanged: boolean): void {
  useChartStore.getState().reloadIntradayCharts();
  if (dailyFilesChanged) notifyBuiltDailyFilesChanged();
}

type SpikeFilterApi = Pick<DesktopApi, 'getIntradaySpikeFilter' | 'saveIntradaySpikeFilter' | 'rebuildIntradayBars'>;

export interface IntradaySpikeFilterSectionProps {
  api: SpikeFilterApi | null;
  /** The setting to show before the read answers. Given by tests. */
  initialSetting?: string;
}

export function IntradaySpikeFilterSection({ api, initialSetting }: IntradaySpikeFilterSectionProps) {
  const [stored, setStored] = useState<string | null>(initialSetting ?? null);
  const [form, setForm] = useState<SpikeFilterForm>(() => spikeFilterFormFromSetting(initialSetting ?? '100bp'));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lines, setLines] = useState<string[]>([]);

  useEffect(() => {
    if (!api) return;
    let active = true;
    api
      .getIntradaySpikeFilter({ version: 1 })
      .then((result) => {
        if (!active) return;
        setStored(result.setting);
        setForm(spikeFilterFormFromSetting(result.setting));
      })
      .catch((reason: unknown) => {
        if (active) setError(messageOf(reason));
      });
    return () => {
      active = false;
    };
  }, [api]);

  const run = async (work: () => Promise<IntradayBarRebuildResult>) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    setLines([]);
    try {
      const result = await work();
      setStored(result.setting);
      setLines(rebuildResultLines(result));
      chartsReadAgain(result.dailyFilesBuilt > 0 || result.dailyFilesRemoved > 0);
    } catch (reason) {
      setError(messageOf(reason));
    } finally {
      setBusy(false);
    }
  };

  const save = () => {
    if (!api) return;
    const read = spikeFilterSettingFromForm(form);
    if (!read.ok) {
      setError(read.error);
      return;
    }
    void run(() => api.saveIntradaySpikeFilter({ version: 1, setting: read.setting }));
  };

  return (
    <div style={sectionStyle}>
      <div style={sectionLabelStyle}>Bad ticks (spike filter)</div>
      <div style={hintStyle}>
        A trade far away from the trades around it is left out of bar prices when the price comes straight back.
        Every trade stays stored, and its size still counts in volume. Saving builds the 1-minute bars again.
      </div>
      <div style={gridStyle}>
        <label style={fieldStyle}>
          <span>Spike filter</span>
          <select
            aria-label="Spike filter"
            value={form.mode}
            disabled={!api || busy}
            onChange={(event) => {
              setForm({ ...form, mode: event.target.value as SpikeFilterForm['mode'] });
              setError(null);
            }}
            style={inputStyle}
          >
            <option value="on">On</option>
            <option value="off">Off: every trade counts in the prices</option>
          </select>
        </label>
        <label style={fieldStyle}>
          <span>Threshold, in percent</span>
          <input
            type="text"
            inputMode="decimal"
            aria-label="Spike filter threshold in percent"
            value={form.percentText}
            disabled={!api || busy || form.mode === 'off'}
            onChange={(event) => {
              setForm({ ...form, percentText: event.target.value });
              setError(null);
            }}
            style={inputStyle}
          />
        </label>
      </div>
      <div style={rowStyle}>
        <span style={hintStyle}>
          {stored === null ? 'Reading the stored setting...' : `Stored now: ${spikeFilterLabel(stored)}`}
        </span>
        <span style={buttonsStyle}>
          <button
            type="button"
            style={buttonStyle}
            disabled={!api || busy}
            onClick={() => api && void run(() => api.rebuildIntradayBars({ version: 1 }))}
          >
            Rebuild bars
          </button>
          <button type="button" style={buttonStyle} disabled={!api || busy} onClick={save}>
            {busy ? 'Working...' : 'Save and rebuild bars'}
          </button>
        </span>
      </div>
      {error ? <div style={errorStyle} role="alert">{error}</div> : null}
      {lines.length > 0 ? (
        <div style={summaryStyle} role="status" aria-live="polite">
          {lines.map((line) => <div key={line}>{line}</div>)}
        </div>
      ) : null}
    </div>
  );
}

type StoredDataApi = Pick<DesktopApi, 'getIntradayStoredData' | 'deleteIntradayData'>;

export interface IntradayStoredDataSectionProps {
  api: StoredDataApi | null;
  /** The symbol the section opens on: the chart's. */
  initialExchange?: string;
  initialSymbol?: string;
  /** What is stored, to show before a read. Given by tests. */
  initialData?: IntradayStoredData;
}

export function IntradayStoredDataSection({
  api,
  initialExchange = '',
  initialSymbol = '',
  initialData,
}: IntradayStoredDataSectionProps) {
  const [exchange, setExchange] = useState(initialExchange);
  const [symbol, setSymbol] = useState(initialSymbol);
  const [data, setData] = useState<IntradayStoredData | null>(initialData ?? null);
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lines, setLines] = useState<string[]>([]);
  const named = exchange.trim() !== '' && symbol.trim() !== '';
  const canDelete = data !== null && hasStoredIntradayData(data);

  const forget = () => {
    setData(null);
    setTyped('');
    setError(null);
    setLines([]);
  };

  const show = async () => {
    if (!api || busy || !named) return;
    setBusy(true);
    forget();
    try {
      setData(await api.getIntradayStoredData({ version: 1, exchange, symbol }));
    } catch (reason) {
      setError(messageOf(reason));
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    if (!api || busy || !data || !deleteConfirmMatches(typed, data.symbol)) return;
    setBusy(true);
    setError(null);
    try {
      const result = await api.deleteIntradayData({
        version: 1,
        exchange: data.exchange,
        symbol: data.symbol,
        confirmSymbol: typed,
      });
      setLines(deleteResultLines(result));
      setData(null);
      setTyped('');
      chartsReadAgain(true);
    } catch (reason) {
      setError(messageOf(reason));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div style={sectionStyle}>
      <div style={sectionLabelStyle}>Stored intraday data of a symbol</div>
      <div style={hintStyle}>
        Ticks and 1-minute bars are kept until you delete them. A delete removes the intraday data of one symbol
        and cannot be undone. Daily data imported on its own is not touched.
      </div>
      <div style={gridStyle}>
        <label style={fieldStyle}>
          <span>Exchange name of the symbol</span>
          <input
            type="text"
            aria-label="Exchange name of the symbol"
            value={exchange}
            disabled={!api || busy}
            onChange={(event) => {
              setExchange(event.target.value);
              forget();
            }}
            style={inputStyle}
          />
        </label>
        <label style={fieldStyle}>
          <span>Symbol</span>
          <input
            type="text"
            aria-label="Symbol"
            value={symbol}
            disabled={!api || busy}
            onChange={(event) => {
              setSymbol(event.target.value);
              forget();
            }}
            style={inputStyle}
          />
        </label>
      </div>
      <div style={rowStyle}>
        <span />
        <button type="button" style={buttonStyle} disabled={!api || busy || !named} onClick={() => void show()}>
          Show what is stored
        </button>
      </div>
      {data ? (
        <div style={summaryStyle} role="status" aria-live="polite">
          {storedDataLines(data).map((line) => <div key={line}>{line}</div>)}
        </div>
      ) : null}
      {data && canDelete ? (
        <div style={deleteBoxStyle}>
          <label style={fieldStyle}>
            <span>
              To delete all of this, type <strong>{data.symbol}</strong>
            </span>
            <input
              type="text"
              aria-label={`Type ${data.symbol} to delete its intraday data`}
              value={typed}
              disabled={busy}
              onChange={(event) => {
                setTyped(event.target.value);
                setError(null);
              }}
              style={inputStyle}
            />
          </label>
          <button
            type="button"
            style={dangerButtonStyle}
            disabled={busy || !deleteConfirmMatches(typed, data.symbol)}
            onClick={() => void remove()}
          >
            {busy ? 'Deleting...' : `Delete intraday data of ${data.symbol}`}
          </button>
        </div>
      ) : null}
      {error ? <div style={errorStyle} role="alert">{error}</div> : null}
      {lines.length > 0 ? (
        <div style={summaryStyle} role="status" aria-live="polite">
          {lines.map((line) => <div key={line}>{line}</div>)}
        </div>
      ) : null}
    </div>
  );
}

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

const hintStyle: CSSProperties = {
  color: 'var(--text-dim)',
  lineHeight: 1.4,
};

// As in the settings above: a column may be narrower than a field's own width.
const gridStyle: CSSProperties = {
  display: 'grid',
  gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr)',
  gap: 10,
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

const rowStyle: CSSProperties = {
  display: 'flex',
  flexWrap: 'wrap',
  justifyContent: 'space-between',
  alignItems: 'center',
  gap: 8,
};

const buttonsStyle: CSSProperties = {
  display: 'flex',
  flexWrap: 'wrap',
  gap: 8,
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

const dangerButtonStyle: CSSProperties = {
  ...buttonStyle,
  border: '1px solid var(--red, #e05252)',
  alignSelf: 'flex-end',
};

const deleteBoxStyle: CSSProperties = {
  display: 'grid',
  gridTemplateColumns: 'minmax(0, 1fr) auto',
  alignItems: 'end',
  gap: 10,
};

const summaryStyle: CSSProperties = {
  border: '1px solid var(--border2)',
  background: 'var(--bg3)',
  borderRadius: 4,
  padding: 10,
  display: 'flex',
  flexDirection: 'column',
  gap: 6,
};

const errorStyle: CSSProperties = {
  border: '1px solid var(--red, #e05252)',
  borderRadius: 4,
  padding: 10,
  color: 'var(--red, #e05252)',
};
