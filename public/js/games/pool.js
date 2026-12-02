// Pool (8-ball): the physics and the rules, shared by the server (which runs every shot and keeps the
// result) and the app (which replays the same shot to animate it). TA-29, TA-33.
//
// Every browser and the server must end a shot with the balls in exactly the same places, so the
// simulation uses whole numbers only: no floating-point state, no Math.sin, cos or sqrt. Directions are
// sent as whole-number vectors, square roots are integer square roots, and the few products too big for
// exact whole-number maths (ball-on-ball contact) use BigInt. + - * / on whole numbers below 2^53 give
// the same answer in every JavaScript engine, so the same shot gives the same hash everywhere.
//
// Units: the ball radius is 65536. The playing area (cushion to cushion) is 56 by 28 radii, with (0, 0)
// at the top-left corner pocket. Time moves in fixed steps, 480 a second.

export const R = 65536;
export const D = 2 * R;
export const L = 56 * R;
export const W = 28 * R;
export const HZ = 480;
export const FRAME_EVERY = 4;           // animation frames: every 4 steps, 120 a second
export const MAX_STEPS = HZ * 30;       // a shot can't run longer than 30 seconds
export const HEAD_X = L / 4;            // the head string: the break is taken from behind it
export const FOOT = [L * 3 / 4, W / 2]; // the foot spot: the front of the rack
export const MAX_POWER = 100;
export const DIR_MAX = 65536;           // a shot's direction is a whole-number vector, each part within ±65536

const ROLL = 6;                         // rolling friction: speed lost each step, in units per step
const SPEED_MIN = 300, SPEED_MAX = 18000; // units per step at power 1 and 100 (full power: about 2.4 table lengths a second)
const BREAK_BOOST = 2;                  // the break is hit twice as hard, so the rack spreads
const CUSH = [4, 5];                    // cushions keep 4/5 of the speed into them…
const CUSH_ALONG = [63, 64];            // …and almost all of the speed along them
const JAW = [7, 4];                     // pocket jaws: 1 + restitution (3/4)
const KISS = [39n, 40n];                // ball on ball: (1 + restitution) / 2, restitution 0.95
const FRAC = 65536;                     // fractions of a step, for the moment two balls touch

// Pockets: centres and how close a ball's centre must come to drop. Cushions stop CORNER_GAP short of
// each corner and SIDE_GAP either side of the middle pockets; those ends are the jaws.
const CORNER_GAP = Math.round(R * 2.8), SIDE_GAP = Math.round(R * 2.1);
const CORNER_IN = Math.round(R * 1.55), SIDE_IN = Math.round(R * 1.45);
export const POCKETS = [
  [0, 0, CORNER_IN], [L / 2, 0, SIDE_IN], [L, 0, CORNER_IN],
  [0, W, CORNER_IN], [L / 2, W, SIDE_IN], [L, W, CORNER_IN],
];
export const JAWS = [
  [CORNER_GAP, 0], [L / 2 - SIDE_GAP, 0], [L / 2 + SIDE_GAP, 0], [L - CORNER_GAP, 0],
  [CORNER_GAP, W], [L / 2 - SIDE_GAP, W], [L / 2 + SIDE_GAP, W], [L - CORNER_GAP, W],
  [0, CORNER_GAP], [0, W - CORNER_GAP], [L, CORNER_GAP], [L, W - CORNER_GAP],
];
// Where the long cushions are (x ranges) and the short ones (y range)
export const LONG_RAILS = [[CORNER_GAP, L / 2 - SIDE_GAP], [L / 2 + SIDE_GAP, L - CORNER_GAP]];
export const SHORT_RAIL = [CORNER_GAP, W - CORNER_GAP];

// ---------- whole-number helpers ----------
// floor(sqrt(n)) for 0 <= n < 2^53, by Newton's method on whole numbers
export function isqrt(n) {
  if (n < 2) return n > 0 ? n : 0;
  let x = 1;
  while (x * x <= n) x *= 2;
  for (;;) {
    const y = Math.floor((x + Math.floor(n / x)) / 2);
    if (y >= x) return x;
    x = y;
  }
}
function isqrtBig(n) {
  if (n < 2n) return n > 0n ? n : 0n;
  let x = 1n;
  while (x * x <= n) x *= 2n;
  for (;;) {
    const y = (x + n / x) / 2n;
    if (y >= x) return x;
    x = y;
  }
}
const div = (a, b) => Math.trunc(a / b); // whole-number division, rounding towards zero

// 32-bit FNV-1a over whole numbers: the hash every phone compares with the server's
export function hashInts(ints) {
  let h = 0x811c9dc5;
  for (const v of ints) {
    let n = v | 0;
    for (let k = 0; k < 4; k++) { h ^= n & 255; h = Math.imul(h, 0x01000193); n >>>= 8; }
    const hi = Math.floor(v / 4294967296) | 0; // values here fit in 32 bits, but keep anything larger distinct
    h ^= hi & 255; h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

// A small seeded random generator (whole-number maths only), for the rack's order
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return (t ^ (t >>> 14)) >>> 0;
  };
}

