import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
const source = (path: string) => readFileSync(resolve(process.cwd(), path), 'utf8');

describe('Corporate Actions entry points', () => {
  it('delegates the one menu and palette entry to the capability-gated plugin', () => {
    const plugin = source('src/plugins/india-ca/plugin.ts');
    const palette = source('src/components/CommandPalette.tsx');
    const router = source('src/features/app/menuCommandRouter.ts');

    expect(plugin).toContain('menu:openCorporateAction');
    expect(plugin).toContain('registerCommandPaletteItems');
    expect(router).toContain('pluginHost.dispatchMenuCommand(command, payload)');
    expect(router).not.toContain('menu:openCorporateAction');
    expect(palette).not.toContain('Corporate Actions / Identity');
    expect(plugin).not.toContain('openCorporateActionMaintenance');
  });

  it('keeps the single native menu contribution in the backend plugin manifest', () => {
    const main = source('src-tauri-shell/src/main.rs');
    const manifest = source('crates/eod-plugin-india-ca/src/manifest.rs');

    expect(manifest).toContain('menu:openCorporateAction');
    expect(manifest).toContain('Corporate Actions / Identity');
    expect(main).not.toContain('menu:openCorporateAction');
    expect(main).not.toContain('Corporate Actions / Identity');
  });
});
