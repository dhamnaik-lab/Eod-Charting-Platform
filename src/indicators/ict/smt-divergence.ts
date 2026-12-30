import type { ChartIndicator, OHLCBar } from '@/engine/types';
import {
  buildLineSeries,
  type IndicatorBuilder,
  type RenderableMarker,
} from '../base';
import { getCompactIndicatorDisplayLabel } from '../catalog';
import { detectSwings } from './core';
import { ICT_DEFAULT_LEFT_LEN, ICT_DEFAULT_RIGHT_LEN } from './types';

export interface SmtDivergenceEvent {
  index: number;
  pivotIndex: number;
  prevPivotIndex: number;
  direction: 1 | -1;
  price: number;
}

export interface SmtDivergenceSeries {
  signal: Array<-1 | 0 | 1>;
  level: Array<number | null>;
  events: SmtDivergenceEvent[];
}

function normalizeDateKey(dateText: string): string {
  const head = dateText.slice(0, 10);
  if (/^\d{4}-\d{2}-\d{2}$/.test(head)) return head.replaceAll('-', '');
  if (/^\d{8}$/.test(head)) return head;
  return dateText;
}

function alignmentKey(bar: OHLCBar, intraday: boolean): string | number {
  if (intraday && Number.isFinite(bar.timestamp)) {
    return bar.timestamp;
  }
  return normalizeDateKey(bar.date);
}

/**
 * Aligns peer bars strictly to primary bar timestamps (intraday) or normalized
 * calendar dates (daily/HTF) with zero forward-fill. Missing peer bars return `null`.
 */
export function alignPeerBarsStrict(
  primary: readonly OHLCBar[],
  peer: readonly OHLCBar[],
): Array<OHLCBar | null> {
  if (primary.length === 0) return [];
  if (peer.length === 0) return new Array(primary.length).fill(null);

  const isIntraday = typeof primary[0].dayKey === 'number' && Number.isFinite(primary[0].dayKey);
  const peerByKey = new Map<string | number, OHLCBar>();
  for (let i = 0; i < peer.length; i += 1) {
    const bar = peer[i];
    peerByKey.set(alignmentKey(bar, isIntraday), bar);
  }

  return primary.map((bar) => peerByKey.get(alignmentKey(bar, isIntraday)) ?? null);
}

/**
 * Resolves the requested compare peer series from `compareSeriesMap`.
 *
 * When `compareSymbol` is specified, requires a case-insensitive match against the
 * full key (`EXCHANGE:SYMBOL`) or symbol segment; never silently substitutes a
 * different peer symbol. When omitted/blank, selects the first non-empty peer series.
 */
export function resolveComparePeerBars(
  compareSeriesMap: Map<string, OHLCBar[]> | undefined,
  compareSymbol?: string,
): { peerKey: string; bars: OHLCBar[] } | null {
  if (!compareSeriesMap || compareSeriesMap.size === 0) return null;

  const requested = compareSymbol?.trim().toUpperCase() ?? '';
  if (requested) {
    for (const [key, peerBars] of compareSeriesMap.entries()) {
      if (!peerBars.length) continue;
      const upperKey = key.toUpperCase();
      const colonIdx = upperKey.indexOf(':');
      const symbolPart = colonIdx >= 0 ? upperKey.slice(colonIdx + 1) : upperKey;
      if (upperKey === requested || symbolPart === requested) {
        return { peerKey: key, bars: peerBars };
      }
    }
    return null;
  }

  for (const [key, peerBars] of compareSeriesMap.entries()) {
    if (peerBars.length > 0) {
      return { peerKey: key, bars: peerBars };
    }
  }
  return null;
}

function isFiniteHighLow(bar: OHLCBar | null | undefined): bar is OHLCBar {
  return (
    bar !== null
    && bar !== undefined
    && Number.isFinite(bar.high)
    && Number.isFinite(bar.low)
  );
}

/**
 * Causal Smart Money Technique (SMT) divergence evaluator (Concept #35).
 *
 * Compares consecutive confirmed primary swing highs/lows against the peer symbol's
 * strictly aligned bars at `prevPivotIndex` and `pivotIndex`, and emits strictly on
 * `confirmIndex = i` (fail-closed: missing peer bar at `prevPivotIndex`, `pivotIndex`,
 * or `confirmIndex` suppresses the signal with zero forward-fill).
 *
 * - Bearish SMT (`-1`): strictly one symbol makes a higher high while the other makes `<=`.
 * - Bullish SMT (`+1`): strictly one symbol makes a lower low while the other makes `>=`.
 * - Same-bar tie-break matches `market-structure.ts`: `close >= open ? 1 : -1`.
 */
