// A plain pool player, for recording the hash-check game (dev/pool-shots.mjs) and for playing whole games
// through the server in the tests. For each ball it may hit and each pocket, it aims the cue ball at the
// spot that sends the ball straight at the pocket, and takes the thinnest cut. Floating point is fine
// here: the shots it makes are whole numbers, and those are what every replay uses.
import * as P from '../public/js/games/pool.js';

const R = P.R;
// The shot it takes from game s. rnd: a function giving numbers from 0 to 1 (power, where to put the cue ball)
export function pickShot(s, rnd = Math.random) {
  const me = s.next;
  const shot = {};
  let cue = P.onTable(s.b, 0) ? [s.b[0], s.b[1]] : null;
  if (s.hand) {
    const want = s.hand === 2 ? [P.HEAD_X - R * 2, P.W / 2 + Math.round((rnd() - 0.5) * R * 10)] : [P.HEAD_X, P.W / 2];
    for (let r = 0; r < 30 && !shot.c; r++) {
      for (let a = 0; a < 12; a++) {
        const x = Math.round(want[0] + Math.cos(a * Math.PI / 6) * r * R), y = Math.round(want[1] + Math.sin(a * Math.PI / 6) * r * R);
        if (P.placeOk(s, x, y)) { shot.c = [x, y]; break; }
      }
    }
    cue = shot.c;
  }
  const g = P.groupOf(s, me), eight = P.onTheEight(s, me);
  const fair = (n) => (s.shots === 0 ? true : g === 0 ? n !== 8 : eight ? n === 8 : P.groupOfBall(n) === g);
  let best = null;
  for (let n = 1; n < 16; n++) {
    if (!P.onTable(s.b, n) || !fair(n)) continue;
    const bx = s.b[2 * n], by = s.b[2 * n + 1];
    for (const [px, py] of P.POCKETS) {
      const tx = px - bx, ty = py - by, tl = Math.hypot(tx, ty);
      const gx = bx - (tx / tl) * 2 * R, gy = by - (ty / tl) * 2 * R;
      const ax = gx - cue[0], ay = gy - cue[1], al = Math.hypot(ax, ay);
      const cut = Math.acos(Math.max(-1, Math.min(1, (ax * tx + ay * ty) / (al * tl))));
      if (cut > 1.2) continue;
      const score = cut + (al + tl) / (P.L * 4);
      if (!best || score < best.score) best = { score, ax, ay, dist: al + tl, cut };
    }
  }
  if (s.shots === 0 || !best) { // the break, or nothing pottable: hit the nearest fair ball full
    let near = null;
    for (let n = 1; n < 16; n++) {
      if (!P.onTable(s.b, n) || !fair(n)) continue;
      const d = Math.hypot(s.b[2 * n] - cue[0], s.b[2 * n + 1] - cue[1]);
      if (!near || d < near.d) near = { d, ax: s.b[2 * n] - cue[0], ay: s.b[2 * n + 1] - cue[1] };
    }
    best = near ? { ax: near.ax, ay: near.ay, dist: near.d } : { ax: 1, ay: 0.1, dist: P.L };
  }
  const len = Math.hypot(best.ax, best.ay);
  shot.x = Math.round((best.ax / len) * P.DIR_MAX);
  shot.y = Math.round((best.ay / len) * P.DIR_MAX);
  shot.p = s.shots === 0 ? 100 : Math.max(20, Math.min(95, Math.round(25 + (best.dist / P.L) * 45 + rnd() * 20)));
  // Version 2 has spin: some draw on a near-straight pot (so the cue ball doesn't follow the ball in),
  // otherwise a little of anything. Version 1 games draw nothing extra from rnd, so their recordings stay.
  if (s.v === 2 && s.shots > 0) {
    const [side, top] = best.cut != null && best.cut < 0.3 ? [(rnd() - 0.5) * 30, -45 - rnd() * 30] : [(rnd() - 0.5) * 70, (rnd() - 0.5) * 70];
    shot.s = [Math.round(side), Math.round(top)];
  }
  return P.parse(shot);
}

// A whole game from seed's rack, with the hash after each shot
export function seeded(seed) {
  let a = seed * 2654435761 >>> 0;
  return () => { a = (Math.imul(a ^ (a >>> 15), 2246822507) + 0x9e3779b9) >>> 0; return a / 4294967296; };
}
export function record(seed, v = 1) {
  const rnd = seeded(seed);
  let s = P.newGame(seed, v);
  const shots = [], hashes = [], fouls = {};
  while (!P.over(s) && shots.length < 90) {
    const shot = pickShot(s, rnd);
    s = P.play(s, shot);
    shots.push(shot); hashes.push(s.h);
    if (s.last.foul) fouls[s.last.foul] = (fouls[s.last.foul] || 0) + 1;
  }
  return { seed, v, shots, hashes, fouls, end: s.why, winner: s.winner, hand: shots.filter((x) => x.c).length };
}

