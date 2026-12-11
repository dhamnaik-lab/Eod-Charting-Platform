import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// AUD-C-06 follow-up: a refused settings save (bad URL override) must be shown,
// not dropped by a fire-and-forget call.
describe('Bhavcopy settings save errors', () => {
  const source = readFileSync('src/plugins/india-bhavcopy/components/BhavcopyDownloadWindow.tsx', 'utf8');

  it('shows a refused settings save as an error toast', () => {
    const start = source.indexOf('const saveSettings = (settings: BhavcopySettings) => {');
    expect(start).toBeGreaterThan(-1);
    const body = source.slice(start, start + 700);
    expect(body).toContain('api.saveBhavcopySettings(settings).catch(');
    expect(body).toContain("'error',");
    expect(body).toContain('Bhavcopy settings were not saved');
  });
});
