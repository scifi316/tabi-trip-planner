// 1.10 on the server: live pool aiming (relayed, not stored, only to people who can watch) and Temari
// scores (the trip leaderboard and the record card in the trip chat).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';
import * as P from '../public/js/games/pool.js';

const { openDb } = await import('../server/db.js');
const { createBlobStore } = await import('../server/blobs.js');
const { createApp } = await import('../server/app.js');
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'tabi-live-test-'));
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
  p.raw = (o) => ws.send(JSON.stringify(o));
  p.aims = () => p.msgs.filter((m) => m.t === 'gameaim');
  p.id = p.state.me.id;
  p.close = () => ws.close();
  return p;
}
async function join(name, i) {
  const j = await fetch(`${base}/api/join`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base, 'CF-Connecting-IP': `10.5.5.${i}` }, body: JSON.stringify({ code, name, password: 'secret123' }) });
  return (people[name] = await phone(cookieOf(j)));
}
before(async () => {
  db = openDb(DIR);
  app = createApp({ db, blobs: createBlobStore(DIR, null), root: ROOT, dataDir: DIR, env: { ...process.env, DEV_KEY: '' } });
  await new Promise((r) => app.server.listen(0, r));
  base = `http://127.0.0.1:${app.server.address().port}`;
  const s = await fetch(`${base}/api/setup`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base }, body: JSON.stringify({ tripName: 'Live', name: 'Kenny', password: 'secret123', start: '2027-01-08', end: '2027-01-24' }) });
  kenny = await phone(cookieOf(s));
  people.Kenny = kenny;
  code = kenny.state.trip.joinCode;
  let i = 1;
  for (const n of ['Sam', 'Mia', 'Kai', 'Ana']) await join(n, i++);
});
after(async () => { for (const p of Object.values(people)) p.close(); await app.close(); db.close(); fs.rmSync(DIR, { recursive: true, force: true }); });

async function poolGame(a, b, chat = 'trip') {
  const r = await a.op('game.create', { kind: 'pool', chat, opponent: b.id });
  assert.equal(r.ok, true, r.error);
  assert.equal((await b.op('game.accept', { id: r.g.id })).ok, true);
  return r.g.id;
}
const clear = () => { for (const p of Object.values(people)) p.msgs.length = 0; };

test('live aim goes to everyone with the game open, cleaned up, and to nobody else', async () => {
  const id = await poolGame(kenny, people.Sam);
  for (const n of ['Sam', 'Mia']) people[n].raw({ t: 'gameview', id });
  kenny.raw({ t: 'gameview', id });
  await sleep(50); clear();
  kenny.raw({ t: 'gameaim', id, n: 0, a: 0.5, p: 999, s: [500, -500], c: [-5, 1e9], extra: '<b>' });
  await sleep(80);
  for (const n of ['Sam', 'Mia']) {
    const got = people[n].aims();
    assert.equal(got.length, 1, `${n} got it`);
    assert.deepEqual(got[0], { t: 'gameaim', id, by: kenny.id, n: 0, a: 0.5, p: P.MAX_POWER, s: [P.SPIN_MAX, -P.SPIN_MAX], c: [0, P.W] }, 'only the numbers, clamped to the table');
  }
  assert.equal(people.Kai.aims().length, 0, 'not to someone without the game open');
  assert.equal(kenny.aims().length, 0, 'not back to the sender');
  assert.equal(db.prepare('SELECT COUNT(*) n FROM game_moves WHERE game_id = ?').get(id).n, 0, 'nothing stored');
  // Too fast: one dropped
  await sleep(60); clear();
  kenny.raw({ t: 'gameaim', id, n: 0, a: 0.6, p: 10 });
  kenny.raw({ t: 'gameaim', id, n: 0, a: 0.7, p: 10 });
  await sleep(80);
  assert.equal(people.Mia.aims().length, 1, 'at most about 20 a second');
  // Rubbish and people who aren't playing: dropped
  await sleep(60); clear();
  kenny.raw({ t: 'gameaim', id, n: 0, a: 'NaN', p: 1 });
  await sleep(60);
  kenny.raw({ t: 'gameaim', id, n: -1, a: 0.1 });
  people.Mia.raw({ t: 'gameaim', id, n: 0, a: 1, p: 1 });
  await sleep(80);
  assert.equal(people.Sam.aims().length, 0, 'a bad angle, a bad shot number or a watcher’s aim go nowhere');
  // Gone
  kenny.raw({ t: 'gameaim', id, gone: true });
  await sleep(60);
  assert.deepEqual(people.Mia.aims().at(-1), { t: 'gameaim', id, by: kenny.id, gone: true });
});

