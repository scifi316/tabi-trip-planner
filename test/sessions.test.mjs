// TA-42: signing a device out ends its live connection too. A socket only shows its cookie when it opens,
// so before this a phone signed out by a password change kept getting live updates and making changes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';
import { openDb } from '../server/db.js';
import { createAuth } from '../server/auth.js';
import { createBlobStore } from '../server/blobs.js';
import { createApp } from '../server/app.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'tabi-sessions-test-'));

async function startApp() {
  const dir = tmp();
  const db = openDb(dir);
  const app = createApp({ db, blobs: createBlobStore(dir, null), root: ROOT, dataDir: dir, env: { ...process.env } });
  await new Promise((r) => app.server.listen(0, r));
  const base = `http://127.0.0.1:${app.server.address().port}`;
  const stop = async () => { await app.close(); db.close(); fs.rmSync(dir, { recursive: true, force: true }); };
  return { base, db, stop };
}
const cookieOf = (res) => res.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
const post = (base, p, body, cookie) => fetch(`${base}${p}`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(cookie ? { cookie } : {}) }, body: JSON.stringify(body || {}) });

// One open app: its messages, whether it was closed, and ops with their answers
function device(base, cookie) {
  const ws = new WebSocket(`${base.replace('http', 'ws')}/ws`, { headers: { cookie } });
  const d = { ws, msgs: [], closed: false, n: 0 };
  d.ready = new Promise((resolve, reject) => {
    ws.on('message', (raw) => { const m = JSON.parse(raw); d.msgs.push(m); if (m.t === 'state') resolve(); });
    ws.on('error', reject);
  });
  d.closedP = new Promise((r) => ws.on('close', () => { d.closed = true; r(); }));
  d.kicked = () => d.msgs.some((m) => m.t === 'kicked');
  d.op = (op, data = {}) => new Promise((resolve) => {
    const id = `s${++d.n}`;
    const on = (raw) => { const m = JSON.parse(raw); if (m.t === 'ack' && m.id === id) { ws.off('message', on); resolve(m); } };
    ws.on('message', on);
    ws.send(JSON.stringify({ t: 'op', id, op, data }));
    setTimeout(() => { ws.off('message', on); resolve(null); }, 800).unref();
  });
  return d;
}
const within = (p, ms = 2000) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error('timed out')), ms).unref())]);

async function tripWithKai(base) {
  await post(base, '/api/setup', { tripName: 'Japan', name: 'Kai', password: 'secret123' });
  return { signIn: async () => cookieOf(await post(base, '/api/login', { name: 'Kai', password: 'secret123' })) };
}

test('changing your password ends the other devices\' live connections, and only theirs', async () => {
  const { base, stop } = await startApp();
  try {
    const { signIn } = await tripWithKai(base);
    const phone = await signIn(), laptop = await signIn();
    const P = device(base, phone), L = device(base, laptop);
    await Promise.all([P.ready, L.ready]);

    const r = await post(base, '/api/password', { current: 'secret123', next: 'newsecret1' }, phone);
    assert.equal(r.status, 200);
    await within(L.closedP);
    assert.ok(L.kicked(), 'the laptop is told it was signed out, so it shows the sign-in screen');

    assert.equal(P.closed, false, 'the phone that changed it stays connected');
    const ok = await P.op('notif.prefs', { prefs: {} });
    assert.equal(ok?.ok, true, 'and keeps working');
    P.ws.close();

    const again = device(base, laptop);
    await assert.rejects(within(again.ready), 'the laptop can\'t reconnect with its old session');
  } finally { await stop(); }
});

test('signing out ends this device\'s live connection quietly', async () => {
  const { base, stop } = await startApp();
  try {
    const { signIn } = await tripWithKai(base);
    const phone = await signIn(), laptop = await signIn();
    const P = device(base, phone), L = device(base, laptop);
    await Promise.all([P.ready, L.ready]);

    assert.equal((await post(base, '/api/logout', {}, phone)).status, 200);
    await within(P.closedP);
    assert.equal(P.kicked(), false, 'no "you were signed out" for the device that chose to');
    assert.equal(L.closed, false, 'other devices stay signed in');
    assert.equal((await L.op('notif.prefs', { prefs: {} }))?.ok, true);
    L.ws.close();
  } finally { await stop(); }
});

test('"Sign out other devices" still does', async () => {
  const { base, stop } = await startApp();
  try {
    const { signIn } = await tripWithKai(base);
    const phone = await signIn(), laptop = await signIn();
    const P = device(base, phone), L = device(base, laptop);
    await Promise.all([P.ready, L.ready]);
    await post(base, '/api/logout-others', {}, phone);
    await within(L.closedP);
    assert.ok(L.kicked());
    assert.equal(P.closed, false);
    P.ws.close();
  } finally { await stop(); }
});

test('auth.alive: a session is alive until it is signed out or expires, and an open app keeps it fresh', () => {
  const dir = tmp();
  const db = openDb(dir);
  try {
    db.prepare("INSERT INTO users(name, color, pass_hash, created_at) VALUES('Kai', '#E60012', '!', ?)").run(Date.now());
    const uid = db.prepare("SELECT id FROM users WHERE name = 'Kai'").get().id;
    const auth = createAuth({ db, env: { SESSION_DAYS: '30' } });
    const req = { headers: {} };
    const hashOf = (t) => crypto.createHash('sha256').update(t).digest('hex');

    const a = hashOf(auth.create(req, uid).token), b = hashOf(auth.create(req, uid).token), c = hashOf(auth.create(req, uid).token);
    assert.equal(auth.alive(a), true);
    assert.equal(auth.alive(null), false);
    assert.equal(auth.alive('f'.repeat(64)), false, 'a session that never existed');
    auth.revoke(a);
    assert.equal(auth.alive(a), false, 'signed out');
    auth.revokeUser(uid, c);
    assert.equal(auth.alive(b), false, 'signed out by another device');
    assert.equal(auth.alive(c), true, 'the device that did it');

    // Another server process (no cache), a session idle past SESSION_DAYS: expired
    const fresh = createAuth({ db, env: { SESSION_DAYS: '30' } });
    db.prepare('UPDATE sessions SET last_seen = ? WHERE token_hash = ?').run(Date.now() - 31 * 864e5, c);
    assert.equal(fresh.alive(c), false, 'expired');

    // An open app slides the expiry, like an HTTP request does
    const d = hashOf(fresh.create(req, uid).token);
    db.prepare('UPDATE sessions SET last_seen = ? WHERE token_hash = ?').run(Date.now() - 2 * 864e5, d);
    const later = createAuth({ db, env: { SESSION_DAYS: '30' } });
    assert.equal(later.alive(d), true);
    assert.ok(Date.now() - db.prepare('SELECT last_seen FROM sessions WHERE token_hash = ?').get(d).last_seen < 60e3, 'last_seen moved to now');
  } finally { db.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});
