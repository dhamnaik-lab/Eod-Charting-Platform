import type { ChartDrawing } from '@/engine/types';
import type { AutoDrawAnalysis, AutoDrawBar } from './engine';

/** AD1: Auto Draw output groups, in display order. */
export const AUTO_DRAW_GROUPS = ['trend', 'channel', 'levels', 'keyLevels', 'zones', 'fib'] as const;
export type AutoDrawGroup = (typeof AUTO_DRAW_GROUPS)[number];

export const AUTO_DRAW_GROUP_LABELS: Record<AutoDrawGroup, string> = {
  trend: 'Trendlines',
  channel: 'Channel',
  levels: 'Support & resistance',
  keyLevels: 'Key highs & lows',
  zones: 'Zones',
  fib: 'Fibonacci retracement',
};

export const AUTO_DRAW_COLORS = {
  trend: '#4FA3FF',
  channel: '#4FA3FF',
  support: '#22B573',
  resistance: '#E5484D',
  keyLevels: '#9AA0A6',
  zones: '#8E6CEF',
  fib: '#F5A524',
} as const;

export interface AutoDrawItem {
  id: string;
  group: AutoDrawGroup;
  /** Short description for the Auto Draw panel, e.g. "Support 2,032.40 · 3 touches". */
  label: string;
  drawing: ChartDrawing;
}

export interface AutoDrawDrawingOptions {
  /** Unique per Auto Draw run so applied drawings never collide with existing ids. */
  idSeed: string;
  formatPrice?: (price: number) => string;
}

/** Applied Auto Draw drawing ids are `autodraw:<run id>:<item>`. */
export const AUTO_DRAW_DRAWING_ID_PREFIX = 'autodraw:';

/**
 * RF3: the id prefix shared by every drawing applied from one Auto Draw preview
 * (`autodraw:<run id>:`), or null for any other drawing. Undo uses it to remove the
 * drawings of one Apply together.
 */
export function autoDrawBatchKey(drawingId: string | null | undefined): string | null {
  if (!drawingId || !drawingId.startsWith(AUTO_DRAW_DRAWING_ID_PREFIX)) return null;
  const end = drawingId.indexOf(':', AUTO_DRAW_DRAWING_ID_PREFIX.length);
  return end > AUTO_DRAW_DRAWING_ID_PREFIX.length ? drawingId.slice(0, end + 1) : null;
}

const defaultFormat = (price: number) =>
  price.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** Normal, unlocked app drawings for an analysis, anchored with bar timestamps where the bars have them. */
