// Mini golf (2.1): the course, the rolling, and the turns
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import * as G from '../public/js/games/golf.js';
import { careful } from './golf-putter.mjs';

const aim = (from, to, p) => { const dx = to[0] - from[0], dy = to[1] - from[1], m = Math.max(Math.abs(dx), Math.abs(dy)); return { x: Math.round((dx / m) * 65536), y: Math.round((dy / m) * 65536), p }; };
const up = (p) => ({ x: 0, y: -65536, p });
const down = (p) => ({ x: 0, y: 65536, p });

test('every hole: tee and cup are on the green, not in a wall, and the par adds up', () => {
  assert.equal(G.HOLES.length, 31, 'the 2.0 six and twenty-five more (2.1.0)');
  for (const h of G.HOLES) {
    assert.ok(!G.blocked(h, ...h.tee) && !G.blocked(h, ...h.cup), h.name);
    assert.ok(Math.hypot(h.tee[0] - h.cup[0], h.tee[1] - h.cup[1]) > 40 * G.S, `${h.name}: a real putt from tee to cup`);
    assert.ok(!G.inSand(h, ...h.cup), `${h.name}: the cup isn’t in sand`);
  }
  assert.equal(G.PAR, 16, 'the 2.0 course');
  assert.equal(G.parOf(G.CLASSIC), 16);
  assert.deepEqual(G.HOLES.slice(0, 6).map((h) => G.sloped(h)), [false, false, false, false, false, false], 'the 2.0 holes are flat');
  assert.deepEqual(G.HOLES.slice(6, 12).map((h) => G.sloped(h)), [true, true, true, true, true, true], 'the first six new ones each have a slope');
  assert.deepEqual(G.HOLES.slice(12).filter((h) => !G.sloped(h)).map((h) => h.name), ['Pinball', 'Serpentine', 'Archipelago', 'The spiral'], 'the flat ones since: bumpers, walls and sand instead');
  assert.deepEqual(G.HOLES.slice(6).map((h) => h.par), [2, 3, 2, 3, 3, 2, 2, 3, 3, 3, 3, 3, 2, 2, 2, 2, 3, 2, 6, 5, 5, 4, 7, 8, 6]);
  assert.equal(new Set(G.HOLES.map((h) => h.name)).size, 31, 'every hole has its own name');
});

// ---------- 2.1.0: slopes, courses, on your own ----------
test('the 2.0 course still plays exactly as it did: games already going replay the same', () => {
  // Fingerprinted on 2.0.1 before slopes were added: 52 directions × 6 powers from each tee, and a game
  let acc = 0;
  const mix = (v) => { acc = (Math.imul(acc ^ (v | 0), 2654435761) + 0x9e3779b9) | 0; };
  for (let h = 0; h < 6; h++) {
    const hole = G.HOLES[h];
    for (let d = 0; d < 360; d += 7) for (const p of [3, 17, 33, 50, 71, 100]) {
      const shot = { x: Math.round(Math.cos((d * Math.PI) / 180) * 65536), y: Math.round(Math.sin((d * Math.PI) / 180) * 65536), p };
      const r = G.roll(hole, hole.tee, ...G.velocity(shot));
      mix(r.at[0]); mix(r.at[1]); mix(r.steps); mix(r.bounces); mix(r.sunk ? 1 : 0);
    }
  }
  assert.equal(acc, -1750127435, 'every putt ends where it did, after as many steps and bounces');
  const moves = []; let s = G.newGame();
  for (let i = 0; i < 200 && !G.over(s); i++) { const m = { x: Math.round(Math.cos(i * 1.7) * 65536), y: Math.round(Math.sin(i * 1.7) * 65536), p: 20 + ((i * 37) % 80) }; moves.push(m); s = G.play(s, m); }
  assert.equal(G.hash(s), '9abe77f9');
  assert.deepEqual(G.current(moves).course, G.CLASSIC, 'no course given: the 2.0 six');
});

