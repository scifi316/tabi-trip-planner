// Pool through the server (TA-30, TA-33): the server runs every shot and stores its result, checks whose
// turn it is and where the cue ball goes, keeps the turn after a pot, ends the game for whoever the rules
// say (the opponent, when the 8 goes down too early), tells the players, and a phone's mismatch report
// reaches the developer console's App errors.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';
import * as P from '../public/js/games/pool.js';
import { pickShot, seeded } from '../dev/pool-bot.mjs';

const { openDb } = await import('../server/db.js');
const { createBlobStore } = await import('../server/blobs.js');
const { createApp } = await import('../server/app.js');
const { devRecent } = await import('../server/devlog.js');
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'tabi-pool-test-'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let app, db, base;
async function start() {
  db = openDb(DIR);
  app = createApp({ db, blobs: createBlobStore(DIR, null), root: ROOT, dataDir: DIR, env: { ...process.env, DEV_KEY: '' } });
  await new Promise((r) => app.server.listen(0, r));
  base = `http://127.0.0.1:${app.server.address().port}`;
}

async function phone(cookie) {
  const ws = new WebSocket(`${base.replace('http', 'ws')}/ws`, { headers: { cookie, origin: base } });
  const p = { ws, games: new Map(), notifs: [], acks: new Map(), n: 0, state: null };
  ws.on('message', (raw) => {
    const m = JSON.parse(raw);
    if (m.t === 'state') { p.state = m; p.games = new Map((m.games || []).map((g) => [g.id, g])); }
    if (m.t === 'game') p.games.set(m.g.id, m.g);
    if (m.t === 'notif') p.notifs.push(m.item);
    if (m.t === 'ack') p.acks.get(m.id)?.(m);
  });
  await new Promise((r, j) => { ws.once('open', r); ws.once('error', j); });
  for (let i = 0; i < 100 && !p.state; i++) await sleep(10);
  p.op = (op, data) => new Promise((r) => { const id = `x${++p.n}`; p.acks.set(id, r); ws.send(JSON.stringify({ t: 'op', id, op, data })); });
  p.close = () => ws.close();
  return p;
}
const cookieOf = (r) => r.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
const until = async (fn, ms = 2000) => { for (let t = 0; t < ms; t += 10) { if (fn()) return true; await sleep(10); } return false; };

const people = {};
before(async () => {
  await start();
  const s = await fetch(`${base}/api/setup`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base }, body: JSON.stringify({ tripName: 'Pool', name: 'Kenny', password: 'secret123' }) });
  people.kenny = { cookie: cookieOf(s) };
  const k = await phone(people.kenny.cookie);
  const code = k.state.trip.joinCode;
  k.close();
  for (const name of ['Sam', 'Mia']) {
    const r = await fetch(`${base}/api/join`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base, 'CF-Connecting-IP': `10.0.1.${name.charCodeAt(0)}` }, body: JSON.stringify({ code, name, password: 'secret123' }) });
    assert.equal(r.status, 200, name);
    people[name.toLowerCase()] = { cookie: cookieOf(r) };
  }
  for (const who of Object.values(people)) { who.p = await phone(who.cookie); who.id = who.p.state.me.id; }
});
after(async () => { for (const w of Object.values(people)) w.p?.close(); await app.close(); db.close(); fs.rmSync(DIR, { recursive: true, force: true }); });

const K = () => people.kenny, S = () => people.sam, M = () => people.mia;
const stateOf = (g) => P.current(g.moves.map((x) => x.m), g.id, g.rules);
const whoseTurn = (g) => (stateOf(g).next === 1 ? g.first : g.players.find((id) => id !== g.first));
const byId = (id) => Object.values(people).find((w) => w.id === id);
let game;

async function newGame(from, to) {
  const c = await from.p.op('game.create', { kind: 'pool', chat: 'trip', opponent: to.id, clientId: `pool-${Math.random()}` });
  assert.equal(c.ok, true, c.error);
  const a = await to.p.op('game.accept', { id: c.g.id });
  assert.equal(a.ok, true, a.error);
  return a.g;
}

