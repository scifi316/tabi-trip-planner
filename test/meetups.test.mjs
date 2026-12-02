// Meet-up pin (TA-38): made on one phone it reaches its audience live (and nobody outside a subgroup's),
// answers update for everyone, the reminder comes once, the Settings switch silences it, and it ends on
// its own: everyone arrived, an hour after its time, or cancelled.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';
import { arrived, clockIn, distanceM } from '../server/meetups.js';

const { openDb } = await import('../server/db.js');
const { createBlobStore } = await import('../server/blobs.js');
const { createApp } = await import('../server/app.js');
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'tabi-meetups-test-'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const MIN = 60e3;
let app, db, base, kenny, sam, mia, groupId;

const cookieOf = (r) => r.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
async function phone(cookie) {
  const ws = new WebSocket(`${base.replace('http', 'ws')}/ws`, { headers: { cookie, origin: base } });
  const p = { state: null, meetups: [], notifs: [], chat: [], chatUpdates: [], acks: new Map(), n: 0 };
  ws.on('message', (raw) => {
    const m = JSON.parse(raw);
    if (m.t === 'state') { p.state = m; p.meetups = m.meetups; }
    if (m.t === 'meetups') p.meetups = m.list;
    if (m.t === 'notif') p.notifs.push(m.item);
    if (m.t === 'chat') p.chat.push(m.m);
    if (m.t === 'chat.update') p.chatUpdates.push(m.m);
    if (m.t === 'ack') p.acks.get(m.id)?.(m);
  });
  await new Promise((r, j) => { ws.once('open', r); ws.once('error', j); });
  for (let i = 0; i < 100 && !p.state; i++) await sleep(10);
  p.op = (op, data) => new Promise((r) => { const id = `x${++p.n}`; p.acks.set(id, r); ws.send(JSON.stringify({ t: 'op', id, op, data })); });
  p.raw = (obj) => ws.send(JSON.stringify(obj));
  p.id = p.state.me.id;
  p.close = () => ws.close();
  return p;
}
const join = async (name, ip) => {
  const j = await fetch(`${base}/api/join`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base, 'CF-Connecting-IP': ip }, body: JSON.stringify({ code: kenny.state.trip.joinCode, name, password: 'secret123' }) });
  return phone(cookieOf(j));
};
before(async () => {
  db = openDb(DIR);
  app = createApp({ db, blobs: createBlobStore(DIR, null), root: ROOT, dataDir: DIR, env: { ...process.env, DEV_KEY: '', MEETUP_TICK_MS: '3600000' } });
  await new Promise((r) => app.server.listen(0, r));
  base = `http://127.0.0.1:${app.server.address().port}`;
  const s = await fetch(`${base}/api/setup`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base }, body: JSON.stringify({ tripName: 'Meet', name: 'Kenny', password: 'secret123', start: '2027-01-08', end: '2027-01-24' }) });
  kenny = await phone(cookieOf(s));
  sam = await join('Sam', '10.5.5.1');
  mia = await join('Mia', '10.5.5.2');
  groupId = 'g_ramen01';
  const r = await kenny.op('group.save', { group: { id: groupId, name: 'Ramen crew', color: '#2E7D32', memberIds: [kenny.id, sam.id] } });
  assert.equal(r.ok, true, r.error);
});
after(async () => { kenny.close(); sam.close(); mia.close(); await app.close(); db.close(); fs.rmSync(DIR, { recursive: true, force: true }); });

const hachiko = { name: 'Hachiko exit', lat: 35.65906, lng: 139.70056 };
let n = 0;
const newId = () => `m_test${String(++n).padStart(4, '0')}`;
const clear = (...ps) => ps.forEach((p) => { p.notifs.length = 0; p.chat.length = 0; p.chatUpdates.length = 0; });
const meetNotes = (p) => p.notifs.filter((x) => x.kind === 'meetups');
const endAll = () => db.prepare('UPDATE meetups SET ended_at = 1 WHERE ended_at IS NULL AND cancelled_at IS NULL').run();

