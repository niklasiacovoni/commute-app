// Walks through the app in a hidden Edge at iPhone size, with a pretend position by Odenplan and SL's real data,
// prints what each step showed and saves pictures. Windows only (uses Edge); nothing shows on screen.
// node tools/check-flow.mjs <url> <folder for pictures> [light|dark]
import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const [url, out, scheme = 'light'] = process.argv.slice(2);
mkdirSync(out, { recursive: true });
const port = 9500 + Math.floor(Math.random() * 300);
const child = spawn('C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${mkdtempSync(join(tmpdir(), 'flow-'))}`, '--no-first-run', '--disable-extensions', '--window-size=390,844', 'about:blank'], { stdio: 'ignore' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
try {
  let wsUrl;
  for (let i = 0; i < 40 && !wsUrl; i++) { try { const l = await (await fetch(`http://127.0.0.1:${port}/json`)).json(); wsUrl = l.find((t) => t.type === 'page')?.webSocketDebuggerUrl; } catch {} if (!wsUrl) await sleep(250); }
  const ws = new WebSocket(wsUrl); await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  let id = 0; const pending = new Map(); const errors = [];
  ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text); if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error') errors.push(m.params.entry.text + ' ' + (m.params.entry.url || '')); };
  const send = (method, params = {}) => new Promise((r) => { const n = ++id; pending.set(n, r); ws.send(JSON.stringify({ id: n, method, params })); });
  const run = async (expression) => { const r = await send('Runtime.evaluate', { expression: `(async () => { ${expression} })()`, awaitPromise: true, returnByValue: true }); if (r.result?.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description || 'eval failed'); return r.result?.result?.value; };
  const shot = async (name) => { const s = await send('Page.captureScreenshot', { format: 'png' }); writeFileSync(join(out, `${name}.png`), Buffer.from(s.result.data, 'base64')); };
  await send('Page.enable'); await send('Runtime.enable'); await send('Log.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: scheme }] });
  await send('Browser.grantPermissions', { permissions: ['geolocation'] });
  await send('Emulation.setGeolocationOverride', { latitude: 59.3446, longitude: 18.0553, accuracy: 12 });
  await send('Page.navigate', { url }); await sleep(1800);
  const report = {};
  await shot('1-start');
  report.start = await run(`return document.getElementById('s-start').innerText.replace(/\\n+/g, ' | ')`);
  await run(`document.querySelectorAll('#ft-start .ft-row')[1].click(); const i = document.getElementById('i-place'); i.value = 'oden'; i.dispatchEvent(new Event('input')); await new Promise(r => setTimeout(r, 1500));`);
  await shot('2-typing');
  report.hits = await run(`return [...document.querySelectorAll('#place-list .place')].map(r => r.innerText.replace(/\\n+/g, ' | '))`);
  await run(`const i = document.getElementById('i-place'); i.value = 'slussen'; i.dispatchEvent(new Event('input')); await new Promise(r => setTimeout(r, 1500)); document.querySelector('#place-list .place').click(); await new Promise(r => setTimeout(r, 4000));`);
  await shot('3-results');
  report.trips = await run(`return [...document.querySelectorAll('#trips .trip')].map(t => t.innerText.replace(/\\n+/g, ' '))`);
  await run(`[...document.querySelectorAll('#trips .more')].pop().click(); await new Promise(r => setTimeout(r, 3500));`);
  report.afterLater = await run(`return [...document.querySelectorAll('#trips .trip')].map(t => t.querySelector('.clock b').textContent)`);
  await run(`document.querySelector('#trips .more').click(); await new Promise(r => setTimeout(r, 3500));`);
  report.afterEarlier = await run(`return [...document.querySelectorAll('#trips .trip')].map(t => t.querySelector('.clock b').textContent)`);
  await run(`document.getElementById('b-when-results').click(); await new Promise(r => setTimeout(r, 300)); document.querySelector('[data-when=arr]').click(); document.getElementById('i-date').value = '2026-12-21'; document.getElementById('i-date').dispatchEvent(new Event('change')); document.getElementById('i-time').value = '09:00'; document.getElementById('i-time').dispatchEvent(new Event('change')); await new Promise(r => setTimeout(r, 200));`);
  await shot('4-when');
  await run(`document.getElementById('b-when-done').click(); await new Promise(r => setTimeout(r, 4000));`);
  report.whenLabel = await run(`return document.getElementById('b-when-results').innerText`);
  report.arriveBy9 = await run(`return [...document.querySelectorAll('#trips .trip')].map(t => [...t.querySelectorAll('.clock b')].map(b => b.textContent).join('→'))`);
  await run(`document.querySelector('#ft-results .ft-swap').click(); await new Promise(r => setTimeout(r, 4000));`);
  report.swapped = await run(`return [...document.querySelectorAll('#ft-results .ft-row')].map(r => r.innerText.replace(/\\n+/g, ' ')).join(' / ') + ' :: ' + [...document.querySelectorAll('#trips .trip')].map(t => t.innerText.replace(/\\n+/g, ' ')).join(' ## ')`);
  await shot('5-swapped');
  await run(`document.querySelectorAll('#ft-results .ft-row')[1].click(); await new Promise(r => setTimeout(r, 300));`);
  report.editTo = await run(`return [...document.querySelectorAll('.screen')].filter(s => !s.hidden).map(s => s.id).join(',') + ' :: ' + document.getElementById('place-list').innerText.replace(/\\n+/g, ' | ')`);
  await shot('6-place-start');
  await run(`const i = document.getElementById('i-place'); i.value = 'sveavägen 44'; i.dispatchEvent(new Event('input')); await new Promise(r => setTimeout(r, 1500));`);
  report.address = await run(`return [...document.querySelectorAll('#place-list .place')].map(r => r.innerText.replace(/\\n+/g, ' | '))`);
  await run(`document.querySelector('#place-list .place').click(); await new Promise(r => setTimeout(r, 4500));`);
  report.afterAddress = await run(`return [...document.querySelectorAll('.screen')].filter(s => !s.hidden).map(s => s.id).join(',') + ' :: ' + [...document.querySelectorAll('#ft-results .ft-row')].map(r => r.innerText.replace(/\\n+/g, ' ')).join(' / ') + ' :: ' + document.getElementById('trips').innerText.replace(/\\n+/g, ' ').slice(0, 200)`);
  await shot('7-address');
  await run(`history.back(); await new Promise(r => setTimeout(r, 500));`);
  report.backTo = await run(`return [...document.querySelectorAll('.screen')].filter(s => !s.hidden).map(s => s.id).join(',') + ' go=' + !document.getElementById('b-go').hidden`);
  await shot('8-start-filled');
  report.layout = await run(`return { overflowX: document.documentElement.scrollWidth > innerWidth, w: innerWidth }`);
  report.errors = errors;
  console.log(JSON.stringify(report, null, 1));
  ws.close();
} catch (e) { console.log('failed:', e.message); } finally { child.kill(); }
