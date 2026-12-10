// Exchange rates: the server asks Frankfurter, and a second host only when Frankfurter is down. Both are stubbed.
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
let app, db, base, cookie;

const realFetch = globalThis.fetch;
const RATES = { 'api.frankfurter.dev': 160, 'allratestoday.com': 161 };
let calls = [];
let down = [];
before(async () => {
  globalThis.fetch = async (url, opts) => {
    const { hostname, searchParams } = new URL(String(url));
    if (!(hostname in RATES)) return realFetch(url, opts);
    calls.push(hostname);
    if (down.includes(hostname)) throw new Error('offline');
    return Response.json({ base: searchParams.get('base'), date: '2026-12-09', rates: { [searchParams.get('symbols')]: RATES[hostname] } });
  };
  db = openDb(DIR);
  app = createApp({ db, blobs: createBlobStore(DIR, null), root: ROOT, dataDir: DIR, env: { ...process.env, DEV_KEY: '' } });
  await new Promise((r) => app.server.listen(0, r));
  base = `http://127.0.0.1:${app.server.address().port}`;
  const s = await realFetch(`${base}/api/setup`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base }, body: JSON.stringify({ tripName: 'Rates', name: 'Kenny', password: 'secret123' }) });
  cookie = s.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
});
after(async () => { globalThis.fetch = realFetch; await app.close(); db.close(); fs.rmSync(DIR, { recursive: true, force: true }); });

// A currency pair each, as the server keeps a pair for 6 hours
const rate = (from) => {
  calls = [];
  return realFetch(`${base}/api/rate?from=${from}&to=JPY`, { headers: { Cookie: cookie } });
};

test('only Frankfurter is asked while it answers', async () => {
  const r = await rate('USD');
  assert.deepEqual(await r.json(), { rate: 160, date: '2026-12-09' });
  assert.deepEqual(calls, ['api.frankfurter.dev']);
});

test('the second host is asked when Frankfurter is down', async () => {
  down = ['api.frankfurter.dev'];
  const r = await rate('GBP');
  assert.deepEqual(await r.json(), { rate: 161, date: '2026-12-09' });
  assert.deepEqual(calls, ['api.frankfurter.dev', 'allratestoday.com']);
});

test('with both down, the form is told to ask for the rate', async () => {
  down = Object.keys(RATES);
  const r = await rate('CHF');
  assert.equal(r.status, 502);
});
