// Mini golf on screen (2.1): the hole on a canvas, the slingshot putt, playing back each putt, the
// other player's aim as it happens, and the small picture for the games list and chat cards.
// The rules are in games/golf.js. 2.1.0: each game's own holes, one player on your own, and height
// lines on the hills, dips and slopes, with a short key under the course.
//
// Putting: put a finger anywhere on the course and drag back, away from where you want the ball to
// go; the further you pull, the harder the putt. Let go to putt; let go near where you started to
// cancel. Keyboard: left and right aim, up and down set the power, Space putts.
import * as G from './games/golf.js';

const TAU = Math.PI * 2;
export const BALL_COLOURS = ['#ffffff', '#ffc531']; // player 1, player 2
const PULL_FULL = 0.36;   // dragging this share of the course's height is full power, when there's room
const MIN_POWER = 3;      // less than this is a cancel
// 2.1.0 (TA-63): near the edge of the screen there may not be room to pull that far, so full power
// needs no more than the room there is, from where the drag started to the edge it's heading for.
// A margin is kept clear of the edges (more at the bottom, for the iPhone's home bar), and full
// power never needs less than MIN_FULL, so a drag right at the edge isn't all-or-nothing.
export const EDGE_GAP = 14, EDGE_GAP_BOTTOM = 30, MIN_FULL = 56;
// How far a drag from (x, y) can go in the direction (ux, uy) (a unit vector) before the edge of a
// w × h screen, in pixels
export function roomToEdge(x, y, ux, uy, w, h) {
  let t = Infinity;
  if (ux > 1e-6) t = Math.min(t, (w - EDGE_GAP - x) / ux); else if (ux < -1e-6) t = Math.min(t, (x - EDGE_GAP) / -ux);
  if (uy > 1e-6) t = Math.min(t, (h - EDGE_GAP_BOTTOM - y) / uy); else if (uy < -1e-6) t = Math.min(t, (y - EDGE_GAP) / -uy);
  return Math.max(0, t);
}
// The power for a pull of d pixels: full power at `full` pixels, or at the room there is if that's less
export const powerFor = (d, full, room) => Math.min(G.MAX_POWER, (d / Math.max(MIN_FULL, Math.min(full, room))) * G.MAX_POWER);

