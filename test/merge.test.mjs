// TA-70 (GitHub #51): merging a former member's old account into their new one moves everything that
// points at the old account, not just expenses: chat messages (they showed as "Someone"), reactions,
// photos and likes, stays, travel, emojis, meet-ups, games and scores. Their direct messages move into
// the new account's DM with the same person.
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
const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'tabi-merge-test-'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let app, db, base;

const cookieOf = (r) => r.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
async function phone(cookie) {
  const ws = new WebSocket(`${base.replace('http', 'ws')}/ws`, { headers: { cookie, origin: base } });
  const p = { msgs: [], state: null, acks: new Map(), n: 0 };
  ws.on('message', (raw) => { const m = JSON.parse(raw); p.msgs.push(m); if (m.t === 'state') p.state = m; if (m.t === 'ack') p.acks.get(m.id)?.(m); });
  await new Promise((r, j) => { ws.once('open', r); ws.once('error', j); });
  for (let i = 0; i < 100 && !p.state; i++) await sleep(10);
  p.op = (op, data) => new Promise((r) => { const id = `x${++p.n}`; p.acks.set(id, r); ws.send(JSON.stringify({ t: 'op', id, op, data })); setTimeout(() => r(null), 400); });
  p.close = () => ws.close();
  return p;
}
const join = async (name, ip) => {
  const r = await fetch(`${base}/api/join`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base, 'CF-Connecting-IP': ip }, body: JSON.stringify({ code: kenny.state.trip.joinCode, name, password: 'secret123' }) });
  return phone(cookieOf(r));
};
let kenny;
before(async () => {
  db = openDb(DIR);
  app = createApp({ db, blobs: createBlobStore(DIR, null), root: ROOT, dataDir: DIR, env: { ...process.env, DEV_KEY: '' } });
  await new Promise((r) => app.server.listen(0, r));
  base = `http://127.0.0.1:${app.server.address().port}`;
  const s = await fetch(`${base}/api/setup`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base }, body: JSON.stringify({ tripName: 'Merge', name: 'Kenny', password: 'secret123' }) });
  kenny = await phone(cookieOf(s));
});
after(async () => { kenny.close(); await app.close(); db.close(); fs.rmSync(DIR, { recursive: true, force: true }); });

// Every column that holds a person's id (users' own rows aside)
const COLUMNS = [['expenses', 'paid_by'], ['expenses', 'created_by'], ['expenses', 'updated_by'], ['places', 'created_by'], ['places', 'updated_by'], ['places', 'removed_by'],
  ['activity', 'user_id'], ['attachments', 'created_by'], ['chat_messages', 'user_id'], ['chat_reactions', 'user_id'], ['chat_reads', 'user_id'], ['daily_photos', 'user_id'],
  ['photo_likes', 'user_id'], ['stays', 'created_by'], ['legs', 'created_by'], ['custom_emojis', 'created_by'], ['subgroups', 'created_by'], ['reactions', 'from_id'],
  ['reactions', 'to_id'], ['notifications', 'actor_id'], ['meetups', 'created_by'], ['meetup_answers', 'user_id'], ['games', 'p1'], ['games', 'p2'], ['games', 'first'],
  ['games', 'winner'], ['game_moves', 'user_id'], ['solo_scores', 'user_id'], ['users', 'removed_by'], ['password_resets', 'created_by']];