test('a pool challenge makes a pool game, racked from its own id, that the challenger breaks', async () => {
  game = await newGame(K(), S());
  assert.equal(game.kind, 'pool'); assert.equal(game.status, 'active'); assert.equal(game.first, K().id);
  assert.equal(game.rules, P.VERSION, 'a new game uses the newest physics (spin)');
  const s = stateOf(game);
  assert.deepEqual(s.b, P.newGame(game.id, game.rules).b);
  assert.equal(s.hand, 2, 'the break: ball in hand behind the line');
  assert.equal(whoseTurn(game), K().id);
  assert.ok(await until(() => M().p.games.get(game.id)?.kind === 'pool'), 'everyone in the chat can watch');
});

test('the break: the cue ball must be put down behind the line, by the right player', async () => {
  const shot = { x: 65000, y: 0, p: 100 };
  const out = await S().p.op('game.move', { id: game.id, seq: 0, move: { ...shot, c: [P.HEAD_X - P.R * 2, P.W / 2] }, clientId: 's0' });
  assert.equal(out.ok, false); assert.match(out.error, /Kenny’s turn/);
  const noSpot = await K().p.op('game.move', { id: game.id, seq: 0, move: shot, clientId: 'k-nospot' });
  assert.equal(noSpot.ok, false); assert.equal(noSpot.error, 'Put the cue ball down first.');
  const past = await K().p.op('game.move', { id: game.id, seq: 0, move: { ...shot, c: [P.HEAD_X + P.R * 3, P.W / 2] }, clientId: 'k-past' });
  assert.equal(past.ok, false); assert.equal(past.error, 'Break from behind the line.');
  const junk = await K().p.op('game.move', { id: game.id, seq: 0, move: { x: 0, y: 0, p: 500 }, clientId: 'k-junk' });
  assert.equal(junk.ok, false); assert.equal(junk.error, 'That shot isn’t allowed.');
  assert.equal(junk.g.moves.length, 0, 'nothing stored');

  const brk = { ...shot, c: [P.HEAD_X - P.R * 2, P.W / 2] };
  const r = await K().p.op('game.move', { id: game.id, seq: 0, move: brk, clientId: 'k-break' });
  assert.equal(r.ok, true, r.error);
  const stored = r.g.moves[0].m;
  const mine = P.play(P.newGame(game.id, game.rules), P.parse(brk));
  assert.equal(stored.r.h, mine.h, 'the server stored the same result this test computes: same physics');
  assert.deepEqual({ x: stored.x, y: stored.y, p: stored.p, c: stored.c }, brk);
  const again = await K().p.op('game.move', { id: game.id, seq: 0, move: brk, clientId: 'k-break' });
  assert.equal(again.ok, true); assert.equal(again.g.moves.length, 1, 'a resent shot is stored once');
  game = r.g;
});

test('whoever the rules say shoots next: the same player after a pot, the other after a miss or foul', async () => {
  const rnd = seeded(7);
  let kept = 0, passed = 0, fouls = 0;
  for (let i = 0; i < 12 && game.status === 'active'; i++) {
    const s = stateOf(game);
    const shooter = byId(whoseTurn(game));
    const r = await shooter.p.op('game.move', { id: game.id, seq: game.moves.length, move: pickShot(s, rnd), clientId: `t${i}` });
    assert.equal(r.ok, true, r.error);
    game = r.g;
    const after = stateOf(game);
    if (game.status !== 'active') break;
    if (after.last.foul) fouls++;
    if (whoseTurn(game) === shooter.id) kept++; else passed++;
    assert.equal(whoseTurn(game) === shooter.id, after.next === s.next);
    if (after.last.foul) assert.equal(after.hand, 1, 'a foul gives ball in hand');
  }
  assert.ok(kept > 0 && passed > 0, `kept ${kept}, passed ${passed}, fouls ${fouls}`);
});

test('the games sent to phones carry the last two shots’ results, not every one', async () => {
  const g = K().p.games.get(game.id);
  assert.ok(await until(() => K().p.games.get(game.id)?.moves.length === game.moves.length));
  const moves = K().p.games.get(game.id).moves;
  assert.ok(moves.length > 3);
  moves.forEach((m, i) => assert.equal(!!m.m.r, i >= moves.length - 2, `shot ${i + 1}`));
  assert.ok(moves.every((m) => Number.isInteger(m.m.x) && Number.isInteger(m.m.p)), 'every shot is still there');
  assert.equal(stateOf({ ...g, moves }).h, moves.at(-1).m.r.h);
});

