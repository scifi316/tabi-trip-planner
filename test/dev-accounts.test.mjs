// TA-83: managing accounts from the developer console, above all combining two that are both in use.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import WebSocket from 'ws';
const { openDb } = await import('../server/db.js');
const { createBlobStore } = await import('../server/blobs.js');
const { createApp } = await import('../server/app.js');
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'), DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'tabi-devacc-test-'));
const until = async (fn) => { for (let i = 0; i < 200; i++) { if (await fn()) return true; await new Promise((r) => setTimeout(r, 10)); } return false; };
const cookies = (r) => r.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
let app, db, base, dev; const P = {};
async function phone(cookie) {
  const ws = new WebSocket(`${base.replace('http', 'ws')}/ws`, { headers: { cookie, origin: base } }), p = { ws, cookie, notifs: [], acks: new Map(), n: 0, kicked: false };
  ws.on('message', (raw) => { const m = JSON.parse(raw); if (m.t === 'state') p.state = m; if (m.t === 'users') p.users = m.users; if (m.t === 'kicked') p.kicked = true; if (m.t === 'notif') p.notifs.push(m.item.text); if (m.t === 'chat') p.msg = m.m; if (m.t === 'ack') p.acks.get(m.id)?.(m); });
  await new Promise((r) => ws.once('open', r)); await until(() => p.state); p.id = p.state.me.id;
  p.op = async (op, data) => { const r = await new Promise((r) => { const id = `x${++p.n}`; p.acks.set(id, r); ws.send(JSON.stringify({ t: 'op', id, op, data })); }); assert.equal(r.ok, true, `${op}: ${r.error}`); return r; };
  return p;
}
const post = (u, body, headers = {}) => fetch(base + u, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base, ...headers }, body: JSON.stringify(body) });
let ip = 1; const join = async (name) => phone(cookies(await post('/api/join', { code: P.kenny.state.trip.joinCode, name, password: 'secret123' }, { 'CF-Connecting-IP': `10.0.0.${++ip}` })));
const act = async (action, body, headers = { cookie: dev }) => { const r = await post(`/api/dev/users/${action}`, body, headers); return { status: r.status, ...(await r.json().catch(() => ({}))) }; };
async function start(env) {
  app = createApp({ db, blobs: createBlobStore(DIR, null), root: ROOT, dataDir: DIR, env: { ...process.env, DEV_KEY: 'dev', DEV_RESET_LINKS: '', ...env } });
  await new Promise((r) => app.server.listen(0, r)); base = `http://127.0.0.1:${app.server.address().port}`;
  dev = cookies(await fetch(`${base}/dev?devkey=dev`, { redirect: 'manual' }));
}
before(async () => { db = openDb(DIR); await start(); P.kenny = await phone(cookies(await post('/api/setup', { tripName: 'T', name: 'Kenny', password: 'secret123' }))); for (const n of ['Sam', 'Sammy', 'Mia']) P[n.toLowerCase()] = await join(n); });
after(async () => { for (const p of Object.values(P)) p.ws.close(); await app.close(); db.close(); fs.rmSync(DIR, { recursive: true, force: true }); });
const balances = () => { const b = {}; for (const e of db.prepare('SELECT * FROM expenses WHERE deleted_at IS NULL').all()) for (const s of db.prepare('SELECT * FROM expense_shares WHERE expense_id = ?').all(e.id)) { b[e.paid_by] = (b[e.paid_by] || 0) + s.amount; b[s.user_id] = (b[s.user_id] || 0) - s.amount; } return b; };
// Every column in the database that can hold a person, found from the database itself: a table added later is checked too
const people = () => db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().flatMap(({ name }) => db.prepare(`PRAGMA table_info(${name})`).all().map((c) => [name, c.name])).filter(([, c]) => /^(user_id|.*_by|from_id|to_id|actor_id|p1|p2|first|winner)$/.test(c));

test('only for the console, and not from another site', async () => {
  for (const h of [{}, { cookie: P.kenny.cookie }]) assert.equal((await act('rename', { id: P.mia.id, name: 'X' }, h)).status, 404);
  assert.equal((await act('rename', { id: P.mia.id, name: 'X' }, { cookie: dev, Origin: 'https://evil.example' })).status, 403);
  assert.equal((await act('nonsense', { id: P.mia.id })).status, 400); assert.equal((await act('rename', { id: 999, name: 'X' })).status, 400);
});