test('the helpers: distance, about 50 m, and the trip’s clock', () => {
  assert.ok(Math.abs(distanceM({ lat: 35, lng: 139 }, { lat: 35.001, lng: 139 }) - 111) < 1);
  assert.equal(arrived({ lat: 35.65906 + 0.0004, lng: 139.70056 }, hachiko), true, '44 m away');
  assert.equal(arrived({ lat: 35.65906 + 0.0008, lng: 139.70056 }, hachiko), false, '89 m away with a sharp fix');
  assert.equal(arrived({ lat: 35.65906 + 0.0008, lng: 139.70056, acc: 45 }, hachiko), true, '89 m with a 45 m fix counts');
  assert.equal(arrived({ lat: 35.65906 + 0.002, lng: 139.70056, acc: 900 }, hachiko), false, 'a very rough fix only helps so much');
  assert.equal(clockIn(Date.UTC(2027, 0, 10, 9, 5), 'Asia/Tokyo'), '18:05');
});

test('a meet-up for everyone reaches everyone live, with a card in the trip chat and a notification', async () => {
  clear(kenny, sam, mia);
  const id = newId(), at = Date.now() + 40 * MIN;
  const r = await kenny.op('meetup.save', { meetup: { id, ...hachiko, at } });
  assert.equal(r.ok, true, r.error);
  await sleep(120);
  for (const p of [kenny, sam, mia]) {
    const m = p.meetups.find((x) => x.id === id);
    assert.ok(m, 'everyone has it');
    assert.equal(m.name, 'Hachiko exit'); assert.equal(m.at, at);
    assert.deepEqual(m.people.sort(), [kenny.id, sam.id, mia.id].sort());
    assert.equal(m.answers[kenny.id].state, 'coming', 'whoever made it is on their way');
  }
  const card = sam.chat.find((c) => c.kind === 'meetup');
  assert.equal(card.chat, 'trip'); assert.equal(card.meetup.id, id); assert.equal(card.meetup.status, 'active');
  assert.match(card.text, /Meet at Hachiko exit at \d{1,2}:\d{2}/, 'older versions show the text');
  assert.equal(meetNotes(sam).length, 1); assert.match(meetNotes(sam)[0].text, /^Kenny: meet at Hachiko exit at/);
  assert.deepEqual(meetNotes(sam)[0].ref, { type: 'meetup', id });
  assert.equal(meetNotes(kenny).length, 0, 'not the person who made it');
  endAll();
});

test('a subgroup’s meet-up is only for its members', async () => {
  clear(kenny, sam, mia);
  const id = newId();
  const r = await sam.op('meetup.save', { meetup: { id, name: 'Ichiran', lat: 35.6605, lng: 139.6986, at: Date.now() + 30 * MIN, groupId } });
  assert.equal(r.ok, true, r.error);
  await sleep(120);
  assert.ok(kenny.meetups.some((x) => x.id === id));
  assert.equal(mia.meetups.some((x) => x.id === id), false, 'Mia isn’t in Ramen crew');
  assert.equal(mia.chat.length, 0); assert.equal(meetNotes(mia).length, 0);
  assert.equal(kenny.chat.find((c) => c.kind === 'meetup').chat, `g:${groupId}`);
  const a = await mia.op('meetup.answer', { id, state: 'coming' });
  assert.equal(a.ok, false); assert.match(a.error, /subgroup you’re not in/);
  const other = await mia.op('meetup.save', { meetup: { id: newId(), ...hachiko, at: Date.now() + 30 * MIN, groupId } });
  assert.equal(other.ok, false, 'can’t make one for a subgroup you’re not in');
  endAll();
});

test('one at a time for the same people: a new one asks first, then replaces the old', async () => {
  clear(kenny, sam, mia);
  const first = newId(), second = newId();
  await kenny.op('meetup.save', { meetup: { id: first, ...hachiko, at: Date.now() + 30 * MIN } });
  const r = await sam.op('meetup.save', { meetup: { id: second, name: 'Shibuya 109', lat: 35.6595, lng: 139.6987, at: Date.now() + 45 * MIN } });
  assert.equal(r.ok, false); assert.equal(r.error, undefined, 'no error toast: the app asks');
  assert.equal(r.replace.id, first); assert.equal(r.replace.name, 'Hachiko exit');
  const r2 = await sam.op('meetup.save', { meetup: { id: second, name: 'Shibuya 109', lat: 35.6595, lng: 139.6987, at: Date.now() + 45 * MIN, replace: true } });
  assert.equal(r2.ok, true, r2.error);
  await sleep(120);
  assert.deepEqual(mia.meetups.map((m) => m.id), [second]);
  const old = mia.chatUpdates.filter((c) => c.meetup?.id === first).pop();
  assert.equal(old.meetup.status, 'replaced', 'the old card says it was replaced');
  // A subgroup's meet-up doesn't count against everyone's
  const g = await kenny.op('meetup.save', { meetup: { id: newId(), ...hachiko, at: Date.now() + 30 * MIN, groupId } });
  assert.equal(g.ok, true, g.error);
  endAll();
});

