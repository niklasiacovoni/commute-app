// Walks through the app in a hidden Edge at iPhone size, with a pretend position by Odenplan and SL's real data,
// prints what each step showed and saves pictures. Windows only (uses Edge); nothing shows on screen.
// node tools/check-changes.mjs <url> <folder for pictures> [light|dark]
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
  const wait = `const wait = (ms) => new Promise(r => setTimeout(r, ms));`;
  const place = async (row, text) => run(`${wait} document.querySelectorAll('#ft-start .ft-row')[${row}].click(); await wait(300); const i = document.getElementById('i-place'); i.value = ${JSON.stringify(text)}; i.dispatchEvent(new Event('input')); await wait(1800); document.querySelector('#place-list .place').click(); await wait(700); if (document.getElementById('s-start').hidden) { history.back(); await wait(500); }`);
  // Gustavsbergs centrum to Odenplan, there by 09:30 on the day given: a bus, then the metro.
  await place(0, 'gustavsbergs centrum');
  await place(1, 'odenplan');
  await run(`${wait} document.getElementById('b-when-start').click(); await wait(300); document.querySelector('[data-when=arr]').click(); const d = document.getElementById('i-date'); d.value = ${JSON.stringify(process.argv[5] || '2026-12-21')}; d.dispatchEvent(new Event('change')); const t = document.getElementById('i-time'); t.value = '09:30'; t.dispatchEvent(new Event('change')); document.getElementById('b-when-done').click(); await wait(400); document.getElementById('b-go').click(); await wait(5000);`);
  const rows = `[...document.querySelectorAll('#trips .trip')].map(t => t.innerText.replace(/\\n+/g, ' | '))`;
  report.sl = await run(`return { pickShown: !document.getElementById('changes-pick').hidden, rows: ${rows} }`);
  await shot('c1-sl');
  await run(`${wait} document.querySelector('[data-changes=all]').click(); await wait(600);`);
  report.loading = await run(`return document.getElementById('trips').innerText.slice(0, 60)`);
  await run(`${wait} for (let i = 0; i < 60 && !document.querySelector('#trips .trip .trip-changes'); i++) await wait(500);`);
  report.all = await run(`return { head: (document.querySelector('#trips .col-head') || {}).innerText, rows: ${rows} }`);
  await shot('c2-all');
  await run(`${wait} window.scrollTo(0, 500); await wait(200);`);
  await shot('c2b-all-lower');
  await run(`${wait} window.scrollTo(0, 0); document.querySelector('#trips .trip .trip-changes').closest('.trip').click(); await wait(1500);`);
  const tripState = `({ hero: document.getElementById('trip-hero').innerText.replace(/\\n+/g, ' '), summary: document.getElementById('trip-summary').textContent, change: [...document.querySelectorAll('#trip-legs .change')].map(c => c.innerText.replace(/\\n+/g, ' | ')), picked: [...document.querySelectorAll('.change-option')].map(o => o.getAttribute('aria-pressed')).join(','), legs: [...document.querySelectorAll('#trip-legs > .leg-card')].map(l => l.innerText.replace(/\\n+/g, ' | ').slice(0, 70)) })`;
  report.trip = await run(`return ${tripState}`);
  await run(`document.querySelector('#trip-legs .change').scrollIntoView({ block: 'center' });`);
  await shot('c3-trip');
  await run(`${wait} document.querySelectorAll('.change-option')[2].click(); await wait(1500);`);
  report.afterPick = await run(`return ${tripState}`);
  await run(`${wait} [...document.querySelectorAll('#trip-legs .change .link')].pop().click(); await wait(600);`);
  report.board = await run(`return { screen: [...document.querySelectorAll('.screen')].filter(s => !s.hidden).map(s => s.id).join(','), title: document.getElementById('change-title').textContent, rows: [...document.querySelectorAll('#change-board > *')].map(r => (r.className.includes('arrive') ? 'IN  ' : (r.getAttribute('aria-pressed') === 'true' ? ' >> ' : '    ')) + r.innerText.replace(/\\n+/g, ' ')) }`);
  await shot('c4-change');
  // Take the first departure under the first arrival: another bus and another train than the open trip.
  await run(`${wait} document.querySelector('#change-board .board-leave').click(); await wait(2500);`);
  report.afterBoard = await run(`return Object.assign({ screen: [...document.querySelectorAll('.screen')].filter(s => !s.hidden).map(s => s.id).join(',') }, ${tripState})`);
  await run(`${wait} history.back(); await wait(700); document.querySelector('[data-changes=sl]').click(); await wait(500);`);
  report.backToSl = await run(`return { screen: [...document.querySelectorAll('.screen')].filter(s => !s.hidden).map(s => s.id).join(','), rows: document.querySelectorAll('#trips .trip').length, more: document.querySelectorAll('#trips .more').length, stored: localStorage.getItem('allChanges') }`);
  report.layout = await run(`return { overflowX: document.documentElement.scrollWidth > innerWidth }`);
  report.errors = errors;
  console.log(JSON.stringify(report, null, 1));
  ws.close();
} catch (e) { console.log('failed:', e.message); } finally { child.kill(); }
