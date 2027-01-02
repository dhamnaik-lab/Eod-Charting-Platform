// Builds the Rust indicator formulas for the chart window and puts the file where the charts load it.
// Usage: npm run indicators:wasm   (needs: rustup target add wasm32-unknown-unknown)
//
// The built file is committed, so that nobody needs this target to run, test or build the app.
// Only a change of crates/eod-indicators or crates/eod-indicators-wasm needs this script.
// With a path as argument the file goes there instead, and the committed one stays as it is.
import { spawnSync } from 'node:child_process';
import { copyFileSync, statSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const target = 'wasm32-unknown-unknown';
const result = spawnSync(
  'cargo',
  ['build', '--release', '--target', target, '--manifest-path', 'crates/eod-indicators-wasm/Cargo.toml'],
  {
    cwd: root,
    stdio: 'inherit',
    // Keeps the folder of this computer out of the file.
    env: { ...process.env, CARGO_ENCODED_RUSTFLAGS: `--remap-path-prefix=${root}=.` },
  },
);
if (result.error) {
  console.error(`Cargo could not be started: ${result.error.message}`);
  process.exit(1);
}
if (result.status !== 0) {
  console.error(`The build failed. If the target is missing, run: rustup target add ${target}`);
  process.exit(result.status ?? 1);
}
const built = resolve(root, 'target', target, 'release', 'eod_indicators_wasm.wasm');
const place = resolve(root, process.argv[2] ?? 'src/indicators/rust/eod_indicators.wasm');
copyFileSync(built, place);
console.log(`${place} (${statSync(place).size} bytes)`);