// ---------- balls ----------
// 0 is the cue ball, 1 to 7 solids, 8 the black, 9 to 15 stripes. A ball off the table is at (-1, -1).
export const SOLIDS = 1, STRIPES = 2;
export const groupOfBall = (n) => (n >= 1 && n <= 7 ? SOLIDS : n >= 9 && n <= 15 ? STRIPES : 0);
export const onTable = (b, n) => b[2 * n] >= 0;

const RACK_GAP = 32;                       // balls in the rack sit a hair apart
const ROW = 113520;                        // rack rows: just over D·√3/2 apart
function rack(seed) {
  const r = rng(seed || 1);
  const shuffle = (a) => { for (let i = a.length - 1; i > 0; i--) { const j = r() % (i + 1); [a[i], a[j]] = [a[j], a[i]]; } return a; };
  const solids = shuffle([1, 2, 3, 4, 5, 6, 7]), stripes = shuffle([9, 10, 11, 12, 13, 14, 15]);
  // The 8 in the middle of the third row, a solid and a stripe in the back corners, the rest mixed
  const corners = r() % 2 ? [solids.pop(), stripes.pop()] : [stripes.pop(), solids.pop()];
  const rest = shuffle([...solids, ...stripes]);
  const order = [];
  for (let slot = 0; slot < 15; slot++) order.push(slot === 4 ? 8 : slot === 10 ? corners[0] : slot === 14 ? corners[1] : rest.pop());
  const b = new Array(32).fill(-1);
  b[0] = HEAD_X; b[1] = W / 2;
  let slot = 0;
  for (let k = 0; k < 5; k++) {
    for (let i = 0; i <= k; i++) {
      const n = order[slot++];
      b[2 * n] = FOOT[0] + k * ROW;
      b[2 * n + 1] = FOOT[1] + (2 * i - k) * (R + RACK_GAP / 2);
    }
  }
  return b;
}

// ---------- the game ----------
// s = {
//   b: [x0, y0, … x15, y15],   ball positions (off the table: -1, -1)
//   next: 1 | 2,              who shoots: 1 is whoever broke (the game's `first`)
//   g: 0 | 1 | 2,             player 1's group: 0 open table, 1 solids, 2 stripes (player 2 has the other)
//   hand: 0 | 1 | 2,          ball in hand: 1 anywhere, 2 behind the head string (the break)
//   shots, winner: 0 | 1 | 2, why: how it ended,
//   last: what the last shot did, h: the hash,
//   v: 1 | 2,                 which physics: 2 has spin (games started from 1.8.22); 1 stays for games before
// }
export const VERSION = 2;
export function newGame(seed = 1, v = 1) {
  return seal({ v: v === 2 ? 2 : 1, b: rack(seed), next: 1, g: 0, hand: 2, shots: 0, winner: 0, why: '', last: null });
}
function seal(s) {
  const ints = [...s.b, s.next, s.g, s.hand, s.shots, s.winner];
  if (s.v === 2) ints.push(2); // version 1's hashes stay exactly as they were
  s.h = hashInts(ints);
  return s;
}
export const over = (s) => s.winner !== 0;
export const nextPlayer = (s) => s.next;
export const groupOf = (s, p) => (s.g === 0 ? 0 : p === 1 ? s.g : 3 - s.g);
// Balls of a group still on the table
export const left = (s, group) => {
  const out = [];
  for (let n = 1; n <= 15; n++) if (groupOfBall(n) === group && onTable(s.b, n)) out.push(n);
  return out;
};
// Is this player down to the 8?
export const onTheEight = (s, p) => { const g = groupOf(s, p); return g !== 0 && left(s, g).length === 0; };

// Power 1 to 100 → speed. How far a ball rolls goes with the square of its speed, so the soft end
// already has the finer control.
export const speedOf = (p) => SPEED_MIN + div((SPEED_MAX - SPEED_MIN) * (p - 1), MAX_POWER - 1);

// A shot as sent by a phone: { x, y } direction, p power, c [x, y] cue ball placement (ball in hand only),
// s [side, top] spin: where the tip hits, each from −100 to 100 within a circle (version 2 only)
export function parse(m) {
  if (!m || typeof m !== 'object') return null;
  const int = (v, lo, hi) => Number.isInteger(v) && v >= lo && v <= hi;
  if (!int(m.x, -DIR_MAX, DIR_MAX) || !int(m.y, -DIR_MAX, DIR_MAX) || (m.x === 0 && m.y === 0) || !int(m.p, 1, MAX_POWER)) return null;
  const shot = { x: m.x, y: m.y, p: m.p };
  if (m.c != null) {
    if (!Array.isArray(m.c) || m.c.length !== 2 || !int(m.c[0], 0, L) || !int(m.c[1], 0, W)) return null;
    shot.c = [m.c[0], m.c[1]];
  }
  if (m.s != null) {
    if (!Array.isArray(m.s) || m.s.length !== 2 || !int(m.s[0], -SPIN_MAX, SPIN_MAX) || !int(m.s[1], -SPIN_MAX, SPIN_MAX)
      || m.s[0] * m.s[0] + m.s[1] * m.s[1] > SPIN_MAX * SPIN_MAX) return null;
    if (m.s[0] || m.s[1]) shot.s = [m.s[0], m.s[1]];
  }
  return shot;
}

