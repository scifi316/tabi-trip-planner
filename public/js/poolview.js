// Pool on screen (1.9): the table drawn on a canvas, every shot replayed from the shared physics
// (games/pool.js), and aiming by touch, mouse or keys. TA-31, TA-32.
//
// Held upright, a phone shows the table lengthways down the screen; held sideways or on a computer, it
// runs across. Whichever gives the bigger table wins.
//
// A shot never fires from a gesture. Dragging on the table only aims (or moves the cue ball when it's in
// hand), a second finger cancels the drag, and only the Shoot button (or Enter on a keyboard) takes the
// shot. So scrolling, pinching or turning the phone can't take one by accident.
//
// Replays: my own shot animates straight away from my phone's simulation; anyone else's animates when it
// arrives. The server's result is final (TA-30): if this phone's replay ends differently, the table
// snaps to the server's and the difference is reported (onMismatch) for the developer console.
import * as P from './games/pool.js';

const U = P.R;                          // table units per ball radius; drawing works in radii
const TL = P.L / U, TW = P.W / U;       // 56 × 28
const M = 3;                            // rail width, in radii
const TAU = Math.PI * 2;
const FRAME_MS = 1000 / (P.HZ / P.FRAME_EVERY); // recorded frames: 120 a second
const NUDGE = Math.PI / 1800;           // fine aim: a tenth of a degree a tap

export const BALL_COLOURS = ['#f4f1e6', '#f2c12e', '#1f5fbf', '#d33a2c', '#6a3d9a', '#f07d1a', '#178a4a', '#8c2531', '#1c1c1c'];
export const ballColour = (n) => BALL_COLOURS[n === 0 ? 0 : n === 8 ? 8 : ((n - 1) % 8) + 1];
const GROUP = { [P.SOLIDS]: 'solids', [P.STRIPES]: 'stripes' };
export const groupName = (g) => GROUP[g] || '';

// A small picture of the table for cards and lists
export function miniTable(s) {
  const w = TL + 4, h = TW + 4;
  const balls = [];
  for (let n = 15; n >= 0; n--) {
    if (!P.onTable(s.b, n)) continue;
    const x = (s.b[2 * n] / U).toFixed(1), y = (s.b[2 * n + 1] / U).toFixed(1);
    balls.push(`<circle cx="${x}" cy="${y}" r="1.3" fill="${ballColour(n)}"${n >= 9 ? ' stroke="#fff" stroke-width=".7"' : ''}/>`);
  }
  return `<svg class="pool-mini" viewBox="-2 -2 ${w} ${h}" aria-hidden="true"><rect x="-2" y="-2" width="${w}" height="${h}" rx="2.6" fill="#6b4226"/>`
    + `<rect width="${TL}" height="${TW}" fill="#1d7a4c"/>${P.POCKETS.map(([x, y]) => `<circle cx="${x / U}" cy="${y / U}" r="1.6" fill="#111"/>`).join('')}${balls.join('')}</svg>`;
}

// What the last shot did, in a sentence or two. name(p) is 'You' or a first name; mine(p) is true for me.
export function lastShotText(s, name, mine) {
  const l = s?.last;
  if (!l || P.over(s)) return '';
  const who = name(l.by), opp = name(3 - l.by);
  const low = (t) => (t === 'You' ? 'you' : t);
  const list = (ns) => (ns.length === 1 ? `the ${ns[0]}` : `the ${ns.slice(0, -1).join(', ')} and ${ns[ns.length - 1]}`);
  const objects = l.pot.filter((n) => n !== 0);
  const out = [];
  if (l.brk) out.push(objects.length ? `${who} broke and potted ${list(objects)}.` : `${who} broke.`);
  else if (objects.length) out.push(`${who} potted ${list(objects)}${l.foul === 'scratch' ? ' and the cue ball' : ''}.`);
  if (l.brk && l.pot.includes(8)) out.push('The 8 is back on its spot.');
  if (l.foul) {
    const why = {
      scratch: objects.length ? '' : `${who} potted the cue ball.`,
      miss: `${who} didn’t hit a ball.`,
      wrong: `${who} hit the ${l.first} first.`,
      rail: 'No ball reached a cushion after the hit.',
    }[l.foul];
    if (why) out.push(why);
    out.push(`Ball in hand for ${low(opp)}.`);
    return out.join(' ');
  }
  if (l.assigned) out.push(`${who} ${who === 'You' ? 'have' : 'has'} ${groupName(P.groupOf(s, l.by))}.`);
  if (s.next === l.by) out.push(mine(l.by) ? 'You go again.' : `${who} goes again.`);
  else if (!l.brk && !objects.length) out.push(`${mine(s.next) ? 'Your' : `${name(s.next)}’s`} turn.`);
  return out.join(' ');
}

