// Pool on screen (TA-30, TA-31, TA-32; GamePigeon controls 1.8.22), with a stand-in page: a watcher sees
// the table as it stands; sliding on the table swings the cue and never shoots; a tap points it; a second
// finger cancels; the fine-aim wheel turns slowly; only pulling the cue stick down and letting go shoots
// (sliding back up or a cancelled touch doesn't); spin goes with the shot on games that have it; the cue
// ball can be put down when it's in hand; shots play back with the balls turning; and a replay that ends
// differently from the server's gives way to it and is reported.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as P from '../public/js/games/pool.js';
import { SEED, SHOTS, shotOf } from '../public/js/games/pool-shots.js';
import * as V2 from '../public/js/games/pool-shots2.js';

// ---------- a stand-in page ----------
let frames = [];
const media = { reduce: false };
Object.assign(globalThis, {
  window: globalThis,
  innerWidth: 390, innerHeight: 844, devicePixelRatio: 2,
  matchMedia: (q) => ({ matches: q.includes('reduced-motion') ? media.reduce : false, addEventListener() {} }),
  ResizeObserver: class { observe() {} disconnect() {} },
  requestAnimationFrame: (f) => { frames.push(f); return frames.length; },
  cancelAnimationFrame: () => {},
  addEventListener() {}, removeEventListener() {},
});
const ctx = new Proxy({}, { get: (t, k) => (k in t ? t[k] : () => ({ addColorStop() {} })), set: (t, k, v) => { t[k] = v; return true; } });
function el(extra = {}) {
  const on = {}, attrs = {}, classes = new Set();
  return {
    hidden: false, disabled: false, textContent: '', value: '', style: {}, dataset: {}, width: 0, height: 0, clientWidth: 0, ...extra,
    attrs, classes,
    classList: { toggle: (c, on2) => { if (on2 ?? !classes.has(c)) classes.add(c); else classes.delete(c); }, contains: (c) => classes.has(c) },
    setAttribute(k, v) { attrs[k] = String(v); }, getAttribute: (k) => attrs[k],
    addEventListener(type, f) { (on[type] ||= []).push(f); },
    removeEventListener() {},
    fire(type, e = {}) { const ev = { type, button: 0, detail: 1, target: this, preventDefault() {}, stopPropagation() {}, ...e }; for (const f of on[type] || []) f(ev); return ev; },
    getContext: () => ctx, getBoundingClientRect: () => ({ left: 0, top: 0, width: 0, height: 0, ...(extra.rect || {}) }), setPointerCapture() {}, focus() {},
  };
}
globalThis.document = { createElement: () => el() };
const { createPoolView, lastShotText, miniTable } = await import('../public/js/poolview.js');

const STICK_H = 400; // the stick's height on screen; a pull of 0.78 of it is full power
function page(width = 354) {
  const parts = {
    canvas: el(), '.pool-stage': el({ clientWidth: width }), '.pool-caption': el(), '.pool-controls': el(), '[data-hint]': el(), '[data-skip]': el(),
    '[data-stick]': el({ rect: { width: 40, height: STICK_H } }), '[data-stick-fill]': el(), '[data-stick-cue]': el(), '[data-stick-n]': el(),
    '[data-wheel]': el(), '[data-wheel-ridges]': el(),
    '[data-spin]': el(), '[data-spin-mini]': el(), '[data-spin-panel]': el({ hidden: true }), '[data-spin-ball]': el({ rect: { left: 100, top: 100, width: 200, height: 200 } }),
    '[data-spin-dot]': el(), '[data-spin-help]': el(), '[data-spin-reset]': el(), '[data-spin-done]': el(),
  };
  return { parts, root: { clientWidth: width, set innerHTML(_) {}, querySelector: (q) => parts[q] } };
}
function view(opts = {}) {
  const pg = page(opts.width);
  const shots = [], mismatches = [];
  const v = createPoolView(pg.root, { onShoot: (s) => shots.push(s), onMismatch: (m) => mismatches.push(m), name: (p) => (p === 1 ? 'You' : 'Sam'), mine: (p) => p === 1 });
  const stick = pg.parts['[data-stick]'];
  // Pull the stick down by this much power and let go (how the player shoots)
  const pull = (p, { cancel = false, id = 9 } = {}) => {
    stick.fire('pointerdown', { pointerId: id, clientY: 50 });
    stick.fire('pointermove', { pointerId: id, clientY: 50 + (p / 100) * STICK_H * 0.78 });
    stick.fire(cancel ? 'pointercancel' : 'pointerup', { pointerId: id, clientY: 50 + (p / 100) * STICK_H * 0.78 });
  };
  return { v, ...pg.parts, stick, pull, shots, mismatches };
}
// Screen point for a spot on the table (in radii), for the layout the view chose
function screen(v, x, y) {
  const { k, vertical } = v.layout, M = 3, TL = 56;
  return vertical ? { clientX: (y + M) * k, clientY: (TL + M - x) * k } : { clientX: (x + M) * k, clientY: (y + M) * k };
}
const playAll = () => { while (frames.length) { const f = frames.shift(); f(performance.now() + 1e7); } };
// A game record as the server sends it, after these shots from a recorded game (version 1, or 2 with spin)
function gameAfter(n, extra = {}, rec = null) {
  const R = rec || { SEED, SHOTS, shotOf, VERSION: 1 };
  let s = P.newGame(R.SEED, R.VERSION);
  const moves = [];
  for (const row of R.SHOTS.slice(0, n)) { const shot = R.shotOf(row); s = P.play(s, shot); moves.push({ by: s.last.by, m: P.stored(shot, s), at: 0 }); }
  return { id: R.SEED, kind: 'pool', status: 'active', players: [1, 2], first: 1, moves, ...(R.VERSION === 2 ? { rules: 2 } : {}), ...extra };
}
const angleDiff = (a, b) => Math.atan2(Math.sin(a - b), Math.cos(a - b));

