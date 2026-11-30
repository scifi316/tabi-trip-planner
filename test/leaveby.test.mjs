// Travel days (TA-37): the leave-by card's times and words, checked against the group's real January 2027
// travel days, and flights and trains syncing live between phones.
//
// The flights and dates are the trip's own. Stays are named by area only, at rough area coordinates, with
// no addresses, because this repository is public.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  zonedMs, zonedDay, clock, duration, estimateMinutes, shortName, airportCode, originStay, onLeg, leaveBy, nextLeg, cardText, explain, BUFFER_DEFAULT,
} from '../public/js/leaveby.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
const TZ = 'Asia/Tokyo';
const at = (day, time) => zonedMs(day, time, TZ);

// ---------- the trip's travel days ----------
const STAYS = [
  { id: 's_izumisano', name: 'Izumisano house', lat: 34.41, lng: 135.33, startDay: '2027-01-09', endDay: '2027-01-12' },
  { id: 's_sapporo', name: 'Sapporo stay', lat: 42.99, lng: 141.35, startDay: '2027-01-13', endDay: '2027-01-16' },
  { id: 's_tokyo', name: 'Tokyo stay', lat: 35.55, lng: 139.75, startDay: '2027-01-17', endDay: '2027-01-18' },
  { id: 's_naha', name: 'Naha stay', lat: 26.22, lng: 127.68, startDay: '2027-01-19', endDay: '2027-01-21' },
  { id: 's_usj', name: 'USJ house', lat: 34.67, lng: 135.43, startDay: '2027-01-22', endDay: '2027-01-22' },
];
const KIX = { name: 'Kansai Airport (KIX)', lat: 34.4320, lng: 135.2304 };
const CTS = { name: 'New Chitose (CTS)', lat: 42.7752, lng: 141.6923 };
const HND = { name: 'Haneda (HND)', lat: 35.5494, lng: 139.7798 };
const OKA = { name: 'Naha (OKA)', lat: 26.1958, lng: 127.6459 };
const LEGS = {
  // The plan: about 15 minutes from the house to KIX, at the airport by 11:55
  jan13: { id: 'l_jan13', kind: 'flight', number: 'Peach MM111', from: KIX, to: CTS, departDay: '2027-01-13', departTime: '13:55', arriveDay: '2027-01-13', arriveTime: '15:50', travelMin: 15 },
  // The plan: 1 h 15 to 1 h 30 from the Sapporo stay to CTS (no travel time set, so the card guesses)
  jan17: { id: 'l_jan17', kind: 'flight', number: 'AIRDO 24', from: CTS, to: HND, departDay: '2027-01-17', departTime: '13:30', arriveDay: '2027-01-17', arriveTime: '15:10' },
  // The plan: out of the Tokyo stay in the morning, back at Haneda by 17:55
  jan19: { id: 'l_jan19', kind: 'flight', number: 'JAL JL925', from: HND, to: OKA, departDay: '2027-01-19', departTime: '19:55', arriveDay: '2027-01-19', arriveTime: '22:35' },
  // The plan: leave the Naha stay at 9:30 on the Yui Rail, at OKA around 10:10
  jan22: { id: 'l_jan22', kind: 'flight', number: 'Jetstar GK350', from: OKA, to: KIX, departDay: '2027-01-22', departTime: '12:05', arriveDay: '2027-01-22', arriveTime: '14:05', travelMin: 40 },
};
const card = (leg, time) => { const m = leaveBy(leg, { stays: STAYS, tz: TZ, now: at(leg.departDay, time) }); return { m, t: cardText(m, TZ) }; };

test('Jan 13: checked out at 10:00, so the card says when to be at KIX', () => {
  const { m, t } = card(LEGS.jan13, '08:00');
  assert.equal(m.stay.id, 's_izumisano');
  assert.equal(clock(m.leave, TZ), '11:40');
  assert.equal(m.lead, 'be-at');
  assert.equal(t.title, 'KIX to CTS 13:55');
  assert.equal(t.number, 'Peach MM111');
  assert.equal(t.main, 'Be at KIX by 11:55'); // the plan's own time
  assert.equal(t.sub, 'Checkout from Izumisano house by 10:00, 15 min from there.');
  assert.equal(m.state, 'later');
});

