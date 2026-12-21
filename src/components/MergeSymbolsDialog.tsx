import { useEffect, useState } from 'react';
import { getDesktopApi, type MergeSymbolsInput } from '@/platform';
import { FloatingWindow } from '@/components/FloatingWindow';
import { DialogFooter, DialogShell } from '@/components/common/DialogShell';
import { useWindowStore } from '@/store/windowStore';


type InstrumentReloadOptions = {
  forceReload?: boolean;
  preserveViewport?: boolean;
};

export function canSubmitMergeSymbolsForm(
  form: Pick<MergeSymbolsInput, 'sourceSymbol' | 'sourceExchange' | 'targetSymbol' | 'targetExchange'>,
  hasDatabase: boolean,
  busy: boolean,
): boolean {
  return (
    !busy &&
    hasDatabase &&
    Boolean(form.sourceSymbol.trim()) &&
    Boolean(form.sourceExchange.trim()) &&
    Boolean(form.targetSymbol.trim()) &&
    Boolean(form.targetExchange.trim())
  );
}

export function MergeSymbolsDialog({
  activeInstrument,
  hasDatabase,
  onClose,
  onRefresh,
  openRequestCount,
  onReloadInstrument,
}: {
  activeInstrument: { symbol: string; exchange: string } | null;
  hasDatabase: boolean;
  onClose: () => void;
  onRefresh: () => Promise<void>;
  openRequestCount: number;
  onReloadInstrument: (
    sourceSymbol: string,
    sourceExchange: string,
    targetSymbol: string,
    targetExchange: string,
    options?: InstrumentReloadOptions,
  ) => Promise<void>;
}) {
  const api = getDesktopApi();
  const MERGE_SYMBOLS_WINDOW_ID = 'merge-symbols';

  const registerWindow = useWindowStore((state) => state.registerWindow);
  const openWindow = useWindowStore((state) => state.openWindow);
  const focusWindow = useWindowStore((state) => state.focusWindow);
  const closeWindow = useWindowStore((state) => state.closeWindow);

  const [form, setForm] = useState<MergeSymbolsInput>({
    sourceSymbol: '',
    sourceExchange: activeInstrument?.exchange ?? '',
    targetSymbol: activeInstrument?.symbol ?? '',
    targetExchange: activeInstrument?.exchange ?? '',
    targetName: '',
    overwriteDuplicates: true,
    deleteSourceAfterMerge: true,
  });
  const [assignAliasName, setAssignAliasName] = useState(false);
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    registerWindow({
      id: MERGE_SYMBOLS_WINDOW_ID,
      title: 'Merge Quotes',
      bounds: {
        x: 200,
        y: 120,
        width: 480,
        height: 400,
      },
      minWidth: 400,
      minHeight: 300,
    });
  }, [registerWindow]);

  useEffect(() => {
    if (!hasDatabase) {
      setStatus('Open a database first.');
    }
  }, [hasDatabase]);

  useEffect(() => {
    if (openRequestCount > 0) {
      openWindow(MERGE_SYMBOLS_WINDOW_ID);
      focusWindow(MERGE_SYMBOLS_WINDOW_ID);
    }
  }, [openRequestCount, openWindow, focusWindow]);

  useEffect(() => {
    if (!activeInstrument) return;
    const nextExchange = activeInstrument.exchange.trim();
    const nextSymbol = activeInstrument.symbol.trim();
    setForm((current) => {
      const sourceExchange = current.sourceExchange.trim() ? current.sourceExchange : nextExchange;
      const targetExchange = current.targetExchange.trim() ? current.targetExchange : nextExchange;
      const targetSymbol = current.targetSymbol.trim() ? current.targetSymbol : nextSymbol;
      if (
        sourceExchange === current.sourceExchange &&
        targetExchange === current.targetExchange &&
        targetSymbol === current.targetSymbol
      ) {
        return current;
      }
      return { ...current, sourceExchange, targetExchange, targetSymbol };
    });
  }, [activeInstrument?.exchange, activeInstrument?.symbol, openRequestCount]);

  const handleClose = () => {
    closeWindow(MERGE_SYMBOLS_WINDOW_ID);
    onClose();
  };

  const applyMerge = async () => {
    if (!api) {
      return;
    }

    const sourceSymbol = form.sourceSymbol.trim().toUpperCase();
    const sourceExchange = form.sourceExchange.trim().toUpperCase();
    const targetSymbol = form.targetSymbol.trim().toUpperCase();
    const targetExchange = form.targetExchange.trim().toUpperCase();
    if (!sourceSymbol || !sourceExchange || !targetSymbol || !targetExchange) {
      setStatus('Enter both symbol and exchange for destination and source.');
      return;
    }

    setBusy(true);
    setStatus('');
    try {
      const payload: MergeSymbolsInput = {
        sourceSymbol,
        sourceExchange,
        targetSymbol,
        targetExchange,
        targetName: assignAliasName ? form.targetName?.trim() || sourceSymbol || null : null,
        overwriteDuplicates: form.overwriteDuplicates !== false,
        deleteSourceAfterMerge: form.deleteSourceAfterMerge !== false,
      };
      const result = await api.mergeSymbols(payload);
      await onRefresh();
      await onReloadInstrument(
        payload.sourceSymbol,
        payload.sourceExchange,
        payload.targetSymbol,
        payload.targetExchange,
        { forceReload: true, preserveViewport: true },
      );
      setStatus(`Merged ${result.mergedRows} rows into ${result.targetExchange}:${result.targetSymbol}.`);
    } catch (error) {
      setStatus(error instanceof Error ? error.message : 'Could not merge symbols.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <FloatingWindow id={MERGE_SYMBOLS_WINDOW_ID} onClose={handleClose}>
      <DialogShell
        bodyStyle={mergeSymbolsBodyStyle}
        footer={
          <DialogFooter
            secondary={
              <button type="button" style={modalButtonStyle} onClick={handleClose}>
                Cancel
              </button>
            }
            primary={
              <button
                type="button"
                style={primaryButtonStyle}
                onClick={() => void applyMerge()}
                disabled={!canSubmitMergeSymbolsForm(form, hasDatabase, busy)}
              >
                OK
              </button>
            }
          />
        }
      >
        <div style={utilityFormColumnStyle}>
          <div style={utilityFormGridStyle}>
            <div style={utilityFieldLabelStyle}>Destination:</div>
            <div style={utilityInlineValueRowStyle}>
              <input
                value={form.targetSymbol}
                onChange={(event) => setForm((state) => ({ ...state, targetSymbol: event.target.value }))}
                style={utilityInputStyle}
              />
              <input
                value={form.targetExchange}
                onChange={(event) => setForm((state) => ({ ...state, targetExchange: event.target.value }))}
                placeholder="Exchange"
                style={utilityExchangeInputStyle}
              />
            </div>
            <div style={utilityFieldLabelStyle}>Merge with:</div>
            <div style={utilityInlineValueRowStyle}>
              <input
                value={form.sourceSymbol}
                onChange={(event) => setForm((state) => ({ ...state, sourceSymbol: event.target.value }))}
                style={utilityInputStyle}
              />
              <input
                value={form.sourceExchange}
                onChange={(event) => setForm((state) => ({ ...state, sourceExchange: event.target.value }))}
                placeholder="Exchange"
                style={utilityExchangeInputStyle}
              />
            </div>
          </div>
          <div style={utilityCheckboxListStyle}>
            <label style={utilityCheckboxRowStyle}>
              <input
                type="checkbox"
                checked={form.overwriteDuplicates !== false}
                onChange={(event) => setForm((state) => ({ ...state, overwriteDuplicates: event.target.checked }))}
              />
              <span>Overwrite duplicate quotes</span>
            </label>
            <label style={utilityCheckboxRowStyle}>
              <input
                type="checkbox"
                checked={form.deleteSourceAfterMerge !== false}
                onChange={(event) => setForm((state) => ({ ...state, deleteSourceAfterMerge: event.target.checked }))}
              />
              <span>Delete merged symbol after merge</span>
            </label>
            <label style={utilityCheckboxRowStyle}>
              <input
                type="checkbox"
                checked={assignAliasName}
                onChange={(event) => {
                  const checked = event.target.checked;
                  setAssignAliasName(checked);
                  if (checked) {
                    setForm((state) => ({
                      ...state,
                      targetName: state.targetName?.trim() ? state.targetName : state.sourceSymbol.trim().toUpperCase(),
                    }));
                  }
                }}
              />
              <span>Assign alias name</span>
            </label>
          </div>
          {assignAliasName ? (
            <div style={utilityFormGridStyle}>
              <div style={utilityFieldLabelStyle}>Alias:</div>
              <input
                value={form.targetName ?? ''}
                onChange={(event) => setForm((state) => ({ ...state, targetName: event.target.value }))}
                style={utilityInputStyle}
              />
            </div>
          ) : null}
          <div style={utilityStatusStyle}>
            {status || 'Merge EOD history from one symbol into another. Destination is the symbol you want to keep.'}
          </div>
        </div>
      </DialogShell>
    </FloatingWindow>
  );
}

const modalInputStyle: React.CSSProperties = {
  height: 34,
  border: '1px solid var(--border2)',
  borderRadius: 4,
  background: 'var(--control-bg)',
  color: 'var(--text)',
  padding: '0 10px',
  fontSize: 14,
};

const modalButtonStyle: React.CSSProperties = {
  height: 34,
  minWidth: 92,
  border: '1px solid var(--border2)',
  borderRadius: 4,
  background: 'var(--control-bg)',
  color: 'var(--text)',
  cursor: 'pointer',
  fontSize: 14,
};

const primaryButtonStyle: React.CSSProperties = {
  ...modalButtonStyle,
  borderColor: 'var(--accent)',
  color: 'var(--text)',
};

const mergeSymbolsBodyStyle: React.CSSProperties = {
  padding: 'var(--dialog-pad)',
};

const utilityFormColumnStyle: React.CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 12,
  minWidth: 0,
};

