// Opening hours (TA-80): reading OpenStreetMap's format, warnings, matching entries to places, and the lookup.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';
import { parseHours, hoursOn, hoursText, hoursWarning, weekHours, isHoliday, newYearUnsure, formToHours, hoursToForm } from '../public/js/hours.js';
import { nameMatch, pickEntry, queryFor } from '../server/hours.js';
const { openDb } = await import('../server/db.js');
const { createBlobStore } = await import('../server/blobs.js');
const { createApp } = await import('../server/app.js');

const on = (s, day) => hoursText(hoursOn(parseHours(s), day));
const warn = (s, day, time) => hoursWarning(parseHours(s), day, time);
// Mon 7 to Sun 13 December 2026: an ordinary week
test('reads the ways hours are usually written', () => {
  for (const [s, day, want] of [
    ['24/7', '2026-12-08', 'Open 24 hours'],
    ['Tu-Su 09:30-17:00', '2026-12-07', 'Closed'], ['Tu-Su 09:30-17:00', '2026-12-13', '9:30–17:00'],
    ['10:00-18:00; Mo,Tu off', '2026-12-08', 'Closed'], ['10:00-18:00; We closed', '2026-12-08', '10:00–18:00'],
    ['Mo-Fr 11:00-14:30,17:00-22:00; Sa,Su 11:00-22:00', '2026-12-08', '11:00–14:30, 17:00–22:00'],
    ['Mo-Sa 10:00-20:00, Su 10:00-18:00', '2026-12-13', '10:00–18:00'],
    ['Mar-Oct: 09:00-17:30; Nov-Feb: 09:00-16:30', '2026-12-08', '9:00–16:30'],
    ['09:00-17:00; Dec 29-Jan 03 off', '2027-01-02', 'Closed'], ['09:00-17:00; Dec 29-Jan 3 off', '2027-01-04', '9:00–17:00'],
    ['09:00-17:00; Tu[1,3] off', '2026-12-15', 'Closed'], ['09:00-17:00; Tu[1,3] off', '2026-12-08', '9:00–17:00'],
    ['09:00-17:00; Th[-1] off', '2026-12-31', 'Closed'],
    ['18:00-02:00', '2026-12-08', '18:00–2:00'], ['Mo-Su 10:00-25:00', '2026-12-08', '10:00–1:00'], ['10:00+', '2026-12-08', 'From 10:00'],
    ['06:00–17:00', '2026-12-08', '6:00–17:00'], ['mo-su 9:00-17:00', '2026-12-08', '9:00–17:00'], ['sunrise-sunset', '2026-12-08', 'Daylight hours'],
  ]) assert.equal(on(s, day), want, `${s} on ${day}`);
});

test('anything not fully understood is unknown, never a wrong warning', () => {
  for (const s of ['', 'Mo-Fr', 'PH +1 day off', 'week 1-20 10:00-12:00', 'We off; 10:00-18:00', 'call ahead', '10:00', '10-18', 'Mo-Fr 10:00-18:00 || "ask"', '9am-5pm', 'Mo-Fr 10:00-', 'x'.repeat(500), null]) {
    assert.equal(parseHours(s), null, String(s)); assert.equal(hoursWarning(parseHours(s), '2026-12-08', '03:00'), '');
  }
  assert.equal(warn('Tu off', '2026-12-09', '12:00'), '', 'says only when it’s closed: other days are unknown');
  assert.equal(warn('Tu off', '2026-12-08'), 'Closed on Tuesdays');
  assert.equal(warn('"by appointment"', '2026-12-08', '12:00'), '');
});

test('Japan’s public holidays, with substitute days and days between two holidays', () => {
  const list = (y) => { const o = []; for (let i = 0; i < 365; i++) { const d = new Date(Date.UTC(y, 0, 1 + i)).toISOString().slice(0, 10); if (isHoliday(d)) o.push(d.slice(5)); } return o.join(' '); };
  assert.equal(list(2026), '01-01 01-12 02-11 02-23 03-20 04-29 05-03 05-04 05-05 05-06 07-20 08-11 09-21 09-22 09-23 10-12 11-03 11-23');
  assert.equal(list(2027), '01-01 01-11 02-11 02-23 03-21 03-22 04-29 05-03 05-04 05-05 07-19 08-11 09-20 09-23 10-11 11-03 11-23');
  assert.equal(warn('10:00-18:00; PH off', '2027-01-11'), 'Closed for the public holiday');
  assert.equal(warn('10:00-18:00; Mo off; PH 10:00-18:00', '2027-01-11'), '', 'open on a holiday Monday');
  assert.equal(warn('10:00-18:00; Mo off; PH 10:00-18:00', '2027-01-18'), 'Closed on Mondays');
});

