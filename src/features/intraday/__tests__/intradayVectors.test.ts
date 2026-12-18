import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  parseSessionMinute,
  parseUtcOffset,
  SESSION_NOT_SET,
  validateIntradaySettings,
  type DailyBarsUse,
  type IntradaySettings,
  type SessionFilter,
  type SessionHours,
  type Weekday,
} from '@/features/intraday/intradaySettings';
import { intradayBarBoundsUs, isVisible, tradingDay } from '@/features/intraday/intradayTime';
import {
  formatTimeFrame,
  legacyTimeFrameLetter,
  normalizeTimeFrame,
  parseTimeFrame,
} from '@/features/intraday/timeFrame';

// The hand-checked cases shared with the Rust tests of
// src-tauri-shell/src/database/intraday_time.rs (shared_vectors_hold).
const VECTORS_PATH = 'src-tauri-shell/src/database/intraday_time_vectors.txt';
const vectors = readFileSync(resolve(process.cwd(), VECTORS_PATH), 'utf8');

const FILTERS: Record<string, SessionFilter> = {
  '24h': 'show24Hours',
  day: 'daySessionOnly',
  night: 'nightSessionOnly',
  'day+night': 'dayAndNightSessions',
};
const DAILY: Record<string, DailyBarsUse> = {
  exchange: 'exchangeTime',
  local: 'localTime',
  sessions: 'sessionTimes',
};
const WEEK: Record<string, Weekday> = {
  mon: 'monday',
  tue: 'tuesday',
  wed: 'wednesday',
  thu: 'thursday',
  fri: 'friday',
  sat: 'saturday',
  sun: 'sunday',
};

const TIME_TEXT =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,6}))?([+-])(\d{2}):(\d{2})$/;

/** Reads `YYYY-MM-DDTHH:MM:SS[.ffffff]+HH:MM` into UTC microseconds, by way of `Date.UTC`. */
function time(text: string): number {
  const match = TIME_TEXT.exec(text);
  if (!match) throw new Error(`bad time ${text}`);
  const [, year, month, day, hour, minute, second, fraction = '', sign, offsetHours, offsetMinutes] = match;
  const wallMs = Date.UTC(
    Number(year),
    Number(month) - 1,
    Number(day),
    Number(hour),
    Number(minute),
    Number(second),
  );
  const offset = (sign === '-' ? -1 : 1) * (Number(offsetHours) * 60 + Number(offsetMinutes));
  return wallMs * 1_000 + Number(fraction.padEnd(6, '0')) - offset * 60_000_000;
}

function session(text: string): SessionHours | null {
  if (text === '-') return SESSION_NOT_SET;
  const [start, end, ...rest] = text.split('-');
  const startMinute = parseSessionMinute(start ?? '');
  const endMinute = parseSessionMinute(end ?? '');
  if (rest.length > 0 || startMinute === null || endMinute === null) return null;
  return { startMinute, endMinute };
}

/** Reads the fields of a `SET` or `SETBAD` line after its name; `null` when they are not valid. */
function settingsFromFields(fields: string[], at: string): IntradaySettings | null {
  expect(fields, at).toHaveLength(7);
  const filtering = FILTERS[fields[0]];
  const dailyBarsUse = DAILY[fields[4]];
  const firstDayOfWeek = WEEK[fields[5]];
  if (!filtering || !dailyBarsUse || !firstDayOfWeek || !['on', 'off'].includes(fields[1])) {
    throw new Error(`${at}: unknown choice`);
  }
  const daySession = session(fields[2]);
  const nightSession = session(fields[3]);
  const marketUtcOffsetMinutes = parseUtcOffset(fields[6]);
  if (!daySession || !nightSession || marketUtcOffsetMinutes === null) return null;
  const settings: IntradaySettings = {
    filtering,
    filterWeekends: fields[1] === 'on',
    daySession,
    nightSession,
    dailyBarsUse,
    firstDayOfWeek,
    marketUtcOffsetMinutes,
    dailyChartsRead: 'dailyFileWhenPresent',
    barTimeShows: 'start',
  };
  return validateIntradaySettings(settings) === null ? settings : null;
}

