// Pool (TA-29, TA-30, TA-33): the physics gives the same hashes every time (the recorded game every phone
// checks against), balls stay on the table and apart, each foul and each ending of 8-ball, ball-in-hand
// placement, and a phone's replay giving way to the server's result.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as P from '../public/js/games/pool.js';
import { SEED, SHOTS, HASHES, FINAL, shotOf } from '../public/js/games/pool-shots.js';

const R = P.R;
const at = (x, y) => [Math.round(x * R), Math.round(y * R)]; // in ball radii
// A table with just these balls ({ n: [x, y] } in radii); everything else potted
function table(balls, { next = 1, g = 0, hand = 0, shots = 5 } = {}) {
  const b = new Array(32).fill(-1);
  for (const [n, [x, y]] of Object.entries(balls)) { const [ux, uy] = at(x, y); b[2 * n] = ux; b[2 * n + 1] = uy; }
  return { v: 1, b, next, g, hand, shots, winner: 0, why: '', last: null };
}
// Straight at a point (in radii) from the cue ball
function toward(s, x, y, p = 40, c) {
  const cx = c ? c[0] : s.b[0], cy = c ? c[1] : s.b[1];
  const dx = x * R - cx, dy = y * R - cy, len = Math.hypot(dx, dy);
  const shot = { x: Math.round((dx / len) * P.DIR_MAX), y: Math.round((dy / len) * P.DIR_MAX), p };
  if (c) shot.c = c;
  return shot;
}
const ballsOn = (s) => [...Array(16).keys()].filter((n) => P.onTable(s.b, n));

// ---------- TA-29: the same result everywhere ----------
test('the recorded game replays to exactly the recorded hashes (the hash every phone must show)', () => {
  let s = P.newGame(SEED);
  for (let i = 0; i < SHOTS.length; i++) {
    s = P.play(s, shotOf(SHOTS[i]));
    assert.equal(s.h, HASHES[i], `shot ${i + 1}`);
  }
  assert.equal(s.h, FINAL);
  assert.ok(P.over(s), 'the recorded game is a whole game');
  assert.equal(s.why, 'eight');
});

test('recording the frames for playback doesn’t change the result, and the last frame is where the balls stop', () => {
  let s = P.newGame(SEED);
  for (const row of SHOTS.slice(0, 8)) {
    const quiet = P.shoot(s, shotOf(row));
    const loud = P.shoot(s, shotOf(row), { record: true });
    assert.equal(loud.s.h, quiet.s.h);
    assert.ok(loud.frames.length >= 2);
    assert.deepEqual([...loud.frames.at(-1)], loud.sim.b);
    s = quiet.s;
  }
});

test('shots are quick: the slowest recorded shot well under a second', () => {
  let s = P.newGame(SEED), slowest = 0;
  for (const row of SHOTS) {
    const t0 = performance.now();
    s = P.shoot(s, shotOf(row), { record: true }).s;
    slowest = Math.max(slowest, performance.now() - t0);
  }
  assert.ok(slowest < 250, `slowest shot took ${slowest.toFixed(1)} ms`);
});

test('whole-number helpers: square roots and the hash', () => {
  for (const n of [0, 1, 2, 3, 4, 15, 16, 17, 99, 100, 65535 ** 2, 65536 ** 2, 2 ** 52 - 1, 123456789012345]) {
    const r = P.isqrt(n);
    assert.ok(r * r <= n && (r + 1) * (r + 1) > n, `isqrt(${n}) = ${r}`);
  }
  assert.equal(P.hashInts([1, 2, 3]), P.hashInts([1, 2, 3]));
  assert.notEqual(P.hashInts([1, 2, 3]), P.hashInts([1, 2, 4]));
  assert.match(P.hashInts([]), /^[0-9a-f]{8}$/);
});

