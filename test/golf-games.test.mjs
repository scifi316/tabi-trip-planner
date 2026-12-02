// 2.1 on the server: mini golf games. Putts checked with the shared rules, turns, the end, live aim.
// 2.1.0: each game's 3 or 4 random holes, games from before keeping the 2.0 six, and rounds on your own.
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
  const p = { msgs: [], state: null, acks: new Map(), n: 0, cookie };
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
  const h = G.holeOf(s), from = s.at[s.next - 1];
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
  assert.ok(G.validCourse(r.g.course) && r.g.course.length >= 3 && r.g.course.length <= 4, `its own holes: ${r.g.course}`);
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
  let s = G.newGame(g.course), n = 0;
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
  assert.equal(G.hash(G.current(g.moves.map((m) => m.m), g.course)), G.hash(s), 'the server’s game is the one the phones play');
  assert.equal(G.total(s, s.winner === 1 ? 2 : 1), 6 * g.course.length, 'Sam picked up on every hole');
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

test('mini golf: every new game gets 3 or 4 holes at random, kept with it; a game from before 2.1.0 plays the 2.0 six', async () => {
  const courses = [];
  for (let i = 0; i < 8; i++) { // challenge and take it back, eight times
    const r = await people.Ana.op('game.create', { kind: 'golf', chat: 'trip', opponent: people.Sam.id });
    assert.equal(r.ok, true, r.error);
    assert.deepEqual(JSON.parse(db.prepare('SELECT course FROM games WHERE id = ?').get(r.g.id).course), r.g.course, 'stored with the game');
    courses.push(r.g.course.join(','));
    const card = db.prepare('SELECT text FROM chat_messages WHERE game_id = ?').get(r.g.id).text;
    assert.equal(card, `Ana challenged Sam to Mini golf (${r.g.course.length} holes)`);
    await people.Ana.op('game.cancel', { id: r.g.id });
  }
  assert.ok(new Set(courses).size > 1, `not the same holes every time: ${courses.join(' | ')}`);
  // A game started before 2.1.0 has no course: it plays the 2.0 six, so its putts replay as they did
  const r = await people.Mia.op('game.create', { kind: 'golf', chat: 'trip', opponent: people.Ana.id });
  db.prepare('UPDATE games SET course = NULL WHERE id = ?').run(r.g.id);
  const g = (await people.Ana.op('game.accept', { id: r.g.id })).g;
  assert.deepEqual(g.course, G.CLASSIC);
  const first = g.first === people.Mia.id ? people.Mia : people.Ana;
  const res = await putt(first, g, good(G.newGame()));
  assert.equal(res.ok, true, res.error);
  assert.equal(G.hash(G.current(res.g.moves.map((m) => m.m))), G.hash(G.play(G.newGame(), good(G.newGame()))), 'on the first of the 2.0 holes');
  db.prepare('UPDATE games SET course = ? WHERE id = ?').run('[1,1,99]', r.g.id);
  assert.deepEqual((await people.Ana.op('game.get', { id: r.g.id })).g.course, G.CLASSIC, 'anything odd stored: the 2.0 six too');
  await people.Ana.op('game.resign', { id: r.g.id });
});

