// 2.1 on the server: mini golf games. Putts checked with the shared rules, turns, the end, live aim.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';
import * as G from '../public/js/games/golf.js';

const { openDb } = await import('../server/db.js');
const { createBlobStore } = await import('../server/blobs.js');
const { createApp } = await import('../server/app.js');
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'tabi-golf-test-'));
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
  const j = await fetch(`${base}/api/join`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base, 'CF-Connecting-IP': `10.7.7.${i}` }, body: JSON.stringify({ code, name, password: 'secret123' }) });
  return (people[name] = await phone(cookieOf(j)));
}
before(async () => {
  db = openDb(DIR);
  app = createApp({ db, blobs: createBlobStore(DIR, null), root: ROOT, dataDir: DIR, env: { ...process.env, DEV_KEY: '' } });
  await new Promise((r) => app.server.listen(0, r));
  base = `http://127.0.0.1:${app.server.address().port}`;
  const s = await fetch(`${base}/api/setup`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base }, body: JSON.stringify({ tripName: 'Golf', name: 'Kenny', password: 'secret123', start: '2027-01-08', end: '2027-01-24' }) });
  kenny = await phone(cookieOf(s));
  people.Kenny = kenny;
  code = kenny.state.trip.joinCode;
  let i = 1;
  for (const n of ['Sam', 'Mia', 'Kai', 'Ana']) await join(n, i++);
});
after(async () => { for (const p of Object.values(people)) p.close(); await app.close(); db.close(); fs.rmSync(DIR, { recursive: true, force: true }); });


// The best of 72 directions × 8 powers from where the ball is: holed, or nearest the cup
function good(s) {
  const h = G.HOLES[s.hole], from = s.at[s.next - 1];
  let top = null;
  for (let d = 0; d < 360; d += 5) for (const p of [15, 25, 35, 45, 55, 70, 85, 100]) {
    const shot = { x: Math.round(Math.cos((d * Math.PI) / 180) * 65536), y: Math.round(Math.sin((d * Math.PI) / 180) * 65536), p };
    const r = G.roll(h, from, ...G.velocity(shot)), dd = r.sunk ? -1 : Math.hypot(r.at[0] - h.cup[0], r.at[1] - h.cup[1]);
    if (!top || dd < top.dd) top = { dd, shot };
  }
  return top.shot;
}
const putt = (p, g, shot) => p.op('game.move', { id: g.id, seq: g.moves.length, move: shot, clientId: Math.random().toString(36).slice(2) });

test('mini golf: challenge, putts checked and stored, turns from the rules, played to the end', async () => {
  const r = await kenny.op('game.create', { kind: 'golf', chat: 'trip', opponent: people.Sam.id });
  assert.equal(r.ok, true, r.error);
  assert.equal(r.g.kind, 'golf');
  await sleep(100);
  const told = people.Sam.msgs.filter((m) => m.t === 'notif').map((m) => m.item.text);
  assert.ok(told.some((t) => /Kenny challenged you to Mini golf in the trip chat/.test(t)), told.join(' | '));
  let g = (await people.Sam.op('game.accept', { id: r.g.id })).g;
  const by = (id) => (id === kenny.id ? kenny : people.Sam);
  // Out of turn, and rubbish
  const second = g.first === kenny.id ? people.Sam : kenny;
  assert.equal((await putt(second, g, { x: 0, y: -65536, p: 50 })).ok, false, 'not your putt');
  assert.equal((await putt(by(g.first), g, { x: 0, y: 0, p: 50 })).ok, false, 'no direction');
  assert.equal((await putt(by(g.first), g, { x: 0, y: -65536, p: 500 })).ok, false, 'too hard');
  // Play it out: Kenny putts well, Sam taps it
  let s = G.newGame(), n = 0;
  while (!G.over(s)) {
    const who = s.next === 1 ? g.first : g.players.find((x) => x !== g.first);
    const shot = who === kenny.id ? good(s) : { x: 0, y: -65536, p: 1 };
    const res = await putt(by(who), g, shot);
    assert.equal(res.ok, true, res.error);
    g = res.g; s = G.play(s, shot); n++;
    assert.ok(n < 60);
  }
  assert.equal(g.status, 'over');
  assert.equal(g.winner, kenny.id);
  const stored = db.prepare('SELECT COUNT(*) n FROM game_moves WHERE game_id = ?').get(g.id).n;
  assert.equal(stored, n, 'every putt stored');
  assert.equal(G.hash(G.current(g.moves.map((m) => m.m))), G.hash(s), 'the server’s game is the one the phones play');
  assert.equal(G.total(s, s.winner === 1 ? 2 : 1), 36, 'Sam picked up on every hole');
  assert.equal((await putt(kenny, g, { x: 0, y: -65536, p: 20 })).ok, false, 'nothing after the end');
});

test('mini golf: the player to putt shows their aim live to the other and watchers', async () => {
  const r = await people.Mia.op('game.create', { kind: 'golf', chat: 'trip', opponent: people.Kai.id });
  const g = (await people.Kai.op('game.accept', { id: r.g.id })).g;
  const p1 = g.first === people.Mia.id ? people.Mia : people.Kai, p2 = p1 === people.Mia ? people.Kai : people.Mia;
  p2.raw({ t: 'gameview', id: g.id }); people.Ana.raw({ t: 'gameview', id: g.id });
  await sleep(50); for (const p of Object.values(people)) p.msgs.length = 0;
  p1.raw({ t: 'gameaim', id: g.id, n: 0, a: -1.2, p: 40, c: [5, 5] });
  await sleep(80);
  for (const p of [p2, people.Ana]) assert.deepEqual(p.msgs.filter((m) => m.t === 'gameaim'), [{ t: 'gameaim', id: g.id, by: p1.id, n: 0, a: -1.2, p: 40, s: [0, 0], c: null }]);
});