test('Jan 17: leave the Sapporo stay by 10:00, with the travel time guessed from the distance', () => {
  const { m, t } = card(LEGS.jan17, '08:00');
  assert.equal(m.travelMin, 90); // the plan says 1 h 15 to 1 h 30
  assert.equal(m.estimated, true);
  assert.equal(m.lead, 'leave'); // checkout is 10:00, the same time, so leaving is what matters
  assert.equal(t.main, 'Leave Sapporo stay by 10:00');
  assert.equal(t.sub, 'About 1 h 30 min to CTS, there 2 h before.');
  assert.equal(clock(m.atBy, TZ), '11:30'); // the plan's "be there by 11:30"
});

test('Jan 19: an evening flight after checkout, so be at Haneda by 17:55', () => {
  const { m, t } = card(LEGS.jan19, '12:00');
  assert.equal(m.lead, 'be-at');
  assert.equal(t.main, 'Be at HND by 17:55'); // the plan's 5:55 PM
  assert.match(t.sub, /^Checkout from Tokyo stay by 10:00, about \d+ min from there\.$/);
});

test('Jan 22: leave the Naha stay by 9:25, five minutes before the plan says', () => {
  const { m, t } = card(LEGS.jan22, '08:00');
  assert.equal(t.main, 'Leave Naha stay by 9:25');
  assert.equal(t.sub, '40 min to OKA, there 2 h before.');
  assert.equal(clock(m.atBy, TZ), '10:05');
  // The plan's 9:30 start gets there around 10:10, which is inside the 2 hours. The card says go.
  const late = card(LEGS.jan22, '09:30');
  assert.equal(late.m.state, 'go');
  assert.equal(late.t.main, 'Time to go: be at OKA by 10:05');
  assert.equal(late.t.sub, '40 min from Naha stay.');
});

// ---------- the card's states ----------
test('the card counts down in the last hour, then says go, then says it is late', () => {
  assert.equal(card(LEGS.jan22, '08:24').m.state, 'later');
  const soon = card(LEGS.jan22, '08:30');
  assert.equal(soon.m.state, 'soon');
  assert.equal(soon.t.main, 'Leave Naha stay by 9:25 · in 55 min');
  const late = card(LEGS.jan22, '10:06');
  assert.equal(late.m.state, 'late');
  assert.equal(late.t.main, 'Departs in 1 h 59 min');
  assert.equal(late.t.sub, 'Past the be-there time of 10:05. Head straight to OKA.');
  assert.equal(card(LEGS.jan22, '12:05').t.main, 'Departing now');
});

test('leading with "Be at", the card has no "go": after checkout you could be anywhere', () => {
  assert.equal(card(LEGS.jan13, '11:50').m.state, 'soon');
  assert.equal(card(LEGS.jan13, '11:50').t.main, 'Be at KIX by 11:55 · in 5 min');
  assert.equal(card(LEGS.jan13, '11:45').m.state, 'soon');
  assert.equal(card(LEGS.jan13, '11:56').m.state, 'late');
});

test('a checkout time on the stay moves the switch to "Be at"', () => {
  const stays = STAYS.map((s) => (s.id === 's_izumisano' ? { ...s, checkoutBy: '12:00' } : s));
  const m = leaveBy(LEGS.jan13, { stays, tz: TZ, now: at('2027-01-13', '08:00') });
  assert.equal(m.lead, 'leave');
  assert.equal(cardText(m, TZ).main, 'Leave Izumisano house by 11:40');
});

test('with no stay that night, the card only says when to be there', () => {
  const m = leaveBy({ ...LEGS.jan22, travelMin: null }, { stays: [], tz: TZ, now: at('2027-01-22', '08:00') });
  assert.equal(m.leave, null);
  assert.equal(m.lead, 'be-at');
  const t = cardText(m, TZ);
  assert.equal(t.main, 'Be at OKA by 10:05');
  assert.equal(t.sub, '2 h before departure.');
  // A travel time set by hand still gives a leave-by time, from "your stay"
  const own = leaveBy(LEGS.jan22, { stays: [], tz: TZ, now: at('2027-01-22', '08:00') });
  assert.equal(own.travelMin, 40);
  assert.equal(cardText(own, TZ).main, 'Leave your stay by 9:25');
});

