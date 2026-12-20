import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { formatTimeForExchange } from '@/plugins/exchangeProfiles';

const source = readFileSync(resolve(process.cwd(), 'src/components/StatusBar.tsx'), 'utf8');

describe('Status bar exchange clock contract', () => {
  it('delegates clock formatting to ExchangeProfile policy with generic null default', () => {
    expect(source).toContain("import { formatTimeForExchange } from '@/plugins/exchangeProfiles';");
    expect(source).toContain('formatTimeForExchange(clock, exchange ?? null)');
    expect(source).not.toContain("exchange ?? 'NSE'");
    expect(source).toContain('{timeText}');
    expect(source).toContain('{timezoneLabel}');
  });

  it('preserves the existing one-second update and other status fields', () => {
    expect(source).toContain('window.setInterval(() => setClock(new Date()), 1000)');
    expect(source).toContain('window.clearInterval(timer)');
    expect(source).toContain('countVisibleBars(activeTab.viewport, activeTab.displayBars.length)');
    expect(source).toContain('{visibleBarCount}');
    expect(source).toContain("snapshot?.dbStats?.dateFrom ?? '-'");
  });

  it('uses India local civil time (IST / Asia/Kolkata) for NSE/BSE/MCX and UTC fallback for null/generic venues', () => {
    const reference = new Date('2026-11-04T15:30:00.000Z');
    expect(formatTimeForExchange(reference, 'NSE')).toEqual({
      timeText: '21:00:00',
      timezoneLabel: 'IST',
    });
    expect(formatTimeForExchange(reference, 'BSE')).toEqual({
      timeText: '21:00:00',
      timezoneLabel: 'IST',
    });
    expect(formatTimeForExchange(reference, 'MCX')).toEqual({
      timeText: '21:00:00',
      timezoneLabel: 'IST',
    });
    expect(formatTimeForExchange(reference, null)).toEqual({
      timeText: '15:30:00',
      timezoneLabel: 'UTC',
    });
    expect(formatTimeForExchange(reference, undefined)).toEqual({
      timeText: '15:30:00',
      timezoneLabel: 'UTC',
    });
    expect(formatTimeForExchange(reference, 'NASDAQ')).toEqual({
      timeText: '15:30:00',
      timezoneLabel: 'UTC',
    });
  });
});
