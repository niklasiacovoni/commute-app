// Runs tools/follow-harness.html in a hidden Edge: the vehicle's glide between positions and the map
// following it, against a stand-in for Google's map (no key, no network). node tools/check-follow.mjs <base url> [port]
import { spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const base = process.argv[2] || 'http://localhost:8810/';
const port = Number(process.argv[3] || 9478);
const edge = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const child = spawn(edge, ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${mkdtempSync(join(tmpdir(), 'pendla-follow-'))}`,
  '--no-first-run', '--disable-extensions', '--window-size=390,844', 'about:blank'], { stdio: 'ignore' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = true;
try {
  let wsUrl;
  for (let i = 0; i < 40 && !wsUrl; i++) {
    try { wsUrl = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((t) => t.type === 'page')?.webSocketDebuggerUrl; } catch {}
    if (!wsUrl) await sleep(250);
  }
  if (!wsUrl) throw new Error('Edge did not start');
  const ws = new WebSocket(wsUrl);
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  let id = 0;
  const pending = new Map();
  ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } };
  const send = (method, params = {}) => new Promise((r) => { const n = ++id; pending.set(n, r); ws.send(JSON.stringify({ id: n, method, params })); });
  await send('Page.enable');
  await send('Page.navigate', { url: new URL('tools/follow-harness.html', base).href });
  let result = null;
  for (let i = 0; i < 60 && !result; i++) {
    await sleep(500);
    const answer = await send('Runtime.evaluate', { expression: 'JSON.stringify(window.result || null)', returnByValue: true });
    result = JSON.parse(answer.result?.result?.value || 'null');
  }
  ws.close();
  if (!result) throw new Error('the harness gave no result');
  for (const c of result) console.log(`${c.ok ? 'ok  ' : 'FAIL'} ${c.name}${c.ok ? '' : `  (saw ${JSON.stringify(c.seen)})`}`);
  failed = result.some((c) => !c.ok);
  console.log(failed ? 'some checks failed' : `${result.length} checks pass`);
} catch (problem) {
  console.log('failed:', problem.message);
} finally {
  child.kill();
  process.exitCode = failed ? 1 : 0;
}
