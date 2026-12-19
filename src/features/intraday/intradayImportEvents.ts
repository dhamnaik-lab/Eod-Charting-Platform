// "Intraday data was imported" (IEOD-01, phase I6).
//
// The import dialog says so here; the chart store listens and has open
// intraday charts read their bars again and the side panel's symbol list
// read again. The dialog and the store do not import each other.

type IntradayImportListener = () => void;

const listeners = new Set<IntradayImportListener>();

/** Registers a listener. The returned function removes it. */
export function onIntradayImported(listener: IntradayImportListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Called once after an import run that stored at least one file. */
export function notifyIntradayImported(): void {
  for (const listener of [...listeners]) {
    try {
      listener();
    } catch {
      // One listener failing does not keep the others from hearing it.
    }
  }
}
