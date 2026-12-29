import { execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { cpus, release, totalmem } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { isDeepStrictEqual, parseArgs, promisify } from 'node:util';

const exec = promisify(execFile);
const { values } = parseArgs({
  options: { exe: { type: 'string' }, sha256: { type: 'string' }, database: { type: 'string' },
    output: { type: 'string' }, runs: { type: 'string', default: '3' },
    'ipc-mode': { type: 'string' }, 'ipc-adjusted': { type: 'boolean' },
    'page-size': { type: 'string', default: '512' } },
});
const trials = Number(values.runs);
const ipcMode = values['ipc-mode'];
const pageSize = Number(values['page-size']);
if (process.platform !== 'win32' || !values.exe || !values.sha256 || !values.database
    || !values.output || !Number.isSafeInteger(trials) || trials < 1) {
  throw new Error('Use Node 24 on Windows with --exe --sha256 --database --output [--runs 3].');
}
if (ipcMode && !['full-base64', 'bounded-base64', 'bounded-raw'].includes(ipcMode)) {
  throw new Error('--ipc-mode must be full-base64, bounded-base64 or bounded-raw.');
}
if (!Number.isSafeInteger(pageSize) || pageSize < 1 || pageSize > 4096) {
  throw new Error('--page-size must be an integer from 1 to 4096.');
}
const decoder = ipcMode ? await import('../src/platform/binaryEodDecoder.ts') : null;

const workspace = dirname(dirname(fileURLToPath(import.meta.url)));
const fixtureRoot = await realpath(join(workspace, 'tmp', 'fixtures'));
const database = await realpath(values.database);
const output = resolve(values.output);
function requireInside(root, item) {
  const name = relative(root, item);
  if (!name || name.startsWith('..') || isAbsolute(name)) throw new Error('Expected a contained fixture path: ' + item);
}
requireInside(fixtureRoot, database);
requireInside(fixtureRoot, await realpath(dirname(output)));

const executable = await realpath(values.exe);
const sha256 = createHash('sha256').update(await readFile(executable)).digest('hex');
if (sha256 !== values.sha256.toLowerCase()) throw new Error('Portable hash mismatch.');
const sandboxManifest = JSON.parse(await readFile(join(database, 'database.json'), 'utf8'));
if (sandboxManifest.format !== 'eod-chart-db') throw new Error('Expected a staged benchmark database.');

async function latestQuote(exchange, symbol, title) {
  const file = await readFile(join(database, 'eod_data', exchange, symbol + '.eod'));
  const count = file.readUInt32LE(8), scale = file.readUInt32LE(12);
  if (file.toString('ascii', 0, 4) !== 'EOD1' || file.readUInt16LE(6) !== 64
      || !count || !scale || file.length !== 128 + count * 64) throw new Error('Unexpected EOD1 fixture for ' + symbol);
  const offset = file.length - 64;
  const date = String(file.readUInt32LE(offset));
  const close = Number(file.readBigInt64LE(offset + 32)) / scale;
  return { symbol, exchange, title, count, date: [date.slice(0, 4), date.slice(4, 6), date.slice(6)].join('-'),
    close: close.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) };
}

const relianceQuote = await latestQuote('NSE', 'RELIANCE', 'RELIANCE | D | NSE');
const niftyQuote = await latestQuote('NSE_INDEX', 'NIFTY', 'Nifty 50 (NIFTY) | D | NSE_INDEX');

async function ps(script, childPid, exportFile = '') {
  const encoded = Buffer.from(script, 'utf16le').toString('base64');
  try {
    const { stdout } = await exec('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded], {
      windowsHide: true, env: { ...process.env, EOD_BENCHMARK_PID: childPid ? String(childPid) : '', EOD_BENCHMARK_EXPORT: exportFile },
    });
    return stdout.trim();
  } catch (error) {
    const reported = error.stderr?.match(/<S S="Error">([^<]+)<\/S>/)?.[1]?.replace(/_x000[DA]_/g, ' ').trim();
    throw new Error('Windows benchmark helper failed: ' + (reported ?? error.stderr?.trim() ?? error.code));
  }
}