// Can the cue ball be put here? (ball in hand)
export function placeOk(s, x, y) {
  if (!Number.isInteger(x) || !Number.isInteger(y)) return false;
  if (x < R || x > L - R || y < R || y > W - R) return false;
  if (s.hand === 2 && x > HEAD_X) return false;
  for (const [px, py, pr] of POCKETS) if ((x - px) ** 2 + (y - py) ** 2 < (pr + R) ** 2) return false;
  if (mouthOf(x, y)) return false;
  for (let n = 1; n <= 15; n++) {
    if (!onTable(s.b, n)) continue;
    const dx = s.b[2 * n] - x, dy = s.b[2 * n + 1] - y;
    if (dx * dx + dy * dy < D * D) return false;
  }
  return true;
}

// Why this shot can't be taken, or '' if it can
export function illegal(s, shot) {
  if (over(s)) return 'This game is over.';
  if (!shot) return 'That shot isn’t allowed.';
  if (s.hand) {
    if (!shot.c) return 'Put the cue ball down first.';
    if (!placeOk(s, shot.c[0], shot.c[1])) return s.hand === 2 && shot.c[0] > HEAD_X ? 'Break from behind the line.' : 'The cue ball can’t go there.';
  } else if (shot.c) return 'You don’t have ball in hand.';
  return '';
}
export const legal = (s, shot) => !illegal(s, shot);

// ---------- physics ----------
const mouthOf = (x, y) => x + y < CORNER_GAP || L - x + y < CORNER_GAP || x + W - y < CORNER_GAP || L - x + W - y < CORNER_GAP
  || ((y < R / 2 || y > W - R / 2) && x > L / 2 - SIDE_GAP && x < L / 2 + SIDE_GAP);
function nearestPocket(x, y) {
  let best = 0, bd = Infinity;
  POCKETS.forEach(([px, py], i) => { const d = (x - px) ** 2 + (y - py) ** 2; if (d < bd) { bd = d; best = i; } });
  return best;
}