test('someone opening a game part way through sees the table as it stands, with no controls and the cue stick greyed', () => {
  frames = [];
  const t = view();
  const g = gameAfter(6);
  t.v.update(g, { me: 0, myTurn: false });
  assert.equal(t.v.state.h, g.moves[5].m.r.h);
  assert.equal(t['.pool-controls'].hidden, true);
  assert.ok(t.stick.classes.has('off'));
  assert.equal(t.stick.attrs['aria-disabled'], 'true');
  assert.equal(frames.length, 0, 'no playback of shots already taken');
  t.pull(80);
  assert.equal(t.shots.length, 0, 'a watcher’s pull does nothing');
  assert.equal(t.v.busy, false);
});

test('upright on a phone the table runs down the screen; on a wide screen it runs across; the stick is as tall as the table', () => {
  const tall = view({ width: 354 });
  tall.v.update(gameAfter(0), { me: 0 });
  assert.equal(tall.v.layout.vertical, true);
  assert.ok(tall.canvas.style.width.endsWith('px'));
  assert.equal(tall.stick.style.height, tall.canvas.style.height);
  const wide = view({ width: 820 });
  wide.v.update(gameAfter(0), { me: 0 });
  assert.equal(wide.v.layout.vertical, false);
});

for (const width of [354, 820]) {
  test(`sliding swings the cue round the ball and never shoots; a tap points; two fingers cancel; the wheel fine-tunes; pulling the stick shoots (${width}px)`, () => {
    frames = [];
    const t = view({ width });
    const g = gameAfter(1); // after the break
    let s = g.moves[0].m.r;
    const me = s.next;
    t.v.update({ ...g, first: me === 1 ? 1 : 2 }, { me, myTurn: true });
    s = t.v.state;
    if (s.hand) return; // a foul on the recorded break: covered by the next test
    assert.equal(t['.pool-controls'].hidden, false);
    assert.equal(t.stick.classes.has('off'), false);
    const cue = [s.b[0] / P.R, s.b[1] / P.R];
    // Slide a finger a quarter turn round the cue ball, 9 radii out: the cue turns a quarter turn with it
    const a0 = t.v.aim, r = 9;
    const p = (a) => screen(t.v, cue[0] + Math.cos(a) * r, cue[1] + Math.sin(a) * r);
    t.canvas.fire('pointerdown', { pointerId: 1, ...p(0.3) });
    for (let a = 0.3; a <= 0.3 + Math.PI / 2 + 1e-9; a += Math.PI / 16) t.canvas.fire('pointermove', { pointerId: 1, ...p(a) });
    t.canvas.fire('pointerup', { pointerId: 1, ...p(0.3 + Math.PI / 2) });
    assert.equal(t.shots.length, 0, 'sliding doesn’t shoot');
    assert.ok(Math.abs(angleDiff(t.v.aim, a0 + Math.PI / 2)) < 0.01, `turned with the finger: ${(angleDiff(t.v.aim, a0) * 180 / Math.PI).toFixed(1)}°`);
    // A quick tap points the cue at the spot
    const spot = [cue[0] + 10, cue[1] + 4];
    t.canvas.fire('pointerdown', { pointerId: 2, ...screen(t.v, ...spot) });
    t.canvas.fire('pointerup', { pointerId: 2, ...screen(t.v, ...spot) });
    assert.ok(Math.abs(angleDiff(t.v.aim, Math.atan2(4, 10))) < 0.02, 'a tap aims at the spot');
    // A pinch: the aim goes back to where it was
    const before = t.v.aim;
    t.canvas.fire('pointerdown', { pointerId: 3, ...screen(t.v, cue[0] - 5, cue[1] + 5) });
    t.canvas.fire('pointermove', { pointerId: 3, ...screen(t.v, cue[0] - 6, cue[1] - 5) });
    t.canvas.fire('pointerdown', { pointerId: 4, ...screen(t.v, cue[0] + 5, cue[1] + 5) });
    t.canvas.fire('pointermove', { pointerId: 3, ...screen(t.v, cue[0] - 9, cue[1] - 9) });
    t.canvas.fire('pointerup', { pointerId: 3 }); t.canvas.fire('pointerup', { pointerId: 4 });
    assert.equal(t.v.aim, before, 'two fingers don’t change the aim');
    // The wheel: 60 pixels sideways is two degrees
    t['[data-wheel]'].fire('pointerdown', { pointerId: 5, clientX: 100 });
    t['[data-wheel]'].fire('pointermove', { pointerId: 5, clientX: 160 });
    t['[data-wheel]'].fire('pointerup', { pointerId: 5, clientX: 160 });
    assert.ok(Math.abs(angleDiff(t.v.aim, before) - (2 * Math.PI) / 180) < 1e-9, 'two degrees');
    assert.equal(t.shots.length, 0);
    // Pulling only a little, sliding back up, or a cancelled touch: no shot
    t.pull(1);
    assert.equal(t.shots.length, 0, 'barely pulled');
    assert.match(t['[data-hint]'].textContent, /further/);
    t.pull(70, { cancel: true });
    assert.equal(t.shots.length, 0, 'the system took the touch');
    t.stick.fire('pointerdown', { pointerId: 6, clientY: 50 });
    t.stick.fire('pointermove', { pointerId: 6, clientY: 250 });
    t.canvas.fire('pointerdown', { pointerId: 7, ...screen(t.v, cue[0] + 5, cue[1]) }); // a second finger on the table
    t.stick.fire('pointerup', { pointerId: 6, clientY: 250 });
    t.canvas.fire('pointerup', { pointerId: 7 });
    assert.equal(t.shots.length, 0, 'a second finger cancels the pull');
    // A real pull: the power is how far it went
    t.pull(72);
    assert.equal(t.shots.length, 1, 'letting go shoots, once');
    const shot = t.shots[0];
    assert.equal(shot.p, 72);
    assert.ok(P.parse(shot), 'a shot the server accepts');
    assert.equal(shot.c, undefined);
    assert.equal(shot.s, undefined, 'a game from before spin sends none');
    assert.ok(Math.abs(Math.atan2(shot.y, shot.x) - t.v.aim) < 1e-4);
    assert.equal(t.v.busy, true, 'it plays back straight away');
    t.pull(50);
    assert.equal(t.shots.length, 1, 'no second shot while the first is going');
  });
}

