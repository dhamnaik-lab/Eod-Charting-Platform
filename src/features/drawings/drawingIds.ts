import type { ChartTabState } from '@/store/chartStoreTypes';

/** What a chart, and each chart of a sheet saved with it, holds of its drawings. */
type DrawingsHolder = Partial<Pick<ChartTabState, 'drawings' | 'drawingScopes' | 'selectedDrawingId' | 'sheets'>>;

/**
 * The holder with other ids for its drawings, the same new id wherever it holds a drawing: on the chart,
 * under its symbol and, unless they are left out, in its sheets. Two drawings with one id would share an
 * alert, and a line moved on one chart would move the alert of the other.
 */
export function renewDrawingIds<T extends DrawingsHolder>(
  holder: T,
  idOf: (drawing: { id: string; paneId?: string }) => string,
  withSheets = true,
): T {
  const renew = <D extends { id: string; paneId?: string }>(drawings: readonly D[]): D[] => drawings.map((drawing) => {
    const id = idOf(drawing);
    return id === drawing.id ? drawing : { ...drawing, id };
  });
  const selected = [...(holder.drawings ?? []), ...Object.values(holder.drawingScopes ?? {}).flat()]
    .find(({ id }) => id === holder.selectedDrawingId);
  return {
    ...holder,
    ...(holder.drawings ? { drawings: renew(holder.drawings) } : {}),
    ...(holder.drawingScopes
      ? { drawingScopes: Object.fromEntries(Object.entries(holder.drawingScopes).map(([key, drawings]) => [key, renew(drawings)])) }
      : {}),
    // Something else can be selected, such as a Scanner result, which has an id of its own.
    ...(selected ? { selectedDrawingId: idOf(selected) } : {}),
    ...(holder.sheets && withSheets
      ? {
          sheets: holder.sheets.map((sheet) => ({
            ...sheet,
            workspace: { ...sheet.workspace, chartTabs: sheet.workspace.chartTabs.map((chart) => renewDrawingIds(chart, idOf)) },
          })),
        }
      : {}),
  };
}