// Runs one shot from these positions, the cue ball struck at (vx, vy) units per step.
// Returns where everything stopped, what the cue ball hit first, whether any ball reached a cushion
// after that, the balls potted in order (with their pocket), and, if asked (record: true), frames for
// drawing: every FRAME_EVERY steps, all 32 coordinates.
export function simulate(start, vx0, vy0, { record = false } = {}) {
  const x = new Array(16), y = new Array(16), vx = new Array(16).fill(0), vy = new Array(16).fill(0), on = new Array(16);
  for (let n = 0; n < 16; n++) { x[n] = start[2 * n]; y[n] = start[2 * n + 1]; on[n] = x[n] >= 0; }
  vx[0] = vx0; vy[0] = vy0;
  let first = -1, contactStep = -1, railAfter = false, step = 0, collisions = 0;
  const potted = [], frames = record ? [] : null;
  const snap = () => { const f = new Int32Array(32); for (let n = 0; n < 16; n++) { f[2 * n] = on[n] ? x[n] : -1; f[2 * n + 1] = on[n] ? y[n] : -1; } frames.push(f); };
  if (record) snap();
  const cushion = () => { if (first >= 0) railAfter = true; };
  const pot = (n, pocket) => { on[n] = false; vx[n] = vy[n] = 0; potted.push({ n, pocket, step }); if (first >= 0) railAfter = true; };
  const DD = D * D;

  let moving = true;
  while (moving && step < MAX_STEPS) {
    step++;
    // Rolling: slow down, then move
    for (let n = 0; n < 16; n++) {
      if (!on[n] || (vx[n] === 0 && vy[n] === 0)) continue;
      const s = isqrt(vx[n] * vx[n] + vy[n] * vy[n]);
      if (s <= ROLL) { vx[n] = vy[n] = 0; continue; }
      vx[n] = div(vx[n] * (s - ROLL), s);
      vy[n] = div(vy[n] * (s - ROLL), s);
      x[n] += vx[n]; y[n] += vy[n];
    }
    // Pockets: a centre past the cushion line (only possible at a pocket's mouth) or close to a pocket
    for (let n = 0; n < 16; n++) {
      if (!on[n]) continue;
      const px = x[n], py = y[n];
      if (px > 2 * R && px < L - 2 * R && py > 2 * R && py < W - 2 * R) continue;
      // Past the cushion line (only possible at a pocket's mouth), past the line between a corner's two
      // jaws, or deep in a middle pocket's mouth: in. Otherwise in if close enough to the pocket's centre.
      if (px < 0 || px > L || py < 0 || py > W || mouthOf(px, py)) { pot(n, nearestPocket(px, py)); continue; }
      for (let k = 0; k < 6; k++) {
        const [qx, qy, qr] = POCKETS[k];
        if ((px - qx) ** 2 + (py - qy) ** 2 < qr * qr) { pot(n, k); break; }
      }
    }
    // Balls on balls: wind the pair back to the moment they touch, bounce, then finish the step
    for (let i = 0; i < 15; i++) {
      if (!on[i]) continue;
      for (let j = i + 1; j < 16; j++) {
        if (!on[j]) continue;
        let dx = x[j] - x[i], dy = y[j] - y[i];
        if (dx >= D || dx <= -D || dy >= D || dy <= -D) continue;
        const dd = dx * dx + dy * dy;
        if (dd >= DD) continue;
        const rvx = vx[j] - vx[i], rvy = vy[j] - vy[i];
        const dv = dx * rvx + dy * rvy;
        if (dv >= 0) continue; // already moving apart
        const vv = rvx * rvx + rvy * rvy;
        // How far back (in fractions of this step) they first touched: |d - v·t| = D
        const disc = BigInt(dv) * BigInt(dv) - BigInt(vv) * BigInt(dd - DD);
        let back = Number(((BigInt(dv) + isqrtBig(disc)) * BigInt(FRAC)) / BigInt(vv));
        back = back < 0 ? 0 : back > FRAC ? FRAC : back;
        x[i] -= div(vx[i] * back, FRAC); y[i] -= div(vy[i] * back, FRAC);
        x[j] -= div(vx[j] * back, FRAC); y[j] -= div(vy[j] * back, FRAC);
        dx = x[j] - x[i]; dy = y[j] - y[i];
        const nn = dx * dx + dy * dy || 1;
        const along = BigInt((vx[j] - vx[i]) * dx + (vy[j] - vy[i]) * dy); // < 0: closing
        const kx = Number((BigInt(dx) * along * KISS[0]) / (KISS[1] * BigInt(nn)));
        const ky = Number((BigInt(dy) * along * KISS[0]) / (KISS[1] * BigInt(nn)));
        vx[i] += kx; vy[i] += ky; vx[j] -= kx; vy[j] -= ky;
        x[i] += div(vx[i] * back, FRAC); y[i] += div(vy[i] * back, FRAC);
        x[j] += div(vx[j] * back, FRAC); y[j] += div(vy[j] * back, FRAC);
        collisions++;
        if (first < 0 && i === 0) { first = j; contactStep = step; }
      }
    }
    // Cushions, and the jaws at each pocket's mouth
    for (let n = 0; n < 16; n++) {
      if (!on[n]) continue;
      const px = x[n], py = y[n];
      const nearTop = py < R, nearBottom = py > W - R, nearLeft = px < R, nearRight = px > L - R;
      if (!nearTop && !nearBottom && !nearLeft && !nearRight) continue;
      const onLong = (px >= LONG_RAILS[0][0] && px <= LONG_RAILS[0][1]) || (px >= LONG_RAILS[1][0] && px <= LONG_RAILS[1][1]);
      const onShort = py >= SHORT_RAIL[0] && py <= SHORT_RAIL[1];
      let hit = false;
      if (nearTop && onLong && vy[n] < 0) { y[n] = 2 * R - py; vy[n] = div(-vy[n] * CUSH[0], CUSH[1]); vx[n] = div(vx[n] * CUSH_ALONG[0], CUSH_ALONG[1]); hit = true; }
      if (nearBottom && onLong && vy[n] > 0) { y[n] = 2 * (W - R) - py; vy[n] = div(-vy[n] * CUSH[0], CUSH[1]); vx[n] = div(vx[n] * CUSH_ALONG[0], CUSH_ALONG[1]); hit = true; }
      if (nearLeft && onShort && vx[n] < 0) { x[n] = 2 * R - px; vx[n] = div(-vx[n] * CUSH[0], CUSH[1]); vy[n] = div(vy[n] * CUSH_ALONG[0], CUSH_ALONG[1]); hit = true; }
      if (nearRight && onShort && vx[n] > 0) { x[n] = 2 * (L - R) - px; vx[n] = div(-vx[n] * CUSH[0], CUSH[1]); vy[n] = div(vy[n] * CUSH_ALONG[0], CUSH_ALONG[1]); hit = true; }
      for (const [jx, jy] of JAWS) {
        const dx = x[n] - jx, dy = y[n] - jy;
        if (dx >= R || dx <= -R || dy >= R || dy <= -R) continue;
        const dd = dx * dx + dy * dy;
        if (dd >= R * R || dd === 0) continue;
        const dv = vx[n] * dx + vy[n] * dy;
        if (dv >= 0) continue;
        vx[n] -= div(dv * dx * JAW[0], dd * JAW[1]);
        vy[n] -= div(dv * dy * JAW[0], dd * JAW[1]);
        const len = isqrt(dd) || 1;
        x[n] = jx + div(dx * R, len); y[n] = jy + div(dy * R, len);
        hit = true;
      }
      if (hit) cushion();
    }
    moving = false;
    for (let n = 0; n < 16; n++) if (on[n] && (vx[n] !== 0 || vy[n] !== 0)) { moving = true; break; }
    if (record && (step % FRAME_EVERY === 0 || !moving)) snap();
  }
  // Settle: balls that came to rest a hair inside each other (or against a cushion) are eased apart, so
  // every shot starts clean
  const clamp = (n) => {
    x[n] = x[n] < R ? R : x[n] > L - R ? L - R : x[n];
    y[n] = y[n] < R ? R : y[n] > W - R ? W - R : y[n];
  };
  for (let n = 0; n < 16; n++) if (on[n]) clamp(n);
  for (let pass = 0; pass < 12; pass++) {
    let moved = false;
    for (let i = 0; i < 15; i++) {
      if (!on[i]) continue;
      for (let j = i + 1; j < 16; j++) {
        if (!on[j]) continue;
        const dx = x[j] - x[i], dy = y[j] - y[i];
        if (dx >= D || dx <= -D || dy >= D || dy <= -D) continue;
        const dd = dx * dx + dy * dy;
        if (dd >= DD) continue;
        const len = isqrt(dd);
        if (len === 0) { x[j] += x[j] + D <= L - R ? D : -D; continue; }
        const push = div(D - len + 2, 2);
        const ox = div(dx * push, len), oy = div(dy * push, len);
        x[i] -= ox; y[i] -= oy; x[j] += ox; y[j] += oy;
        clamp(i); clamp(j);
        moved = true;
      }
    }
    if (!moved) break;
  }
  const b = new Array(32);
  for (let n = 0; n < 16; n++) { b[2 * n] = on[n] ? x[n] : -1; b[2 * n + 1] = on[n] ? y[n] : -1; }
  if (record) frames.push(Int32Array.from(b));
  return { b, first, railAfter, potted, steps: step, collisions, frames };
}

