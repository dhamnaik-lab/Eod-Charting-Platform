import { describe, expect, it } from 'vitest';
import type { OHLCBar, OverlayIndicator } from '@/engine/types';
import { buildRenderableIndicators } from '@/indicators/registry';
import {
  alignPeerBarsStrict,
  computeSmtDivergenceSeries,
  resolveComparePeerBars,
} from '@/indicators/ict/smt-divergence';

function makeDaily(rows: Array<[number, number, number, number]>, startDay = 1): OHLCBar[] {
  return rows.map(([open, high, low, close], i) => {
    const d = new Date(Date.UTC(2025, 0, startDay + i));
    const date = d.toISOString().slice(0, 10);
    return {
      date,
      timestamp: d.getTime(),
      open,
      high,
      low,
      close,
      volume: 10_000,
    };
  });
}

describe('Phase ICT-4 — Multi-Symbol SMT Divergence', () => {
  // With leftLen=2, rightLen=1:
  // Peak 1 at index 2 (confirmed at 3), Peak 2 at index 6 (confirmed at 7).
  const primHighRows: Array<[number, number, number, number]> = [
    [100, 102, 99, 101],
    [101, 105, 100, 104],
    [104, 110, 103, 108], // swing high #1 = 110
    [108, 109, 102, 103], // confirm #1
    [103, 104, 100, 101],
    [101, 107, 101, 106],
    [106, 115, 105, 112], // swing high #2 = 115 (HH)
    [112, 113, 109, 110], // confirm #2 -> bearish SMT emitted here (index 7)
    [110, 111, 107, 108],
  ];

  const peerLowerHighRows: Array<[number, number, number, number]> = [
    [200, 202, 199, 201],
    [201, 205, 200, 204],
    [204, 212, 203, 208], // peer high at #1 = 212
    [208, 209, 202, 203],
    [203, 204, 200, 201],
    [201, 206, 201, 205],
    [205, 210, 204, 207], // peer high at #2 = 210 (LH -> bearish SMT!)
    [207, 208, 203, 204],
    [204, 205, 201, 202],
  ];

  it('detects bearish SMT on both primary HH/peer LH and primary LH/peer HH strictly at confirmIndex', () => {
    const prim = makeDaily(primHighRows);
    const peer = makeDaily(peerLowerHighRows);
    const res1 = computeSmtDivergenceSeries(prim, peer, 2, 1);
    expect(res1.signal[6]).toBe(0);
    expect(res1.signal[7]).toBe(-1);
    expect(res1.level[7]).toBe(115);

    // Swap highs so primary makes LH (108 vs 110) while peer makes HH (215 vs 212).
    const primLh = primHighRows.map((r, i) => {
      if (i === 6) return [106, 108, 105, 106] as [number, number, number, number];
      if (i === 7) return [106, 107, 103, 104] as [number, number, number, number];
      return r;
    });
    const peerHh = peerLowerHighRows.map((r, i) => (i === 6 ? [205, 215, 204, 210] as [number, number, number, number] : r));
    const res2 = computeSmtDivergenceSeries(makeDaily(primLh), makeDaily(peerHh), 2, 1);
    expect(res2.signal[7]).toBe(-1);
    expect(res2.level[7]).toBe(108);
  });

  it('detects bullish SMT on both primary LL/peer HL and primary HL/peer LL strictly at confirmIndex', () => {
    // Invert prices around 300 so swing lows occur at indices 2 and 6 (confirmed at 3 and 7).
    const invert = (rows: Array<[number, number, number, number]>): Array<[number, number, number, number]> =>
      rows.map(([o, h, l, c]) => [300 - o, 300 - l, 300 - h, 300 - c]);
    const prim = makeDaily(invert(primHighRows));
    const peer = makeDaily(invert(peerLowerHighRows));
    const res1 = computeSmtDivergenceSeries(prim, peer, 2, 1);
    expect(res1.signal[6]).toBe(0);
    expect(res1.signal[7]).toBe(1);

    const primHl = makeDaily(
      invert(primHighRows).map((r, i) => {
        if (i === 6) return [194, 195, 192, 194] as [number, number, number, number];
        if (i === 7) return [194, 197, 193, 196] as [number, number, number, number];
        return r;
      }),
    );
    const peerLl = makeDaily(invert(peerLowerHighRows).map((r, i) => (i === 6 ? [95, 96, 85, 90] as [number, number, number, number] : r)));
    const res2 = computeSmtDivergenceSeries(primHl, peerLl, 2, 1);
    expect(res2.signal[7]).toBe(1);
  });

  it('fails closed with zero forward-fill when peer bar is missing at prevPivot, pivot, or confirmIndex', () => {
    const prim = makeDaily(primHighRows);
    const fullPeer = makeDaily(peerLowerHighRows);
    for (const dropIndex of [2, 6, 7]) {
      const gappedPeer = fullPeer.filter((_, i) => i !== dropIndex);
      const aligned = alignPeerBarsStrict(prim, gappedPeer);
      expect(aligned[dropIndex]).toBeNull();
      const res = computeSmtDivergenceSeries(prim, gappedPeer, 2, 1);
      expect(res.signal[7], `dropIndex=${dropIndex} must suppress SMT`).toBe(0);
    }
  });

  it('tie-breaks simultaneous bullish and bearish SMT on outside confirmation bar by close >= open', () => {
    const makeTieBars = (confirmBullish: boolean) => {
      const prim: Array<[number, number, number, number]> = [
        [100, 102, 98, 100],
        [100, 110, 90, 100], // idx 1: both swing high (110) and swing low (90)
        [100, 105, 95, 100], // confirm #1
        [100, 104, 96, 100],
        [100, 115, 85, 100], // idx 4: HH (115) and LL (85)
        confirmBullish ? [98, 106, 94, 104] : [104, 106, 94, 98], // confirm #2
      ];
      const peer: Array<[number, number, number, number]> = [
        [200, 202, 198, 200],
        [200, 212, 188, 200], // idx 1
        [200, 205, 195, 200],
        [200, 204, 196, 200],
        [200, 210, 190, 200], // idx 4: LH (210 < 212) AND HL (190 > 188) -> both SMTs fire!
        [200, 206, 194, 201],
      ];
      return { prim: makeDaily(prim), peer: makeDaily(peer) };
    };
    const bull = makeTieBars(true);
    expect(computeSmtDivergenceSeries(bull.prim, bull.peer, 1, 1).signal[5]).toBe(1);
    const bear = makeTieBars(false);
    expect(computeSmtDivergenceSeries(bear.prim, bear.peer, 1, 1).signal[5]).toBe(-1);
  });

  it('handles missing peer diagnostics, explicit compareSymbol selection, and cache invalidation on same bars ref', () => {
    const prim = makeDaily(primHighRows);
    const peerDivergent = makeDaily(peerLowerHighRows);
    const peerAligned = makeDaily(peerLowerHighRows.map((r, i) => (i === 6 ? [205, 220, 204, 215] as [number, number, number, number] : r)));

    const autoSmt: OverlayIndicator = {
      id: 'smt-1',
      kind: 'ICT_SMT_DIVERGENCE',
      placement: 'overlay',
      leftLen: 2,
      rightLen: 1,
      compareSymbol: '',
    };

    // 1. No compare symbol -> unavailable diagnostic, no throw.
    const emptyBundle = buildRenderableIndicators(prim, [autoSmt]);
    expect(emptyBundle.overlays).toEqual([]);
    expect(emptyBundle.diagnostics?.[0]?.severity).toBe('unavailable');

    // 2. Same `bars` array reference + divergent peer -> emits SMT- marker at index 7.
    const peerMap1 = new Map<string, OHLCBar[]>([['NSE:BANKNIFTY', peerDivergent]]);
    const divBundle = buildRenderableIndicators(prim, [autoSmt], { compareSeriesMap: peerMap1 });
    expect(divBundle.overlays).toHaveLength(1);
    expect(divBundle.overlays[0]!.markers?.map((m) => [m.index, m.label])).toEqual([[7, 'SMT-']]);

    // 3. Same `bars` array reference + modified peer -> cache invalidates immediately.
    const peerMap2 = new Map<string, OHLCBar[]>([['NSE:BANKNIFTY', peerAligned]]);
    const alignedBundle = buildRenderableIndicators(prim, [autoSmt], { compareSeriesMap: peerMap2 });
    expect(alignedBundle.overlays).toHaveLength(1);
    expect(alignedBundle.overlays[0]!.markers ?? []).toEqual([]);

    // 4. Explicit compareSymbol matching vs non-matching.
    const namedOk: OverlayIndicator = { ...autoSmt, id: 'smt-2', compareSymbol: 'banknifty' };
    expect(resolveComparePeerBars(peerMap1, 'banknifty')?.peerKey).toBe('NSE:BANKNIFTY');
    expect(buildRenderableIndicators(prim, [namedOk], { compareSeriesMap: peerMap1 }).overlays[0]!.markers).toHaveLength(1);

    const namedMissing: OverlayIndicator = { ...autoSmt, id: 'smt-3', compareSymbol: 'FINNIFTY' };
    const missingBundle = buildRenderableIndicators(prim, [namedMissing], { compareSeriesMap: peerMap1 });
    expect(missingBundle.overlays).toEqual([]);
    expect(missingBundle.diagnostics?.[0]?.message).toContain('FINNIFTY');
  });

  it('asks for no compare symbol on tick, range and Renko charts, where none can work', () => {
    const bars = makeDaily(primHighRows);
    const message = (compareSymbol: string, options: Parameters<typeof buildRenderableIndicators>[2]) => buildRenderableIndicators(
      bars,
      [{ id: 'smt', kind: 'ICT_SMT_DIVERGENCE', placement: 'overlay', leftLen: 2, rightLen: 1, compareSymbol }],
      options,
    ).diagnostics?.[0];

    for (const compareSymbol of ['', 'BANKNIFTY']) {
      for (const options of [{ timeframe: '100t' }, { timeframe: '10r' }, { timeframe: '5m', chartType: 'renko' }, { timeframe: 'D', chartType: 'renko' }] as const) {
        const shown = message(compareSymbol, options);
        expect(shown?.severity).toBe('unavailable');
        expect(shown?.message).toContain('does not work on tick, range and Renko charts');
      }
    }
    for (const timeframe of ['1s', '5m', '4h', 'D', '3D', 'W']) {
      expect(message('', { timeframe, chartType: 'candles' })?.message).toContain('Attach a compare symbol');
    }
  });
});
