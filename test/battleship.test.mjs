// Battleship (TA-77): the rules, and above all that nobody's phone is sent ships it shouldn't see.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';
import * as bs from '../public/js/games/battleship.js';

const { openDb } = await import('../server/db.js');
const { createBlobStore } = await import('../server/blobs.js');
const { createApp } = await import('../server/app.js');
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'tabi-bs-test-'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 2000) => { for (let t = 0; t < ms; t += 10) { if (fn()) return true; await sleep(10); } return false; };

const A = [[0, 0, 0], [0, 1, 0], [0, 2, 0], [0, 3, 0], [0, 4, 0]]; // rows 1 to 5, from the left
const B = [[9, 0, 1], [8, 0, 1], [7, 0, 1], [6, 0, 1], [5, 0, 1]]; // columns, from the right

test('fleets: five ships on the sea, side by side is fine, overlapping or hanging off isn’t', () => {
  assert.ok(bs.validFleet(A)); assert.ok(bs.validFleet(B));
  assert.ok(!bs.validFleet(A.slice(1)));
  assert.ok(!bs.validFleet([[6, 0, 0], ...A.slice(1)]), 'hangs off the edge');
  assert.ok(!bs.validFleet([[0, 1, 0], ...A.slice(1)]), 'overlaps');
  for (const odd of [null, 'x', [[0.5, 0, 0], ...A.slice(1)], [[0, 0, 2], ...A.slice(1)], [null, ...A.slice(1)]]) assert.ok(!bs.validFleet(odd));
  for (let i = 0; i < 200; i++) assert.ok(bs.validFleet(bs.randomFleet()));
});

test('a hit shoots again, a miss passes the turn, and a phone replays the same game without the ships', () => {
  let s = bs.newGame();
  const moves = [], go = (m, no) => { assert.equal(bs.illegal(s, m, no), ''); s = bs.play(s, m, no); moves.push(s.move); };
  go({ f: B }, 2);
  assert.equal(bs.canMove(s, 2), false); assert.equal(bs.canMove(s, 1), true);
  assert.ok(bs.illegal(s, { c: 0 }, 1), 'no firing before placing');
  go({ f: A }, 1);
  assert.equal(s.next, 1);
  go({ c: 5 }, 1); assert.equal(s.next, 1, 'hit the destroyer: again');
  assert.ok(bs.illegal(s, { c: 5 }, 1), 'not the same square twice');
  go({ c: 15 }, 1); assert.deepEqual(s.sunk[1], [{ k: 4, at: [5, 0, 1] }]);
  go({ c: 99 }, 1); assert.equal(s.next, 2, 'a miss');
  go({ c: 99 }, 2); assert.equal(s.next, 1);
  for (const no of [0, 1, 2]) {
    const seen = bs.replay(moves.map((m) => bs.hide(m, no)));
    assert.deepEqual([seen.next, seen.shots, seen.sunk, seen.winner], [s.next, s.shots, s.sunk, s.winner]);
    assert.deepEqual(seen.fleets, [no === 1 ? A : true, no === 2 ? B : true]);
  }
  for (const [x, y, d] of B.slice(0, 4).map((v) => v)) for (let i = 0; i < 5; i++) { const c = (y + i * d) * 10 + x; if (!bs.over(s) && !(c in s.shots[0]) && bs.cellsOf(B.findIndex((b) => b[0] === x), [x, y, d]).includes(c)) go({ c }, 1); }
  assert.equal(s.winner, 1); assert.equal(bs.canMove(s, 1), false);
});

let app, db, base;
const P = {};
async function phone(cookie) {
  const ws = new WebSocket(`${base.replace('http', 'ws')}/ws`, { headers: { cookie, origin: base } });
  const p = { ws, cookie, raw: [], games: new Map(), notifs: [], acks: new Map(), n: 0, state: null };
  ws.on('message', (raw) => {
    p.raw.push(String(raw));
    const m = JSON.parse(raw);
    if (m.t === 'state') { p.state = m; for (const g of m.games || []) p.games.set(g.id, g); }
    if (m.t === 'game') p.games.set(m.g.id, m.g);
    if (m.t === 'notif') p.notifs.push(m.item);
    if (m.t === 'ack') p.acks.get(m.id)?.(m);
  });
  await new Promise((r, j) => { ws.once('open', r); ws.once('error', j); });
  await until(() => p.state);
  p.id = p.state.me.id;
  p.op = (op, data) => new Promise((r) => { const id = `x${++p.n}`; p.acks.set(id, r); ws.send(JSON.stringify({ t: 'op', id, op, data })); });
  p.move = (id, seq, move, clientId = `c${++p.n}`) => p.op('game.move', { id, seq, move, clientId });
  return p;
}
const cookieOf = (r) => r.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
before(async () => {
  db = openDb(DIR);
  app = createApp({ db, blobs: createBlobStore(DIR, null), root: ROOT, dataDir: DIR, env: { ...process.env, DEV_KEY: '' } });
  await new Promise((r) => app.server.listen(0, r));
  base = `http://127.0.0.1:${app.server.address().port}`;
  const post = (url, body, ip) => fetch(`${base}${url}`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base, 'CF-Connecting-IP': ip }, body: JSON.stringify(body) });
  P.kenny = await phone(cookieOf(await post('/api/setup', { tripName: 'Sea', name: 'Kenny', password: 'secret123' }, '10.0.0.1')));
  let i = 2;
  for (const name of ['Sam', 'Mia']) P[name.toLowerCase()] = await phone(cookieOf(await post('/api/join', { code: P.kenny.state.trip.joinCode, name, password: 'secret123' }, `10.0.0.${i++}`)));
});
after(async () => { for (const p of Object.values(P)) p.ws.close(); await app.close(); db.close(); fs.rmSync(DIR, { recursive: true, force: true }); });

