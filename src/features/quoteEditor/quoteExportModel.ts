import type {
  QuoteExportFileLayout,
  QuoteExportFormat,
  QuoteExportPreset,
  QuoteExportPriceBasis,
  QuoteExportRequest,
  QuoteExportResampleTimeframe,
  QuoteExportScope,
  QuoteExportSelectedRow,
  QuoteExportSymbolTarget,
  QuoteStoreKind,
  QuoteTimezone,
} from '@/platform';
import {
  formatUtcUsToDisplayParts,
  isValidUtcOffsetMinutes,
  MICROS_PER_DAY,
  MICROS_PER_MINUTE,
} from './intradayQuoteBatchStore';
import { isValidIsoDate } from './quoteEditorGridModel';

export type QuoteExportTimezoneMode = 'MARKET' | 'UTC' | 'LOCAL' | 'OFFSET';
export type QuoteExportDelimiter = ',' | '\t' | ';' | '|';

export const QUOTE_EXPORT_FORMATS: readonly { id: QuoteExportFormat; label: string }[] = [
  { id: 'csv', label: 'CSV' },
  { id: 'txt', label: 'TXT' },
  { id: 'json', label: 'JSON' },
  { id: 'jsonl', label: 'JSONL' },
];

export const QUOTE_EXPORT_PRESETS: readonly { id: QuoteExportPreset; label: string }[] = [
  { id: 'generic', label: 'Generic' },
  { id: 'amibroker', label: 'AmiBroker' },
  { id: 'ninjatrader', label: 'NinjaTrader 8' },
  { id: 'raw_tick', label: 'Raw Tick' },
];

export const QUOTE_EXPORT_DELIMITERS: readonly {
  value: QuoteExportDelimiter;
  label: string;
}[] = [
  { value: ',', label: 'Comma (,)' },
  { value: '\t', label: 'Tab (\\t)' },
  { value: ';', label: 'Semicolon (;)' },
  { value: '|', label: 'Pipe (|)' },
];

export const QUOTE_EXPORT_RESAMPLE_OPTIONS: readonly QuoteExportResampleTimeframe[] = [
  'native',
  '1m',
  '5m',
  '15m',
  '1h',
  '1d',
];

export const QUOTE_EXPORT_STORE_OPTIONS: readonly { id: QuoteStoreKind; label: string }[] = [
  { id: 'daily_raw', label: 'Daily Raw' },
  { id: 'daily_adj', label: 'Daily Adjusted' },
  { id: 'broker_daily', label: 'Broker Daily' },
  { id: 'bars_1m', label: '1-Min Bars' },
  { id: 'bars_1s', label: '1-Sec Bars' },
  { id: 'ticks', label: 'Ticks' },
];

export interface QuoteExportFormDraft {
  format: QuoteExportFormat;
  preset: QuoteExportPreset;
  delimiter: QuoteExportDelimiter;
  includeHeader: boolean;
  timezoneMode: QuoteExportTimezoneMode;
  customOffsetMinutes: number;
  priceBasis: QuoteExportPriceBasis;
  resampleTimeframe: QuoteExportResampleTimeframe;
  store: QuoteStoreKind;
  scope: QuoteExportScope;
  exchange: string;
  symbol: string;
  symbolListText: string;
  fromDate: string;
  toDate: string;
  fileLayout: QuoteExportFileLayout;
  targetPath: string;
  includeInactive: boolean;
}

export function isDailyStore(store: QuoteStoreKind): boolean {
  return store === 'daily_raw' || store === 'daily_adj' || store === 'broker_daily';
}

export function isAdjustedAllowedForStore(store: QuoteStoreKind): boolean {
  return store === 'daily_raw' || store === 'daily_adj';
}

export function getAllowedResampleOptions(
  store: QuoteStoreKind,
): QuoteExportResampleTimeframe[] {
  if (isDailyStore(store)) {
    return ['native', '1d'];
  }
  return ['native', '1m', '5m', '15m', '1h', '1d'];
}

export function isPresetAllowed(
  preset: QuoteExportPreset,
  store: QuoteStoreKind,
  resample: QuoteExportResampleTimeframe,
): boolean {
  if (preset === 'raw_tick') {
    return store === 'ticks' && resample === 'native';
  }
  return true;
}

export function defaultDelimiterForPreset(
  preset: QuoteExportPreset,
): QuoteExportDelimiter {
  return preset === 'ninjatrader' ? ';' : ',';
}