// ---------- physics, version 2: spin (games started from 1.8.22) ----------
// Every ball also carries the speed its spin would roll it at (sx, sy). A ball rolling naturally has
// spin equal to its velocity. When they differ the ball is sliding, and the cloth pulls them together:
// the velocity changes by SLIDE a step and the spin by 5/2 of that (a solid ball), until they meet at
// v − 2/7 of the difference. That one rule gives the stun (struck in the middle: slides, then rolls),
// follow (struck high: carries on after a full hit), and draw (struck low: comes back). Balls hitting
// each other only exchange velocity, so a full hit stops the cue ball's velocity but not its spin.
// Side spin (e) is turning about the vertical; at a cushion half of it becomes speed along the cushion.
// Rolling friction carries its remainders from step to step, so a slow ball keeps a straight line.
const SLIDE = 30;                         // sliding friction, units per step² (5× rolling)
export const SPIN_MAX = 100;              // a shot's spin: where the tip hits, in hundredths of the largest offset
const SPIN_K = [5, 4];                    // at the largest offset the spin is 5/4 of the shot's speed
const SPEED2_MIN = 360, SPEED2_MAX = 23000; // sliding costs speed, so version 2 hits a little harder
export const speedOf2 = (p) => SPEED2_MIN + div((SPEED2_MAX - SPEED2_MIN) * (p - 1), MAX_POWER - 1);

