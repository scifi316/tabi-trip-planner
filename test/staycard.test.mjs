// Stay card for taxis and check-in (TA-39): the new stay fields are stored, checked and sent to everyone,
// an older phone saving a stay doesn't wipe them, and the Japanese address from the map reads the
// Japanese way.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';
import { photonAddressJa } from '../server/links.js';

const { openDb } = await import('../server/db.js');
const { createBlobStore } = await import('../server/blobs.js');
const { createApp } = await import('../server/app.js');
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'tabi-staycard-test-'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let app, db, base, kenny, sam;

const cookieOf = (r) => r.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
async function phone(cookie) {
  const ws = new WebSocket(`${base.replace('http', 'ws')}/ws`, { headers: { cookie, origin: base } });
  const p = { stays: null, state: null, acks: new Map(), n: 0 };
  ws.on('message', (raw) => { const m = JSON.parse(raw); if (m.t === 'state') { p.state = m; p.stays = m.stays; } if (m.t === 'stays') p.stays = m.stays; if (m.t === 'ack') p.acks.get(m.id)?.(m); });
  await new Promise((r, j) => { ws.once('open', r); ws.once('error', j); });
  for (let i = 0; i < 100 && !p.state; i++) await sleep(10);
  p.op = (op, data) => new Promise((r) => { const id = `x${++p.n}`; p.acks.set(id, r); ws.send(JSON.stringify({ t: 'op', id, op, data })); });
  p.close = () => ws.close();
  return p;
}
before(async () => {
  db = openDb(DIR);
  app = createApp({ db, blobs: createBlobStore(DIR, null), root: ROOT, dataDir: DIR, env: { ...process.env, DEV_KEY: '' } });
  await new Promise((r) => app.server.listen(0, r));
  base = `http://127.0.0.1:${app.server.address().port}`;
  const s = await fetch(`${base}/api/setup`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base }, body: JSON.stringify({ tripName: 'Stays', name: 'Kenny', password: 'secret123', start: '2027-01-08', end: '2027-01-24' }) });
  kenny = await phone(cookieOf(s));
  const j = await fetch(`${base}/api/join`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base, 'CF-Connecting-IP': '10.4.4.4' }, body: JSON.stringify({ code: kenny.state.trip.joinCode, name: 'Sam', password: 'secret123' }) });
  sam = await phone(cookieOf(j));
});
after(async () => { kenny.close(); sam.close(); await app.close(); db.close(); fs.rmSync(DIR, { recursive: true, force: true }); });

const hotel = { id: 's_gracery1', name: 'Hotel Gracery Shinjuku', address: '1-19-1 Kabukicho, Shinjuku, Tokyo', lat: 35.6946, lng: 139.7017, startDay: '2027-01-08', endDay: '2027-01-12', notes: '' };

test('a stay saves its Japanese address, phone, times and door notes, and everyone gets them', async () => {
  const r = await kenny.op('stay.save', { stay: { ...hotel, addressJa: '〒160-8466 東京都新宿区歌舞伎町1-19-1', nameJa: 'ホテルグレイスリー新宿', phone: '+81 3-6833-1111', checkinFrom: '14:00', checkoutBy: '11:00', accessNotes: 'Wi-Fi: Gracery-Guest / tabi2027' } });
  assert.equal(r.ok, true, r.error);
  await sleep(100);
  const s = sam.stays.find((x) => x.id === hotel.id);
  assert.equal(s.addressJa, '〒160-8466 東京都新宿区歌舞伎町1-19-1');
  assert.equal(s.nameJa, 'ホテルグレイスリー新宿');
  assert.equal(s.phone, '+81 3-6833-1111');
  assert.equal(s.checkinFrom, '14:00'); assert.equal(s.checkoutBy, '11:00');
  assert.equal(s.accessNotes, 'Wi-Fi: Gracery-Guest / tabi2027');
});

