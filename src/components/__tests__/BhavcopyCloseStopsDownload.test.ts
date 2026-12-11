import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// Bound A / A2: closing the Download Bhavcopy window must stop a running download
// through the existing cancel command, the same call the Request Stop button makes.
describe('Bhavcopy window close', () => {
  const source = readFileSync('src/plugins/india-bhavcopy/components/BhavcopyDownloadWindow.tsx', 'utf8');
  const start = source.indexOf('const handleClose = () => {');
  const body = source.slice(start, start + 900);

  it('finds the close handler', () => {
    expect(start).toBeGreaterThan(-1);
  });

  it('asks the store to stop only while a batch is active', () => {
    expect(body).toContain('if (api && useBhavcopyStore.getState().activeBatch)');
    expect(body).toContain('requestBatchStop(api.cancelBhavcopyBatch)');
  });

  it('requests the stop before the window is closed', () => {
    const stopAt = body.indexOf('requestBatchStop(api.cancelBhavcopyBatch)');
    const closeAt = body.indexOf('closeWindowStore(BHAVCOPY_WINDOW_ID)');
    expect(stopAt).toBeGreaterThan(-1);
    expect(closeAt).toBeGreaterThan(stopAt);
  });

  it('uses the same cancel command as the Request Stop button', () => {
    const matches = source.match(/requestBatchStop\(api\.cancelBhavcopyBatch\)/g) ?? [];
    expect(matches.length).toBeGreaterThanOrEqual(2);
  });
});
