// Data fixes for 1.9, from the 1.8.14 smoke test:
// #47 a majority veto counts people in the trip now, not former members
// #50 TSV import keeps commas inside a field
// #52 one subgroup at a time is kept by the server, and former members can't be added
// #53 removing someone sends every place they'd voted on again, so their votes disappear everywhere
// #56 null spots, impossible dates and times, blank subgroup names and edits to removed places are refused
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';
import { parseCsv } from '../public/js/parsers.js';

const { openDb } = await import('../server/db.js');
const { createBlobStore } = await import('../server/blobs.js');
const { createApp } = await import('../server/app.js');
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'tabi-datafix-test-'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let app, db, base, kenny, code;
const people = {};

const cookieOf = (r) => r.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
async function phone(cookie) {
  const ws = new WebSocket(`${base.replace('http', 'ws')}/ws`, { headers: { cookie, origin: base } });
  const p = { msgs: [], state: null, acks: new Map(), n: 0 };
  ws.on('message', (raw) => { const m = JSON.parse(raw); p.msgs.push(m); if (m.t === 'state') p.state = m; if (m.t === 'ack') p.acks.get(m.id)?.(m); });
  await new Promise((r, j) => { ws.once('open', r); ws.once('error', j); });
  for (let i = 0; i < 100 && !p.state; i++) await sleep(10);
  p.op = (op, data) => new Promise((r) => { const id = `x${++p.n}`; p.acks.set(id, r); ws.send(JSON.stringify({ t: 'op', id, op, data })); });
  p.id = p.state.me.id;
  p.close = () => ws.close();
  return p;
}
async function join(name, i) {
  const j = await fetch(`${base}/api/join`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base, 'CF-Connecting-IP': `10.4.4.${i}` }, body: JSON.stringify({ code, name, password: 'secret123' }) });
  return (people[name] = await phone(cookieOf(j)));
}
before(async () => {
  db = openDb(DIR);
  app = createApp({ db, blobs: createBlobStore(DIR, null), root: ROOT, dataDir: DIR, env: { ...process.env, DEV_KEY: '' } });
  await new Promise((r) => app.server.listen(0, r));
  base = `http://127.0.0.1:${app.server.address().port}`;
  const s = await fetch(`${base}/api/setup`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base }, body: JSON.stringify({ tripName: 'Data', name: 'Kenny', password: 'secret123', start: '2027-01-08', end: '2027-01-24' }) });
  kenny = await phone(cookieOf(s));
  code = kenny.state.trip.joinCode;
  let i = 1;
  for (const n of ['Sam', 'Mia', 'Kai', 'Ana', 'Ben', 'Cy', 'Dee', 'Eve']) await join(n, i++);
});
after(async () => { kenny.close(); for (const p of Object.values(people)) p.close(); await app.close(); db.close(); fs.rmSync(DIR, { recursive: true, force: true }); });

let n = 0;
const place = async (extra = {}) => {
  const id = `pl_data${String(++n).padStart(4, '0')}`;
  const r = await kenny.op('place.add', { place: { id, name: `Place ${n}`, lat: 35.66, lng: 139.7, ...extra } });
  assert.equal(r.ok, true, r.error);
  return id;
};
const status = (id) => db.prepare('SELECT status FROM places WHERE id = ?').get(id).status;

test('#47: a majority veto needs more than half of the people in the trip now, not former members', async () => {
  await kenny.op('trip.update', { vetoRule: 'majority' });
  // 9 people; 3 leave: 6 in the trip, 9 accounts
  for (const name of ['Cy', 'Dee', 'Eve']) assert.equal((await kenny.op('user.remove', { id: people[name].id })).ok, true);
  const id = await place();
  for (const name of ['Sam', 'Mia', 'Kai']) await people[name].op('place.vote', { id, value: 'veto' });
  assert.equal(status(id), 'suggested', '3 of 6 is half, not a majority');
  await people.Ana.op('place.vote', { id, value: 'veto' });
  assert.equal(status(id), 'vetoed', '4 of 6 is a majority (it needed 5 of 9 before)');
  await kenny.op('trip.update', { vetoRule: 'single' });
});

test('#53: removing someone takes their votes off every phone, even where they were the only voter', async () => {
  const only = await place(), shared = await place(), none = await place();
  await people.Ben.op('place.vote', { id: only, value: 'up' });
  await people.Ben.op('place.vote', { id: shared, value: 'up' });
  await people.Sam.op('place.vote', { id: shared, value: 'up' });
  await people.Sam.op('place.vote', { id: none, value: 'up' });
  await sleep(50);
  const mark = kenny.msgs.length;
  await kenny.op('user.remove', { id: people.Ben.id });
  await sleep(100);
  const sent = kenny.msgs.slice(mark).filter((m) => m.t === 'place').map((m) => m.place);
  const onlyNow = sent.find((p) => p.id === only), sharedNow = sent.find((p) => p.id === shared);
  assert.ok(onlyNow, 'the place only they voted on is sent again');
  assert.equal(Object.keys(onlyNow.votes || {}).length, 0, 'with no votes');
  assert.ok(sharedNow && !(String(people.Ben.id) in (sharedNow.votes || {})), 'and the shared one without theirs');
  assert.equal(sent.some((p) => p.id === none), false, 'places they never voted on aren’t sent');
});

