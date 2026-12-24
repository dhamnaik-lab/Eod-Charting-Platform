// "Undo or Redo changed these indicators of this chart."
//
// The chart store says so here. A chart closes an open settings window of such an indicator: the
// window holds the values from before the step, and saving them would undo it again.

export interface IndicatorsStepped {
  tabId: string;
  /** Changed, brought back or removed. */
  indicatorIds: ReadonlySet<string>;
}

type IndicatorsSteppedListener = (step: IndicatorsStepped) => void;

const listeners = new Set<IndicatorsSteppedListener>();

/** Registers a listener. The returned function removes it. */
export function onIndicatorsStepped(listener: IndicatorsSteppedListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function notifyIndicatorsStepped(step: IndicatorsStepped): void {
  for (const listener of [...listeners]) listener(step);
}
