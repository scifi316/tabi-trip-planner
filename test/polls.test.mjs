// Polls (TA-81): asking, voting, adding options, the deadline and its reminder, and who can see what.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';
import { compareVersions } from '../public/js/changelog.js';
const { openDb } = await import('../server/db.js');
const { createBlobStore } = await import('../server/blobs.js');
const { createApp } = await import('../server/app.js');
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'), DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'tabi-polls-test-'));
const until = async (fn) => { for (let i = 0; i < 200; i++) { if (fn()) return true; await new Promise((r) => setTimeout(r, 10)); } return false; };
let app, db, base, gid; const P = {};
async function phone(cookie) {
  const ws = new WebSocket(`${base.replace('http', 'ws')}/ws`, { headers: { cookie, origin: base } }), p = { ws, cookie, polls: new Map(), notifs: [], acks: new Map(), n: 0 };
  ws.on('message', (raw) => { const m = JSON.parse(raw); if (m.t === 'state') p.state = m; if ((m.t === 'chat' || m.t === 'chat.update') && m.m?.poll) { p.polls.set(m.m.poll.id, m.m.poll); p.msg = m.m; } if (m.t === 'notif') p.notifs.push(m.item); if (m.t === 'ack') p.acks.get(m.id)?.(m); });
  await new Promise((r) => ws.once('open', r)); await until(() => p.state); p.id = p.state.me.id;
  p.op = (op, data) => new Promise((r) => { const id = `x${++p.n}`; p.acks.set(id, r); ws.send(JSON.stringify({ t: 'op', id, op, data })); });
  p.see = (chat) => ws.send(JSON.stringify({ t: 'chatview', chat }));
  p.votes = (id) => Object.fromEntries((p.polls.get(id)?.options || []).map((o) => [o.text, o.votes]));
  return p;
}
before(async () => {
  db = openDb(DIR); app = createApp({ db, blobs: createBlobStore(DIR, null), root: ROOT, dataDir: DIR, env: { ...process.env, DEV_KEY: '' } });
  await new Promise((r) => app.server.listen(0, r)); base = `http://127.0.0.1:${app.server.address().port}`;
  const post = (u, body, ip) => fetch(base + u, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base, 'CF-Connecting-IP': ip }, body: JSON.stringify(body) }).then((r) => r.headers.getSetCookie().map((c) => c.split(';')[0]).join('; '));
  P.kenny = await phone(await post('/api/setup', { tripName: 'Polls', name: 'Kenny', password: 'secret123' }, '10.0.0.1')); let i = 2;
  for (const n of ['Sam', 'Mia', 'Kai']) P[n.toLowerCase()] = await phone(await post('/api/join', { code: P.kenny.state.trip.joinCode, name: n, password: 'secret123' }, `10.0.0.${i++}`));
  await P.sam.op('place.add', { place: { id: 'place-udon', name: 'Udon Shin', lat: 35.68, lng: 139.69 } });
  gid = 'group-ramen1'; const r = await P.sam.op('group.save', { group: { id: gid, name: 'Ramen crew', color: '#E60012', memberIds: [P.sam.id, P.mia.id] } }); assert.equal(r.ok, true, r.error);
});
after(async () => { for (const p of Object.values(P)) p.ws.close(); await app.close(); db.close(); fs.rmSync(DIR, { recursive: true, force: true }); });
const ask = (p, extra = {}) => p.op('poll.create', { chat: 'trip', question: 'Where tonight?', options: [{ text: 'Sushi' }, { text: 'Ramen' }], ...extra });
const opt = (p, id, text) => p.polls.get(id).options.find((o) => o.text === text).id;
let id;