test('#52: someone is in one subgroup at a time, and former members can’t be added', async () => {
  const save = (id, name, start, end, members) => kenny.op('group.save', { group: { id, name, color: '#2E7D32', startDay: start, endDay: end, memberIds: members.map((x) => x.id) } });
  assert.equal((await save('g_hakone01', 'Hakone', '2027-01-10', '2027-01-11', [people.Mia, people.Sam])).ok, true);
  assert.equal((await save('g_osaka001', 'Osaka', '2027-01-15', '2027-01-16', [people.Mia])).ok, true);
  people.Mia.msgs.length = 0;
  // Kyoto overlaps Hakone (11th) but not Osaka
  assert.equal((await save('g_kyoto001', 'Kyoto', '2027-01-11', '2027-01-13', [people.Mia, people.Kai])).ok, true);
  const groups = (uid) => db.prepare('SELECT subgroup_id FROM subgroup_members WHERE user_id = ? ORDER BY subgroup_id').all(uid).map((r) => r.subgroup_id);
  assert.deepEqual(groups(people.Mia.id), ['g_kyoto001', 'g_osaka001'], 'out of Hakone, still in Osaka');
  assert.deepEqual(groups(people.Sam.id), ['g_hakone01'], 'Sam stays in Hakone');
  await sleep(80);
  const told = people.Mia.msgs.filter((m) => m.t === 'notif').map((m) => m.item.text);
  assert.ok(told.some((t) => /moved you from Hakone to Kyoto/.test(t)), `Mia is told: ${told}`);
  // One person at a time, the same
  assert.equal((await kenny.op('group.member', { id: 'g_hakone01', userId: people.Kai.id, on: true })).ok, true);
  assert.deepEqual(groups(people.Kai.id), ['g_hakone01']);
  // A subgroup with no dates overlaps them all
  assert.equal((await save('g_always01', 'Always', null, null, [people.Sam])).ok, true);
  assert.deepEqual(groups(people.Sam.id), ['g_always01']);
  // Former members
  const ben = people.Ben.id; // removed in the #53 test
  const r = await kenny.op('group.member', { id: 'g_osaka001', userId: ben, on: true });
  assert.equal(r.ok, false); assert.match(r.error, /no longer in the trip/);
  await save('g_osaka001', 'Osaka', '2027-01-15', '2027-01-16', [people.Mia, { id: ben }]);
  assert.deepEqual(groups(ben), [], 'left out of a saved subgroup');
});

test('#56: no null spots, impossible dates or times, blank subgroup names, or edits to removed places', async () => {
  for (const bad of [{ lat: null, lng: null }, { lat: '', lng: '' }]) {
    const r = await kenny.op('place.add', { place: { id: `pl_null${Math.random().toString(36).slice(2, 8)}`, name: 'Null Island', ...bad } });
    assert.equal(r.ok, false, `place with ${JSON.stringify(bad)}`);
  }
  const st = await kenny.op('stay.save', { stay: { id: 'st_null0001', name: 'Nowhere', lat: null, lng: null, checkIn: '2027-01-08', checkOut: '2027-01-10' } });
  assert.equal(st.ok, false, 'a stay at null');
  const id = await place();
  for (const [field, v] of [['day', '2026-13-45'], ['day', '2027-02-30'], ['time', '25:99'], ['time', '24:00'], ['time', '9:5']]) {
    const r = await kenny.op('place.update', { id, patch: { [field]: v } });
    assert.equal(r.ok, false, `${field} ${v}`);
  }
  for (const [field, v] of [['day', '2027-02-28'], ['day', '2028-02-29'], ['time', '23:59'], ['time', '00:00']]) {
    const r = await kenny.op('place.update', { id, patch: { [field]: v } });
    assert.equal(r.ok, true, `${field} ${v}: ${r.error}`);
  }
  const blank = await kenny.op('group.save', { group: { id: 'g_blank0001', name: '   ', color: '#2E7D32', memberIds: [] } });
  assert.equal(blank.ok, false); assert.match(blank.error, /name/);
  const spaced = await kenny.op('group.save', { group: { id: 'g_space0001', name: '  Ramen   crew ', color: '#2E7D32', memberIds: [] } });
  assert.equal(spaced.ok, true);
  assert.equal(db.prepare('SELECT name FROM subgroups WHERE id = ?').get('g_space0001').name, 'Ramen crew');
  // A removed place: others can't edit or vote on it; an admin can
  await people.Sam.op('place.delete', { id });
  const edit = await people.Mia.op('place.update', { id, patch: { name: 'Renamed' } });
  assert.equal(edit.ok, false); assert.match(edit.error, /removed/);
  const vote = await people.Mia.op('place.vote', { id, value: 'veto' });
  assert.equal(vote.ok, false);
  assert.equal((await kenny.op('place.update', { id, patch: { notes: 'admin note' } })).ok, true);
});

test('#50: a TSV file keeps commas inside its fields', () => {
  const rows = parseCsv('name\tlat\tlng\taddress\nShop 1, 2F\t35.66\t139.70\tShinjuku, Tokyo\n"Quoted\tname"\t35.1\t139.1\t\n', '\t');
  assert.equal(rows.length, 2);
  assert.deepEqual([rows[0].name, rows[0].lat, rows[0].lng, rows[0].address], ['Shop 1, 2F', 35.66, 139.7, 'Shinjuku, Tokyo']);
  assert.equal(rows[1].name, 'Quoted\tname');
  // CSV is as before
  const csv = parseCsv('name,lat,lng\n"Shop 1, 2F",35.66,139.70\n');
  assert.deepEqual([csv[0].name, csv[0].lat], ['Shop 1, 2F', 35.66]);
});