if (await ps("if (Get-Process 'TickAnvil','EOD Chart','eod-charting-platform-shell' -ErrorAction SilentlyContinue) { 'RUNNING' }")) {
  throw new Error('Close the existing TickAnvil shell before collecting a benchmark.');
}
await mkdir(output);

function summary(values) {
  if (!values.length) return null;
  const list = [...values].sort((a, b) => a - b);
  const percentile = (value) => Number(list[Math.ceil(value * list.length) - 1].toFixed(3));
  return { count: list.length, p50: percentile(.50), p95: percentile(.95), p99: percentile(.99) };
}

async function waitFor(probe, label, timeout = 15_000) {
  const end = performance.now() + timeout;
  do {
    const value = await probe();
    if (value) return value;
    await delay(25);
  } while (performance.now() < end);
  throw new Error('Timed out waiting for ' + label);
}

async function connect(profile) {
  const port = await waitFor(async () => {
    for (const dir of [join(profile, 'EBWebView'), profile]) {
      try {
        const file = await readFile(join(dir, 'DevToolsActivePort'), 'utf8');
        const value = Number(file.split(/\r?\n/)[0]);
        if (value > 0 && value < 65536) return value;
      } catch (error) {
        if (!['ENOENT', 'EBUSY'].includes(error.code)) throw error;
      }
    }
    return null;
  }, 'isolated WebView2 DevTools port');
  const target = await waitFor(async () => {
    const reply = await fetch('http://127.0.0.1:' + port + '/json/list', { signal: AbortSignal.timeout(2000) })
      .catch((error) => {
        if (error.cause?.code === 'ECONNREFUSED') return null;
        throw error;
      });
    if (!reply) return null;
    const items = await reply.json();
    return items.find((item) => item.type === 'page' && /^https?:\/\/tauri\.localhost\b/.test(item.url));
  }, 'EOD WebView2 page');
  const url = new URL(target.webSocketDebuggerUrl);
  if (url.protocol !== 'ws:' || !['127.0.0.1', 'localhost'].includes(url.hostname)
      || Number(url.port) !== port) throw new Error('Unexpected debugger endpoint.');
  const socket = new WebSocket(url);
  await new Promise((ok, fail) => {
    socket.addEventListener('open', ok, { once: true });
    socket.addEventListener('error', fail, { once: true });
  });
  let sequence = 0;
  const pending = new Map();
  const ipc = new Map();
  socket.addEventListener('message', ({ data }) => {
    const event = JSON.parse(data);
    const reply = pending.get(event.id);
    if (reply) {
      pending.delete(event.id);
      clearTimeout(reply.timer);
      if (event.error) reply.fail(new Error(event.error.message));
      else reply.ok(event.result);
    }
    if (event.method === 'Network.requestWillBeSent') {
      const { requestId, request, timestamp } = event.params;
      const command = /\/(get_eod_data_binary|get_eod_data_raw)(?:[?#]|$)/.exec(request.url)?.[1];
      if (request.method === 'POST' && command) {
        let input;
        try { input = JSON.parse(request.postData ?? '{}').input; } catch { /* Body may be omitted. */ }
        ipc.set(requestId, { start: timestamp, symbol: input?.symbol, exchange: input?.exchange,
          ...(ipcMode ? { command, requestBytes: request.postData === undefined ? null : Buffer.byteLength(request.postData) } : {}) });
      }
    } else if (event.method === 'Network.loadingFinished' && ipc.has(event.params.requestId)) {
      const request = ipc.get(event.params.requestId);
      request.durationMs = (event.params.timestamp - request.start) * 1000;
      request.encodedBytes = event.params.encodedDataLength;
    }
  });
  const send = (method, params = {}) => new Promise((ok, fail) => {
    const id = ++sequence;
    const timer = setTimeout(() => {
      pending.delete(id);
      fail(new Error('DevTools request timed out: ' + method));
    }, 15_000);
    pending.set(id, { ok, fail, timer });
    socket.send(JSON.stringify({ id, method, params }));
  });
  const evaluate = async (expression) => {
    const response = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (response.exceptionDetails) throw new Error(response.exceptionDetails.exception?.description ?? expression);
    return response.result.value;
  };
  await send('Network.enable');
  await send('Performance.enable');
  return { send, evaluate, ipc, close: () => socket.close() };
}

const pauseFrames = 'new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)))';
const buttons = 'Array.from(document.querySelectorAll("button")).filter(node => node.getClientRects().length)';
const searchField = 'document.querySelector("input[placeholder=\\"Search NSE symbol\\"]")';
const hasButton = (pattern) => '(' + buttons + ').some(node => ' + pattern + '.test(node.innerText.trim()))';
async function click(cdp, predicate, label) {
  await waitFor(() => cdp.evaluate('(' + buttons + ').some(node => ' + predicate + ')'), label);
  await cdp.evaluate('(' + buttons + ').find(node => ' + predicate + ').click()');
}

async function waitForQuote(cdp, quote) {
  const check = '(' + function (expected) {
    const text = document.body.innerText;
    const start = text.indexOf(expected.title);
    if (start < 0) return false;
    const legend = text.slice(start, start + 190);
    return legend.includes(expected.date)
      && new RegExp('\\bC\\s+' + expected.close.replaceAll('.', '\\.') + '(?:\\s|$)').test(legend);
  }.toString() + ')(' + JSON.stringify(quote) + ')';
  await waitFor(() => cdp.evaluate(check), quote.symbol + ' latest quotation');
  await cdp.evaluate(pauseFrames);
}

async function loadReliance(cdp) {
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 5, y: 5 });
  if (await cdp.evaluate(searchField + '.value') !== 'RELIANCE') {
    await cdp.evaluate(searchField + '.focus()');
    await cdp.send('Input.insertText', { text: 'RELIANCE' });
  }
  await waitFor(() => cdp.evaluate(hasButton('/^RELIANCE\\s+EQ$/')), 'RELIANCE sidebar result');
  const start = performance.now();
  await click(cdp, '/^RELIANCE\\s+EQ$/.test(node.innerText.trim())', 'RELIANCE sidebar action');
  await waitForQuote(cdp, relianceQuote);
  return performance.now() - start;
}