test('the rack: 15 balls in a triangle, the 8 in the middle, a solid and a stripe in the back corners, nothing touching', () => {
  for (const seed of [1, 2, 3, 99, 12345]) {
    const s = P.newGame(seed);
    assert.equal(ballsOn(s).length, 16);
    assert.equal(s.b[16], P.FOOT[0] + 2 * 113520, 'the 8 is in the third row');
    assert.equal(s.b[17], P.FOOT[1], '…in the middle');
    const back = [...Array(16).keys()].filter((n) => s.b[2 * n] === P.FOOT[0] + 4 * 113520);
    const corners = back.sort((a, b) => s.b[2 * a + 1] - s.b[2 * b + 1]);
    assert.deepEqual(new Set([P.groupOfBall(corners[0]), P.groupOfBall(corners[4])]), new Set([P.SOLIDS, P.STRIPES]));
    for (let i = 0; i < 16; i++) for (let j = i + 1; j < 16; j++) {
      assert.ok(Math.hypot(s.b[2 * i] - s.b[2 * j], s.b[2 * i + 1] - s.b[2 * j + 1]) >= P.D, `${i} and ${j} overlap`);
    }
    assert.equal(s.hand, 2, 'the break: cue ball in hand behind the line');
  }
  assert.notDeepEqual(P.newGame(1).b, P.newGame(2).b, 'each game racks differently');
  assert.deepEqual(P.newGame(7).b, P.newGame(7).b, '…but the same game always racks the same');
});

test('after any shot the balls are at rest on the table and apart (300 random games)', () => {
  let a = 1;
  const rnd = () => { a = (a * 1103515245 + 12345) % 2147483648; return a / 2147483648; };
  for (let seed = 1; seed <= 300; seed += 5) {
    let s = P.newGame(seed);
    for (let k = 0; k < 40 && !P.over(s); k++) {
      const ang = rnd() * Math.PI * 2;
      const shot = { x: Math.round(Math.cos(ang) * 65536), y: Math.round(Math.sin(ang) * 65536), p: 1 + Math.floor(rnd() * 100) };
      if (s.hand) {
        for (let t = 0; t < 400 && !shot.c; t++) {
          const c = [Math.round(R + rnd() * ((s.hand === 2 ? P.HEAD_X : P.L - R) - R)), Math.round(R + rnd() * (P.W - 2 * R))];
          if (P.placeOk(s, ...c)) shot.c = c;
        }
      }
      const r = P.shoot(s, shot);
      assert.ok(r.sim.steps < P.MAX_STEPS, 'every shot comes to rest');
      s = r.s;
      for (const n of ballsOn(s)) {
        const [x, y] = [s.b[2 * n], s.b[2 * n + 1]];
        assert.ok(x >= R && x <= P.L - R && y >= R && y <= P.W - R, `ball ${n} is on the table`);
        for (const m of ballsOn(s)) if (m > n) assert.ok(Math.hypot(x - s.b[2 * m], y - s.b[2 * m + 1]) > P.D - 2, `balls ${n} and ${m} overlap`);
      }
    }
  }
});

// ---------- what a phone may send ----------
test('a shot is a whole-number direction, a power from 1 to 100, and a cue ball spot only with ball in hand', () => {
  assert.deepEqual(P.parse({ x: 65536, y: -3, p: 50 }), { x: 65536, y: -3, p: 50 });
  assert.deepEqual(P.parse({ x: 1, y: 0, p: 1, c: [100, 200], extra: 'x' }), { x: 1, y: 0, p: 1, c: [100, 200] });
  for (const bad of [null, 3, 'x', {}, { x: 0, y: 0, p: 50 }, { x: 1.5, y: 0, p: 50 }, { x: 70000, y: 0, p: 50 }, { x: 1, y: 0, p: 0 },
    { x: 1, y: 0, p: 101 }, { x: 1, y: 0, p: '50' }, { x: 1, y: 0, p: 50, c: [1] }, { x: 1, y: 0, p: 50, c: [-1, 5] }, { x: 1, y: 0, p: 50, c: [5, P.W + 1] }]) {
    assert.equal(P.parse(bad), null, JSON.stringify(bad));
  }
});