test('on my way, running late and can’t make it update for everyone, and late is told', async () => {
  clear(kenny, sam, mia);
  const id = newId(), at = Date.now() + 40 * MIN;
  await kenny.op('meetup.save', { meetup: { id, ...hachiko, at } });
  assert.equal((await sam.op('meetup.answer', { id, state: 'late', lateMin: 10 })).ok, true);
  await sleep(100);
  assert.equal(mia.meetups[0].answers[sam.id].state, 'late');
  assert.equal(mia.meetups[0].answers[sam.id].lateUntil, at + 10 * MIN, '+10 is ten minutes after the meet-up time');
  const late = meetNotes(kenny).filter((x) => /running late/.test(x.text));
  assert.equal(late.length, 1); assert.match(late[0].text, /Sam is running late for Hachiko exit, there by/);
  assert.equal((await mia.op('meetup.answer', { id, state: 'cant' })).ok, true);
  await sleep(80);
  assert.equal(kenny.meetups[0].answers[mia.id].state, 'cant');
  const bad = await sam.op('meetup.answer', { id, state: 'late', lateMin: 0 });
  assert.equal(bad.ok, false);
  const byTime = await sam.op('meetup.answer', { id, state: 'late', lateUntil: at + 25 * MIN });
  assert.equal(byTime.ok, true, byTime.error);
  await sleep(80);
  assert.equal(mia.meetups[0].answers[sam.id].lateUntil, at + 25 * MIN);
  endAll();
});

test('only whoever made it or an admin can move, retime or cancel it; changes are told', async () => {
  clear(kenny, sam, mia);
  const id = newId(), at = Date.now() + 40 * MIN;
  await sam.op('meetup.save', { meetup: { id, ...hachiko, at } });
  const mine = await mia.op('meetup.save', { meetup: { id, ...hachiko, at: at + 10 * MIN } });
  assert.equal(mine.ok, false); assert.match(mine.error, /Only whoever made the meet-up/);
  const r = await sam.op('meetup.save', { meetup: { id, ...hachiko, at: at + 10 * MIN } });
  assert.equal(r.ok, true, r.error);
  await sleep(100);
  assert.equal(mia.meetups[0].at, at + 10 * MIN);
  assert.ok(meetNotes(mia).some((x) => /Sam changed the meet-up at Hachiko exit to/.test(x.text)));
  const moved = await kenny.op('meetup.save', { meetup: { id, name: 'Shibuya Scramble', lat: 35.6595, lng: 139.7005, at: at + 10 * MIN } }); // admin
  assert.equal(moved.ok, true, moved.error);
  await sleep(80);
  assert.ok(meetNotes(mia).some((x) => /Kenny moved the meet-up to Shibuya Scramble/.test(x.text)));
  assert.equal(sam.chatUpdates.filter((c) => c.meetup?.id === id).pop().meetup.name, 'Shibuya Scramble', 'the chat card follows');
  assert.equal((await mia.op('meetup.cancel', { id })).ok, false);
  assert.equal((await sam.op('meetup.cancel', { id })).ok, true);
  await sleep(80);
  assert.equal(mia.meetups.length, 0);
  assert.ok(meetNotes(mia).some((x) => /Sam cancelled the meet-up/.test(x.text)));
  assert.equal(mia.chatUpdates.filter((c) => c.meetup?.id === id).pop().meetup.status, 'cancelled');
});

