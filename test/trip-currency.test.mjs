// TA-76: changing the trip currency once there are expenses.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';
import { rateAfterSwitch, rateFromBase } from '../server/money.js';

const { openDb } = await import('../server/db.js');
const { createBlobStore } = await import('../server/blobs.js');
const { createApp } = await import('../server/app.js');
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'tabi-currency-test-'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const cookieOf = (r) => r.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
let app, db, base, kenny, sam, n = 0;

async function phone(cookie) {
  const ws = new WebSocket(`${base.replace('http', 'ws')}/ws`, { headers: { cookie, origin: base } });
  const p = { msgs: [], state: null, acks: new Map(), n: 0 };
  ws.on('message', (raw) => { const m = JSON.parse(raw); p.msgs.push(m); if (m.t === 'state') p.state = m; if (m.t === 'ack') p.acks.get(m.id)?.(m); });
  await new Promise((r, j) => { ws.once('open', r); ws.once('error', j); });
  for (let i = 0; i < 200 && !p.state; i++) await sleep(10);
  p.op = (op, data) => new Promise((r) => { const id = `x${++p.n}`; p.acks.set(id, r); ws.send(JSON.stringify({ t: 'op', id, op, data })); });
  p.close = () => ws.close();
  return p;
}
const join = (body, ip) => fetch(`${base}/api/${body.code ? 'join' : 'setup'}`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base, 'CF-Connecting-IP': ip }, body: JSON.stringify(body) });
before(async () => {
  db = openDb(DIR);
  app = createApp({ db, blobs: createBlobStore(DIR, null), root: ROOT, dataDir: DIR, env: { ...process.env, DEV_KEY: '' } });
  await new Promise((r) => app.server.listen(0, r));
  base = `http://127.0.0.1:${app.server.address().port}`;
  kenny = await phone(cookieOf(await join({ tripName: 'Money', name: 'Kenny', password: 'secret123' }, '10.1.1.1')));
  sam = await phone(cookieOf(await join({ code: kenny.state.trip.joinCode, name: 'Sam', password: 'secret123' }, '10.1.1.2')));
});
after(async () => { kenny.close(); sam.close(); await app.close(); db.close(); fs.rmSync(DIR, { recursive: true, force: true }); });

const add = (p, currency, amount, rate, extra = {}) => {
  const id = `expense-${++n}`, me = p.state.me.id;
  return p.op('expense.save', { expense: { id, currency, amount, rate, title: id, paidBy: me, shares: [{ userId: me, amount }], ...extra } }).then((r) => { assert.ok(r.ok, r.error); return id; });
};
const rateOf = (id) => db.prepare('SELECT rate FROM expenses WHERE id = ?').get(id).rate;
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} is not ${b}`);
const change = (p, currency, currencyRate, extra = {}) => p.op('trip.update', { currency, currencyRate, ...extra });

test('TA-76: every expense is converted, keeping what was paid, and changing back restores the exact rates', async () => {
  const yen = await add(kenny, 'JPY', 1500, 1), usd = await add(kenny, 'USD', 1000, 150), eur = await add(kenny, 'EUR', 1000, 160);
  const mine = await add(sam, 'JPY', 900, 1, { visibility: 'private' }), gone = await add(kenny, 'JPY', 10, 1);
  await kenny.op('expense.delete', { id: gone });
  assert.equal((await change(sam, 'USD', 1 / 155)).ok, false, 'admins only');
  assert.match((await change(kenny, 'USD')).error, /exchange rate/i);
  assert.match((await change(kenny, 'USD', 1 / 155, { currencyFrom: 'EUR' })).error, /just changed/);
  assert.equal(rateOf(yen), 1, 'nothing changed by those');
  kenny.msgs.length = sam.msgs.length = 0;
  assert.ok((await change(kenny, 'USD', 1 / 155, { currencyFrom: 'JPY' })).ok);
  near(rateOf(yen), 1 / 155); assert.equal(rateOf(usd), 1); near(rateOf(eur), 160 / 155); near(rateOf(mine), 1 / 155); near(rateOf(gone), 1 / 155);
  assert.deepEqual({ ...db.prepare('SELECT amount, currency FROM expenses WHERE id = ?').get(yen) }, { amount: 1500, currency: 'JPY' });
  await sleep(50);
  assert.equal(sam.msgs.find((m) => m.t === 'trip').trip.currency, 'USD');
  assert.ok(sam.msgs.some((m) => m.t === 'expense' && m.expense.id === mine));
  assert.ok(!kenny.msgs.some((m) => m.t === 'expense' && m.expense.id === mine), 'Sam’s private expense stays private');
  const later = await add(kenny, 'JPY', 500, 1 / 150);
  assert.ok((await change(kenny, 'JPY', 156)).ok);
  assert.equal(rateOf(usd), 150); assert.equal(rateOf(eur), 160); assert.equal(rateOf(yen), 1); assert.equal(rateOf(later), 1);
});

test('TA-76: an expense saved offline before the change is converted when it arrives', async () => {
  assert.ok((await change(kenny, 'USD', 1 / 155)).ok);
  near(rateOf(await add(sam, 'JPY', 3000, 1, { base: 'JPY' })), 1 / 155);
  near(rateOf(await add(sam, 'EUR', 3000, 160, { base: 'JPY' })), 160 / 155);
  assert.equal(rateOf(await add(sam, 'USD', 3000, 150, { base: 'JPY' })), 1);
  near(rateOf(await add(sam, 'JPY', 3000, 1 / 150, { base: 'USD' })), 1 / 150);
  const me = sam.state.me.id;
  assert.equal((await sam.op('expense.save', { expense: { id: 'expense-odd', currency: 'JPY', amount: 5, rate: 1, base: 'GBP', paidBy: me, shares: [{ userId: me, amount: 5 }] } })).ok, false, 'never a trip currency: not guessed');
});

test('TA-76: rates across several changes', () => {
  const log = [{ from: 'JPY', to: 'USD', rate: 0.01 }, { from: 'USD', to: 'EUR', rate: 0.9 }];
  near(rateFromBase({ currency: 'JPY', rate: 1 }, 'JPY', 'EUR', log), 0.009);
  near(rateFromBase({ currency: 'JPY', rate: 0.01 }, 'USD', 'EUR', log), 0.009);
  assert.equal(rateFromBase({ currency: 'JPY', rate: 7 }, undefined, 'EUR', log), 7, 'an older app says nothing: taken as it is');
  const last = { from: 'JPY', to: 'USD', at: 100, rates: { a: 150 } };
  const back = (updatedAt) => rateAfterSwitch({ id: 'a', currency: 'GBP', rate: 2, updatedAt }, { from: 'USD', to: 'JPY', rate: 160, last });
  assert.equal(back(50), 150); assert.equal(back(200), 320, 'edited since: its new rate counts');
});
