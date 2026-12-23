// TA-75: places nearby. The search service (Photon) is stubbed.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { KINDS, closest, inTrip, kindWord, awayText } from '../public/js/nearby-kinds.js';

const { openDb } = await import('../server/db.js');
const { createBlobStore } = await import('../server/blobs.js');
const { createApp } = await import('../server/app.js');
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'tabi-nearby-test-'));
const realFetch = globalThis.fetch;
let app, db, base, cookie, asked = [], down = false, features = [];
const feature = (name, lng, lat, osm_key = 'tourism', osm_value = 'museum') => ({ properties: { name, osm_key, osm_value, city: 'Shibuya' }, geometry: { coordinates: [lng, lat] } });

before(async () => {
  globalThis.fetch = async (url, opts) => {
    const u = new URL(String(url));
    if (u.hostname === '127.0.0.1') return realFetch(url, opts);
    asked.push(u);
    if (down) throw new Error('offline');
    return Response.json({ features });
  };
  db = openDb(DIR);
  app = createApp({ db, blobs: createBlobStore(DIR, null), root: ROOT, dataDir: DIR, env: { ...process.env, DEV_KEY: '' } });
  await new Promise((r) => app.server.listen(0, r));
  base = `http://127.0.0.1:${app.server.address().port}`;
  const s = await realFetch(`${base}/api/setup`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base }, body: JSON.stringify({ tripName: 'Near', name: 'Kenny', password: 'secret123' }) });
  cookie = s.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
});
after(async () => { globalThis.fetch = realFetch; await app.close(); db.close(); fs.rmSync(DIR, { recursive: true, force: true }); });
const get = async (q, headers = { cookie }) => { const r = await realFetch(`${base}/api/nearby?${q}`, { headers }); return { status: r.status, body: await r.json() }; };

test('TA-75: finds named places of one kind, with the spot rounded', async () => {
  features = [feature('Museum A', 139.701, 35.66), feature('Museum A', 139.7011, 35.6601), feature('', 139.7, 35.66), feature('Old gate', 139.702, 35.661, 'historic', 'yes')];
  const r = await get('lat=35.659512&lng=139.700456&radius=500&kind=sights');
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.results.map((x) => [x.name, x.kind]), [['Museum A', 'museum'], ['Old gate', 'historic']], 'no unnamed places, no doubles');
  assert.equal(r.body.more, false);
  const q = asked.at(-1).searchParams;
  assert.equal(q.get('lat'), '35.660'); assert.equal(q.get('lon'), '139.700');
  assert.equal(q.get('radius'), '0.59', 'a little further, to make up for the rounding');
  assert.deepEqual(q.getAll('osm_tag'), KINDS[0].tags);
});

test('TA-75: answers are saved, and an old one is used when the search service is down', async () => {
  const n = asked.length;
  await get('lat=35.6597&lng=139.7002&radius=500&kind=sights');
  assert.equal(asked.length, n, 'someone standing close by shares the saved answer');
  db.prepare("UPDATE geocache SET ts = ts - ? WHERE key LIKE 'near:%'").run(20 * 864e5);
  down = true;
  assert.equal((await get('lat=35.6597&lng=139.7002&radius=500&kind=sights')).body.results.length, 2);
  assert.equal((await get('lat=35.6597&lng=139.7002&radius=500&kind=food')).status, 502, 'nothing saved for food');
  down = false;
});

test('TA-75: bad requests and signed-out people are refused without asking the service', async () => {
  const n = asked.length;
  for (const q of ['lat=x&lng=1&radius=500&kind=sights', 'lat=95&lng=1&radius=500&kind=sights', 'lat=35&lng=139&radius=50000&kind=sights', 'lat=35&lng=139&radius=500&kind=nope']) assert.equal((await get(q)).status, 400, q);
  assert.equal((await get('lat=35&lng=139&radius=500&kind=sights', {})).status, 401);
  assert.equal(asked.length, n);
});

test('TA-75: the list is closest first and stops at the radius', () => {
  const d = (a, b) => Math.abs(a.lat - b.lat);
  assert.deepEqual(closest([{ lat: 400 }, { lat: 510 }, { lat: 20 }], { lat: 0 }, 500, d).map((x) => x.lat), [20, 400]);
  assert.equal(kindWord('theme_park'), 'Theme park');
  assert.equal(awayText(4), '10 m'); assert.equal(awayText(1240), '1.2 km');
});

test('TA-75: only the place itself counts as in the trip, not its neighbours in the same building', () => {
  const d = (a, b) => Math.abs(a.lat - b.lat), trip = [{ name: 'Goemon', lat: 100 }];
  assert.ok(inTrip({ name: 'goemon ', lat: 120 }, trip, d));
  assert.ok(inTrip({ name: 'Renamed since', lat: 101 }, trip, d));
  assert.equal(inTrip({ name: 'Upstairs bar', lat: 108 }, trip, d), null);
  assert.equal(inTrip({ name: 'Goemon', lat: 900 }, trip, d), null, 'another branch');
});