export function computeSmtDivergenceSeries(
  primary: readonly OHLCBar[],
  peer: readonly OHLCBar[],
  leftLen = ICT_DEFAULT_LEFT_LEN,
  rightLen = ICT_DEFAULT_RIGHT_LEN,
): SmtDivergenceSeries {
  const n = primary.length;
  const signal: Array<-1 | 0 | 1> = new Array(n).fill(0);
  const level: Array<number | null> = new Array(n).fill(null);
  const events: SmtDivergenceEvent[] = [];

  if (n === 0) {
    return { signal, level, events };
  }

  const alignedPeer = alignPeerBarsStrict(primary, peer);
  const pivots = detectSwings(primary, leftLen, rightLen);

  let pivotCursor = 0;
  let prevHigh: { pivotIndex: number; price: number } | null = null;
  let prevLow: { pivotIndex: number; price: number } | null = null;

  for (let i = 0; i < n; i += 1) {
    let bullEvent: SmtDivergenceEvent | null = null;
    let bearEvent: SmtDivergenceEvent | null = null;

    while (pivotCursor < pivots.length && pivots[pivotCursor].confirmIndex === i) {
      const p = pivots[pivotCursor];
      pivotCursor += 1;

      if (p.kind === 'high') {
        if (prevHigh !== null) {
          const confirmPeer = alignedPeer[i];
          const prevPeer = alignedPeer[prevHigh.pivotIndex];
          const currPeer = alignedPeer[p.pivotIndex];
          if (
            isFiniteHighLow(confirmPeer)
            && isFiniteHighLow(prevPeer)
            && isFiniteHighLow(currPeer)
          ) {
            const primHH = p.price > prevHigh.price;
            const peerHH = currPeer.high > prevPeer.high;
            if (primHH !== peerHH) {
              bearEvent = {
                index: i,
                pivotIndex: p.pivotIndex,
                prevPivotIndex: prevHigh.pivotIndex,
                direction: -1,
                price: p.price,
              };
            }
          }
        }
        prevHigh = { pivotIndex: p.pivotIndex, price: p.price };
      } else {
        if (prevLow !== null) {
          const confirmPeer = alignedPeer[i];
          const prevPeer = alignedPeer[prevLow.pivotIndex];
          const currPeer = alignedPeer[p.pivotIndex];
          if (
            isFiniteHighLow(confirmPeer)
            && isFiniteHighLow(prevPeer)
            && isFiniteHighLow(currPeer)
          ) {
            const primLL = p.price < prevLow.price;
            const peerLL = currPeer.low < prevPeer.low;
            if (primLL !== peerLL) {
              bullEvent = {
                index: i,
                pivotIndex: p.pivotIndex,
                prevPivotIndex: prevLow.pivotIndex,
                direction: 1,
                price: p.price,
              };
            }
          }
        }
        prevLow = { pivotIndex: p.pivotIndex, price: p.price };
      }
    }

    if (bullEvent && bearEvent) {
      const chosen = primary[i].close >= primary[i].open ? bullEvent : bearEvent;
      signal[i] = chosen.direction;
      level[i] = chosen.price;
      events.push(chosen);
    } else if (bullEvent) {
      signal[i] = 1;
      level[i] = bullEvent.price;
      events.push(bullEvent);
    } else if (bearEvent) {
      signal[i] = -1;
      level[i] = bearEvent.price;
      events.push(bearEvent);
    }
  }

  return { signal, level, events };
}

export const buildICT_SMT_DIVERGENCE: IndicatorBuilder<
  Extract<ChartIndicator, { kind: 'ICT_SMT_DIVERGENCE' }>
> = (bars, indicator, sources) => {
  const peer = resolveComparePeerBars(sources.compareSeriesMap, indicator.compareSymbol);
  if (!peer) {
    return null;
  }

  const bullColor = indicator.bullColor || '#26a69a';
  const bearColor = indicator.bearColor || '#ef5350';
  const result = computeSmtDivergenceSeries(bars, peer.bars, indicator.leftLen, indicator.rightLen);

  const colorValues = result.signal.map((dir) => (dir === 1 ? bullColor : dir === -1 ? bearColor : null));
  const levelLine = buildLineSeries(
    'smt_level',
    'SMT Pivot Level',
    result.level,
    bars.length,
    bullColor,
    2,
    undefined,
    'circles',
  );
  levelLine.colorValues = colorValues;

  const markers: RenderableMarker[] = result.events.map((ev) => ({
    key: ev.direction === 1 ? `smt-bull-${ev.index}` : `smt-bear-${ev.index}`,
    index: ev.index,
    label: ev.direction === 1 ? 'SMT+' : 'SMT-',
    position: ev.direction === 1 ? 'below' : 'above',
    color: ev.direction === 1 ? bullColor : bearColor,
    title: `${ev.direction === 1 ? 'Bullish' : 'Bearish'} SMT Divergence vs ${peer.peerKey}`,
  }));

  return {
    indicator,
    title: getCompactIndicatorDisplayLabel(indicator),
    lines: [levelLine],
    markers,
  };
};
