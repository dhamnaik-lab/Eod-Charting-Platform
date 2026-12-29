// "Intraday data was imported" (IEOD-01, phase I6).
//
// The import dialog says so here; the chart store listens and has open
// intraday charts read their bars again and the side panel's symbol list
// read again. The dialog and the store do not import each other.

export interface IntradayImportEvent {
  /**
   * UX-02: true when a running feed added its newest ticks. Open charts then
   * keep what they show and only take in the new bars. After any other import
   * every stored bar can be another, so charts read theirs from the start.
   */
  newestTicksOnly: boolean;
  /**
   * The broker gave past prices of these symbols, as `EXCHANGE:SYMBOL`. Charts
   * of others stay as they are. Missing when any symbol can have changed.
   */
  symbols?: ReadonlySet<string>;
}

type IntradayImportListener = (event: IntradayImportEvent) => void;

const listeners = new Set<IntradayImportListener>();

/** Registers a listener. The returned function removes it. */
export function onIntradayImported(listener: IntradayImportListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Called once after an import run that stored at least one file, and after each save of a feed. */
export function notifyIntradayImported(event: IntradayImportEvent = { newestTicksOnly: false }): void {
  for (const listener of [...listeners]) {
    try {
      listener(event);
    } catch {
      // One listener failing does not keep the others from hearing it.
    }
  }
}
