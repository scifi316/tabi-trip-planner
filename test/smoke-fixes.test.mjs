// Fixes from the 1.8.14 smoke test:
// TA-43: a location off the globe is refused (app and OwnTracks) and never reaches anyone's map.
// TA-44: an expense split can't have a negative share.
// TA-45: import lookups give exactly one result per row, so an address-only row can't take a link row's place.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';
import { cleanExpense } from '../server/money.js';

const { openDb } = await import('../server/db.js');
const { createBlobStore } = await import('../server/blobs.js');
const { createApp } = await import('../server/app.js');
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'tabi-smoke-test-'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let app, db, base;

const cookieOf = (r) => r.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
async function phone(cookie) {
  const ws = new WebSocket(`${base.replace('http', 'ws')}/ws`, { headers: { cookie, origin: base } });
  const p = { msgs: [], state: null, acks: new Map(), n: 0 };
  ws.on('message', (raw) => { const m = JSON.parse(raw); p.msgs.push(m); if (m.t === 'state') p.state = m; if (m.t === 'ack') p.acks.get(m.id)?.(m); });
  await new Promise((r, j) => { ws.once('open', r); ws.once('error', j); });
  for (let i = 0; i < 100 && !p.state; i++) await sleep(10);
  p.op = (op, data) => new Promise((r) => { const id = `x${++p.n}`; p.acks.set(id, r); ws.send(JSON.stringify({ t: 'op', id, op, data })); setTimeout(() => r(null), 400); });
  p.close = () => ws.close();
  return p;
}
let kenny, sam, samId, samCookie;
before(async () => {
  db = openDb(DIR);
  app = createApp({ db, blobs: createBlobStore(DIR, null), root: ROOT, dataDir: DIR, env: { ...process.env, DEV_KEY: '' } });
  await new Promise((r) => app.server.listen(0, r));
  base = `http://127.0.0.1:${app.server.address().port}`;
  const s = await fetch(`${base}/api/setup`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base }, body: JSON.stringify({ tripName: 'Smoke', name: 'Kenny', password: 'secret123' }) });
  kenny = await phone(cookieOf(s));
  const j = await fetch(`${base}/api/join`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base, 'CF-Connecting-IP': '10.1.2.3' }, body: JSON.stringify({ code: kenny.state.trip.joinCode, name: 'Sam', password: 'secret123' }) });
  samCookie = cookieOf(j);
  sam = await phone(samCookie);
  samId = sam.state.me.id;
  await sam.op('loc.share', { on: true });
  await kenny.op('loc.share', { on: true });
});
after(async () => { kenny.close(); sam.close(); await app.close(); db.close(); fs.rmSync(DIR, { recursive: true, force: true }); });

const storedLoc = (id) => ({ ...db.prepare('SELECT lat, lng FROM locations WHERE user_id = ?').get(id) });
const locsSentTo = (p, id) => p.msgs.filter((m) => m.t === 'loc' && m.userId === id);

test('TA-43: the app’s own location updates must be on the globe', async () => {
  await sam.op('loc.update', { lat: 35.6595, lng: 139.7005, acc: 12, ts: Date.now() });
  await sleep(100);
  assert.deepEqual(storedLoc(samId), { lat: 35.6595, lng: 139.7005 });
  const before = locsSentTo(kenny, samId).length;
  for (const bad of [{ lat: 999, lng: 139 }, { lat: 35, lng: -181 }, { lat: 'x', lng: 1 }, { lat: null, lng: 1 }, { lat: '', lng: '' }, { lat: Infinity, lng: 0 }]) {
    await sam.op('loc.update', { ...bad, ts: Date.now() });
  }
  await sleep(150);
  assert.deepEqual(storedLoc(samId), { lat: 35.6595, lng: 139.7005 }, 'the last good location is kept');
  assert.equal(locsSentTo(kenny, samId).length, before, 'nothing bad was sent to anyone');
  // the edges of the globe are fine
  await sam.op('loc.update', { lat: -90, lng: 180, ts: Date.now() });
  await sleep(100);
  assert.deepEqual(storedLoc(samId), { lat: -90, lng: 180 });
  await sam.op('loc.update', { lat: 35.6595, lng: 139.7005, ts: Date.now() });
});

