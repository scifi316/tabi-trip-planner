// 2.7.0 (TA-78): opening the app from the phone (sw.js), the server's side of it, and Back closing cards.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { createBackstack } from '../public/js/backstack.js';
const { openDb } = await import('../server/db.js');
const { createBlobStore } = await import('../server/blobs.js');
const { createApp } = await import('../server/app.js');
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SW = fs.readFileSync(path.join(ROOT, 'public/sw.js'), 'utf8');
const tick = (ms = 5) => new Promise((r) => setTimeout(r, ms));

// ---------- the service worker, with pretend caches and a pretend server ----------
function worker(server, { stores = new Map(), waitScale = 0.01, storage = null } = {}) {
  const keyOf = (r) => { const u = new URL(typeof r === 'string' ? r : r.url, 'https://tabi.test'); return u.pathname + u.search; };
  const cache = (m) => ({ match: async (r) => m.get(keyOf(r))?.clone(), put: async (r, res) => { m.set(keyOf(r), res); } });
  const caches = {
    open: async (n) => { if (!stores.has(n)) stores.set(n, new Map()); return cache(stores.get(n)); },
    has: async (n) => stores.has(n), keys: async () => [...stores.keys()], delete: async (n) => stores.delete(n),
    match: async (r) => { for (const m of stores.values()) { const h = m.get(keyOf(r)); if (h) return h.clone(); } },
  };
  if (storage) for (const k of Object.keys(caches)) caches[k] = storage; // the phone's storage failing, or never answering
  const on = {}, asked = [];
  const ctx = vm.createContext({ caches, Response, Request, URL, AbortSignal, console, Promise,
    setTimeout: (f, ms) => setTimeout(f, ms * waitScale), clearTimeout,
    fetch: async (r) => { const k = keyOf(r); asked.push(k); return server(k); },
    self: { addEventListener: (t, f) => { on[t] = f; }, location: { origin: 'https://tabi.test' }, skipWaiting: async () => {}, clients: { claim: async () => {} }, registration: {}, navigator: {} } });
  vm.runInContext(SW, ctx);
  const fire = async (type, extra = {}) => {
    const waits = []; let answer;
    on[type]({ ...extra, waitUntil: (p) => waits.push(p), respondWith: (p) => { answer = p; } });
    const res = await answer;
    return { res, settled: (async () => { for (let i = 0; i < waits.length; i++) await waits[i]; })() };
  };
  const get = (p, mode = 'cors') => fire('fetch', { request: { url: `https://tabi.test${p}`, method: 'GET', mode } });
  return { fire, get, asked, stores };
}
const file = (build, k) => new Response(`${build} ${k}`, { headers: { 'X-Tabi-Build': build } });

test('a saved version opens without asking the server for anything but the page', async () => {
  const w = worker((k) => file('1', k));
  await (await w.fire('install')).settled;
  w.asked.length = 0;
  const page = await w.get('/', 'navigate');
  assert.equal(await page.res.text(), '1 /'); await page.settled;
  assert.equal(await (await w.get('/js/main.js')).res.text(), '1 /js/main.js');
  assert.deepEqual(w.asked, ['/']);
});

test('an update: the new page gets only new files, and the old version goes once the new one is saved', async () => {
  let live = '1';
  const w = worker((k) => file(live, k));
  await (await w.fire('install')).settled;
  live = '2';
  const page = await w.get('/', 'navigate');
  assert.equal(await page.res.text(), '2 /');
  assert.equal(await (await w.get('/js/store.js')).res.text(), '2 /js/store.js', 'not version 1’s, though that is saved');
  await page.settled;
  assert.deepEqual([...w.stores.keys()].filter((k) => /shell/.test(k)).sort(), ['tabi-shell-2', 'tabi-shell-meta']);
  w.asked.length = 0;
  assert.equal(await (await w.get('/js/store.js')).res.text(), '2 /js/store.js');
  assert.deepEqual(w.asked, []);
});

test('files from another version, or a missing one, never count as saved', async () => {
  const w = worker((k) => (k === '/js/map.js' ? file('0', k) : file('1', k))); // a backup server a version behind answered one
  await (await w.fire('install')).settled;
  assert.ok(!w.stores.get('tabi-shell-1').has('/__saved')); assert.ok(!w.stores.get('tabi-shell-1').has('/js/map.js'));
  w.asked.length = 0;
  await w.get('/js/main.js');
  assert.deepEqual(w.asked, ['/js/main.js'], 'so the app still loads from the server');
});