test('times and places are checked', async () => {
  const past = await kenny.op('meetup.save', { meetup: { id: newId(), ...hachiko, at: Date.now() - 20 * MIN } });
  assert.equal(past.ok, false); assert.match(past.error, /already passed/);
  const nowhere = await kenny.op('meetup.save', { meetup: { id: newId(), name: 'x', lat: 999, lng: 139, at: Date.now() + 20 * MIN } });
  assert.equal(nowhere.ok, false); assert.match(nowhere.error, /where to meet/);
  const nolat = await kenny.op('meetup.save', { meetup: { id: newId(), name: 'x', lat: null, lng: null, at: Date.now() + 20 * MIN } });
  assert.equal(nolat.ok, false, 'null isn’t 0,0 off Africa');
});

test('the 15-minute reminder comes once, and not to anyone with the banner on screen or the switch off', async () => {
  clear(kenny, sam, mia);
  const id = newId();
  await kenny.op('meetup.save', { meetup: { id, ...hachiko, at: Date.now() + 40 * MIN } });
  db.prepare('UPDATE meetups SET at = ? WHERE id = ?').run(Date.now() + 14 * MIN, id);
  await mia.op('notif.prefs', { prefs: { meetups: false } });
  clear(kenny, sam, mia);
  app.meetupTick(); app.meetupTick();
  await sleep(100);
  const r = meetNotes(sam).filter((x) => /in \d+ min/.test(x.text));
  assert.equal(r.length, 1, 'once'); assert.match(r[0].text, /^Meet-up at Hachiko exit in 14 min/);
  assert.equal(meetNotes(kenny).length, 1, 'whoever made it is reminded too');
  assert.equal(meetNotes(mia).length, 0, 'switched off in Settings');
  await mia.op('notif.prefs', { prefs: { meetups: true } });
  // With the banner on screen, a change isn't notified
  sam.raw({ t: 'meetview', ids: [id] });
  await sleep(50);
  clear(sam, mia);
  await kenny.op('meetup.save', { meetup: { id, ...hachiko, at: Date.now() + 20 * MIN } });
  await sleep(100);
  assert.equal(meetNotes(sam).length, 0, 'Sam is looking at it');
  assert.equal(meetNotes(mia).length, 1);
  sam.raw({ t: 'meetview', ids: [] });
  endAll();
});

test('a meet-up made under 15 minutes away doesn’t also send the reminder', async () => {
  clear(kenny, sam, mia);
  await kenny.op('meetup.save', { meetup: { id: newId(), ...hachiko, at: Date.now() + 10 * MIN } });
  app.meetupTick();
  await sleep(80);
  assert.equal(meetNotes(sam).length, 1, 'just the new meet-up');
  endAll();
});

test('people are marked here from live locations, and it ends when everyone has arrived', async () => {
  clear(kenny, sam, mia);
  const id = newId();
  await kenny.op('meetup.save', { meetup: { id, ...hachiko, at: Date.now() + 10 * MIN } });
  for (const p of [kenny, sam]) await p.op('loc.share', { on: true });
  await sam.op('loc.update', { lat: hachiko.lat + 0.0003, lng: hachiko.lng, acc: 10 });
  await sleep(100);
  const m = mia.meetups.find((x) => x.id === id);
  assert.equal(m.answers[sam.id].state, 'here'); assert.equal(m.answers[sam.id].auto, true);
  await kenny.op('loc.update', { lat: hachiko.lat + 0.01, lng: hachiko.lng, acc: 10 }); // a kilometre off
  await sleep(60);
  assert.equal(mia.meetups.find((x) => x.id === id).answers[kenny.id].state, 'coming');
  await mia.op('meetup.answer', { id, state: 'cant' });
  await kenny.op('meetup.answer', { id, state: 'here' }); // "I'm here"
  await sleep(100);
  assert.equal(mia.meetups.some((x) => x.id === id), false, 'everyone there or not coming: done');
  assert.equal(db.prepare('SELECT end_reason FROM meetups WHERE id = ?').get(id).end_reason, 'arrived');
  assert.equal(mia.chatUpdates.filter((c) => c.meetup?.id === id).pop().meetup.status, 'ended');
  for (const p of [kenny, sam]) await p.op('loc.share', { on: false });
});