// Could this player hit ball n first?
const fairFirst = (s, me, n) => {
  if (s.shots === 0) return true;
  const g = P.groupOf(s, me);
  if (g === 0) return n !== 8;
  return P.onTheEight(s, me) ? n === 8 : P.groupOfBall(n) === g;
};

export function createPoolView(root, { onShoot, onMismatch, name = (p) => `Player ${p}`, mine = () => false } = {}) {
  root.innerHTML = `
    <div class="pool-stage"><canvas class="pool-canvas" tabindex="0" aria-label="Pool table"></canvas></div>
    <div class="pool-under">
      <p class="pool-caption" aria-live="polite"></p>
      <button class="btn small pool-skip" data-skip hidden>Skip</button>
    </div>
    <div class="pool-controls" hidden>
      <div class="pool-fine" role="group" aria-label="Fine aim">
        <button class="icon-btn pool-nudge" data-nudge="-1" aria-label="Turn the aim anticlockwise a little">↺</button>
        <button class="icon-btn pool-nudge" data-nudge="1" aria-label="Turn the aim clockwise a little">↻</button>
      </div>
      <label class="pool-power"><span>Power <b class="num" data-power-n>50</b></span><input type="range" min="1" max="${P.MAX_POWER}" value="50" data-power></label>
      <button class="btn primary pool-shoot" data-shoot>Shoot</button>
    </div>
    <p class="help pool-hint" data-hint></p>`;
  const canvas = root.querySelector('canvas');
  const stage = root.querySelector('.pool-stage');
  const ctx = canvas.getContext('2d');
  const caption = root.querySelector('.pool-caption');
  const controls = root.querySelector('.pool-controls');
  const hintEl = root.querySelector('[data-hint]');
  const skipBtn = root.querySelector('[data-skip]');
  const powerIn = root.querySelector('[data-power]');
  const powerN = root.querySelector('[data-power-n]');
  const shootBtn = root.querySelector('[data-shoot]');
  const table = document.createElement('canvas');
  const reduce = matchMedia('(prefers-reduced-motion: reduce)');

  let g = null, info = { me: 0, myTurn: false };
  let shown = null;   // { n, s }: how many shots the table shows (my unconfirmed one included), and the game after them
  let local = null;   // my shot on its way to the server: { n, shot, after }
  let anim = null;    // { frames, t0 }
  let aim = 0, power = 50, place = null, prepared = -1, warn = '';
  let drag = null;
  const fingers = new Set();
  let lay = null, raf = 0, destroyed = false;

  // ---------- layout: which way round, and how big ----------
  function measure() {
    const maxW = stage.clientWidth || root.clientWidth || 320;
    const short = matchMedia('(orientation: landscape) and (max-height: 520px)').matches;
    const vh = window.visualViewport?.height || innerHeight;
    const maxH = Math.max(170, short ? vh - 116 : vh - 300); // room for the players above and the controls below
    const ow = TL + 2 * M, oh = TW + 2 * M;
    const kh = Math.min(maxW / ow, maxH / oh), kv = Math.min(maxW / oh, maxH / ow);
    const vertical = kv > kh * 1.1;
    const k = Math.max(3, Math.floor((vertical ? kv : kh) * 8) / 8);
    const w = Math.round((vertical ? oh : ow) * k), h = Math.round((vertical ? ow : oh) * k);
    const dpr = Math.min(3, window.devicePixelRatio || 1);
    if (lay && lay.w === w && lay.h === h && lay.dpr === dpr && lay.vertical === vertical) return;
    lay = { vertical, k, w, h, dpr };
    for (const c of [canvas, table]) { c.width = Math.round(w * dpr); c.height = Math.round(h * dpr); }
    canvas.style.width = `${w}px`; canvas.style.height = `${h}px`;
    paintTable();
    draw();
  }
  // Radii on the table → canvas pixels
  function transform(c) {
    const { k, dpr, vertical } = lay, s = k * dpr;
    if (vertical) c.setTransform(0, -s, s, 0, M * s, (TL + M) * s); // the head of the table (where you break) at the bottom
    else c.setTransform(s, 0, 0, s, M * s, M * s);
  }
  const toScreen = (x, y) => (lay.vertical ? [(y + M) * lay.k, (TL + M - x) * lay.k] : [(x + M) * lay.k, (y + M) * lay.k]);
  function toTable(e) {
    const r = canvas.getBoundingClientRect();
    const px = (e.clientX - r.left) / lay.k, py = (e.clientY - r.top) / lay.k;
    return lay.vertical ? { x: TL + M - py, y: px - M } : { x: px - M, y: py - M };
  }

  // ---------- the table (drawn once per size) ----------
  function paintTable() {
    const c = table.getContext('2d');
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.clearRect(0, 0, table.width, table.height);
    transform(c);
    const wood = c.createLinearGradient(0, -M, 0, TW + M);
    wood.addColorStop(0, '#7a4a28'); wood.addColorStop(0.5, '#5c3519'); wood.addColorStop(1, '#4a2a14');
    c.fillStyle = wood;
    c.beginPath(); c.roundRect(-M, -M, TL + 2 * M, TW + 2 * M, 1.8); c.fill();
    c.fillStyle = '#1e7d4f';
    c.fillRect(-1, -1, TL + 2, TW + 2);
    // Cushions, ending at each pocket's jaws
    c.fillStyle = '#16633f';
    const cg = P.JAWS[0][0] / U, sg = (P.L / 2 - P.JAWS[1][0]) / U;
    const seg = (a, b, ta, tb) => [a, b, ta, tb];
    const longs = [seg(cg, TL / 2 - sg, 0.55, 0.25), seg(TL / 2 + sg, TL - cg, 0.25, 0.55)];
    for (const [a, b, ta, tb] of longs) {
      c.beginPath(); c.moveTo(a, 0); c.lineTo(b, 0); c.lineTo(b + tb, -1); c.lineTo(a - ta, -1); c.fill();
      c.beginPath(); c.moveTo(a, TW); c.lineTo(b, TW); c.lineTo(b + tb, TW + 1); c.lineTo(a - ta, TW + 1); c.fill();
    }
    const a = cg, b = TW - cg;
    c.beginPath(); c.moveTo(0, a); c.lineTo(0, b); c.lineTo(-1, b + 0.55); c.lineTo(-1, a - 0.55); c.fill();
    c.beginPath(); c.moveTo(TL, a); c.lineTo(TL, b); c.lineTo(TL + 1, b + 0.55); c.lineTo(TL + 1, a - 0.55); c.fill();
    // Pockets
    c.fillStyle = '#0c0c0c';
    for (const [px, py, pr] of P.POCKETS) {
      const x = px / U, y = py / U, side = pr < P.POCKETS[0][2];
      const ox = side ? 0 : x === 0 ? -0.4 : 0.4, oy = y === 0 ? (side ? -0.8 : -0.4) : (side ? 0.8 : 0.4);
      c.beginPath(); c.arc(x + ox, y + oy, side ? 1.55 : 1.8, 0, TAU); c.fill();
    }
    // Diamonds, the head string and the foot spot
    c.fillStyle = 'rgba(255, 247, 225, .85)';
    for (const x of [7, 14, 21, 35, 42, 49]) for (const y of [-M * 0.58, TW + M * 0.58]) { c.beginPath(); c.arc(x, y, 0.22, 0, TAU); c.fill(); }
    for (const y of [7, 14, 21]) for (const x of [-M * 0.58, TL + M * 0.58]) { c.beginPath(); c.arc(x, y, 0.22, 0, TAU); c.fill(); }
    c.strokeStyle = 'rgba(255, 255, 255, .13)'; c.lineWidth = 0.1;
    c.beginPath(); c.moveTo(P.HEAD_X / U, 0); c.lineTo(P.HEAD_X / U, TW); c.stroke();
    c.fillStyle = 'rgba(255, 255, 255, .25)';
    c.beginPath(); c.arc(P.FOOT[0] / U, P.FOOT[1] / U, 0.18, 0, TAU); c.fill();
  }

  // ---------- each frame ----------
  function ball(c, n, x, y) {
    c.beginPath(); c.arc(x, y, 1, 0, TAU);
    if (n >= 9) {
      c.fillStyle = BALL_COLOURS[0]; c.fill();
      c.save(); c.clip(); c.fillStyle = ballColour(n); c.fillRect(x - 1, y - 0.56, 2, 1.12); c.restore();
    } else { c.fillStyle = ballColour(n); c.fill(); }
    const shine = c.createRadialGradient(x - 0.35, y - 0.4, 0.05, x, y, 1.02);
    shine.addColorStop(0, 'rgba(255, 255, 255, .6)'); shine.addColorStop(0.32, 'rgba(255, 255, 255, 0)'); shine.addColorStop(1, 'rgba(0, 0, 0, .28)');
    c.fillStyle = shine;
    c.beginPath(); c.arc(x, y, 1, 0, TAU); c.fill();
  }
  function draw(frame) {
    if (!lay || destroyed) return;
    const c = ctx;
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.clearRect(0, 0, canvas.width, canvas.height);
    c.drawImage(table, 0, 0);
    const s = shown?.s;
    if (!s) return;
    const b = frame || s.b;
    const live = interactive();
    const pos = [];
    for (let n = 0; n < 16; n++) {
      let x = b[2 * n], y = b[2 * n + 1];
      if (n === 0 && !frame && live && s.hand && place) [x, y] = place;
      if (x >= 0) pos.push([n, x / U, y / U]);
    }
    transform(c);
    c.fillStyle = 'rgba(0, 0, 0, .3)';
    for (const [, x, y] of pos) { c.beginPath(); c.arc(x + 0.12, y + 0.16, 1.02, 0, TAU); c.fill(); }
    for (const [n, x, y] of pos) ball(c, n, x, y);
    // Numbers, kept upright whichever way the table is drawn
    if (lay.k >= 7) {
      c.setTransform(lay.dpr, 0, 0, lay.dpr, 0, 0);
      c.font = `700 ${Math.round(lay.k * 0.6)}px system-ui, sans-serif`;
      c.textAlign = 'center'; c.textBaseline = 'middle';
      for (const [n, x, y] of pos) {
        if (n === 0) continue;
        const [sx, sy] = toScreen(x, y);
        c.fillStyle = '#fff'; c.beginPath(); c.arc(sx, sy, lay.k * 0.46, 0, TAU); c.fill();
        c.fillStyle = '#151515'; c.fillText(String(n), sx, sy + lay.k * 0.04);
      }
    }
    if (live && !frame) drawAim(c, s);
  }

  function cueAt(s) {
    if (s.hand && place) return { x: place[0] / U, y: place[1] / U };
    return P.onTable(s.b, 0) ? { x: s.b[0] / U, y: s.b[1] / U } : null;
  }
  // Where the aim line meets the first ball or cushion (display only: plain floating point is fine here)
  function trace(s, cue, dx, dy) {
    let best = Infinity, hit = -1;
    for (let n = 1; n < 16; n++) {
      if (!P.onTable(s.b, n)) continue;
      const fx = s.b[2 * n] / U - cue.x, fy = s.b[2 * n + 1] / U - cue.y;
      const along = fx * dx + fy * dy;
      if (along <= 0) continue;
      const off2 = fx * fx + fy * fy - along * along;
      if (off2 >= 4) continue;
      const t = along - Math.sqrt(4 - off2);
      if (t >= 0 && t < best) { best = t; hit = n; }
    }
    const tx = dx > 1e-9 ? (TL - 1 - cue.x) / dx : dx < -1e-9 ? (1 - cue.x) / dx : Infinity;
    const ty = dy > 1e-9 ? (TW - 1 - cue.y) / dy : dy < -1e-9 ? (1 - cue.y) / dy : Infinity;
    const rail = Math.min(tx, ty);
    if (rail < best) return { t: Math.max(0, rail), ball: -1, bounce: tx < ty ? [-dx, dy] : [dx, -dy] };
    return { t: best, ball: hit };
  }
  function drawAim(c, s) {
    const cue = cueAt(s);
    if (!cue) return;
    transform(c);
    const dx = Math.cos(aim), dy = Math.sin(aim);
    if (s.hand && place && !P.placeOk(s, place[0], place[1])) {
      c.strokeStyle = '#ff6b5e'; c.lineWidth = 0.22;
      c.beginPath(); c.arc(cue.x, cue.y, 1.35, 0, TAU); c.stroke();
    } else if (s.hand) {
      c.strokeStyle = 'rgba(255, 255, 255, .55)'; c.lineWidth = 0.12; c.setLineDash([0.4, 0.3]);
      c.beginPath(); c.arc(cue.x, cue.y, 1.45, 0, TAU); c.stroke(); c.setLineDash([]);
    }
    const hit = trace(s, cue, dx, dy);
    const gx = cue.x + dx * hit.t, gy = cue.y + dy * hit.t;
    c.strokeStyle = 'rgba(255, 255, 255, .75)'; c.lineWidth = 0.1; c.setLineDash([0.5, 0.45]);
    c.beginPath(); c.moveTo(cue.x + dx, cue.y + dy); c.lineTo(gx, gy); c.stroke();
    c.setLineDash([]);
    const fair = hit.ball < 0 || fairFirst(s, info.me, hit.ball);
    c.strokeStyle = fair ? 'rgba(255, 255, 255, .85)' : '#ff8a7a'; c.lineWidth = 0.1;
    c.beginPath(); c.arc(gx, gy, 1, 0, TAU); c.stroke();
    if (hit.ball > 0) {
      const bx = s.b[2 * hit.ball] / U, by = s.b[2 * hit.ball + 1] / U;
      let nx = bx - gx, ny = by - gy; const nl = Math.hypot(nx, ny) || 1; nx /= nl; ny /= nl;
      c.strokeStyle = fair ? 'rgba(255, 255, 255, .6)' : 'rgba(255, 138, 122, .6)'; c.lineWidth = 0.14;
      c.beginPath(); c.moveTo(bx + nx, by + ny); c.lineTo(bx + nx * 7, by + ny * 7); c.stroke();
      let tx = dx - (dx * nx + dy * ny) * nx, ty = dy - (dx * nx + dy * ny) * ny; const tl = Math.hypot(tx, ty);
      if (tl > 0.05) {
        tx /= tl; ty /= tl;
        c.strokeStyle = 'rgba(255, 255, 255, .28)'; c.lineWidth = 0.1;
        c.beginPath(); c.moveTo(gx + tx, gy + ty); c.lineTo(gx + tx * 4, gy + ty * 4); c.stroke();
      }
    } else if (hit.bounce) {
      c.strokeStyle = 'rgba(255, 255, 255, .35)'; c.lineWidth = 0.1;
      c.beginPath(); c.moveTo(gx, gy); c.lineTo(gx + hit.bounce[0] * 5, gy + hit.bounce[1] * 5); c.stroke();
    }
    // The cue, drawn back further the harder the shot
    const pull = 1.35 + (power / P.MAX_POWER) * 5;
    const tx0 = cue.x - dx * pull, ty0 = cue.y - dy * pull, len = 26;
    const px = -dy, py = dx;
    const grad = c.createLinearGradient(tx0, ty0, tx0 - dx * len, ty0 - dy * len);
    grad.addColorStop(0, '#5b8fd6'); grad.addColorStop(0.012, '#f3e6c8'); grad.addColorStop(0.62, '#d8b98a'); grad.addColorStop(0.64, '#2b1a10'); grad.addColorStop(1, '#4a2b16');
    c.fillStyle = grad;
    c.beginPath();
    c.moveTo(tx0 + px * 0.17, ty0 + py * 0.17); c.lineTo(tx0 - px * 0.17, ty0 - py * 0.17);
    c.lineTo(tx0 - dx * len - px * 0.36, ty0 - dy * len - py * 0.36); c.lineTo(tx0 - dx * len + px * 0.36, ty0 - dy * len + py * 0.36);
    c.closePath(); c.fill();
  }

  // ---------- playing back a shot ----------
  function play(frames) {
    if (!frames?.length) { draw(); return; }
    anim = { frames, t0: performance.now() };
    skipBtn.hidden = false;
    refresh();
    cancelAnimationFrame(raf);
    raf = requestAnimationFrame(step);
  }
  function step(now) {
    raf = 0;
    if (!anim || destroyed) return;
    const last = anim.frames.length - 1;
    const i = reduce.matches ? last : Math.min(last, Math.floor((now - anim.t0) / FRAME_MS));
    if (i >= last) { finish(); return; }
    draw(anim.frames[i]);
    raf = requestAnimationFrame(step);
  }
  function finish() {
    anim = null;
    skipBtn.hidden = true;
    cancelAnimationFrame(raf); raf = 0;
    refresh();
  }

  // ---------- taking a shot ----------
  const interactive = () => !!(info.myTurn && !anim && !local && shown?.s && !P.over(shown.s) && shown.n === g?.moves.length);
  function prepare(s) {
    // New turn: put the cue ball somewhere sensible if it's in hand, and aim at the nearest ball I may hit
    place = s.hand ? spotFor(s) : null;
    const cue = cueAt(s);
    let best = Infinity;
    if (cue) {
      for (let n = 1; n < 16; n++) {
        if (!P.onTable(s.b, n) || !fairFirst(s, info.me, n)) continue;
        const x = s.b[2 * n] / U - cue.x, y = s.b[2 * n + 1] / U - cue.y, d = x * x + y * y;
        if (d < best) { best = d; aim = Math.atan2(y, x); }
      }
    }
    warn = '';
  }
  function spotFor(s) {
    const tries = [];
    if (P.onTable(s.b, 0)) tries.push([s.b[0], s.b[1]]);
    tries.push([P.HEAD_X, P.W / 2]);
    for (let r = 1; r <= 24; r++) for (let a = 0; a < 12; a++) tries.push([Math.round(P.HEAD_X + Math.cos(a * TAU / 12) * r * U), Math.round(P.W / 2 + Math.sin(a * TAU / 12) * r * U)]);
    return tries.find(([x, y]) => P.placeOk(s, x, y)) || [P.HEAD_X, P.W / 2];
  }
  function shoot() {
    if (!interactive()) return;
    const s = shown.s;
    const shot = { x: Math.round(Math.cos(aim) * P.DIR_MAX), y: Math.round(Math.sin(aim) * P.DIR_MAX), p: power };
    if (shot.x === 0 && shot.y === 0) shot.x = 1;
    if (s.hand) shot.c = place.slice();
    const why = P.illegal(s, shot);
    if (why) { warn = why; refresh(); return; }
    const r = P.shoot(s, shot, { record: true });
    local = { n: shown.n, shot, after: r.s };
    shown = { n: shown.n + 1, s: r.s };
    play(r.frames);
    onShoot?.(shot);
  }
  function aimAt(t) {
    const cue = cueAt(shown.s);
    if (!cue) return;
    const dx = t.x - cue.x, dy = t.y - cue.y;
    if (dx * dx + dy * dy < 0.25) return;
    aim = Math.atan2(dy, dx);
    draw();
  }
  function moveCue(t) {
    const s = shown.s;
    const x = Math.min(Math.max(t.x, 1), s.hand === 2 ? P.HEAD_X / U : TL - 1), y = Math.min(Math.max(t.y, 1), TW - 1);
    place = [Math.round(x * U), Math.round(y * U)];
    warn = '';
    draw();
  }

  canvas.addEventListener('pointerdown', (e) => {
    if (!interactive() || !lay) return;
    fingers.add(e.pointerId);
    if (fingers.size > 1) { // a second finger: a pinch or a scroll, not aiming
      if (drag) { aim = drag.aim0; place = drag.place0; drag = null; draw(); }
      return;
    }
    if (e.button > 0) return;
    const t = toTable(e), cue = cueAt(shown.s);
    const nearCue = cue && (t.x - cue.x) ** 2 + (t.y - cue.y) ** 2 < 2.7 ** 2;
    drag = { id: e.pointerId, mode: shown.s.hand && nearCue ? 'place' : 'aim', aim0: aim, place0: place?.slice() || null };
    if (drag.mode === 'aim') aimAt(t);
    canvas.setPointerCapture?.(e.pointerId);
    e.preventDefault();
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!drag || e.pointerId !== drag.id || fingers.size > 1 || !interactive()) return;
    const t = toTable(e);
    if (drag.mode === 'place') moveCue(t); else aimAt(t);
  });
  const lift = (e) => {
    fingers.delete(e.pointerId);
    if (drag && e.pointerId === drag.id) {
      if (e.type === 'pointercancel') { aim = drag.aim0; place = drag.place0; }
      const placed = drag.mode === 'place';
      drag = null;
      if (placed && shown?.s?.hand && place && !P.placeOk(shown.s, place[0], place[1])) warn = 'The cue ball can’t go there.';
      refresh();
    }
  };
  canvas.addEventListener('pointerup', lift);
  canvas.addEventListener('pointercancel', lift);
  canvas.addEventListener('contextmenu', (e) => e.preventDefault());
  canvas.addEventListener('keydown', (e) => {
    if (!interactive()) return;
    const k = e.key;
    if (k === 'ArrowLeft' || k === 'ArrowRight') aim += (k === 'ArrowRight' ? 1 : -1) * (e.shiftKey ? NUDGE : NUDGE * 10);
    else if (k === 'ArrowUp' || k === 'ArrowDown') setPower(power + (k === 'ArrowUp' ? 5 : -5));
    else if (k === 'Enter' || k === ' ') { shoot(); e.preventDefault(); return; }
    else return;
    e.preventDefault();
    draw();
  });

  // Fine aim: a tap turns a tenth of a degree; holding keeps turning
  let hold = 0, holdRepeat = 0;
  const stopHold = () => { clearTimeout(hold); clearInterval(holdRepeat); hold = holdRepeat = 0; };
  root.querySelectorAll('[data-nudge]').forEach((btn) => {
    const dir = +btn.dataset.nudge;
    const nudge = () => { if (interactive()) { aim += dir * NUDGE; draw(); } };
    btn.addEventListener('pointerdown', (e) => {
      e.preventDefault(); nudge(); stopHold();
      hold = setTimeout(() => { holdRepeat = setInterval(nudge, 45); }, 380);
    });
    ['pointerup', 'pointerleave', 'pointercancel'].forEach((t) => btn.addEventListener(t, stopHold));
    btn.addEventListener('click', (e) => { if (e.detail === 0) nudge(); }); // keyboard
  });
  function setPower(v) {
    power = Math.max(1, Math.min(P.MAX_POWER, Math.round(v)));
    powerIn.value = power; powerN.textContent = power;
    draw();
  }
  powerIn.addEventListener('input', () => setPower(+powerIn.value));
  shootBtn.addEventListener('click', shoot);
  skipBtn.addEventListener('click', finish);

  // ---------- the words around the table ----------
  function refresh() {
    const s = shown?.s;
    const live = interactive();
    if (live && prepared !== shown.n) { prepared = shown.n; prepare(s); }
    controls.hidden = !live;
    caption.textContent = anim ? '' : s ? lastShotText(s, name, mine) : '';
    let hint = '';
    if (live) {
      const badSpot = s.hand && place && !P.placeOk(s, place[0], place[1]);
      shootBtn.disabled = !!badSpot;
      // Instructions only while they're new (the first shots) or when the cue ball needs placing
      hint = warn || (s.hand === 2 ? 'Drag the cue ball to place it behind the line, then drag on the table to aim.'
        : s.hand ? 'Ball in hand: drag the cue ball anywhere, then drag on the table to aim.'
          : s.shots < 3 ? 'Drag on the table to aim, set the power, then tap Shoot.' : '');
    }
    hintEl.textContent = hint;
    hintEl.hidden = !hint;
    draw();
  }

  // ---------- keeping up with the server ----------
  const sameShot = (m, shot) => m.x === shot.x && m.y === shot.y && m.p === shot.p && (m.c?.[0] ?? null) === (shot.c?.[0] ?? null) && (m.c?.[1] ?? null) === (shot.c?.[1] ?? null);
  const storedState = (moves) => P.current(moves.map((x) => x.m), g.id);
  function snap() {
    anim = null; skipBtn.hidden = true;
    const moves = g.moves;
    let s = storedState(moves), n = moves.length;
    local = null;
    if (g.pending && g.status === 'active') { // my shot still sending (say, after reopening the app offline)
      const shot = P.parse(g.pending.m);
      if (shot && P.legal(s, shot)) { const after = P.play(s, shot); local = { n, shot, after }; s = after; n++; }
    }
    shown = { n, s };
  }
  function mismatch(n, mineH, serverH) {
    onMismatch?.({ game: g.id, shot: n, phone: mineH || 'none', server: serverH || 'none' });
  }

  function update(game, opts = {}) {
    g = game; info = { ...info, ...opts };
    const moves = g.moves, n = moves.length;
    if (!shown) snap();
    else if (local && n === local.n + 1 && moves[n - 1].m?.r && sameShot(moves[n - 1].m, local.shot)) {
      // The server has my shot. Its result is final.
      const r = moves[n - 1].m.r;
      if (r.h !== local.after.h) { mismatch(n, local.after.h, r.h); shown = { n, s: r }; if (!anim) draw(); }
      local = null;
    } else if (local && n === local.n && g.pending) {
      // still sending
    } else if (local) {
      snap(); // refused, or the game moved on without it
    } else if (n === shown.n + 1 && moves[n - 1].m?.r) {
      const before = n >= 2 ? moves[n - 2].m?.r || shown.s : P.newGame(g.id);
      const res = P.check(before, moves[n - 1].m, { record: true });
      if (!res.ok) mismatch(n, res.mine, moves[n - 1].m.r.h);
      shown = { n, s: res.s }; // on a mismatch, the server's: the replay ends there
      if (res.frames) play(res.frames); else { anim = null; skipBtn.hidden = true; }
    } else if (n !== shown.n || (n && moves[n - 1].m?.r && moves[n - 1].m.r.h !== shown.s.h)) {
      snap();
    }
    measure();
    refresh();
  }

  const ro = new ResizeObserver(() => measure());
  ro.observe(stage);
  const onViewport = () => measure();
  window.visualViewport?.addEventListener('resize', onViewport);
  addEventListener('orientationchange', onViewport);

  return {
    update,
    get state() { return shown?.s || null; },
    get busy() { return !!anim || !!local; },
    get layout() { return lay; },
    get aim() { return aim; },
    get place() { return place?.slice() || null; },
    destroy() {
      destroyed = true;
      cancelAnimationFrame(raf); stopHold();
      ro.disconnect();
      window.visualViewport?.removeEventListener('resize', onViewport);
      removeEventListener('orientationchange', onViewport);
    },
  };
}