test('ball in hand: the spot is checked (behind the line on the break, not on a ball, not in a pocket)', () => {
  const brk = P.newGame(3);
  assert.equal(P.illegal(brk, { x: 1, y: 0, p: 50 }), 'Put the cue ball down first.');
  assert.equal(P.illegal(brk, { x: 1, y: 0, p: 50, c: at(20, 14) }), 'Break from behind the line.');
  assert.equal(P.illegal(brk, { x: 1, y: 0, p: 50, c: at(10, 14) }), '');
  const s = table({ 1: [20, 14], 9: [30, 10] }, { hand: 1 });
  assert.equal(P.illegal(s, { x: 1, y: 0, p: 50, c: at(40, 14) }), '', 'after a foul, anywhere');
  assert.equal(P.illegal(s, { x: 1, y: 0, p: 50, c: at(21, 14.5) }), 'The cue ball can’t go there.', 'on top of a ball');
  assert.equal(P.illegal(s, { x: 1, y: 0, p: 50, c: at(1.2, 1.2) }), 'The cue ball can’t go there.', 'in a pocket');
  assert.equal(P.illegal(s, { x: 1, y: 0, p: 50, c: at(0.5, 14) }), 'The cue ball can’t go there.', 'into the cushion');
  const placed = P.shoot(s, toward(s, 20, 14, 30, at(10, 14)));
  assert.notEqual(placed.sim.first, -1, 'the shot starts from where the cue ball was put');
  const noHand = table({ 0: [10, 14], 1: [20, 14] });
  assert.equal(P.illegal(noHand, { x: 1, y: 0, p: 50, c: at(5, 5) }), 'You don’t have ball in hand.');
});

// ---------- TA-33: 8-ball ----------
test('a legal pot: you keep shooting', () => {
  const s = table({ 0: [9, 9], 1: [3, 3], 9: [40, 20] }, { g: P.SOLIDS });
  const r = P.play(s, toward(s, 3, 3, 35));
  assert.deepEqual(r.last.pot, [1]); assert.equal(r.last.foul, '');
  assert.equal(r.next, 1); assert.equal(r.hand, 0);
});

test('a miss that’s legal (your ball, a cushion after) passes the turn', () => {
  const s = table({ 0: [20, 14], 1: [26, 14], 9: [40, 4] }, { g: P.SOLIDS });
  const r = P.play(s, toward(s, 26, 14, 30));
  assert.equal(r.last.first, 1); assert.equal(r.last.foul, '');
  assert.deepEqual(r.last.pot, []); assert.equal(r.next, 2); assert.equal(r.hand, 0);
});

test('foul: potting the cue ball (scratch) gives ball in hand to the other player', () => {
  const s = table({ 0: [5, 5], 1: [30, 20] }, { g: P.SOLIDS });
  const r = P.play(s, toward(s, 0, 0, 40));
  assert.equal(r.last.foul, 'scratch');
  assert.equal(r.next, 2); assert.equal(r.hand, 1);
  assert.equal(P.onTable(r.b, 0), false);
});

test('foul: hitting nothing', () => {
  const s = table({ 0: [10, 14], 1: [45, 3] }, { g: P.SOLIDS });
  const r = P.play(s, toward(s, 10, 0, 20));
  assert.equal(r.last.first, -1); assert.equal(r.last.foul, 'miss');
  assert.equal(r.next, 2); assert.equal(r.hand, 1);
});

test('foul: hitting the other group first', () => {
  const s = table({ 0: [10, 14], 1: [40, 4], 9: [20, 14] }, { g: P.SOLIDS });
  const r = P.play(s, toward(s, 20, 14, 30));
  assert.equal(r.last.first, 9); assert.equal(r.last.foul, 'wrong');
  assert.equal(r.next, 2); assert.equal(r.hand, 1);
  const p2 = table({ 0: [10, 14], 1: [20, 14], 9: [40, 4] }, { g: P.SOLIDS, next: 2 });
  assert.equal(P.play(p2, toward(p2, 20, 14, 30)).last.foul, 'wrong', 'player 2 has the other group');
});

test('foul: no ball reaching a cushion after the hit', () => {
  const s = table({ 0: [12, 14], 1: [14.05, 14] }, { g: P.SOLIDS });
  const r = P.play(s, toward(s, 14.05, 14, 1));
  assert.equal(r.last.first, 1); assert.deepEqual(r.last.pot, []);
  assert.equal(r.last.foul, 'rail');
  assert.equal(r.next, 2); assert.equal(r.hand, 1);
});

