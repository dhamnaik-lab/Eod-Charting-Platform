import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { IntradaySettingsValues } from '@/platform';
import {
  INTRADAY_SETTINGS_WINDOW_ID,
  IntradaySettingsDialog,
  IntradaySettingsFields,
} from '../IntradaySettingsDialog';

// IEOD-01 I6: what the Intraday settings dialog offers, and how it is reached.

vi.mock('@/platform', () => ({ getDesktopApi: () => null }));
vi.mock('@/store/uiStore', () => ({ useUiStore: (select: (state: unknown) => unknown) => select({
  intradaySettingsDialog: { open: true, openRequestCount: 1 },
  closeIntradaySettingsDialog: vi.fn(),
}) }));
vi.mock('@/store/windowStore', () => ({ useWindowStore: (select: (state: unknown) => unknown) => select({
  registerWindow: vi.fn(), openWindow: vi.fn(), focusWindow: vi.fn(), closeWindow: vi.fn(),
}) }));
vi.mock('@/components/FloatingWindow', () => ({ FloatingWindow: ({ children }: { children: ReactNode }) => children }));
// The dialog opens its stored-data section on the symbol of the chart.
vi.mock('@/store/chartStore', () => ({
  useChartStore: Object.assign(
    (select: (state: unknown) => unknown) => select({ chartTabs: [], activeChartTabId: null }),
    { getState: () => ({ reloadIntradayCharts: vi.fn() }) },
  ),
  getActiveChartTab: () => ({ instrument: { symbol: 'BTCUSD', exchange: 'CRYPTO' } }),
}));

const source = (path: string) => readFileSync(resolve(process.cwd(), path), 'utf8');

const NEUTRAL: IntradaySettingsValues = {
  filtering: 'show24Hours', filterWeekends: false,
  daySessionStart: '00:00', daySessionEnd: '00:00', nightSessionStart: '00:00', nightSessionEnd: '00:00',
  dailyBarsUse: 'exchangeTime', firstDayOfWeek: 'monday', marketTimeZone: '+00:00',
  dailyChartsRead: 'dailyFileWhenPresent', barTimeShows: 'start',
};

function fields(values: IntradaySettingsValues, clockKind: 'pcLocal' | 'offset' = 'pcLocal', hasBroker = false) {
  return renderToStaticMarkup(createElement(IntradaySettingsFields, {
    values, disabled: false, onChange: () => {},
    clockForm: { kind: clockKind, offsetText: clockKind === 'offset' ? '+09:00' : '' },
    clockDisabled: false, hasBroker, onClockChange: () => {}, pcUtcOffsetMinutes: 330,
  }));
}

