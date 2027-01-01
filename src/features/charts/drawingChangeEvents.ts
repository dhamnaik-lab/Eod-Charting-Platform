// "The drawings of a chart were changed by the user, or by Undo or Redo." Also: the chart went to a log
// scale or back, which gives its sloped lines other prices between their points.
//
// The chart store says so here, and the alerts on drawings listen. The store does not import the
// alerts: it is loaded before them when the app starts.

import type { ChartTabState } from '@/store/chartStoreTypes';

export interface DrawingsChange {
  before: ChartTabState;
  after: ChartTabState;
  /** All open charts, after the change. */
  chartTabs: readonly ChartTabState[];
  /** True for Undo and Redo: only they can bring a drawing back. */
  byHistory: boolean;
}

type DrawingsChangeListener = (change: DrawingsChange) => void;

const listeners = new Set<DrawingsChangeListener>();

/** Registers a listener. The returned function removes it. */
export function onDrawingsChanged(listener: DrawingsChangeListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Called after the store has changed. While a drawing is dragged, that is on every mouse movement. */
export function notifyDrawingsChanged(change: DrawingsChange): void {
  for (const listener of [...listeners]) {
    try {
      listener(change);
    } catch {
      // A listener that fails must not stop the drawing.
    }
  }
}
