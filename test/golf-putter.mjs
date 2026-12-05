// A careful simulated putter for the mini golf tests (not a test file itself). It steers by walking
// distance to the cup around the walls (sand counting as slower ground), so mazes don't fool it, and
// picks the putt whose near misses (a little off in aim or power) end up best on average. The holes'
// pars were set with the same putter (2.1.0).
import * as G from '../public/js/games/golf.js';

const GW = 60, GH = 100;
const fields = new Map();
// Walking distance from every 1-unit square of the course to the cup (Dijkstra)
export function field(h) {
  if (fields.has(h)) return fields.get(h);
  const N = GW * GH, d = new Float64Array(N).fill(Infinity), ok = new Uint8Array(N), cost = new Float64Array(N);
  for (let y = 0; y < GH; y++) for (let x = 0; x < GW; x++) {
    const px = (x + 0.5) * G.S, py = (y + 0.5) * G.S, i = y * GW + x;
    ok[i] = G.blocked(h, px, py) ? 0 : 1;
    cost[i] = G.inSand(h, px, py) ? 1.8 : 1;
  }
  const start = Math.floor(h.cup[1] / G.S) * GW + Math.floor(h.cup[0] / G.S);
  d[start] = 0;
  const heap = [[0, start]];
  const push = (e) => { heap.push(e); let i = heap.length - 1; while (i) { const p = (i - 1) >> 1; if (heap[p][0] <= heap[i][0]) break; [heap[p], heap[i]] = [heap[i], heap[p]]; i = p; } };
  const pop = () => { const top = heap[0], last = heap.pop(); if (heap.length) { heap[0] = last; let i = 0; for (;;) { const l = 2 * i + 1, r = l + 1; let m = i; if (l < heap.length && heap[l][0] < heap[m][0]) m = l; if (r < heap.length && heap[r][0] < heap[m][0]) m = r; if (m === i) break; [heap[m], heap[i]] = [heap[i], heap[m]]; i = m; } } return top; };
  while (heap.length) {
    const [dd, i] = pop();
    if (dd > d[i]) continue;
    const x = i % GW, y = (i / GW) | 0;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const nx = x + dx, ny = y + dy;
      if ((!dx && !dy) || nx < 0 || ny < 0 || nx >= GW || ny >= GH) continue;
      const j = ny * GW + nx;
      if (!ok[j] || (dx && dy && (!ok[y * GW + nx] || !ok[ny * GW + x]))) continue;
      const nd = dd + ((dx && dy ? Math.SQRT2 : 1) * (cost[i] + cost[j])) / 2;
      if (nd < d[j]) { d[j] = nd; push([nd, j]); }
    }
  }
  fields.set(h, d);
  return d;
}
export function walk(h, x, y) {
  const f = field(h), cx = Math.min(GW - 1, Math.max(0, Math.floor(x / G.S))), cy = Math.min(GH - 1, Math.max(0, Math.floor(y / G.S)));
  let best = f[cy * GW + cx];
  if (!Number.isFinite(best)) for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const v = f[Math.min(GH - 1, Math.max(0, cy + dy)) * GW + Math.min(GW - 1, Math.max(0, cx + dx))]; if (v < best) best = v; }
  return Number.isFinite(best) ? best : 999;
}
const shotAt = (i, j) => ({ x: Math.round(Math.cos((i * 2 * Math.PI) / 180) * 65536), y: Math.round(Math.sin((i * 2 * Math.PI) / 180) * 65536), p: 4 + j * 4 });
// The safest good putt from `from` on hole `h`: of every 2° and 4 power. On a hole with moving blocks
// (2.3.0) it also picks when to putt, from four moments in the blocks' cycle, and the putt says when (t).
export function careful(h, from) {
  const D = 180, P = 25, dist = new Float64Array(D * P);
  const cycle = h.movers.reduce((m, mv) => Math.max(m, mv.P), 0), times = cycle ? [0, 1, 2, 3].map((q) => (q * cycle) / 4) : [0];
  let top = null;
  for (const t of times) {
    for (let i = 0; i < D; i++) for (let j = 0; j < P; j++) {
      const r = G.roll(h, from, ...G.velocity(shotAt(i, j)), { t });
      dist[i * P + j] = r.sunk ? 0 : walk(h, r.at[0], r.at[1]);
    }
    for (let i = 0; i < D; i++) for (let j = 0; j < P; j++) {
      let sum = 0, n = 0;
      for (let a = -2; a <= 2; a++) for (let b = -1; b <= 1; b++) { const jj = j + b; if (jj >= 0 && jj < P) { sum += dist[((i + a + D) % D) * P + jj]; n++; } }
      const v = sum / n + dist[i * P + j];
      if (!top || v < top.v) top = { v, i, j, t };
    }
  }
  return top.t ? { ...shotAt(top.i, top.j), t: top.t } : shotAt(top.i, top.j);
}