async function loadNifty(cdp) {
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 5, y: 5 });
  await click(cdp, 'node.innerText.trim() === "Commands"', 'command palette');
  await waitFor(() => cdp.evaluate('Boolean(document.querySelector("input[aria-label=\\"Search symbols and commands\\"]"))'), 'palette input');
  await cdp.evaluate('document.querySelector("input[aria-label=\\"Search symbols and commands\\"]").focus()');
  await cdp.send('Input.insertText', { text: 'NIFTY' });
  const predicate = '/\\bNIFTY\\s+NSE_INDEX\\s+Nifty 50\\b/.test(node.innerText.replace(/\\s+/g," "))';
  await waitFor(() => cdp.evaluate('(' + buttons + ').some(node => ' + predicate + ')'), 'exact NIFTY index result');
  const start = performance.now();
  await click(cdp, predicate, 'NIFTY index action');
  await waitForQuote(cdp, niftyQuote);
  return performance.now() - start;
}

const installSampler = '(' + function () {
  const frames = [], input = [];
  let previous, handle, alive = true;
  function frame(now) {
    if (!alive) return;
    if (previous !== undefined) frames.push(now - previous);
    previous = now;
    handle = requestAnimationFrame(frame);
  }
  function onInput() {
    const start = performance.now();
    requestAnimationFrame(() => { if (alive) input.push(performance.now() - start); });
  }
  handle = requestAnimationFrame(frame);
  for (const type of ['mousemove', 'wheel']) addEventListener(type, onInput, { capture: true, passive: true });
  globalThis.__eodPerfStop = () => {
    alive = false;
    cancelAnimationFrame(handle);
    for (const type of ['mousemove', 'wheel']) removeEventListener(type, onInput, true);
    delete globalThis.__eodPerfStop;
    return { frames, input };
  };
}.toString() + ')()';

