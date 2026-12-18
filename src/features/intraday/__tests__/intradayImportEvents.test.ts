import { describe, expect, it } from 'vitest';
import { notifyIntradayImported, onIntradayImported } from '@/features/intraday/intradayImportEvents';

describe('IEOD-01 I6 intraday import events', () => {
  it('tells every listener, and stops telling one that was removed', () => {
    let first = 0;
    let second = 0;
    const offFirst = onIntradayImported(() => {
      first += 1;
    });
    const offSecond = onIntradayImported(() => {
      second += 1;
    });
    notifyIntradayImported();
    offFirst();
    notifyIntradayImported();
    offSecond();
    notifyIntradayImported();
    expect([first, second]).toEqual([1, 2]);
  });

  it('still tells the others when one listener throws', () => {
    let heard = 0;
    const offBroken = onIntradayImported(() => {
      throw new Error('broken');
    });
    const offGood = onIntradayImported(() => {
      heard += 1;
    });
    expect(() => notifyIntradayImported()).not.toThrow();
    expect(heard).toBe(1);
    offBroken();
    offGood();
  });
});
