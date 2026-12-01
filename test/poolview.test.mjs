// Pool on screen (TA-30, TA-31, TA-32), with a stand-in page: a watcher sees the table as it stands,
// dragging aims and never shoots, a second finger cancels the drag, only Shoot (or Enter) takes the shot,
// the cue ball can be put down when it's in hand, shots play back, and a replay that ends differently
// from the server's gives way to it and is reported.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as P from '../public/js/games/pool.js';
import { SEED, SHOTS, shotOf } from '../public/js/games/pool-shots.js';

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
  const on = {};
  return {
    hidden: false, disabled: false, textContent: '', value: '', style: {}, dataset: {}, width: 0, height: 0, clientWidth: 0, ...extra,
    addEventListener(type, f) { (on[type] ||= []).push(f); },
    removeEventListener() {},
    fire(type, e = {}) { const ev = { type, button: 0, detail: 1, preventDefault() {}, ...e }; for (const f of on[type] || []) f(ev); return ev; },
    getContext: () => ctx, getBoundingClientRect: () => ({ left: 0, top: 0 }), setPointerCapture() {}, focus() {},
  };
}
globalThis.document = { createElement: () => el() };
const { createPoolView, lastShotText, miniTable } = await import('../public/js/poolview.js');

function page(width = 354) {
  const parts = {
    canvas: el(), '.pool-stage': el({ clientWidth: width }), '.pool-caption': el(), '.pool-controls': el(), '[data-hint]': el(),
    '[data-skip]': el(), '[data-power]': el({ value: '50' }), '[data-power-n]': el(), '[data-shoot]': el(),
  };
  const nudges = [el({ dataset: { nudge: '-1' } }), el({ dataset: { nudge: '1' } })];
  return { parts, root: { clientWidth: width, set innerHTML(_) {}, querySelector: (q) => parts[q], querySelectorAll: () => nudges }, nudges };
}
function view(opts = {}) {
  const pg = page(opts.width);
  const shots = [], mismatches = [];
  const v = createPoolView(pg.root, { onShoot: (s) => shots.push(s), onMismatch: (m) => mismatches.push(m), name: (p) => (p === 1 ? 'You' : 'Sam'), mine: (p) => p === 1 });
  return { v, ...pg.parts, nudges: pg.nudges, shots, mismatches };
}
// Screen point for a spot on the table (in radii), for the layout the view chose
function screen(v, x, y) {
  const { k, vertical } = v.layout, M = 3, TL = 56;
  return vertical ? { clientX: (y + M) * k, clientY: (TL + M - x) * k } : { clientX: (x + M) * k, clientY: (y + M) * k };
}
const playAll = () => { while (frames.length) { const f = frames.shift(); f(performance.now() + 1e7); } };
// A game record as the server sends it, after these shots from the recorded game
function gameAfter(n, extra = {}) {
  let s = P.newGame(SEED);
  const moves = [];
  for (const row of SHOTS.slice(0, n)) { const shot = shotOf(row); s = P.play(s, shot); moves.push({ by: s.last.by, m: P.stored(shot, s), at: 0 }); }
  return { id: SEED, kind: 'pool', status: 'active', players: [1, 2], first: 1, moves, ...extra };
}

test('someone opening a game part way through sees the table as it stands, with no controls', () => {
  frames = [];
  const t = view();
  const g = gameAfter(6);
  t.v.update(g, { me: 0, myTurn: false });
  assert.equal(t.v.state.h, g.moves[5].m.r.h);
  assert.equal(t['.pool-controls'].hidden, true);
  assert.equal(frames.length, 0, 'no playback of shots already taken');
  assert.equal(t.v.busy, false);
});

test('upright on a phone the table runs down the screen; on a wide screen it runs across', () => {
  const tall = view({ width: 354 });
  tall.v.update(gameAfter(0), { me: 0 });
  assert.equal(tall.v.layout.vertical, true);
  assert.ok(tall.canvas.style.width.endsWith('px'));
  const wide = view({ width: 820 });
  wide.v.update(gameAfter(0), { me: 0 });
  assert.equal(wide.v.layout.vertical, false);
});

for (const width of [354, 820]) {
  test(`dragging aims at the finger and never shoots; a second finger cancels; Shoot takes the shot (${width}px)`, () => {
    frames = [];
    const t = view({ width });
    const g = gameAfter(1); // after the break
    let s = g.moves[0].m.r;
    const me = s.next;
    t.v.update({ ...g, first: me === 1 ? 1 : 2 }, { me, myTurn: true });
    s = t.v.state;
    if (s.hand) return; // a foul on the recorded break: covered by the next test
    assert.equal(t['.pool-controls'].hidden, false);
    const cue = [s.b[0] / P.R, s.b[1] / P.R];
    const target = [cue[0] + 10, cue[1] + 4];
    t.canvas.fire('pointerdown', { pointerId: 1, ...screen(t.v, ...target) });
    t.canvas.fire('pointermove', { pointerId: 1, ...screen(t.v, target[0] + 0.5, target[1] + 0.2) });
    t.canvas.fire('pointerup', { pointerId: 1, ...screen(t.v, target[0] + 0.5, target[1] + 0.2) });
    assert.equal(t.shots.length, 0, 'dragging doesn’t shoot');
    const want = Math.atan2(4.2, 10.5);
    assert.ok(Math.abs(t.v.aim - want) < 0.01, `aim ${t.v.aim} vs ${want}`);
    // A pinch: the aim goes back to where it was
    const before = t.v.aim;
    t.canvas.fire('pointerdown', { pointerId: 2, ...screen(t.v, cue[0] - 5, cue[1] + 5) });
    t.canvas.fire('pointermove', { pointerId: 2, ...screen(t.v, cue[0] - 6, cue[1] - 5) });
    t.canvas.fire('pointerdown', { pointerId: 3, ...screen(t.v, cue[0] + 5, cue[1] + 5) });
    t.canvas.fire('pointermove', { pointerId: 2, ...screen(t.v, cue[0] - 9, cue[1] - 9) });
    t.canvas.fire('pointerup', { pointerId: 2 }); t.canvas.fire('pointerup', { pointerId: 3 });
    assert.equal(t.v.aim, before, 'two fingers don’t change the aim');
    // Fine aim and power
    t.nudges[1].fire('pointerdown'); t.nudges[1].fire('pointerup');
    assert.ok(Math.abs(t.v.aim - before - Math.PI / 1800) < 1e-9);
    t['[data-power]'].value = '72'; t['[data-power]'].fire('input');
    assert.equal(t.shots.length, 0);
    t['[data-shoot]'].fire('click');
    assert.equal(t.shots.length, 1, 'Shoot takes one shot');
    const shot = t.shots[0];
    assert.equal(shot.p, 72);
    assert.ok(P.parse(shot), 'a shot the server accepts');
    assert.equal(shot.c, undefined);
    assert.ok(Math.abs(Math.atan2(shot.y, shot.x) - t.v.aim) < 1e-4);
    assert.equal(t.v.busy, true, 'it plays back straight away');
    t['[data-shoot]'].fire('click');
    assert.equal(t.shots.length, 1, 'no second shot while the first is going');
  });
}

