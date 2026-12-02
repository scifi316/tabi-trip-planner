// Mini golf (2.1): short holes, putted in turns. Players take turns putting on the same hole (the balls
// don't hit each other); a ball still out after 6 strokes is picked up and scores 6. When everyone is
// done the next hole starts, and whoever took fewer strokes goes first on it. Fewest strokes after the
// last hole wins; the same number is a draw.
//
// 2.1.0: twenty-four holes, and each game plays 3 or 4 of them picked at random (its course). The first six
// holes are the 2.0 course: a game started before 2.1.0 has no course of its own and plays those six.
// The new holes have hills, dips and a tilted green. On your own, a round is 3 or 4 random holes too,
// scored against par.
//
// Like pool, everything is whole numbers, so every phone and the server roll a putt to exactly the
// same spot. Walls are straight and square to the course (so a bounce just turns a direction round),
// the sand slows the ball down, and slopes pull it downhill.
import { isqrt, hashInts } from './pool.js';

export const S = 1024;                 // one course unit
export const W = 60 * S, H = 100 * S;  // the course, upright
export const R = 1200;                 // the ball's radius
export const CUP = 2000;               // the cup's: the ball drops when its middle is over it, slowly enough
export const HZ = 120;                 // steps a second
export const FRAME_EVERY = 2;          // a frame for playing back every 2 steps: 60 a second
export const MAX_STEPS = HZ * 20;      // a putt can't roll longer than 20 seconds
export const MAX_POWER = 100;
export const DIR_MAX = 65536;          // a putt's direction is a whole-number vector, each part within ±65536
export const MAX_STROKES = 6;
const SPEED_MIN = 40, SPEED_MAX = 720; // units a step, for power 1 and 100
const ROLL = 2, SAND = 15;             // speed lost each step: on the green, in sand (so full power rolls about 125 units)
const BOUNCE = 13;                     // speed kept off a wall, in 16ths
const SINK2 = 240 * 240;               // slower than this over the cup and it drops in (it would have stopped within about 14 units)
const FINE = 256;                      // slopes pull in 256ths of a unit a step, a step: gentle ones add up over a few steps

const div = (a, b) => Math.trunc(a / b);
const u = (a) => a.map((v) => v * S);