export function defaultIncludeHeaderForPreset(preset: QuoteExportPreset): boolean {
  return preset !== 'ninjatrader';
}

export function splitQuoteTimezone(
  tz: QuoteTimezone,
  fallbackOffsetMinutes = 330,
): { mode: QuoteExportTimezoneMode; customOffsetMinutes: number } {
  if (tz === 'MARKET' || tz === 'UTC' || tz === 'LOCAL') {
    return { mode: tz, customOffsetMinutes: fallbackOffsetMinutes };
  }
  return {
    mode: 'OFFSET',
    customOffsetMinutes: isValidUtcOffsetMinutes(tz.offsetMinutes)
      ? tz.offsetMinutes
      : fallbackOffsetMinutes,
  };
}

export function resolveDraftTimezone(draft: QuoteExportFormDraft): QuoteTimezone {
  if (draft.timezoneMode === 'OFFSET') {
    return { offsetMinutes: draft.customOffsetMinutes };
  }
  return draft.timezoneMode;
}

function sanitizeFilePart(value: string): string {
  const cleaned = value
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9._-]+/g, '_')
    .replace(/[.\s]+$/g, '');
  return cleaned || 'QUOTES';
}

export function defaultSuggestedFileName(draft: QuoteExportFormDraft): string {
  const ext = draft.format;
  const storeTag = draft.resampleTimeframe === 'native' ? draft.store : `${draft.store}_${draft.resampleTimeframe}`;
  if (draft.scope === 'entire_exchange') {
    return `${sanitizeFilePart(draft.exchange || 'ALL')}_${storeTag}.${ext}`;
  }
  if (draft.scope === 'symbol_list') {
    return `symbol_list_${storeTag}.${ext}`;
  }
  if (draft.scope === 'selected_rows') {
    return `${sanitizeFilePart(draft.exchange)}_${sanitizeFilePart(draft.symbol)}_selected.${ext}`;
  }
  return `${sanitizeFilePart(draft.exchange)}_${sanitizeFilePart(draft.symbol)}_${storeTag}.${ext}`;
}

export function replaceFileExtension(path: string, format: QuoteExportFormat): string {
  const trimmed = path.trim();
  if (!trimmed) {
    return trimmed;
  }
  const match = /\.(csv|txt|json|jsonl)$/i.exec(trimmed);
  if (match) {
    return `${trimmed.slice(0, match.index)}.${format}`;
  }
  return trimmed;
}

export function parseSymbolListText(
  text: string,
  fallbackExchange: string,
): QuoteExportSymbolTarget[] {
  const fallback = fallbackExchange.trim().toUpperCase();
  const seen = new Set<string>();
  const results: QuoteExportSymbolTarget[] = [];

  for (const token of text.split(/[\r\n,;]+/)) {
    const trimmed = token.trim();
    if (!trimmed) continue;
    const colonIdx = trimmed.indexOf(':');
    let exchange = fallback;
    let symbol = trimmed;
    if (colonIdx > 0) {
      exchange = trimmed.slice(0, colonIdx).trim().toUpperCase();
      symbol = trimmed.slice(colonIdx + 1).trim();
    }
    symbol = symbol.toUpperCase();
    if (!exchange || exchange === 'ALL' || !symbol) continue;
    const key = `${exchange}:${symbol}`;
    if (seen.has(key)) continue;
    seen.add(key);
    results.push({ exchange, symbol });
  }
  return results;
}