test('open table: hitting the 8 first is a foul, and the first legal pot decides the groups', () => {
  const eightFirst = table({ 0: [10, 14], 8: [20, 14], 1: [40, 4] });
  assert.equal(P.play(eightFirst, toward(eightFirst, 20, 14, 30)).last.foul, 'wrong');
  // Player 2 pots a stripe: player 2 has stripes, so player 1 has solids
  const s = table({ 0: [9, 9], 10: [3, 3], 1: [40, 20], 8: [30, 14] }, { next: 2 });
  const r = P.play(s, toward(s, 3, 3, 35));
  assert.deepEqual(r.last.pot, [10]); assert.equal(r.last.assigned, true);
  assert.equal(r.g, P.SOLIDS); assert.equal(P.groupOf(r, 2), P.STRIPES);
  assert.equal(r.next, 2, 'and keeps shooting');
});

test('on the break: any pot keeps the turn, and a potted 8 goes back on its spot', () => {
  const s = table({ 0: [9, 9], 8: [3, 3], 1: [40, 4] }, { shots: 0 });
  const r = P.play(s, toward(s, 3, 3, 35));
  assert.deepEqual(r.last.pot, [8]); assert.equal(r.last.brk, true);
  assert.equal(r.winner, 0);
  assert.deepEqual([r.b[16], r.b[17]], P.FOOT, 'the 8 is back on the foot spot');
  assert.equal(r.next, 1);
});

test('win: pot the 8 once your group is cleared', () => {
  const s = table({ 0: [9, 9], 8: [3, 3], 9: [40, 20] }, { g: P.SOLIDS });
  assert.ok(P.onTheEight(s, 1));
  const r = P.play(s, toward(s, 3, 3, 35));
  assert.equal(r.winner, 1); assert.equal(r.why, 'eight'); assert.ok(P.over(r));
  assert.equal(P.illegal(r, { x: 1, y: 0, p: 10 }), 'This game is over.');
});

test('lose: pot the 8 too early', () => {
  const s = table({ 0: [9, 9], 8: [3, 3], 2: [40, 20], 9: [45, 20] }, { g: P.SOLIDS });
  const r = P.play(s, toward(s, 3, 3, 35));
  assert.equal(r.winner, 2); assert.equal(r.why, 'eight-early');
});

test('lose: pot the 8 with a foul, even when you were on it', () => {
  // On the 8, but the cue hits the 9 first, which knocks the 8 in
  const s = table({ 0: [11, 11], 9: [5.1, 5.1], 8: [3, 3] }, { g: P.SOLIDS });
  const r = P.play(s, toward(s, 5.1, 5.1, 60));
  assert.ok(r.last.pot.includes(8), 'the 8 went in');
  assert.equal(r.last.foul, 'wrong');
  assert.equal(r.winner, 2); assert.equal(r.why, 'eight-foul');
});

// ---------- TA-30: the server's result is final ----------
test('a phone’s replay matching the stored result is used; one that differs gives way to the stored result', () => {
  const before = P.newGame(SEED);
  const shot = shotOf(SHOTS[0]);
  const after = P.play(before, shot);
  const good = P.check(before, P.stored(shot, after), { record: true });
  assert.equal(good.ok, true); assert.equal(good.s.h, after.h); assert.ok(good.frames.length > 1);
  const forced = { ...after, h: '00000000' }; // a forced mismatch
  const bad = P.check(before, P.stored(shot, forced));
  assert.equal(bad.ok, false); assert.equal(bad.mine, after.h);
  assert.equal(bad.s, forced, 'the phone takes the stored result');
});

test('the game as stored: the newest shot’s result, or a fresh rack', () => {
  assert.deepEqual(P.current([], 5), P.newGame(5));
  const a = P.play(P.newGame(5), shotOf(SHOTS[0]));
  assert.equal(P.current([{ x: 1, y: 0, p: 1 }, P.stored({ x: 1, y: 0, p: 1 }, a)], 5), a);
  assert.equal(P.current([P.stored({ x: 1, y: 0, p: 1 }, a), { x: 1, y: 0, p: 1 }], 5), a, 'an older shot that lost its result (sent slim) is skipped');
});