test('each kind has its own time to be there early, and a leg can set its own', () => {
  assert.deepEqual(BUFFER_DEFAULT, { flight: 120, train: 20, bus: 20, ferry: 30, other: 20 });
  const train = { ...LEGS.jan22, kind: 'train', bufferMin: null };
  assert.equal(clock(leaveBy(train, { stays: STAYS, tz: TZ }).atBy, TZ), '11:45');
  assert.equal(clock(leaveBy({ ...LEGS.jan22, bufferMin: 90 }, { stays: STAYS, tz: TZ }).atBy, TZ), '10:35');
  assert.equal(clock(leaveBy({ ...LEGS.jan22, bufferMin: 0 }, { stays: STAYS, tz: TZ }).atBy, TZ), '12:05');
});

// ---------- which leg shows ----------
test('the card shows on the travel day, or within 12 hours of leaving, until departure', () => {
  const legs = Object.values(LEGS);
  const opts = (day, time) => ({ userId: 1, stays: STAYS, tz: TZ, now: at(day, time) });
  assert.equal(nextLeg(legs, opts('2027-01-13', '06:00'))?.leg.id, 'l_jan13');
  assert.equal(nextLeg(legs, opts('2027-01-12', '20:00')), null); // 15 h 40 before leaving
  assert.equal(nextLeg(legs, opts('2027-01-12', '23:50'))?.leg.id, 'l_jan13'); // 11 h 50 before
  assert.equal(nextLeg(legs, opts('2027-01-13', '13:56')), null); // it's gone
  assert.equal(nextLeg(legs, opts('2027-01-15', '12:00')), null); // nothing that day
  // Two on one day: the next one to leave
  const two = [...legs, { ...LEGS.jan13, id: 'l_later', departTime: '18:00' }];
  assert.equal(nextLeg(two, opts('2027-01-13', '14:00'))?.leg.id, 'l_later');
});

test('a leg for one subgroup shows only for the people in it', () => {
  const groups = [{ id: 'g_okinawa', name: 'Okinawa crew', memberIds: [1, 2] }];
  const leg = { ...LEGS.jan22, groupId: 'g_okinawa' };
  assert.equal(onLeg(leg, 1, groups), true);
  assert.equal(onLeg(leg, 3, groups), false);
  assert.equal(onLeg({ ...leg, groupId: 'g_gone' }, 3, groups), true); // a removed subgroup means everyone
  assert.equal(onLeg(LEGS.jan22, 3, groups), true);
  const now = at('2027-01-22', '08:00');
  assert.equal(nextLeg([leg], { userId: 3, groups, stays: STAYS, tz: TZ, now }), null);
  assert.equal(nextLeg([leg], { userId: 2, groups, stays: STAYS, tz: TZ, now })?.leg.id, 'l_jan22');
});

// ---------- the pieces ----------
test('trip times turn into the right moment, whatever zone the phone is in', () => {
  assert.equal(zonedMs('2027-01-13', '13:55', 'Asia/Tokyo'), Date.UTC(2027, 0, 13, 4, 55));
  assert.equal(zonedMs('2027-07-01', '12:00', 'Europe/London'), Date.UTC(2027, 6, 1, 11, 0));
  assert.equal(zonedMs('2027-01-01', '00:30', 'Asia/Tokyo'), Date.UTC(2026, 11, 31, 15, 30));
  assert.equal(zonedMs('2027-1-13', '13:55'), null);
  assert.equal(zonedMs('2027-01-13', '1:55'), null);
  assert.equal(zonedDay(Date.UTC(2026, 11, 31, 15, 30), 'Asia/Tokyo'), '2027-01-01');
  assert.equal(clock(Date.UTC(2027, 0, 13, 0, 5), 'Asia/Tokyo'), '9:05');
  assert.equal(duration(15), '15 min');
  assert.equal(duration(60), '1 h');
  assert.equal(duration(95), '1 h 35 min');
});