export function createGolfView(root, { onShoot, onAim, onSettle, name = (p) => `Player ${p}`, mine = () => false } = {}) {
  root.innerHTML = `
    <div class="golf-hole" data-hole aria-live="polite"></div>
    <div class="golf-stage">
      <canvas class="golf-canvas" tabindex="0" aria-label="Mini golf course. Drag back from anywhere and let go to putt. Keyboard: left and right aim, up and down set the power, Space putts."></canvas>
      <div class="golf-banner" data-banner hidden></div>
    </div>
    <p class="golf-key" data-key hidden></p>
    <p class="golf-help help" data-help></p>`;
  const canvas = root.querySelector('canvas'), ctx = canvas.getContext('2d');
  const stage = root.querySelector('.golf-stage'), banner = root.querySelector('[data-banner]');
  const holeEl = root.querySelector('[data-hole]'), helpEl = root.querySelector('[data-help]'), keyEl = root.querySelector('[data-key]');
  const reduce = matchMedia('(prefers-reduced-motion: reduce)');
  let g = null, info = { me: 0, myTurn: false };
  let s = G.newGame(), shown = -1;   // the game as drawn, and how many putts that is
  let anim = null, raf = 0, destroyed = false;
  let drag = null, aimA = -Math.PI / 2, power = 0, keyAim = false;
  let remote = null;                 // the other player's aim: { n, a, p, at }
  let lay = null, bg = null, bannerTimer = 0;
  // The moving blocks' time (2.3.0), in steps: clock0 at clockAt on the page's clock. A putt plays back
  // from the time it was hit; after it, the blocks carry on from where they were when the ball stopped.
  let clock0 = 0, clockAt = performance.now(), idleRaf = 0;
  const moverTime = () => (((clock0 + Math.floor(((performance.now() - clockAt) * G.HZ) / 1000)) % G.CYCLE) + G.CYCLE) % G.CYCLE;
  const setClock = (t) => { clock0 = ((t % G.CYCLE) + G.CYCLE) % G.CYCLE; clockAt = performance.now(); };
  // The game's holes and how many play it: from the game (a game from before 2.1.0 has no course: the 2.0 six)
  const stateOf = (moves) => G.current(moves, g?.course || G.CLASSIC, g?.players?.length === 1 ? 1 : 2);
  const balls = () => s.at.map((_, i) => i + 1);

  // ---------- size ----------
  function measure() {
    const w = Math.max(160, root.clientWidth || 300); // the board's width (the stage shrinks to the canvas)
    const vh = window.visualViewport?.height || innerHeight;
    const wide = matchMedia('(min-width: 640px) and (orientation: landscape)').matches;
    const key = G.sloped(G.holeOf(s)) ? (wide ? 24 : 38) : 0;      // room for the key under a hole with slopes
    const hAvail = Math.max(240, vh - (wide ? 215 : 300) - key); // wide: the players sit beside the course
    const cw = Math.floor(Math.min(w, (hAvail * G.W) / G.H, 460));
    const dpr = Math.min(3, window.devicePixelRatio || 1);
    const hole = `${s.hole}:${s.course[s.hole]}`;
    if (lay && lay.cw === cw && lay.dpr === dpr && lay.hole === hole) return;
    lay = { cw, ch: Math.round((cw * G.H) / G.W), dpr, k: cw / G.W, hole };
    canvas.width = Math.round(lay.cw * dpr); canvas.height = Math.round(lay.ch * dpr);
    canvas.style.width = `${lay.cw}px`; canvas.style.height = `${lay.ch}px`;
    paintHole();
    draw();
  }
  // The green, slopes, walls, sand and cup: drawn once per hole and size
  function paintHole() {
    const hole = G.holeOf(s);
    bg = document.createElement('canvas');
    bg.width = canvas.width; bg.height = canvas.height;
    const c = bg.getContext('2d'), k = lay.k * lay.dpr;
    c.setTransform(k, 0, 0, k, 0, 0);
    // Mown stripes
    for (let i = 0; i * 8 * G.S < G.H; i++) { c.fillStyle = i % 2 ? '#3f9a4b' : '#46a553'; c.fillRect(0, i * 8 * G.S, G.W, 8 * G.S); }
    paintSlopes(c, hole);
    // Moving blocks' tracks (2.3.0): a groove where each one slides, under the walls it slides into
    for (const mv of hole.movers) {
      c.fillStyle = 'rgba(0, 30, 10, .2)'; c.fillRect(mv.sx0, mv.sy0, mv.sx1 - mv.sx0, mv.sy1 - mv.sy0);
      const mx = (mv.sx0 + mv.sx1) / 2, my = (mv.sy0 + mv.sy1) / 2;
      c.strokeStyle = 'rgba(255, 255, 255, .4)'; c.lineWidth = 0.25 * G.S; c.setLineDash([G.S, G.S]);
      c.beginPath();
      if (mv.axis === 'x') { c.moveTo(mv.sx0, my); c.lineTo(mv.sx1, my); } else { c.moveTo(mx, mv.sy0); c.lineTo(mx, mv.sy1); }
      c.stroke(); c.setLineDash([]);
    }
    for (const [x0, y0, x1, y1] of hole.sand) {
      c.fillStyle = '#e8d6a4'; roundRect(c, x0, y0, x1 - x0, y1 - y0, 3 * G.S); c.fill();
      c.fillStyle = 'rgba(150, 120, 60, .25)';
      for (let x = x0 + G.S; x < x1; x += 2.2 * G.S) for (let y = y0 + G.S; y < y1; y += 2.2 * G.S) { c.beginPath(); c.arc(x + ((y / G.S) % 2) * 0.6 * G.S, y, 0.22 * G.S, 0, TAU); c.fill(); }
    }
    // Walls: wood, with a lighter top edge
    const wall = (x0, y0, x1, y1) => {
      c.fillStyle = '#7a4b25'; c.fillRect(x0, y0, x1 - x0, y1 - y0);
      c.fillStyle = 'rgba(255, 255, 255, .14)'; c.fillRect(x0, y0, x1 - x0, Math.min(0.6 * G.S, y1 - y0));
      c.strokeStyle = 'rgba(0, 0, 0, .3)'; c.lineWidth = 0.25 * G.S; c.strokeRect(x0, y0, x1 - x0, y1 - y0);
    };
    for (const r of hole.walls) wall(...r);
    c.strokeStyle = '#7a4b25'; c.lineWidth = 1.4 * G.S; c.strokeRect(0.7 * G.S, 0.7 * G.S, G.W - 1.4 * G.S, G.H - 1.4 * G.S); // the frame
    // Tee
    c.fillStyle = 'rgba(255, 255, 255, .5)'; c.fillRect(hole.tee[0] - 2.4 * G.S, hole.tee[1] - 0.25 * G.S, 4.8 * G.S, 0.5 * G.S);
    // Cup
    const [cx, cy] = hole.cup;
    c.fillStyle = '#5e9e63'; c.beginPath(); c.arc(cx, cy, G.CUP * 1.25, 0, TAU); c.fill();
    c.fillStyle = '#111'; c.beginPath(); c.arc(cx, cy, G.CUP * 0.92, 0, TAU); c.fill();
    c.strokeStyle = 'rgba(255, 255, 255, .7)'; c.lineWidth = 0.2 * G.S; c.beginPath(); c.arc(cx, cy, G.CUP * 0.92, 0, TAU); c.stroke();
  }
  // Height lines (2.1.0). A hill: light in the middle, with rings at even heights (closer together where
  // it's steeper) and ticks pointing downhill. A dip: the same, dark in the middle. A tilted part of the
  // green: lighter at the top, lines across it at even heights, and arrows pointing downhill.
  function paintSlopes(c, hole) {
    for (const h of hole.hills) {
      const dip = h.k < 0, strength = Math.min(1, Math.abs(h.k) / 1600);
      const grad = c.createRadialGradient(h.x, h.y, 0, h.x, h.y, h.r);
      grad.addColorStop(0, dip ? `rgba(0, 40, 10, ${0.42 * strength})` : `rgba(255, 255, 225, ${0.38 * strength})`);
      grad.addColorStop(1, 'rgba(0, 0, 0, 0)');
      c.fillStyle = grad; c.beginPath(); c.arc(h.x, h.y, h.r, 0, TAU); c.fill();
      const rings = Math.max(3, Math.min(6, Math.round(Math.abs(h.k) / 350)));
      c.strokeStyle = dip ? 'rgba(10, 45, 15, .55)' : 'rgba(255, 255, 255, .6)';
      c.lineWidth = 0.2 * G.S;
      for (let j = 1; j <= rings; j++) {
        // Height j/(rings+1) of the top: (1 - d²/r²)² = z, so d = r√(1 - √z)
        const d = h.r * Math.sqrt(1 - Math.sqrt(j / (rings + 1)));
        c.beginPath(); c.arc(h.x, h.y, d, 0, TAU); c.stroke();
        if (j === 1 || j === rings) continue;
        for (let a = 0; a < 8; a++) { // ticks downhill: out from a hill, in towards the bottom of a dip
          const t = (a / 8) * TAU + (j % 2) * (TAU / 16), ux = Math.cos(t), uy = Math.sin(t), out = dip ? -0.9 * G.S : 0.9 * G.S;
          c.beginPath(); c.moveTo(h.x + ux * d, h.y + uy * d); c.lineTo(h.x + ux * (d + out), h.y + uy * (d + out)); c.stroke();
        }
      }
    }
    for (const t of hole.tilts) {
      const len = Math.hypot(t.ax, t.ay), ux = t.ax / len, uy = t.ay / len; // downhill
      const cx = (t.x0 + t.x1) / 2, cy = (t.y0 + t.y1) / 2, half = Math.hypot(t.x1 - t.x0, t.y1 - t.y0) / 2;
      c.save();
      c.beginPath(); c.rect(t.x0, t.y0, t.x1 - t.x0, t.y1 - t.y0); c.clip();
      const grad = c.createLinearGradient(cx - ux * half, cy - uy * half, cx + ux * half, cy + uy * half);
      grad.addColorStop(0, 'rgba(255, 255, 225, .2)'); grad.addColorStop(1, 'rgba(0, 40, 10, .22)');
      c.fillStyle = grad; c.fillRect(t.x0, t.y0, t.x1 - t.x0, t.y1 - t.y0);
      // Lines across the slope at even heights: closer together for a steeper slope
      const gap = Math.max(3, Math.min(9, 2400 / len)) * G.S;
      c.strokeStyle = 'rgba(255, 255, 255, .4)'; c.lineWidth = 0.2 * G.S;
      for (let o = -half; o <= half; o += gap) {
        const px = cx + ux * o, py = cy + uy * o;
        c.beginPath(); c.moveTo(px - uy * half, py + ux * half); c.lineTo(px + uy * half, py - ux * half); c.stroke();
      }
      // Arrows downhill
      c.strokeStyle = 'rgba(255, 255, 255, .7)'; c.lineWidth = 0.35 * G.S; c.lineCap = 'round'; c.lineJoin = 'round';
      const step = 13 * G.S, a = 1.6 * G.S;
      for (let x = t.x0 + step / 2; x < t.x1; x += step) for (let y = t.y0 + step / 2; y < t.y1; y += step) {
        if (G.blocked(hole, x, y)) continue;
        c.beginPath();
        c.moveTo(x - ux * a - uy * a, y - uy * a + ux * a); c.lineTo(x, y); c.lineTo(x - ux * a + uy * a, y - uy * a - ux * a);
        c.moveTo(x - ux * a * 2.2, y - uy * a * 2.2); c.lineTo(x, y);
        c.stroke();
      }
      c.restore();
    }
    // Ramps (2.2.0): light wood rising to a white lip, planks across it, chevrons the way it jumps, and a
    // shadow past the lip where it stands up off the green
    for (const rp of hole.ramps) {
      const w = rp.x1 - rp.x0, h = rp.y1 - rp.y0, ux = rp.dx, uy = rp.dy;
      const cx = (rp.x0 + rp.x1) / 2, cy = (rp.y0 + rp.y1) / 2, half = (Math.abs(ux) * w + Math.abs(uy) * h) / 2, side = (Math.abs(uy) * w + Math.abs(ux) * h) / 2;
      c.fillStyle = 'rgba(0, 0, 0, .25)'; // shadow past the lip
      c.fillRect(ux > 0 ? rp.x1 : ux < 0 ? rp.x0 - 1.2 * G.S : rp.x0, uy > 0 ? rp.y1 : uy < 0 ? rp.y0 - 1.2 * G.S : rp.y0, ux ? 1.2 * G.S : w, uy ? 1.2 * G.S : h);
      const grad = c.createLinearGradient(cx - ux * half, cy - uy * half, cx + ux * half, cy + uy * half);
      grad.addColorStop(0, '#b98a4e'); grad.addColorStop(1, '#ecd3a0');
      c.fillStyle = grad; c.fillRect(rp.x0, rp.y0, w, h);
      c.save(); c.beginPath(); c.rect(rp.x0, rp.y0, w, h); c.clip();
      c.strokeStyle = 'rgba(80, 45, 15, .28)'; c.lineWidth = 0.18 * G.S;
      for (let o = -half; o < half; o += 1.6 * G.S) { // planks across the way it jumps
        const px = cx + ux * o, py = cy + uy * o;
        c.beginPath(); c.moveTo(px - uy * side, py + ux * side); c.lineTo(px + uy * side, py - ux * side); c.stroke();
      }
      c.strokeStyle = 'rgba(255, 255, 255, .9)'; c.lineWidth = 0.45 * G.S; c.lineCap = 'round'; c.lineJoin = 'round';
      const a = Math.min(2, side * 0.45);
      for (const o of [-half * 0.35, half * 0.25]) { // two chevrons, the way it jumps
        const px = cx + ux * o, py = cy + uy * o;
        c.beginPath(); c.moveTo(px - ux * a - uy * a, py - uy * a + ux * a); c.lineTo(px, py); c.lineTo(px - ux * a + uy * a, py - uy * a - ux * a); c.stroke();
      }
      c.restore();
      c.strokeStyle = '#fff'; c.lineWidth = 0.5 * G.S; // the lip
      const lx = cx + ux * half, ly = cy + uy * half;
      c.beginPath(); c.moveTo(lx - uy * side, ly + ux * side); c.lineTo(lx + uy * side, ly - ux * side); c.stroke();
      c.strokeStyle = 'rgba(80, 45, 15, .5)'; c.lineWidth = 0.25 * G.S; c.strokeRect(rp.x0, rp.y0, w, h);
    }
  }
  // The key under a hole with slopes: only what this hole has
  function keyText(hole) {
    const hill = hole.hills.some((h) => h.k > 0), dip = hole.hills.some((h) => h.k < 0), tilt = hole.tilts.length > 0, ramp = hole.ramps.length > 0, mover = hole.movers.length > 0;
    return [mover && '<span><i class="golf-key-mover"></i>Moving block: time your putt. It pushes the ball out of its way.</span>',
      ramp && '<span><i class="golf-key-ramp"></i>Ramp: hit it hard and the ball jumps, over walls too. Too soft and it rolls back.</span>',
      hill && '<span><i class="golf-key-hill"></i>Light rings: a hill. The ball rolls off it.</span>',
      dip && '<span><i class="golf-key-dip"></i>Dark rings: a dip. The ball rolls into it.</span>',
      tilt && '<span><i class="golf-key-tilt"></i>Lines and arrows: a slope. The ball curves the way the arrows point.</span>'].filter(Boolean).join('');
  }
  // Moving blocks (2.3.0): grey metal, with yellow and black stripes on the ends that lead
  function drawMovers(c, hole, T) {
    for (const mv of hole.movers) {
      const [x0, y0, x1, y1] = G.moverRect(mv, T), w = x1 - x0, h = y1 - y0, ax = mv.axis === 'x';
      c.fillStyle = 'rgba(0, 0, 0, .28)'; c.fillRect(x0 + 0.4 * G.S, y0 + 0.5 * G.S, w, h);
      const grad = ax ? c.createLinearGradient(0, y0, 0, y1) : c.createLinearGradient(x0, 0, x1, 0);
      grad.addColorStop(0, '#b4c0cc'); grad.addColorStop(1, '#5d6b78');
      c.fillStyle = grad; c.fillRect(x0, y0, w, h);
      const band = Math.min(1.5 * G.S, (ax ? w : h) / 3);
      c.save(); c.beginPath();
      if (ax) { c.rect(x0, y0, band, h); c.rect(x1 - band, y0, band, h); } else { c.rect(x0, y0, w, band); c.rect(x0, y1 - band, w, band); }
      c.clip(); c.fillStyle = '#f2c230'; c.fillRect(x0, y0, w, h);
      c.strokeStyle = '#222'; c.lineWidth = 0.4 * G.S;
      for (let o = -h; o < w; o += 1.3 * G.S) { c.beginPath(); c.moveTo(x0 + o, y1); c.lineTo(x0 + o + h, y0); c.stroke(); }
      c.restore();
      c.strokeStyle = 'rgba(0, 0, 0, .5)'; c.lineWidth = 0.25 * G.S; c.strokeRect(x0, y0, w, h);
    }
  }
  // A windmill's sails, turning a quarter turn each time its gate opens and shuts: one points straight
  // down, over the way in, just when the gate is shut
  function drawSails(c, hole, T) {
    const sl = hole.sails, mv = hole.movers[sl.mover], u = (((T + mv.phase) % mv.P) + mv.P) % mv.P;
    const a0 = (Math.PI / 2) * (u / mv.P) - Math.PI / 4, wd = 1.3 * G.S, in0 = 1.4 * G.S;
    c.save(); c.translate(sl.x, sl.y);
    for (let k = 0; k < 4; k++) {
      c.save(); c.rotate(a0 + (k * Math.PI) / 2);
      c.fillStyle = 'rgba(0, 0, 0, .2)'; c.fillRect(in0 + 0.4 * G.S, -wd + 0.5 * G.S, sl.r - in0, wd * 2);
      c.fillStyle = 'rgba(250, 245, 230, .82)'; c.fillRect(in0, -wd, sl.r - in0, wd * 2);
      c.strokeStyle = 'rgba(110, 70, 35, .9)'; c.lineWidth = 0.22 * G.S; c.strokeRect(in0, -wd, sl.r - in0, wd * 2);
      c.beginPath();
      for (let o = in0 + 2 * G.S; o < sl.r; o += 2 * G.S) { c.moveTo(o, -wd); c.lineTo(o, wd); }
      c.moveTo(in0, 0); c.lineTo(sl.r, 0); c.stroke();
      c.restore();
    }
    c.fillStyle = '#6b3f1d'; c.beginPath(); c.arc(0, 0, 1.6 * G.S, 0, TAU); c.fill();
    c.fillStyle = '#c9a26b'; c.beginPath(); c.arc(0, 0, 0.7 * G.S, 0, TAU); c.fill();
    c.restore();
  }
  // While a hole with moving blocks is showing, keep drawing it so they move (a putt playing back draws itself)
  function idle() {
    idleRaf = 0;
    if (destroyed || !lay || !G.holeOf(s).movers.length) return;
    if (anim) idleRaf = requestAnimationFrame(idle); else draw();
  }
  function roundRect(c, x, y, w, h, r) { c.beginPath(); c.moveTo(x + r, y); c.arcTo(x + w, y, x + w, y + h, r); c.arcTo(x + w, y + h, x, y + h, r); c.arcTo(x, y + h, x, y, r); c.arcTo(x, y, x + w, y, r); c.closePath(); }

  // ---------- drawing ----------
  const canShoot = () => !!g && info.myTurn && !anim && !G.over(s) && g.status === 'active' && !g.pending;
  const ballOf = (p) => (anim && anim.p === p ? anim.pos : s.done[p - 1] ? null : s.at[p - 1]);
  function draw() {
    if (!lay || destroyed) return;
    const c = ctx, k = lay.k * lay.dpr;
    c.setTransform(1, 0, 0, 1, 0, 0);
    if (bg) c.drawImage(bg, 0, 0);
    c.setTransform(k, 0, 0, k, 0, 0);
    const hole = G.holeOf(s);
    if (hole.movers.length) { // 2.3.0: where they are now, or in the putt being played back
      const T = anim ? anim.t + anim.i * G.FRAME_EVERY : moverTime();
      drawMovers(c, hole, T);
      if (hole.sails) drawSails(c, hole, T);
      if (!idleRaf) idleRaf = requestAnimationFrame(idle);
    }
    // The flag, unless a ball is close to the cup
    const near = balls().some((p) => { const b = ballOf(p); return b && Math.hypot(b[0] - hole.cup[0], b[1] - hole.cup[1]) < 7 * G.S; });
    if (!near) {
      const [cx, cy] = hole.cup;
      c.strokeStyle = '#eee'; c.lineWidth = 0.35 * G.S; c.beginPath(); c.moveTo(cx, cy); c.lineTo(cx, cy - 9 * G.S); c.stroke();
      c.fillStyle = '#e5382e'; c.beginPath(); c.moveTo(cx, cy - 9 * G.S); c.lineTo(cx + 5 * G.S, cy - 7.5 * G.S); c.lineTo(cx, cy - 6 * G.S); c.closePath(); c.fill();
    }
    // The aim: mine while dragging (or by keyboard), or the other player's live
    const turnP = s.next;
    if (canShoot() && (drag || keyAim) && power >= MIN_POWER) drawAim(c, s.at[turnP - 1], aimA, power, false);
    else if (!anim && remote && remote.n === shown && remote.p >= MIN_POWER && Date.now() - remote.at < 12000 && !s.done[turnP - 1]) drawAim(c, s.at[turnP - 1], remote.a, remote.p, true);
    // Balls: the one to play on top
    for (const p of [...balls().filter((p) => p !== turnP), turnP]) {
      let b = ballOf(p);
      if (!b) continue;
      const z = anim && anim.p === p ? anim.z || 0 : 0; // in the air off a ramp (2.2.0): its shadow stays on the green, the ball rises and grows
      const shrink = (anim && anim.p === p && anim.sinking ? Math.max(0.2, 1 - anim.sinking) : 1) * (1 + 0.55 * z);
      c.fillStyle = `rgba(0, 0, 0, ${0.28 - 0.12 * z})`; c.beginPath(); c.arc(b[0] + (0.35 + 1.5 * z) * G.S, b[1] + (0.45 + 1.5 * z) * G.S, G.R * (1 - 0.15 * z), 0, TAU); c.fill();
      if (z) b = [b[0], b[1] - 3.5 * z * G.S];
      const grad = c.createRadialGradient(b[0] - G.R * 0.35, b[1] - G.R * 0.4, G.R * 0.1, b[0], b[1], G.R * shrink);
      grad.addColorStop(0, '#fff'); grad.addColorStop(1, p === 1 ? '#cfd3d6' : '#d99a00');
      c.fillStyle = p === 1 ? grad : grad; c.beginPath(); c.arc(b[0], b[1], G.R * shrink, 0, TAU); c.fill();
      c.fillStyle = BALL_COLOURS[p - 1]; c.globalAlpha = 0.55; c.beginPath(); c.arc(b[0], b[1], G.R * shrink * 0.7, 0, TAU); c.fill(); c.globalAlpha = 1;
      if (p === turnP && canShoot() && !drag) { // my turn: a ring round my ball
        c.strokeStyle = 'rgba(255, 255, 255, .85)'; c.lineWidth = 0.3 * G.S;
        c.beginPath(); c.arc(b[0], b[1], G.R * 1.9, 0, TAU); c.stroke();
      }
    }
  }
  // A dotted line where the ball will start rolling, longer for harder putts, and the pulled-back band
  function drawAim(c, b, a, p, faint) {
    const len = (6 + (p / G.MAX_POWER) * 26) * G.S, dx = Math.cos(a), dy = Math.sin(a);
    c.globalAlpha = faint ? 0.6 : 1;
    c.strokeStyle = '#fff'; c.lineWidth = 0.45 * G.S; c.setLineDash([1.1 * G.S, 1.2 * G.S]); c.lineCap = 'round';
    c.beginPath(); c.moveTo(b[0] + dx * G.R * 1.6, b[1] + dy * G.R * 1.6); c.lineTo(b[0] + dx * len, b[1] + dy * len); c.stroke();
    c.setLineDash([]);
    const ex = b[0] + dx * len, ey = b[1] + dy * len, hx = -dy, hy = dx, hs = 1.5 * G.S;
    c.fillStyle = '#fff'; c.beginPath(); c.moveTo(ex + dx * hs, ey + dy * hs); c.lineTo(ex + hx * hs, ey + hy * hs); c.lineTo(ex - hx * hs, ey - hy * hs); c.closePath(); c.fill();
    // The power, as a band behind the ball from green to red
    const back = (2 + (p / G.MAX_POWER) * 10) * G.S;
    c.strokeStyle = `hsl(${Math.round(120 - (p / G.MAX_POWER) * 120)}, 85%, 50%)`; c.lineWidth = 0.9 * G.S;
    c.beginPath(); c.moveTo(b[0] - dx * G.R * 1.3, b[1] - dy * G.R * 1.3); c.lineTo(b[0] - dx * (G.R * 1.3 + back), b[1] - dy * (G.R * 1.3 + back)); c.stroke();
    c.globalAlpha = 1;
    if (!faint) drawPower(c, b, dx, dy, p);
  }
  // My putt's power as a number beside the ball (2.1.0, TA-63): off to the side of the aim, towards the
  // middle of the course, so it's clear of the aim line, the band and the finger
  function drawPower(c, b, dx, dy, p) {
    const text = p >= G.MAX_POWER ? 'Full' : `${Math.round(p)}%`;
    let nx = -dy, ny = dx;
    if ((G.W / 2 - b[0]) * nx + (G.H / 2 - b[1]) * ny < 0) { nx = -nx; ny = -ny; }
    const fs = 2.6 * G.S, pw = (text.length * 0.62 + 1.4) * fs, ph = 1.55 * fs;
    const x = Math.max(pw / 2 + G.S, Math.min(G.W - pw / 2 - G.S, b[0] + nx * 6 * G.S)), y = Math.max(ph / 2 + G.S, Math.min(G.H - ph / 2 - G.S, b[1] + ny * 6 * G.S));
    c.fillStyle = p >= G.MAX_POWER ? 'rgba(200, 30, 30, .85)' : 'rgba(0, 0, 0, .62)';
    roundRect(c, x - pw / 2, y - ph / 2, pw, ph, ph / 2); c.fill();
    c.fillStyle = '#fff'; c.font = `700 ${fs}px system-ui, sans-serif`; c.textAlign = 'center'; c.textBaseline = 'middle';
    c.fillText(text, x, y + fs * 0.04);
  }

  // ---------- playing back a putt ----------
  function play(prev, shot, then) {
    const { s: after, r } = G.putt(prev, shot, { record: true });
    const p = prev.next;
    if (reduce.matches) { setClock((shot.t || 0) + r.steps); then(after); return; }
    anim = { p, frames: r.frames, i: 0, t: shot.t || 0, pos: [r.frames[0], r.frames[1]], z: 0, sunk: r.sunk, sinking: 0, start: performance.now() };
    const tick = (t) => {
      raf = 0;
      if (destroyed || !anim) return;
      // The first frame's time can be a moment before the putt started (2.1.0): never a frame before the first,
      // which has no position, threw while drawing, and left the putt stuck so nobody could putt next
      const i = Math.max(0, Math.min(r.frames.length / 2 - 1, Math.floor(((t - anim.start) / 1000) * 60)));
      anim.pos = [r.frames[2 * i], r.frames[2 * i + 1]]; anim.z = r.lift?.[i] || 0; anim.i = i; // off a ramp: how high it is
      if (i >= r.frames.length / 2 - 1) {
        if (!anim.sinking) setClock(anim.t + i * G.FRAME_EVERY); // the moving blocks carry on from here
        if (anim.sunk && anim.sinking < 1) { anim.sinking = Math.min(1, anim.sinking + 0.12); draw(); raf = requestAnimationFrame(tick); return; }
        anim = null; then(after); return;
      }
      draw();
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
  }
  function settle(next, { announce = true } = {}) {
    const newHole = next.hole !== s.hole;
    const lastP = next.last?.p;
    s = next;
    if (newHole) { lay = null; measure(); if (announce) say(holeTitle(s), 1400); }
    else if (announce && next.last?.sunk) say(sunkText(next.last), 1300);
    else if (announce && next.last?.picked) say(`${name(lastP)}: picked up after ${next.last.strokes}`, 1300);
    words();
    draw();
    onSettle?.(s);
  }
  const holeTitle = (t) => `Hole ${t.hole + 1}: ${G.holeOf(t).name}, par ${G.holeOf(t).par}`;
  function sunkText(l) {
    const par = G.holeOf(s, l.hole).par, d = l.strokes - par;
    const word = l.strokes === 1 ? 'Hole in one!' : d <= -2 ? 'Eagle!' : d === -1 ? 'Birdie!' : d === 0 ? 'Par' : d === 1 ? 'Bogey' : `${l.strokes} strokes`;
    return `${name(l.p)}: ${word}`;
  }
  function say(text, ms) {
    banner.textContent = text; banner.hidden = false;
    clearTimeout(bannerTimer); bannerTimer = setTimeout(() => { banner.hidden = true; }, ms);
  }
  function words() {
    const hole = G.holeOf(s);
    holeEl.innerHTML = `<b>Hole ${s.hole + 1} of ${s.course.length}</b><span>${hole.name} · par ${hole.par}</span>`;
    const key = G.sloped(hole) ? keyText(hole) : '';
    if (keyEl.innerHTML !== key) keyEl.innerHTML = key;
    keyEl.hidden = !key;
    helpEl.textContent = G.over(s) ? '' : canShoot() && s.strokes[(info?.me || 1) - 1].reduce((a, n) => a + (n || 0), 0) < 3 ? 'Drag back anywhere and let go to putt.' : ''; // only while it's new
  }

  // ---------- from the game ----------
  function update(game, opts) {
    g = game; info = opts;
    const all = g.moves.map((m) => m.m).concat(g.pending ? [g.pending.m] : []);
    if (shown >= 0 && all.length === shown + 1 && !anim) {
      const prev = stateOf(all.slice(0, -1)), shot = G.parse(all.at(-1));
      shown = all.length;
      if (shot && !G.over(prev)) { s = prev; play(prev, shot, (next) => settle(next)); words(); return; }
    }
    if (anim && all.length === shown) { words(); return; } // a putt still playing: my own, now confirmed
    if (all.length !== shown || shown < 0) {
      cancelAnimationFrame(raf); anim = null;
      const first = shown < 0;
      shown = all.length;
      const next = stateOf(all);
      if (first) { s = next; lay = null; measure(); } else settle(next, { announce: false });
    }
    words();
    draw();
  }
  function setRemote(v) {
    remote = !v || v.gone ? null : { n: v.n, a: +v.a || 0, p: +v.p || 0, at: Date.now() };
    if (!anim) draw();
  }

  // ---------- putting ----------
  function tellAim() { onAim?.({ n: shown, a: Math.round(aimA * 1e4) / 1e4, p: Math.round(power) }); }
  canvas.addEventListener('pointerdown', (e) => {
    if (!canShoot()) return;
    drag = { id: e.pointerId, x: e.clientX, y: e.clientY };
    keyAim = false; power = 0;
    try { canvas.setPointerCapture(e.pointerId); } catch { /* gone */ }
    e.preventDefault();
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    // In screen pixels: the course is drawn at its own shape, so a direction on screen is one on the course
    const dx = drag.x - e.clientX, dy = drag.y - e.clientY, d = Math.hypot(dx, dy);
    const vv = window.visualViewport, w = vv ? vv.width + vv.offsetLeft : innerWidth, h = vv ? vv.height + vv.offsetTop : innerHeight;
    const full = canvas.getBoundingClientRect().height * PULL_FULL;
    power = powerFor(d, full, d ? roomToEdge(drag.x, drag.y, -dx / d, -dy / d, w, h) : full);
    if (d > 3) aimA = Math.atan2(dy, dx);
    tellAim();
    draw();
  });
  const release = (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    drag = null;
    if (e.type === 'pointerup' && power >= MIN_POWER && canShoot()) shoot();
    else { power = 0; tellAim(); draw(); }
  };
  canvas.addEventListener('pointerup', release);
  canvas.addEventListener('pointercancel', release);
  canvas.addEventListener('keydown', (e) => {
    if (!canShoot()) return;
    const k = e.key;
    if (k === 'ArrowLeft' || k === 'ArrowRight') { keyAim = true; if (!power) power = 30; aimA += (k === 'ArrowRight' ? 1 : -1) * (e.shiftKey ? 0.01 : 0.05); }
    else if (k === 'ArrowUp' || k === 'ArrowDown') { keyAim = true; power = Math.max(MIN_POWER, Math.min(G.MAX_POWER, (power || 30) + (k === 'ArrowUp' ? 4 : -4))); }
    else if ((k === ' ' || k === 'Enter') && keyAim && power >= MIN_POWER) { shoot(); e.preventDefault(); return; }
    else return;
    e.preventDefault(); tellAim(); draw();
  });
  function shoot() {
    const m = Math.max(Math.abs(Math.cos(aimA)), Math.abs(Math.sin(aimA)));
    const shot = { x: Math.round((Math.cos(aimA) / m) * G.DIR_MAX), y: Math.round((Math.sin(aimA) / m) * G.DIR_MAX), p: Math.max(1, Math.min(G.MAX_POWER, Math.round(power))) };
    if (G.holeOf(s).movers.length) shot.t = moverTime(); // when it was hit (2.3.0): where the moving blocks are
    power = 0; keyAim = false;
    if (G.parse(shot)) onShoot?.(shot);
  }

  const ro = new ResizeObserver(() => measure());
  ro.observe(root);
  return {
    update, remote: setRemote,
    get busy() { return !!anim; },
    get state() { return s; },
    get aim() { return aimA; },
    get power() { return power; },
    get watching() { return remote && remote.n === shown && remote.p >= MIN_POWER ? { a: remote.a, p: remote.p } : null; },
    destroy() { destroyed = true; cancelAnimationFrame(raf); cancelAnimationFrame(idleRaf); clearTimeout(bannerTimer); ro.disconnect(); },
  };
}

// ---------- the small picture for lists and chat cards ----------
export function miniCourse(s) {
  const h = G.holeOf(s), f = (v) => (v / G.S).toFixed(1);
  // Hills and dips as a shaded disc with two rings; a slope as a shaded band with a line across it
  const slopes = h.hills.map((x) => { const c = x.k < 0 ? '0,40,10' : '255,255,225', a = x.k < 0 ? 0.3 : 0.35;
    return `<circle cx="${f(x.x)}" cy="${f(x.y)}" r="${f(x.r)}" fill="rgba(${c},${a})"/><circle cx="${f(x.x)}" cy="${f(x.y)}" r="${f(x.r * 0.6)}" fill="none" stroke="rgba(${c},.8)" stroke-width=".5"/><circle cx="${f(x.x)}" cy="${f(x.y)}" r="${f(x.r * 0.3)}" fill="none" stroke="rgba(${c},.8)" stroke-width=".5"/>`; }).join('')
    + h.tilts.map((t) => `<rect x="${f(t.x0)}" y="${f(t.y0)}" width="${f(t.x1 - t.x0)}" height="${f(t.y1 - t.y0)}" fill="rgba(0,40,10,.16)"/>`).join('')
    + h.ramps.map((t) => `<rect x="${f(t.x0)}" y="${f(t.y0)}" width="${f(t.x1 - t.x0)}" height="${f(t.y1 - t.y0)}" fill="#e2c48a" stroke="#fff" stroke-width=".4"/>`).join('');
  const rects = h.walls.map(([x0, y0, x1, y1]) => `<rect x="${f(x0)}" y="${f(y0)}" width="${f(x1 - x0)}" height="${f(y1 - y0)}" fill="#7a4b25"/>`).join('')
    + h.movers.map((m) => { const [x0, y0, x1, y1] = G.moverRect(m, 0); return `<rect x="${f(x0)}" y="${f(y0)}" width="${f(x1 - x0)}" height="${f(y1 - y0)}" fill="#8796a5" stroke="#f2c230" stroke-width=".5"/>`; }).join('');
  const sand = h.sand.map(([x0, y0, x1, y1]) => `<rect x="${f(x0)}" y="${f(y0)}" width="${f(x1 - x0)}" height="${f(y1 - y0)}" rx="3" fill="#e8d6a4"/>`).join('');
  const balls = s.at.map((_, i) => i + 1).filter((p) => !s.done[p - 1]).map((p) => `<circle cx="${f(s.at[p - 1][0])}" cy="${f(s.at[p - 1][1])}" r="2" fill="${BALL_COLOURS[p - 1]}" stroke="rgba(0,0,0,.35)" stroke-width=".5"/>`).join('');
  return `<svg class="golf-mini" viewBox="0 0 60 100" aria-hidden="true"><rect width="60" height="100" rx="4" fill="#43a050"/>${slopes}${sand}${rects}<circle cx="${f(h.cup[0])}" cy="${f(h.cup[1])}" r="2.2" fill="#111"/>${balls}<rect x=".8" y=".8" width="58.4" height="98.4" rx="3.5" fill="none" stroke="#7a4b25" stroke-width="1.6"/></svg>`;
}
