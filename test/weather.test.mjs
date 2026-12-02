// Weather (TA-40): the server asks Open-Meteo at most once per place an hour, shapes the forecast per trip
// day, serves the last forecast when Open-Meteo is down, and ignores bad places. Open-Meteo is stubbed.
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
const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'tabi-weather-test-'));
let app, db, base, cookie;

// Open-Meteo stand-in: counts calls, can be "down"
const realFetch = globalThis.fetch;
const calls = [];
let down = false;
function forecast(lat) {
  const days = ['2027-01-08', '2027-01-09'];
  const hours = days.flatMap((d) => Array.from({ length: 24 }, (_, h) => `${d}T${String(h).padStart(2, '0')}:00`));
  return {
    daily: { time: days, weather_code: [73, 0], temperature_2m_max: [lat > 40 ? -2.4 : 9.6, 11.2], temperature_2m_min: [-8.1, 2], precipitation_probability_max: [80, 5], snowfall_sum: [6.3, 0] },
    hourly: { time: hours, temperature_2m: hours.map((_, i) => i % 24), precipitation_probability: hours.map(() => 30), weather_code: hours.map(() => 3) },
  };
}
before(async () => {
  globalThis.fetch = async (url, opts) => {
    const u = String(url);
    if (u.startsWith('https://api.open-meteo.com/')) {
      calls.push(u);
      if (down) throw new Error('offline');
      const q = new URL(u).searchParams;
      return new Response(JSON.stringify(forecast(+q.get('latitude'))), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    return realFetch(url, opts);
  };
  db = openDb(DIR);
  app = createApp({ db, blobs: createBlobStore(DIR, null), root: ROOT, dataDir: DIR, env: { ...process.env, DEV_KEY: '', WEATHER_TTL_MS: '300' } });
  await new Promise((r) => app.server.listen(0, r));
  base = `http://127.0.0.1:${app.server.address().port}`;
  const s = await realFetch(`${base}/api/setup`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base }, body: JSON.stringify({ tripName: 'Wx', name: 'Kenny', password: 'secret123' }) });
  cookie = s.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
});
after(async () => { globalThis.fetch = realFetch; await app.close(); db.close(); fs.rmSync(DIR, { recursive: true, force: true }); });

const get = (q) => realFetch(`${base}/api/weather?${q}`, { headers: { Cookie: cookie } }).then((r) => r.json());

test('a forecast per place: each day’s summary and its hours, in the trip’s time zone', async () => {
  const r = await get('tz=Asia/Tokyo&at=43.0621,141.3544;35.6946,139.7017');
  assert.equal(r.points.length, 2);
  const sapporo = r.points.find((p) => p.key === '43.06,141.35');
  assert.ok(sapporo, 'places are rounded to about 1 km');
  assert.deepEqual(sapporo.days['2027-01-08'], { code: 73, max: -2.4, min: -8.1, rain: 80, snow: 6.3 });
  assert.equal(sapporo.hours['2027-01-08'].length, 24);
  assert.deepEqual(sapporo.hours['2027-01-08'][15], [15, 15, 3, 30]);
  assert.ok(calls.every((u) => u.includes('timezone=Asia%2FTokyo') && u.includes('forecast_days=16')));
});

test('at most one request per place within the hour (here, the test’s short hour)', async () => {
  const n = calls.length;
  await Promise.all([get('at=43.0621,141.3544'), get('at=43.0601,141.3511'), get('at=43.06,141.35')]);
  assert.equal(calls.length, n, 'the same place, asked three times at once and still fresh: no new request');
  await new Promise((r) => setTimeout(r, 350));
  await Promise.all([get('at=43.06,141.35'), get('at=43.06,141.35')]);
  assert.equal(calls.length, n + 1, 'once stale: one request, even for two at once');
});

test('when Open-Meteo is down, the last forecast comes back with its time', async () => {
  const before = (await get('at=35.6946,139.7017')).points[0];
  await new Promise((r) => setTimeout(r, 350));
  down = true;
  try {
    const r = await get('at=35.6946,139.7017');
    assert.equal(r.points.length, 1);
    assert.equal(r.points[0].fetchedAt, before.fetchedAt, 'the old one, with its age');
    const none = await get('at=26.2124,127.6809'); // never fetched
    assert.equal(none.points.length, 0, 'nothing rather than a guess');
  } finally { down = false; }
});

test('bad places are ignored, and at most 12 a request', async () => {
  const r = await get('at=999,1;abc;35.6,139.7;;' + Array.from({ length: 20 }, (_, i) => `34.${i},135.5`).join(';'));
  assert.ok(r.points.every((p) => /^-?\d+\.\d\d,-?\d+\.\d\d$/.test(p.key)));
  assert.ok(r.points.length <= 12);
  assert.ok(!r.points.some((p) => p.key.startsWith('999')));
});

test('a made-up time zone falls back to the trip default', async () => {
  const n = calls.length;
  await get('tz=../../etc&at=33.59,130.40');
  assert.ok(calls.slice(n).every((u) => u.includes('timezone=Asia%2FTokyo')));
});
