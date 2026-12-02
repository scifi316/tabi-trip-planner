// 2.0: direct messages. "dm:<lower id>-<higher id>", private to those two people (admins included),
// with their own notifications, games, and what happens when one of them leaves the trip.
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
const { dmId, dmPair } = await import('../server/chat.js');
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'tabi-dm-test-'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let app, db, base, code;
const P = {};

const cookieOf = (r) => r.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
async function phone(cookie) {
  const ws = new WebSocket(`${base.replace('http', 'ws')}/ws`, { headers: { cookie, origin: base } });
  const p = { msgs: [], state: null, acks: new Map(), n: 0 };
  ws.on('message', (raw) => { const m = JSON.parse(raw); p.msgs.push(m); if (m.t === 'state') p.state = m; if (m.t === 'ack') p.acks.get(m.id)?.(m); });
  await new Promise((r, j) => { ws.once('open', r); ws.once('error', j); });
  for (let i = 0; i < 100 && !p.state; i++) await sleep(10);
  p.op = (op, data) => new Promise((r) => { const id = `x${++p.n}`; p.acks.set(id, r); ws.send(JSON.stringify({ t: 'op', id, op, data })); });
  p.raw = (o) => ws.send(JSON.stringify(o));
  p.chatMsgs = (chat) => p.msgs.filter((m) => m.t === 'chat' && m.m.chat === chat);
  p.notifs = () => p.msgs.filter((m) => m.t === 'notif').map((m) => m.item);
  p.lastList = () => p.msgs.filter((m) => m.t === 'chats').at(-1)?.chats || p.state.chats;
  p.id = p.state.me.id;
  p.close = () => ws.close();
  return p;
}
before(async () => {
  db = openDb(DIR);
  app = createApp({ db, blobs: createBlobStore(DIR, null), root: ROOT, dataDir: DIR, env: { ...process.env, DEV_KEY: '' } });
  await new Promise((r) => app.server.listen(0, r));
  base = `http://127.0.0.1:${app.server.address().port}`;
  const s = await fetch(`${base}/api/setup`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base }, body: JSON.stringify({ tripName: 'DMs', name: 'Kenny', password: 'secret123', start: '2027-01-08', end: '2027-01-24' }) });
  P.Kenny = await phone(cookieOf(s)); // the admin
  code = P.Kenny.state.trip.joinCode;
  let i = 1;
  for (const n of ['Sam', 'Mia', 'Kai', 'Ana']) {
    const j = await fetch(`${base}/api/join`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base, 'CF-Connecting-IP': `10.6.6.${i++}` }, body: JSON.stringify({ code, name: n, password: 'secret123' }) });
    P[n] = await phone(cookieOf(j));
  }
});
after(async () => { for (const p of Object.values(P)) p.close(); await app.close(); db.close(); fs.rmSync(DIR, { recursive: true, force: true }); });
const clear = () => { for (const p of Object.values(P)) p.msgs.length = 0; };
const send = (p, chat, text) => p.op('chat.send', { chat, text, clientId: Math.random().toString(36).slice(2) });

test('a DM’s id is the two people, lower first', () => {
  assert.equal(dmId(7, 3), 'dm:3-7');
  assert.deepEqual(dmPair('dm:3-7'), [3, 7]);
  for (const bad of ['dm:7-3', 'dm:3-3', 'dm:0-3', 'dm:3', 'dm:a-b', 'g:dm:3-7', 'dm:3-7 ']) assert.equal(dmPair(bad), null, bad);
});

test('a DM reaches only the two of them, and shows in both their lists under the other’s name', async () => {
  const chat = dmId(P.Sam.id, P.Mia.id);
  clear();
  const r = await send(P.Sam, chat, 'Ramen later? Just us');
  assert.equal(r.ok, true, r.error);
  await sleep(80);
  assert.equal(P.Mia.chatMsgs(chat).length, 1, 'Mia gets it');
  for (const n of ['Kenny', 'Kai', 'Ana']) assert.equal(P[n].chatMsgs(chat).length, 0, `${n} doesn’t`);
  const mia = P.Mia.lastList().find((c) => c.id === chat), sam = P.Sam.lastList().find((c) => c.id === chat);
  assert.equal(mia.name, 'Sam'); assert.equal(mia.dm, P.Sam.id); assert.equal(mia.unread, 1);
  assert.equal(sam.name, 'Mia'); assert.equal(sam.dm, P.Mia.id); assert.equal(sam.left, false);
  assert.ok(!P.Kai.lastList().some((c) => c.id === chat), 'not in anyone else’s list');
  assert.deepEqual(P.Kenny.lastList().map((c) => c.id), ['trip'], 'the admin’s list neither');
});