test('a location from earlier in the day, far before the time, doesn’t count as arriving', async () => {
  const id = newId();
  await kenny.op('meetup.save', { meetup: { id, ...hachiko, at: Date.now() + 3 * 60 * MIN } }); // 3 hours away
  await sam.op('loc.share', { on: true });
  await sam.op('loc.update', { lat: hachiko.lat, lng: hachiko.lng, acc: 5 });
  await sleep(80);
  assert.equal(kenny.meetups.find((x) => x.id === id).answers[sam.id], undefined, 'standing there at lunch isn’t arriving for dinner');
  await sam.op('loc.share', { on: false });
  endAll();
});

test('it clears an hour after its time', async () => {
  const id = newId();
  await kenny.op('meetup.save', { meetup: { id, ...hachiko, at: Date.now() + 20 * MIN } });
  db.prepare('UPDATE meetups SET at = ? WHERE id = ?').run(Date.now() - 61 * MIN, id);
  app.meetupTick();
  await sleep(80);
  assert.equal(sam.meetups.some((x) => x.id === id), false);
  assert.equal(db.prepare('SELECT end_reason FROM meetups WHERE id = ?').get(id).end_reason, 'time');
});

test('leaving the subgroup drops you out of its meet-up', async () => {
  const id = newId();
  await kenny.op('meetup.save', { meetup: { id, ...hachiko, at: Date.now() + 30 * MIN, groupId } });
  await sleep(60);
  assert.ok(sam.meetups.some((x) => x.id === id));
  await kenny.op('group.save', { group: { id: groupId, name: 'Ramen crew', color: '#2E7D32', memberIds: [kenny.id] } });
  await sleep(100);
  assert.equal(sam.meetups.some((x) => x.id === id), false);
  endAll();
});

test('the banner’s words', async () => {
  const t = await import('../public/js/meetup-text.js');
  const L = await import('../public/js/leaveby.js');
  const now = Date.UTC(2027, 0, 10, 8, 42); // 17:42 in Tokyo
  const at = Date.UTC(2027, 0, 10, 9, 0);   // 18:00
  assert.equal(t.countdownText(at, now), 'in 18 min');
  assert.equal(t.countdownText(at, at - 80 * MIN), 'in 1 h 20 min');
  assert.equal(t.countdownText(at, at + 20e3), 'now');
  assert.equal(t.countdownText(at, at + 12 * MIN), '12 min ago');
  assert.equal(t.distanceText(0.343), '340 m'); assert.equal(t.distanceText(1.234), '1.2 km'); assert.equal(t.distanceText(14.4), '14 km');
  const m = { ...hachiko, at, people: [1, 2, 3, 4], answers: { 1: { state: 'coming' }, 2: { state: 'late', lateUntil: at + 10 * MIN }, 3: { state: 'here' } } };
  assert.equal(t.bannerLine(m, { now, from: { lat: hachiko.lat + 0.0108, lng: hachiko.lng } }), '18:00 · in 18 min · 1.2 km away');
  assert.equal(t.bannerLine(m, { now, from: { lat: hachiko.lat, lng: hachiko.lng } }), '18:00 · in 18 min · you’re here');
  assert.equal(t.bannerLine(m, { now }), '18:00 · in 18 min', 'no position: no distance');
  assert.equal(t.tally(m).text, '1 here, 1 on the way, 1 late, 1 not answered');
  assert.equal(t.answerText(m.answers[2]), 'Running late, there by 18:10');
  assert.equal(t.answerText(undefined), 'Hasn’t answered');
  assert.equal(t.quickTime(15, Date.UTC(2027, 0, 10, 8, 42, 30)), Date.UTC(2027, 0, 10, 9, 0), '15 min from 17:42:30, rounded up to 18:00');
  const opts = { tz: 'Asia/Tokyo', zonedMs: L.zonedMs, zonedDay: L.zonedDay, addDay: L.addDay };
  assert.equal(t.pickedTime('18:30', { ...opts, now }), Date.UTC(2027, 0, 10, 9, 30), 'later today');
  assert.equal(t.pickedTime('09:00', { ...opts, now }), Date.UTC(2027, 0, 11, 0, 0), 'already gone today: tomorrow');
  assert.equal(t.pickedTime('', { ...opts, now }), null);
});
