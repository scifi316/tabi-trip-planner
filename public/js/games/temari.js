// Temari (1.10): a one-player marble shooter. A chain of temari (thread balls) rolls along a track
// towards a torii gate; shoot balls from the daruma into the chain, and three or more of a colour
// together come off. When colours either side of a gap match, the front of the chain rolls back to
// meet them, and any new three-in-a-row counts as a combo. Clear the chain to finish the level; a ball
// reaching the gate ends the game.
//
// Pure logic, no drawing (temariview.js draws it). Board units: the board is 100 × 100, a ball is 5
// across. Time in seconds. Seeded, so tests (and a replay) come out the same.

export const BOARD = 100;
export const R = 2.5;                 // ball radius
export const D = 2 * R;               // ball diameter: the spacing along the track
export const SHOT_SPEED = 130;        // units a second
export const COLOURS = 6;             // at most
export const MAX_SCORE = 5e6;         // a sanity cap for what the server accepts

// Tracks, in board units: control points smoothed with Catmull-Rom. Each starts off the board's edge
// (so balls roll in) and ends at the gate. The shooter sits at `shooter`.
export const TRACKS = [
  { name: 'Spiral', shooter: [50, 52], pts: spiral() },
  { name: 'Switchback', shooter: [50, 90], pts: [[-8, 10], [20, 10], [80, 10], [92, 19], [80, 28], [20, 28], [8, 37], [20, 46], [80, 46], [92, 55], [80, 64], [30, 64], [14, 64]] },
  { name: 'Horseshoe', shooter: [50, 56], pts: [[-8, 14], [12, 14], [14, 40], [14, 72], [24, 88], [50, 91], [76, 88], [86, 72], [86, 40], [84, 14], [62, 12], [44, 14], [36, 26], [44, 34], [50, 34]] },
];
function spiral() {
  const out = [[-8, 8]];
  // Three quarters of the way round twice and a bit, tightening towards the middle
  for (let i = 0; i <= 26; i++) {
    const t = i / 26, a = -Math.PI * 0.75 + t * Math.PI * 4.1, r = 44 - t * 24;
    out.push([50 + Math.cos(a) * r, 52 + Math.sin(a) * r]);
  }
  return out;
}

// ---------- the track as a curve ----------
export function buildTrack(def) {
  const p = def.pts;
  const pts = [];
  for (let i = 0; i < p.length - 1; i++) {
    const p0 = p[Math.max(0, i - 1)], p1 = p[i], p2 = p[i + 1], p3 = p[Math.min(p.length - 1, i + 2)];
    const steps = Math.max(4, Math.ceil(Math.hypot(p2[0] - p1[0], p2[1] - p1[1]) / 0.8));
    for (let k = 0; k < steps; k++) {
      const t = k / steps, t2 = t * t, t3 = t2 * t;
      const f = (a, b, c, d) => 0.5 * (2 * b + (-a + c) * t + (2 * a - 5 * b + 4 * c - d) * t2 + (-a + 3 * b - 3 * c + d) * t3);
      pts.push([f(p0[0], p1[0], p2[0], p3[0]), f(p0[1], p1[1], p2[1], p3[1])]);
    }
  }
  pts.push(p[p.length - 1].slice());
  const cum = [0];
  for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
  // Where the track comes onto the board: balls before it aren't shown or hit
  let enter = 0;
  for (let i = 0; i < pts.length; i++) if (pts[i][0] >= R && pts[i][1] >= R && pts[i][0] <= BOARD - R && pts[i][1] <= BOARD - R) { enter = cum[i]; break; }
  return { name: def.name, shooter: def.shooter.slice(), pts, cum, len: cum[cum.length - 1], enter };
}
// The point and direction at distance s along the track
export function at(track, s) {
  const { pts, cum } = track;
  if (s <= 0) return { x: pts[0][0], y: pts[0][1], dx: pts[1][0] - pts[0][0], dy: pts[1][1] - pts[0][1] };
  let lo = 0, hi = cum.length - 1;
  if (s >= cum[hi]) { const a = pts[hi - 1], b = pts[hi]; return { x: b[0], y: b[1], dx: b[0] - a[0], dy: b[1] - a[1] }; }
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (cum[m] <= s) lo = m; else hi = m; }
  const t = (s - cum[lo]) / (cum[hi] - cum[lo] || 1), a = pts[lo], b = pts[hi];
  return { x: a[0] + (b[0] - a[0]) * t, y: a[1] + (b[1] - a[1]) * t, dx: b[0] - a[0], dy: b[1] - a[1] };
}

// ---------- levels ----------
export function levelOf(n) {
  const track = (n - 1) % TRACKS.length;
  const room = trackLength(track) / D;       // how many balls the track holds end to end
  return {
    n,
    track,
    colours: n <= 2 ? 4 : n <= 5 ? 5 : COLOURS,
    balls: Math.round(room * Math.min(1.25, 0.62 + 0.07 * (n - 1))), // how many roll out in all
    speed: 4.4 + n * 0.4,                    // units a second, once rolled in
    rush: 0.22,                              // rolls in fast until the front is this far along
  };
}
const lengths = [];
function trackLength(i) { return (lengths[i] ??= buildTrack(TRACKS[i]).len); }