test('warnings about the time', () => {
  const s = 'Mo-Su 11:00-14:30,17:00-22:00', d = '2026-12-08';
  assert.deepEqual(['10:00', '11:00', '14:10', '15:00', '17:00', '22:30'].map((t) => warn(s, d, t)), ['Doesn’t open until 11:00', '', 'Closes at 14:30', 'Closed until 17:00', '', 'Closes at 22:00']);
  assert.equal(warn('18:00-02:00', d, '01:00'), '', 'still open from the night before');
  assert.equal(warn('18:00-02:00', d, '03:00'), 'Doesn’t open until 18:00');
  assert.equal(warn('24/7', d, '03:00'), ''); assert.equal(warn(s, d, null), ''); assert.equal(warn(s, null, '10:00'), '');
  assert.equal(newYearUnsure(parseHours('09:00-17:00'), '2026-12-31'), true);
  assert.equal(newYearUnsure(parseHours('09:00-17:00; Dec 29-Jan 03 10:00-15:00'), '2026-12-31'), false);
  assert.equal(newYearUnsure(parseHours('09:00-17:00'), '2026-12-28'), false);
});

test('the form: to text and back', () => {
  for (const f of [{ always: false, from: '10:00', to: '18:00', off: [1, 2] }, { always: false, from: '18:00', to: '02:00', off: [] }, { always: true, from: '', to: '', off: [] }, { always: true, from: '', to: '', off: [0] }]) assert.deepEqual(hoursToForm(parseHours(formToHours(f))), f);
  assert.equal(formToHours({ from: '10:00', to: '', off: [] }), ''); assert.equal(formToHours({ always: true, off: [0, 1, 2, 3, 4, 5, 6] }), '');
  assert.equal(hoursToForm(parseHours('Mo-Fr 10:00-18:00; Sa 10:00-15:00')), null, 'more than the form can say');
  assert.equal(weekHours(parseHours('24/7'), '2026-12-13')[0].day, '2026-12-07');
});

test('an entry counts only if its name clearly matches', () => {
  for (const [n, tags] of [['Sensō-ji', { name: '浅草寺', 'name:en': 'Senso-ji' }], ['teamLab Planets', { name: 'チームラボプラネッツ TOKYO', 'name:en': 'teamLab Planets TOKYO' }], ['横浜家系ラーメン壱角家', { name: '壱角家 横浜家系ラーメン壱角家' }], ['Ghibli Museum, Mitaka', { 'name:en': 'Ghibli Museum' }]]) assert.ok(nameMatch(n, tags), n);
  for (const [n, tags] of [['Tokyo Skytree', { name: 'Tokyo Solamachi' }], ['Shibuya Sky', { name: 'Sky Coffee' }], ['Museum', { name: 'Nezu Museum' }], ['Ueno Zoo', { name: 'Ueno Park Bar' }], ['寿司', { name: '寿司大' }], ['', { name: 'x' }]]) assert.ok(!nameMatch(n, tags), n);
  const near = { type: 'node', lat: 35.001, lon: 139, tags: { name: 'Goemon', opening_hours: '11:00-22:00' } }, nearer = { type: 'node', lat: 35.0002, lon: 139, tags: { name: 'Goemon', opening_hours: '10:00-20:00' } }, other = { type: 'node', lat: 35, lon: 139, tags: { name: 'Lawson', opening_hours: '24/7' } };
  assert.equal(pickEntry({ name: 'Goemon', lat: 35, lng: 139 }, [other, near, nearer]), nearer);
  assert.equal(pickEntry({ name: 'Goemon', lat: 36, lng: 139 }, [near]), null, 'another branch, far away');
});

// ---------- the lookup, against a pretend Overpass ----------
const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'tabi-hours-test-')), ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let app, db, base, osm, asked = [], answer = { elements: [] }, status = 200; const P = {};
const until = async (fn) => { for (let i = 0; i < 200; i++) { if (fn()) return true; await new Promise((r) => setTimeout(r, 10)); } return false; };
async function phone(cookie) {
  const ws = new WebSocket(`${base.replace('http', 'ws')}/ws`, { headers: { cookie, origin: base } }), p = { ws, places: new Map(), acks: new Map(), n: 0 };
  ws.on('message', (raw) => { const m = JSON.parse(raw); if (m.t === 'state') { p.state = m; m.places.forEach((x) => p.places.set(x.id, x)); } for (const x of [m.place, ...(m.t === 'places' ? m.places || [] : [])]) if (x?.id) p.places.set(x.id, x); if (m.t === 'ack') p.acks.get(m.id)?.(m); });
  await new Promise((r) => ws.once('open', r)); await until(() => p.state);
  p.op = (op, data) => new Promise((r) => { const id = `x${++p.n}`; p.acks.set(id, r); ws.send(JSON.stringify({ t: 'op', id, op, data })); });
  return p;
}
before(async () => {
  osm = http.createServer((req, res) => { let b = ''; req.on('data', (d) => { b += d; }); req.on('end', () => { asked.push(decodeURIComponent(b)); res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(answer)); }); });
  await new Promise((r) => osm.listen(0, r));
  db = openDb(DIR); app = createApp({ db, blobs: createBlobStore(DIR, null), root: ROOT, dataDir: DIR, env: { ...process.env, DEV_KEY: '', OVERPASS_URL: `http://127.0.0.1:${osm.address().port}/` } });
  await new Promise((r) => app.server.listen(0, r)); base = `http://127.0.0.1:${app.server.address().port}`;
  const post = (u, body) => fetch(base + u, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base }, body: JSON.stringify(body) }).then((r) => r.headers.getSetCookie().map((c) => c.split(';')[0]).join('; '));
  P.a = await phone(await post('/api/setup', { tripName: 'Hours', name: 'Kenny', password: 'secret123' }));
  P.b = await phone(await post('/api/join', { code: P.a.state.trip.joinCode, name: 'Sam', password: 'secret123' }));
});
after(async () => { P.a.ws.close(); P.b.ws.close(); await app.close(); db.close(); osm.close(); fs.rmSync(DIR, { recursive: true, force: true }); });

