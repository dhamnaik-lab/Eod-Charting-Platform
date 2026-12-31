import { describe, expect, it } from 'vitest';
import {
  buildQuoteExportPreviewLines,
  buildQuoteExportRequest,
  defaultDelimiterForPreset,
  defaultIncludeHeaderForPreset,
  getAllowedResampleOptions,
  isAdjustedAllowedForStore,
  isPresetAllowed,
  parseSymbolListText,
  replaceFileExtension,
  validateQuoteExportDraft,
  type QuoteExportFormDraft,
} from '../quoteExportModel';

function makeDraft(overrides: Partial<QuoteExportFormDraft> = {}): QuoteExportFormDraft {
  return {
    format: 'csv',
    preset: 'generic',
    delimiter: ',',
    includeHeader: true,
    timezoneMode: 'UTC',
    customOffsetMinutes: 330,
    priceBasis: 'raw',
    resampleTimeframe: 'native',
    store: 'daily_raw',
    scope: 'current_symbol',
    exchange: 'NSE',
    symbol: 'TCS',
    symbolListText: '',
    fromDate: '',
    toDate: '',
    fileLayout: 'single_file',
    targetPath: 'C:\\exports\\tcs.csv',
    includeInactive: false,
    ...overrides,
  };
}

describe('quoteExportModel compatibility helpers', () => {
  it('enforces store compatibility for adjusted basis, resample, and presets', () => {
    expect(isAdjustedAllowedForStore('daily_raw')).toBe(true);
    expect(isAdjustedAllowedForStore('daily_adj')).toBe(true);
    expect(isAdjustedAllowedForStore('broker_daily')).toBe(false);
    expect(isAdjustedAllowedForStore('bars_1m')).toBe(false);
    expect(isAdjustedAllowedForStore('ticks')).toBe(false);

    expect(getAllowedResampleOptions('daily_raw')).toEqual(['native', '1d']);
    expect(getAllowedResampleOptions('bars_1m')).toEqual(['native', '1m', '5m', '15m', '1h', '1d']);
    expect(getAllowedResampleOptions('ticks')).toEqual(['native', '1m', '5m', '15m', '1h', '1d']);

    expect(isPresetAllowed('raw_tick', 'ticks', 'native')).toBe(true);
    expect(isPresetAllowed('raw_tick', 'ticks', '1m')).toBe(false);
    expect(isPresetAllowed('raw_tick', 'bars_1m', 'native')).toBe(false);
    expect(isPresetAllowed('amibroker', 'daily_raw', 'native')).toBe(true);

    expect(defaultDelimiterForPreset('ninjatrader')).toBe(';');
    expect(defaultDelimiterForPreset('amibroker')).toBe(',');
    expect(defaultIncludeHeaderForPreset('ninjatrader')).toBe(false);
    expect(defaultIncludeHeaderForPreset('generic')).toBe(true);
  });

  it('replaces known export file extensions cleanly', () => {
    expect(replaceFileExtension('C:\\out\\data.csv', 'jsonl')).toBe('C:\\out\\data.jsonl');
    expect(replaceFileExtension('C:\\out\\data.JSON', 'txt')).toBe('C:\\out\\data.txt');
    expect(replaceFileExtension('C:\\out\\folder', 'csv')).toBe('C:\\out\\folder');
  });

  it('parses and deduplicates symbol lists with fallback exchange', () => {
    const parsed = parseSymbolListText(
      'NSE:tcs\ninfy, nse:TCS\n\ncrypto:btcusd; ALL:SKIP',
      'NSE',
    );
    expect(parsed).toEqual([
      { exchange: 'NSE', symbol: 'TCS' },
      { exchange: 'NSE', symbol: 'INFY' },
      { exchange: 'CRYPTO', symbol: 'BTCUSD' },
    ]);
  });
});