test('mini golf on your own: the server replays the round for its score, keeps each person’s lowest, and posts a record under par', async () => {
  // A careful round, and a round of taps (picked up on every hole)
  const round = (course, putter) => { let s = G.newGame(course, 1); const moves = []; while (!G.over(s)) { const m = putter(s); moves.push(m); s = G.play(s, m); } return { course, moves, s }; };
  const course = [0, 7, 8];
  const good1 = round(course, good), taps = round(course, () => ({ x: 0, y: -65536, p: 1 }));
  const goodScore = G.total(good1.s, 1) - G.parOf(course);
  assert.ok(goodScore < 0, `a careful round is under par: ${goodScore}`);
  // Rubbish: not finished, not a real course, putts that aren't allowed, a made-up score
  for (const bad of [{ course, moves: good1.moves.slice(0, -1) }, { course: [0, 0, 8], moves: good1.moves }, { course: [0, 7, 8, 1, 2], moves: good1.moves },
    { course, moves: [...good1.moves.slice(0, 1).map((m) => ({ ...m, p: 999 })), ...good1.moves.slice(1)] }, { course, moves: 'lots' }, { course }]) {
    const r = await people.Kai.op('solo.score', { game: 'golf', ...bad, score: -9, level: 3 });
    assert.equal(r.ok, false, JSON.stringify(bad).slice(0, 80));
    assert.match(r.error, /can’t be right/);
  }
  assert.equal(db.prepare("SELECT COUNT(*) n FROM solo_scores WHERE game = 'golf'").get().n, 0);
  for (const p of Object.values(people)) p.msgs.length = 0;
  // Kai taps round: 12 over par, whatever score the phone says
  const t = await people.Kai.op('solo.score', { game: 'golf', course: taps.course, moves: taps.moves, score: -9, level: 3, clientId: 'k1' });
  assert.equal(t.ok, true, t.error);
  assert.equal(t.score, 18 - G.parOf(course), 'the server’s own count');
  assert.equal(t.record, false, 'over par is never a record');
  // Mia plays it well: under par, a record and a card in the trip chat
  const m = await people.Mia.op('solo.score', { game: 'golf', course, moves: good1.moves, score: goodScore, level: 3, clientId: 'm1' });
  assert.equal(m.ok, true, m.error);
  assert.equal(m.score, goodScore);
  assert.equal(m.record, true);
  const again = await people.Mia.op('solo.score', { game: 'golf', course, moves: good1.moves, clientId: 'm1' });
  assert.equal(again.resent, true, 'sent twice, counted once');
  await sleep(80);
  const card = db.prepare("SELECT text FROM chat_messages WHERE kind = 'solo' AND chat = 'trip' ORDER BY id DESC LIMIT 1").get().text;
  assert.equal(card, `New Mini golf record: ${-goodScore} under par over 3 holes, beating Kai`, "Kai held it, at 12 over");
  // The leaderboard: lowest first, each person's best
  const board = people.Sam.msgs.filter((x) => x.t === 'solo' && x.game === 'golf').at(-1).board;
  assert.deepEqual(board.map((r) => [r.userId, r.best, r.level]), [[people.Mia.id, goodScore, 3], [people.Kai.id, 12, 3]]);
  // Kai's better round replaces his best; a worse one after doesn't
  await people.Kai.op('solo.score', { game: 'golf', course, moves: good1.moves });
  await people.Kai.op('solo.score', { game: 'golf', course: taps.course, moves: taps.moves });
  const kb = (await people.Kai.op('solo.score', { game: 'golf', course: taps.course, moves: taps.moves })).board;
  assert.deepEqual(kb.find((r) => r.userId === people.Kai.id), { ...kb.find((r) => r.userId === people.Kai.id), best: goodScore, plays: 4 });
  assert.ok(kb.findIndex((r) => r.userId === people.Mia.id) < kb.findIndex((r) => r.userId === people.Kai.id), 'the same score: whoever got it first is higher');
  // Both leaderboards come with the app's start-up state; Temari's is untouched
  const fresh = await phone(people.Sam.cookie);
  assert.deepEqual(fresh.state.solo.golf.map((r) => r.userId), [people.Mia.id, people.Kai.id]);
  assert.deepEqual(fresh.state.solo.temari, []);
  fresh.close();
});

// ---------- 2.1.0 (TA-61): the games leaderboard ----------
async function c4win(winner, loser, chatId) { // the challenger moves first: column 0 against column 1, four in a row
  const r = await winner.op('game.create', { kind: 'c4', chat: chatId, opponent: loser.id });
  assert.equal(r.ok, true, r.error);
  let g = (await loser.op('game.accept', { id: r.g.id })).g;
  for (let i = 0; i < 7; i++) { const res = await (i % 2 ? loser : winner).op('game.move', { id: g.id, seq: g.moves.length, move: i % 2 ? 1 : 0 }); assert.equal(res.ok, true, res.error); g = res.g; }
  assert.equal(g.status, 'over');
  return g;
}
const board = async (p, chatId) => { const r = await p.op('game.standings', { chat: chatId }); assert.equal(r.ok, true, r.error); return r.list; };
const recOf = (list, id) => list.find((r) => r.userId === id) || { won: 0, lost: 0, drawn: 0, kinds: {} };