async function measureInteraction(cdp, rect, kind) {
  const mouse = (type, details) => cdp.send('Input.dispatchMouseEvent', { type, ...details });
  const x = rect.x + rect.width * .63, y = rect.y + rect.height * .44;
  await cdp.evaluate(installSampler);
  if (kind === 'pan') await mouse('mousePressed', { x, y, button: 'left', buttons: 1, clickCount: 1 });
  const events = kind === 'zoom' ? 24 : 44;
  for (let i = 0; i < events; i++) {
    if (kind === 'zoom') await mouse('mouseWheel', { x, y, deltaX: 0, deltaY: i % 2 === 0 ? -32 : 32 });
    else await mouse('mouseMoved', { x: x - i * 2, y: y + (kind === 'crosshair' ? i % 12 : 0), buttons: kind === 'pan' ? 1 : 0 });
    await delay(20);
  }
  if (kind === 'pan') await mouse('mouseReleased', { x: x - (events - 1) * 2, y, button: 'left', buttons: 0, clickCount: 1 });
  await cdp.evaluate(pauseFrames);
  const measured = await cdp.evaluate('globalThis.__eodPerfStop()');
  if (measured.frames.length < 10 || measured.input.length < events * .75) throw new Error('Insufficient samples for ' + kind);
  return { raw: measured, frameIntervalMs: summary(measured.frames), inputToNextFrameMs: summary(measured.input) };
}

async function measureIndicator(cdp) {
  await click(cdp, 'node.innerText.trim() === "Indicators"', 'indicator picker');
  const search = 'document.querySelector("input[aria-label=\\"Search indicators\\"]")';
  await waitFor(() => cdp.evaluate('Boolean(' + search + ')'), 'indicator search');
  await cdp.evaluate(search + '.focus()');
  await cdp.send('Input.insertText', { text: 'Simple Moving Average' });
  const predicate = 'node.getAttribute("aria-label") === "Add Simple Moving Average"';
  await waitFor(() => cdp.evaluate('(' + buttons + ').some(node => ' + predicate + ')'), 'SMA result');
  const start = performance.now();
  await click(cdp, predicate, 'SMA add');
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await waitFor(() => cdp.evaluate('!(' + search + ') && /\\bSMA\\b|Simple Moving Average/.test(document.body.innerText)'), 'SMA chart legend');
  await cdp.evaluate(pauseFrames);
  return performance.now() - start;
}

