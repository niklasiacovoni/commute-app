// Walks through the app in a hidden Edge at iPhone size, with a pretend position by Odenplan and SL's real data,
// prints what each step showed and saves pictures. Windows only (uses Edge); nothing shows on screen.
// node tools/check-backup.mjs <url> <folder for pictures> [light|dark]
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
  // Two saved commutes, a latest place and two made-up keys, then the app started again with them.
  await run(`const here = { key: 'here', kind: 'here', name: 'Min plats', town: '', modes: [] }; const slussen = { key: 'sl:9192', kind: 'stop', name: 'Slussen', town: 'Stockholm', lat: 59.3195, lon: 18.0722, modes: ['metro', 'bus'], ref: '9192' }; const oden = { key: 'sl:9117', kind: 'stop', name: 'Odenplan', town: 'Stockholm', lat: 59.3429, lon: 18.0497, modes: ['metro'], ref: '9117' }; localStorage.setItem('savedTrips', JSON.stringify([{ id: '1', name: 'Jobbet', from: here, to: slussen }, { id: '2', name: 'Hem', from: slussen, to: oden }])); localStorage.setItem('latestPlaces', JSON.stringify([slussen, oden])); localStorage.setItem('googleKey', JSON.stringify('made-up-google-key-0123456789')); localStorage.setItem('trafiklabKey', JSON.stringify('made-up-trafiklab-key-0123')); location.reload();`);
  await new Promise((r) => setTimeout(r, 2500));
  const saveFile = async (withKeys) => run(`${wait} window.__files = []; const real = URL.createObjectURL; URL.createObjectURL = (f) => { window.__files.push(f); return real(f); }; document.getElementById('b-settings').click(); await wait(400); const box = document.getElementById('i-backup-keys'); if (box.checked !== ${withKeys}) box.click(); document.getElementById('b-backup-save').click(); await wait(500); const f = window.__files[0]; window.__text = await f.text(); return { name: f.name, noteShown: !document.getElementById('backup-keys-note').hidden, status: document.getElementById('backup-status').textContent, hasKeys: window.__text.includes('made-up'), trips: JSON.parse(window.__text).savedTrips.length, kind: JSON.parse(window.__text).kind }`);
  report.saveWithout = await saveFile(false);
  report.saveWith = await saveFile(true);
  await run(`document.getElementById('settings').scrollIntoView(); document.getElementById('g-backup').scrollIntoView();`);
  await shot('b1-saved-file');
  const pick = async (expr) => run(`${wait} const file = new File([${expr}], 'pendla.json', { type: 'application/json' }); const dt = new DataTransfer(); dt.items.add(file); const input = document.getElementById('i-backup-file'); input.files = dt.files; input.dispatchEvent(new Event('change')); await wait(400); return { confirm: document.getElementById('backup-confirm').hidden ? null : document.getElementById('backup-found').textContent, status: document.getElementById('backup-status').hidden ? null : document.getElementById('backup-status').textContent }`);
  report.wrongFile = await pick(`'{"hello":1}'`);
  report.notJson = await pick(`'<html>'`);
  // The phone is new: nothing on it. Then the file with keys is read in.
  await run(`const text = window.__text; localStorage.clear(); sessionStorage.setItem('file', text); location.reload();`);
  await new Promise((r) => setTimeout(r, 2500));
  report.emptyStart = await run(`return { cards: document.querySelectorAll('#saved-list .saved-card').length, empty: !document.getElementById('saved-empty').hidden }`);
  await run(`${wait} document.getElementById('b-settings').click(); await wait(400); document.getElementById('g-backup').scrollIntoView();`);
  report.picked = await pick(`sessionStorage.getItem('file')`);
  await shot('b2-question');
  await run(`${wait} document.getElementById('b-backup-cancel').click(); await wait(200);`);
  report.afterCancel = await run(`return { confirmHidden: document.getElementById('backup-confirm').hidden, stored: localStorage.getItem('savedTrips') }`);
  report.pickedAgain = await pick(`sessionStorage.getItem('file')`);
  await run(`${wait} document.getElementById('b-backup-use').click(); await wait(400);`);
  await shot('b3-read-in');
  report.afterUse = await run(`return { status: document.getElementById('backup-status').textContent, saved: JSON.parse(localStorage.getItem('savedTrips')).map(t => t.name), latest: JSON.parse(localStorage.getItem('latestPlaces')).map(p => p.name), keysBack: [JSON.parse(localStorage.getItem('googleKey')).length, JSON.parse(localStorage.getItem('trafiklabKey')).length], keyField: document.getElementById('i-key').value.length, latestFact: document.getElementById('f-latest').textContent }`);
  await run(`${wait} document.getElementById('b-close').click(); await wait(3500);`);
  await shot('b4-start-after');
  report.startAfter = await run(`return [...document.querySelectorAll('#saved-list .saved-card')].map(c => c.innerText.replace(/\\n+/g, ' | '))`);
  report.errors = errors;
  console.log(JSON.stringify(report, null, 1));
  ws.close();
} catch (e) { console.log('failed:', e.message); } finally { child.kill(); }