describe('the Intraday settings dialog', () => {
  const shell = renderToStaticMarkup(createElement(IntradaySettingsDialog));

  it('says what the settings do, and is for the database unless an exchange name is chosen', () => {
    expect(shell).toContain('These settings decide how intraday bars are read and shown. No market is built in.');
    expect(shell).toContain('Stored ticks and bars are always kept in UTC and no setting changes them.');
    expect(shell).toContain('<option value="database" selected="">This database</option>');
    expect(shell).toContain('<option value="exchange">One exchange name...</option>');
    expect(shell).not.toContain('Exchange name</span>');
  });

  it('ends with the spike filter and the stored data of the chart symbol, each with its own buttons', () => {
    expect(shell.indexOf('>Save</button>')).toBeLessThan(shell.indexOf('Bad ticks (spike filter)'));
    expect(shell.indexOf('Bad ticks (spike filter)')).toBeLessThan(shell.indexOf('Stored intraday data of a symbol'));
    expect(shell).toContain('>Save and rebuild bars</button>');
    expect(shell).toMatch(/aria-label="Exchange name of the symbol"[^>]*value="CRYPTO"/);
    expect(shell).toMatch(/aria-label="Symbol"[^>]*value="BTCUSD"/);
    // Nothing is deleted from here before what is stored has been shown and the symbol typed.
    expect(shell).not.toContain('Delete intraday data of');
  });

  it('lets every column and field shrink with the window, so no sideways scroll bar is needed', () => {
    // A plain `1fr` column never becomes narrower than the field in it. Two session columns with
    // two time fields each then grow past the dialog, which the owner saw as a sideways scroll bar.
    for (const markup of [shell, fields(NEUTRAL)]) {
      const templates = markup.match(/grid-template-columns:[^;"]*/g) ?? [];
      expect(templates.length).toBeGreaterThan(0);
      for (const template of templates) {
        expect(template.replace(/minmax\(0, ?1fr\)/g, '')).not.toContain('1fr');
      }
    }
    expect(fields(NEUTRAL)).toMatch(/<input type="time"[^>]*style="[^"]*min-width:0/);
    expect(shell).toMatch(/aria-label="Symbol"[^>]*style="[^"]*min-width:0/);
  });

  it('cannot save outside the desktop app or before the settings are read', () => {
    expect(shell).toContain('The settings need the desktop app.');
    expect(shell).toMatch(/<button type="button"[^>]*disabled=""[^>]*>Save<\/button>/);
    expect(shell).not.toContain('Market time zone');
  });

  it('shows every setting of the design with its neutral default', () => {
    const html = fields(NEUTRAL);
    for (const label of [
      'Market time zone', 'First day of week', 'Day session', 'Night session', 'Filtering', 'Filter weekends',
      'Daily bars use', 'Daily charts read', 'Bar time shows', 'Chart clock',
    ]) {
      expect(html).toContain(`<span>${label}</span>`);
    }
    expect(html).toContain('<option value="+00:00" selected="">UTC</option>');
    expect(html).toContain('<option value="monday" selected="">Monday</option>');
    expect(html).toContain('<option value="show24Hours" selected="">Show 24 hours</option>');
    expect(html).toContain('<option value="dailyFileWhenPresent" selected="">The daily file when the symbol has one</option>');
    expect(html).toContain('<option value="start" selected="">The start of the bar</option>');
    expect(html).toMatch(/<input type="checkbox"(?![^>]*checked)[^>]*\/><span>Filter weekends<\/span>/);
    expect(html.match(/<input type="time"[^>]*value="00:00"/g)).toHaveLength(4);
    for (const name of ['Day session start', 'Day session end', 'Night session start', 'Night session end']) {
      expect(html).toContain(`aria-label="${name}"`);
    }
    expect(html).toContain('00:00 to 00:00 means the session is not set. A night session may run through midnight.');
  });

  it('offers the four filters, the three kinds of daily bars and both bar times', () => {
    const html = fields(NEUTRAL);
    for (const text of [
      'Show day session only', 'Show night session only', 'Show day and night session only',
      'Exchange time: midnight to midnight on the market&#x27;s clock',
      'Local time: midnight to midnight on this PC&#x27;s clock',
      'Day and night session times', 'Always bars built from intraday data', 'The end of the bar',
    ]) {
      expect(html).toContain(`>${text}</option>`);
    }
    for (const day of ['Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']) {
      expect(html).toContain(`>${day}</option>`);
    }
  });

  it('shows saved settings as they are stored', () => {
    const html = fields({
      ...NEUTRAL, filtering: 'dayAndNightSessions', filterWeekends: true, daySessionStart: '09:00',
      daySessionEnd: '17:00', nightSessionStart: '18:00', nightSessionEnd: '02:30', dailyBarsUse: 'sessionTimes',
      firstDayOfWeek: 'sunday', marketTimeZone: '-05:00', dailyChartsRead: 'alwaysIntraday', barTimeShows: 'end',
    });
    expect(html).toContain('<option value="-05:00" selected="">UTC-05:00</option>');
    expect(html).toContain('<option value="sunday" selected="">Sunday</option>');
    expect(html).toContain('<option value="dayAndNightSessions" selected="">');
    expect(html).toContain('<option value="sessionTimes" selected="">');
    expect(html).toContain('<option value="alwaysIntraday" selected="">');
    expect(html).toContain('<option value="end" selected="">');
    expect(html).toMatch(/<input type="checkbox"[^>]*checked=""[^>]*\/><span>Filter weekends<\/span>/);
    expect(html).toMatch(/aria-label="Night session end"[^>]*value="02:30"|value="02:30"[^>]*aria-label="Night session end"/);
  });

  it('keeps the chart clock with this app, on the PC clock unless another is chosen', () => {
    const html = fields(NEUTRAL);
    expect(html).toContain('<option value="pcLocal" selected="">This PC&#x27;s local time (UTC+05:30 now)</option>');
    expect(html).toContain('<option value="market">The market&#x27;s clock (UTC)</option>');
    expect(html).toContain('<option value="utc">UTC</option>');
    expect(html).toContain('It is kept with this app on this PC,');
    expect(html).not.toContain('Offset from UTC');
    const typed = fields(NEUTRAL, 'offset');
    expect(typed).toContain('<span>Offset from UTC</span>');
    expect(typed).toMatch(/<input type="text"[^>]*value="\+09:00"/);
  });

  it('has no second clock for a database with a broker', () => {
    const html = fields(NEUTRAL, 'pcLocal', true);
    expect(html).not.toContain('Chart clock');
    expect(html).toContain('<span>Market time zone</span>');
    expect(html).toContain('Which live prices are saved is set in Database &gt; Database Settings.');
  });

  it('builds no market in', () => {
    const text = `${shell}${fields(NEUTRAL)}`;
    expect(text).not.toMatch(/\b(NSE|BSE|NASDAQ|NYSE|CME|MCX|IST)\b/);
    // No session hours are filled in for any market.
    expect(text.match(/<input type="time"[^>]*>/g)?.every((input) => input.includes('value="00:00"'))).toBe(true);
  });

  it('is opened from the File menu, the command palette, the time frame menu and its own window', () => {
    expect(INTRADAY_SETTINGS_WINDOW_ID).toBe('intraday-settings');
    expect(source('src/features/app/menuCommandRouter.ts'))
      .toContain("command === 'menu:openIntradaySettings') ui.openIntradaySettingsDialog();");
    expect(source('src/components/CommandPalette.tsx')).toContain("name: 'Intraday Settings...'");
    expect(source('src/components/ChartTimeFrameMenu.tsx')).toContain('Intraday settings...');
    expect(source('src/components/ChartHeader.tsx')).toContain('openIntradaySettingsDialog()');
    expect(source('src/RootApp.tsx')).toContain('<LazyToolBoundary name="Intraday settings">');
    const menu = source('src-tauri-shell/src/main.rs');
    expect(menu).toContain('"menu:openIntradaySettings"');
    expect(menu).toContain('"Intraday Settings"');
  });
});
