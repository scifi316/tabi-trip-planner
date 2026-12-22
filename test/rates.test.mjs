// TA-74: exchange rates when Frankfurter is down. The expense form gets the last saved rate, marked as
// saved, and is only asked to type one in when there's nothing saved. Frankfurter is stubbed.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const { openDb } = await import('../server/db.js');
const { createBlobStore } = await import('../server/blobs.js');
const { createApp } = await import('../server/app.js');
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'tabi-rates-test-'));
const realFetch = globalThis.fetch;
let app, db, base, cookie, down = false, date = '2026-12-09', asked = [];
const EUR = { USD: 1.25, GBP: 0.8, JPY: 200 };

before(async () => {
  globalThis.fetch = async (url, opts) => {
    const u = new URL(String(url));
    if (u.hostname === '127.0.0.1') return realFetch(url, opts);
    asked.push(u.hostname);
    if (down) throw new Error('offline');
    const from = u.searchParams.get('base'), to = u.searchParams.get('symbols');
    return Response.json({ base: from || 'EUR', date, rates: from ? { [to]: EUR[to] / EUR[from] } : EUR });
  };
  db = openDb(DIR);
  app = createApp({ db, blobs: createBlobStore(DIR, null), root: ROOT, dataDir: DIR, env: { ...process.env, DEV_KEY: '' } });
  await new Promise((r) => app.server.listen(0, r));
  base = `http://127.0.0.1:${app.server.address().port}`;
  const s = await realFetch(`${base}/api/setup`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base }, body: JSON.stringify({ tripName: 'Rates', name: 'Kenny', password: 'secret123' }) });
  cookie = s.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
});
after(async () => { globalThis.fetch = realFetch; await app.close(); db.close(); fs.rmSync(DIR, { recursive: true, force: true }); });

const get = async (p) => { const r = await realFetch(base + p, { headers: { cookie } }); return { status: r.status, body: await r.json() }; };
const rate = (from) => get(`/api/rate?from=${from}&to=JPY`);
const expire = () => db.prepare("UPDATE geocache SET ts = ts - ? WHERE key LIKE 'fx:%'").run(7 * 3600e3); // past the 6 hours

test('TA-74: with Frankfurter down, the last saved rate is used and marked as saved', async () => {
  down = true;
  assert.equal((await rate('USD')).status, 502, 'nothing saved yet: type it in');
  assert.deepEqual(asked, ['api.frankfurter.dev'], 'one host, asked once');
  down = false;
  assert.deepEqual((await rate('USD')).body, { rate: 160, date: '2026-12-09' });
  expire(); down = true;
  assert.deepEqual(await rate('USD'), { status: 200, body: { rate: 160, date: '2026-12-09', stale: true } });
  assert.equal((await rate('GBP')).status, 502, 'a pair never looked up, and no table saved');
});

test('TA-74: the converter’s saved table covers other pairs, and the newer of the two is used', async () => {
  down = false; date = '2026-12-10'; EUR.JPY = 210;
  await get('/api/rates');
  expire(); down = true;
  assert.deepEqual((await rate('GBP')).body, { rate: 262.5, date: '2026-12-10', stale: true });
  assert.deepEqual((await rate('USD')).body, { rate: 168, date: '2026-12-10', stale: true }, 'newer than USD’s own last lookup');
  down = false;
  assert.deepEqual((await rate('USD')).body, { rate: 168, date: '2026-12-10' }, 'back up: a live rate again');
});

test('TA-74: the expense form says when a rate is a saved one', () => {
  assert.match(fs.readFileSync(path.join(ROOT, 'public/js/money.js'), 'utf8'), /r\.stale \? 'saved rate' : 'rate'\} from \$\{r\.date\}/);
});
