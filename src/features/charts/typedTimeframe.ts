// A time frame typed on the chart: `5` and Enter is 5 minutes (UX-10).
//
// A digit from 1 to 9 starts it, so `0` alone still resets the view and the
// letters keep their shortcuts. While something is typed, the keys belong to
// it until Enter, Escape or a pause. Pure rules only.

import type { ChartTimeframe } from '@/engine/types';
import { chartTimeframeName, normalizeChartTimeframe } from './chartTimeFrameMenu';

/** What was typed is dropped after this long without a key. */
export const TYPED_TIMEFRAME_PAUSE_MS = 4_000;
const MAX_LENGTH = 6;

const UNIT_LETTERS: Readonly<Record<string, string>> = {
  t: 't', s: 's', h: 'h', d: 'D', w: 'W', q: 'Q', y: 'Y', r: 'r',
};

export type TypedTimeframeStep =
  /** The key is not for the typed time frame. */
  | { kind: 'ignored' }
  | { kind: 'typing'; text: string }
  | { kind: 'cancelled' }
  | { kind: 'chosen'; timeframe: ChartTimeframe };

/** A number alone is minutes. `m` is minutes and `M` is months, as everywhere in the app. */
export function typedTimeframeOf(text: string): ChartTimeframe | null {
  return normalizeChartTimeframe(/^\d+$/.test(text) ? `${text}m` : text);
}

export function typedTimeframeHint(text: string): string {
  const timeframe = typedTimeframeOf(text);
  return timeframe ? `${chartTimeframeName(timeframe)}. Press Enter.` : 'No such time frame.';
}

export function typedTimeframeStep(text: string, key: string): TypedTimeframeStep {
  if (text === '') return /^[1-9]$/.test(key) ? { kind: 'typing', text: key } : { kind: 'ignored' };
  if (key === 'Enter') {
    const timeframe = typedTimeframeOf(text);
    return timeframe ? { kind: 'chosen', timeframe } : { kind: 'typing', text };
  }
  if (key === 'Escape') return { kind: 'cancelled' };
  if (key === 'Backspace') return text.length > 1 ? { kind: 'typing', text: text.slice(0, -1) } : { kind: 'cancelled' };
  // A key with a name, such as an arrow, does its own work. Shift is part of typing `M`.
  if (key === 'Shift') return { kind: 'typing', text };
  if (key.length !== 1) return { kind: 'ignored' };
  if (!/^\d+$/.test(text)) return { kind: 'typing', text };
  if (/^\d$/.test(key)) return { kind: 'typing', text: text.length < MAX_LENGTH ? `${text}${key}` : text };
  const unit = key === 'm' || key === 'M' ? key : UNIT_LETTERS[key.toLowerCase()];
  return { kind: 'typing', text: unit ? `${text}${unit}` : text };
}