test('combining two accounts that are both in use', async () => {
  const { kenny, sam, sammy, mia } = P, a = sammy.id, b = sam.id, dm = (x, y) => `dm:${Math.min(x, y)}-${Math.max(x, y)}`;
  await sammy.op('place.add', { place: { id: 'place-one', name: 'One', lat: 35, lng: 139 } }); await kenny.op('place.add', { place: { id: 'place-two', name: 'Two', lat: 35, lng: 139 } });
  await sammy.op('place.vote', { id: 'place-two', value: 'up' }); await sam.op('place.vote', { id: 'place-one', value: 'up' }); await sammy.op('place.vote', { id: 'place-one', value: 'down' });
  await kenny.op('group.save', { group: { id: 'group-abc', name: 'G', color: '#E60012', memberIds: [a, mia.id] } });
  const exp = (id, by, shares) => ({ expense: { id, kind: 'expense', title: id, amount: 3000, currency: 'JPY', rate: 1, category: 'food', paidBy: by, date: '2026-12-10', visibility: 'group', splitMode: 'equal', shares: shares.map((userId) => ({ userId, amount: 3000 / shares.length })), items: [], attachments: [] } });
  await sammy.op('expense.save', exp('expense-1', a, [a, b, kenny.id])); await kenny.op('expense.save', exp('expense-2', kenny.id, [a, mia.id]));
  await sammy.op('chat.send', { chat: dm(a, mia.id), text: 'psst', clientId: 'c1' }); await mia.op('chat.send', { chat: 'trip', text: '@Sammy hi', mentions: [a], clientId: 'c2' });
  const g = await sam.op('game.create', { kind: 'c4', chat: 'trip', opponent: a }); await sammy.op('game.accept', { id: g.g.id });
  const poll = (await kenny.op('poll.create', { chat: 'trip', question: 'Q?', options: [{ text: 'A' }, { text: 'B' }] })).poll, [oa, ob] = db.prepare('SELECT id FROM poll_options WHERE poll_id = ? ORDER BY id').all(poll).map((o) => o.id);
  await sammy.op('poll.vote', { id: poll, options: [oa] }); await sam.op('poll.vote', { id: poll, options: [ob] });
  const was = balances();

  const pre = await act('merge-preview', { from: a, into: b });
  assert.deepEqual([pre.status, pre.active, pre.lastAdmin, pre.counts.expenses, pre.counts.places, pre.counts.messages, pre.counts.votes], [200, true, false, 2, 1, 1, 2]);
  for (const bad of [{ from: a, into: b }, { from: a, into: b, confirm: 'Sam' }, { from: a, into: a, confirm: 'Sammy' }, { from: a, into: 999, confirm: 'Sammy' }]) assert.equal((await act('merge', bad)).status, 400, JSON.stringify(bad));
  assert.ok(db.prepare('SELECT 1 FROM users WHERE id = ?').get(a), 'nothing happened yet');

  const r = await act('merge', { from: a, into: b, confirm: 'sammy' }); assert.equal(r.status, 200, r.error); assert.equal(r.expenses, 2);
  assert.ok(await until(() => sammy.kicked), 'their phone is signed out'); assert.equal((await fetch(`${base}/api/sessions`, { headers: { cookie: sammy.cookie } })).status, 401);
  assert.ok(await until(() => sam.notifs.some((t) => /developer console moved everything from the account \(Sammy\)/.test(t))));
  for (const [t, c] of people()) assert.equal(db.prepare(`SELECT COUNT(*) n FROM ${t} WHERE ${c} = ?`).get(a).n, 0, `${t}.${c} still has the old account`);
  const now = balances(); assert.equal(now[b], was[a] + was[b], 'they owe or are owed the same in all'); assert.equal(now[kenny.id], was[kenny.id]); assert.equal(now[mia.id], was[mia.id]);
  assert.deepEqual(db.prepare('SELECT place_id p, value v FROM votes WHERE user_id = ? ORDER BY p').all(b).map((x) => [x.p, x.v]), [['place-one', 'up'], ['place-two', 'up']], 'their own vote stays where both voted');
  assert.ok(db.prepare("SELECT 1 FROM subgroup_members WHERE subgroup_id = 'group-abc' AND user_id = ?").get(b));
  assert.equal(db.prepare("SELECT chat FROM chat_messages WHERE text = 'psst'").get().chat, dm(b, mia.id)); assert.deepEqual(JSON.parse(db.prepare("SELECT mentions FROM chat_messages WHERE text LIKE '@Sammy%'").get().mentions), [b]);
  assert.equal(db.prepare('SELECT status FROM games WHERE id = ?').get(g.g.id).status, 'cancelled', 'nobody plays themselves');
  assert.deepEqual(db.prepare('SELECT option_id o FROM poll_votes WHERE user_id = ?').all(b).map((x) => x.o), [ob], 'one vote in a one-answer poll');
  const copy = new DatabaseSync(path.join(DIR, r.backup), { readOnly: true }); assert.equal(copy.prepare('SELECT name FROM users WHERE id = ?').get(a).name, 'Sammy', 'the copy is from before'); copy.close();
});