export function validateQuoteExportDraft(
  draft: QuoteExportFormDraft,
  selectedRowsCount: number,
): { valid: boolean; errors: string[] } {
  const errors: string[] = [];

  if (!draft.targetPath.trim()) {
    errors.push(
      draft.fileLayout === 'single_file'
        ? 'Choose a destination file path.'
        : 'Choose a destination folder path.',
    );
  }

  const effectiveBasis: QuoteExportPriceBasis =
    draft.store === 'daily_adj' ? 'adjusted' : draft.priceBasis;
  if (effectiveBasis === 'adjusted' && !isAdjustedAllowedForStore(draft.store)) {
    errors.push(
      'Adjusted price basis is only available for Daily Raw and Daily Adjusted stores.',
    );
  }

  const allowedResamples = getAllowedResampleOptions(draft.store);
  if (!allowedResamples.includes(draft.resampleTimeframe)) {
    errors.push(
      `Cannot upsample ${draft.store} to ${draft.resampleTimeframe}; choose native or 1d.`,
    );
  }

  if (!isPresetAllowed(draft.preset, draft.store, draft.resampleTimeframe)) {
    errors.push(
      'The Raw Tick preset requires the Ticks store with Native timeframe.',
    );
  }

  if (draft.timezoneMode === 'OFFSET' && !isValidUtcOffsetMinutes(draft.customOffsetMinutes)) {
    errors.push('Custom UTC offset must be in 15-minute steps between -720 and +840.');
  }

  const from = draft.fromDate.trim();
  const to = draft.toDate.trim();
  if (from && !isValidIsoDate(from)) {
    errors.push(`Invalid start date "${from}"; expected YYYY-MM-DD.`);
  }
  if (to && !isValidIsoDate(to)) {
    errors.push(`Invalid end date "${to}"; expected YYYY-MM-DD.`);
  }
  if (from && to && isValidIsoDate(from) && isValidIsoDate(to) && from > to) {
    errors.push('Start date must not be after end date.');
  }

  if (draft.scope === 'current_symbol') {
    if (!draft.exchange.trim() || draft.exchange.trim().toUpperCase() === 'ALL') {
      errors.push('Choose a concrete exchange for Current Symbol export.');
    }
    if (!draft.symbol.trim()) {
      errors.push('Choose a symbol for Current Symbol export.');
    }
  } else if (draft.scope === 'selected_rows') {
    if (selectedRowsCount === 0) {
      errors.push('No rows are currently selected in the quote grid.');
    }
  } else if (draft.scope === 'symbol_list') {
    const parsed = parseSymbolListText(draft.symbolListText, draft.exchange);
    if (parsed.length === 0) {
      errors.push('Enter at least one valid EXCH:SYMBOL entry in the symbol list.');
    }
  } else if (draft.scope === 'entire_exchange') {
    if (!draft.exchange.trim()) {
      errors.push('Choose an exchange (or ALL) for Entire Exchange export.');
    }
  }

  return { valid: errors.length === 0, errors };
}

export function buildQuoteExportRequest(
  draft: QuoteExportFormDraft,
  jobId: string,
  selectedRows: QuoteExportSelectedRow[],
): QuoteExportRequest {
  const effectiveBasis: QuoteExportPriceBasis =
    draft.store === 'daily_adj' ? 'adjusted' : draft.priceBasis;
  const parsedSymbols =
    draft.scope === 'symbol_list'
      ? parseSymbolListText(draft.symbolListText, draft.exchange)
      : null;

  return {
    jobId,
    format: draft.format,
    preset: draft.preset,
    delimiter: draft.format === 'csv' || draft.format === 'txt' ? draft.delimiter : null,
    includeHeader: draft.format === 'csv' || draft.format === 'txt' ? draft.includeHeader : false,
    timezone: resolveDraftTimezone(draft),
    priceBasis: effectiveBasis,
    resampleTimeframe: draft.resampleTimeframe,
    store: draft.store,
    scope: draft.scope,
    exchange:
      draft.scope === 'symbol_list'
        ? null
        : draft.exchange.trim().toUpperCase() || null,
    symbol:
      draft.scope === 'current_symbol' || draft.scope === 'selected_rows'
        ? draft.symbol.trim().toUpperCase() || null
        : null,
    symbols: parsedSymbols,
    fromDate: draft.fromDate.trim() || null,
    toDate: draft.toDate.trim() || null,
    selectedRows: draft.scope === 'selected_rows' ? selectedRows : null,
    fileLayout: draft.fileLayout,
    targetPath: draft.targetPath.trim(),
    includeInactive: draft.includeInactive,
  };
}

type PreviewShape = 'daily' | 'intraday_bar' | 'tick';

function previewRowShape(
  store: QuoteStoreKind,
  resample: QuoteExportResampleTimeframe,
): PreviewShape {
  if (store === 'ticks' && resample === 'native') {
    return 'tick';
  }
  if (isDailyStore(store) || resample === '1d') {
    return 'daily';
  }
  return 'intraday_bar';
}

function formatNum(value: number | null | undefined, decimals: number): string {
  if (value == null || !Number.isFinite(value)) return '';
  let text = value.toFixed(Math.min(Math.max(decimals, 0), 9));
  if (text.includes('.')) {
    while (text.endsWith('0')) text = text.slice(0, -1);
    if (text.endsWith('.')) text = text.slice(0, -1);
  }
  return text === '-0' ? '0' : text;
}