const savePngDialog = [
  "$ErrorActionPreference='Stop'",
  'Add-Type -AssemblyName UIAutomationClient',
  'Add-Type -AssemblyName UIAutomationTypes',
  "$source=@'\nusing System;\nusing System.Text;\nusing System.Runtime.InteropServices;\npublic static class ExportDialog {\n"
    + '[DllImport("user32.dll", EntryPoint="SendMessageTimeoutW", CharSet=CharSet.Unicode)] public static extern IntPtr SetText(IntPtr hwnd, uint message, IntPtr unused, string text, uint flags, uint timeout, out IntPtr result);\n'
    + '[DllImport("user32.dll", EntryPoint="SendMessageTimeoutW", CharSet=CharSet.Unicode)] public static extern IntPtr GetText(IntPtr hwnd, uint message, IntPtr length, StringBuilder text, uint flags, uint timeout, out IntPtr result);\n'
    + '[DllImport("user32.dll")] public static extern bool PostMessage(IntPtr hwnd, uint message, IntPtr wParam, IntPtr lParam);\n}\n' + "'@\nAdd-Type $source",
  '$desktop=[System.Windows.Automation.AutomationElement]::RootElement',
  '$id=[System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::ProcessIdProperty,[int]$env:EOD_BENCHMARK_PID)',
  'for($i=0;$i -lt 40;$i++){ $windows=@($desktop.FindAll([System.Windows.Automation.TreeScope]::Children,$id)|Where-Object {$_.Current.Name -eq "Save Chart Screenshot"}); if($windows.Count -eq 1){break}; Start-Sleep -Milliseconds 125 }',
  'if($windows.Count -ne 1){throw "Chart PNG picker unavailable"}',
  '$controls=$windows[0].FindAll([System.Windows.Automation.TreeScope]::Descendants,[System.Windows.Automation.Condition]::TrueCondition)',
  '$entry=@($controls|Where-Object {$_.Current.ClassName -eq "Edit" -and !$_.Current.IsOffscreen -and $_.Current.NativeWindowHandle -ne 0})',
  '$save=@($controls|Where-Object {$_.Current.ClassName -eq "Button" -and $_.Current.Name -eq "Save"})',
  'if($entry.Count -ne 1 -or $save.Count -ne 1){ $all=($controls|Where-Object {$_.Current.ControlType.ProgrammaticName -eq "ControlType.Edit"}|ForEach-Object {"$($_.Current.Name)/$($_.Current.AutomationId)/$($_.Current.ClassName)"}) -join ", "; throw "Unexpected PNG picker controls $($entry.Count) $($save.Count): $all" }',
  '$edit=[IntPtr]$entry[0].Current.NativeWindowHandle',
  '$result=[IntPtr]::Zero',
  '$path=$env:EOD_BENCHMARK_EXPORT',
  'if([ExportDialog]::SetText($edit,0xC,[IntPtr]::Zero,$path,2,2000,[ref]$result) -eq [IntPtr]::Zero -or $result -eq [IntPtr]::Zero){throw "Could not set exact PNG output path"}',
  '$text=[Text.StringBuilder]::new(2048)',
  'if([ExportDialog]::GetText($edit,0xD,[IntPtr]$text.Capacity,$text,2,2000,[ref]$result) -eq [IntPtr]::Zero -or $text.ToString() -ne $path){throw "PNG save path mismatch"}',
  'if(![ExportDialog]::PostMessage([IntPtr]$save[0].Current.NativeWindowHandle,0xF5,[IntPtr]::Zero,[IntPtr]::Zero)){throw "Could not submit Save"}',
].join("\n");