// Frames from version 2 have 64 numbers: the 32 positions, then how far each ball's surface has turned
// (x then y, wrapping), so a drawing can spin a ball backwards on a draw shot.
export function simulate2(start, vx0, vy0, spin = null, { record = false } = {}) {
  const x = new Array(16), y = new Array(16), on = new Array(16);
  const vx = new Array(16).fill(0), vy = new Array(16).fill(0), sx = new Array(16).fill(0), sy = new Array(16).fill(0);
  const cx = new Array(16).fill(0), cy = new Array(16).fill(0), e = new Array(16).fill(0), rx = new Array(16).fill(0), ry = new Array(16).fill(0);
  const gx = new Array(16).fill(0), gy = new Array(16).fill(0), hx = new Array(16).fill(0), hy = new Array(16).fill(0); // sliding's remainders
  for (let n = 0; n < 16; n++) { x[n] = start[2 * n]; y[n] = start[2 * n + 1]; on[n] = x[n] >= 0; }
  vx[0] = vx0; vy[0] = vy0;
  const side = spin ? spin[0] : 0, top = spin ? spin[1] : 0;
  // The tip: high or low along the shot, left or right about the vertical
  sx[0] = div(vx0 * top * SPIN_K[0], SPIN_MAX * SPIN_K[1]);
  sy[0] = div(vy0 * top * SPIN_K[0], SPIN_MAX * SPIN_K[1]);
  e[0] = div(isqrt(vx0 * vx0 + vy0 * vy0) * side * SPIN_K[0], SPIN_MAX * SPIN_K[1]);
  let first = -1, railAfter = false, step = 0, collisions = 0;
  const potted = [], frames = record ? [] : null;
  const snap = () => {
    const f = new Int32Array(64);
    for (let n = 0; n < 16; n++) { f[2 * n] = on[n] ? x[n] : -1; f[2 * n + 1] = on[n] ? y[n] : -1; f[32 + 2 * n] = rx[n] | 0; f[33 + 2 * n] = ry[n] | 0; }
    frames.push(f);
  };
  if (record) snap();
  const still = (n) => { vx[n] = vy[n] = sx[n] = sy[n] = cx[n] = cy[n] = gx[n] = gy[n] = hx[n] = hy[n] = e[n] = 0; };
  const fresh = (n) => { cx[n] = cy[n] = gx[n] = gy[n] = hx[n] = hy[n] = 0; };
  const pot = (n, pocket) => { on[n] = false; still(n); potted.push({ n, pocket, step }); if (first >= 0) railAfter = true; };
  const DD = D * D, SLIP_END = div(SLIDE * 7, 2);

  let moving = true;
  while (moving && step < MAX_STEPS) {
    step++;
    for (let n = 0; n < 16; n++) {
      if (!on[n] || (vx[n] === 0 && vy[n] === 0 && sx[n] === 0 && sy[n] === 0)) continue;
      const ux = vx[n] - sx[n], uy = vy[n] - sy[n];
      if (ux !== 0 || uy !== 0) {
        // Sliding
        const u = isqrt(ux * ux + uy * uy);
        if (u <= SLIP_END) { vx[n] -= div(2 * ux, 7); vy[n] -= div(2 * uy, 7); sx[n] = vx[n]; sy[n] = vy[n]; fresh(n); }
        else {
          // Along the slip: SLIDE off the velocity and 5/2 of it onto the spin, the remainders carried over
          const ax = ux * SLIDE + gx[n], ay = uy * SLIDE + gy[n];
          const dx = div(ax, u), dy = div(ay, u);
          gx[n] = ax - dx * u; gy[n] = ay - dy * u;
          const bx = ux * SLIDE * 5 + hx[n], by = uy * SLIDE * 5 + hy[n];
          const ex = div(bx, 2 * u), ey = div(by, 2 * u);
          hx[n] = bx - ex * 2 * u; hy[n] = by - ey * 2 * u;
          vx[n] -= dx; vy[n] -= dy; sx[n] += ex; sy[n] += ey;
          cx[n] = cy[n] = 0;
        }
      } else {
        // Rolling
        const s = isqrt(vx[n] * vx[n] + vy[n] * vy[n]);
        if (s <= ROLL) { still(n); continue; }
        const nx = vx[n] * (s - ROLL) + cx[n], ny = vy[n] * (s - ROLL) + cy[n];
        vx[n] = div(nx, s); vy[n] = div(ny, s);
        cx[n] = nx - vx[n] * s; cy[n] = ny - vy[n] * s;
        sx[n] = vx[n]; sy[n] = vy[n];
      }
      if (e[n] !== 0) e[n] = div(e[n] * 1023, 1024);
      x[n] += vx[n]; y[n] += vy[n];
      rx[n] = (rx[n] + sx[n]) | 0; ry[n] = (ry[n] + sy[n]) | 0;
    }
    // Pockets (as version 1, except the middle pockets: a ball drops there only once it's into the
    // mouth, so one rolling along the cushion goes past instead of always falling in)
    for (let n = 0; n < 16; n++) {
      if (!on[n]) continue;
      const px = x[n], py = y[n];
      if (px > 2 * R && px < L - 2 * R && py > 2 * R && py < W - 2 * R) continue;
      if (px < 0 || px > L || py < 0 || py > W || mouthOf(px, py)) { pot(n, nearestPocket(px, py)); continue; }
      for (let k = 0; k < 6; k++) {
        if (k === 1 || k === 4) continue;
        const [qx, qy, qr] = POCKETS[k];
        if ((px - qx) ** 2 + (py - qy) ** 2 < qr * qr) { pot(n, k); break; }
      }
    }
    // Balls on balls (as version 1): velocity only, spin carries on
    for (let i = 0; i < 15; i++) {
      if (!on[i]) continue;
      for (let j = i + 1; j < 16; j++) {
        if (!on[j]) continue;
        let dx = x[j] - x[i], dy = y[j] - y[i];
        if (dx >= D || dx <= -D || dy >= D || dy <= -D) continue;
        const dd = dx * dx + dy * dy;
        if (dd >= DD) continue;
        const rvx = vx[j] - vx[i], rvy = vy[j] - vy[i];
        const dv = dx * rvx + dy * rvy;
        if (dv >= 0) continue;
        const vv = rvx * rvx + rvy * rvy;
        const disc = BigInt(dv) * BigInt(dv) - BigInt(vv) * BigInt(dd - DD);
        let back = Number(((BigInt(dv) + isqrtBig(disc)) * BigInt(FRAC)) / BigInt(vv));
        back = back < 0 ? 0 : back > FRAC ? FRAC : back;
        x[i] -= div(vx[i] * back, FRAC); y[i] -= div(vy[i] * back, FRAC);
        x[j] -= div(vx[j] * back, FRAC); y[j] -= div(vy[j] * back, FRAC);
        dx = x[j] - x[i]; dy = y[j] - y[i];
        const nn = dx * dx + dy * dy || 1;
        const along = BigInt((vx[j] - vx[i]) * dx + (vy[j] - vy[i]) * dy);
        const kx = Number((BigInt(dx) * along * KISS[0]) / (KISS[1] * BigInt(nn)));
        const ky = Number((BigInt(dy) * along * KISS[0]) / (KISS[1] * BigInt(nn)));
        vx[i] += kx; vy[i] += ky; vx[j] -= kx; vy[j] -= ky;
        fresh(i); fresh(j);
        x[i] += div(vx[i] * back, FRAC); y[i] += div(vy[i] * back, FRAC);
        x[j] += div(vx[j] * back, FRAC); y[j] += div(vy[j] * back, FRAC);
        collisions++;
        if (first < 0 && i === 0) first = j;
      }
    }
    // Cushions: into the cushion the ball bounces and rolls off; along it the spin carries on; side spin
    // kicks it along the cushion, to the right of its way in for right-hand spin
    for (let n = 0; n < 16; n++) {
      if (!on[n]) continue;
      const px = x[n], py = y[n];
      const nearTop = py < R, nearBottom = py > W - R, nearLeft = px < R, nearRight = px > L - R;
      if (!nearTop && !nearBottom && !nearLeft && !nearRight) continue;
      const onLong = (px >= LONG_RAILS[0][0] && px <= LONG_RAILS[0][1]) || (px >= LONG_RAILS[1][0] && px <= LONG_RAILS[1][1]);
      const onShort = py >= SHORT_RAIL[0] && py <= SHORT_RAIL[1];
      let hit = false;
      const kick = () => { const k = div(e[n], 2); e[n] -= k; return k; };
      if ((nearTop && onLong && vy[n] < 0) || (nearBottom && onLong && vy[n] > 0)) {
        const k = kick() * (nearTop ? 1 : -1);
        y[n] = nearTop ? 2 * R - py : 2 * (W - R) - py;
        vy[n] = div(-vy[n] * CUSH[0], CUSH[1]); vx[n] = div(vx[n] * CUSH_ALONG[0], CUSH_ALONG[1]) + k;
        sy[n] = vy[n]; sx[n] = div(sx[n] * CUSH_ALONG[0], CUSH_ALONG[1]) + k;
        hit = true;
      }
      if ((nearLeft && onShort && vx[n] < 0) || (nearRight && onShort && vx[n] > 0)) {
        const k = kick() * (nearLeft ? -1 : 1);
        x[n] = nearLeft ? 2 * R - px : 2 * (L - R) - px;
        vx[n] = div(-vx[n] * CUSH[0], CUSH[1]); vy[n] = div(vy[n] * CUSH_ALONG[0], CUSH_ALONG[1]) + k;
        sx[n] = vx[n]; sy[n] = div(sy[n] * CUSH_ALONG[0], CUSH_ALONG[1]) + k;
        hit = true;
      }
      for (const [jx, jy] of JAWS) {
        const dx = x[n] - jx, dy = y[n] - jy;
        if (dx >= R || dx <= -R || dy >= R || dy <= -R) continue;
        const dd = dx * dx + dy * dy;
        if (dd >= R * R || dd === 0) continue;
        const dv = vx[n] * dx + vy[n] * dy;
        if (dv >= 0) continue;
        vx[n] -= div(dv * dx * JAW[0], dd * JAW[1]);
        vy[n] -= div(dv * dy * JAW[0], dd * JAW[1]);
        sx[n] = vx[n]; sy[n] = vy[n];
        const len = isqrt(dd) || 1;
        x[n] = jx + div(dx * R, len); y[n] = jy + div(dy * R, len);
        hit = true;
      }
      if (hit) { fresh(n); if (first >= 0) railAfter = true; }
    }
    moving = false;
    for (let n = 0; n < 16; n++) if (on[n] && (vx[n] !== 0 || vy[n] !== 0 || sx[n] !== 0 || sy[n] !== 0)) { moving = true; break; }
    if (record && (step % FRAME_EVERY === 0 || !moving)) snap();
  }
  settle(x, y, on);
  const b = new Array(32);
  for (let n = 0; n < 16; n++) { b[2 * n] = on[n] ? x[n] : -1; b[2 * n + 1] = on[n] ? y[n] : -1; }
  if (record) { snap(); frames[frames.length - 1].set(b); }
  return { b, first, railAfter, potted, steps: step, collisions, frames };
}
// Balls that came to rest a hair inside each other (or against a cushion) are eased apart
function settle(x, y, on) {
  const DD = D * D;
  const clamp = (n) => {
    x[n] = x[n] < R ? R : x[n] > L - R ? L - R : x[n];
    y[n] = y[n] < R ? R : y[n] > W - R ? W - R : y[n];
  };
  for (let n = 0; n < 16; n++) if (on[n]) clamp(n);
  for (let pass = 0; pass < 12; pass++) {
    let moved = false;
    for (let i = 0; i < 15; i++) {
      if (!on[i]) continue;
      for (let j = i + 1; j < 16; j++) {
        if (!on[j]) continue;
        const dx = x[j] - x[i], dy = y[j] - y[i];
        if (dx >= D || dx <= -D || dy >= D || dy <= -D) continue;
        const dd = dx * dx + dy * dy;
        if (dd >= DD) continue;
        const len = isqrt(dd);
        if (len === 0) { x[j] += x[j] + D <= L - R ? D : -D; continue; }
        const push = div(D - len + 2, 2);
        const ox = div(dx * push, len), oy = div(dy * push, len);
        x[i] -= ox; y[i] -= oy; x[j] += ox; y[j] += oy;
        clamp(i); clamp(j);
        moved = true;
      }
    }
    if (!moved) break;
  }
}