test('asking: one card for everyone, options from the trip’s places, sent twice makes one', async () => {
  const r = await ask(P.sam, { options: [{ text: 'Sushi' }, { text: 'x', placeId: 'place-udon' }, { text: ' ' }], clientId: 'c1', closesAt: Date.now() + 3600e3 });
  assert.equal(r.ok, true, r.error); id = r.poll;
  assert.equal((await ask(P.sam, { clientId: 'c1' })).poll, id);
  assert.ok(await until(() => Object.values(P).every((p) => p.polls.has(id))));
  assert.deepEqual(P.kai.polls.get(id).options.map((o) => [o.text, o.placeId]), [['Sushi', null], ['Udon Shin', 'place-udon']]);
  assert.ok(await until(() => P.kai.notifs.some((n) => n.kind === 'polls' && n.text === 'Sam asks: Where tonight?' && n.ref.id === 'trip')));
  assert.equal(P.sam.notifs.filter((n) => n.kind === 'polls').length, 0);
});

test('what can’t be asked', async () => {
  for (const bad of [{ question: ' ' }, { options: [{ text: 'Only one' }] }, { options: [{ text: 'Same' }, { text: 'same' }] }, { options: Array.from({ length: 11 }, (_, i) => ({ text: `o${i}` })) }, { closesAt: Date.now() - 1 }, { closesAt: 'soon' }, { closesAt: Date.now() + 60 * 864e5 }, { chat: `g:${gid}` }, { chat: 'nope' }]) {
    const r = await ask(P.kai, bad); assert.equal(r.ok, false, JSON.stringify(bad)); assert.ok(r.error);
  }
  assert.equal(db.prepare('SELECT COUNT(*) n FROM polls').get().n, 1, 'and nothing is left behind'); assert.equal(db.prepare('SELECT COUNT(*) n FROM poll_options').get().n, 2);
});

test('voting: live for everyone, one answer each, changeable, and the same vote twice counts once', async () => {
  const sushi = opt(P.mia, id, 'Sushi'), udon = opt(P.mia, id, 'Udon Shin');
  await P.mia.op('poll.vote', { id, options: [sushi] }); await P.mia.op('poll.vote', { id, options: [sushi] }); await P.kai.op('poll.vote', { id, options: [sushi] });
  assert.ok(await until(() => P.sam.votes(id).Sushi.length === 2));
  await P.kai.op('poll.vote', { id, options: [udon] });
  assert.ok(await until(() => P.sam.votes(id)['Udon Shin'].length === 1)); assert.deepEqual(P.sam.votes(id).Sushi, [P.mia.id]);
  assert.equal((await P.kai.op('poll.vote', { id, options: [sushi, udon] })).ok, false); assert.equal((await P.kai.op('poll.vote', { id, options: [9999] })).ok, false);
  await P.kai.op('poll.vote', { id, options: [] }); assert.ok(await until(() => P.sam.votes(id)['Udon Shin'].length === 0), 'taken back');
});

test('anyone in the chat can add an option; only the asker or an admin can close', async () => {
  assert.equal((await P.kai.op('poll.add', { id, text: 'Yakitori' })).ok, true); assert.equal((await P.kai.op('poll.add', { id, text: 'yakitori' })).ok, false);
  await P.kai.op('poll.vote', { id, options: [opt(P.kai, id, 'Yakitori') || 0] });
  assert.equal((await P.kai.op('poll.close', { id })).ok, false);
});