test('the time to get there is guessed from the distance, at least 15 minutes', () => {
  assert.equal(estimateMinutes(KIX, KIX), 15);
  assert.equal(estimateMinutes({ lat: null, lng: null }, KIX), null);
  assert.equal(estimateMinutes(STAYS[1], CTS), 90);
  assert.equal(estimateMinutes(STAYS[3], OKA), 25);
});

test('airports show as their codes on the card', () => {
  assert.equal(shortName(KIX), 'KIX');
  assert.equal(shortName({ name: 'Kansai International Airport' }), 'KIX');
  assert.equal(shortName({ name: 'Haneda Airport Terminal 3' }), 'HND');
  assert.equal(shortName({ name: '那覇空港' }), 'OKA');
  assert.equal(shortName({ name: 'Kyoto Station' }), 'Kyoto Station');
  assert.equal(shortName({ name: 'Kobe Station' }), 'Kobe Station'); // not an airport
  assert.equal(airportCode('Shin-Osaka'), null);
});

test('you leave from the stay you slept in last night', () => {
  assert.equal(originStay(STAYS, '2027-01-13').id, 's_izumisano');
  assert.equal(originStay(STAYS, '2027-01-14').id, 's_sapporo');
  assert.equal(originStay(STAYS, '2027-01-09').id, 's_izumisano'); // the first day: tonight's
  assert.equal(originStay(STAYS, '2027-02-01'), null);
  assert.equal(originStay([{ id: 'all', name: 'One place' }], '2027-01-13').id, 'all'); // no dates: the whole trip
});

