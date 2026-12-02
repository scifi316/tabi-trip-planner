// Temari (1.10): the one-player marble shooter's rules
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as T from '../public/js/games/temari.js';

const run = (g, secs, dt = 1 / 120) => { for (let t = 0; t < secs && g.status === 'play'; t += dt) T.step(g, dt); return g; };
// Aim from the daruma straight at chain ball i and fire a ball of colour c
function shootAt(g, i, c) {
  const p = T.at(g.track, g.chain[i].s);
  T.aimAt(g, p.x, p.y);
  g.cur = c;
  assert.ok(T.fire(g));
  for (let k = 0; k < 240 && g.shot; k++) T.step(g, 1 / 120);
  assert.equal(g.shot, null, 'the shot landed');
}

test('every track is on the board, long enough, and starts off the edge', () => {
  for (const def of T.TRACKS) {
    const tr = T.buildTrack(def);
    assert.ok(tr.len > 250, `${def.name} is ${tr.len.toFixed(0)} long`);
    assert.ok(tr.enter > 0, `${def.name} rolls on from off the board`);
    for (const [x, y] of tr.pts.slice(10)) assert.ok(x > -10 && x < 110 && y > -10 && y < 110, `${def.name} stays near the board`);
    const [sx, sy] = tr.shooter;
    const near = Math.min(...tr.pts.map(([x, y]) => Math.hypot(x - sx, y - sy)));
    assert.ok(near > T.D * 1.4, `${def.name}: the track keeps clear of the daruma (${near.toFixed(1)})`);
  }
});

test('the chain rolls out, fast at first, and reaching the gate ends the game', () => {
  const g = T.newGame(1, 1);
  run(g, 3);
  assert.ok(g.chain.length > 5, 'balls have rolled out');
  for (let i = 1; i < g.chain.length; i++) assert.ok(g.chain[i].s - g.chain[i - 1].s >= T.D - 1e-6, 'no ball overlaps the one behind it');
  run(g, 400);
  assert.equal(g.status, 'over');
});

test('three of a colour come off, and matching colours across the gap roll together for a combo', () => {
  const g = T.newGame(2, 1);
  g.level.speed = 0; g.t = 100; // hold the chain still
  //               0  1  2  3  4  5  6  7
  T.setChain(g, [0, 1, 2, 2, 3, 1, 1, 0], 120);
  shootAt(g, 4, 3);    // a 3 next to the 3: two 3s, no match
  assert.equal(g.chain.length, 9);
  assert.equal(g.combo, 0);
  const at3 = g.chain.findIndex((b) => b.c === 3);
  shootAt(g, at3, 3);  // three 3s: they come off
  assert.equal(g.chain.length, 7, 'three came off');
  assert.ok(g.score >= 30);
  // the 2s behind the gap and the 1s in front don't match: the front waits
  const before = g.score;
  shootAt(g, 2, 2);    // a third 2: off; now 1 behind the gap meets 1 1 in front
  run(g, 2);
  assert.ok(g.chain.length <= 2, `the 1s rolled back and came off too: ${g.chain.map((b) => b.c)}`);
  assert.ok(g.best >= 2, 'that was a combo');
  assert.ok(g.score - before > 60, 'combos score more');
});

test('clearing the chain finishes the level with a bonus; the next level keeps the score', () => {
  const g = T.newGame(3, 1);
  g.level.speed = 0; g.t = 100;
  T.setChain(g, [4, 4], 120);
  shootAt(g, 0, 4);
  run(g, 0.1);
  assert.equal(g.status, 'clear');
  assert.ok(g.score >= 1030);
  const g2 = T.nextLevel(g);
  assert.equal(g2.level.n, 2);
  assert.equal(g2.score, g.score);
  assert.equal(g2.track.name, T.TRACKS[1].name);
  assert.ok(g2.level.colours >= g.level.colours && g2.level.speed > g.level.speed);
});

test('the daruma only offers colours still in the chain, and swapping trades them', () => {
  const g = T.newGame(4, 1);
  g.level.speed = 0; g.t = 100;
  T.setChain(g, [5, 5, 1], 120);
  g.cur = 2; g.next = 3;
  T.step(g, 1 / 120);
  assert.ok([5, 1].includes(g.cur) && [5, 1].includes(g.next));
  const [a, b] = [g.cur, g.next];
  T.swap(g);
  assert.deepEqual([g.cur, g.next], [b, a]);
});

test('a shot that misses flies off the board; one at a time', () => {
  const g = T.newGame(5, 1);
  g.level.speed = 0; g.t = 100;
  T.setChain(g, [0, 1], 120);
  T.aimAt(g, g.track.shooter[0], 200); // straight down, away from the chain
  assert.ok(T.fire(g));
  assert.equal(T.fire(g), false, 'can’t fire again while one is flying');
  run(g, 2);
  assert.equal(g.shot, null);
  assert.equal(g.chain.length, 2);
});

test('the same seed plays the same game', () => {
  const play = () => { const g = T.newGame(99, 2); run(g, 8); return JSON.stringify(g.chain.map((b) => [b.c, +b.s.toFixed(6)])); };
  assert.equal(play(), play());
});
