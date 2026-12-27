import { describe, expect, it, vi } from 'vitest';
import { onIntradayImported } from '@/features/intraday/intradayImportEvents';
import {
  dayFieldValue,
  liveFeedLines,
  liveFeedStateLabel,
  liveReplayInputFromForm,
  reloadChartsWhenLiveTicksAreSaved,
  savedWaitingTicksLines,
  waitingTicksText,
  type LiveReplayForm,
} from '@/features/intraday/liveFeed';
import type { LiveFeedStatus } from '@/platform';

// Scanner roadmap, phase 9: the live feed as the screens word it.

const STATUS: LiveFeedStatus = {
  version: 1, state: 'replaying', feedName: 'Replay of 20261001', symbolCount: 2, symbols: ['REPLAY:ABC', 'REPLAY:XYZ'],
  lastTradeTimeUs: 1_790_812_860_250_000, tradesReceived: 1_500, tradesLogged: 1_500, tradesJoined: 1_200,
  tradesStored: 1_200, tradesRecovered: 0, tradesRepeated: 0, tradesLate: 0, tradesRefused: 0, firstRefusal: null,
  gaps: 0, openGaps: 0, progressDone: 1_500, progressTotal: 4_000, saves: 1, saveNote: null, endNote: null, failed: false,
};

describe('the lines of a feed', () => {
  it('say what was sent, what is safe and what is saved', () => {
    expect(liveFeedLines(STATUS)).toEqual([
      'Replay of 20261001: REPLAY:ABC, REPLAY:XYZ',
      'Sent 1,500 of 4,000 ticks (37%).',
      'Last tick: 2026-10-01 00:01:00 UTC',
      '1,500 ticks in the live log, 1,200 of them saved to the day files and 300 waiting.',
      '1,200 saved ticks were new; 0 were stored before.',
    ]);
    expect(liveFeedStateLabel('stale')).toBe('Stale');
  });

  it('tell everything that went another way than planned', () => {
    const lines = liveFeedLines({
      ...STATUS, symbolCount: 23, tradesJoined: 1_500, tradesStored: 1_499, tradesRecovered: 1, tradesLate: 2, tradesRepeated: 1,
      tradesRefused: 3, firstRefusal: 'The feed sent a trade whose price is zero or negative.', gaps: 2,
      saveNote: 'Waiting for another import.', endNote: 'The feed was stopped.',
    });
    expect(lines[0]).toBe('Replay of 20261001: REPLAY:ABC, REPLAY:XYZ and 21 more symbols');
    expect(lines.slice(3)).toEqual([
      '1,500 ticks in the live log, 1,500 of them saved to the day files.',
      '1,499 saved ticks were new; 1 was stored before.',
      '1 tick from an earlier feed that was cut off was saved too.',
      '2 ticks came late and went to the right place.',
      '1 tick came twice and counted once.',
      '3 ticks could not be stored. The feed sent a trade whose price is zero or negative.',
      'The connection was lost 2 times. Ticks may be missing there.',
      'Waiting for another import.',
      'The feed was stopped.',
    ]);
    expect(liveFeedLines({ ...STATUS, gaps: 1, openGaps: 1 })).toContain('The connection is lost. Ticks may be missing until it is back.');
    // A failure is shown apart from the lines.
    expect(liveFeedLines({ ...STATUS, failed: true, endNote: 'Broken' })).not.toContain('Broken');
  });

  it('word the ticks that wait after the app was closed', () => {
    expect(waitingTicksText(1, 1_234_000)).toBe('1 live log (1.2 MB) waits. It is from an earlier feed, and the last ticks may not be saved yet. The next feed saves them too.');
    expect(waitingTicksText(2, 300)).toContain('2 live logs (1 KB) wait. They are from an earlier feed');
    expect(savedWaitingTicksLines({ version: 1, logsSaved: 2, tradesRead: 10, tradesStored: 8, damagedLogs: 1 })).toEqual([
      '10 waiting ticks read: 8 saved, 2 stored before.',
      '1 log is damaged. The ticks before the damage are saved, and the file is kept.',
    ]);
  });
});

describe('the replay form', () => {
  const FORM: LiveReplayForm = { exchange: ' nse ', symbolsText: 'abc, xyz  m&m', day: '2026-10-01', speed: 'full', saveAsExchange: 'REPLAY' };

  it('becomes a request', () => {
    expect(liveReplayInputFromForm(FORM)).toEqual({
      ok: true,
      input: { version: 1, exchange: 'nse', symbols: ['abc', 'xyz', 'm&m'], day: '20261001', speed: 'full', saveAsExchange: 'REPLAY' },
    });
  });

  it('says what is missing', () => {
    for (const part of [{ exchange: ' ' }, { symbolsText: ' , ' }, { day: '' }, { saveAsExchange: '' }]) {
      expect(liveReplayInputFromForm({ ...FORM, ...part }).ok).toBe(false);
    }
  });

  it('starts on the newest stored day', () => {
    expect(dayFieldValue('20261001')).toBe('2026-10-01');
    expect(dayFieldValue(null)).toBe('');
  });
});

describe('charts while a feed runs', () => {
  it('are read again once for each save, also with the window closed', () => {
    let send!: (status: LiveFeedStatus) => void;
    const stop = vi.fn();
    const read = vi.fn();
    const forget = onIntradayImported(read);
    expect(reloadChartsWhenLiveTicksAreSaved({ onLiveFeedStatus: (callback) => { send = callback; return stop; } })).toBe(stop);
    for (const saves of [0, 0, 1, 1, 1, 2]) send({ ...STATUS, saves });
    expect(read).toHaveBeenCalledTimes(2);
    // The next feed counts its own saves from zero.
    for (const saves of [0, 1]) send({ ...STATUS, saves });
    expect(read).toHaveBeenCalledTimes(3);
    forget();
  });

  it('charts keep their place, unless ticks of an earlier feed were saved too (UX-02)', () => {
    const heard: boolean[] = [];
    const forget = onIntradayImported(({ newestTicksOnly }) => { heard.push(newestTicksOnly); });
    let send: (status: LiveFeedStatus) => void = () => {};
    reloadChartsWhenLiveTicksAreSaved({ onLiveFeedStatus: (callback) => { send = callback; return () => {}; } });
    send({ ...STATUS, saves: 1 });
    send({ ...STATUS, saves: 2, tradesRecovered: 40 });
    send({ ...STATUS, saves: 3, tradesRecovered: 40 });
    // The next feed counts from zero.
    send({ ...STATUS, saves: 1, tradesRecovered: 0 });
    send({ ...STATUS, saves: 2, tradesRecovered: 40 });
    expect(heard).toEqual([true, false, true, true, false]);
    forget();
  });
});
