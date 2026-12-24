/** The mounted charts, each asked whether the user is in the middle of drawing or dragging on it. */
const charts = new Set<() => boolean>();

/** Returns the function that takes the chart off the list again. */
export function registerDrawingActivity(isBusy: () => boolean): () => void {
  charts.add(isBusy);
  return () => {
    charts.delete(isBusy);
  };
}

/** True while a drawing is half placed or being dragged. Undo and Redo wait until that is over. */
export function isDrawingInProgress(): boolean {
  return [...charts].some((isBusy) => isBusy());
}