test('the reminder goes once, only to people who haven’t voted, then it closes and tells everyone', async () => {
  const at = (ms) => db.prepare('UPDATE polls SET closes_at = ? WHERE id = ?').run(Date.now() + ms, id), soon = (p) => p.notifs.filter((n) => /Closing soon/.test(n.text)).length;
  app.pollTick(); assert.equal(soon(P.sam), 0);
  at(10 * 60e3); app.pollTick(); app.pollTick();
  assert.ok(await until(() => soon(P.sam) && soon(P.kenny))); assert.deepEqual([soon(P.sam), soon(P.kenny), soon(P.mia), soon(P.kai)], [1, 1, 0, 0]);
  await P.sam.op('poll.vote', { id, options: [opt(P.sam, id, 'Sushi')] });
  P.mia.see('trip'); await P.mia.op('chat.read', { chat: 'trip', id: 0 }); // (answered in order, so the server knows by now)
  at(-1); app.pollTick();
  assert.ok(await until(() => P.kenny.polls.get(id).closedAt && P.kenny.notifs.some((n) => n.text === 'Sushi won with 2 votes: Where tonight?')));
  assert.ok(!P.mia.notifs.some((n) => /won/.test(n.text)), 'she has the chat open');
  const late = await P.kenny.op('poll.vote', { id, options: [opt(P.kenny, id, 'Sushi')] }); assert.equal(late.ok, false); assert.match(late.error, /closed/);
  P.mia.see(null);
});

test('a vote after the deadline is refused even before the server’s next check', async () => {
  const r = await ask(P.kenny, { closesAt: Date.now() + 3600e3 }); await until(() => P.sam.polls.has(r.poll));
  db.prepare('UPDATE polls SET closes_at = ? WHERE id = ?').run(Date.now() - 5, r.poll);
  assert.match((await P.sam.op('poll.vote', { id: r.poll, options: [opt(P.sam, r.poll, 'Sushi')] })).error, /closed/);
  assert.ok(await until(() => P.sam.polls.get(r.poll).closedAt)); assert.ok(await until(() => P.kai.notifs.some((n) => n.text === 'Nobody voted: Where tonight?')));
});

test('several answers, a tie, and closing by hand', async () => {
  const r = await ask(P.sam, { multi: true }); await until(() => P.mia.polls.has(r.poll) && P.kenny.polls.has(r.poll));
  await P.mia.op('poll.vote', { id: r.poll, options: [opt(P.mia, r.poll, 'Sushi'), opt(P.mia, r.poll, 'Ramen')] });
  assert.equal((await P.kenny.op('poll.close', { id: r.poll })).ok, true, 'a trip admin can');
  assert.ok(await until(() => P.kai.notifs.some((n) => n.text === 'A tie between Sushi and Ramen: Where tonight?')));
});

test('a subgroup’s poll stays in the subgroup', async () => {
  const r = await ask(P.sam, { chat: `g:${gid}`, question: 'Secret ramen?' }); assert.equal(r.ok, true, r.error); await until(() => P.mia.polls.has(r.poll));
  assert.equal((await P.kai.op('poll.vote', { id: r.poll, options: [opt(P.mia, r.poll, 'Sushi')] })).ok, false); assert.equal((await P.kai.op('poll.add', { id: r.poll, text: 'Me too' })).ok, false); assert.equal((await P.kenny.op('poll.close', { id: r.poll })).ok, false);
  assert.ok(!P.kai.polls.has(r.poll) && !P.kenny.polls.has(r.poll)); assert.ok(!P.kai.notifs.some((n) => /Secret/.test(n.text)));
});

test('a deleted poll takes no votes and announces nothing; 2.10 is newer than 2.9', async () => {
  const r = await ask(P.sam, { question: 'Oops?', closesAt: Date.now() + 3600e3 }); await until(() => P.sam.msg?.poll?.id === r.poll);
  await P.sam.op('chat.delete', { id: P.sam.msg.id });
  assert.equal(db.prepare('SELECT deleted_at IS NOT NULL d FROM chat_messages WHERE id = ?').get(P.sam.msg.id).d, 1);
  assert.equal((await P.mia.op('poll.vote', { id: r.poll, options: [opt(P.mia, r.poll, 'Sushi')] })).ok, false);
  db.prepare('UPDATE polls SET closes_at = 1 WHERE id = ?').run(r.poll); app.pollTick();
  assert.ok(!P.kai.notifs.some((n) => /Nobody voted: Oops/.test(n.text)));
  assert.ok(compareVersions('2.10.0', '2.9.0') > 0);
});