const utilityFormGridStyle: React.CSSProperties = {
  display: 'grid',
  gridTemplateColumns: '92px minmax(0, 1fr)',
  gap: '10px 12px',
  alignItems: 'center',
};

const utilityFieldLabelStyle: React.CSSProperties = {
  color: 'var(--text)',
  fontSize: 13,
  lineHeight: 1.25,
};

const utilityInlineValueRowStyle: React.CSSProperties = {
  display: 'grid',
  gridTemplateColumns: 'minmax(0, 1fr) 72px',
  gap: 8,
  minWidth: 0,
};

const utilityInputStyle: React.CSSProperties = {
  ...modalInputStyle,
  height: 30,
  fontSize: 13,
};

const utilityExchangeInputStyle: React.CSSProperties = {
  ...utilityInputStyle,
  padding: '0 8px',
  textTransform: 'uppercase',
};

const utilityCheckboxListStyle: React.CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 8,
};

const checkboxRowStyle: React.CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 8,
  color: 'var(--text)',
  fontSize: 13,
};

const utilityCheckboxRowStyle: React.CSSProperties = {
  ...checkboxRowStyle,
  fontSize: 13,
};

const utilityStatusStyle: React.CSSProperties = {
  minHeight: 44,
  padding: '10px 12px',
  border: '1px solid var(--border)',
  background: 'var(--control-bg)',
  color: 'var(--text-dim)',
  fontSize: 12,
  lineHeight: 1.45,
};
