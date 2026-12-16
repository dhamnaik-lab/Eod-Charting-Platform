import { configDefaults, defineConfig } from 'vitest/config';
import { resolve } from 'path';

export default defineConfig({
  test: {
    environment: 'node',
    globalSetup: ['./scripts/vitest-theme-setup.mjs'],
    exclude: [
      ...configDefaults.exclude,
      '**/EOD Charting Platform Source Audit/**',
      '**/.worktrees/**',
      // Claude Code worktrees live under .claude/worktrees; a run from the project root
      // must not collect their copies of the tests (a run inside a worktree is unaffected,
      // because exclude patterns are matched relative to that worktree's root).
      '**/.claude/**',
      '**/backups/**',
      '**/dist/**',
      '**/release/**',
      '**/resources/release/**',
      '**/src-tauri-shell/target/**',
      '**/test-output/**',
      '**/tmp/**',
      // Frozen audit probes describe historical defects, not current acceptance.
      '**/docs/audits/**',
      '**/EOD DATABASE/**',
      '**/EOD Charting Platform/**',
      '**/EOD_Chart_*/**',
    ],
  },
  resolve: {
    alias: {
      '@': resolve(__dirname, 'src'),
    },
  },
});