test('ball in hand: drag the cue ball to put it down; a bad spot stops the stick shooting', () => {
  frames = [];
  const t = view();
  const s0 = P.newGame(SEED); // the break: behind the line
  t.v.update(gameAfter(0), { me: 1, myTurn: true });
  assert.equal(t.v.state.hand, 2);
  assert.equal(t.stick.classes.has('blocked'), false, 'it starts somewhere allowed');
  assert.match(t['[data-hint]'].textContent, /behind the line/);
  const cueX = P.HEAD_X / P.R, cueY = 14;
  // Drag it past the head string: it stops at the line
  t.canvas.fire('pointerdown', { pointerId: 1, ...screen(t.v, cueX, cueY) });
  t.canvas.fire('pointermove', { pointerId: 1, ...screen(t.v, 30, 20) });
  t.canvas.fire('pointerup', { pointerId: 1, ...screen(t.v, 30, 20) });
  t.pull(100);
  assert.equal(t.shots.length, 1);
  const shot = t.shots[0];
  assert.deepEqual(shot.c, [P.HEAD_X, 20 * P.R], 'moved, and kept behind the line');
  assert.equal(P.illegal(s0, shot), '');
  // A ball in hand after a foul: dropped on a ball, the stick won't shoot
  const u = view();
  const s = { ...P.newGame(5), hand: 1, shots: 4 };
  s.b = s.b.slice(); s.b[0] = -1; s.b[1] = -1;
  const g = { id: 5, kind: 'pool', status: 'active', players: [1, 2], first: 1, moves: [{ by: 2, m: P.stored({ x: 1, y: 0, p: 5 }, s), at: 0 }] };
  u.v.update(g, { me: 1, myTurn: true });
  const ball = [s.b[2] / P.R, s.b[3] / P.R];
  assert.deepEqual(u.v.place, [P.HEAD_X, P.W / 2], 'it starts on a free spot');
  u.canvas.fire('pointerdown', { pointerId: 1, ...screen(u.v, P.HEAD_X / P.R, 14) });
  u.canvas.fire('pointermove', { pointerId: 1, ...screen(u.v, ball[0] + 0.3, ball[1]) });
  u.canvas.fire('pointerup', { pointerId: 1, ...screen(u.v, ball[0] + 0.3, ball[1]) });
  assert.ok(u.stick.classes.has('blocked'), 'the stick shows it can’t shoot from there');
  assert.match(u['[data-hint]'].textContent, /can’t go there/);
  u.pull(60);
  assert.equal(u.shots.length, 0);
});

