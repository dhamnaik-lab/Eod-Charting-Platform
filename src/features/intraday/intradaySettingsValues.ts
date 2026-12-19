// The Intraday settings between the bridge and the app (IEOD-01, phase I6).
//
// The bridge and the store carry the settings as plain text
// (`IntradaySettingsValues`). The rules of phase I2 work on
// `IntradaySettings`. This module turns one into the other, and checks what
// the dialog is about to save with the same rules the backend uses.

import type { IntradaySettingsValues } from '@/platform';
import {
  formatSessionMinute,
  formatUtcOffset,
  neutralIntradaySettings,
  parseSessionMinute,
  parseUtcOffset,
  validateIntradaySettings,
  type IntradaySettings,
} from '@/features/intraday/intradaySettings';

export function intradaySettingsToValues(settings: IntradaySettings): IntradaySettingsValues {
  return {
    filtering: settings.filtering,
    filterWeekends: settings.filterWeekends,
    daySessionStart: formatSessionMinute(settings.daySession.startMinute),
    daySessionEnd: formatSessionMinute(settings.daySession.endMinute),
    nightSessionStart: formatSessionMinute(settings.nightSession.startMinute),
    nightSessionEnd: formatSessionMinute(settings.nightSession.endMinute),
    dailyBarsUse: settings.dailyBarsUse,
    firstDayOfWeek: settings.firstDayOfWeek,
    marketTimeZone: formatUtcOffset(settings.marketUtcOffsetMinutes),
    dailyChartsRead: settings.dailyChartsRead,
    barTimeShows: settings.barTimeShows,
  };
}

export type IntradaySettingsCheck =
  | { ok: true; settings: IntradaySettings }
  | { ok: false; message: string };

/** The settings a form or a bridge answer holds, checked by every rule of section 5.2. */
export function checkIntradaySettingsValues(values: IntradaySettingsValues): IntradaySettingsCheck {
  const session = (label: string, text: string): number | string => {
    const minute = parseSessionMinute(typeof text === 'string' ? text.trim() : '');
    return minute === null ? `${label} must be a time as HH:MM, such as 09:00.` : minute;
  };
  const dayStart = session('The day session start', values.daySessionStart);
  if (typeof dayStart === 'string') return { ok: false, message: dayStart };
  const dayEnd = session('The day session end', values.daySessionEnd);
  if (typeof dayEnd === 'string') return { ok: false, message: dayEnd };
  const nightStart = session('The night session start', values.nightSessionStart);
  if (typeof nightStart === 'string') return { ok: false, message: nightStart };
  const nightEnd = session('The night session end', values.nightSessionEnd);
  if (typeof nightEnd === 'string') return { ok: false, message: nightEnd };
  const offset = parseUtcOffset(typeof values.marketTimeZone === 'string' ? values.marketTimeZone.trim() : '');
  if (offset === null) {
    return {
      ok: false,
      message: 'The market time zone must be an offset from UTC in steps of 15 minutes, such as +05:30 or -05:00.',
    };
  }
  const settings: IntradaySettings = {
    filtering: values.filtering,
    filterWeekends: values.filterWeekends,
    daySession: { startMinute: dayStart, endMinute: dayEnd },
    nightSession: { startMinute: nightStart, endMinute: nightEnd },
    dailyBarsUse: values.dailyBarsUse,
    firstDayOfWeek: values.firstDayOfWeek,
    marketUtcOffsetMinutes: offset,
    dailyChartsRead: values.dailyChartsRead,
    barTimeShows: values.barTimeShows,
  };
  const problem = validateIntradaySettings(settings);
  return problem ? { ok: false, message: problem } : { ok: true, settings };
}

/** The settings of a bridge answer; the neutral settings when the answer cannot be used. */
export function intradaySettingsFromValues(values: IntradaySettingsValues | null | undefined): IntradaySettings {
  if (values) {
    const checked = checkIntradaySettingsValues(values);
    if (checked.ok) return checked.settings;
  }
  return neutralIntradaySettings(0);
}
