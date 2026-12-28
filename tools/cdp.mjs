// Minimal Chrome DevTools Protocol driver (no browser-automation package needed): launches Chrome with a
// throw-away profile, opens one page and offers evaluate / screenshot helpers. Used by the UI capture tools.
import { spawn, execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync, appendFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const CHROME = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const KEYCODES = { Enter: 13, Escape: 27, ' ': 32, Tab: 9, ArrowLeft: 37, ArrowRight: 39 };

export async function launch({ url, width = 1280, height = 800, port = 9300 + Math.floor(Math.random() * 500), headless = true, extraArgs = [], profilePrefix = join(tmpdir(), 'mk-cdp-') }) {
  const profile = mkdtempSync(profilePrefix);
  const proc = spawn(CHROME, [
    ...(headless ? ['--headless=new'] : []), ...extraArgs, `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, '--no-first-run', '--mute-audio',
    '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows',
    '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', `--window-size=${width},${height}`, 'about:blank',
  ], { stdio: 'ignore' });
  const owned = () => {
    const rows = execFileSync('ps', ['-axo', 'pid=,ppid=,command='], { encoding: 'utf8' }).split('\n')
      .map(line => line.trim().match(/^(\d+)\s+(\d+)\s+(.*)$/)).filter(Boolean)
      .map(m => ({ pid: +m[1], parent: +m[2], command: m[3] }));
    const ids = new Set(rows.filter(r => r.command.includes('--user-data-dir=' + profile)).map(r => r.pid));
    for (let changed = true; changed;) { changed = false; for (const r of rows) if (ids.has(r.parent) && !ids.has(r.pid)) { ids.add(r.pid); changed = true; } }
    return rows.filter(r => ids.has(r.pid));
  };
  const signal = (pid, type) => { try { process.kill(pid, type); } catch (error) { if (error.code !== 'ESRCH') throw error; } };
  async function stop() {
    const before = owned();
    for (const r of before) signal(r.pid, 'SIGTERM');
    await new Promise(resolve => setTimeout(resolve, 500));
    for (const r of owned()) signal(r.pid, 'SIGKILL');
    await new Promise(resolve => setTimeout(resolve, 250));
    const remaining = owned();
    if (process.env.CDP_OWNERSHIP_LOG) appendFileSync(process.env.CDP_OWNERSHIP_LOG, JSON.stringify({ profile, port, before, remaining }) + '\n');
    if (remaining.length) throw new Error('Chrome test processes remain: ' + remaining.map(r => r.pid).join(','));
    // Up to 1 GB of cached map per run: 26 GB had piled up by 2026-12-22. Only the folder made above is removed.
    if (!process.env.CDP_KEEP_PROFILE) rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
  let ws, closing, interrupted = false;
  function close() {
    return closing ||= (async () => {
      try {
        try { ws?.close(); } finally { await stop(); }
      } finally {
        process.off('SIGINT', interrupt);
        process.off('SIGTERM', interrupt);
      }
    })();
  }
  async function interrupt(type) {
    if (interrupted) return;
    interrupted = true;
    try { await close(); } catch (error) { console.error(error); }
    process.exit(type === 'SIGINT' ? 130 : 143);
  }
  process.on('SIGINT', interrupt);
  process.on('SIGTERM', interrupt);
  let target;
  for (let i = 0; i < 80 && !target; i++) {
    await new Promise(r => setTimeout(r, 250));
    try { target = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find(t => t.type === 'page'); } catch { /* not up yet */ }
  }
  if (!target) { await close(); throw new Error('Chrome did not start'); }
  try {
    ws = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  } catch (error) {
    await close();
    throw error;
  }
  let id = 0;
  const waiting = new Map(), logs = [], events = [];
  ws.onclose = () => { for (const { rej } of waiting.values()) rej(new Error('CDP connection closed')); waiting.clear(); };
  ws.onmessage = e => {
    const m = JSON.parse(e.data);
    if (['Page.frameNavigated', 'Runtime.executionContextsCleared', 'Runtime.executionContextCreated', 'Page.lifecycleEvent', 'Inspector.targetCrashed', 'Inspector.detached'].includes(m.method)) {
      events.push({ time: Date.now(), method: m.method, params: m.params });
      if (m.method === 'Inspector.targetCrashed') {
        logs.push('TARGET_CRASHED');
        for (const { rej } of waiting.values()) rej(new Error('Chrome test target crashed'));
        waiting.clear();
      }
    }
    if (m.id && waiting.has(m.id)) { const { res, rej } = waiting.get(m.id); waiting.delete(m.id); if (m.error) rej(new Error(m.error.message)); else res(m.result); }
    else if (m.method === 'Runtime.consoleAPICalled' && ['error', 'assert'].includes(m.params.type)) logs.push(m.params.args.map(a => a.value ?? a.description).join(' '));
    else if (m.method === 'Runtime.exceptionThrown') logs.push('EXC ' + (m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text));
  };
  const send = (method, params = {}) => new Promise((res, rej) => { const n = ++id; waiting.set(n, { res, rej }); ws.send(JSON.stringify({ id: n, method, params })); });
  const api = {
    send, logs, events, port, profile, pid: proc.pid, targetId: target.id,
    async size(w, h, touch = false, dpr = 1) {
      await send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: dpr, mobile: false });
      await send('Emulation.setTouchEmulationEnabled', { enabled: touch });
    },
    async goto(u) { await send('Page.navigate', { url: u }); },
    async eval(expression) {
      const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
      if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
      return r.result.value;
    },
    async waitFor(expression, timeout = 120000) {
      const end = Date.now() + timeout;
      while (Date.now() < end) {
        try { if (await api.eval(expression)) return true; } catch { /* page not ready */ }
        await new Promise(r => setTimeout(r, 400));
      }
      throw new Error('Timed out waiting for ' + expression);
    },
    async shot(file, format = 'png', quality = 80, clip = undefined) {
      const { data } = await send('Page.captureScreenshot', { format, quality: format === 'png' ? undefined : quality, clip: clip && { ...clip, scale: 1 } });
      writeFileSync(file, Buffer.from(data, 'base64'));
    },
    async key(key, code = key === ' ' ? 'Space' : key) {
      const text = key === 'Enter' ? '\r' : key.length === 1 ? key : undefined;
      for (const type of ['keyDown', 'keyUp']) {
        await send('Input.dispatchKeyEvent', { type, key, code, windowsVirtualKeyCode: KEYCODES[key] || key.toUpperCase().charCodeAt(0), text: type === 'keyDown' ? text : undefined });
      }
    },
    async click(x, y) {
      await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
      for (const type of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 });
    },
    async tap(x, y) {
      await send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
      await send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    },
    close,
  };
  try {
    await send('Runtime.enable'); await send('Page.enable'); await send('Inspector.enable'); await send('Page.setLifecycleEventsEnabled', { enabled: true });
    if (url) await api.goto(url);
    return api;
  } catch (error) {
    await close();
    throw error;
  }
}