test('the leg sheet says how the time was worked out', () => {
  const m = (leg) => leaveBy(leg, { stays: STAYS, tz: TZ, now: at(leg.departDay, '07:00') });
  assert.equal(explain(m(LEGS.jan22), TZ), 'Leave Naha stay by 9:25: 40 min to OKA, then 2 h there before it leaves.');
  assert.match(explain(m(LEGS.jan13), TZ), /Checkout is at 10:00, so you'll be out before that\.$/);
  assert.match(explain(m(LEGS.jan17), TZ), /^Leave Sapporo stay by 10:00: about 1 h 30 min .* a guess from the distance/);
  assert.equal(explain(leaveBy(LEGS.jan19, { stays: [], tz: TZ }), TZ), "Be at HND by 17:55, 2 h before it leaves. Add where you're staying to get a leave-by time.");
});

// ---------- the server: flights and trains sync live ----------
const { openDb } = await import('../server/db.js');
const { createBlobStore } = await import('../server/blobs.js');
const { createApp } = await import('../server/app.js');
const { WebSocket } = await import('ws');

async function startApp() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tabi-legs-test-'));
  const db = openDb(dir);
  const app = createApp({ db, blobs: createBlobStore(dir, null), root: ROOT, dataDir: dir, env: { ...process.env, ACCESS_KEY: '' } });
  await new Promise((r) => app.server.listen(0, r));
  const base = `http://127.0.0.1:${app.server.address().port}`;
  return { base, db, stop: async () => { await app.close(); db.close(); fs.rmSync(dir, { recursive: true, force: true }); } };
}
const cookieOf = (r) => r.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
const post = (base, p, body) => fetch(`${base}${p}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

// A phone: the WebSocket, every message it gets, and ops that wait for their ack
function client(base, cookie) {
  const ws = new WebSocket(`${base.replace('http', 'ws')}/ws`, { headers: { cookie } });
  const got = [];
  const waiters = [];
  let n = 0;
  ws.on('message', (raw) => {
    const m = JSON.parse(raw);
    got.push(m);
    for (const w of waiters.splice(0)) if (!w.test(m)) waiters.push(w); else w.resolve(m);
  });
  const next = (test, ms = 3000) => {
    const hit = got.find(test);
    if (hit) { got.splice(got.indexOf(hit), 1); return Promise.resolve(hit); }
    return new Promise((resolve, reject) => {
      const w = { test, resolve: (m) => { clearTimeout(timer); got.splice(got.indexOf(m), 1); resolve(m); } };
      const timer = setTimeout(() => { waiters.splice(waiters.indexOf(w), 1); reject(new Error('timed out')); }, ms);
      waiters.push(w);
    });
  };
  const op = (name, data) => { const id = `t${++n}`; ws.send(JSON.stringify({ t: 'op', id, op: name, data })); return next((m) => m.t === 'ack' && m.id === id); };
  const open = new Promise((r, j) => { ws.once('open', r); ws.once('error', j); });
  return { ws, got, next, op, open, close: () => ws.close() };
}

test('flights and trains sync live, and a new phone gets them with everything else', async () => {
  const app = await startApp();
  const phones = [];
  try {
    const setup = await post(app.base, '/api/setup', { tripName: 'Japan 2027', name: 'Kenny', password: 'secret123' });
    assert.equal(setup.status, 200);
    const admin = client(app.base, cookieOf(setup));
    phones.push(admin);
    await admin.open;
    const first = await admin.next((m) => m.t === 'state');
    assert.deepEqual(first.legs, []);
    const join = await post(app.base, '/api/join', { code: first.trip.joinCode, name: 'Kai', password: 'secret456' });
    assert.equal(join.status, 200);
    const kai = client(app.base, cookieOf(join));
    phones.push(kai);
    await kai.open;
    await kai.next((m) => m.t === 'state');

    // Kenny adds the Jan 22 flight; Kai's phone gets it straight away
    const leg = { ...LEGS.jan22, notes: 'Meet at the Jetstar counter' };
    assert.deepEqual(await admin.op('leg.save', { leg }).then((a) => a.ok), true);
    const synced = await kai.next((m) => m.t === 'legs');
    assert.equal(synced.legs.length, 1);
    const got = synced.legs[0];
    assert.deepEqual(
      { id: got.id, kind: got.kind, from: got.from, to: got.to, departDay: got.departDay, departTime: got.departTime, arriveDay: got.arriveDay, arriveTime: got.arriveTime, number: got.number, bufferMin: got.bufferMin, travelMin: got.travelMin, groupId: got.groupId, notes: got.notes },
      { id: 'l_jan22', kind: 'flight', from: OKA, to: KIX, departDay: '2027-01-22', departTime: '12:05', arriveDay: '2027-01-22', arriveTime: '14:05', number: 'Jetstar GK350', bufferMin: null, travelMin: 40, groupId: null, notes: 'Meet at the Jetstar counter' },
    );
    const added = await kai.next((m) => m.t === 'activity' && /added a flight/.test(m.item.text));
    assert.equal(added.item.text, 'Kenny added a flight, Naha (OKA) to Kansai Airport (KIX) on 2027-01-22 at 12:05');

    // Kai changes it to the JAL flight to Itami; Kenny's phone gets the change
    assert.equal((await kai.op('leg.save', { leg: { ...leg, number: 'JAL JL2084', to: { name: 'Itami Airport (ITM)', lat: 34.7855, lng: 135.4382 }, arriveTime: '13:55', travelMin: null } })).ok, true);
    await admin.next((m) => m.t === 'legs' && m.legs[0].number === 'JAL JL2084');
    assert.equal((await admin.next((m) => m.t === 'activity' && /changed/.test(m.item.text))).item.text, 'Kai changed a flight, Naha (OKA) to Itami Airport (ITM) on 2027-01-22 at 12:05');

    // A phone that connects now gets it in its first snapshot
    const later = client(app.base, cookieOf(join));
    phones.push(later);
    await later.open;
    const snap = await later.next((m) => m.t === 'state');
    assert.equal(snap.legs.length, 1);
    assert.equal(snap.legs[0].travelMin, null);
    assert.equal(snap.legs[0].to.name, 'Itami Airport (ITM)');

    // Removing it removes it for everyone, and the same one can't be saved back
    assert.equal((await kai.op('leg.delete', { id: 'l_jan22' })).ok, true);
    assert.deepEqual((await admin.next((m) => m.t === 'legs' && m.legs.length === 0)).legs, []);
    assert.match((await kai.op('leg.delete', { id: 'l_jan22' })).error, /already gone/);
    assert.match((await kai.op('leg.save', { leg })).error, /was removed/);
  } finally {
    phones.forEach((p) => p.close());
    await app.stop();
  }
});

test('the server turns away a flight or train it could not show', async () => {
  const app = await startApp();
  let phone;
  try {
    const setup = await post(app.base, '/api/setup', { tripName: 'T', name: 'Kenny', password: 'secret123' });
    phone = client(app.base, cookieOf(setup));
    await phone.open;
    await phone.next((m) => m.t === 'state');
    const base = { ...LEGS.jan13, id: 'l_check1' };
    const err = async (leg) => (await phone.op('leg.save', { leg })).error;
    assert.equal(await err({ ...base, id: 'x' }), 'Bad leg id');
    assert.match(await err({ ...base, kind: 'rocket' }), /flight, train, bus, ferry or other/);
    assert.match(await err({ ...base, from: { name: '', lat: 1, lng: 1 } }), /Where does it leave/);
    assert.match(await err({ ...base, to: { name: 'CTS', lat: null, lng: null } }), /Find where it arrives on the map/);
    assert.match(await err({ ...base, departTime: '' }), /When does it leave/);
    assert.match(await err({ ...base, departDay: '13/01/2027' }), /Dates must look like/);
    assert.match(await err({ ...base, departTime: '1:55pm' }), /Times must look like/);
    assert.match(await err({ ...base, arriveTime: '12:00' }), /arrive after it leaves/);
    assert.match(await err({ ...base, bufferMin: 700 }), /between 0 and 600/);
    assert.match(await err({ ...base, travelMin: -5 }), /between 0 and 600/);
    assert.match(await err({ ...base, groupId: 'g_nobody' }), /subgroup is gone/);
    // An overnight one is fine, and no arrival time means no arrival day
    assert.equal((await phone.op('leg.save', { leg: { ...base, departTime: '23:30', arriveDay: '2027-01-14', arriveTime: '06:10' } })).ok, true);
    assert.equal((await phone.op('leg.save', { leg: { ...base, id: 'l_check2', arriveDay: '2027-01-13', arriveTime: null } })).ok, true);
    const rows = app.db.prepare('SELECT id, arrive_day, arrive_time FROM legs ORDER BY id').all().map((r) => ({ ...r }));
    assert.deepEqual(rows, [{ id: 'l_check1', arrive_day: '2027-01-14', arrive_time: '06:10' }, { id: 'l_check2', arrive_day: null, arrive_time: null }]);
    // A subgroup that exists is fine
    assert.equal((await phone.op('group.save', { group: { id: 'g_okinawa', name: 'Okinawa crew', memberIds: [1] } })).ok, true);
    assert.equal((await phone.op('leg.save', { leg: { ...base, groupId: 'g_okinawa' } })).ok, true);
    assert.equal(app.db.prepare("SELECT group_id FROM legs WHERE id = 'l_check1'").get().group_id, 'g_okinawa');
  } finally {
    phone?.close();
    await app.stop();
  }
});

// ---------- the app is wired up ----------
test('the leave-by card is wired into the app', () => {
  const sw = read('public/sw.js');
  assert.match(sw, /'\/js\/legs\.js'/);
  assert.match(sw, /'\/js\/leaveby\.js'/);
  assert.match(read('public/js/map.js'), /initLeaveCard\(\)/);
  const store = read('public/js/store.js');
  assert.match(store, /case 'legs':/);
  assert.match(store, /state\.legs = m\.legs/);
  const html = read('public/index.html');
  assert.match(html, /id="leave-card"/);
  assert.match(read('public/js/itinerary.js'), /legLinesHtml\(day\)/);
  assert.match(read('public/js/stays.js'), /legsListHtml\(\)/);
  // every icon the card and sheets use is in the sprite
  const icons = new Set([...html.matchAll(/<symbol id="i-([a-z-]+)"/g)].map((x) => x[1]));
  const src = read('public/js/legs.js') + read('public/js/leaveby.js');
  const used = new Set([...src.matchAll(/icon\('([a-z-]+)'/g)].map((x) => x[1]).concat(['plane', 'train', 'route']));
  for (const name of used) assert.ok(icons.has(name), `missing icon ${name}`);
  // leaveby.js stays free of the DOM so Node can test it
  assert.doesNotMatch(read('public/js/leaveby.js'), /^import /m);
});
