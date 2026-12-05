// TA-69 (GitHub #54): the expenses CSV can't carry a spreadsheet formula. A text cell that starts with
// = + - @ (or a tab or a return) gets a ' in front, so Excel, Numbers and Google Sheets show it as text.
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
const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'tabi-csv-test-'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let app, db, base, kenny, cookie;

const cookieOf = (r) => r.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
async function phone(c) {
  const ws = new WebSocket(`${base.replace('http', 'ws')}/ws`, { headers: { cookie: c, origin: base } });
  const p = { state: null, acks: new Map(), n: 0 };
  ws.on('message', (raw) => { const m = JSON.parse(raw); if (m.t === 'state') p.state = m; if (m.t === 'ack') p.acks.get(m.id)?.(m); });
  await new Promise((r, j) => { ws.once('open', r); ws.once('error', j); });
  for (let i = 0; i < 100 && !p.state; i++) await sleep(10);
  p.op = (op, data) => new Promise((r) => { const id = `x${++p.n}`; p.acks.set(id, r); ws.send(JSON.stringify({ t: 'op', id, op, data })); setTimeout(() => r(null), 400); });
  p.close = () => ws.close();
  return p;
}
before(async () => {
  db = openDb(DIR);
  app = createApp({ db, blobs: createBlobStore(DIR, null), root: ROOT, dataDir: DIR, env: { ...process.env, DEV_KEY: '' } });
  await new Promise((r) => app.server.listen(0, r));
  base = `http://127.0.0.1:${app.server.address().port}`;
  // Kenny's own name starts with = too: names are exported (who paid, and the split)
  const s = await fetch(`${base}/api/setup`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base }, body: JSON.stringify({ tripName: 'CSV', name: '=Kenny', password: 'secret123' }) });
  cookie = cookieOf(s);
  kenny = await phone(cookie);
});
after(async () => { kenny.close(); await app.close(); db.close(); fs.rmSync(DIR, { recursive: true, force: true }); });

const expense = (id, title, amount = 1500) => ({ id, kind: 'expense', title, currency: 'JPY', amount, rate: 1, paidBy: kenny.state.me.id, splitMode: 'exact', shares: [{ userId: kenny.state.me.id, amount }] });

test('TA-69: titles and names that look like formulas are exported as plain text', async () => {
  const titles = ['=HYPERLINK("https://evil.example","click")', '+1+2', '-2+3', '@SUM(A1:A2)', '  =1+1', 'Ramen', 'A = B', '2+2'];
  for (const [i, t] of titles.entries()) { const a = await kenny.op("expense.save", { expense: expense(`csv-test-${i}`, t) }); assert.equal(a?.ok, true, `${t}: ${JSON.stringify(a)}`); }
  const r = await fetch(`${base}/api/export?format=expenses`, { headers: { cookie } });
  assert.equal(r.status, 200);
  const csv = (await r.text()).replace(/^﻿/, '');
  const lines = csv.split('\n').slice(1);
  const cell = (title) => lines.find((l) => l.includes(title.replace(/"/g, '""')));
  // Each formula-looking title starts with a ' inside its quotes, its quotes doubled as before
  assert.match(cell('=HYPERLINK'), /,"'=HYPERLINK\(""https:\/\/evil\.example"",""click""\)",/);
  assert.match(cell('+1+2'), /,"'\+1\+2",/);
  assert.match(cell('-2+3'), /,"'-2\+3",/);
  assert.match(cell('@SUM'), /,"'@SUM\(A1:A2\)",/);
  assert.match(cell('=1+1'), /,"'=1\+1",/, 'spaces in front are trimmed when it’s saved, and then it’s guarded too');
  // Ordinary text is untouched, even with an = or + further in
  assert.match(cell('Ramen'), /,"Ramen",/);
  assert.match(cell('A = B'), /,"A = B",/);
  assert.match(cell('2+2'), /,"2\+2",/);
  // The names: who paid and the split
  for (const l of lines) assert.match(l, /,"'=Kenny","'=Kenny:1500",/, l);
  // Amounts are still plain numbers
  assert.ok(lines.every((l) => /,expense,1500,JPY,1,/.test(l)));
  // No cell anywhere starts with a formula character outside the quoted, guarded ones
  for (const l of lines) for (const c of l.match(/(?:^|,)("(?:[^"]|"")*"|[^,]*)/g).map((x) => x.replace(/^,/, ''))) {
    const v = c.startsWith('"') ? c.slice(1, -1).replace(/""/g, '"') : c;
    assert.ok(!/^[=+@\t\r]/.test(v) && !/^-[^0-9]/.test(v), `cell ${JSON.stringify(v)} could run as a formula`);
  }
});