test('TA-43: OwnTracks: a bad fix is refused and shown as one; a good one still works', async () => {
  db.prepare("UPDATE users SET owntracks_token = 'tok-sam' WHERE id = ?").run(samId);
  const ot = (body) => fetch(`${base}/api/owntracks`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Basic ' + Buffer.from('Sam:tok-sam').toString('base64') }, body: JSON.stringify(body) });
  const bad = await ot({ _type: 'location', lat: 999, lon: 139.7, tst: Math.floor(Date.now() / 1000), acc: 10 });
  assert.equal(bad.status, 200, 'OwnTracks gets a normal reply, so it doesn’t retry forever');
  assert.equal(db.prepare('SELECT ot_status FROM users WHERE id = ?').get(samId).ot_status, 'ignored-bad-location');
  assert.notEqual(storedLoc(samId).lat, 999);
  const good = await ot({ _type: 'location', lat: 34.9671, lon: 135.7727, tst: Math.floor(Date.now() / 1000), acc: 10 });
  assert.equal(good.status, 200);
  assert.equal(db.prepare('SELECT ot_status FROM users WHERE id = ?').get(samId).ot_status, 'stored');
  assert.deepEqual(storedLoc(samId), { lat: 34.9671, lng: 135.7727 });
});

test('TA-43: a bad location already in the database isn’t sent to anyone', async () => {
  db.prepare('UPDATE locations SET lat = 999 WHERE user_id = ?').run(samId);
  const fresh = await phone(samCookie);
  assert.equal(fresh.state.locations[samId], undefined, 'left out of the start-up state');
  assert.ok(Object.values(fresh.state.locations).every((l) => Math.abs(l.lat) <= 90 && Math.abs(l.lng) <= 180));
  fresh.close();
});

const users = new Set([1, 2, 3]);
const exp = (over) => ({ id: 'exp-test-1', kind: 'expense', currency: 'JPY', amount: 100, rate: 1, paidBy: 3, splitMode: 'exact', ...over });
test('TA-44: a negative share is refused, and nobody’s balance can be skewed', () => {
  assert.throws(() => cleanExpense(exp({ shares: [{ userId: 1, amount: 10100 }, { userId: 2, amount: -10000 }] }), { userIds: users }), /less than zero/);
  assert.throws(() => cleanExpense(exp({ shares: [{ userId: 1, amount: 101 }, { userId: 2, amount: -1 }] }), { userIds: users }), /less than zero/);
});
test('TA-44: ordinary splits still save, including a ¥0 share', () => {
  const ok = (shares, extra = {}) => cleanExpense(exp({ shares, ...extra }), { userIds: users });
  assert.equal(ok([{ userId: 1, amount: 50 }, { userId: 2, amount: 50 }]).shares.length, 2);
  assert.equal(ok([{ userId: 1, amount: 100 }, { userId: 2, amount: 0 }]).shares[1].amount, 0, 'someone in an exact split who owes nothing');
  assert.equal(ok([{ userId: 1, amount: 67, weight: 2 }, { userId: 2, amount: 33, weight: 1 }], { splitMode: 'shares' }).shares[0].weight, 2);
  assert.equal(ok([{ userId: 1, amount: 70, weight: -3 }, { userId: 2, amount: 30 }], { splitMode: 'shares' }).shares[0].weight, null, 'a nonsense weight is dropped, not stored');
  // item by item, with a discount line: items can be negative, shares can't
  const items = ok([{ userId: 1, amount: 60 }, { userId: 2, amount: 40 }], { splitMode: 'items', items: [{ name: 'Ramen', amount: 120, userIds: [1, 2] }, { name: 'Coupon', amount: -20, userIds: [] }] });
  assert.equal(items.items[1].amount, -20);
  assert.equal(cleanExpense({ ...exp({ kind: 'payment', shares: [{ userId: 1, amount: 100 }] }) }, { userIds: users }).kind, 'payment');
});
test('TA-44: refused over the WebSocket too, with no change to expenses', async () => {
  const before = db.prepare('SELECT COUNT(*) n FROM expenses').get().n;
  const r = await kenny.op('expense.save', { expense: exp({ id: 'neg-ws-1', paidBy: samId, shares: [{ userId: kenny.state.me.id, amount: 10100 }, { userId: samId, amount: -10000 }] }) });
  assert.equal(r?.ok, false); assert.match(r.error, /less than zero/);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM expenses').get().n, before);
});

test('TA-45: line-by-line lookups return one result per row, in order', async () => {
  const lines = [
    'https://www.google.com/maps/place/Senso-ji/@35.7148,139.7967,17z',
    '1 Chome-2-3 Nowhere-cho, Imaginary-ku',            // an address only: may or may not be found, but never gets a link's spot
    'https://www.google.com/maps/place/Kinkaku-ji/@35.0394,135.7292,17z',
  ];
  const r = await fetch(`${base}/api/resolve`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base, Cookie: samCookie }, body: JSON.stringify({ lines }) });
  assert.equal(r.status, 200);
  const { results } = await r.json();
  assert.equal(results.length, 3, 'exactly one result per row');
  assert.deepEqual(results.map((x) => x.input), lines, 'in the same order');
  assert.equal(results[0].lat, 35.7148); assert.equal(results[2].lat, 35.0394);
  assert.notEqual(results[1].lat, 35.0394, 'the address row didn’t take the next link’s location');
  assert.notEqual(results[1].lat, 35.7148, 'nor the previous one’s');
  // The original paste-links mode is unchanged
  const paste = await fetch(`${base}/api/resolve`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base, Cookie: samCookie }, body: JSON.stringify({ text: `${lines[0]}\n${lines[2]}` }) });
  const pr = (await paste.json()).results;
  assert.deepEqual(pr.map((x) => x.lat), [35.7148, 35.0394]);
});