// Every fleet in everything a phone has been sent, by player number
const fleetsSeen = (p) => { const seen = new Set(); const walk = (o) => { if (o && typeof o === 'object') { if (o.f && o.p) seen.add(o.p); Object.values(o).forEach(walk); } }; p.raw.forEach((r) => walk(JSON.parse(r))); return [...seen].sort(); };

test('a game over the server: placing in either order, and no phone is ever sent ships it shouldn’t see', async () => {
  const { kenny, sam, mia } = P;
  const { g } = await kenny.op('game.create', { kind: 'bs', chat: 'trip', opponent: sam.id });
  await sam.op('game.accept', { id: g.id });
  assert.ok(await until(() => kenny.notifs.some((n) => /accepted.*Place your ships/.test(n.text))));

  assert.equal((await mia.move(g.id, 0, { f: A })).ok, false, 'someone watching can’t place');
  assert.equal((await kenny.move(g.id, 0, { f: A.slice(1) })).ok, false, 'a fleet with a ship missing');
  assert.equal((await kenny.move(g.id, 0, { c: 3 })).ok, false, 'no firing yet');
  // Both place from an empty board: the second to arrive still counts
  const s1 = await sam.move(g.id, 0, { f: B });
  assert.equal(s1.ok, true, s1.error);
  assert.ok(await until(() => kenny.notifs.some((n) => /Sam is ready for Battleship/.test(n.text))));
  assert.equal((await sam.move(g.id, 1, { f: A })).ok, false, 'no placing twice');
  const k1 = await kenny.move(g.id, 0, { f: A });
  assert.equal(k1.ok, true, k1.error);

  // A phone can't claim its own result
  const lie = await kenny.move(g.id, 2, { c: 99, r: 1, k: 0, at: [0, 0, 0] });
  assert.deepEqual(lie.g.moves.at(-1).m, { c: 99, r: 0 });
  assert.equal((await kenny.move(g.id, 3, { c: 98 })).ok, false, 'Sam’s turn');
  const hit = await sam.move(g.id, 3, { c: 0 }, 'dup');
  assert.deepEqual(hit.g.moves.at(-1).m, { c: 0, r: 1 });
  assert.equal((await sam.move(g.id, 3, { c: 0 }, 'dup')).resent, true);
  await sam.move(g.id, 4, { c: 99 });

  for (const p of [kenny, sam, mia]) { // also asking for the game, and starting up again
    await p.op('game.get', { id: g.id });
    const again = await phone(p.cookie);
    p.raw.push(...again.raw); again.ws.close();
  }
  assert.deepEqual([fleetsSeen(kenny), fleetsSeen(sam), fleetsSeen(mia)], [[1], [2], []]);
  assert.ok(await until(() => mia.games.get(g.id).moves.length === 5), 'Mia sees the shots');

  // Kenny sinks everything
  let n = 5;
  for (const [k, at] of B.entries()) for (const c of bs.cellsOf(k, at)) { const r = await kenny.move(g.id, n++, { c }); assert.equal(r.ok, true, r.error); }
  const end = (await mia.op('game.get', { id: g.id })).g;
  assert.deepEqual([end.status, end.result, end.winner], ['over', 'win', kenny.id]);
  assert.deepEqual(fleetsSeen(mia), [1, 2], 'once it’s over, everyone sees both');
  const st = await kenny.op('game.standings', { chat: 'trip' });
  assert.equal(st.list.find((x) => x.userId === kenny.id).kinds.bs.won, 1);
  const re = await sam.op('game.rematch', { id: g.id });
  assert.deepEqual([re.g.kind, re.g.first], ['bs', sam.id]);
});
