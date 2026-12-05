// TA-71 (GitHub #57): receipt uploads. A receipt has to really be the image it says it is, is served
// with nosniff like every other image, and one never put on an expense is deleted after a few days
// (with only so many waiting at once), so nobody can fill the storage with them.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const { openDb } = await import('../server/db.js');
const { createBlobStore } = await import('../server/blobs.js');
const { createApp } = await import('../server/app.js');
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'tabi-receipts-test-'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let app, db, base, cookie, blobs, me;

const cookieOf = (r) => r.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
// A real 1×1 PNG
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const upload = (body, type) => fetch(`${base}/api/attachments?w=999&h=999`, { method: 'POST', headers: { cookie, Origin: base, 'Content-Type': type }, body });
before(async () => {
  db = openDb(DIR);
  blobs = createBlobStore(DIR, null);
  app = createApp({ db, blobs, root: ROOT, dataDir: DIR, env: { ...process.env, DEV_KEY: '' } });
  await new Promise((r) => app.server.listen(0, r));
  base = `http://127.0.0.1:${app.server.address().port}`;
  const s = await fetch(`${base}/api/setup`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base }, body: JSON.stringify({ tripName: 'Receipts', name: 'Kenny', password: 'secret123' }) });
  cookie = cookieOf(s);
  me = db.prepare("SELECT id FROM users WHERE name = 'Kenny'").get().id;
});
after(async () => { await app.close(); db.close(); fs.rmSync(DIR, { recursive: true, force: true }); });

test('TA-71: only real images are accepted, and they’re served with nosniff', async () => {
  // A web page sent as a PNG, and a PNG sent as a JPEG: refused, nothing stored
  const html = await upload('<html><script>alert(1)</script></html>', 'image/png');
  assert.equal(html.status, 400);
  const wrong = await upload(PNG, 'image/jpeg');
  assert.equal(wrong.status, 400, 'a PNG isn’t a JPEG');
  assert.equal(db.prepare('SELECT COUNT(*) n FROM attachments').get().n, 0);
  // A real PNG: stored, with its own size (not what the phone said), and served with nosniff
  const ok = await upload(PNG, 'image/png');
  assert.equal(ok.status, 200);
  const { id } = await ok.json();
  assert.deepEqual({ ...db.prepare('SELECT width, height FROM attachments WHERE id = ?').get(id) }, { width: 1, height: 1 });
  const got = await fetch(`${base}/api/attachments/${id}`, { headers: { cookie } });
  assert.equal(got.status, 200);
  assert.equal(got.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(got.headers.get('content-type'), 'image/png');
  db.prepare('DELETE FROM attachments').run();
});

test('TA-71: receipts never put on an expense are deleted after a few days; ones on an expense stay', async () => {
  const day = 24 * 3600e3, ids = [];
  for (let i = 0; i < 3; i++) { const r = await upload(Buffer.concat([PNG, Buffer.from(`receipt ${i}`)]), 'image/png'); ids.push((await r.json()).id); } // each its own file
  const [old, onExpense, recent] = ids;
  const keyOf = (id) => db.prepare('SELECT blob_key FROM attachments WHERE id = ?').get(id)?.blob_key;
  const oldKey = keyOf(old);
  // Two of them are a week old; one of those is on an expense
  db.prepare('UPDATE attachments SET created_at = ? WHERE id IN (?, ?)').run(Date.now() - 7 * day, old, onExpense);
  db.prepare("UPDATE attachments SET expense_id = 'exp-receipt-1' WHERE id = ?").run(onExpense);
  assert.equal(app.dropOrphanReceipts(), 1, 'one receipt dropped');
  await sleep(100);
  assert.equal(keyOf(old), undefined, 'the old one that was never used is gone');
  assert.equal(await blobs.get(oldKey), null, 'and so is its file');
  assert.ok(keyOf(onExpense) && keyOf(recent), 'the one on an expense, and the one just uploaded, stay');
  db.prepare('DELETE FROM attachments').run();
});

test('TA-71: only so many receipts can wait to go on an expense at once', async () => {
  const add = db.prepare("INSERT INTO attachments(id, expense_id, blob_key, mime, bytes, created_by, created_at) VALUES(?, NULL, 'x', 'image/png', 1, ?, ?)");
  for (let i = 0; i < 30; i++) add.run(`a-waiting-${i}`, me, Date.now());
  const r = await upload(PNG, 'image/png');
  assert.equal(r.status, 429);
  assert.match((await r.json()).error, /aren’t on an expense yet/);
  // Once some are on an expense, uploading works again
  db.prepare("UPDATE attachments SET expense_id = 'exp-receipt-2' WHERE id = 'a-waiting-0'").run();
  assert.equal((await upload(PNG, 'image/png')).status, 200);
});