const byName = (n) => G.HOLES.find((h) => h.name === n);
test('slopes: a hill turns a slow ball away, a dip draws it in, a tilt curves it; flat holes don’t pull', () => {
  const hump = byName('The hump'), [hx, hy] = [hump.hills[0].x, hump.hills[0].y];
  // Rolled gently up the hump a little off its middle: it slides off to that side instead of going over
  const start = [hx + 3 * G.S, hy + 20 * G.S];
  const flat = { ...hump, hills: [] };
  const a = G.roll(hump, start, ...G.velocity(up(45))), b = G.roll(flat, start, ...G.velocity(up(45)));
  assert.ok(b.at[1] < hy, 'on the flat it rolls past the middle');
  assert.ok(a.at[1] > b.at[1] + 5 * G.S, 'the hump holds it back');
  assert.ok(a.at[0] > start[0] + 2 * G.S, `and turns it off to the side it was on: ${((a.at[0] - start[0]) / G.S).toFixed(1)} units`);
  // A ball dropped on the side of the hump rolls off it
  const off = G.roll(hump, [hx + 6 * G.S, hy], 0, 0);
  assert.ok(off.at[0] > hx + 12 * G.S, 'set down on its side, it rolls off');
  // The bowl draws a ball near its edge down to the cup in the middle
  const bowl = byName('The bowl'), [bx, by] = bowl.cup;
  assert.equal(G.roll(bowl, [bx + 7 * G.S, by + 4 * G.S], 0, 0).sunk, true, 'set down in the bowl, it rolls in');
  // The side slope pulls a putt straight up the course to the left
  const side = byName('Side slope'), from = [40 * G.S, 72 * G.S];
  const c = G.roll(side, from, ...G.velocity(up(28))), dflat = G.roll({ ...side, tilts: [] }, from, ...G.velocity(up(28)));
  assert.equal(dflat.at[0], from[0]);
  assert.ok(c.at[0] < from[0] - 2 * G.S, `it curves left: ${((c.at[0] - from[0]) / G.S).toFixed(1)} units`);
  for (const h of G.HOLES.slice(0, 6)) assert.deepEqual(G.pull(h, 30 * G.S, 50 * G.S), [0, 0]);
  assert.ok(G.height(hump, hx, hy) > G.height(hump, hx + 8 * G.S, hy), 'highest in the middle of a hill');
  assert.ok(G.height(bowl, bx, by) < G.height(bowl, bx + 8 * G.S, by), 'lowest in the middle of a dip');
});

test('a ball on a slope comes to rest: against a wall the slope pushes it into, or where the grass holds it', () => {
  const side = byName('Side slope');
  // Set down on the slope: it's gentle enough for the grass to hold a stopped ball
  const still = G.roll(side, [50 * G.S, 60 * G.S], 0, 0);
  assert.ok(still.steps <= 1, 'a gentle slope holds a stopped ball');
  // A steeper made-up slope pushes it all the way to the left wall, where it stops: no jiggling
  const steep = { ...side, tilts: side.tilts.map((t) => ({ ...t, ax: -900 })) };
  const slid = G.roll(steep, [50 * G.S, 60 * G.S], 0, 0);
  assert.ok(slid.at[0] <= G.R + 64, `it reaches the wall: ${(slid.at[0] / G.S).toFixed(2)}`);
  assert.ok(slid.steps < G.HZ * 8, `and stops there after a few bounces, in ${(slid.steps / G.HZ).toFixed(1)}s, not jiggling for 20`);
  // No putt on any hole rolls on for the full 20 seconds
  for (const h of G.HOLES) for (let d = 0; d < 360; d += 15) for (const p of [5, 40, 100]) {
    const r = G.roll(h, h.tee, ...G.velocity({ x: Math.round(Math.cos((d * Math.PI) / 180) * 65536), y: Math.round(Math.sin((d * Math.PI) / 180) * 65536), p }));
    assert.ok(r.steps < G.HZ * 8, `${h.name} ${d}° power ${p}: ${(r.steps / G.HZ).toFixed(1)}s`);
  }
});

test('every new hole can be played: a careful putter holes out in about par, long and crazy ones included', () => {
  for (const h of G.HOLES.slice(6)) {
    let at = h.tee, k = 0, sunk = false;
    while (!sunk && k < G.limitOf(h)) { const r = G.roll(h, at, ...G.velocity(careful(h, at))); at = r.at; sunk = r.sunk; k++; }
    assert.ok(sunk, `${h.name}: holed`);
    assert.ok(k <= h.par + 1, `${h.name}: ${k} strokes, par ${h.par}`);
  }
});