test('looked up in one batch, sent to everyone, and left alone until they’re old', async () => {
  for (const [id, name, lat] of [['place-goemon', 'Goemon', 35], ['place-nezu', 'Nezu Museum', 35.1], ['place-odd', 'Odd Bar', 35.2]]) await P.a.op('place.add', { place: { id, name, lat, lng: 139 } });
  answer = { elements: [{ type: 'node', lat: 35.0001, lon: 139, tags: { name: 'Goemon', opening_hours: '11:00-22:00; Tu off' } }, { type: 'way', center: { lat: 35.1, lon: 139 }, tags: { name: '根津美術館', 'name:en': 'Nezu Museum', opening_hours: 'Tu-Su 10:00-17:00' } }, { type: 'node', lat: 35.2, lon: 139, tags: { name: 'Odd Bar', opening_hours: 'when we feel like it' } }] };
  assert.equal(await app.hoursTick(), 3);
  assert.equal(asked.length, 1); assert.match(asked[0], /around:150,35\.0000,139\.0000/); assert.doesNotMatch(asked[0], /Goemon|Kenny/, 'coordinates only');
  assert.ok(await until(() => P.b.places.get('place-nezu')?.hours === 'Tu-Su 10:00-17:00'));
  assert.deepEqual([P.b.places.get('place-goemon').hoursSrc, P.b.places.get('place-odd').hours], ['osm', null], 'hours nobody can read aren’t kept');
  assert.equal(await app.hoursTick(), 0); assert.equal(asked.length, 1);
});

test('typed in: checked, sent to everyone, never replaced, and removable', async () => {
  assert.equal((await P.b.op('place.update', { id: 'place-goemon', patch: { hours: 'whenever' } })).ok, false);
  assert.equal((await P.b.op('place.update', { id: 'place-goemon', patch: { hours: '12:00-15:00', hoursSrc: 'osm' } })).ok, true);
  assert.ok(await until(() => P.a.places.get('place-goemon').hoursSrc === 'user'));
  db.prepare('UPDATE places SET hours_at = 1').run();
  await app.hoursTick();
  assert.equal(P.a.places.get('place-goemon').hours, '12:00-15:00');
  await P.b.op('place.update', { id: 'place-goemon', patch: { hours: null } });
  assert.equal(await app.hoursTick(), 1);
  assert.ok(await until(() => P.a.places.get('place-goemon').hours === '11:00-22:00; Tu off'));
});

test('a renamed place forgets hours that were looked up; other changes keep them', async () => {
  await P.a.op('place.update', { id: 'place-nezu', patch: { day: '2026-12-08', notes: 'Tea house' } });
  assert.ok(await until(() => P.a.places.get('place-nezu').notes)); assert.ok(P.a.places.get('place-nezu').hours);
  await P.a.op('place.update', { id: 'place-nezu', patch: { name: 'Garden' } });
  assert.ok(await until(() => P.a.places.get('place-nezu').name === 'Garden')); assert.equal(P.a.places.get('place-nezu').hours, null);
});

test('a busy or broken Overpass is left alone for a while, and nothing is lost', async () => {
  status = 429; const n = asked.length;
  assert.equal(await app.hoursTick(), 0); assert.equal(asked.length, n + 1);
  status = 200;
  assert.equal(await app.hoursTick(), 0, 'not straight away'); assert.equal(asked.length, n + 1);
  assert.equal(db.prepare("SELECT hours_at FROM places WHERE id = 'place-nezu'").get().hours_at, null, 'still to be looked up');
  assert.match(queryFor([{ lat: 35.12345678, lng: 139.5 }]), /35\.1235,139\.5000/);
});