describe('validateQuoteExportDraft', () => {
  it('accepts valid configurations and rejects invalid combinations', () => {
    expect(validateQuoteExportDraft(makeDraft(), 0).valid).toBe(true);

    const emptyPath = validateQuoteExportDraft(makeDraft({ targetPath: '   ' }), 0);
    expect(emptyPath.valid).toBe(false);

    const inverted = validateQuoteExportDraft(
      makeDraft({ fromDate: '2026-10-10', toDate: '2026-10-01' }),
      0,
    );
    expect(inverted.valid).toBe(false);

    const adjustedIntraday = validateQuoteExportDraft(
      makeDraft({ store: 'bars_1m', priceBasis: 'adjusted' }),
      0,
    );
    expect(adjustedIntraday.valid).toBe(false);

    const upsampleDaily = validateQuoteExportDraft(
      makeDraft({ store: 'daily_raw', resampleTimeframe: '1m' }),
      0,
    );
    expect(upsampleDaily.valid).toBe(false);

    const badRawTick = validateQuoteExportDraft(
      makeDraft({ store: 'ticks', preset: 'raw_tick', resampleTimeframe: '5m' }),
      0,
    );
    expect(badRawTick.valid).toBe(false);

    const emptySelected = validateQuoteExportDraft(
      makeDraft({ scope: 'selected_rows' }),
      0,
    );
    expect(emptySelected.valid).toBe(false);
  });
});

describe('buildQuoteExportRequest', () => {
  it('maps custom offset timezone, forces adjusted on daily_adj, and builds scopes', () => {
    const adjReq = buildQuoteExportRequest(
      makeDraft({
        store: 'daily_adj',
        priceBasis: 'raw',
        timezoneMode: 'OFFSET',
        customOffsetMinutes: 330,
        scope: 'symbol_list',
        symbolListText: 'NSE:TCS, NASDAQ:AAPL',
      }),
      'job-42',
      [],
    );
    expect(adjReq.jobId).toBe('job-42');
    expect(adjReq.priceBasis).toBe('adjusted');
    expect(adjReq.timezone).toEqual({ offsetMinutes: 330 });
    expect(adjReq.symbols).toEqual([
      { exchange: 'NSE', symbol: 'TCS' },
      { exchange: 'NASDAQ', symbol: 'AAPL' },
    ]);
    expect(adjReq.exchange).toBeNull();

    const exchReq = buildQuoteExportRequest(
      makeDraft({ scope: 'entire_exchange', exchange: 'all', includeInactive: true }),
      'job-43',
      [],
    );
    expect(exchReq.exchange).toBe('ALL');
    expect(exchReq.symbol).toBeNull();
    expect(exchReq.includeInactive).toBe(true);
  });
});

describe('buildQuoteExportPreviewLines', () => {
  it('renders Generic CSV, AmiBroker, NinjaTrader, RawTick, JSON, and JSONL within 6 lines', () => {
    const genericLines = buildQuoteExportPreviewLines(makeDraft(), [], 0);
    expect(genericLines[0]).toBe(
      'Exchange,Symbol,Date,Open,High,Low,Close,PrevClose,Volume,OpenInterest',
    );
    expect(genericLines[1]).toContain('NSE,TCS,2025-10-01');
    expect(genericLines.length).toBeLessThanOrEqual(6);

    const amiLines = buildQuoteExportPreviewLines(
      makeDraft({ preset: 'amibroker' }),
      [],
      0,
    );
    expect(amiLines[0]).toBe('Ticker,Date_YMD,Open,High,Low,Close,Volume,OpenInt');
    expect(amiLines[1]).toContain('TCS,20251001,');

    const ntLines = buildQuoteExportPreviewLines(
      makeDraft({
        store: 'ticks',
        format: 'txt',
        preset: 'ninjatrader',
        delimiter: ';',
        includeHeader: false,
      }),
      [],
      0,
    );
    expect(ntLines[0]).toMatch(/^20251001 000010 0000000;100\.25;5$/);

    const rawTickLines = buildQuoteExportPreviewLines(
      makeDraft({
        store: 'ticks',
        format: 'txt',
        preset: 'raw_tick',
        timezoneMode: 'OFFSET',
        customOffsetMinutes: 330,
      }),
      [],
      0,
    );
    expect(rawTickLines[0]).toBe(
      'Exchange,Symbol,TimestampUs,Date,Time,Price,Size,Side,Sequence,Flags',
    );
    expect(rawTickLines[1]).toContain('05:30:10');

    const jsonLines = buildQuoteExportPreviewLines(makeDraft({ format: 'json' }), [], 0);
    expect(jsonLines[0]).toBe('[');
    expect(jsonLines[jsonLines.length - 1]).toBe(']');
    expect(jsonLines.length).toBeLessThanOrEqual(6);

    const jsonlLines = buildQuoteExportPreviewLines(makeDraft({ format: 'jsonl' }), [], 0);
    expect(() => JSON.parse(jsonlLines[0]!)).not.toThrow();
    expect(jsonlLines.length).toBeLessThanOrEqual(6);
  });
});