test('games leaderboard: every finished game in a chat, wins, losses and draws, all time and per game', async () => {
  const { Kai, Ana, Sam } = people;
  const before = await board(Kai, 'trip');
  // Kai beats Ana at Connect 4; Ana resigns a pool game; a mini golf draw; a challenge Ana turns down
  await c4win(Kai, Ana, 'trip');
  const pg = await Ana.op('game.create', { kind: 'pool', chat: 'trip', opponent: Kai.id });
  await Kai.op('game.accept', { id: pg.g.id });
  await Ana.op('game.resign', { id: pg.g.id });
  const t = Date.now();
  db.prepare(`INSERT INTO games(kind, chat, p1, p2, first, status, result, winner, created_at, updated_at, ended_at) VALUES('golf', 'trip', ?, ?, ?, 'over', 'draw', NULL, ?, ?, ?)`).run(Kai.id, Ana.id, Kai.id, t, t, t);
  const no = await Kai.op('game.create', { kind: 'c4', chat: 'trip', opponent: Ana.id });
  await Ana.op('game.decline', { id: no.g.id });
  const after = await board(Kai, 'trip');
  const d = (id, k) => { const a = recOf(after, id), b = recOf(before, id); return k ? ['won', 'lost', 'drawn'].map((x) => (a.kinds[k]?.[x] || 0) - (b.kinds[k]?.[x] || 0)) : [a.won - b.won, a.lost - b.lost, a.drawn - b.drawn]; };
  assert.deepEqual(d(Kai.id), [2, 0, 1], 'Kai: two wins (one a resignation) and a draw; the declined challenge isn’t a game');
  assert.deepEqual(d(Ana.id), [0, 2, 1]);
  assert.deepEqual(d(Kai.id, 'c4'), [1, 0, 0]);
  assert.deepEqual(d(Kai.id, 'pool'), [1, 0, 0]);
  assert.deepEqual(d(Kai.id, 'golf'), [0, 0, 1]);
  // Everyone in the chat gets the same; it counts every game, not just the last two weeks
  db.prepare("UPDATE games SET ended_at = ?, updated_at = ? WHERE chat = 'trip' AND kind = 'golf' AND result = 'draw'").run(t - 400 * 864e5, t - 400 * 864e5);
  assert.deepEqual(await board(Sam, 'trip'), await board(Kai, 'trip'));
  assert.deepEqual(recOf(await board(Sam, 'trip'), Kai.id), recOf(after, Kai.id), 'a draw from over a year ago still counts');
});

test('games leaderboard: each chat its own; only people in the chat can see it; people who left aren’t listed', async () => {
  const { Kai, Ana, Sam } = people;
  const dm = `dm:${Math.min(Kai.id, Ana.id)}-${Math.max(Kai.id, Ana.id)}`;
  const trip = await board(Kai, 'trip');
  await c4win(Ana, Kai, dm);
  const list = await board(Ana, dm);
  assert.deepEqual(list.map((r) => [r.userId, r.won, r.lost]).sort(), [[Ana.id, 1, 0], [Kai.id, 0, 1]].sort(), 'only the game played in the direct message');
  assert.deepEqual(await board(Kai, 'trip'), trip, 'and it’s not in the trip chat’s');
  const nope = await Sam.op('game.standings', { chat: dm });
  assert.equal(nope.ok, false, 'Sam isn’t in their direct messages');
  // Someone who left the trip drops off the leaderboard
  db.prepare('UPDATE users SET removed_at = ? WHERE id = ?').run(Date.now(), Ana.id);
  try {
    assert.equal((await board(Kai, 'trip')).some((r) => r.userId === Ana.id), false);
  } finally { db.prepare('UPDATE users SET removed_at = NULL WHERE id = ?').run(Ana.id); }
});