export function buildAutoDrawItems(
  analysis: AutoDrawAnalysis,
  bars: readonly AutoDrawBar[],
  options: AutoDrawDrawingOptions,
): AutoDrawItem[] {
  const format = options.formatPrice ?? defaultFormat;
  const id = (key: string) => `${AUTO_DRAW_DRAWING_ID_PREFIX}${options.idSeed}:${key}`;
  const stamp = (index: number) => bars[index]?.timestamp;
  // IEOD-01 I7: times taken from intraday bars are marked as such, so the
  // drawing finds the same bars on every time frame.
  const firstDate = bars[0]?.date;
  const anchorMark = typeof firstDate === 'string' && firstDate.length > 10 ? { intradayAnchors: true as const } : {};
  const anchored = (startIndex: number, startPrice: number, endIndex: number, endPrice: number) => {
    const startTimestamp = stamp(startIndex);
    const endTimestamp = stamp(endIndex);
    return {
      startIndex,
      startPrice,
      endIndex,
      endPrice,
      ...(typeof startTimestamp === 'number' ? { startTimestamp } : {}),
      ...(typeof endTimestamp === 'number' ? { endTimestamp } : {}),
      ...anchorMark,
    };
  };
  const horizontalRay = (key: string, index: number, price: number, color: string, lineStyle: 'solid' | 'dashed' | 'dotted'): ChartDrawing => {
    const anchorTimestamp = stamp(index);
    return {
      id: id(key),
      kind: 'horizontalRay',
      barIndex: index,
      price,
      ...(typeof anchorTimestamp === 'number' ? { anchorTimestamp } : {}),
      ...anchorMark,
      color,
      lineWidth: 1.2,
      lineStyle,
      locked: false,
    };
  };

  const items: AutoDrawItem[] = [];

  analysis.trendlines.forEach((line) => {
    items.push({
      id: id(`trend:${line.side}`),
      group: 'trend',
      label: `${line.side === 'support' ? 'Rising support' : 'Falling resistance'} · ${line.touches} touches`,
      drawing: {
        id: id(`trend:${line.side}`),
        kind: 'ray',
        ...anchored(line.startIndex, line.startPrice, line.endIndex, line.endPrice),
        color: AUTO_DRAW_COLORS.trend,
        lineWidth: 1.4,
        lineStyle: 'solid',
        locked: false,
      },
    });
  });

  if (analysis.channel) {
    const { base, offset, oppositeTouches } = analysis.channel;
    items.push({
      id: id('channel'),
      group: 'channel',
      label: `${base.endPrice > base.startPrice ? 'Rising' : 'Falling'} channel · ${base.touches} + ${oppositeTouches} touches`,
      drawing: {
        id: id('channel'),
        kind: 'channel',
        ...anchored(base.startIndex, base.startPrice, base.endIndex, base.endPrice),
        offset,
        extendRight: true,
        color: AUTO_DRAW_COLORS.channel,
        lineWidth: 1.4,
        lineStyle: 'solid',
        locked: false,
      },
    });
  }

  analysis.levels.forEach((level, index) => {
    const key = `level:${level.side}:${index}`;
    items.push({
      id: id(key),
      group: 'levels',
      label: `${level.side === 'support' ? 'Support' : 'Resistance'} ${format(level.price)} · ${level.touches} touches`,
      drawing: horizontalRay(
        key,
        level.firstIndex,
        level.price,
        level.side === 'support' ? AUTO_DRAW_COLORS.support : AUTO_DRAW_COLORS.resistance,
        'solid',
      ),
    });
  });

  const keyLabels = { rangeHigh: 'Range high', rangeLow: 'Range low', swingHigh: 'Last swing high', swingLow: 'Last swing low' };
  analysis.keyLevels.forEach((level) => {
    const key = `key:${level.role}`;
    items.push({
      id: id(key),
      group: 'keyLevels',
      label: `${keyLabels[level.role]} ${format(level.price)}`,
      drawing: horizontalRay(key, level.index, level.price, AUTO_DRAW_COLORS.keyLevels, 'dashed'),
    });
  });

  analysis.zones.forEach((zone, index) => {
    const key = `zone:${index}`;
    const kindLabel = zone.kind === 'both' ? 'Support/resistance zone' : zone.kind === 'support' ? 'Support zone' : 'Resistance zone';
    items.push({
      id: id(key),
      group: 'zones',
      label: `${kindLabel} ${format(zone.low)} – ${format(zone.high)} · ${zone.touches} touches`,
      drawing: {
        id: id(key),
        kind: 'rect',
        ...anchored(zone.startIndex, zone.high, zone.endIndex, zone.low),
        color: AUTO_DRAW_COLORS.zones,
        lineWidth: 1,
        lineStyle: 'solid',
        locked: false,
      },
    });
  });

  if (analysis.fib) {
    const fib = analysis.fib;
    items.push({
      id: id('fib'),
      group: 'fib',
      label: `Fibonacci ${format(fib.startPrice)} → ${format(fib.endPrice)}`,
      drawing: {
        id: id('fib'),
        kind: 'fib',
        ...anchored(fib.startIndex, fib.startPrice, fib.endIndex, fib.endPrice),
        color: AUTO_DRAW_COLORS.fib,
        lineWidth: 1,
        lineStyle: 'solid',
        locked: false,
      },
    });
  }

  return items;
}

/** One-line plain-English summary of the analysis for the Auto Draw panel. */
export function describeAutoDraw(
  analysis: AutoDrawAnalysis,
  formatPrice: (price: number) => string = defaultFormat,
): string {
  const bars = analysis.range.endIndex - analysis.range.startIndex + 1;
  const change = `${analysis.changePct >= 0 ? '+' : ''}${analysis.changePct.toFixed(1)}%`;
  const structure = analysis.structure === 'higher-highs-higher-lows'
    ? 'higher highs and higher lows'
    : analysis.structure === 'lower-highs-lower-lows'
      ? 'lower highs and lower lows'
      : 'no clear swing direction';
  const support = analysis.levels.find((level) => level.side === 'support');
  const resistance = analysis.levels.find((level) => level.side === 'resistance');
  const parts = [`${bars} bars, ${change}, ${structure}.`];
  if (support) parts.push(`Nearest support ${formatPrice(support.price)}.`);
  if (resistance) parts.push(`Nearest resistance ${formatPrice(resistance.price)}.`);
  return parts.join(' ');
}
