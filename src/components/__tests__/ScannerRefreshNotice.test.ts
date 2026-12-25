import { describe, expect, it } from 'vitest';
import { describeRunningRefresh } from '@/components/ScannerRefreshNotice';

describe('Scanner notice during the refresh of the adjusted prices', () => {
  it('shows the count while it runs and nothing before or after', () => {
    const event = { processed: 4120, total: 28521, message: '' };
    expect(describeRunningRefresh({ ...event, state: 'running' })).toBe(
      'Adjusted prices are being refreshed (4,120 of 28,521). You can scan now: prices that are not refreshed yet are calculated from the raw files.',
    );
    expect(describeRunningRefresh({ ...event, state: 'running', total: 0 })).toMatch(/^Adjusted prices are being refreshed\. You can scan now/);
    for (const refresh of [null, { ...event, state: 'complete' as const }, { ...event, state: 'failed' as const }]) {
      expect(describeRunningRefresh(refresh)).toBe('');
    }
  });
});
