// Games (TA-23 to TA-26): challenge, accept or decline, moves checked on the server, resent moves stored
// once, out-of-turn and out-of-date moves refused with the real board, resign, rematch, spectating,
// notifications, and a restart (as after a failover) bringing every phone back to the stored game.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';

const { openDb } = await import('../server/db.js');
const { createBlobStore } = await import('../server/blobs.js');
const { createApp } = await import('../server/app.js');
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'tabi-games-test-'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let app, db, base;
async function start() {
  db = openDb(DIR);
  app = createApp({ db, blobs: createBlobStore(DIR, null), root: ROOT, dataDir: DIR, env: { ...process.env, DEV_KEY: '' } });
  await new Promise((r) => app.server.listen(0, r));
  base = `http://127.0.0.1:${app.server.address().port}`;
}
async function stop() { await app.close(); db.close(); }

// A phone: signed in over the WebSocket, keeping what the server sends
async function phone(cookie) {
  const ws = new WebSocket(`${base.replace('http', 'ws')}/ws`, { headers: { cookie, origin: base } });
  const p = { ws, games: new Map(), notifs: [], chat: [], acks: new Map(), n: 0, state: null };
  ws.on('message', (raw) => {
    const m = JSON.parse(raw);
    if (m.t === 'state') { p.state = m; p.games = new Map((m.games || []).map((g) => [g.id, g])); }
    if (m.t === 'game') p.games.set(m.g.id, m.g);
    if (m.t === 'notif') p.notifs.push(m.item);
    if (m.t === 'chat') p.chat.push(m.m);
    if (m.t === 'ack') p.acks.get(m.id)?.(m);
  });
  await new Promise((r, j) => { ws.once('open', r); ws.once('error', j); });
  for (let i = 0; i < 100 && !p.state; i++) await sleep(10);
  p.op = (op, data) => new Promise((r) => { const id = `x${++p.n}`; p.acks.set(id, r); ws.send(JSON.stringify({ t: 'op', id, op, data })); });
  p.see = (id) => ws.send(JSON.stringify({ t: 'gameview', id }));
  p.close = () => ws.close();
  return p;
}
const cookieOf = (r) => r.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
const until = async (fn, ms = 2000) => { for (let t = 0; t < ms; t += 10) { if (fn()) return true; await sleep(10); } return false; };

const people = {};
before(async () => {
  await start();
  const s = await fetch(`${base}/api/setup`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base }, body: JSON.stringify({ tripName: 'Games', name: 'Kenny', password: 'secret123' }) });
  people.kenny = { cookie: cookieOf(s) };
  const k = await phone(people.kenny.cookie);
  const code = k.state.trip.joinCode;
  k.close();
  for (const name of ['Sam', 'Mia', 'Kai']) {
    const r = await fetch(`${base}/api/join`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base, 'CF-Connecting-IP': `10.0.0.${name.length}${name.charCodeAt(0)}` }, body: JSON.stringify({ code, name, password: 'secret123' }) });
    assert.equal(r.status, 200, name);
    people[name.toLowerCase()] = { cookie: cookieOf(r) };
  }
  for (const [key, who] of Object.entries(people)) {
    who.p = await phone(who.cookie);
    who.id = who.p.state.me.id;
    people[key] = who;
  }
});
after(async () => { for (const w of Object.values(people)) w.p?.close(); await stop(); fs.rmSync(DIR, { recursive: true, force: true }); });

const K = () => people.kenny, S = () => people.sam, M = () => people.mia, X = () => people.kai;
let game; // the game the tests play through

test('a challenge makes one game and one card in the chat, however often it is sent', async () => {
  const a = await K().p.op('game.create', { kind: 'c4', chat: 'trip', opponent: S().id, clientId: 'ch-1' });
  assert.equal(a.ok, true, a.error);
  assert.equal(a.g.status, 'invited'); assert.deepEqual(a.g.players, [K().id, S().id]); assert.equal(a.g.first, K().id);
  const again = await K().p.op('game.create', { kind: 'c4', chat: 'trip', opponent: S().id, clientId: 'ch-1' });
  assert.equal(again.g.id, a.g.id, 'resent challenge: same game');
  const other = await K().p.op('game.create', { kind: 'c4', chat: 'trip', opponent: S().id, clientId: 'ch-2' });
  assert.equal(other.g.id, a.g.id, 'a second challenge to the same person opens the game already going');
  assert.equal(db.prepare('SELECT COUNT(*) n FROM games').get().n, 1);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM chat_messages WHERE kind = 'game'").get().n, 1);
  game = a.g;
  // everyone in the chat sees the card and the game, and only Sam is told
  assert.ok(await until(() => M().p.chat.some((m) => m.kind === 'game' && m.game === game.id)), 'Mia sees the card');
  assert.ok(await until(() => M().p.games.has(game.id) && X().p.games.has(game.id)));
  assert.ok(await until(() => S().p.notifs.some((n) => n.kind === 'games' && n.ref?.type === 'game' && +n.ref.id === game.id && /challenged you/.test(n.text))));
  assert.equal(M().p.notifs.filter((n) => n.kind === 'games').length, 0, 'onlookers aren’t notified');
});