test('spin: set on the cue ball under the table, sent with the shot, and back to the middle for the next turn', () => {
  frames = [];
  const t = view();
  const g = gameAfter(0, {}, V2);
  t.v.update(g, { me: 1, myTurn: true });
  assert.equal(t['[data-spin]'].hidden, false, 'a game with spin shows the spin ball');
  t['[data-spin]'].fire('click');
  assert.equal(t['[data-spin-panel]'].hidden, false);
  // Drag the dot low and a little right on the big cue ball (centre 200, 200; reach 76 pixels)
  const ball = t['[data-spin-ball]'];
  ball.fire('pointerdown', { pointerId: 1, clientX: 200, clientY: 200 });
  ball.fire('pointermove', { pointerId: 1, clientX: 215, clientY: 260 });
  ball.fire('pointerup', { pointerId: 1 });
  const [side, top] = t.v.spin;
  assert.ok(top < -60 && side > 10 && side < 30, `low and a little right: ${t.v.spin}`);
  assert.match(t['[data-spin-help]'].textContent, /Draw/);
  // Off the edge: kept on the ball
  ball.fire('pointerdown', { pointerId: 2, clientX: 200, clientY: 400 });
  ball.fire('pointerup', { pointerId: 2 });
  assert.ok(Math.hypot(...t.v.spin) <= P.SPIN_MAX);
  ball.fire('pointerdown', { pointerId: 3, clientX: 215, clientY: 260 }); ball.fire('pointerup', { pointerId: 3 });
  t['[data-spin-done]'].fire('click');
  assert.equal(t['[data-spin-panel]'].hidden, true);
  t.pull(100);
  assert.equal(t.shots.length, 1);
  assert.deepEqual(t.shots[0].s, t.v.spin.length ? [side, top] : null, 'the spin goes with the shot');
  assert.ok(P.parse(t.shots[0]));
  // The server keeps it; the next turn starts from the middle
  const after = P.play(P.newGame(V2.SEED, 2), P.parse(t.shots[0]));
  t.v.update({ ...g, moves: [{ by: 1, m: P.stored(t.shots[0], after), at: 0 }] }, { me: 1, myTurn: after.next === 1 });
  playAll();
  t.v.update({ ...g, moves: [{ by: 1, m: P.stored(t.shots[0], after), at: 0 }] }, { me: 1, myTurn: true });
  assert.deepEqual(t.v.spin, [0, 0], 'middle again for the next shot');
  // Keyboard: arrows move the dot
  t['[data-spin]'].fire('click');
  ball.fire('keydown', { key: 'ArrowUp' }); ball.fire('keydown', { key: 'ArrowUp' });
  assert.deepEqual(t.v.spin, [0, 40]);
  assert.match(t['[data-spin-help]'].textContent, /Follow/);
  // A game from before spin: no spin ball
  const old = view();
  old.v.update(gameAfter(0), { me: 1, myTurn: true });
  assert.equal(old['[data-spin]'].hidden, true);
});

