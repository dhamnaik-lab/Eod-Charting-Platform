export interface WheelInputLike {
  deltaX: number;
  deltaY: number;
  deltaMode?: number;
  shiftKey?: boolean;
}

export interface NormalizedWheelDeltas {
  deltaX: number;
  deltaY: number;
}

export type ChartWheelAction =
  | { kind: 'none' }
  | { kind: 'axis-scale'; scaleFactor: number }
  | { kind: 'pan'; panDeltaPx: number }
  | { kind: 'zoom'; zoomFactor: number };

const LINE_HEIGHT_PX = 32;
const MIN_PAGE_HEIGHT_PX = 320;
const WHEEL_NOTCH_PX = 100;
const ZOOM_STEP_PER_NOTCH = 1.12;
const MAX_ZOOM_DELTA_PX = 400;
const MAX_AXIS_DELTA_PX = 600;
const AXIS_SCALE_BASE = 1.0015;

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function finiteOrZero(value: number): number {
  return Number.isFinite(value) ? value : 0;
}

/**
 * Converts WheelEvent deltas from DOM_DELTA_PIXEL (0), DOM_DELTA_LINE (1),
 * or DOM_DELTA_PAGE (2) into normalized CSS pixel deltas.
 */
export function normalizeWheelDeltas(
  event: Pick<WheelInputLike, 'deltaX' | 'deltaY' | 'deltaMode'>,
  viewportHeight: number,
): NormalizedWheelDeltas {
  const rawX = finiteOrZero(event.deltaX);
  const rawY = finiteOrZero(event.deltaY);
  const mode = event.deltaMode ?? 0;

  if (mode === 1) {
    return {
      deltaX: rawX * LINE_HEIGHT_PX,
      deltaY: rawY * LINE_HEIGHT_PX,
    };
  }

  if (mode === 2) {
    const pageScale = Math.max(finiteOrZero(viewportHeight), MIN_PAGE_HEIGHT_PX);
    return {
      deltaX: rawX * pageScale,
      deltaY: rawY * pageScale,
    };
  }

  return {
    deltaX: rawX,
    deltaY: rawY,
  };
}

/**
 * Classifies a normalized wheel event on the chart canvas into axis-scale,
 * horizontal pan (Shift+Wheel or two-finger horizontal trackpad swipe),
 * smooth continuous zoom, or no-op.
 *
 * Pan deltas are signed for `ScaleManager.panViewport(viewport, panDeltaPx, ...)`,
 * where negative `panDeltaPx` advances forward in time (newer bars) and positive
 * `panDeltaPx` scrolls backward in time (older bars).
 */
export function classifyChartWheelAction(
  event: WheelInputLike,
  viewportHeight: number,
  options: { isInAxis: boolean },
): ChartWheelAction {
  const { deltaX, deltaY } = normalizeWheelDeltas(event, viewportHeight);
  if (deltaX === 0 && deltaY === 0) {
    return { kind: 'none' };
  }

  if (options.isInAxis) {
    if (deltaY === 0) {
      return { kind: 'none' };
    }
    const clampedY = clamp(deltaY, -MAX_AXIS_DELTA_PX, MAX_AXIS_DELTA_PX);
    return {
      kind: 'axis-scale',
      scaleFactor: Math.pow(AXIS_SCALE_BASE, clampedY),
    };
  }

  if (event.shiftKey) {
    const panInput = deltaX !== 0 ? deltaX : deltaY;
    if (panInput === 0) {
      return { kind: 'none' };
    }
    return {
      kind: 'pan',
      panDeltaPx: -panInput,
    };
  }

  if (Math.abs(deltaX) > Math.abs(deltaY)) {
    return {
      kind: 'pan',
      panDeltaPx: -deltaX,
    };
  }

  if (deltaY === 0) {
    return { kind: 'none' };
  }

  const clampedY = clamp(deltaY, -MAX_ZOOM_DELTA_PX, MAX_ZOOM_DELTA_PX);
  return {
    kind: 'zoom',
    zoomFactor: Math.pow(ZOOM_STEP_PER_NOTCH, -clampedY / WHEEL_NOTCH_PX),
  };
}