// The holes: rectangles [x0, y0, x1, y1] in course units. Walls are anything solid (blocks, and the
// out-of-bounds parts of a shaped hole); sand slows the ball.
// Slopes (2.1.0):
//   hills [x, y, r, k]: a round bump (k above 0) or dip (k below 0) of radius r. Its steepest part, a
//     little over half way out, pulls the ball k 256ths of a unit a step, a step: off a bump, into a dip.
//     Its height is k(1 - d²/r²)² at distance d from the middle, so the pull needs no square roots.
//   tilts [x0, y0, x1, y1, ax, ay]: a part of the green tilted one way, pulling the ball (ax, ay).
// The grass holds a stopped ball against a pull up to 512 (ROLL); anything steeper and it rolls on.
export const HOLES = [
  // The 2.0 course
  { name: 'Straight', par: 2, tee: [30, 88], cup: [30, 14], walls: [], sand: [] },
  { name: 'Dogleg', par: 3, tee: [12, 88], cup: [48, 14], walls: [[0, 0, 36, 72]], sand: [] },
  { name: 'The block', par: 2, tee: [30, 90], cup: [30, 12], walls: [[20, 42, 40, 56]], sand: [] },
  { name: 'Zigzag', par: 3, tee: [50, 90], cup: [10, 10], walls: [[0, 62, 40, 66], [20, 32, 60, 36]], sand: [] },
  { name: 'Bunker', par: 3, tee: [30, 90], cup: [30, 16], walls: [[16, 22, 22, 28], [38, 22, 44, 28]], sand: [[10, 40, 50, 56]] },
  { name: 'The shelf', par: 3, tee: [10, 90], cup: [48, 12], walls: [[0, 0, 26, 60], [40, 26, 60, 32]], sand: [] },
  // 2.1.0: hills, dips and a tilt
  { name: 'The hump', par: 2, tee: [24, 90], cup: [38, 12], walls: [], sand: [], hills: [[30, 50, 17, 1500]] },
  { name: 'The bowl', par: 2, tee: [14, 90], cup: [36, 20], walls: [[0, 52, 25, 57], [35, 52, 60, 57]], sand: [], hills: [[36, 20, 11, -900]] },
  { name: 'Twin peaks', par: 2, tee: [48, 90], cup: [12, 14], walls: [], sand: [], hills: [[14, 50, 13, 1600], [46, 50, 13, 1600]] },
  { name: 'Side slope', par: 3, tee: [12, 90], cup: [46, 14], walls: [[26, 46, 60, 50]], sand: [], tilts: [[0, 24, 60, 76, -400, 0]] },
  { name: 'The volcano', par: 3, tee: [30, 90], cup: [30, 26], walls: [], sand: [[4, 56, 20, 66], [40, 56, 56, 66]], hills: [[30, 26, 12, 2100]] },
  { name: 'Moguls', par: 3, tee: [20, 92], cup: [42, 10], walls: [], sand: [], hills: [[17, 30, 9, 1400], [43, 30, 9, 1400], [30, 49, 9, 1400], [17, 68, 9, 1400], [43, 68, 9, 1400]] },
  // 2.1.0, eight more (TA-62)
  { name: 'The gully', par: 2, tee: [8, 92], cup: [30, 12], walls: [], sand: [], tilts: [[0, 20, 30, 80, 350, 0], [30, 20, 60, 80, -350, 0]] },
  { name: 'Island', par: 2, tee: [30, 90], cup: [30, 22], walls: [], sand: [[14, 8, 46, 12], [14, 12, 18, 36], [42, 12, 46, 36], [14, 32, 25, 36], [35, 32, 46, 36]], hills: [[30, 22, 9, 900]] },
  { name: 'Switchback', par: 3, tee: [8, 92], cup: [52, 14], walls: [[0, 66, 40, 70], [20, 40, 60, 44]], sand: [], tilts: [[0, 44, 60, 66, -300, 0]] },
  { name: 'The crater', par: 3, tee: [30, 90], cup: [30, 26], walls: [[14, 38, 46, 42], [14, 16, 18, 38], [42, 16, 46, 38]], sand: [], hills: [[30, 26, 11, -1000]] },
  { name: 'S-bend', par: 2, tee: [50, 92], cup: [12, 12], walls: [], sand: [], tilts: [[0, 20, 60, 50, 400, 0], [0, 50, 60, 80, -400, 0]] },
  { name: 'Pinball', par: 3, tee: [30, 92], cup: [30, 10], walls: [[12, 28, 16, 32], [28, 22, 32, 26], [44, 28, 48, 32], [20, 44, 24, 48], [36, 44, 40, 48], [12, 60, 16, 64], [28, 54, 32, 58], [44, 60, 48, 64]], sand: [] },
  { name: 'Downhill', par: 2, tee: [30, 90], cup: [44, 16], walls: [[20, 46, 40, 50]], sand: [[32, 4, 56, 9]], tilts: [[0, 24, 60, 84, 0, -380]] },
  { name: 'The saddle', par: 2, tee: [12, 92], cup: [48, 12], walls: [], sand: [], hills: [[14, 48, 12, 1300], [46, 48, 12, 1300], [30, 30, 9, -900], [30, 66, 9, -900]] },
  // 2.1.0, four more (TA-65)
  { name: 'Uphill', par: 2, tee: [30, 90], cup: [42, 14], walls: [[36, 50, 60, 54]], sand: [], tilts: [[0, 22, 60, 82, 0, 380]] },
  { name: 'Corner pocket', par: 2, tee: [8, 92], cup: [54, 8], walls: [[0, 24, 46, 28]], sand: [[50, 36, 60, 46]], hills: [[44, 11, 7, -1000]] },
  { name: 'Ring road', par: 3, tee: [30, 92], cup: [30, 20], walls: [[18, 30, 42, 44]], sand: [[2, 30, 16, 44]], tilts: [[44, 26, 60, 48, 0, 300]] },
  { name: 'Hill and dale', par: 2, tee: [14, 92], cup: [46, 10], walls: [], sand: [], hills: [[22, 72, 9, 1300], [30, 52, 9, -1100], [38, 32, 9, 1300]] },
].map((h) => ({
  ...h, tee: u(h.tee), cup: u(h.cup), walls: h.walls.map(u), sand: h.sand.map(u),
  // Each hill in units, with what its pull is worked out from: its radius squared, and 2.598k (the
  // steepest pull of (1 - d²/r²)(d/r) is 0.385 of its scale)
  hills: (h.hills || []).map(([x, y, r, k]) => ({ x: x * S, y: y * S, r: r * S, r2: r * S * r * S, a: div(k * 2598, 1000), k })),
  tilts: (h.tilts || []).map(([x0, y0, x1, y1, ax, ay]) => ({ x0: x0 * S, y0: y0 * S, x1: x1 * S, y1: y1 * S, ax, ay })),
}));
export const CLASSIC = [0, 1, 2, 3, 4, 5];   // the 2.0 course: games with no course of their own
export const parOf = (course) => course.reduce((a, i) => a + HOLES[i].par, 0);
export const PAR = parOf(CLASSIC);
export const sloped = (hole) => hole.hills.length > 0 || hole.tilts.length > 0;