// ---------- random numbers (seeded) ----------
function rng(seed) {
  let a = seed >>> 0;
  return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

// ---------- a game ----------
export function newGame(seed = Date.now() & 0x7fffffff, level = 1, carry = {}) {
  const lv = levelOf(level);
  const g = {
    seed, rnd: rng(seed + level * 7919), level: lv, track: buildTrack(TRACKS[lv.track]),
    chain: [],          // balls ordered from the back of the chain to the front: { id, c, s }
    toSpawn: lv.balls,  // still to roll out
    shot: null,         // a ball in flight: { x, y, vx, vy, c }
    cur: 0, next: 0,    // the daruma's ball and the one after
    aim: -Math.PI / 2,
    score: carry.score || 0, combo: 0, best: 0, // best: longest combo this game
    status: 'play',     // 'play' | 'clear' (level done) | 'over'
    t: 0, ids: 0, events: [],
  };
  g.best = carry.best || 0;
  g.cur = pick(g); g.next = pick(g);
  return g;
}
const colourPool = (g) => [...new Set(g.chain.filter((b) => b.s > -D * 3).map((b) => b.c))];
function pick(g) {
  const live = colourPool(g);
  if (live.length) return live[Math.floor(g.rnd() * live.length)];
  return Math.floor(g.rnd() * g.level.colours);
}
// A new chain ball: mostly a different colour from the one behind it, so runs come in twos at most
function spawnColour(g) {
  const prev = g.chain[0]?.c, prev2 = g.chain[1]?.c;
  let c = Math.floor(g.rnd() * g.level.colours);
  if (c === prev && c === prev2) c = (c + 1 + Math.floor(g.rnd() * (g.level.colours - 1))) % g.level.colours;
  return c;
}

export const front = (g) => g.chain[g.chain.length - 1] || null;
const touching = (a, b) => b.s - a.s <= D + 0.01;

// Move time on by dt seconds (call with small steps: 1/120 s)
export function step(g, dt) {
  if (g.status !== 'play') return g;
  g.t += dt;
  g.events.length = 0;
  const lv = g.level, tr = g.track;
  // Roll out new balls at the back while there's room
  while (g.toSpawn > 0 && (!g.chain.length || g.chain[0].s >= -D * 0.5)) {
    const s = g.chain.length ? g.chain[0].s - D : -D;
    g.chain.unshift({ id: ++g.ids, c: spawnColour(g), s });
    g.toSpawn--;
  }
  // The back of the chain is pushed along; fast at first, then at the level's pace, slower near the
  // gate (a moment to save it)
  const f = front(g);
  const lead = f ? f.s / tr.len : 1;
  let v = lead < lv.rush && g.t < 12 ? lv.speed * 7 : lv.speed;
  if (lead > 0.85) v *= 0.6;
  if (g.chain.length) g.chain[0].s += v * dt;
  // Gaps: if the colours either side match, the front part rolls back to join
  for (let i = g.chain.length - 2; i >= 0; i--) {
    if (i + 1 >= g.chain.length) continue; // a match just took balls off
    const a = g.chain[i], b = g.chain[i + 1];
    if (touching(a, b) || a.c !== b.c) continue;
    let e = i + 1; // the part in front of the gap: from i+1 to e
    while (e + 1 < g.chain.length && touching(g.chain[e], g.chain[e + 1])) e++;
    const back = Math.min(b.s - (a.s + D), 70 * dt);
    for (let k = i + 1; k <= e; k++) g.chain[k].s -= back;
    if (touching(a, b)) { const d = a.s + D - b.s; for (let k = i + 1; k <= e; k++) g.chain[k].s += d; join(g, i + 1); }
  }
  // Each ball pushes the one in front if it's caught up
  for (let i = 1; i < g.chain.length; i++) if (g.chain[i].s < g.chain[i - 1].s + D) g.chain[i].s = g.chain[i - 1].s + D;
  // A ball in flight
  if (g.shot) flyShot(g, dt);
  // Lost: the front reached the gate
  const fr = front(g);
  if (fr && fr.s >= tr.len) { g.status = 'over'; g.events.push({ t: 'over' }); return g; }
  if (!g.chain.length && g.toSpawn === 0 && !g.shot) {
    g.status = 'clear';
    const bonus = 1000 * lv.n;
    g.score += bonus;
    g.events.push({ t: 'clear', bonus });
  }
  // The daruma never holds a colour that's gone from the chain
  const pool = colourPool(g);
  if (pool.length) {
    if (!pool.includes(g.cur)) g.cur = pick(g);
    if (!pool.includes(g.next)) g.next = pick(g);
  }
  return g;
}

function flyShot(g, dt) {
  const sh = g.shot;
  // Small sub-steps so a fast ball can't pass through the chain
  const n = Math.max(1, Math.ceil((SHOT_SPEED * dt) / (R * 0.6)));
  for (let k = 0; k < n; k++) {
    sh.x += (sh.vx * dt) / n; sh.y += (sh.vy * dt) / n;
    if (sh.x < -D || sh.y < -D || sh.x > BOARD + D || sh.y > BOARD + D) { g.shot = null; g.combo = 0; return; }
    let hit = -1, bestD = D * 0.92;
    for (let i = 0; i < g.chain.length; i++) {
      const b = g.chain[i];
      if (b.s < g.track.enter) continue;
      const p = at(g.track, b.s), d = Math.hypot(p.x - sh.x, p.y - sh.y);
      if (d < bestD) { bestD = d; hit = i; }
    }
    if (hit >= 0) { insert(g, hit, sh); g.shot = null; return; }
  }
}

// Put the shot ball into the chain next to ball `hit`: in front of it or behind it, whichever side it
// struck. The balls in front move up to make room.
function insert(g, hit, sh) {
  const b = g.chain[hit], p = at(g.track, b.s);
  const tl = Math.hypot(p.dx, p.dy) || 1;
  const ahead = ((sh.x - p.x) * p.dx + (sh.y - p.y) * p.dy) / tl > 0;
  const k = ahead ? hit + 1 : hit;
  const s = ahead ? b.s + D : b.s;
  const ball = { id: ++g.ids, c: sh.c, s, from: [sh.x, sh.y], born: g.t };
  g.chain.splice(k, 0, ball);
  // Make room: everything from k+1 that was touching moves up by one
  for (let i = k + 1; i < g.chain.length; i++) {
    if (g.chain[i].s < g.chain[i - 1].s + D) g.chain[i].s = g.chain[i - 1].s + D; else break;
  }
  g.events.push({ t: 'insert', id: ball.id });
  if (!matchAt(g, k, false)) g.combo = 0;
}

// Three or more of a colour together at index i come off. Returns whether they did.
function matchAt(g, i, fromJoin) {
  const c = g.chain[i]?.c;
  if (c == null) return false;
  let lo = i, hi = i;
  while (lo > 0 && g.chain[lo - 1].c === c && touching(g.chain[lo - 1], g.chain[lo])) lo--;
  while (hi < g.chain.length - 1 && g.chain[hi + 1].c === c && touching(g.chain[hi], g.chain[hi + 1])) hi++;
  const n = hi - lo + 1;
  if (n < 3) return false;
  g.combo = fromJoin ? g.combo + 1 : Math.max(1, g.combo + 1);
  const points = n * 10 * g.combo + (n > 3 ? (n - 3) * 20 : 0);
  g.score = Math.min(MAX_SCORE, g.score + points);
  g.best = Math.max(g.best, g.combo);
  const gone = g.chain.splice(lo, n);
  g.events.push({ t: 'match', n, c, combo: g.combo, points, at: gone.map((x) => x.s) });
  return true;
}
// Two parts of the chain met at index i: anything new in a row there?
function join(g, i) {
  if (g.chain[i - 1]?.c === g.chain[i]?.c) matchAt(g, i, true);
}

// ---------- the player ----------
export function aimAt(g, x, y) {
  const [sx, sy] = g.track.shooter;
  if (Math.hypot(x - sx, y - sy) < 1) return g;
  g.aim = Math.atan2(y - sy, x - sx);
  return g;
}
export function fire(g) {
  if (g.status !== 'play' || g.shot) return false;
  const [sx, sy] = g.track.shooter;
  g.shot = { x: sx + Math.cos(g.aim) * D, y: sy + Math.sin(g.aim) * D, vx: Math.cos(g.aim) * SHOT_SPEED, vy: Math.sin(g.aim) * SHOT_SPEED, c: g.cur };
  g.cur = g.next; g.next = pick(g);
  return true;
}
export function swap(g) {
  if (g.status !== 'play') return false;
  [g.cur, g.next] = [g.next, g.cur];
  return true;
}
// After a cleared level: the next one, keeping the score
export function nextLevel(g) {
  return newGame(g.seed, g.level.n + 1, { score: g.score, best: g.best });
}

// Where a shot aimed now would first meet the chain (for the aiming guide)
export function guide(g) {
  const [sx, sy] = g.track.shooter, dx = Math.cos(g.aim), dy = Math.sin(g.aim);
  let best = Infinity;
  for (const b of g.chain) {
    if (b.s < g.track.enter) continue;
    const p = at(g.track, b.s), fx = p.x - sx, fy = p.y - sy, along = fx * dx + fy * dy;
    if (along <= 0) continue;
    const off2 = fx * fx + fy * fy - along * along;
    if (off2 >= D * D) continue;
    best = Math.min(best, along - Math.sqrt(D * D - off2));
  }
  if (best === Infinity) best = 140;
  return { x: sx + dx * best, y: sy + dy * best, hit: best < 140 };
}

// For tests and the developer console: build a chain by hand
export function setChain(g, colours, s0 = 40) {
  g.chain = colours.map((c, i) => ({ id: ++g.ids, c, s: s0 + i * D }));
  g.toSpawn = 0;
  return g;
}
