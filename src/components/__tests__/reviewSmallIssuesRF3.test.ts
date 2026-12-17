import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { keepEditingFocusTarget } from '@/components/IndicatorSettingsDialog';
import { loadSourceFunctions } from './scannerDrawingTestHarness';

// RF3: two of the four smaller issues from the 17 December 2026 review of the EOD Chart
// changes #252-#267. The Auto Draw 800-bar limit is tested in
// features/autoDraw/__tests__/autoDrawAllVisibleBarsRF3.test.ts and the Apply undo in
// features/charts/__tests__/autoDrawBatchUndoRF3.test.ts.

const source = (path: string) => readFileSync(resolve(process.cwd(), path), 'utf8');

describe('RF3: Target and Stop Loss labels show two decimals', () => {
  // The production function, read from the current source (as in ScannerOverlayGeometry.test.ts).
  const canvas = loadSourceFunctions('src/components/ChartCanvas.tsx', [
    'geometryToMultiAnchorDrawing', 'buildScannerOverlayDrawings', 'buildScannerPatternMapGeometryDrawings',
    'findScannerGeometryPointIndex', 'findBarIndexOnOrAfter', 'isFinitePrice', 'getScannerOverlayColor',
  ]);
  const instrument = { exchange: 'NSE', symbol: 'ABC' };
  const bars = Array.from({ length: 25 }, (_, index) => ({
    date: `2028-06-${String(index + 1).padStart(2, '0')}`,
    open: 2400, high: 2440, low: 2380, close: 2420, volume: 100000,
  }));
  const overlayWith = (targetPrice: number, stopLossPrice: number, potentialGainPct?: number) => ({
    id: 'rf3', instrument, date: bars[20]!.date, scannerName: 'Fixture', direction: 'bullish', levels: [],
    geometry: {
      targetProjection: {
        breakoutPrice: 2450, targetPrice, stopLossPrice, patternHeight: 50,
        ...(potentialGainPct === undefined ? {} : { potentialGainPct }),
      },
    },
  });
  type Drawing = { id: string; kind: string; text?: string; startPrice?: number; price?: number };
  const textOf = (drawings: Drawing[], suffix: string) => drawings.find((drawing) => drawing.id.endsWith(suffix))?.text;

  it('prints a stored four-decimal Target and Stop Loss to two decimals', () => {
    const drawings: Drawing[] = canvas.buildScannerOverlayDrawings(overlayWith(2512.6337, 2401.4375, 3.8267), instrument, bars);
    expect(textOf(drawings, ':target-price-label')).toBe('Target 2512.63 (+3.8%)');
    expect(textOf(drawings, ':stop-price-label')).toBe('Stop Loss 2401.44');
  });

  it('keeps two decimals for a round price and for a price with one decimal', () => {
    const drawings: Drawing[] = canvas.buildScannerOverlayDrawings(overlayWith(2500, 98.1), instrument, bars);
    expect(textOf(drawings, ':target-price-label')).toBe('Target 2500.00');
    expect(textOf(drawings, ':stop-price-label')).toBe('Stop Loss 98.10');
  });

  it('leaves the lines and the label positions at the exact stored price', () => {
    const drawings: Drawing[] = canvas.buildScannerOverlayDrawings(overlayWith(2512.6337, 2401.4375), instrument, bars);
    expect(drawings.find((drawing) => drawing.id.endsWith(':target-price'))?.startPrice).toBe(2512.6337);
    expect(drawings.find((drawing) => drawing.id.endsWith(':stop-price'))?.startPrice).toBe(2401.4375);
    expect(drawings.find((drawing) => drawing.id.endsWith(':target-price-label'))?.price).toBe(2512.6337);
    expect(drawings.find((drawing) => drawing.id.endsWith(':stop-price-label'))?.price).toBe(2401.4375);
  });
});

describe('RF3: Escape still closes the indicator window after "Keep editing"', () => {
  it('sends focus to the close button of the stand-alone dialog and to the panel inside a window', () => {
    const closeButton = { name: 'close' };
    const panel = { name: 'panel' };
    expect(keepEditingFocusTarget(closeButton, panel)).toBe(closeButton);
    // Inside an app window the dialog header is not drawn, so there is no close button.
    expect(keepEditingFocusTarget(null, panel)).toBe(panel);
    expect(keepEditingFocusTarget(null, null)).toBeNull();
  });

  it('routes the "Keep editing" button and Escape on the question through one function', () => {
    const dialog = source('src/components/IndicatorSettingsDialog.tsx');
    const start = dialog.indexOf('const keepEditing = () => {');
    expect(start).toBeGreaterThan(0);
    const body = dialog.slice(start, dialog.indexOf('};', start));
    expect(body).toContain('setDiscardRequested(false);');
    expect(body).toContain('keepEditingFocusTarget<HTMLElement>(closeButtonRef.current, dialogRef.current)?.focus();');
    expect(dialog).toContain('onClick={keepEditing}');
    const escape = dialog.slice(dialog.indexOf("if (event.key === 'Escape') {"));
    expect(escape.slice(0, escape.indexOf('return;'))).toContain('keepEditing();');
    // Nothing is left that focuses only the close button after "Keep editing".
    expect(dialog).not.toContain('setDiscardRequested(false); closeButtonRef.current?.focus();');
  });

  it('keeps the window panel focusable and listening for Escape, without a header of its own', () => {
    const dialog = source('src/components/IndicatorSettingsDialog.tsx');
    const embedded = dialog.slice(dialog.indexOf('if (embedded) {'), dialog.indexOf('<div style={clearBackdropStyle}'));
    expect(embedded).toContain('ref={dialogRef}');
    expect(embedded).toContain('tabIndex={-1}');
    expect(embedded).toContain('onKeyDown={handleDialogKeyDown}');
    expect(embedded).toContain('{content}');
    expect(embedded).not.toContain('{header}');
  });
});