test('balls turn as they roll during playback', () => {
  frames = [];
  const t = view();
  t.v.update(gameAfter(0, {}, V2), { me: 0, myTurn: false });
  const before = t.v.turns;
  t.v.update(gameAfter(1, {}, V2), { me: 0, myTurn: false });
  playAll();
  const after = t.v.turns;
  const turned = after.filter((m, n) => m.some((x, i) => Math.abs(x - before[n][i]) > 1e-6)).length;
  assert.ok(turned >= 10, `most balls turned on the break (${turned})`);
  assert.ok(after.every((m) => Math.abs(m[0] * m[0] + m[3] * m[3] + m[6] * m[6] - 1) < 1e-6), 'still proper turns');
});

test('my shot plays back at once; the server’s result agreeing changes nothing, and one that differs wins and is reported', () => {
  for (const tamper of [false, true]) {
    frames = [];
    const t = view();
    const g = gameAfter(0);
    t.v.update(g, { me: 1, myTurn: true });
    t.pull(50);
    const shot = t.shots[0];
    assert.ok(frames.length, 'playing back');
    const mine = P.play(P.newGame(SEED), shot);
    // the outbox marks it sending, then the server stores it
    t.v.update({ ...g, pending: { m: shot, by: 1, clientId: 'x' } }, { me: 1, myTurn: false });
    assert.equal(t.v.busy, true);
    const r = tamper ? { ...mine, h: 'ffffffff' } : mine;
    t.v.update({ ...g, moves: [{ by: 1, m: P.stored(shot, r), at: 0 }] }, { me: 1, myTurn: mine.next === 1 && !tamper });
    playAll();
    assert.equal(t.v.state.h, r.h);
    assert.deepEqual(t.mismatches, tamper ? [{ game: SEED, shot: 1, phone: mine.h, server: 'ffffffff' }] : []);
    assert.equal(t.v.busy, false);
  }
});

test('a refused shot puts the table back as the server has it', () => {
  frames = [];
  const t = view();
  const g = gameAfter(0);
  t.v.update(g, { me: 1, myTurn: true });
  t.pull(50);
  t.v.update(g, { me: 1, myTurn: true }); // the reply: refused, nothing stored
  playAll();
  assert.equal(t.v.state.h, P.newGame(SEED).h);
  assert.equal(t.v.busy, false);
});

test('the other player’s shot plays back when it arrives; a replay that differs ends on the server’s table and is reported', () => {
  for (const rec of [null, V2]) for (const tamper of [false, true]) {
    frames = [];
    const t = view();
    const g = gameAfter(3, {}, rec);
    t.v.update(g, { me: 0, myTurn: false });
    const next = gameAfter(4, {}, rec);
    if (tamper) next.moves[3] = { ...next.moves[3], m: { ...next.moves[3].m, r: { ...next.moves[3].m.r, h: '0badc0de' } } };
    t.v.update(next, { me: 0, myTurn: false });
    assert.ok(frames.length, 'playing back');
    assert.equal(t['[data-skip]'].hidden, false, 'with a Skip button');
    playAll();
    assert.equal(t.v.state.h, next.moves[3].m.r.h);
    assert.equal(t.mismatches.length, tamper ? 1 : 0);
    if (tamper) assert.equal(t.mismatches[0].server, '0badc0de');
  }
});

test('on a keyboard: arrows turn the aim and set the power, Enter shoots (on the table or the stick)', () => {
  frames = [];
  const t = view();
  t.v.update(gameAfter(0), { me: 1, myTurn: true });
  const a0 = t.v.aim;
  t.canvas.fire('keydown', { key: 'ArrowRight' });
  assert.ok(t.v.aim > a0);
  t.canvas.fire('keydown', { key: 'ArrowUp' });
  assert.equal(t.v.power, 55);
  assert.equal(t.stick.attrs['aria-valuenow'], '55');
  t.stick.fire('keydown', { key: 'ArrowUp' });
  t.stick.fire('keydown', { key: 'Enter' });
  assert.equal(t.shots.length, 1); assert.equal(t.shots[0].p, 60);
});