test('only the challenged person can accept, and moves wait until they do', async () => {
  assert.equal((await K().p.op('game.move', { id: game.id, seq: 0, move: 3, clientId: 'm0' })).ok, false, 'no moves before accepting');
  const wrong = await M().p.op('game.accept', { id: game.id });
  assert.equal(wrong.ok, false);
  const ok = await S().p.op('game.accept', { id: game.id });
  assert.equal(ok.ok, true, ok.error); assert.equal(ok.g.status, 'active');
  assert.ok(await until(() => K().p.notifs.some((n) => n.kind === 'games' && /accepted/.test(n.text))), 'Kenny is told it’s his move');
});

test('moves are checked: whose turn, which move number, legal columns, and spectators can’t move', async () => {
  const outOfTurn = await S().p.op('game.move', { id: game.id, seq: 0, move: 3, clientId: 's-early' });
  assert.equal(outOfTurn.ok, false); assert.match(outOfTurn.error, /Kenny’s turn/); assert.equal(outOfTurn.g.moves.length, 0, 'the reply carries the real board');
  const spectator = await M().p.op('game.move', { id: game.id, seq: 0, move: 3, clientId: 'mia' });
  assert.equal(spectator.ok, false); assert.match(spectator.error, /watching/);
  const bad = await K().p.op('game.move', { id: game.id, seq: 0, move: 9, clientId: 'k-bad' });
  assert.equal(bad.ok, false);
  const m1 = await K().p.op('game.move', { id: game.id, seq: 0, move: 3, clientId: 'k1' });
  assert.equal(m1.ok, true, JSON.stringify(m1)); assert.equal(m1.g.moves.length, 1);
  const stale = await K().p.op('game.move', { id: game.id, seq: 0, move: 4, clientId: 'k-stale' });
  assert.equal(stale.ok, false); assert.equal(stale.g.moves.length, 1, 'an out-of-date move is refused with the board as it is');
  // fill column 0 to test a full column: S0 K0 S0 K0 S0 K0
  let seq = 1;
  for (const [who, col] of [[S, 0], [K, 0], [S, 0], [K, 0], [S, 0], [K, 0]]) {
    const r = await who().p.op('game.move', { id: game.id, seq, move: col, clientId: `fill${seq}` });
    assert.equal(r.ok, true, `${seq}: ${r.error}`); seq++;
  }
  const full = await S().p.op('game.move', { id: game.id, seq, move: 0, clientId: 'full' });
  assert.equal(full.ok, false); assert.match(full.error, /full/);
});

test('a resent move is stored once', async () => {
  const g = (await S().p.op('game.get', { id: game.id })).g;
  const seq = g.moves.length;
  const a = await S().p.op('game.move', { id: game.id, seq, move: 6, clientId: 'resend-me' });
  const b = await S().p.op('game.move', { id: game.id, seq, move: 6, clientId: 'resend-me' });
  assert.equal(a.ok, true, a.error); assert.equal(b.ok, true, b.error); assert.equal(b.resent, true);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM game_moves WHERE game_id = ? AND client_id = ?').get(game.id, 'resend-me').n, 1);
  assert.equal(b.g.moves.length, seq + 1);
});

test('players and spectators all get each move live, and turn notifications merge and skip whoever is watching', async () => {
  const before = (await K().p.op('game.get', { id: game.id })).g.moves.length;
  assert.ok(await until(() => X().p.games.get(game.id)?.moves.length === before), 'Kai (spectator) is up to date');
  // Kenny moves; Sam is told it's his turn. Sam then has the game open: no notification for Kenny's next move.
  const turnNotifs = () => S().p.notifs.filter((n) => n.kind === 'games' && /Your turn/.test(n.text));
  await K().p.op('game.move', { id: game.id, seq: before, move: 5, clientId: 'k-live1' });
  assert.ok(await until(() => turnNotifs().length >= 1));
  const firstId = turnNotifs()[0].id;
  await S().p.op('game.move', { id: game.id, seq: before + 1, move: 5, clientId: 's-live1' });
  await K().p.op('game.move', { id: game.id, seq: before + 2, move: 6, clientId: 'k-live2' });
  assert.ok(await until(() => turnNotifs().length >= 2));
  assert.equal(new Set(turnNotifs().map((n) => n.id)).size, 1, 'repeats merge into one unread notification');
  assert.equal(turnNotifs()[0].id, firstId);
  S().p.see(game.id); await sleep(50);
  const count = S().p.notifs.length;
  await S().p.op('game.move', { id: game.id, seq: before + 3, move: 4, clientId: 's-live2' });
  await K().p.op('game.move', { id: game.id, seq: before + 4, move: 1, clientId: 'k-live3' });
  await sleep(150);
  assert.equal(S().p.notifs.length, count, 'nothing while the game is on screen');
  S().p.see(null);
  assert.ok(await until(() => X().p.games.get(game.id)?.moves.length === before + 5), 'spectator got every move');
});

