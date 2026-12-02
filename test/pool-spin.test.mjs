// Pool physics, version 2 (1.8.22): spin. Follow, stun and draw on a full hit, side spin off a cushion,
// slow balls running straight, the recorded game every phone must match, and version 1 left exactly as it
// was for games already going.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as P from '../public/js/games/pool.js';
import * as V2 from '../public/js/games/pool-shots2.js';
import { pickShot, seeded } from '../dev/pool-bot.mjs';

const R = P.R;
const empty = () => new Array(32).fill(-1);
const at = (ang, p, v = 2) => { const sp = v === 2 ? P.speedOf2(p) : P.speedOf(p); return [Math.round(Math.cos(ang) * sp), Math.round(Math.sin(ang) * sp)]; };
// The cue ball straight behind ball 9, both on a line into the top-right corner pocket
function intoCorner(gap) {
  const [px, py] = P.POCKETS[2], ux = -Math.SQRT1_2, uy = Math.SQRT1_2;
  const b = empty(); b[18] = Math.round(px + ux * 5 * R); b[19] = Math.round(py + uy * 5 * R);
  b[0] = Math.round(b[18] + ux * (gap + 2) * R); b[1] = Math.round(b[19] + uy * (gap + 2) * R);
  const contact = [b[18] + ux * 2 * R, b[19] + uy * 2 * R];
  const past = (r) => (r.b[0] < 0 ? null : ((r.b[0] - contact[0]) * -ux + (r.b[1] - contact[1]) * -uy) / R);
  return { b, ang: Math.atan2(-uy, -ux), past };
}

test('the recorded spin game replays to exactly the recorded hashes (the second hash every phone must show)', () => {
  let s = P.newGame(V2.SEED, V2.VERSION);
  V2.SHOTS.forEach((x, i) => { s = P.play(s, V2.shotOf(x)); assert.equal(s.h, V2.HASHES[i], `shot ${i + 1}`); });
  assert.equal(s.h, V2.FINAL);
  assert.ok(V2.SHOTS.filter((x) => x[5] || x[6]).length > 20, 'most of its shots have spin');
});

test('a full hit: draw brings the cue ball back, follow carries it on, a close stun stops it', () => {
  const { b, ang, past } = intoCorner(5);
  const shot = (top) => { const [vx, vy] = at(ang, 45); return P.simulate2(b, vx, vy, [0, top]); };
  const draw = shot(-100), stun = shot(0), follow = shot(100);
  for (const r of [draw, stun]) assert.ok(r.potted.some((x) => x.n === 9), 'the ball goes in');
  assert.ok(past(draw) < -4, `draw comes back (${past(draw)?.toFixed(1)} radii)`);
  assert.ok(Math.abs(past(stun)) < 2.5, `stun stays close to where it hit (${past(stun)?.toFixed(1)})`);
  assert.ok(follow.potted.some((x) => x.n === 0) || past(follow) > 4, 'follow carries on (here into the pocket after it)');
});

test('struck in the middle from far away, the cue ball is rolling by the time it hits, so it follows', () => {
  const { b, ang, past } = intoCorner(20);
  const [vx, vy] = at(ang, 45);
  const r = P.simulate2(b, vx, vy, null);
  assert.ok(r.potted.some((x) => x.n === 0) || past(r) > 3, 'no spin at a distance: it follows through');
  const d = P.simulate2(b, vx, vy, [0, -70]);
  assert.ok(!d.potted.some((x) => x.n === 0), 'a little draw keeps it out');
});

test('side spin bends the bounce off a cushion: right spin to the right of the way in, left to the left', () => {
  const side = (s) => {
    const b = empty(); b[0] = 30 * R; b[1] = P.W / 2;
    const [vx, vy] = at(0, 45);
    const r = P.simulate2(b, vx, vy, [s, 0], { record: true });
    const back = r.frames.find((f, i) => i > 5 && f[0] < P.L - 15 * R && r.frames[i - 1][0] > f[0]);
    return (back[1] - P.W / 2) / R;
  };
  assert.ok(Math.abs(side(0)) < 0.01, 'no spin: straight back');
  assert.ok(side(60) > 2, `right spin: comes back down the screen, to the right going in (${side(60).toFixed(1)})`);
  assert.ok(side(-60) < -2, `left spin: the other way (${side(-60).toFixed(1)})`);
  assert.ok(Math.abs(side(60) + side(-60)) < 0.01, 'and the same amount');
});

test('slow balls run straight: no drift off the aim line (version 1 drifted)', () => {
  for (const deg of [1, 2, 5, 12]) for (const p of [20, 40, 70]) {
    const b = empty(); b[0] = 3 * R; b[1] = 14 * R; const a = deg * Math.PI / 180;
    const [vx, vy] = at(a, p);
    const r = P.simulate2(b, vx, vy, null, { record: true });
    const f = r.frames.find((fr) => fr[0] - b[0] >= 20 * R);
    if (!f) continue;
    const off = (f[1] - (b[1] + Math.tan(a) * (f[0] - b[0]))) / R;
    assert.ok(Math.abs(off) < 0.02, `${deg}° at power ${p}: ${off.toFixed(3)} radii off`);
  }
});

