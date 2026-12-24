// Checks that the files of the built page load in the right order.
// Usage: node scripts/check-built-page-load.mjs [build folder, default: dist]
//
// It loads the start file named in index.html. All other start files run before it, so a
// good build gets as far as the start file, which then stops because Node has no `document`.
// Any other error means that the page would stay on "Loading the app...".
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

function fail(message) {
  console.error(`Built page check: FAIL. ${message}`);
  process.exit(1);
}

const buildFolder = resolve(process.argv[2] ?? 'dist');
const pagePath = resolve(buildFolder, 'index.html');
if (!existsSync(pagePath)) fail(`${pagePath} is missing. Run "npm run build:renderer" first.`);

const scriptTags = readFileSync(pagePath, 'utf8').match(/<script\b[^>]*>/g) ?? [];
const startTag = scriptTags.find((tag) => /\btype="module"/.test(tag));
const startName = startTag?.match(/\bsrc="([^"]+)"/)?.[1];
if (!startName) fail(`${pagePath} names no start file (script with type="module").`);

const startPath = resolve(buildFolder, startName.replace(/^\//, ''));
if (!existsSync(startPath)) fail(`The start file ${startPath} is missing.`);

const startUrl = pathToFileURL(startPath).href;
try {
  await import(startUrl);
} catch (error) {
  const stack = String(error?.stack ?? error);
  const firstPlace = stack.match(/file:\/\/\S+/)?.[0] ?? 'unknown place';
  const stoppedInStartFile = firstPlace.startsWith(`${startUrl}:`);
  if (!stoppedInStartFile || error?.message !== 'document is not defined') {
    // A built file is one very long line, so keep the text short.
    fail(`A start file stopped while it loaded: ${error?.message ?? error}\n${stack.slice(0, 2000)}`);
  }
}

console.log(`Built page check: PASS. All files before ${startName} loaded.`);
process.exit(0);