// A course for a new game: 3 or 4 different holes in a random order. `random` gives numbers from 0 to 1.
export function pickCourse(random = Math.random) {
  const left = HOLES.map((_, i) => i), out = [];
  const n = random() < 0.5 ? 3 : 4;
  while (out.length < n) out.push(left.splice(Math.min(left.length - 1, Math.floor(random() * left.length)), 1)[0]);
  return out;
}
// A course from a phone or the database: 3 to 6 different holes that exist
export function validCourse(c) {
  return Array.isArray(c) && c.length >= 3 && c.length <= 6 && c.every((i) => Number.isInteger(i) && i >= 0 && i < HOLES.length) && new Set(c).size === c.length;
}

// ---------- rolling a putt ----------
export function blocked(hole, x, y) {
  if (x < R || x > W - R || y < R || y > H - R) return true;
  for (const [x0, y0, x1, y1] of hole.walls) if (x > x0 - R && x < x1 + R && y > y0 - R && y < y1 + R) return true;
  return false;
}
export const inSand = (hole, x, y) => hole.sand.some(([x0, y0, x1, y1]) => x >= x0 && x <= x1 && y >= y0 && y <= y1);
export const speedOf = (p) => SPEED_MIN + div((SPEED_MAX - SPEED_MIN) * (p - 1), MAX_POWER - 1);
export function velocity(shot) {
  const len = isqrt(shot.x * shot.x + shot.y * shot.y) || 1, sp = speedOf(shot.p);
  return [div(shot.x * sp, len), div(shot.y * sp, len)];
}

// How the slopes pull a ball at (x, y), in 256ths of a unit a step, a step. A wall the ball is resting
// against takes the part of the pull into it, so a ball rolled against a wall stays there.
export function pull(hole, x, y) {
  let gx = 0, gy = 0;
  for (const h of hole.hills) {
    const dx = x - h.x, dy = y - h.y, q = h.r2 - (dx * dx + dy * dy);
    if (q <= 0) continue;
    const qn = div(q * 4096, h.r2); // how far in, 0 at the edge to 4096 in the middle
    gx += div(h.a * qn * dx, 4096 * h.r);
    gy += div(h.a * qn * dy, 4096 * h.r);
  }
  for (const t of hole.tilts) if (x >= t.x0 && x <= t.x1 && y >= t.y0 && y <= t.y1) { gx += t.ax; gy += t.ay; }
  if (gx && blocked(hole, x + Math.sign(gx) * 64, y)) gx = 0;
  if (gy && blocked(hole, x, y + Math.sign(gy) * 64)) gy = 0;
  return [gx, gy];
}
// How high the green is at (x, y), for drawing: hills and dips only (a tilt is drawn by its direction)
export function height(hole, x, y) {
  let z = 0;
  for (const h of hole.hills) {
    const d2 = (x - h.x) ** 2 + (y - h.y) ** 2;
    if (d2 < h.r2) z += h.k * (1 - d2 / h.r2) ** 2;
  }
  return z;
}

