// TA-41: a person's colour goes into style attributes on every phone, so only #rrggbb is ever stored or drawn.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';
import { COLORS, isColor, paletteColor } from '../server/colors.js';

// ui.js listens for Escape on the document when it loads; that's all it needs here.
globalThis.document ??= { addEventListener() {} };
const { cssColor, avatar } = await import('../public/js/ui.js');
const { meMarkerHtml } = await import('../public/js/memarker.js');

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// What someone tried in the smoke test: their map bubble covered everyone's screen
const BAD = '#e60012;position:fixed;inset:0;width:100vw;height:100vh;z-index:2147483647;background-image:url(http://evil.example/x.png)';

test('only #rrggbb counts as a colour', () => {
  for (const c of ['#E60012', '#00a672', '#9CAEB7']) assert.equal(isColor(c), true, c);
  for (const c of [BAD, 'red', '#fff', '#12345g', '#1234567', ' #E60012', '#E60012 ', 'var(--accent)', '', null, undefined, 42, ['#E60012']]) {
    assert.equal(isColor(c), false, String(c));
  }
  assert.ok(COLORS.every(isColor), 'the palette itself is valid');
  assert.ok(COLORS.includes(paletteColor(7)) && paletteColor(7) === paletteColor(7), 'a steady palette colour per person');
});

test('the app never puts anything but #rrggbb into a style attribute', () => {
  assert.equal(cssColor('#00A672'), '#00A672');
  assert.equal(cssColor(BAD), 'var(--ink-3)');
  assert.equal(cssColor(BAD, '#1A73E8'), '#1A73E8');
  assert.equal(cssColor(undefined, 'var(--ink-2)'), 'var(--ink-2)');
  const a = avatar({ name: 'Mallory', color: BAD });
  assert.doesNotMatch(a, /position|z-index|url\(|evil/, 'an avatar with a bad colour gets the plain fallback');
  assert.match(a, /style="background:var\(--ink-3\)"/);
  assert.match(avatar({ name: 'Mia', color: '#00A672' }), /style="background:#00A672"/, 'good colours are unchanged');
  const me = meMarkerHtml({ name: 'Mallory', color: BAD });
  assert.doesNotMatch(me, /position|z-index|url\(|evil/, 'your own map bubble too');
  assert.match(me, /background:#1A73E8/);
});

// ---------- the server ----------
const { openDb } = await import('../server/db.js');
const { createBlobStore } = await import('../server/blobs.js');
const { createApp } = await import('../server/app.js');

async function startApp(dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tabi-colors-test-'))) {
  const db = openDb(dir);
  const app = createApp({ db, blobs: createBlobStore(dir, null), root: ROOT, dataDir: dir, env: { ...process.env } });
  await new Promise((r) => app.server.listen(0, r));
  const base = `http://127.0.0.1:${app.server.address().port}`;
  const stop = async () => { await app.close(); db.close(); fs.rmSync(dir, { recursive: true, force: true }); };
  return { base, db, stop };
}
const cookieOf = (res) => res.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
const post = (base, p, body) => fetch(`${base}${p}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
const colorOf = (db, name) => db.prepare('SELECT color FROM users WHERE name = ?').get(name).color;

function opOnce(base, cookie, op, data) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`${base.replace('http', 'ws')}/ws`, { headers: { cookie } });
    ws.on('message', (raw) => {
      const m = JSON.parse(raw);
      if (m.t === 'state') ws.send(JSON.stringify({ t: 'op', id: 'c1', op, data }));
      if (m.t === 'ack') { ws.close(); resolve(m); }
    });
    ws.on('error', reject);
  });
}

test('signing up with a "colour" that is really CSS gets a palette colour instead', async () => {
  const { base, db, stop } = await startApp();
  try {
    const setup = await post(base, '/api/setup', { tripName: 'Japan', name: 'Kai', password: 'secret123', color: BAD });
    assert.equal(setup.status, 200);
    assert.equal(colorOf(db, 'Kai'), COLORS[0], 'the trip maker');
    const code = JSON.parse(db.prepare("SELECT value FROM settings WHERE key = 'trip'").get().value).joinCode;

    const mal = await post(base, '/api/join', { code, name: 'Mallory', password: 'secret123', color: BAD });
    assert.equal(mal.status, 200, 'joining still works');
    assert.ok(COLORS.includes(colorOf(db, 'Mallory')), 'someone joining');
    assert.notEqual(colorOf(db, 'Mallory'), COLORS[0], 'and it is the next unused palette colour, as before');

    const mia = await post(base, '/api/join', { code, name: 'Mia', password: 'secret123', color: '#00A672' });
    assert.equal(mia.status, 200);
    assert.equal(colorOf(db, 'Mia'), '#00A672', 'a real colour is kept');

    // Changing it later was already checked; still is
    const r = await opOnce(base, cookieOf(mia), 'user.update', { color: BAD });
    assert.equal(r.ok, true);
    assert.equal(colorOf(db, 'Mia'), '#00A672');
    await opOnce(base, cookieOf(mia), 'user.update', { color: '#E85298' });
    assert.equal(colorOf(db, 'Mia'), '#E85298');
  } finally { await stop(); }
});

test('bad colours already in the database are replaced when the server starts', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tabi-colors-migrate-'));
  try {
    let db = openDb(dir);
    const add = db.prepare('INSERT INTO users(name, color, pass_hash, created_at, removed_at) VALUES(?, ?, ?, ?, ?)');
    const mallory = Number(add.run('Mallory', BAD, '!', Date.now(), Date.now()).lastInsertRowid); // removed, still listed in Settings
    const mia = Number(add.run('Mia', '#00A672', '!', Date.now(), null).lastInsertRowid);
    const blank = Number(add.run('Blank', '', '!', Date.now(), null).lastInsertRowid);
    db.prepare('INSERT INTO subgroups(id, name, color, created_at) VALUES(?, ?, ?, ?)').run('g_bad_colour', 'Ramen', 'red;position:fixed', Date.now());
    db.close();

    db = openDb(dir); // what an update does: the new server opens the old database
    const color = (id) => db.prepare('SELECT color FROM users WHERE id = ?').get(id).color;
    assert.equal(color(mallory), paletteColor(mallory), 'a former member with a CSS "colour" is fixed too');
    assert.equal(color(blank), paletteColor(blank));
    assert.equal(color(mia), '#00A672', 'good colours are left alone');
    assert.ok(isColor(db.prepare("SELECT color FROM subgroups WHERE id = 'g_bad_colour'").get().color), 'and subgroups');
    db.close();

    db = openDb(dir);
    assert.equal(db.prepare('SELECT color FROM users WHERE id = ?').get(mallory).color, paletteColor(mallory), 'running it again changes nothing');
    db.close();
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