test('courses: 3 or 4 different holes in a random order, from all thirty-one, never two crazy ones; odd ones refused', () => {
  let seed = 3; const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x80000000);
  const sizes = new Set(), seen = new Set();
  for (let i = 0; i < 300; i++) {
    const c = G.pickCourse(rnd);
    assert.ok(G.validCourse(c), JSON.stringify(c));
    assert.ok(c.length === 3 || c.length === 4);
    sizes.add(c.length); c.forEach((h) => seen.add(h));
    assert.ok(c.filter((h) => G.HOLES[h].par >= G.CRAZY).length <= 1, `at most one crazy hole: ${c}`);
  }
  assert.deepEqual([...sizes].sort(), [3, 4]);
  assert.equal(seen.size, 31, 'every hole comes up');
  assert.ok(G.validCourse(G.pickCourse()), 'with Math.random too');
  assert.ok(G.pickCourse(() => 0.999999).every((h) => h < 31), 'never past the last hole');
  for (const bad of [null, [], [1, 2], [1, 1, 2], [0, 1, 31], [0, 1, -1], [0, 1, 2.5], '012', [0, 1, 2, 3, 4, 5, 6]]) assert.equal(G.validCourse(bad), false, JSON.stringify(bad));
  assert.equal(G.validCourse(G.CLASSIC), true, 'the 2.0 six');
});

test('a game plays its own course, hole by hole in that order', () => {
  const course = [9, 2, 11];
  let s = G.newGame(course);
  assert.equal(G.holeOf(s).name, 'Side slope');
  assert.deepEqual(s.at, [G.HOLES[9].tee, G.HOLES[9].tee]);
  const seen = [G.holeOf(s).name];
  while (!G.over(s)) { const h = s.hole; s = G.play(s, careful(G.holeOf(s), s.at[s.next - 1])); if (!G.over(s) && s.hole !== h) seen.push(G.holeOf(s).name); }
  assert.deepEqual(seen, ['Side slope', 'The block', 'Moguls']);
  assert.equal(s.strokes[0].length, 3);
  assert.ok(s.draw, 'the same putts: a draw');
  assert.equal(G.parOf(course), 3 + 2 + 2);
});

