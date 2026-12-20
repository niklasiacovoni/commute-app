// Opens a page in a hidden Edge and reports what the app shows. node tools/check-page.mjs <url> [port]. Windows only (uses Edge); shows nothing on screen.
import { spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const url = process.argv[2];
const port = Number(process.argv[3] || 9477);
const edge = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const profile = mkdtempSync(join(tmpdir(), 'pendla-check-'));

const child = spawn(edge, ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`,
  '--no-first-run', '--disable-extensions', '--window-size=390,844', 'about:blank'], { stdio: 'ignore' });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function target() {
  for (let i = 0; i < 40; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
      const page = list.find((t) => t.type === 'page');
      if (page) return page.webSocketDebuggerUrl;
    } catch {}
    await sleep(250);
  }
  throw new Error('Edge did not start');
}

try {
  const ws = new WebSocket(await target());
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  let id = 0;
  const pending = new Map();
  ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } };
  const send = (method, params = {}) => new Promise((r) => { const n = ++id; pending.set(n, r); ws.send(JSON.stringify({ id: n, method, params })); });

  await send('Page.enable');
  await send('Page.navigate', { url });
  await sleep(6000);
  const expression = `(async () => {
    const regs = await navigator.serviceWorker.getRegistrations();
    const keys = await caches.keys();
    const cached = keys.length ? (await (await caches.open(keys[0])).keys()).map(r => new URL(r.url).pathname) : [];
    return JSON.stringify({
      title: document.title,
      version: document.getElementById('f-version')?.textContent,
      offlineRow: document.getElementById('f-offline')?.textContent ?? '(no row)',
      mapNote: document.getElementById('map-note-text')?.textContent ?? null,
      near: document.getElementById('near')?.innerText ?? null,
      sw: regs.map(r => ({ scope: r.scope, state: r.active && r.active.state })),
      cached,
    }, null, 1);
  })()`;
  const first = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  console.log('online:', first.result?.result?.value ?? JSON.stringify(first));

  // Second visit with the network cut: does the shell still open?
  await send('Network.enable');
  await send('Network.emulateNetworkConditions', { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 });
  await send('Page.navigate', { url });
  await sleep(3000);
  const second = await send('Runtime.evaluate', { expression: `JSON.stringify({ title: document.title, h1: document.querySelector('h1')?.textContent ?? null, net: document.getElementById('f-online')?.textContent ?? null })`, returnByValue: true });
  console.log('offline:', second.result?.result?.value ?? JSON.stringify(second));
  ws.close();
} catch (error) {
  console.log('failed:', error.message);
} finally {
  child.kill();
}