test('ball in hand: drag the cue ball to put it down; a bad spot blocks Shoot', () => {
  frames = [];
  const t = view();
  const s0 = P.newGame(SEED); // the break: behind the line
  t.v.update(gameAfter(0), { me: 1, myTurn: true });
  assert.equal(t.v.state.hand, 2);
  assert.equal(t['[data-shoot]'].disabled, false, 'it starts somewhere allowed');
  assert.match(t['[data-hint]'].textContent, /behind the line/);
  const cueX = P.HEAD_X / P.R, cueY = 14;
  // Drag it past the head string: it stops at the line
  t.canvas.fire('pointerdown', { pointerId: 1, ...screen(t.v, cueX, cueY) });
  t.canvas.fire('pointermove', { pointerId: 1, ...screen(t.v, 30, 20) });
  t.canvas.fire('pointerup', { pointerId: 1, ...screen(t.v, 30, 20) });
  t['[data-shoot]'].fire('click');
  assert.equal(t.shots.length, 1);
  const shot = t.shots[0];
  assert.deepEqual(shot.c, [P.HEAD_X, 20 * P.R], 'moved, and kept behind the line');
  assert.deepEqual(shot.c, t.v.place);
  assert.equal(P.illegal(s0, shot), '');
  // A ball in hand after a foul: dropped on a ball, Shoot is blocked
  const u = view();
  const s = { ...P.newGame(5), hand: 1, shots: 4 };
  s.b = s.b.slice(); s.b[0] = -1; s.b[1] = -1;
  const g = { id: 5, kind: 'pool', status: 'active', players: [1, 2], first: 1, moves: [{ by: 2, m: P.stored({ x: 1, y: 0, p: 5 }, s), at: 0 }] };
  u.v.update(g, { me: 1, myTurn: true });
  const ball = [s.b[2] / P.R, s.b[3] / P.R];
  assert.deepEqual(u.v.place, [P.HEAD_X, P.W / 2], 'it starts on a free spot');
  assert.equal(u['[data-shoot]'].disabled, false);
  // grab the cue ball and drop it on the 1
  u.canvas.fire('pointerdown', { pointerId: 1, ...screen(u.v, P.HEAD_X / P.R, 14) });
  u.canvas.fire('pointermove', { pointerId: 1, ...screen(u.v, ball[0] + 0.3, ball[1]) });
  u.canvas.fire('pointerup', { pointerId: 1, ...screen(u.v, ball[0] + 0.3, ball[1]) });
  assert.equal(u['[data-shoot]'].disabled, true, 'can’t shoot from on top of a ball');
  assert.match(u['[data-hint]'].textContent, /can’t go there/);
  u['[data-shoot]'].fire('click');
  assert.equal(u.shots.length, 0);
});

test('my shot plays back at once; the server’s result agreeing changes nothing, and one that differs wins and is reported', () => {
  for (const tamper of [false, true]) {
    frames = [];
    const t = view();
    const g = gameAfter(0);
    t.v.update(g, { me: 1, myTurn: true });
    t['[data-shoot]'].fire('click');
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
  t['[data-shoot]'].fire('click');
  t.v.update(g, { me: 1, myTurn: true }); // the reply: refused, nothing stored
  playAll();
  assert.equal(t.v.state.h, P.newGame(SEED).h);
  assert.equal(t.v.busy, false);
});

test('the other player’s shot plays back when it arrives; a replay that differs ends on the server’s table and is reported', () => {
  for (const tamper of [false, true]) {
    frames = [];
    const t = view();
    const g = gameAfter(3);
    t.v.update(g, { me: 0, myTurn: false });
    const next = gameAfter(4);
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

test('Enter shoots from the keyboard; arrows turn the aim and change the power', () => {
  frames = [];
  const t = view();
  t.v.update(gameAfter(0), { me: 1, myTurn: true });
  const a0 = t.v.aim;
  t.canvas.fire('keydown', { key: 'ArrowRight' });
  assert.ok(t.v.aim > a0);
  t.canvas.fire('keydown', { key: 'ArrowUp' });
  assert.equal(t['[data-power]'].value, 55);
  t.canvas.fire('keydown', { key: 'Enter' });
  assert.equal(t.shots.length, 1); assert.equal(t.shots[0].p, 55);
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
