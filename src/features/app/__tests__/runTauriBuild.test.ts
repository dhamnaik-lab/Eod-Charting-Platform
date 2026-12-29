import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

// Bound A / A3: a Tauri build may rewrite src-tauri-shell/Cargo.toml with LF line
// endings. The build wrapper puts the original bytes back when only the line
// endings changed, and never hides a real content change.
const load = createRequire(resolve(process.cwd(), 'package.json'));
const { bytesToRestore, shellQuote } = load('./scripts/run-tauri-build.cjs') as {
  bytesToRestore: (before: Buffer, after: Buffer) => Buffer | null;
  shellQuote: (value: string) => string;
};

describe('Tauri build wrapper', () => {
  const crlf = Buffer.from('[package]\r\nname = "eod"\r\nversion = "1.0.0"\r\n');

  it('restores CRLF when the build changed only the line endings', () => {
    const lf = Buffer.from('[package]\nname = "eod"\nversion = "1.0.0"\n');
    const restored = bytesToRestore(crlf, lf);
    expect(restored).not.toBeNull();
    expect(restored?.equals(crlf)).toBe(true);
  });

  it('does nothing when the file is byte-identical', () => {
    expect(bytesToRestore(crlf, Buffer.from(crlf))).toBeNull();
  });

  it('does nothing when the text itself changed', () => {
    const changed = Buffer.from('[package]\nname = "eod"\nversion = "1.0.1"\n');
    expect(bytesToRestore(crlf, changed)).toBeNull();
  });

  it('keeps an LF file as it was', () => {
    const lf = Buffer.from('[package]\nname = "eod"\n');
    const rewritten = Buffer.from('[package]\r\nname = "eod"\r\n');
    expect(bytesToRestore(lf, rewritten)?.equals(lf)).toBe(true);
  });

  it('quotes a launcher path that contains a space for the Windows shell', () => {
    expect(shellQuote('E:\\TA Projects\\EOD Charting Platform\\node_modules\\.bin\\tauri.cmd')).toBe(
      '"E:\\TA Projects\\EOD Charting Platform\\node_modules\\.bin\\tauri.cmd"',
    );
    expect(shellQuote('--config')).toBe('--config');
    expect(shellQuote('tauri.conf.json')).toBe('tauri.conf.json');
  });

  it('is wired into the npm build script', () => {
    const pkg = JSON.parse(readFileSync(resolve(process.cwd(), 'package.json'), 'utf8')) as {
      scripts: Record<string, string>;
    };
    expect(pkg.scripts['tauri:build']).toBe('node scripts/run-tauri-build.cjs --config tauri.conf.json');
    expect(pkg.scripts['tauri:portable:win']).toContain('Invoke-TickAnvil-PortableBuildAndClean.ps1');
    const cleanScript = readFileSync(
      resolve(process.cwd(), 'scripts', 'Invoke-TickAnvil-PortableBuildAndClean.ps1'),
      'utf8',
    );
    expect(cleanScript).toContain('npm.cmd run tauri:build');
    expect(pkg.scripts['tauri:portable:win:keep']).toContain('npm run tauri:build');
  });
});