test('on your own: one player, the round ends after the last hole, scored against par; replays checked', () => {
  const course = [6, 7, 0];
  let s = G.newGame(course, 1);
  assert.equal(s.at.length, 1);
  const moves = [];
  s = G.play(s, up(3)); moves.push(up(3));
  assert.equal(s.next, 1, 'always your putt');
  assert.equal(G.toPar(s), 0, 'nothing finished yet');
  while (!G.over(s)) { const m = careful(G.holeOf(s), s.at[0]); moves.push(m); s = G.play(s, m); }
  assert.ok(s.end && s.winner === 0 && !s.draw, 'over, with nobody to beat');
  assert.equal(G.toPar(s), G.total(s, 1) - G.parOf(course));
  assert.deepEqual(G.checkRound(course, moves), { strokes: G.total(s, 1), par: 7, score: G.total(s, 1) - 7 });
  assert.equal(G.checkRound(course, moves.slice(0, -1)), null, 'not finished');
  assert.equal(G.checkRound(course, [...moves, up(5)]), null, 'putts after the end');
  assert.equal(G.checkRound([6, 7, 0, 1, 2], moves), null, 'more than 4 holes');
  assert.equal(G.checkRound([6, 6, 0], moves), null, 'the same hole twice');
  assert.equal(G.checkRound(course, moves.map((m, i) => (i === 1 ? { ...m, p: 0 } : m))), null, 'a putt that isn’t allowed');
  // Taps all the way round: picked up on every hole, 6 each
  let t = G.newGame(course, 1); const taps = [];
  while (!G.over(t)) { taps.push(up(1)); t = G.play(t, up(1)); }
  assert.deepEqual(G.checkRound(course, taps), { strokes: 18, par: 7, score: 11 });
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

test('on screen: height lines and a key on holes with slopes, and a putt’s playback never asks for a frame before the first', () => {
  const view = fs.readFileSync(new URL('../public/js/golfview.js', import.meta.url), 'utf8');
  assert.match(view, /paintSlopes\(c, hole\);/, 'slopes drawn on the green, under the walls and sand');
  assert.match(view, /Light rings: a hill\. The ball rolls off it\./);
  assert.match(view, /Dark rings: a dip\. The ball rolls into it\./);
  assert.match(view, /Lines and arrows: a slope\./);
  assert.match(view, /keyEl\.hidden = !key;/, 'no key on a flat hole');
  // 2.0's playback could ask for frame -1 when the first animation frame's time came a moment before the
  // putt started: no position, an error drawing it, and the putt stuck so nobody could putt next
  assert.match(view, /const i = Math\.max\(0, Math\.min\(r\.frames\.length \/ 2 - 1, Math\.floor\(\(\(t - anim\.start\) \/ 1000\) \* 60\)\)\);/);
});

test('putting near the edge of the screen: full power needs no more pull than the room there is (TA-63)', async () => {
  const { roomToEdge, powerFor, EDGE_GAP, EDGE_GAP_BOTTOM, MIN_FULL } = await import('../public/js/golfview.js');
  const W = 393, H = 852, full = 0.36 * 540; // an iPhone 15 Pro, a course 540 px tall: 194 px for full power
  // In the middle, pulling down: plenty of room, so the same as before
  assert.equal(roomToEdge(196, 300, 0, 1, W, H), H - EDGE_GAP_BOTTOM - 300);
  assert.equal(powerFor(full / 2, full, roomToEdge(196, 300, 0, 1, W, H)), 50, 'half the pull, half the power');
  // On the ball at the tee, 120 px above the bottom: pulling straight down to the edge is full power
  const room = roomToEdge(196, H - 120, 0, 1, W, H);
  assert.equal(room, 120 - EDGE_GAP_BOTTOM);
  assert.equal(powerFor(room, full, room), 100, 'reaching the edge (less its margin) is full power');
  assert.equal(powerFor(room / 2, full, room), 50, 'and it scales in between, so it can be set finely');
  assert.ok(powerFor(room, full, Infinity) < 50, 'before: the same pull was under half power');
  // Pulling sideways or up from there has room again
  assert.equal(roomToEdge(196, H - 120, 0, -1, W, H), H - 120 - EDGE_GAP);
  assert.equal(roomToEdge(300, 400, 1, 0, W, H), W - EDGE_GAP - 300);
  assert.equal(roomToEdge(196, 700, Math.SQRT1_2, Math.SQRT1_2, W, H), Math.min(W - EDGE_GAP - 196, H - EDGE_GAP_BOTTOM - 700) / Math.SQRT1_2, 'diagonally: whichever edge comes first');
  // Right at the edge it isn't all-or-nothing: full power still needs at least MIN_FULL
  assert.equal(powerFor(MIN_FULL / 2, full, 5), 50);
  assert.equal(roomToEdge(5, 5, -1, 0, W, H), 0, 'past the margin already: no room');
  const view = fs.readFileSync(new URL('../public/js/golfview.js', import.meta.url), 'utf8');
  assert.match(view, /power = powerFor\(d, full, d \? roomToEdge\(drag\.x, drag\.y, -dx \/ d, -dy \/ d, w, h\) : full\);/, 'the drag uses it');
  assert.match(view, /const text = p >= G\.MAX_POWER \? 'Full' : `\$\{Math\.round\(p\)\}%`;/, 'and shows the power while dragging');
});

test('long holes: picked up after par + 3 strokes there, and still after 6 on every hole up to par 3', () => {
  for (const h of G.HOLES) assert.equal(G.limitOf(h), h.par <= 3 ? 6 : h.par + 3, h.name);
  assert.deepEqual(G.HOLES.filter((h) => h.par >= G.CRAZY).map((h) => [h.name, h.par, G.limitOf(h)]), [['The spiral', 7, 10], ['The gauntlet', 8, 11]]);
  // Tapping round the gauntlet: picked up after 11, not 6
  const gauntlet = G.HOLES.findIndex((h) => h.name === 'The gauntlet');
  let s = G.newGame([gauntlet, 0, 1], 1);
  for (let i = 0; i < 6; i++) s = G.play(s, up(1));
  assert.equal(s.hole, 0, 'still on it after 6');
  for (let i = 0; i < 5; i++) s = G.play(s, up(1));
  assert.equal(s.hole, 1, 'picked up after 11');
  assert.equal(s.last.picked, true);
  assert.deepEqual(s.strokes[0], [11]);
  // A round on your own can have that many putts
  const taps = Array.from({ length: 11 + 6 + 6 }, () => up(1));
  assert.deepEqual(G.checkRound([gauntlet, 0, 1], taps), { strokes: 23, par: 13, score: 10 });
  assert.equal(G.checkRound([gauntlet, 0, 1], [...taps, up(1)]), null, 'not one more');
});