describe('intraday rules against the shared hand-checked cases', () => {
  it('holds every line of intraday_time_vectors.txt', () => {
    const named = new Map<string, IntradaySettings>();
    const counts = { SET: 0, SETBAD: 0, TF: 0, TFERR: 0, DAY: 0, VIS: 0, BAR: 0 };
    const lookup = (name: string, at: string): IntradaySettings => {
      const settings = named.get(name);
      if (!settings) throw new Error(`${at}: unknown settings`);
      return settings;
    };
    const pcOffset = (text: string, at: string): number => {
      const minutes = parseUtcOffset(text);
      if (minutes === null) throw new Error(`${at}: bad PC zone`);
      return minutes;
    };
    const frame = (text: string, at: string) => {
      const parsed = parseTimeFrame(text);
      if (!parsed) throw new Error(`${at}: time frame refused`);
      return parsed;
    };

    vectors.split('\n').forEach((raw, index) => {
      const line = raw.trim();
      if (line === '' || line.startsWith('#')) return;
      const at = `line ${index + 1}: ${line}`;
      const space = line.indexOf(' ');
      const kind = space < 0 ? line : line.slice(0, space);
      const rest = space < 0 ? '' : line.slice(space + 1);
      const fields = rest.split('|').map((field) => field.trim());
      switch (kind) {
        case 'SET': {
          const settings = settingsFromFields(fields.slice(1), at);
          expect(settings, at).not.toBeNull();
          named.set(fields[0], settings as IntradaySettings);
          counts.SET += 1;
          break;
        }
        case 'SETBAD':
          expect(settingsFromFields(fields.slice(1), at), at).toBeNull();
          counts.SETBAD += 1;
          break;
        case 'TF': {
          expect(fields, at).toHaveLength(5);
          const parsed = frame(fields[0], at);
          expect(`${parsed.count} ${parsed.unit}`, at).toBe(fields[1]);
          expect(formatTimeFrame(parsed), at).toBe(fields[2]);
          const normalized = normalizeTimeFrame(parsed);
          expect(formatTimeFrame(normalized), at).toBe(fields[3]);
          expect(legacyTimeFrameLetter(normalized) ?? '-', at).toBe(fields[4]);
          expect(parseTimeFrame(formatTimeFrame(parsed)), at).toEqual(parsed);
          counts.TF += 1;
          break;
        }
        case 'TFERR':
          expect(parseTimeFrame(rest.trim()), at).toBeNull();
          counts.TFERR += 1;
          break;
        case 'DAY': {
          expect(fields, at).toHaveLength(6);
          const day = tradingDay(lookup(fields[0], at), pcOffset(fields[1], at), time(fields[2]));
          expect(day.startUs, at).toBe(time(fields[3]));
          expect(day.endUs, at).toBe(time(fields[4]));
          const pad = (value: number): string => String(value).padStart(2, '0');
          expect(`${day.year}-${pad(day.month)}-${pad(day.day)}`, at).toBe(fields[5]);
          counts.DAY += 1;
          break;
        }
        case 'VIS': {
          expect(fields, at).toHaveLength(3);
          expect(['shown', 'hidden'], at).toContain(fields[2]);
          expect(isVisible(lookup(fields[0], at), time(fields[1])), at).toBe(fields[2] === 'shown');
          counts.VIS += 1;
          break;
        }
        case 'BAR': {
          expect(fields, at).toHaveLength(6);
          const bar = intradayBarBoundsUs(
            lookup(fields[0], at),
            pcOffset(fields[1], at),
            frame(fields[2], at),
            time(fields[3]),
          );
          expect(bar, at).toEqual({ startUs: time(fields[4]), endUs: time(fields[5]) });
          counts.BAR += 1;
          break;
        }
        default:
          throw new Error(`${at}: unknown kind`);
      }
    });

    // The file must not shrink unnoticed; the Rust test holds the same counts.
    expect(counts).toEqual({ SET: 12, SETBAD: 17, TF: 34, TFERR: 38, DAY: 16, VIS: 50, BAR: 51 });
  });
});