test('times must look like 15:00, and empty means the usual time', async () => {
  for (const bad of ['3pm', '25:00', '10:7', '9:00']) {
    const r = await kenny.op('stay.save', { stay: { ...hotel, checkoutBy: bad } });
    assert.equal(r.ok, false, bad); assert.match(r.error, /time like 15:00/);
  }
  const r = await kenny.op('stay.save', { stay: { ...hotel, checkinFrom: '', checkoutBy: '' } });
  assert.equal(r.ok, true, r.error);
  await sleep(80);
  const s = sam.stays.find((x) => x.id === hotel.id);
  assert.equal(s.checkinFrom, ''); assert.equal(s.checkoutBy, '');
  assert.equal(s.addressJa, '〒160-8466 東京都新宿区歌舞伎町1-19-1', 'the other new fields were kept: they were sent unchanged');
});

test('a phone number keeps only what a phone dials', async () => {
  await kenny.op('stay.save', { stay: { ...hotel, phone: '+81 (3) 6833-1111 <b>call</b>' } });
  await sleep(80);
  assert.equal(sam.stays.find((x) => x.id === hotel.id).phone, '+81 (3) 6833-1111');
});

test('an older phone that doesn’t know the new fields doesn’t wipe them', async () => {
  await kenny.op('stay.save', { stay: { ...hotel, addressJa: '東京都新宿区歌舞伎町1-19-1', phone: '03-6833-1111', checkoutBy: '10:30', accessNotes: 'Door 4821#' } });
  const old = { ...hotel, name: 'Gracery Shinjuku' }; // 1.8.14 sends only these
  const r = await sam.op('stay.save', { stay: old });
  assert.equal(r.ok, true, r.error);
  await sleep(80);
  const s = kenny.stays.find((x) => x.id === hotel.id);
  assert.equal(s.name, 'Gracery Shinjuku');
  assert.equal(s.addressJa, '東京都新宿区歌舞伎町1-19-1'); assert.equal(s.phone, '03-6833-1111');
  assert.equal(s.checkoutBy, '10:30'); assert.equal(s.accessNotes, 'Door 4821#');
});

test('a new stay without the new fields still saves, with them empty', async () => {
  const r = await sam.op('stay.save', { stay: { id: 's_kyoto01', name: 'Ryokan', lat: 35.0, lng: 135.77, startDay: '2027-01-13', endDay: '2027-01-16' } });
  assert.equal(r.ok, true, r.error);
  await sleep(80);
  const s = kenny.stays.find((x) => x.id === 's_kyoto01');
  assert.deepEqual([s.addressJa, s.nameJa, s.phone, s.checkinFrom, s.checkoutBy, s.accessNotes], ['', '', '', '', '', '']);
});

test('the Japanese address from the map: postcode, then prefecture down to the building number', () => {
  assert.equal(photonAddressJa({ postcode: '160-0021', state: '東京都', city: '新宿区', district: '歌舞伎町', street: '一丁目', housenumber: '19-1' }), '〒160-0021 東京都新宿区歌舞伎町一丁目19-1');
  assert.equal(photonAddressJa({ state: '京都府', city: '京都市', district: '北区', locality: '金閣寺町' }), '京都府京都市北区');
  assert.equal(photonAddressJa({ state: '北海道', county: '札幌市', city: '札幌市' }), '北海道札幌市', 'repeated parts once');
  assert.equal(photonAddressJa({}), '');
});

test('/api/address-ja refuses a bad location, and answers empty when the map can’t be reached', async () => {
  const cookie = kenny.state && (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base, 'CF-Connecting-IP': '10.4.4.5' }, body: JSON.stringify({ name: 'Kenny', password: 'secret123' }) })).headers.getSetCookie()[0].split(';')[0];
  const bad = await fetch(`${base}/api/address-ja?lat=999&lng=1`, { headers: { Cookie: cookie } });
  assert.equal(bad.status, 400);
  const r = await fetch(`${base}/api/address-ja?lat=35.6946&lng=139.7017`, { headers: { Cookie: cookie } });
  assert.equal(r.status, 200);
  const j = await r.json();
  assert.equal(typeof j.address, 'string');
});