test('no connection, or a server that hangs: the saved page and files, also after the worker restarts', async () => {
  const a = worker((k) => file('1', k));
  await (await a.fire('install')).settled;
  const off = worker(() => { throw new TypeError('offline'); }, { stores: a.stores });
  assert.equal(await (await off.get('/', 'navigate')).res.text(), '1 /index.html');
  assert.equal(await (await off.get('/js/chat.js')).res.text(), '1 /js/chat.js');
  let answer; const slow = worker((k) => (k === '/' ? new Promise((r) => { answer = () => r(file('2', k)); }) : file('2', k)), { stores: a.stores });
  assert.equal(await (await slow.get('/', 'navigate')).res.text(), '1 /index.html', 'opened from the phone');
  answer(); await tick();
  assert.equal(await (await slow.get('/js/ui.js')).res.text(), '1 /js/ui.js', 'the late answer doesn’t mix version 2 into it');
});

test('TA-82: storage that fails or never answers doesn’t stop Tabi opening, or a new worker taking over', async () => {
  for (const [how, storage] of [['fails', () => Promise.reject(new Error('storage lost'))], ['hangs', () => new Promise(() => {})]]) {
    const w = worker((k) => file('1', k), { storage });
    await (await w.fire('install')).settled;
    assert.equal(await (await w.get('/', 'navigate')).res.text(), '1 /', how);
    for (const f of ['/js/main.js', '/js/ui.js']) assert.equal(await (await w.get(f)).res.text(), `1 ${f}`, how);
  }
});

test('TA-82: the page repairs itself if the app doesn’t start, without looping', () => {
  const html = fs.readFileSync(path.join(ROOT, 'public/index.html'), 'utf8'), main = fs.readFileSync(path.join(ROOT, 'public/js/main.js'), 'utf8');
  assert.match(html, /<script type="module" src="\/js\/main\.js" onerror="tabiRescue\(\)">/);
  assert.ok(html.indexOf('window.tabiRescue') < html.indexOf('src="/js/main.js"')); assert.match(html, /last < 600000\) return/);
  assert.match(main, /window\.tabiStarted = true;[^\n]*\nboot\(\);/);
});

test('every module of the app is in the saved list, and everything in the list exists', () => {
  const list = [...SW.slice(SW.indexOf('const SHELL'), SW.indexOf('];')).matchAll(/'(\/[^']*)'/g)].map((m) => m[1]);
  for (const f of list) if (f !== '/' && !f.startsWith('/vendor/')) assert.ok(fs.existsSync(path.join(ROOT, 'public', f)), `${f} is gone: the app could never be saved in full`);
  for (const dir of ['js', 'js/games']) for (const f of fs.readdirSync(path.join(ROOT, 'public', dir))) if (/\.js$/.test(f) && f !== 'dev.js') assert.ok(list.includes(`/${dir}/${f}`), `/${dir}/${f} isn’t saved for offline`);
});

// ---------- the server's side ----------
let app, db, base; const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'tabi-shell-test-'));
before(async () => { db = openDb(DIR); app = createApp({ db, blobs: createBlobStore(DIR, null), root: ROOT, dataDir: DIR, env: { ...process.env, DEV_KEY: '' } }); await new Promise((r) => app.server.listen(0, r)); base = `http://127.0.0.1:${app.server.address().port}`; });
after(async () => { await app.close(); db.close(); fs.rmSync(DIR, { recursive: true, force: true }); });