test('the only admin’s account: the trip keeps an admin', async () => {
  assert.equal((await act('remove', { id: P.kenny.id, confirm: 'Kenny' })).status, 400); assert.equal((await act('admin', { id: P.kenny.id, on: false })).status, 400);
  const r = await act('admin', { id: P.mia.id, on: true }); assert.equal(r.status, 400); assert.match(r.error, /DEV_RESET_LINKS/);
  const temp = await join('Kenny2');
  assert.equal((await act('merge-preview', { from: P.kenny.id, into: temp.id })).lastAdmin, true);
  assert.equal((await act('merge', { from: P.kenny.id, into: temp.id, confirm: 'Kenny' })).status, 200);
  assert.equal(db.prepare('SELECT is_admin FROM users WHERE id = ?').get(temp.id).is_admin, 1); P.kenny = temp;
});

test('rename, sign out, remove and bring back', async () => {
  const { mia, sam } = P;
  assert.equal((await act('rename', { id: mia.id, name: 'sam' })).status, 400, 'taken'); assert.equal((await act('rename', { id: mia.id, name: ' ' })).status, 400);
  assert.equal((await act('rename', { id: mia.id, name: 'Mia C' })).to, 'Mia C'); assert.ok(await until(() => mia.notifs.some((t) => /changed to Mia C/.test(t)) && sam.users?.some((u) => u.name === 'Mia C')));
  assert.equal((await act('signout', { id: mia.id })).devices, 1); assert.ok(await until(() => mia.kicked));
  assert.equal((await act('remove', { id: mia.id, confirm: 'Mia' })).status, 400); assert.equal((await act('remove', { id: mia.id, confirm: 'Mia C' })).status, 200); assert.ok(db.prepare('SELECT removed_at FROM users WHERE id = ?').get(mia.id).removed_at);
  assert.equal((await act('signout', { id: mia.id })).status, 400); assert.equal((await act('restore', { id: mia.id })).status, 200); assert.equal((await act('restore', { id: mia.id })).status, 400);
  assert.equal((await post('/api/login', { name: 'Mia C', password: 'secret123' }, { 'CF-Connecting-IP': '10.0.9.9' })).status, 200, 'and can sign in again');
});

test('with DEV_RESET_LINKS on, admins can be made; only the five newest copies are kept', async () => {
  for (const p of Object.values(P)) p.ws.close(); await app.close(); await start({ DEV_RESET_LINKS: 'on' });
  assert.equal((await act('admin', { id: P.mia.id, on: true })).status, 200); assert.equal((await act('admin', { id: P.mia.id, on: false })).status, 200);
  for (let i = 0; i < 6; i++) fs.writeFileSync(path.join(DIR, 'backups', `before-merge-2020-01-0${i + 1}-00-00-00.db`), '');
  assert.equal((await act('merge', { from: P.mia.id, into: P.sam.id, confirm: 'Mia C' })).status, 200);
  const left = fs.readdirSync(path.join(DIR, 'backups')); assert.equal(left.length, 5); assert.ok(!left.includes('before-merge-2020-01-01-00-00-00.db'));
});