function formatDateCompact(dateIso: string): string {
  return dateIso.length === 10
    ? `${dateIso.slice(0, 4)}${dateIso.slice(5, 7)}${dateIso.slice(8, 10)}`
    : dateIso;
}

function formatNinjaDateTime(dateIso: string, timeHms: string, isTick: boolean): string {
  const date = formatDateCompact(dateIso);
  if (!timeHms) return date;
  const time = timeHms.slice(0, 8).replace(/\D/g, '');
  if (!isTick) return `${date} ${time}`;
  const fracRaw = timeHms.includes('.') ? timeHms.split('.')[1] ?? '' : '';
  const frac = fracRaw.replace(/\D/g, '').slice(0, 7).padEnd(7, '0');
  return `${date} ${time} ${frac}`;
}

function escapeCsvCell(value: string, delimiter: QuoteExportDelimiter): string {
  if (
    value.includes(delimiter) ||
    value.includes('"') ||
    value.includes('\n') ||
    value.includes('\r')
  ) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}

function buildFallbackSampleRows(
  draft: QuoteExportFormDraft,
  shape: PreviewShape,
): QuoteExportSelectedRow[] {
  const exchange = (draft.exchange || 'NSE').toUpperCase();
  const symbol = (draft.symbol || 'TCS').toUpperCase();
  const baseUs = 1_759_276_800 * 1_000_000; // 2025-10-01T00:00:00Z
  if (shape === 'tick') {
    return [
      {
        exchange,
        symbol,
        timeUs: baseUs + 10_000_000,
        displayDate: '2025-10-01',
        displayTime: '00:00:10',
        price: 100.25,
        size: 5,
        side: 'BUY',
        sequence: 0,
        flags: 1,
      },
      {
        exchange,
        symbol,
        timeUs: baseUs + 25_000_000,
        displayDate: '2025-10-01',
        displayTime: '00:00:25',
        price: 100.5,
        size: 3,
        side: 'SELL',
        sequence: 0,
        flags: 2,
      },
    ];
  }
  if (shape === 'intraday_bar') {
    return [
      {
        exchange,
        symbol,
        timeUs: baseUs,
        displayDate: '2025-10-01',
        displayTime: '00:00:00',
        open: 100,
        high: 102.5,
        low: 99.75,
        close: 101.25,
        volume: 1200,
        openInterest: 45,
        tradeCount: 18,
        flags: 1,
      },
      {
        exchange,
        symbol,
        timeUs: baseUs + 5 * MICROS_PER_MINUTE,
        displayDate: '2025-10-01',
        displayTime: '00:05:00',
        open: 101.25,
        high: 103,
        low: 101,
        close: 102.75,
        volume: 980,
        openInterest: 50,
        tradeCount: 14,
        flags: 1,
      },
    ];
  }
  return [
    {
      exchange,
      symbol,
      date: '2025-10-01',
      timeUs: Math.floor(baseUs / MICROS_PER_DAY) * MICROS_PER_DAY,
      displayDate: '2025-10-01',
      displayTime: '',
      open: 100,
      high: 104,
      low: 99.5,
      close: 103.25,
      prevClose: 100,
      volume: 150000,
      openInterest: 2400,
    },
    {
      exchange,
      symbol,
      date: '2025-10-02',
      timeUs: (Math.floor(baseUs / MICROS_PER_DAY) + 1) * MICROS_PER_DAY,
      displayDate: '2025-10-02',
      displayTime: '',
      open: 103.5,
      high: 106,
      low: 102.25,
      close: 105.5,
      prevClose: 103.25,
      volume: 182000,
      openInterest: 2510,
    },
  ];
}

function headerCols(preset: QuoteExportPreset, shape: PreviewShape): string[] {
  if (preset === 'raw_tick') {
    return [
      'Exchange',
      'Symbol',
      'TimestampUs',
      'Date',
      'Time',
      'Price',
      'Size',
      'Side',
      'Sequence',
      'Flags',
    ];
  }
  if (preset === 'amibroker') {
    if (shape === 'daily') {
      return ['Ticker', 'Date_YMD', 'Open', 'High', 'Low', 'Close', 'Volume', 'OpenInt'];
    }
    if (shape === 'intraday_bar') {
      return ['Ticker', 'Date_YMD', 'Time', 'Open', 'High', 'Low', 'Close', 'Volume', 'OpenInt'];
    }
    return ['Ticker', 'Date_YMD', 'Time', 'Close', 'Volume'];
  }
  if (preset === 'ninjatrader') {
    return shape === 'tick'
      ? ['DateTime', 'Price', 'Volume']
      : ['DateTime', 'Open', 'High', 'Low', 'Close', 'Volume'];
  }
  if (shape === 'daily') {
    return [
      'Exchange',
      'Symbol',
      'Date',
      'Open',
      'High',
      'Low',
      'Close',
      'PrevClose',
      'Volume',
      'OpenInterest',
    ];
  }
  if (shape === 'intraday_bar') {
    return [
      'Exchange',
      'Symbol',
      'Date',
      'Time',
      'Open',
      'High',
      'Low',
      'Close',
      'Volume',
      'OpenInterest',
      'TradeCount',
      'Flags',
    ];
  }
  return ['Exchange', 'Symbol', 'Date', 'Time', 'Price', 'Size', 'Side', 'Sequence', 'Flags'];
}

