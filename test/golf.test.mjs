// Mini golf (2.1): the course, the rolling, and the turns
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as G from '../public/js/games/golf.js';

const aim = (from, to, p) => { const dx = to[0] - from[0], dy = to[1] - from[1], m = Math.max(Math.abs(dx), Math.abs(dy)); return { x: Math.round((dx / m) * 65536), y: Math.round((dy / m) * 65536), p }; };
const up = (p) => ({ x: 0, y: -65536, p });
const down = (p) => ({ x: 0, y: 65536, p });

test('every hole: tee and cup are on the green, not in a wall, and the par adds up', () => {
  assert.equal(G.HOLES.length, 6);
  for (const h of G.HOLES) {
    assert.ok(!G.blocked(h, ...h.tee) && !G.blocked(h, ...h.cup), h.name);
    assert.ok(Math.hypot(h.tee[0] - h.cup[0], h.tee[1] - h.cup[1]) > 40 * G.S, `${h.name}: a real putt from tee to cup`);
  }
  assert.equal(G.PAR, 16);
});

test('a putt rolls straight, slows, stops, and bounces back off a wall', () => {
  const h = G.HOLES[0];
  const soft = G.roll(h, h.tee, ...G.velocity(up(20))), hard = G.roll(h, h.tee, ...G.velocity(up(60)));
  assert.equal(soft.at[0], h.tee[0], 'straight up stays in line');
  assert.ok(soft.at[1] > hard.at[1], 'harder goes further');
  assert.ok(soft.steps < G.MAX_STEPS);
  const back = G.roll(h, h.tee, ...G.velocity(down(100)), { record: true });
  assert.ok(back.bounces >= 1 && back.at[1] < h.tee[1], 'off the bottom wall and back up');
  for (let y = back.frames.length - 1; y > 0; y -= 2) assert.ok(back.frames[y] <= G.H - G.R && back.frames[y] >= G.R, 'never through the wall');
});

test('sand slows the ball down', () => {
  const sandy = G.HOLES[4], open = { ...sandy, sand: [] };
  const a = G.roll(sandy, sandy.tee, ...G.velocity(up(70))), b = G.roll(open, sandy.tee, ...G.velocity(up(70)));
  assert.ok(b.at[1] < a.at[1] - 10 * G.S, `the sand stopped it ${((a.at[1] - b.at[1]) / G.S).toFixed(0)} units sooner`);
});

test('a slow ball over the cup drops in; a fast one rolls over it', () => {
  const h = G.HOLES[0];
  const sinks = [];
  for (let p = 1; p <= 100; p++) if (G.roll(h, h.tee, ...G.velocity(aim(h.tee, h.cup, p))).sunk) sinks.push(p);
  assert.ok(sinks.length >= 2, `some powers hole it straight from the tee: ${sinks}`);
  const gaps = sinks.filter((p, i) => i && p !== sinks[i - 1] + 1);
  assert.ok(gaps.length, `between them, a putt that’s too hard rolls over the cup (and can bank back in): ${sinks}`);
  assert.ok(Math.min(...sinks) > 50, 'a tap doesn’t get there');
});

test('turns: players alternate; done players are skipped; fewer strokes tees off next; six strokes and it’s picked up', () => {
  let s = G.newGame();
  assert.equal(s.next, 1);
  s = G.play(s, up(5));                     // 1: short
  assert.equal(s.next, 2);
  s = G.play(s, up(5));                     // 2: short
  assert.equal(s.next, 1);
  const h = G.HOLES[0];
  // Player 1 holes out from where they are
  let p1 = null;
  for (let p = 1; p <= 100 && !p1; p++) { const shot = aim(s.at[0], h.cup, p); if (G.putt(s, shot).r.sunk) p1 = shot; }
  assert.ok(p1, 'a putt that holes it');
  s = G.play(s, p1);
  assert.deepEqual(s.done, [true, false]);
  assert.equal(s.next, 2, 'player 2 carries on');
  s = G.play(s, down(3)); assert.equal(s.next, 2, 'and again: player 1 is done');
  s = G.play(s, down(3)); s = G.play(s, down(3)); s = G.play(s, down(3)); s = G.play(s, down(3));
  assert.equal(s.hole, 1, 'six strokes: picked up, next hole');
  assert.deepEqual(s.strokes, [[2], [6]]);
  assert.equal(s.last.picked, true);
  assert.equal(s.next, 1, 'fewer strokes goes first');
  assert.deepEqual(s.at, [G.HOLES[1].tee, G.HOLES[1].tee]);
});

test('six holes: fewest strokes wins, or a draw; nothing after the end', () => {
  // A decent putter: of 90 directions and 8 powers, the putt that holes it or ends nearest the cup
  const good = (s) => {
    const h = G.HOLES[s.hole], from = s.at[s.next - 1];
    let top = null;
    for (let d = 0; d < 360; d += 4) for (const p of [15, 25, 35, 45, 55, 70, 85, 100]) {
      const shot = { x: Math.round(Math.cos((d * Math.PI) / 180) * 65536), y: Math.round(Math.sin((d * Math.PI) / 180) * 65536), p };
      const r = G.roll(h, from, ...G.velocity(shot)), dd = r.sunk ? -1 : Math.hypot(r.at[0] - h.cup[0], r.at[1] - h.cup[1]);
      if (!top || dd < top.dd) top = { dd, shot };
    }
    return top.shot;
  };
  const finish = (putter) => { let s = G.newGame(); while (!G.over(s)) s = G.play(s, putter(s)); return s; };
  const same = finish(good);
  assert.ok(G.over(same) && same.draw && same.winner === 0, 'the same putts: a draw');
  assert.ok(G.total(same, 1) <= G.PAR + 3, `a decent putter scores about par: ${same.strokes[0]}`);
  const s = finish((t) => (t.next === 1 ? good(t) : up(1)));
  assert.equal(s.winner, 1, `${G.total(s, 1)} beats ${G.total(s, 2)}`);
  assert.equal(G.total(s, 2), 36, 'tapping it: picked up on every hole');
  assert.equal(G.illegal(s, up(10)), 'The game is over.');
});

test('putts are checked; the same putts give the same game everywhere', () => {
  for (const bad of [null, {}, { x: 0, y: 0, p: 5 }, { x: 1.5, y: 1, p: 5 }, { x: 1, y: 1, p: 0 }, { x: 1, y: 1, p: 101 }, { x: 70000, y: 1, p: 5 }]) assert.equal(G.parse(bad), null, JSON.stringify(bad));
  assert.deepEqual(G.parse({ x: 3, y: -4, p: 50, extra: 1 }), { x: 3, y: -4, p: 50 });
  const moves = []; let s = G.newGame();
  for (let i = 0; i < 30 && !G.over(s); i++) { const m = { x: Math.round(Math.cos(i * 1.7) * 65536), y: Math.round(Math.sin(i * 1.7) * 65536), p: 20 + ((i * 37) % 80) }; moves.push(m); s = G.play(s, m); }
  assert.equal(G.hash(G.current(moves)), G.hash(s));
  assert.equal(G.hash(G.current(JSON.parse(JSON.stringify(moves)))), G.hash(s), 'through JSON (the server and back)');
});
