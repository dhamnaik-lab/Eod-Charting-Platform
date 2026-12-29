// "Delete from Database..." of a symbol in the side panel. It shows first what goes, and the
// symbol has to be typed. The backend makes every check once more.

import { useEffect, useRef, useState } from 'react';
import {
  actionsStyle,
  backdropStyle,
  bodyStyle,
  dangerButtonStyle,
  dialogStyle,
  inputStyle,
  labelStyle,
  secondaryButtonStyle,
  titleStyle,
} from '@/components/WatchlistDialogs';
import { useDialogFocus } from '@/features/app/useDialogFocus';
import { readDataSource } from '@/features/dataSource/dataSourceStore';
import { notifyIntradayImported } from '@/features/intraday/intradayImportEvents';
import { deleteConfirmMatches, hasStoredIntradayData, storedDataLines } from '@/features/intraday/intradayMaintenance';
import { getDesktopApi, type InstrumentKey, type SymbolDeletePreview } from '@/platform';
import { useChartStore } from '@/store/chartStore';

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** What goes with the symbol, as lines for the user. */
export function deletePreviewLines({ intraday, watchlists }: SymbolDeletePreview): string[] {
  return [
    ...(hasStoredIntradayData(intraday) ? storedDataLines(intraday) : ['No prices are stored for it.']),
    watchlists.length > 0 ? `It goes out of ${watchlists.map((name) => `“${name}”`).join(', ')}.` : 'It is in no watchlist.',
  ];
}

export interface DeleteSymbolContentProps {
  instrument: InstrumentKey;
  databaseName: string;
  preview: SymbolDeletePreview | null;
  typed: string;
  error: string | null;
  busy: boolean;
  onType: (typed: string) => void;
  onDelete: () => void;
  onClose: () => void;
}

export function DeleteSymbolContent({
  instrument, databaseName, preview, typed, error, busy, onType, onDelete, onClose,
}: DeleteSymbolContentProps) {
  const { symbol, exchange } = instrument;
  const canDelete = preview !== null && preview.refused === null;
  const ready = canDelete && !busy && deleteConfirmMatches(typed, symbol);
  return (
    <form onSubmit={(event) => { event.preventDefault(); if (ready) onDelete(); }} style={{ display: 'contents' }}>
      <div style={titleStyle}>Delete {symbol} ({exchange})?</div>
      {preview === null && error === null ? <div style={bodyStyle}>Looking at what is stored…</div> : null}
      {preview?.refused ? <div role="alert" style={bodyStyle}>{preview.refused}</div> : null}
      {canDelete ? (
        <>
          <div style={bodyStyle}>
            This deletes the symbol and its prices from the database <strong>{databaseName}</strong>:
            <ul style={{ margin: '6px 0', paddingLeft: 18 }}>
              {deletePreviewLines(preview).map((line) => <li key={line}>{line}</li>)}
            </ul>
            <strong>It cannot be undone.</strong> Other symbols and other databases stay as they are.
          </div>
          <label style={labelStyle}>
            <span>To delete it, type <strong>{symbol}</strong></span>
            <input
              autoFocus
              value={typed}
              disabled={busy}
              onChange={(event) => onType(event.target.value)}
              autoComplete="off"
              spellCheck={false}
              style={inputStyle}
            />
          </label>
        </>
      ) : null}
      {error !== null ? <div role="alert" style={{ ...bodyStyle, color: 'var(--red-text)' }}>{error}</div> : null}
      <div style={actionsStyle}>
        <button type="button" style={secondaryButtonStyle} disabled={busy} onClick={onClose}>
          {canDelete ? 'Cancel' : 'Close'}
        </button>
        {canDelete ? (
          <button type="submit" style={{ ...dangerButtonStyle, opacity: ready ? 1 : 0.5 }} disabled={!ready}>
            {busy ? 'Deleting…' : 'Delete'}
          </button>
        ) : null}
      </div>
    </form>
  );
}

interface DeleteSymbolDialogProps {
  instrument: InstrumentKey;
  onClose: () => void;
  onDeleted: (instrument: InstrumentKey) => void;
}

export function DeleteSymbolDialog({ instrument, onClose, onDeleted }: DeleteSymbolDialogProps) {
  const { symbol, exchange } = instrument;
  // The one that was open at the click. The backend refuses when it is another one by now.
  const [databasePath] = useState(() => useChartStore.getState().snapshot?.activeDatabasePath ?? '');
  const [preview, setPreview] = useState<SymbolDeletePreview | null>(null);
  const [typed, setTyped] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const close = () => { if (!busy) onClose(); };
  useDialogFocus(ref, close);

  useEffect(() => {
    let shown = true;
    const api = getDesktopApi();
    if (!api) {
      setError('This works only in the desktop app.');
      return undefined;
    }
    api.getSymbolDeletePreview({ databasePath, exchange, symbol })
      .then((next) => { if (shown) setPreview(next); })
      .catch((reason) => { if (shown) setError(messageOf(reason)); });
    return () => { shown = false; };
  }, [databasePath, exchange, symbol]);

  const remove = async () => {
    const api = getDesktopApi();
    if (!api || busy) return;
    setBusy(true);
    setError(null);
    try {
      await api.deleteDatabaseSymbol({ databasePath, exchange, symbol, confirmSymbol: typed });
    } catch (reason) {
      setError(messageOf(reason));
      setBusy(false);
      return;
    }
    onDeleted(instrument);
    onClose();
    const state = useChartStore.getState();
    state.addToast(`Deleted ${symbol} (${exchange}) from the database.`, 'success', 'Symbols');
    // Open charts, the watchlists, the Symbols panel, and the number of live symbols.
    notifyIntradayImported({ newestTicksOnly: false, symbols: new Set([`${exchange}:${symbol}`.toUpperCase()]) });
    await state.refreshSnapshot();
    await useChartStore.getState().refreshSymbolBrowser();
    await readDataSource(api);
  };

  return (
    <div style={backdropStyle} onMouseDown={close}>
      <div ref={ref} role="dialog" aria-modal="true" aria-label={`Delete ${symbol}`} tabIndex={-1}
        style={{ ...dialogStyle, width: 420 }} onMouseDown={(event) => event.stopPropagation()}>
        <DeleteSymbolContent
          instrument={instrument}
          databaseName={databasePath.split(/[\\/]/).filter(Boolean).pop() ?? databasePath}
          preview={preview}
          typed={typed}
          error={error}
          busy={busy}
          onType={setTyped}
          onDelete={() => void remove()}
          onClose={close}
        />
      </div>
    </div>
  );
}