test('live aim in a subgroup’s game stays in the subgroup; Connect 4 has none', async () => {
  const g = await kenny.op('group.save', { group: { id: 'g_livecrew', name: 'Crew', color: '#2E7D32', memberIds: [people.Sam.id, people.Kai.id] } });
  assert.equal(g.ok, true, g.error);
  const id = await poolGame(people.Sam, people.Kai, 'g:g_livecrew');
  people.Mia.raw({ t: 'gameview', id }); // not in Crew, but asks anyway
  people.Kai.raw({ t: 'gameview', id });
  await sleep(50); clear();
  people.Sam.raw({ t: 'gameaim', id, n: 0, a: 1.2, p: 5 });
  await sleep(80);
  assert.equal(people.Kai.aims().length, 1);
  assert.equal(people.Mia.aims().length, 0, 'someone outside the subgroup can’t watch its game');
  const c4 = await kenny.op('game.create', { kind: 'c4', chat: 'trip', opponent: people.Ana.id });
  await people.Ana.op('game.accept', { id: c4.g.id });
  people.Ana.raw({ t: 'gameview', id: c4.g.id });
  await sleep(80); clear();
  kenny.raw({ t: 'gameaim', id: c4.g.id, n: 0, a: 1, p: 5 });
  await sleep(80);
  assert.equal(people.Ana.aims().length, 0);
});

test('Temari scores: checked, counted once, each person’s best on the trip leaderboard', async () => {
  for (const bad of [{ score: -1, level: 1 }, { score: 1.5, level: 1 }, { score: 10, level: 0 }, { score: 9e6, level: 3 }, { score: 300000, level: 1 }, { score: 10, level: 1, game: 'snake' }]) {
    const r = await people.Mia.op('solo.score', { game: 'temari', ...bad });
    assert.equal(r.ok, false, JSON.stringify(bad));
  }
  clear();
  const r1 = await people.Mia.op('solo.score', { game: 'temari', score: 300, level: 1, clientId: 'm1' });
  assert.equal(r1.ok, true, r1.error);
  assert.equal(r1.record, false, 'too small for a record card');
  const again = await people.Mia.op('solo.score', { game: 'temari', score: 300, level: 1, clientId: 'm1' });
  assert.equal(again.resent, true);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM solo_scores').get().n, 1, 'sent twice, counted once');
  const r2 = await people.Mia.op('solo.score', { game: 'temari', score: 2500, level: 2, clientId: 'm2' });
  assert.equal(r2.record, true);
  const r3 = await people.Sam.op('solo.score', { game: 'temari', score: 1800, level: 2 });
  assert.equal(r3.record, false, 'under the record: no card');
  const r4 = await people.Sam.op('solo.score', { game: 'temari', score: 3100, level: 3 });
  assert.equal(r4.record, true);
  await sleep(80);
  const board = r4.board;
  assert.deepEqual(board.map((r) => [r.userId, r.best, r.level, r.plays]), [[people.Sam.id, 3100, 3, 2], [people.Mia.id, 2500, 2, 2]]);
  const cards = db.prepare("SELECT text, user_id FROM chat_messages WHERE kind = 'solo' AND chat = 'trip' ORDER BY id").all();
  assert.deepEqual(cards.map((c) => c.text), ['New Temari record: 2,500 points, level 2', 'New Temari record: 3,100 points, level 3, beating Mia']);
  const seen = people.Kai.msgs.filter((m) => m.t === 'solo').at(-1);
  assert.deepEqual(seen.board.map((r) => r.best), [3100, 2500], 'everyone gets the new leaderboard');
  assert.ok(people.Kai.msgs.some((m) => m.t === 'chat' && m.m.kind === 'solo'), 'and the card in the trip chat');
  // In a fresh sign-in's state, and without people who left
  await kenny.op('user.remove', { id: people.Mia.id });
  const fresh = await fetch(`${base}/api/login`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base, 'CF-Connecting-IP': '10.5.5.99' }, body: JSON.stringify({ name: 'Kai', password: 'secret123' }) });
  const kai2 = await phone(cookieOf(fresh)); people.kai2 = kai2;
  assert.deepEqual(kai2.state.solo.temari.map((r) => r.userId), [people.Sam.id], 'former members drop off the leaderboard');
});

test('Temari: at most 40 scores an hour each', async () => {
  let last;
  for (let i = 0; i < 41; i++) last = await people.Ana.op('solo.score', { game: 'temari', score: 10 + i, level: 1 });
  assert.equal(last.ok, false);
  assert.match(last.error, /break/);
});