test('files say which version they are, unchanged ones aren’t sent again, and the page asks for its modules at once', async () => {
  const page = await fetch(`${base}/`), html = await page.text(), build = page.headers.get('x-tabi-build');
  assert.ok(html.includes(`content="${build}"`)); assert.ok(!html.includes('{{'));
  const pre = [...html.matchAll(/modulepreload" href="([^"]+)"/g)].map((m) => m[1]);
  for (const f of ['/js/main.js', '/js/store.js', '/js/map.js', '/js/chat.js', '/js/games/golf.js', '/vendor/maplibre-gl/maplibre-gl.mjs']) assert.ok(pre.includes(f), f);
  for (const f of pre) assert.equal((await fetch(base + f, { method: 'HEAD' })).status, 200, f);
  for (const f of ['/js/ui.js', '/app.css', '/', '/vendor/maplibre-gl/maplibre-gl.css', '/icons/icon-192.png']) {
    const r = await fetch(base + f); await r.arrayBuffer();
    assert.equal(r.headers.get('x-tabi-build'), build, f);
    const again = await fetch(base + f, { headers: { 'If-None-Match': r.headers.get('etag') } });
    assert.equal(again.status, 304, f); assert.equal(again.headers.get('x-tabi-build'), build);
    assert.equal((await fetch(base + f, { headers: { 'If-None-Match': 'W/"other"' } })).status, 200);
  }
  assert.equal((await fetch(`${base}/manifest.webmanifest`)).headers.get('x-tabi-build'), build);
});

// ---------- Back ----------
function browser() {
  const entries = [null]; let i = 0; const pops = [];
  const win = { history: { get state() { return entries[i]; }, pushState: (s) => { entries.splice(++i); entries.push(s); }, replaceState: (s) => { entries[i] = s; },
    back: () => setTimeout(() => { if (i > 0) { i--; pops.forEach((f) => f()); } else win.left = true; }, 0) },
  addEventListener: (t, f) => pops.push(f), setTimeout: (f) => setTimeout(f, 1), clearTimeout, left: false };
  return { win, at: () => i };
}
const back = async (b) => { b.win.history.back(); await tick(15); };

test('Back closes the top card, then the next, then leaves', async () => {
  const b = browser(), s = createBackstack(b.win), closed = [];
  for (const n of ['settings page', 'sheet']) { const done = s.open(() => { closed.push(n); done(); }); }
  await back(b); assert.deepEqual(closed, ['sheet']);
  await back(b); assert.deepEqual(closed, ['sheet', 'settings page']); assert.equal(b.win.left, false);
  await back(b); assert.equal(b.win.left, true);
});
test('a card closed with its X leaves no dead Back press, also when another opens straight after', async () => {
  const b = browser(), s = createBackstack(b.win); let shut = 0;
  s.open(() => {})(); await tick(20); assert.equal(b.at(), 0);
  s.open(() => {})(); const done = s.open(() => { shut++; done(); }); await tick(20);
  assert.equal(b.at(), 1); assert.equal(s.count(), 1);
  await back(b); assert.equal(shut, 1); assert.equal(b.at(), 0);
  await back(b); assert.equal(b.win.left, true);
});
test('a card over a conversation: Back closes the card and stays in the conversation', async () => {
  const b = browser(), s = createBackstack(b.win); let shut = 0;
  b.win.history.pushState({ chat: 'trip' });
  const done = s.open(() => { shut++; done(); });
  await back(b); assert.equal(shut, 1); assert.deepEqual(b.win.history.state, { chat: 'trip' });
});

test('TA-82: the server stops even with a developer console open', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tabi-stop-test-')), d = openDb(dir);
  const a = createApp({ db: d, blobs: createBlobStore(dir, null), root: ROOT, dataDir: dir, env: { ...process.env, DEV_KEY: 'k' } });
  await new Promise((r) => a.server.listen(0, r));
  const at = `http://127.0.0.1:${a.server.address().port}`, cookie = (await fetch(`${at}/dev?devkey=k`, { redirect: 'manual' })).headers.getSetCookie()[0].split(';')[0];
  const stream = await fetch(`${at}/api/dev/stream`, { headers: { cookie } }); assert.equal(stream.status, 200);
  stream.body.getReader().read().catch(() => {}); // stays open
  assert.equal(await Promise.race([a.close().then(() => 'stopped'), new Promise((r) => setTimeout(() => r('still waiting'), 3000))]), 'stopped');
  d.close(); fs.rmSync(dir, { recursive: true, force: true });
});

test('TA-82: "Not found" never traps someone who belongs: signed in, or let into the console before', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tabi-gate-test-')), d = openDb(dir), env = { ...process.env, DEV_KEY: 'dk', ACCESS_KEY: 'ak' };
  const a = createApp({ db: d, blobs: createBlobStore(dir, null), root: ROOT, dataDir: dir, env });
  await new Promise((r) => a.server.listen(0, r)); const at = `http://127.0.0.1:${a.server.address().port}`; let ip = 1;
  const go = (u, cookie = '', o = {}) => fetch(at + u, { redirect: 'manual', ...o, headers: { cookie, 'CF-Connecting-IP': `10.1.0.${ip}`, ...o.headers } });
  const jar = (r) => Object.fromEntries(r.headers.getSetCookie().map((c) => [c.slice(0, c.indexOf('=')), c.split(';')[0]])), age = (r, n) => +(r.headers.getSetCookie().find((c) => c.startsWith(`${n}=`)) || '').match(/Max-Age=(\d+)/)?.[1];
  // A stranger sees nothing, whatever they send
  for (const u of ['/', '/dev', '/dev?devkey=no', '/js/main.js', '/api/status']) assert.equal((await go(u)).status, 404, u);
  assert.equal((await go('/dev', 'tabi_session=made-up; tabi_dev=made-up; tabi_gate=made-up')).status, 404);
  const gate = jar(await go('/?key=ak')).tabi_gate;
  const setup = await go('/api/setup', gate, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ tripName: 'T', name: 'Kenny', password: 'secret123' }) }), kenny = jar(setup).tabi_session;
  const code = JSON.parse(d.prepare("SELECT value FROM settings WHERE key = 'trip'").get().value).joinCode;
  const sam = jar(await go('/api/join', gate, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code, name: 'Sam', password: 'secret123' }) })).tabi_session;
  // Signed in, without the private-link cookie or with an old one: in, and given a new one
  for (const c of [sam, `${sam}; tabi_gate=old`]) { const r = await go('/', c); assert.equal(r.status, 200); assert.equal(jar(r).tabi_gate, gate); }
  d.prepare("UPDATE users SET removed_at = 1 WHERE name = 'Sam'").run(); assert.equal((await go('/', sam)).status, 404, 'not once they\u2019ve been removed'); d.prepare('UPDATE users SET removed_at = NULL').run();
  // The console: each visit renews it; once it has run out, a box for the key, but only for a device let in before or an admin
  const un = jar(await go('/dev?devkey=dk')); const visit = await go('/dev', un.tabi_dev); assert.equal(visit.status, 200); assert.equal(age(visit, 'tabi_dev'), 30 * 86400);
  for (const c of [un.tabi_dev_seen, `${un.tabi_dev_seen}; tabi_dev=old`, kenny]) { const r = await go('/dev', c); assert.equal(r.status, 403); assert.match(await r.text(), /name="devkey"/); }
  assert.equal((await go('/dev', sam)).status, 404, 'an ordinary member doesn\u2019t learn it exists'); assert.equal((await go('/api/dev/people', un.tabi_dev_seen)).status, 404, 'and the box opens nothing by itself');
  const send = (key, o = {}) => go('/dev', un.tabi_dev_seen, { method: 'POST', body: new URLSearchParams({ devkey: key }), headers: { 'Content-Type': 'application/x-www-form-urlencoded', ...o } });
  const no = await send('nope'); assert.equal(no.status, 403); assert.match(await no.text(), /isn\u2019t right/); assert.equal((await send('dk', { Origin: 'https://evil.example' })).status, 403);
  const yes = await send('dk'); assert.equal(yes.status, 303); assert.equal(yes.headers.get('location'), '/dev'); assert.equal((await go('/dev', jar(yes).tabi_dev)).status, 200);
  ip = 2; let last; for (let i = 0; i < 40 && last !== 429; i++) last = (await send('guess')).status; assert.equal(last, 429, 'guessing is limited');
  await a.close(); d.close(); fs.rmSync(dir, { recursive: true, force: true });
});

test('TA-84: on a computer, picking a Settings page only swaps the page: nothing is rebuilt or scrolled away', () => {
  const js = fs.readFileSync(path.join(ROOT, 'public/js/settings.js'), 'utf8'), css = fs.readFileSync(path.join(ROOT, 'public/app.css'), 'utf8');
  const open = js.slice(js.indexOf('export function openSettingsPage'), js.indexOf('function showPage'));
  assert.match(open, /if \(wideScreen\(\)[^{]*\{[^}]*showPage\(root\(\)\);[^}]*return;\s*\}/); assert.ok(open.indexOf('return;\n  }') < open.indexOf('render()'));
  assert.doesNotMatch(js.slice(js.indexOf('function showPage'), js.indexOf('function showMenu')), /innerHTML|render\(/);
  assert.match(css, /\.set-menu, \.set-detail \{ overflow-y: auto; scrollbar-gutter: stable;/, 'separate scrolling, with room kept for the scrollbar');
});
