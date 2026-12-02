// Mini golf (2.1): two players, six short holes. Players take turns putting on the same hole (the
// balls don't hit each other); a ball still out after 6 strokes is picked up and scores 6. When both
// are done the next hole starts, and whoever took fewer strokes goes first on it. Fewest strokes
// after six holes wins; the same number is a draw.
//
// Like pool, everything is whole numbers, so every phone and the server roll a putt to exactly the
// same spot. Walls are straight and square to the course (so a bounce just turns a direction round),
// and the sand slows the ball down.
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

const div = (a, b) => Math.trunc(a / b);
const u = (a) => a.map((v) => v * S);

// The course: rectangles [x0, y0, x1, y1] in course units. Walls are anything solid (blocks, and the
// out-of-bounds parts of a shaped hole); sand slows the ball.
export const HOLES = [
  { name: 'Straight', par: 2, tee: [30, 88], cup: [30, 14], walls: [], sand: [] },
  { name: 'Dogleg', par: 3, tee: [12, 88], cup: [48, 14], walls: [[0, 0, 36, 72]], sand: [] },
  { name: 'The block', par: 2, tee: [30, 90], cup: [30, 12], walls: [[20, 42, 40, 56]], sand: [] },
  { name: 'Zigzag', par: 3, tee: [50, 90], cup: [10, 10], walls: [[0, 62, 40, 66], [20, 32, 60, 36]], sand: [] },
  { name: 'Bunker', par: 3, tee: [30, 90], cup: [30, 16], walls: [[16, 22, 22, 28], [38, 22, 44, 28]], sand: [[10, 40, 50, 56]] },
  { name: 'The shelf', par: 3, tee: [10, 90], cup: [48, 12], walls: [[0, 0, 26, 60], [40, 26, 60, 32]], sand: [] },
].map((h) => ({ ...h, tee: u(h.tee), cup: u(h.cup), walls: h.walls.map(u), sand: h.sand.map(u) }));
export const PAR = HOLES.reduce((a, h) => a + h.par, 0);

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

// Roll from `start` with velocity (vx, vy). Each step moves in pieces no longer than half the ball, one
// direction at a time, so a wall turns round just the part of the movement that hit it.
export function roll(hole, start, vx, vy, { record = false } = {}) {
  let x = start[0], y = start[1], sunk = false, steps = 0, bounces = 0;
  const frames = record ? [x, y] : null;
  const [cx, cy] = hole.cup;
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
    const sp = isqrt(vx * vx + vy * vy), left = sp - (inSand(hole, x, y) ? SAND : ROLL);
    if (record && steps % FRAME_EVERY === FRAME_EVERY - 1) frames.push(x, y);
    if (left <= 0) { steps++; break; }
    vx = div(vx * left, sp); vy = div(vy * left, sp);
  }
  if (record) frames.push(x, y);
  return { at: [x, y], sunk, steps, bounces, frames };
}

// ---------- the game ----------
export function newGame() {
  const tee = HOLES[0].tee;
  return { hole: 0, at: [tee.slice(), tee.slice()], strokes: [[], []], done: [false, false], lead: 1, next: 1, winner: 0, draw: false, last: null, n: 0 };
}
export const over = (s) => s.winner !== 0 || s.draw;
export const total = (s, p) => s.strokes[p - 1].reduce((a, b) => a + (b || 0), 0);
export const onHole = (s, p) => s.strokes[p - 1][s.hole] || 0;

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
  const p = s.next, hole = HOLES[s.hole];
  const [vx, vy] = velocity(shot);
  const r = roll(hole, s.at[p - 1], vx, vy, { record });
  const t = { ...s, at: s.at.map((a) => a.slice()), strokes: s.strokes.map((x) => x.slice()), done: s.done.slice(), n: s.n + 1 };
  const k = (t.strokes[p - 1][t.hole] || 0) + 1;
  t.strokes[p - 1][t.hole] = k;
  t.at[p - 1] = r.at;
  const picked = !r.sunk && k >= MAX_STROKES;
  if (r.sunk || picked) t.done[p - 1] = true;
  t.last = { p, hole: s.hole, sunk: r.sunk, picked, strokes: k };
  if (t.done[0] && t.done[1]) {
    if (t.hole === HOLES.length - 1) { // the last hole: fewest strokes wins
      const a = total(t, 1), b = total(t, 2);
      if (a === b) t.draw = true; else t.winner = a < b ? 1 : 2;
    } else { // next hole: fewer strokes on this one goes first (the same: whoever went first)
      const a = t.strokes[0][t.hole], b = t.strokes[1][t.hole];
      t.lead = a < b ? 1 : b < a ? 2 : t.lead;
      t.hole++;
      const tee = HOLES[t.hole].tee;
      t.at = [tee.slice(), tee.slice()];
      t.done = [false, false];
      t.next = t.lead;
    }
  } else {
    t.next = t.done[2 - p] ? p : 3 - p; // the other player, unless they're done on this hole
  }
  return { s: t, r };
}
export const play = (s, shot) => putt(s, shot).s;
export const current = (moves) => moves.reduce((s, m) => { const shot = parse(m); return shot && !over(s) ? play(s, shot) : s; }, newGame());
export const stored = (shot) => ({ x: shot.x, y: shot.y, p: shot.p });
export const hash = (s) => hashInts([s.hole, s.next, ...s.at.flat(), ...s.strokes.flat().map((v) => v || 0)]);