test('nobody else can read, write to, react in or delete from a DM: admins included', async () => {
  const chat = dmId(P.Sam.id, P.Mia.id);
  const msg = (await send(P.Mia, chat, 'Yes! 7pm?')).m;
  for (const n of ['Kenny', 'Kai']) {
    assert.equal((await P[n].op('chat.history', { chat })).ok, false, `${n} can’t read it`);
    assert.equal((await send(P[n], chat, 'hi')).ok, false, `${n} can’t write in it`);
    assert.equal((await P[n].op('chat.react', { id: msg.id, emoji: '👍', on: true })).ok, false, `${n} can’t react`);
    assert.equal((await P[n].op('chat.delete', { id: msg.id })).ok, false, `${n} can’t delete it`);
  }
  const h = await P.Sam.op('chat.history', { chat });
  assert.deepEqual(h.messages.map((m) => m.text), ['Ramen later? Just us', 'Yes! 7pm?']);
  // Made-up and lopsided ids go nowhere
  for (const bad of [`dm:${P.Sam.id}-${P.Sam.id}`, `dm:${P.Mia.id}-${P.Sam.id}`, `dm:${P.Sam.id}-9999`]) assert.equal((await send(P.Sam, bad, 'x')).ok, false, bad);
});

test('DMs notify every message (their own switch), merged per person, and not while it’s open', async () => {
  const chat = dmId(P.Kai.id, P.Ana.id);
  clear();
  await send(P.Kai, chat, 'Did you get the tickets?');
  await sleep(80);
  const n1 = P.Ana.notifs();
  assert.equal(n1.length, 1);
  assert.equal(n1[0].text, 'Kai: Did you get the tickets?');
  await send(P.Kai, chat, 'For tomorrow');
  await sleep(80);
  assert.equal(P.Ana.notifs().at(-1).text, '2 messages from Kai', 'merged');
  P.Ana.raw({ t: 'chatview', chat });
  await sleep(40); clear();
  await send(P.Kai, chat, 'Seen?');
  await sleep(80);
  assert.equal(P.Ana.notifs().length, 0, 'she has it open');
  P.Ana.raw({ t: 'chatview', chat: null });
  const prefs = (await P.Ana.op('notif.prefs', { prefs: { dms: false } })).prefs;
  assert.equal(prefs.dms, false);
  await sleep(40); clear();
  await send(P.Kai, chat, 'Hello?');
  await sleep(80);
  assert.equal(P.Ana.notifs().length, 0, 'switched off');
  await P.Ana.op('notif.prefs', { prefs: { dms: true } });
});

test('games in a DM: only the two of them see it, and the challenge says nothing about a chat', async () => {
  const chat = dmId(P.Sam.id, P.Kai.id);
  clear();
  const r = await P.Sam.op('game.create', { kind: 'c4', chat, opponent: P.Kai.id });
  assert.equal(r.ok, true, r.error);
  await sleep(80);
  assert.ok(P.Kai.msgs.some((m) => m.t === 'game' && m.g.id === r.g.id));
  assert.ok(!P.Mia.msgs.some((m) => m.t === 'game' && m.g.id === r.g.id), 'Mia can’t watch it');
  assert.equal(P.Kai.notifs().find((n) => /challenged/.test(n.text))?.text, 'Sam challenged you to Connect 4');
  assert.equal((await P.Sam.op('game.create', { kind: 'c4', chat, opponent: P.Mia.id })).ok, false, 'a third person can’t be brought in');
  P.Mia.raw({ t: 'gameview', id: r.g.id });
  assert.equal((await P.Mia.op('game.get', { id: r.g.id })).ok, false, 'or look it up');
});

test('when one of them leaves the trip, the other keeps the chat to read but can’t send to it', async () => {
  const chat = dmId(P.Mia.id, P.Ana.id);
  await send(P.Mia, chat, 'See you at the station');
  assert.equal((await P.Kenny.op('user.remove', { id: P.Ana.id })).ok, true);
  await sleep(100);
  const entry = (await (async () => { P.Mia.msgs.length = 0; await P.Mia.op('chat.read', { chat, id: 0 }); await sleep(60); return P.Mia.lastList(); })()).find((c) => c.id === chat);
  assert.ok(entry, 'still in Mia’s list');
  assert.equal(entry.left, true);
  assert.equal(entry.name, 'Ana');
  assert.equal((await P.Mia.op('chat.history', { chat })).messages.length, 1, 'she can read it');
  const r = await send(P.Mia, chat, 'Hello?');
  assert.equal(r.ok, false);
  assert.match(r.error, /Ana has left the trip/);
});
