import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

// Smooth UI Phase 2 B1/B2: toast actions and empty-state buttons reuse existing command ids only.

const read = (relativePath: string) => readFileSync(resolve(process.cwd(), relativePath), 'utf8');

describe('app command dispatch (B1/B2)', () => {
  const dispatchSource = read('src/features/app/appCommandDispatch.ts');

  it('maps empty-state buttons to existing command ids', () => {
    expect(dispatchSource).toContain("runBhavcopyUpdate: 'menu:openBhavcopyWindow'");
    expect(dispatchSource).toContain("importData: 'menu:importData'");
    expect(dispatchSource).toContain("openCorporateActions: 'menu:openCorporateAction'");
    expect(read('src/features/app/menuCommandRouter.ts')).toContain("command === 'menu:importData'");
    expect(read('src/plugins/india-bhavcopy/plugin.ts')).toContain("commandEvent: 'menu:openBhavcopyWindow'");
    expect(read('src/plugins/india-ca/plugin.ts')).toContain("commandEvent: 'menu:openCorporateAction'");
  });

  it('routes through the shared menu command router and the existing symbol search', () => {
    expect(dispatchSource).toContain('dispatchMenuCommand(command, payload, {');
    expect(dispatchSource).toContain("setCommandPaletteOpen(true, 'symbol')");
    expect(dispatchSource).not.toMatch(/invoke\(|desktopApi|@\/platform\//);
  });
});
