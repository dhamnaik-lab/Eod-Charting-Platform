const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const workspaceRoot = path.resolve(__dirname, '..');
const shellRoot = path.join(workspaceRoot, 'src-tauri-shell');
const cargoTomlPath = path.join(shellRoot, 'Cargo.toml');

// A Tauri build can rewrite src-tauri-shell/Cargo.toml with LF line endings and
// otherwise unchanged text. Return the original bytes when that is all that
// changed, so the file keeps its line endings. Return null when nothing needs
// restoring, including when the build changed the text itself.
function bytesToRestore(before, after) {
  if (before.equals(after)) {
    return null;
  }
  const normalize = (buffer) => buffer.toString('utf8').replace(/\r\n/g, '\n');
  return normalize(before) === normalize(after) ? before : null;
}

function resolveTauriCommand() {
  const bin = path.join(workspaceRoot, 'node_modules', '.bin', process.platform === 'win32' ? 'tauri.cmd' : 'tauri');
  return fs.existsSync(bin) ? bin : 'tauri';
}

// On Windows the .cmd launcher needs a shell, and the shell splits unquoted
// paths at spaces (this project's path has one), so quote each part there.
function shellQuote(value) {
  return /[\s"&|<>^()]/.test(value) ? `"${value.replace(/"/g, '\\"')}"` : value;
}

function run(args) {
  const before = fs.readFileSync(cargoTomlPath);
  const useShell = process.platform === 'win32';
  const quote = (value) => (useShell ? shellQuote(value) : value);
  const parts = [resolveTauriCommand(), 'build', ...args].map(quote);
  // One command string with the shell, so Node does not warn about shell arguments.
  const result = useShell
    ? spawnSync(parts.join(' '), { cwd: shellRoot, stdio: 'inherit', shell: true })
    : spawnSync(parts[0], parts.slice(1), { cwd: shellRoot, stdio: 'inherit' });
  const restore = bytesToRestore(before, fs.readFileSync(cargoTomlPath));
  if (restore) {
    fs.writeFileSync(cargoTomlPath, restore);
    console.log('Restored src-tauri-shell/Cargo.toml line endings after the Tauri build.');
  }
  if (result.error) {
    throw result.error;
  }
  return result.status === null ? 1 : result.status;
}

module.exports = { bytesToRestore, shellQuote };

if (require.main === module) {
  process.exit(run(process.argv.slice(2)));
}