test('switching games off in Settings silences them', async () => {
  const prefs = { ...S().p.state.me.notifyPrefs, games: false };
  assert.equal((await S().p.op('notif.prefs', { prefs })).ok, true, 'saved');
  // Sam's move, then Kenny's: Sam would normally hear about his turn
  let g = (await S().p.op('game.get', { id: game.id })).g;
  const r1 = await S().p.op('game.move', { id: game.id, seq: g.moves.length, move: 2, clientId: 'quiet-s' });
  assert.equal(r1.ok, true, r1.error);
  const n = S().p.notifs.length;
  const r2 = await K().p.op('game.move', { id: game.id, seq: g.moves.length + 1, move: 2, clientId: 'quiet-k' });
  assert.equal(r2.ok, true, r2.error);
  await sleep(150);
  assert.equal(S().p.notifs.length, n, 'no notification with games switched off');
  await S().p.op('notif.prefs', { prefs: { ...prefs, games: true } });
});

test('a restart (as after a failover) gives every phone the stored game', async () => {
  const stored = (await K().p.op('game.get', { id: game.id })).g;
  for (const w of Object.values(people)) w.p.close();
  await stop();
  await start();
  for (const w of Object.values(people)) w.p = await phone(w.cookie);
  for (const w of Object.values(people)) {
    const g = w.p.games.get(game.id);
    assert.ok(g, 'in the start-up state');
    assert.deepEqual(g.moves.map((m) => m.m), stored.moves.map((m) => m.m));
  }
});

test('playing to a win ends the game; the loser is told; no more moves', async () => {
  // Fresh game Mia vs Kai, Mia wins across the bottom: M0 K0 M1 K1 M2 K2 M3
  const c = await M().p.op('game.create', { kind: 'c4', chat: 'trip', opponent: X().id, clientId: 'mk' });
  await X().p.op('game.accept', { id: c.g.id });
  const plan = [[M, 0], [X, 0], [M, 1], [X, 1], [M, 2], [X, 2], [M, 3]];
  let r;
  for (let i = 0; i < plan.length; i++) r = await plan[i][0]().p.op('game.move', { id: c.g.id, seq: i, move: plan[i][1], clientId: `w${i}` });
  assert.equal(r.g.status, 'over'); assert.equal(r.g.result, 'win'); assert.equal(r.g.winner, M().id);
  assert.ok(await until(() => X().p.notifs.some((n) => /won your game/.test(n.text))));
  const after = await X().p.op('game.move', { id: c.g.id, seq: 7, move: 4, clientId: 'late' });
  assert.equal(after.ok, false); assert.match(after.error, /over/);
  // Rematch: one game however many times it's asked, and the other player starts
  const r1 = await X().p.op('game.rematch', { id: c.g.id });
  const r2 = await M().p.op('game.rematch', { id: c.g.id });
  assert.equal(r1.ok, true, r1.error); assert.equal(r2.g.id, r1.g.id, 'both asking makes one rematch');
  assert.equal(r1.g.first, X().id, 'Kai started second last time, so he starts now');
  assert.equal(r1.g.rematchOf, c.g.id);
  assert.equal((await M().p.op('game.get', { id: c.g.id })).g.rematchId, r1.g.id);
});

test('resigning, declining and taking back a challenge', async () => {
  const live = (await K().p.op('game.get', { id: game.id })).g;
  const res = await S().p.op('game.resign', { id: game.id });
  assert.equal(res.g.status, 'over'); assert.equal(res.g.result, 'resign'); assert.equal(res.g.winner, K().id);
  assert.equal(live.status, 'active');
  const d = await K().p.op('game.create', { kind: 'c4', chat: 'trip', opponent: M().id, clientId: 'to-decline' });
  const no = await M().p.op('game.decline', { id: d.g.id });
  assert.equal(no.g.status, 'declined');
  const c = await K().p.op('game.create', { kind: 'c4', chat: 'trip', opponent: M().id, clientId: 'to-cancel' });
  assert.notEqual(c.g.id, d.g.id);
  assert.equal((await M().p.op('game.cancel', { id: c.g.id })).ok, false, 'only the challenger takes it back');
  assert.equal((await K().p.op('game.cancel', { id: c.g.id })).g.status, 'cancelled');
});

test('games in a subgroup chat are only seen by its members', async () => {
  const gid = 'grp-games-1';
  const save = await K().p.op('group.save', { group: { id: gid, name: 'Ramen crew', color: '#3366cc', memberIds: [K().id, S().id] } });
  assert.equal(save.ok, true, save.error);
  const bad = await K().p.op('game.create', { kind: 'c4', chat: `g:${gid}`, opponent: M().id, clientId: 'sg-bad' });
  assert.equal(bad.ok, false, 'Mia isn’t in the subgroup');
  const g = await K().p.op('game.create', { kind: 'c4', chat: `g:${gid}`, opponent: S().id, clientId: 'sg' });
  assert.equal(g.ok, true, g.error);
  await sleep(100);
  assert.equal(M().p.games.has(g.g.id), false, 'not sent to Mia');
  assert.equal((await M().p.op('game.get', { id: g.g.id })).ok, false, 'and she can’t fetch it');
  assert.equal((await M().p.op('game.move', { id: g.g.id, seq: 0, move: 1 })).ok, false);
});
