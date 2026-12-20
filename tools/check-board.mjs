// Walks through the app in a hidden Edge at iPhone size, with a pretend position by Odenplan and SL's real data,
// prints what each step showed and saves pictures. Windows only (uses Edge); nothing shows on screen.
// node tools/check-board.mjs <url> <folder for pictures> [light|dark]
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
  // A saved commute from Nacka Forum to Östermalmstorg, then a second start and the board are added by hand.
  await run(`const stop = (ref, name, town, lat, lon, modes) => ({ key: 'sl:' + ref, kind: 'stop', name, town, lat, lon, modes, ref }); const forum = stop('9091001000004040', 'Nacka Forum', 'Nacka', 59.308567, 18.165444, ['bus']); const oster = stop('9091001000009206', 'Östermalmstorg', 'Stockholm', 59.336369, 18.08005, ['metro', 'bus']); localStorage.setItem('savedTrips', JSON.stringify([{ id: '1', name: 'Nacka Forum → Östermalmstorg', from: forum, to: oster }])); location.reload();`);
  await new Promise((r) => setTimeout(r, 2500));
  report.before = await run(`return { boards: document.querySelectorAll('#boards .board-box').length, cards: [...document.querySelectorAll('#saved-list .saved-card')].map(c => c.innerText.replace(/\\n+/g, ' | ')) }`);
  await run(`${wait} document.getElementById('b-saved-edit').click(); await wait(400); [...document.querySelectorAll('#saved-edit .edit-extra button')].pop().click(); await wait(400); const i = document.getElementById('i-place'); i.value = 'Lillängen'; i.dispatchEvent(new Event('input')); await wait(1800);`);
  report.search = await run(`return { title: document.getElementById('place-title').textContent, hits: [...document.querySelectorAll('#place-list .place')].slice(0, 3).map(r => r.innerText.replace(/\\n+/g, ' | ')) }`);
  await run(`${wait} document.querySelector('#place-list .place').click(); await wait(700); document.querySelector('#saved-edit .check input').click(); await wait(200);`);
  report.edit = await run(`return { screen: [...document.querySelectorAll('.screen')].filter(s => !s.hidden).map(s => s.id).join(','), route: document.querySelector('#saved-edit .edit-route').textContent, chips: [...document.querySelectorAll('#saved-edit .start-chip')].map(c => c.textContent), stored: JSON.parse(localStorage.getItem('savedTrips')).map(t => ({ more: (t.more || []).map(p => p.name), board: t.board })) }`);
  await shot('d1-edit');
  await run(`${wait} history.back(); for (let n = 0; n < 80 && !document.querySelector('#boards .board-row') && !/Inga avg|kunde inte/.test(document.getElementById('boards').innerText); n++) await wait(500); await wait(400);`);
  report.board = await run(`return { title: (document.querySelector('#boards h2') || {}).textContent, sub: (document.querySelector('#boards .board-sub') || {}).textContent, head: (document.querySelector('#boards .col-head') || {}).innerText, rows: [...document.querySelectorAll('#boards .board-row')].map(r => r.innerText.replace(/\\n+/g, ' | ')), status: [...document.querySelectorAll('#boards .status')].map(s => s.innerText), more: (document.querySelector('#boards .more') || {}).innerText || null, savedShown: !document.getElementById('saved').hidden, savedCards: document.querySelectorAll('#saved-list .saved-card').length }`);
  await shot('d2-board');
  if (await run(`return Boolean(document.querySelector('#boards .board-row'))`)) {
    await run(`${wait} const row = [...document.querySelectorAll('#boards .board-row')].find(r => /Lillängen/.test(r.innerText)) || document.querySelector('#boards .board-row'); row.click(); await wait(1800);`);
    report.trip = await run(`return { screen: [...document.querySelectorAll('.screen')].filter(s => !s.hidden).map(s => s.id).join(','), route: document.getElementById('trip-route').textContent, hero: document.getElementById('trip-hero').innerText.replace(/\\n+/g, ' '), summary: document.getElementById('trip-summary').textContent, change: [...document.querySelectorAll('#trip-legs .change')].map(c => c.innerText.replace(/\\n+/g, ' | ').slice(0, 200)), note: (document.querySelector('.walk-note') || {}).innerText || null }`);
    await shot('d3-trip');
    if (await run(`return Boolean(document.querySelector('#trip-legs .change .link'))`)) {
      await run(`${wait} [...document.querySelectorAll('#trip-legs .change .link')].pop().click(); await wait(600);`);
      report.change = await run(`return { title: document.getElementById('change-title').textContent, rows: document.querySelectorAll('#change-board > *').length, arrivals: [...document.querySelectorAll('#change-board .board-arrive')].map(r => r.innerText.replace(/\\n+/g, ' ')) }`);
      await run(`${wait} history.back(); await wait(600);`);
    }
    await run(`${wait} history.back(); await wait(900);`);
    report.backOnStart = await run(`return { screen: [...document.querySelectorAll('.screen')].filter(s => !s.hidden).map(s => s.id).join(','), rows: document.querySelectorAll('#boards .board-row').length }`);
  }
  report.layout = await run(`return { overflowX: document.documentElement.scrollWidth > innerWidth }`);
  report.errors = errors;
  console.log(JSON.stringify(report, null, 1));
  ws.close();
} catch (e) { console.log('failed:', e.message); } finally { child.kill(); }