// Put the 8 back on the foot spot, or the nearest free place along the long line through it
function respotEight(b) {
  const free = (x0, y0) => {
    for (let n = 0; n < 16; n++) {
      if (n === 8 || b[2 * n] < 0) continue;
      const dx = b[2 * n] - x0, dy = b[2 * n + 1] - y0;
      if (dx * dx + dy * dy < D * D) return false;
    }
    return true;
  };
  const y0 = FOOT[1];
  for (let x0 = FOOT[0]; x0 <= L - R; x0 += R / 4) if (free(x0, y0)) { b[16] = x0; b[17] = y0; return; }
  for (let x0 = FOOT[0]; x0 >= R; x0 -= R / 4) if (free(x0, y0)) { b[16] = x0; b[17] = y0; return; }
}

// ---------- the rules ----------
// Takes one shot for whoever's turn it is. Returns the game after it, and (record: true) the frames.
export function shoot(s, shot, opts = {}) {
  const why = illegal(s, shot);
  if (why) throw new Error(why);
  const start = s.b.slice();
  if (s.hand) { start[0] = shot.c[0]; start[1] = shot.c[1]; }
  const v2 = s.v === 2;
  const speed = (v2 ? speedOf2(shot.p) : speedOf(shot.p)) * (s.shots === 0 ? BREAK_BOOST : 1);
  const len = isqrt(shot.x * shot.x + shot.y * shot.y) || 1;
  const vx = div(shot.x * speed, len), vy = div(shot.y * speed, len);
  const sim = v2 ? simulate2(start, vx, vy, shot.s || null, opts) : simulate(start, vx, vy, opts); // version 1 has no spin

  const me = s.next, opp = 3 - me;
  const breakShot = s.shots === 0;
  const group = groupOf(s, me);
  const wasOnEight = onTheEight(s, me);
  const pots = sim.potted.map((p) => p.n);
  const scratch = pots.includes(0), eight = pots.includes(8);
  const objects = pots.filter((n) => n !== 0 && n !== 8);

  // Fouls: the cue ball potted; nothing hit; the wrong ball hit first; no ball reached a cushion after contact
  let foul = '';
  if (scratch) foul = 'scratch';
  else if (sim.first < 0) foul = 'miss';
  else if (!breakShot && (group === 0 ? sim.first === 8 : wasOnEight ? sim.first !== 8 : groupOfBall(sim.first) !== group)) foul = 'wrong';
  else if (!breakShot && !pots.length && !sim.railAfter) foul = 'rail';

  const b = sim.b.slice();
  let g = s.g, winner = 0, end = '';
  if (eight) {
    if (breakShot) respotEight(b);
    else if (wasOnEight && !foul) { winner = me; end = 'eight'; }
    else { winner = opp; end = wasOnEight ? 'eight-foul' : 'eight-early'; }
  }
  // Open table: the first ball legally potted after the break decides the groups
  if (!winner && !foul && !breakShot && g === 0 && objects.length) {
    const mine = groupOfBall(objects[0]);
    g = me === 1 ? mine : 3 - mine;
  }
  const myGroup = g === 0 ? 0 : me === 1 ? g : 3 - g;
  const keepGoing = !foul && (breakShot ? pots.length > 0 : objects.some((n) => groupOfBall(n) === myGroup));
  if (scratch) { b[0] = -1; b[1] = -1; }

  const after = seal({
    v: v2 ? 2 : 1, b, g, winner, why: end,
    next: winner ? s.next : keepGoing ? me : opp,
    hand: winner ? 0 : foul ? 1 : 0,
    shots: s.shots + 1,
    last: { by: me, pot: pots, foul, first: sim.first, brk: breakShot, assigned: s.g === 0 && g !== 0 },
  });
  return { s: after, frames: sim.frames, sim };
}
export const play = (s, shot) => shoot(s, shot).s;

// The game as stored: the newest shot's result (the server's, which is final), or a fresh rack.
// v: the game's physics (games.rules; empty for games started before version 2)
export function current(moves, seed, v = 1) {
  for (let i = moves.length - 1; i >= 0; i--) if (moves[i]?.r) return moves[i].r;
  return newGame(seed, v);
}

// What the server keeps for a shot: the shot, and the game after it (positions, hash and all)
export const stored = (shot, after) => ({ ...shot, r: after });

// A phone's own replay of a stored shot. If its hash differs from the server's, the server's result
// wins (`ok: false`, and the caller reports it so it shows in the developer console).
export function check(before, m, opts) {
  const shot = parse(m);
  if (!shot || !legal(before, shot)) return { s: m.r, frames: null, ok: false, mine: null };
  const r = shoot(before, shot, opts);
  if (!m.r) return { s: r.s, frames: r.frames, ok: true, mine: r.s.h };
  return { s: r.s.h === m.r.h ? r.s : m.r, frames: r.frames, ok: r.s.h === m.r.h, mine: r.s.h };
}