test('a whole game: it ends for whoever the rules say, and the other player is told how', async () => {
  const rnd = seeded(11);
  for (let i = 0; i < 150 && game.status === 'active'; i++) {
    const s = stateOf(game);
    const r = await byId(whoseTurn(game)).p.op('game.move', { id: game.id, seq: game.moves.length, move: pickShot(s, rnd), clientId: `w${i}` });
    assert.equal(r.ok, true, r.error);
    game = r.g;
  }
  assert.equal(game.status, 'over');
  const s = stateOf(game);
  const winner = s.winner === 1 ? game.first : game.players.find((id) => id !== game.first);
  assert.equal(game.winner, winner); assert.equal(game.result, 'win');
  const lastBy = game.moves.at(-1).by, loser = game.players.find((id) => id !== winner);
  const told = byId(lastBy === winner ? loser : winner);
  const want = s.why === 'eight' ? /potted the 8 and won your game of Pool/ : s.why === 'eight-early' ? /You won Pool: .* potted the 8 too early/ : /You won Pool: .* fouled on the 8/;
  assert.ok(await until(() => told.p.notifs.some((n) => want.test(n.text))), `${s.why}: ${told.p.notifs.map((n) => n.text).join(' | ')}`);
  const late = await byId(winner).p.op('game.move', { id: game.id, seq: game.moves.length, move: { x: 1, y: 0, p: 10 }, clientId: 'late' });
  assert.equal(late.ok, false);
});

test('potting the 8 too early loses: the game goes to the other player', async () => {
  // Find a break that leaves a straight shot at the 8 for the breaker, then take it
  for (let tries = 0; tries < 30; tries++) {
    const g = await newGame(K(), S());
    const brk = { x: 65000, y: 0, p: 100, c: [P.HEAD_X - P.R * 2, P.W / 2] };
    let r = await K().p.op('game.move', { id: g.id, seq: 0, move: brk, clientId: `e${tries}` });
    let s = stateOf(r.g);
    const shooter = s.next === 1 ? K() : S();
    if (s.hand || s.g || !P.onTable(s.b, 0)) { await shooter.p.op('game.resign', { id: g.id }); continue; }
    const shot = { ...aimAtEight(s), p: 45 };
    const result = P.play(s, shot);
    if (result.why !== 'eight-early') { await shooter.p.op('game.resign', { id: g.id }); continue; }
    r = await shooter.p.op('game.move', { id: g.id, seq: 1, move: shot, clientId: `e${tries}b` });
    assert.equal(r.ok, true, r.error);
    const other = shooter === K() ? S() : K();
    assert.equal(r.g.status, 'over'); assert.equal(r.g.winner, other.id, 'the other player wins');
    assert.ok(await until(() => other.p.notifs.some((n) => /You won Pool: .* potted the 8 too early/.test(n.text))));
    return;
  }
  assert.fail('no break in 30 left a straight shot at the 8');
});
// The cue ball straight at the 8, towards whichever pocket is the straightest line
function aimAtEight(s) {
  const [cx, cy, ex, ey] = [s.b[0], s.b[1], s.b[16], s.b[17]];
  let best = null;
  for (const [px, py] of P.POCKETS) {
    const tl = Math.hypot(px - ex, py - ey);
    const gx = ex - ((px - ex) / tl) * P.D, gy = ey - ((py - ey) / tl) * P.D;
    const al = Math.hypot(gx - cx, gy - cy);
    const cos = ((gx - cx) * (px - ex) + (gy - cy) * (py - ey)) / (al * tl);
    if (!best || cos > best.cos) best = { cos, x: Math.round(((gx - cx) / al) * P.DIR_MAX), y: Math.round(((gy - cy) / al) * P.DIR_MAX) };
  }
  return { x: best.x, y: best.y };
}

test('after a scratch, the next player must put the cue ball somewhere free', async () => {
  for (let tries = 0; tries < 40; tries++) {
    const g = await newGame(K(), S());
    const rnd = seeded(100 + tries);
    let cur = g, done = false;
    for (let i = 0; i < 40 && cur.status === 'active'; i++) {
      const s = stateOf(cur);
      if (s.hand === 1) {
        const who = byId(whoseTurn(cur));
        const ball = [1, 2, 3, 4, 5, 6, 7, 9, 10, 11, 12, 13, 14, 15, 8].find((n) => P.onTable(s.b, n));
        const onBall = await who.p.op('game.move', { id: cur.id, seq: cur.moves.length, move: { x: 1, y: 0, p: 10, c: [s.b[2 * ball], s.b[2 * ball + 1]] }, clientId: `ob${tries}` });
        assert.equal(onBall.ok, false); assert.equal(onBall.error, 'The cue ball can’t go there.');
        const free = await who.p.op('game.move', { id: cur.id, seq: cur.moves.length, move: pickShot(s, rnd), clientId: `fr${tries}` });
        assert.equal(free.ok, true, free.error);
        assert.equal(free.g.moves.at(-1).m.c.length, 2);
        done = true;
        break;
      }
      const r = await byId(whoseTurn(cur)).p.op('game.move', { id: cur.id, seq: cur.moves.length, move: pickShot(s, rnd), clientId: `sc${tries}-${i}` });
      cur = r.g;
    }
    if (cur.status === 'active') await byId(whoseTurn(cur)).p.op('game.resign', { id: cur.id });
    if (done) return;
  }
  assert.fail('no foul came up to test ball in hand');
});