const installPngSampler = '(' + function () {
  const original = HTMLCanvasElement.prototype.toDataURL;
  HTMLCanvasElement.prototype.toDataURL = function (...args) {
    const start = performance.now();
    const png = original.apply(this, args);
    if (png.startsWith('data:image/png;')) {
      globalThis.__eodPng = { encodingMs: performance.now() - start, chars: png.length,
        width: this.width, height: this.height };
      HTMLCanvasElement.prototype.toDataURL = original;
    }
    return png;
  };
}.toString() + ')()';
async function measureExport(cdp, childPid, path) {
  await cdp.evaluate(installPngSampler);
  await click(cdp, 'node.getAttribute("aria-label") === "Take chart screenshot"', 'chart screenshot menu');
  const start = performance.now();
  await click(cdp, 'node.innerText.trim() === "Save PNG"', 'Save PNG action');
  const encoding = await waitFor(() => cdp.evaluate('globalThis.__eodPng'), 'PNG generation');
  const clickToEncodingMs = performance.now() - start;
  await ps(savePngDialog, childPid, path);
  const png = await waitFor(async () => {
    try { return await readFile(path); } catch (error) {
      if (!['ENOENT', 'EBUSY'].includes(error.code)) throw error;
      return null;
    }
  }, 'saved PNG');
  if (png.length < 32 || png.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a') throw new Error('Exported file is not a PNG.');
  return { ...encoding, clickToEncodingMs, savedBytes: png.length };
}

const chartRect = '(' + function () {
  return Array.from(document.querySelectorAll('canvas')).map((surface) => surface.getBoundingClientRect())
    .filter((rect) => rect.width > 480 && rect.height > 250).at(-1)?.toJSON();
}.toString() + ')()';

async function sampleProcessTree(pid) {
  return JSON.parse(await ps([
    '$p=[int]$env:EOD_BENCHMARK_PID',
    '$all=@(Get-CimInstance Win32_Process|Select-Object ProcessId,ParentProcessId)',
    '$tree=@($p)',
    'do{$next=@($all|Where-Object{$_.ParentProcessId -in $tree -and $_.ProcessId -notin $tree}|Select-Object -ExpandProperty ProcessId);$tree+=$next}while($next.Count)',
    '$procs=@(Get-Process -Id $tree -ErrorAction SilentlyContinue)',
    '$result=@{count=$procs.Count; cpuSeconds=($procs|Measure-Object CPU -Sum).Sum; workingSetBytes=($procs|Measure-Object WorkingSet64 -Sum).Sum; privateBytes=($procs|Measure-Object PrivateMemorySize64 -Sum).Sum; gpuDedicatedBytes=$null; gpuSharedBytes=$null}',
    'try { $sample=(Get-Counter -Counter "\\GPU Process Memory(*)\\Dedicated Usage","\\GPU Process Memory(*)\\Shared Usage" -ErrorAction Stop).CounterSamples; $match=@($sample|Where-Object { $_.InstanceName -match "^pid_(\\d+)_" -and [int]$Matches[1] -in $tree }); if($match.Count){ $result.gpuDedicatedBytes=($match|Where-Object Path -like "*\\Dedicated Usage"|Measure-Object CookedValue -Sum).Sum; $result.gpuSharedBytes=($match|Where-Object Path -like "*\\Shared Usage"|Measure-Object CookedValue -Sum).Sum } } catch {}',
    '$result|ConvertTo-Json -Compress',
  ].join('; '), pid));
}

async function measureDirectIpc(cdp, pid) {
  const bounded = ipcMode !== 'full-base64';
  const raw = ipcMode === 'bounded-raw';
  const adjusted = values['ipc-adjusted'] === true;
  const input = {
    symbol: niftyQuote.symbol, exchange: niftyQuote.exchange, adjusted,
    includeDividendAdjustments: adjusted, includeRightsAdjustments: adjusted,
    ...(bounded ? { historyPage: { version: 1, limit: pageSize } } : {}),
  };
  const invoke = (request, useRaw) => cdp.evaluate(`(async () => {
    const start = performance.now();
    const response = await window.__TAURI_INTERNALS__.invoke(
      ${JSON.stringify(useRaw ? 'get_eod_data_raw' : 'get_eod_data_binary')},
      { input: ${JSON.stringify(request)} },
    );
    const invokeMs = performance.now() - start;
    if (${useRaw} && !(response instanceof ArrayBuffer)) throw new Error('Expected raw ArrayBuffer.');
    globalThis.__eodBenchmarkIpcResponse = response;
    return { invokeMs, arrayBufferBytes: ${useRaw} ? response.byteLength : null };
  })()`);
  const read = async (useRaw) => {
    if (useRaw) {
      const b64 = await cdp.evaluate('new Uint8Array(globalThis.__eodBenchmarkIpcResponse).toBase64()');
      const bytes = Uint8Array.from(Buffer.from(b64, 'base64'));
      return decoder.decodeRawEodData(bytes.buffer);
    }
    const data = await cdp.evaluate('globalThis.__eodBenchmarkIpcResponse');
    return { ...data, bars: decoder.decodeBinaryEodBars(data.barsB64, data.barCount, true) };
  };
  const firstResource = await sampleProcessTree(pid);
  const timing = await invoke(input, raw);
  const processTree = await sampleProcessTree(pid);
  const result = await read(raw);
  const last = result.bars.at(-1);
  if (last?.date !== niftyQuote.date
    || (!adjusted && last.close.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) !== niftyQuote.close)
    || result.adjusted !== adjusted) {
    throw new Error('Unexpected NIFTY quotation or price basis in IPC response.');
  }
  const command = raw ? 'get_eod_data_raw' : 'get_eod_data_binary';
  const captured = () => [...cdp.ipc.entries()]
    .find(([, row]) => row.command === command && row.symbol === input.symbol && row.durationMs !== undefined);
  const network = raw ? captured() : await waitFor(captured, 'Base64 IPC capture');
  let bodyBytes = timing.arrayBufferBytes;
  if (!raw) {
    const response = await cdp.send('Network.getResponseBody', { requestId: network[0] });
    bodyBytes = Buffer.byteLength(response.body, response.base64Encoded ? 'base64' : 'utf8');
  }
  const parity = { newest: result.bars.length, older: 0 };
  if (bounded) {
    const { historyPage, ...fullInput } = input;
    await invoke(fullInput, false);
    const full = await read(false);
    const expectedCount = Math.min(pageSize, full.bars.length);
    const start = full.bars.length - expectedCount;
    const before = start > 0 ? full.bars[start].date : null;
    if (!isDeepStrictEqual(result.bars, full.bars.slice(start))
      || !isDeepStrictEqual(result.events, full.events)
      || result.historyPage?.version !== 1 || result.historyPage.nextBefore !== before) {
      throw new Error('Bounded newest page differs from full-history OHLCV/OI, events or cursor.');
    }
    if (before !== null) {
      await invoke({ ...input, historyPage: { ...historyPage, before } }, raw);
      const older = await read(raw);
      const olderStart = Math.max(start - pageSize, 0);
      const olderCursor = olderStart > 0 ? full.bars[olderStart].date : null;
      if (!isDeepStrictEqual(older.bars, full.bars.slice(olderStart, start))
        || !isDeepStrictEqual(older.events, full.events)
        || older.historyPage?.version !== 1 || older.historyPage.nextBefore !== olderCursor) {
        throw new Error('Bounded older page differs from full-history OHLCV/OI, events or cursor.');
      }
      parity.older = older.bars.length;
    }
  } else if (result.bars.length !== niftyQuote.count) {
    throw new Error('Full-history IPC returned a different NIFTY bar count.');
  }
  return { mode: ipcMode, adjusted, pageSize: bounded ? pageSize : null,
    invokeMs: timing.invokeMs, requestBytes: network?.[1].requestBytes ?? null, bodyBytes,
    networkMs: network?.[1].durationMs ?? null, parity, processTreeBefore: firstResource, processTree };
}