export function buildQuoteExportPreviewLines(
  draft: QuoteExportFormDraft,
  sampleRows: QuoteExportSelectedRow[],
  resolvedOffsetMinutes: number,
): string[] {
  const shape = previewRowShape(draft.store, draft.resampleTimeframe);
  const offset =
    draft.timezoneMode === 'OFFSET'
      ? draft.customOffsetMinutes
      : draft.timezoneMode === 'UTC'
        ? 0
        : resolvedOffsetMinutes;
  const source = (sampleRows.length > 0 ? sampleRows : buildFallbackSampleRows(draft, shape)).slice(
    0,
    5,
  );
  const fallbackExchange = (draft.exchange || 'NSE').toUpperCase();
  const fallbackSymbol = (draft.symbol || 'TCS').toUpperCase();

  const normalized = source.map((row) => {
    const exchange = (row.exchange || fallbackExchange).toUpperCase();
    const symbol = (row.symbol || fallbackSymbol).toUpperCase();
    const hasTime = row.timeUs != null && !isDailyStore(draft.store);
    const parts = hasTime
      ? formatUtcUsToDisplayParts(row.timeUs!, offset, shape === 'tick')
      : {
          displayDate: row.date || row.displayDate || '2025-10-01',
          displayTime: shape === 'daily' ? '' : row.displayTime || '00:00:00',
        };
    return {
      exchange,
      symbol,
      timeUs: row.timeUs ?? 0,
      dateIso: parts.displayDate,
      timeStr: parts.displayTime,
      open: row.open ?? row.price ?? 0,
      high: row.high ?? row.price ?? 0,
      low: row.low ?? row.price ?? 0,
      close: row.close ?? row.price ?? 0,
      prevClose: row.prevClose ?? null,
      price: row.price ?? row.close ?? 0,
      volume: row.volume ?? row.size ?? 0,
      size: row.size ?? row.volume ?? 0,
      openInterest: row.openInterest ?? 0,
      tradeCount: row.tradeCount ?? 0,
      sequence: row.sequence ?? 0,
      side: row.side ?? 'UNKNOWN',
      flags: row.flags ?? 0,
    };
  });

  if (draft.format === 'json' || draft.format === 'jsonl') {
    const objects = normalized.map((row) => {
      if (shape === 'tick') {
        if (draft.preset === 'raw_tick') {
          return JSON.stringify({
            exchange: row.exchange,
            symbol: row.symbol,
            timestampUs: row.timeUs,
            date: row.dateIso,
            time: row.timeStr,
            price: Number(formatNum(row.price, 8)),
            size: Number(formatNum(row.size, 4)),
            side: row.side,
            sequence: row.sequence,
            flags: row.flags,
          });
        }
        return JSON.stringify({
          exchange: row.exchange,
          symbol: row.symbol,
          date: row.dateIso,
          time: row.timeStr,
          price: Number(formatNum(row.price, 8)),
          size: Number(formatNum(row.size, 4)),
          side: row.side,
          sequence: row.sequence,
          flags: row.flags,
        });
      }
      if (shape === 'daily') {
        return JSON.stringify({
          exchange: row.exchange,
          symbol: row.symbol,
          date: row.dateIso,
          open: Number(formatNum(row.open, 4)),
          high: Number(formatNum(row.high, 4)),
          low: Number(formatNum(row.low, 4)),
          close: Number(formatNum(row.close, 4)),
          prevClose: row.prevClose == null ? null : Number(formatNum(row.prevClose, 4)),
          volume: Number(formatNum(row.volume, 0)),
          openInterest: Number(formatNum(row.openInterest, 0)),
        });
      }
      return JSON.stringify({
        exchange: row.exchange,
        symbol: row.symbol,
        date: row.dateIso,
        time: row.timeStr,
        open: Number(formatNum(row.open, 4)),
        high: Number(formatNum(row.high, 4)),
        low: Number(formatNum(row.low, 4)),
        close: Number(formatNum(row.close, 4)),
        volume: Number(formatNum(row.volume, 4)),
        openInterest: Number(formatNum(row.openInterest, 4)),
        tradeCount: row.tradeCount,
        flags: row.flags,
      });
    });
    if (draft.format === 'jsonl') {
      return objects.slice(0, 6);
    }
    const lines = ['[', ...objects.slice(0, 4).map((obj, idx, arr) => `  ${obj}${idx < arr.length - 1 ? ',' : ''}`), ']'];
    return lines.slice(0, 6);
  }

  const lines: string[] = [];
  if (draft.includeHeader) {
    lines.push(
      headerCols(draft.preset, shape)
        .map((c) => escapeCsvCell(c, draft.delimiter))
        .join(draft.delimiter),
    );
  }
  for (const row of normalized) {
    if (lines.length >= 6) break;
    let fields: string[];
    if (draft.preset === 'raw_tick' && shape === 'tick') {
      fields = [
        row.exchange,
        row.symbol,
        String(row.timeUs),
        row.dateIso,
        row.timeStr,
        formatNum(row.price, 8),
        formatNum(row.size, 4),
        row.side,
        String(row.sequence),
        String(row.flags),
      ];
    } else if (draft.preset === 'amibroker') {
      if (shape === 'daily') {
        fields = [
          row.symbol,
          formatDateCompact(row.dateIso),
          formatNum(row.open, 4),
          formatNum(row.high, 4),
          formatNum(row.low, 4),
          formatNum(row.close, 4),
          formatNum(row.volume, 0),
          formatNum(row.openInterest, 0),
        ];
      } else if (shape === 'intraday_bar') {
        fields = [
          row.symbol,
          formatDateCompact(row.dateIso),
          row.timeStr,
          formatNum(row.open, 4),
          formatNum(row.high, 4),
          formatNum(row.low, 4),
          formatNum(row.close, 4),
          formatNum(row.volume, 4),
          formatNum(row.openInterest, 4),
        ];
      } else {
        fields = [
          row.symbol,
          formatDateCompact(row.dateIso),
          row.timeStr,
          formatNum(row.price, 8),
          formatNum(row.size, 4),
        ];
      }
    } else if (draft.preset === 'ninjatrader') {
      if (shape === 'tick') {
        fields = [
          formatNinjaDateTime(row.dateIso, row.timeStr, true),
          formatNum(row.price, 8),
          formatNum(row.size, 4),
        ];
      } else {
        fields = [
          shape === 'daily'
            ? formatDateCompact(row.dateIso)
            : formatNinjaDateTime(row.dateIso, row.timeStr, false),
          formatNum(row.open, 4),
          formatNum(row.high, 4),
          formatNum(row.low, 4),
          formatNum(row.close, 4),
          formatNum(row.volume, shape === 'daily' ? 0 : 4),
        ];
      }
    } else if (shape === 'daily') {
      fields = [
        row.exchange,
        row.symbol,
        row.dateIso,
        formatNum(row.open, 4),
        formatNum(row.high, 4),
        formatNum(row.low, 4),
        formatNum(row.close, 4),
        row.prevClose == null ? '' : formatNum(row.prevClose, 4),
        formatNum(row.volume, 0),
        formatNum(row.openInterest, 0),
      ];
    } else if (shape === 'intraday_bar') {
      fields = [
        row.exchange,
        row.symbol,
        row.dateIso,
        row.timeStr,
        formatNum(row.open, 4),
        formatNum(row.high, 4),
        formatNum(row.low, 4),
        formatNum(row.close, 4),
        formatNum(row.volume, 4),
        formatNum(row.openInterest, 4),
        String(row.tradeCount),
        String(row.flags),
      ];
    } else {
      fields = [
        row.exchange,
        row.symbol,
        row.dateIso,
        row.timeStr,
        formatNum(row.price, 8),
        formatNum(row.size, 4),
        row.side,
        String(row.sequence),
        String(row.flags),
      ];
    }
    lines.push(fields.map((c) => escapeCsvCell(c, draft.delimiter)).join(draft.delimiter));
  }
  return lines.slice(0, 6);
}