test('what the last shot did, in words', () => {
  const name = (p) => (p === 1 ? 'You' : 'Sam'), mine = (p) => p === 1;
  const base = { v: 1, b: new Array(32).fill(-1), g: P.SOLIDS, hand: 0, shots: 6, winner: 0, why: '' };
  const say = (last, more = {}) => lastShotText({ ...base, ...more, last: { brk: false, assigned: false, first: 1, foul: '', pot: [], ...last } }, name, mine);
  assert.equal(say({ by: 2, pot: [3, 11] }, { next: 2 }), 'Sam potted the 3 and 11. Sam goes again.');
  assert.equal(say({ by: 1, pot: [4] }, { next: 1 }), 'You potted the 4. You go again.');
  assert.equal(say({ by: 2, foul: 'scratch', pot: [0] }, { next: 1, hand: 1 }), 'Sam potted the cue ball. Ball in hand for you.');
  assert.equal(say({ by: 1, foul: 'wrong', first: 9 }, { next: 2, hand: 1 }), 'You hit the 9 first. Ball in hand for Sam.');
  assert.equal(say({ by: 2, foul: 'miss', first: -1 }, { next: 1, hand: 1 }), 'Sam didn’t hit a ball. Ball in hand for you.');
  assert.equal(say({ by: 2 }, { next: 1 }), 'Your turn.');
  assert.equal(say({ by: 1, pot: [2], assigned: true }, { next: 1 }), 'You potted the 2. You have solids. You go again.');
  assert.equal(say({ by: 2, brk: true, pot: [8] }, { next: 2, g: 0 }), 'Sam broke and potted the 8. The 8 is back on its spot. Sam goes again.');
  assert.equal(lastShotText({ ...base, winner: 1, why: 'eight', last: { by: 1, pot: [8] } }, name, mine), '', 'the end is said by the game’s status');
});

test('the small table for cards and lists shows the balls on the table', () => {
  const svg = miniTable(P.newGame(3));
  assert.equal((svg.match(/<circle/g) || []).length, 16 + 6, '16 balls and 6 pockets');
  assert.match(svg, /class="pool-mini"/);
});

test('1.10: watching, the other player’s aim shows and eases towards each update; it goes with their shot or when they leave', () => {
  frames = [];
  const t = view();
  const g = gameAfter(6);
  t.v.update(g, { me: 0, myTurn: false });
  assert.equal(t.v.watching, null, 'nothing until they aim');
  t.v.remote({ n: 6, a: 0.5, p: 0, s: [0, 0], c: null });
  assert.ok(Math.abs(t.v.watching.a - 0.5) < 1e-9, 'the first update shows straight away');
  t.v.remote({ n: 6, a: 1.5, p: 40, s: [10, -20], c: null });
  frames.shift()?.(performance.now());
  const mid = t.v.watching;
  assert.ok(mid.a > 0.5 && mid.a < 1.5 && mid.p > 0 && mid.p < 40, `it eases towards the new aim (${mid.a.toFixed(2)}, ${mid.p.toFixed(1)})`);
  for (let i = 0; i < 60 && frames.length; i++) frames.shift()(performance.now());
  assert.ok(Math.abs(t.v.watching.a - 1.5) < 1e-3 && t.v.watching.p === 40, 'and gets there');
  assert.deepEqual(t.v.watching.s, [10, -20]);
  t.v.remote({ n: 5, a: 0, p: 0 });
  assert.equal(t.v.watching, null, 'an update for another shot isn’t shown');
  t.v.remote({ n: 6, a: 0.2, p: 0 });
  t.v.update(gameAfter(7), { me: 0, myTurn: false });
  assert.equal(t.v.watching, null, 'their shot came: the replay instead');
  t.v.remote({ n: 7, a: 0.2, p: 0 });
  assert.equal(t.v.watching, null, 'not while the shot is still playing back');
  playAll();
  assert.ok(t.v.watching);
  t.v.remote({ gone: true });
  assert.equal(t.v.watching, null, 'they closed the game');
});

test('1.10: my own aim goes out as it changes, and not while it’s not my turn', () => {
  frames = [];
  const pg = page();
  const sent = [];
  const v = createPoolView(pg.root, { onShoot: () => {}, onAim: (a) => sent.push(a), name: () => 'You', mine: () => true });
  v.update(gameAfter(6), { me: 0, myTurn: false });
  assert.equal(sent.length, 0);
  const g = gameAfter(6);
  const me = P.current(g.moves.map((m) => m.m), g.id, 1).next;
  v.update(g, { me, myTurn: true });
  assert.ok(sent.length >= 1 && sent.at(-1).n === 6, 'my turn: where I start aiming');
  const n0 = sent.length;
  pg.parts.canvas.fire('keydown', { key: 'ArrowRight', preventDefault() {} });
  assert.ok(sent.length > n0 && sent.at(-1).a !== sent[n0 - 1].a, 'turning the cue sends the new aim');
  const n1 = sent.length;
  v.update(g, { me, myTurn: true }); // the same again
  assert.equal(sent.length, n1, 'nothing new, nothing sent');
});