async function runTrial(index) {
  const dir = join(output, 'trial-' + index);
  const runtime = join(dir, 'runtime'), state = join(runtime, 'state');
  const profile = join(dir, 'profile'), webview = join(dir, 'webview');
  await mkdir(state, { recursive: true });
  await mkdir(profile);
  await writeFile(join(state, 'app-profile-location.json'), JSON.stringify({ profileDirectory: profile }));
  await writeFile(join(profile, 'database-registry.json'), JSON.stringify({
    recent: [{ path: database, label: 'Benchmark Database', lastOpenedAt: new Date().toISOString() }],
    lastActivePath: database, activeSelectionRevision: 0,
  }));
  const start = performance.now();
  const child = spawn(executable, [], {
    cwd: dirname(executable), stdio: 'ignore', windowsHide: false,
    env: { ...process.env, EOD_CHART_PORTABLE_ROOT: runtime, WEBVIEW2_USER_DATA_FOLDER: webview,
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: '--remote-debugging-port=0 --remote-debugging-address=127.0.0.1' },
  });
  let cdp;
  try {
    await new Promise((ok, fail) => { child.once('spawn', ok); child.once('error', fail); });
    cdp = await connect(webview);
    await waitFor(() => cdp.evaluate('Boolean(' + searchField + ') && /[1-9][\\d,]*\\s+NSE ROWS/i.test(document.body.innerText) && !document.body.innerText.includes("No database open")'), 'database chart controls');
    const launchToControlsMs = performance.now() - start;
    const viewport = await cdp.evaluate('({ width: innerWidth, height: innerHeight, dpr: devicePixelRatio, visibility: document.visibilityState, userAgent: navigator.userAgent })');
    if (viewport.visibility !== 'visible') throw new Error('Benchmark WebView is not visible.');
    if (ipcMode) {
      return { index, launchToControlsMs, viewport, ipcComparison: await measureDirectIpc(cdp, child.pid) };
    }
    const relianceMs = await loadReliance(cdp);
    const niftyMs = await loadNifty(cdp);
    const chart = await waitFor(() => cdp.evaluate(chartRect), 'active chart canvas');
    const chartState = await cdp.evaluate('({ visibleBars: [...document.body.innerText.matchAll(/([\\d,]+)\\s+bars\\b/g)].map(match => Number(match[1].replaceAll(",", ""))).filter(Boolean).at(-1) ?? null, adjusted: Array.from(document.querySelectorAll("button")).find(node => node.innerText.trim() === "Adj")?.getAttribute("aria-pressed") ?? null })');
    if (!chartState.visibleBars || chartState.adjusted !== 'false') throw new Error('Expected a loaded raw daily chart.');
    const interactions = {};
    for (const name of ['crosshair', 'pan', 'zoom']) interactions[name] = await measureInteraction(cdp, chart, name);
    const warmRelianceMs = await loadReliance(cdp);
    const indicatorMs = await measureIndicator(cdp);
    const png = await measureExport(cdp, child.pid, join(dir, 'chart.png'));
    const readyMs = performance.now();
    const page = await cdp.send('Performance.getMetrics');
    const processTree = await sampleProcessTree(child.pid);
    const ipc = [];
    for (const [requestId, row] of cdp.ipc) {
      if (row.durationMs === undefined) continue;
      try {
        const response = await cdp.send('Network.getResponseBody', { requestId });
        const text = response.base64Encoded ? Buffer.from(response.body, 'base64').toString('utf8') : response.body;
        const data = JSON.parse(text);
        ipc.push({ ...row, bodyBytes: Buffer.byteLength(text), barCount: data.barCount,
          base64Chars: data.barsB64?.length, requestedSymbol: data.requestedSymbol, requestedExchange: data.requestedExchange });
      } catch (error) {
        ipc.push({ ...row, bodyUnavailable: error.message });
      }
    }
    return { index, launchToControlsMs, chartLoadsMs: { relianceMs, niftyMs, warmRelianceMs }, viewport, chart, chartState,
      interactions, indicatorMs, png, ipc, webviewMetrics: page.metrics, processTree,
      launchThroughSamplingMs: readyMs - start };
  } catch (error) {
    if (cdp) {
      try {
        const state = await cdp.evaluate('({ inputs: Array.from(document.querySelectorAll("input")).map(input => [input.placeholder, input.getAttribute("aria-label")]), text: document.body.innerText.slice(0, 2200) })');
        await writeFile(join(dir, 'failed-page.json'), JSON.stringify(state, null, 2));
      } catch {
        // Retain the original benchmark failure if the page already closed.
      }
    }
    throw error;
  } finally {
    cdp?.close();
    if (child.pid && child.exitCode === null) {
      await ps('$p=Get-Process -Id ([int]$env:EOD_BENCHMARK_PID) -ErrorAction SilentlyContinue; if($p){ for($i=0;$i -lt 3 -and !$p.HasExited;$i++){ $p.Refresh(); [void]$p.CloseMainWindow(); [void]$p.WaitForExit(2500) }; if(!$p.HasExited){ throw "Test EOD Chart window remains open" } }', child.pid);
    }
  }
}

const report = {
  executable, sha256, database, os: release(), cpu: cpus()[0].model, threads: cpus().length, ramBytes: totalmem(),
  node: process.version, quoteChecks: { relianceQuote, niftyQuote },
  ...(ipcMode ? { ipcMode } : {}),
  method: { app: 'fresh WebView profile per run; OS file cache left intact', frame: 'requestAnimationFrame intervals, not presentation timings',
    input: 'page input arrival to next requestAnimationFrame', reviewTrigger: 'provisional 5% median shift beyond run-to-run noise' },
  results: [],
};
for (let index = 1; index <= trials; index++) {
  const result = await runTrial(index);
  report.results.push(result);
  await writeFile(join(output, 'results.json'), JSON.stringify(report, null, 2));
  console.log('Completed trial ' + index + '/' + trials + ', launch ' + result.launchToControlsMs.toFixed(1) + ' ms.');
}