// Roll from `start` with velocity (vx, vy). Each step moves in pieces no longer than half the ball, one
// direction at a time, so a wall turns round just the part of the movement that hit it. On a flat hole
// this is exactly the 2.0 rolling: slopes only add to it.
export function roll(hole, start, vx, vy, { record = false } = {}) {
  let x = start[0], y = start[1], sunk = false, steps = 0, bounces = 0;
  let fx = 0, fy = 0; // the slopes' pull not yet added to the speed
  const frames = record ? [x, y] : null;
  const [cx, cy] = hole.cup;
  const slopes = sloped(hole);
  for (; steps < MAX_STEPS; steps++) {
    const big = Math.max(Math.abs(vx), Math.abs(vy)), half = R >> 1;
    const n = Math.max(1, div(big + half - 1, half));
    for (let k = 0; k < n; k++) {
      const dx = div(vx * (k + 1), n) - div(vx * k, n), dy = div(vy * (k + 1), n) - div(vy * k, n);
      if (dx) { if (blocked(hole, x + dx, y)) { vx = -div(vx * BOUNCE, 16); bounces++; } else x += dx; }
      if (dy) { if (blocked(hole, x, y + dy)) { vy = -div(vy * BOUNCE, 16); bounces++; } else y += dy; }
      const ox = x - cx, oy = y - cy;
      if (ox * ox + oy * oy < CUP * CUP && vx * vx + vy * vy < SINK2) { sunk = true; x = cx; y = cy; break; }
    }
    if (sunk) break;
    // Rolling resistance: the same speed lost every step, whichever way it's going
    const grip = inSand(hole, x, y) ? SAND : ROLL;
    const sp = isqrt(vx * vx + vy * vy), left = sp - grip;
    if (record && steps % FRAME_EVERY === FRAME_EVERY - 1) frames.push(x, y);
    const [gx, gy] = slopes ? pull(hole, x, y) : [0, 0];
    if (left <= 0) {
      // Stopped, unless it's on a slope steeper than the grass can hold
      if (gx * gx + gy * gy <= grip * grip * FINE * FINE) { steps++; break; }
      vx = 0; vy = 0;
    } else { vx = div(vx * left, sp); vy = div(vy * left, sp); }
    if (slopes) {
      fx += gx; fy += gy;
      const ix = div(fx, FINE), iy = div(fy, FINE);
      vx += ix; vy += iy; fx -= ix * FINE; fy -= iy * FINE;
    }
  }
  if (record) frames.push(x, y);
  return { at: [x, y], sunk, steps, bounces, frames };
}

// ---------- the game ----------
// `course`: which holes, in order. `players`: 2, or 1 on your own.
export function newGame(course = CLASSIC, players = 2) {
  const tee = HOLES[course[0]].tee;
  const each = (f) => Array.from({ length: players }, f);
  return { course: course.slice(), hole: 0, at: each(() => tee.slice()), strokes: each(() => []), done: each(() => false), lead: 1, next: 1, winner: 0, draw: false, end: false, last: null, n: 0 };
}
export const holeOf = (s, i = s.hole) => HOLES[s.course[i]];
export const over = (s) => s.end || s.winner !== 0 || s.draw;
export const total = (s, p) => s.strokes[p - 1].reduce((a, b) => a + (b || 0), 0);
export const onHole = (s, p) => s.strokes[p - 1][s.hole] || 0;
// Strokes against par on the holes finished so far (on your own: the round's score, lower is better)
export function toPar(s, p = 1) {
  let d = 0;
  s.strokes[p - 1].forEach((k, i) => { if (k && (i < s.hole || s.done[p - 1] || over(s))) d += k - holeOf(s, i).par; });
  return d;
}