test('the object ball leaves along the line of centres: what the aim guide shows', () => {
  for (const cut of [10, 30, 50]) for (const gap of [10, 25]) {
    const b = empty(); b[18] = 40 * R; b[19] = 14 * R; b[0] = b[18] - (gap + 2) * R; b[1] = b[19] + 2 * R;
    const c = cut * Math.PI / 180, gx = b[18] - Math.cos(c) * 2 * R, gy = b[19] - Math.sin(c) * 2 * R;
    const [vx, vy] = at(Math.atan2(gy - b[1], gx - b[0]), 45);
    const r = P.simulate2(b, vx, vy, null, { record: true });
    const k = r.frames.findIndex((f) => f[18] !== b[18] || f[19] !== b[19]);
    const z = r.frames[k + 8], a0 = r.frames[k];
    const err = (Math.atan2(z[19] - a0[19], z[18] - a0[18]) - Math.atan2(b[19] - gy, b[18] - gx)) * 180 / Math.PI;
    assert.ok(Math.abs(err) < 0.5, `${cut}° cut from ${gap} radii: ${err.toFixed(2)}° off`);
  }
});

test('frames carry each ball’s turning (for drawing spin), and the last frame is where the balls stop', () => {
  const s = P.newGame(5, 2);
  const shot = P.parse({ x: 65536, y: 900, p: 100, c: [P.HEAD_X - 2 * R, P.W / 2], s: [0, -50] });
  const r = P.shoot(s, shot, { record: true });
  assert.equal(r.frames[0].length, 64);
  assert.deepEqual(Array.from(r.frames.at(-1).slice(0, 32)), r.s.b);
  assert.equal(P.play(s, shot).h, r.s.h, 'recording doesn’t change the result');
});

test('spin is where the tip hits, within the cue ball; version 1 games ignore it', () => {
  assert.deepEqual(P.parse({ x: 1, y: 0, p: 50, s: [30, -40] }).s, [30, -40]);
  assert.equal(P.parse({ x: 1, y: 0, p: 50, s: [0, 0] }).s, undefined, 'no spin: nothing stored');
  for (const bad of [[80, 80], [101, 0], [0.5, 0], [1], 'top']) assert.equal(P.parse({ x: 1, y: 0, p: 50, s: bad }), null, JSON.stringify(bad));
  const old = P.newGame(9, 1), brk = { x: 65536, y: 1200, p: 100, c: [P.HEAD_X - 2 * R, P.W / 2] };
  assert.equal(P.play(old, P.parse({ ...brk, s: [50, -50] })).h, P.play(old, P.parse(brk)).h);
  assert.equal(P.play(old, P.parse(brk)).v, 1, 'and stay on version 1');
  assert.notEqual(P.newGame(9, 2).h, P.newGame(9, 1).h, 'a version 2 game hashes differently from the start');
});

test('whole games with spin: balls always end apart and on the table, every game finishes, shots are quick', () => {
  let slowest = 0;
  for (let seed = 1; seed <= 120; seed++) {
    const rnd = seeded(seed + 500);
    let s = P.newGame(seed, 2), n = 0;
    while (!P.over(s) && n < 150) {
      const t = performance.now(); s = P.play(s, pickShot(s, rnd)); slowest = Math.max(slowest, performance.now() - t); n++;
      for (let i = 0; i < 16; i++) {
        if (s.b[2 * i] < 0) continue;
        assert.ok(s.b[2 * i] >= R && s.b[2 * i] <= P.L - R && s.b[2 * i + 1] >= R && s.b[2 * i + 1] <= P.W - R, `ball ${i} on the table`);
        for (let j = i + 1; j < 16; j++) {
          if (s.b[2 * j] < 0) continue;
          assert.ok(Math.hypot(s.b[2 * i] - s.b[2 * j], s.b[2 * i + 1] - s.b[2 * j + 1]) >= 2 * R - 2, `balls ${i} and ${j} apart (seed ${seed})`);
        }
      }
    }
    assert.ok(P.over(s), `seed ${seed} finished`);
  }
  assert.ok(slowest < 250, `slowest shot ${slowest.toFixed(0)} ms`);
});

test('a ball rolled along a long cushion goes past the middle pocket (it used to always drop in); aimed in, it still drops', () => {
  for (const p of [40, 90]) {
    const b = empty(); b[0] = 40 * R; b[1] = R;
    const r = P.simulate2(b, -P.speedOf2(p), 0, null);
    assert.ok(!r.potted.some((x) => x.pocket === 1), `power ${p}: past the middle pocket`);
  }
  const b = empty(); b[0] = 50 * R; b[1] = R; b[18] = 40 * R; b[19] = R; // frozen on the rail, cue ball behind it
  const r = P.simulate2(b, -P.speedOf2(70), 0, null);
  assert.deepEqual(r.potted.find((x) => x.n === 9)?.pocket, 0, 'down the rail into the far corner');
  for (const deg of [90, 60, 40]) {
    const a = deg * Math.PI / 180, [px, py] = P.POCKETS[1];
    const c = empty(); c[18] = Math.round(px - Math.cos(a) * 5 * R); c[19] = Math.round(py + Math.sin(a) * 5 * R);
    c[0] = Math.round(px - Math.cos(a) * 12 * R); c[1] = Math.round(py + Math.sin(a) * 12 * R);
    const ang = Math.atan2(py - c[1], px - c[0]), sp = P.speedOf2(45);
    const s = P.simulate2(c, Math.round(Math.cos(ang) * sp), Math.round(Math.sin(ang) * sp), null);
    assert.ok(s.potted.some((x) => x.n === 9 && x.pocket === 1), `${deg}° into the middle pocket`);
  }
  // Version 1 keeps its old pockets: games already going don't change
  const v1 = empty(); v1[0] = 40 * R; v1[1] = R;
  assert.ok(P.simulate(v1, -P.speedOf(40), 0).potted.some((x) => x.pocket === 1));
});