test('TA-70: everything the old account made or did moves to the new one, and nothing points at it any more', async () => {
  const kid = kenny.state.me.id;
  const oldie = await join('Oldie', '10.0.0.2'), oid = oldie.state.me.id;
  // Things Oldie does in the app
  const hello = await kenny.op('chat.send', { chat: 'trip', text: 'Hello all', clientId: 'c-hello-1' });
  assert.equal((await oldie.op('chat.send', { chat: 'trip', text: 'Hi from Oldie', clientId: 'c-oldie-1' }))?.ok, true);
  assert.equal((await oldie.op('chat.send', { chat: `dm:${Math.min(kid, oid)}-${Math.max(kid, oid)}`, text: 'Just us', clientId: 'c-oldie-2' }))?.ok, true);
  assert.equal((await oldie.op('chat.react', { id: hello.m.id, emoji: '👍', on: true }))?.ok, true);
  assert.equal((await oldie.op('react.send', { to: kid, emoji: '👋' }))?.ok, true);
  assert.equal((await oldie.op('stay.save', { stay: { id: 'stay-oldie-1', name: 'Hotel Oldie', lat: 35.68, lng: 139.76, from: '2026-12-10', to: '2026-12-12' } }))?.ok, true);
  // And things that are quicker to put straight in the database
  const t = Date.now();
  db.prepare("INSERT INTO daily_photos(day, user_id, file, thumb, created_at) VALUES('2026-12-10', ?, 'p/x.jpg', 'p/x-t.jpg', ?)").run(oid, t);
  const photo = db.prepare('SELECT id FROM daily_photos WHERE user_id = ?').get(oid).id;
  db.prepare('INSERT INTO photo_likes(photo_id, user_id) VALUES(?, ?)').run(photo, oid);
  db.prepare("INSERT INTO custom_emojis(name, file, created_by, created_at) VALUES('oldmoji', 'e/x.png', ?, ?)").run(oid, t);
  db.prepare("INSERT INTO legs(id, kind, from_name, from_lat, from_lng, to_name, to_lat, to_lng, depart_day, depart_time, created_by, created_at) VALUES('leg-oldie-1', 'train', 'Tokyo', 35.68, 139.76, 'Kyoto', 34.98, 135.75, '2026-12-11', '09:00', ?, ?)").run(oid, t);
  db.prepare("INSERT INTO games(kind, chat, p1, p2, first, status, result, winner, created_at, updated_at) VALUES('c4', ?, ?, ?, ?, 'over', 'win', ?, ?, ?)").run(`dm:${Math.min(kid, oid)}-${Math.max(kid, oid)}`, oid, kid, oid, oid, t, t);
  const game = db.prepare('SELECT id FROM games WHERE p1 = ?').get(oid).id;
  db.prepare("INSERT INTO game_moves(game_id, seq, user_id, move, created_at) VALUES(?, 0, ?, '3', ?)").run(game, oid, t);
  db.prepare("INSERT INTO solo_scores(user_id, game, score, level, created_at) VALUES(?, 'temari', 1200, 3, ?)").run(oid, t);
  db.prepare("INSERT INTO meetups(id, name, lat, lng, at, created_by, created_at) VALUES('meet-oldie-1', 'Station', 35, 139, ?, ?, ?)").run(t + 3600e3, oid, t);
  db.prepare("INSERT INTO meetup_answers(meetup_id, user_id, state, updated_at) VALUES('meet-oldie-1', ?, 'coming', ?)").run(oid, t);
  db.prepare("INSERT OR REPLACE INTO chat_reads(user_id, chat, last_id) VALUES(?, 'trip', 2)").run(oid);
  const before = Object.fromEntries(COLUMNS.map(([tb, c]) => [`${tb}.${c}`, db.prepare(`SELECT COUNT(*) n FROM ${tb} WHERE ${c} = ?`).get(oid).n]));
  for (const k of ['chat_messages.user_id', 'chat_reactions.user_id', 'reactions.from_id', 'stays.created_by', 'daily_photos.user_id', 'games.p1', 'solo_scores.user_id']) assert.ok(before[k] > 0, `set up: ${k}`);

  // Oldie is removed, comes back as Newbie, and the admin merges the old account into the new one
  assert.equal((await kenny.op('user.remove', { id: oid }))?.ok, true);
  oldie.close();
  const newbie = await join('Newbie', '10.0.0.3'), nid = newbie.state.me.id;
  db.prepare("INSERT OR REPLACE INTO chat_reads(user_id, chat, last_id) VALUES(?, 'trip', 1)").run(nid); // both have a read marker on the trip chat
  const r = await kenny.op('user.merge', { from: oid, into: nid });
  assert.equal(r?.ok, true, JSON.stringify(r));

  // Nothing points at the old account
  assert.equal(db.prepare('SELECT COUNT(*) n FROM users WHERE id = ?').get(oid).n, 0, 'the old account is gone');
  for (const [tb, c] of COLUMNS) assert.equal(db.prepare(`SELECT COUNT(*) n FROM ${tb} WHERE ${c} = ?`).get(oid).n, 0, `${tb}.${c} still has the old account`);
  // ... and everything that did now points at the new one
  const msgs = db.prepare('SELECT chat, text FROM chat_messages WHERE user_id = ? ORDER BY id').all(nid);
  assert.deepEqual(msgs.map((m) => m.text), ['Hi from Oldie', 'Just us']);
  const dm = `dm:${Math.min(kid, nid)}-${Math.max(kid, nid)}`;
  assert.equal(msgs[1].chat, dm, 'the DM with Kenny is now Newbie’s DM with Kenny');
  assert.equal(db.prepare('SELECT chat FROM games WHERE id = ?').get(game).chat, dm, 'and the game played in it');
  assert.deepEqual({ ...db.prepare('SELECT p1, first, winner FROM games WHERE id = ?').get(game) }, { p1: nid, first: nid, winner: nid });
  assert.equal(db.prepare("SELECT created_by FROM stays WHERE id = 'stay-oldie-1'").get().created_by, nid);
  assert.equal(db.prepare('SELECT user_id FROM daily_photos WHERE id = ?').get(photo).user_id, nid);
  assert.equal(db.prepare("SELECT created_by FROM custom_emojis WHERE name = 'oldmoji'").get().created_by, nid);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM reactions WHERE from_id = ? AND to_id = ?').get(nid, kid).n, 1);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM chat_reactions WHERE user_id = ? AND message_id = ?').get(nid, hello.m.id).n, 1);
  assert.deepEqual(db.prepare("SELECT last_id FROM chat_reads WHERE user_id = ? AND chat = 'trip'").all(nid).map((x) => x.last_id), [1], 'one read marker each: the new account’s');
  // Newbie can open the DM and sees the old messages as their own
  const h = await newbie.op('chat.history', { chat: dm });
  assert.equal(h?.ok, true, JSON.stringify(h));
  assert.deepEqual(h.messages.map((m) => [m.by ?? m.userId, m.text]), [[nid, 'Just us']]);
  newbie.close();
});