export function parse(m) {
  if (!m || typeof m !== 'object') return null;
  const int = (v, lo, hi) => Number.isInteger(v) && v >= lo && v <= hi;
  if (!int(m.x, -DIR_MAX, DIR_MAX) || !int(m.y, -DIR_MAX, DIR_MAX) || (m.x === 0 && m.y === 0) || !int(m.p, 1, MAX_POWER)) return null;
  return { x: m.x, y: m.y, p: m.p };
}
export const illegal = (s, shot) => (over(s) ? 'The game is over.' : !parse(shot) ? 'That putt isn’t allowed.' : '');
export const legal = (s, shot) => !illegal(s, shot);

// A putt by whoever's turn it is: where it ends up, and what happens next
export function putt(s, shot, { record = false } = {}) {
  const p = s.next, hole = holeOf(s), two = s.at.length === 2;
  const [vx, vy] = velocity(shot);
  const r = roll(hole, s.at[p - 1], vx, vy, { record });
  const t = { ...s, at: s.at.map((a) => a.slice()), strokes: s.strokes.map((x) => x.slice()), done: s.done.slice(), n: s.n + 1 };
  const k = (t.strokes[p - 1][t.hole] || 0) + 1;
  t.strokes[p - 1][t.hole] = k;
  t.at[p - 1] = r.at;
  const picked = !r.sunk && k >= MAX_STROKES;
  if (r.sunk || picked) t.done[p - 1] = true;
  t.last = { p, hole: s.hole, sunk: r.sunk, picked, strokes: k };
  if (t.done.every(Boolean)) {
    if (t.hole === t.course.length - 1) { // the last hole: fewest strokes wins
      t.end = true;
      if (two) {
        const a = total(t, 1), b = total(t, 2);
        if (a === b) t.draw = true; else t.winner = a < b ? 1 : 2;
      }
    } else { // next hole: fewer strokes on this one goes first (the same: whoever went first)
      if (two) {
        const a = t.strokes[0][t.hole], b = t.strokes[1][t.hole];
        t.lead = a < b ? 1 : b < a ? 2 : t.lead;
      }
      t.hole++;
      const tee = holeOf(t).tee;
      t.at = t.at.map(() => tee.slice());
      t.done = t.done.map(() => false);
      t.next = t.lead;
    }
  } else if (two) {
    t.next = t.done[2 - p] ? p : 3 - p; // the other player, unless they're done on this hole
  }
  return { s: t, r };
}
export const play = (s, shot) => putt(s, shot).s;
export const current = (moves, course = CLASSIC, players = 2) => moves.reduce((s, m) => { const shot = parse(m); return shot && !over(s) ? play(s, shot) : s; }, newGame(course, players));
export const stored = (shot) => ({ x: shot.x, y: shot.y, p: shot.p });
export const hash = (s) => hashInts([s.hole, s.next, ...s.at.flat(), ...s.strokes.flat().map((v) => v || 0)]);

// A round on your own, checked: every putt allowed, and the round finished with the last one.
// Returns { strokes, par, score } (score: strokes against par), or null.
export function checkRound(course, moves) {
  if (!validCourse(course) || course.length > 4 || !Array.isArray(moves) || !moves.length || moves.length > course.length * MAX_STROKES) return null;
  let s = newGame(course, 1);
  for (const m of moves) {
    const shot = parse(m);
    if (!shot || over(s)) return null;
    s = play(s, shot);
  }
  if (!over(s)) return null;
  const strokes = total(s, 1), par = parOf(course);
  return { strokes, par, score: strokes - par };
}