test('spin: a shot carries where the tip hits, the server plays it with spin, and bad spin is refused', async () => {
  const g = await newGame(K(), M());
  const brk = { x: 65000, y: 300, p: 100, c: [P.HEAD_X - P.R * 2, P.W / 2], s: [20, -60] };
  const bad = await K().p.op('game.move', { id: g.id, seq: 0, move: { ...brk, s: [90, 90] }, clientId: 'spin-bad' });
  assert.equal(bad.ok, false, 'outside the cue ball');
  const r = await K().p.op('game.move', { id: g.id, seq: 0, move: brk, clientId: 'spin-ok' });
  assert.equal(r.ok, true, r.error);
  assert.deepEqual(r.g.moves[0].m.s, [20, -60], 'stored with the shot, so every phone replays it the same');
  const mine = P.play(P.newGame(g.id, 2), P.parse(brk));
  assert.equal(r.g.moves[0].m.r.h, mine.h);
  assert.notEqual(mine.h, P.play(P.newGame(g.id, 2), P.parse({ ...brk, s: null })).h, 'and the spin made a difference');
  await byId(whoseTurn(r.g)).p.op('game.resign', { id: g.id });
});

test('a game started before spin keeps its physics to the end', async () => {
  const g = await newGame(K(), M());
  db.prepare('UPDATE games SET rules = NULL WHERE id = ?').run(g.id); // as every game from before 1.8.22
  const brk = { x: 65000, y: 300, p: 100, c: [P.HEAD_X - P.R * 2, P.W / 2], s: [0, -80] };
  const r = await K().p.op('game.move', { id: g.id, seq: 0, move: brk, clientId: 'old-1' });
  assert.equal(r.ok, true, r.error);
  assert.equal(r.g.rules, 1);
  assert.equal(r.g.moves[0].m.r.v, 1);
  assert.equal(r.g.moves[0].m.r.h, P.play(P.newGame(g.id, 1), P.parse({ ...brk, s: null })).h, 'version 1 physics, spin ignored');
  await byId(whoseTurn(r.g)).p.op('game.resign', { id: g.id });
});

test('a phone’s replay mismatch report shows in the developer console’s App errors', async () => {
  const msg = `Pool shot replay mismatch: game ${game.id} shot 3: phone 12345678, server 9abcdef0`;
  const r = await fetch(`${base}/api/clientlog`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base, cookie: S().cookie }, body: JSON.stringify({ msg, where: 'poolview.js', build: '1.8.17-test' }) });
  assert.equal(r.status, 200);
  const row = devRecent('client').find((x) => x.msg === msg);
  assert.ok(row, 'in the App errors list');
  assert.equal(row.user, 'Sam'); assert.equal(row.where, 'poolview.js');
});

test('Connect 4 still works beside pool', async () => {
  const c = await K().p.op('game.create', { kind: 'c4', chat: 'trip', opponent: M().id, clientId: 'c4-side' });
  assert.equal(c.ok, true, c.error);
  await M().p.op('game.accept', { id: c.g.id });
  const m = await K().p.op('game.move', { id: c.g.id, seq: 0, move: 3, clientId: 'c4-1' });
  assert.equal(m.ok, true, m.error); assert.deepEqual(m.g.moves.map((x) => x.m), [3]);
  const n = await M().p.op('game.move', { id: c.g.id, seq: 1, move: 3, clientId: 'c4-2' });
  assert.equal(n.ok, true, n.error);
  const bad = await K().p.op('game.create', { kind: 'chess', chat: 'trip', opponent: M().id });
  assert.equal(bad.ok, false);
});
