// Pool on screen (1.9): the table drawn on a canvas, every shot replayed from the shared physics
// (games/pool.js), and controls like GamePigeon's 8-ball (1.8.22). TA-31, TA-32.
//
// Held upright, a phone shows the table lengthways down the screen; held sideways or on a computer, it
// runs across. Whichever gives the bigger table wins. The cue stick stands to the left of the table.
//
// Taking a shot: slide a finger anywhere on the table to swing the cue round the cue ball (further from
// the ball turns it more finely; a quick tap points it at the spot), fine-tune with the wheel under the
// table, set spin on the cue ball button, then pull the cue stick down and let go. The shot only fires
// from a pull that started on the stick: sliding back to the top, a second finger, or the system taking
// the touch (a scroll, a call) cancels it, and dragging on the table never shoots. On a keyboard: arrows
// turn the aim and set the power, Enter shoots.
//
// Replays: my own shot animates straight away from my phone's simulation; anyone else's animates when it
// arrives. The server's result is final (TA-30): if this phone's replay ends differently, the table
// snaps to the server's and the difference is reported (onMismatch) for the developer console.
import * as P from './games/pool.js';
import { createBalls } from './poolballs.js';

const U = P.R;                          // table units per ball radius; drawing works in radii
const TL = P.L / U, TW = P.W / U;       // 56 × 28
const M = 3;                            // rail width, in radii
const TAU = Math.PI * 2;
const FRAME_MS = 1000 / (P.HZ / P.FRAME_EVERY); // recorded frames: 120 a second
const NUDGE = Math.PI / 1800;           // fine aim: a tenth of a degree a key press
const WHEEL = Math.PI / 5400;           // the fine-aim wheel: a thirtieth of a degree a pixel
const STICK_W = 46;                     // the cue stick's strip beside the table, in CSS pixels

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

export function createPoolView(root, { onShoot, onAim, onMismatch, name = (p) => `Player ${p}`, mine = () => false } = {}) {
  root.innerHTML = `
    <div class="pool-stage">
      <div class="pool-stick off" data-stick role="slider" tabindex="0" aria-orientation="vertical" aria-valuemin="0" aria-valuemax="${P.MAX_POWER}" aria-valuenow="0"
        aria-label="Cue: pull down and let go to shoot. On a keyboard, up and down set the power and Enter shoots.">
        <span class="pool-stick-track"><span class="pool-stick-fill" data-stick-fill></span></span>
        <span class="pool-stick-cue" data-stick-cue></span>
        <b class="pool-stick-n num" data-stick-n aria-hidden="true"></b>
      </div>
      <div class="pool-table">
        <canvas class="pool-canvas" tabindex="0" aria-label="Pool table. Slide to aim; on a keyboard, arrows turn the aim."></canvas>
        <div class="pool-spin-panel" data-spin-panel hidden>
          <div class="pool-spin-card" role="dialog" aria-label="Spin">
            <div class="pool-spin-ball" data-spin-ball tabindex="0" role="application" aria-label="Where the cue hits the ball: drag the dot, or use the arrow keys">
              <span class="pool-spin-cross" aria-hidden="true"></span><span class="pool-spin-dot" data-spin-dot></span>
            </div>
            <p class="pool-spin-help" data-spin-help aria-live="polite"></p>
            <div class="pool-spin-actions"><button class="btn small" data-spin-reset>Middle</button><button class="btn small primary" data-spin-done>Done</button></div>
          </div>
        </div>
      </div>
    </div>
    <div class="pool-under">
      <p class="pool-caption" aria-live="polite"></p>
      <button class="btn small pool-skip" data-skip hidden>Skip</button>
    </div>
    <div class="pool-controls" hidden>
      <button class="pool-spin-btn" data-spin aria-expanded="false" aria-label="Spin: middle"><span class="pool-spin-mini"><span class="pool-spin-mini-dot" data-spin-mini></span></span></button>
      <div class="pool-wheel" data-wheel tabindex="0" role="slider" aria-valuemin="-180" aria-valuemax="180" aria-label="Fine aim: drag sideways, or use the arrow keys"><span class="pool-wheel-ridges" data-wheel-ridges></span></div>
    </div>
    <p class="help pool-hint" data-hint></p>`;
  const $ = (q) => root.querySelector(q);
  const canvas = $('canvas');
  const stage = $('.pool-stage');
  const ctx = canvas.getContext('2d');
  const caption = $('.pool-caption');
  const controls = $('.pool-controls');
  const hintEl = $('[data-hint]');
  const skipBtn = $('[data-skip]');
  const stick = $('[data-stick]'), stickFill = $('[data-stick-fill]'), stickCue = $('[data-stick-cue]'), stickN = $('[data-stick-n]');
  const wheel = $('[data-wheel]'), ridges = $('[data-wheel-ridges]');
  const spinBtn = $('[data-spin]'), spinMini = $('[data-spin-mini]'), spinPanel = $('[data-spin-panel]');
  const spinBall = $('[data-spin-ball]'), spinDot = $('[data-spin-dot]'), spinHelp = $('[data-spin-help]');
  const table = document.createElement('canvas');
  const reduce = matchMedia('(prefers-reduced-motion: reduce)');
  const balls = createBalls();

  let g = null, info = { me: 0, myTurn: false };
  let shown = null;   // { n, s }: how many shots the table shows (my unconfirmed one included), and the game after them
  let local = null;   // my shot on its way to the server: { n, shot, after }
  let anim = null;    // { frames, t0, at }: at = the last frame drawn (balls have turned up to it)
  let aim = 0, power = 50, pull = 0, spin = [0, 0], place = null, prepared = -1, warn = '';
  let drag = null, stickDrag = null, wheelDrag = null;
  // 1.10: the other player's aim as it happens, for their opponent and anyone watching. remote is the
  // latest from the server ({ n, a, p, s, c, at }); seen is what's drawn, easing towards it.
  let remote = null, seen = null, easing = 0, sentKey = '';
  const fingers = new Set();
  let lay = null, raf = 0, destroyed = false;

  // ---------- layout: which way round, and how big ----------
  const CONTROLS_ROOM = 52; // the spin ball and aim wheel (44 px) and the gap above them
  function measure() {
    const maxW = Math.max(160, (stage.clientWidth || root.clientWidth || 320) - STICK_W - 6);
    const short = matchMedia('(orientation: landscape) and (max-height: 520px)').matches;
    const vh = window.visualViewport?.height || innerHeight;
    let maxH = Math.max(170, short ? vh - 116 : vh - 300); // room for the players above and the controls below
    // In a sheet, measure that room instead: the tallest the sheet can be, less its header and everything in it
    // but the table. The fixed allowance left the spin ball and aim wheel under the bottom edge on 667 px phones
    // (2.0). It's the sheet's maximum, not its height now, since the sheet grows to fit the table.
    // What has to fit is the table and its controls; the hint under them can scroll into view.
    const sheetEl = root.closest?.('.sheet'), body = root.closest?.('.sheet-body');
    if (!short && sheetEl && body && stage.offsetHeight) {
      const tallest = Math.min(parseFloat(getComputedStyle(sheetEl).maxHeight) || vh, vh);
      const chrome = sheetEl.offsetHeight - body.clientHeight;  // its header, footer and padding
      const top = body.getBoundingClientRect().top - body.scrollTop;
      // players, turn, table, spin and aim. Hidden while it isn't your turn: keep their room anyway, so the
      // table doesn't change size every time the turn passes.
      const under = root.querySelector('.pool-under');
      const toControls = controls.hidden ? (under ? under.getBoundingClientRect().bottom - top : 0) + CONTROLS_ROOM : controls.getBoundingClientRect().bottom - top;
      const room = Math.floor(tallest - chrome - (toControls - stage.offsetHeight) - 12);
      if (room > 0) maxH = Math.max(170, Math.min(maxH, room));
    }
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
    stick.style.height = `${h}px`;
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
    let seed = 7;
    const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
    // The rails: polished wood, with a grain running along them
    const wood = c.createLinearGradient(0, -M, 0, TW + M);
    wood.addColorStop(0, '#9a5c34'); wood.addColorStop(0.18, '#7a4524'); wood.addColorStop(0.5, '#5f331a'); wood.addColorStop(0.82, '#74401f'); wood.addColorStop(1, '#4a2611');
    c.fillStyle = wood;
    c.beginPath(); c.roundRect(-M, -M, TL + 2 * M, TW + 2 * M, 2.2); c.fill();
    c.save();
    c.beginPath(); c.roundRect(-M, -M, TL + 2 * M, TW + 2 * M, 2.2); c.rect(-1, -1, TL + 2, TW + 2); c.clip('evenodd');
    for (let i = 0; i < 90; i++) {
      const y = -M + rnd() * (TW + 2 * M), x = -M + rnd() * (TL + 2 * M), len = 6 + rnd() * 24, bow = (rnd() - 0.5) * 0.5;
      c.strokeStyle = rnd() < 0.5 ? `rgba(30, 12, 4, ${0.08 + rnd() * 0.14})` : `rgba(255, 214, 170, ${0.04 + rnd() * 0.07})`;
      c.lineWidth = 0.03 + rnd() * 0.09;
      c.beginPath(); c.moveTo(x, y); c.quadraticCurveTo(x + len / 2, y + bow, x + len, y + bow * 0.3); c.stroke();
      // the short rails' grain runs across the table
      const sx = rnd() < 0.5 ? -M + rnd() * (M - 1) : TL + 1 + rnd() * (M - 1);
      c.beginPath(); c.moveTo(sx, -M + rnd() * 4); c.lineTo(sx + bow * 0.3, TW + M - rnd() * 4); c.stroke();
    }
    c.restore();
    c.strokeStyle = 'rgba(255, 230, 200, .22)'; c.lineWidth = 0.12;
    c.beginPath(); c.roundRect(-M + 0.12, -M + 0.12, TL + 2 * M - 0.24, TW + 2 * M - 0.24, 2.1); c.stroke();
    c.strokeStyle = 'rgba(0, 0, 0, .45)'; c.lineWidth = 0.18;
    c.beginPath(); c.roundRect(-1.05, -1.05, TL + 2.1, TW + 2.1, 0.5); c.stroke();
    // The cloth: lit from above, a little darker towards the rails, with a faint nap
    const felt = c.createRadialGradient(TL / 2, TW / 2, 1, TL / 2, TW / 2, TL * 0.6);
    felt.addColorStop(0, '#2fa267'); felt.addColorStop(0.55, '#21844f'); felt.addColorStop(1, '#17633b');
    c.fillStyle = felt;
    c.fillRect(-1, -1, TL + 2, TW + 2);
    for (let i = 0; i < 1400; i++) {
      c.fillStyle = rnd() < 0.5 ? 'rgba(0, 0, 0, .05)' : 'rgba(255, 255, 255, .035)';
      c.fillRect(-1 + rnd() * (TL + 2), -1 + rnd() * (TW + 2), 0.09, 0.09);
    }
    // Cushions, ending at each pocket's jaws: darker cloth, with a lit nose and a shadow on the bed
    const cg = P.JAWS[0][0] / U, sg = (P.L / 2 - P.JAWS[1][0]) / U;
    const cushions = [];
    for (const [a, b, ta, tb] of [[cg, TL / 2 - sg, 0.55, 0.25], [TL / 2 + sg, TL - cg, 0.25, 0.55]]) {
      cushions.push([[a, 0], [b, 0], [b + tb, -1], [a - ta, -1]]);
      cushions.push([[a, TW], [b, TW], [b + tb, TW + 1], [a - ta, TW + 1]]);
    }
    cushions.push([[0, cg], [0, TW - cg], [-1, TW - cg + 0.55], [-1, cg - 0.55]]);
    cushions.push([[TL, cg], [TL, TW - cg], [TL + 1, TW - cg + 0.55], [TL + 1, cg - 0.55]]);
    for (const q of cushions) {
      c.fillStyle = '#18693f';
      c.beginPath(); c.moveTo(...q[0]); for (const p of q.slice(1)) c.lineTo(...p); c.closePath(); c.fill();
      c.strokeStyle = 'rgba(255, 255, 255, .16)'; c.lineWidth = 0.08;
      c.beginPath(); c.moveTo(...q[0]); c.lineTo(...q[1]); c.stroke();
    }
    const edge = (x0, y0, x1, y1) => { const gr = c.createLinearGradient(x0, y0, x1, y1); gr.addColorStop(0, 'rgba(0, 0, 0, .22)'); gr.addColorStop(1, 'rgba(0, 0, 0, 0)'); return gr; };
    c.fillStyle = edge(0, 0, 0, 0.9); c.fillRect(0, 0, TL, 0.9);
    c.fillStyle = edge(0, TW, 0, TW - 0.9); c.fillRect(0, TW - 0.9, TL, 0.9);
    c.fillStyle = edge(0, 0, 0.9, 0); c.fillRect(0, 0, 0.9, TW);
    c.fillStyle = edge(TL, 0, TL - 0.9, 0); c.fillRect(TL - 0.9, 0, 0.9, TW);
    // Pockets: a leather rim and a deep hole
    for (const [px, py, pr] of P.POCKETS) {
      const x = px / U, y = py / U, side = pr < P.POCKETS[0][2];
      const ox = side ? 0 : x === 0 ? -0.4 : 0.4, oy = y === 0 ? (side ? -0.8 : -0.4) : (side ? 0.8 : 0.4);
      const r = side ? 1.55 : 1.8;
      c.fillStyle = '#2b1a0f';
      c.beginPath(); c.arc(x + ox, y + oy, r + 0.38, 0, TAU); c.fill();
      const hole = c.createRadialGradient(x + ox * 1.6, y + oy * 1.6, 0.2, x + ox, y + oy, r);
      hole.addColorStop(0, '#000'); hole.addColorStop(0.75, '#060606'); hole.addColorStop(1, '#1d1d1d');
      c.fillStyle = hole;
      c.beginPath(); c.arc(x + ox, y + oy, r, 0, TAU); c.fill();
    }
    // Diamonds (mother of pearl), the head string and the foot spot
    const diamond = (x, y) => {
      const gr = c.createLinearGradient(x - 0.3, y - 0.3, x + 0.3, y + 0.3);
      gr.addColorStop(0, '#fffaf0'); gr.addColorStop(1, '#c9c2b4');
      c.fillStyle = gr;
      c.beginPath(); c.moveTo(x, y - 0.32); c.lineTo(x + 0.2, y); c.lineTo(x, y + 0.32); c.lineTo(x - 0.2, y); c.closePath(); c.fill();
    };
    for (const x of [7, 14, 21, 35, 42, 49]) for (const y of [-M * 0.55, TW + M * 0.55]) diamond(x, y);
    for (const y of [7, 14, 21]) for (const x of [-M * 0.55, TL + M * 0.55]) diamond(x, y);
    c.strokeStyle = 'rgba(255, 255, 255, .12)'; c.lineWidth = 0.1;
    c.beginPath(); c.moveTo(P.HEAD_X / U, 0); c.lineTo(P.HEAD_X / U, TW); c.stroke();
    c.fillStyle = 'rgba(255, 255, 255, .28)';
    c.beginPath(); c.arc(P.FOOT[0] / U, P.FOOT[1] / U, 0.18, 0, TAU); c.fill();
  }

  // ---------- each frame ----------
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
    const them = !live && !frame ? watched() : null;
    const pos = [];
    for (let n = 0; n < 16; n++) {
      let x = b[2 * n], y = b[2 * n + 1];
      if (n === 0 && !frame && live && s.hand && place) [x, y] = place;
      else if (n === 0 && them && s.hand && them.c) [x, y] = them.c;
      if (x >= 0) pos.push([n, x / U, y / U]);
    }
    // Shadows fall to the bottom right of the screen, whichever way the table is drawn
    const { k, dpr } = lay;
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    for (const [, x, y] of pos) {
      const [sx, sy] = toScreen(x, y);
      const sh = c.createRadialGradient(sx + k * 0.22, sy + k * 0.3, k * 0.2, sx + k * 0.22, sy + k * 0.3, k * 1.15);
      sh.addColorStop(0, 'rgba(0, 0, 0, .42)'); sh.addColorStop(1, 'rgba(0, 0, 0, 0)');
      c.fillStyle = sh;
      c.beginPath(); c.arc(sx + k * 0.22, sy + k * 0.3, k * 1.15, 0, TAU); c.fill();
    }
    // Balls: round, lit, turned as they've rolled
    const size = Math.max(6, Math.min(140, Math.round(2 * k * dpr)));
    c.setTransform(1, 0, 0, 1, 0, 0);
    for (const [n, x, y] of pos) {
      const [sx, sy] = toScreen(x, y);
      c.drawImage(balls.picture(n, size, lay.vertical), Math.round(sx * dpr - size / 2), Math.round(sy * dpr - size / 2));
    }
    if (live && !frame) { drawAim(c, s, { aim, pull, spin, place, me: info.me }); tellAim(s); }
    else if (them) drawAim(c, s, { aim: them.a, pull: them.p, spin: them.s, place: them.c, me: s.next, faint: true });
  }

  // ---------- live aiming (1.10) ----------
  // Mine goes out whenever it changes (games.js throttles it). Theirs is drawn only between shots, for
  // the table as I have it, and fades if they've gone quiet (left the game, lost signal).
  function tellAim(s) {
    if (!onAim) return;
    const v = { n: shown.n, a: Math.round(aim * 1e4) / 1e4, p: pull, s: spin.slice(), c: s.hand && place ? place.slice() : null };
    const key = JSON.stringify(v);
    if (key === sentKey) return;
    sentKey = key;
    onAim(v);
  }
  const QUIET_MS = 12000;
  function watched() {
    const s = shown?.s;
    if (!remote || !seen || anim || local || !s || P.over(s) || remote.n !== shown.n || Date.now() - remote.at > QUIET_MS) return null;
    return seen;
  }
  const wrapA = (a) => { while (a > Math.PI) a -= TAU; while (a < -Math.PI) a += TAU; return a; };
  function ease() {
    easing = 0;
    if (!remote || !seen || destroyed) return;
    const k = reduce.matches ? 1 : 0.35;
    const da = wrapA(remote.a - seen.a), dp = remote.p - seen.p;
    seen.a = Math.abs(da) < 1e-4 ? remote.a : wrapA(seen.a + da * k);
    seen.p = Math.abs(dp) < 0.5 ? remote.p : seen.p + dp * k;
    seen.s = remote.s; seen.c = remote.c;
    if (!anim) draw();
    if (seen.a !== remote.a || seen.p !== remote.p) easing = requestAnimationFrame(ease);
  }
  // From the server: where the player to move is aiming
  function setRemote(v) {
    if (!v || v.gone) { remote = null; seen = null; if (!anim) draw(); return; }
    const fresh = !remote || remote.n !== v.n || !seen;
    remote = { n: v.n, a: +v.a || 0, p: +v.p || 0, s: Array.isArray(v.s) ? v.s : [0, 0], c: Array.isArray(v.c) ? v.c : null, at: Date.now() };
    if (fresh) seen = { ...remote };
    if (!easing) easing = requestAnimationFrame(ease);
    clearTimeout(quietTimer);
    quietTimer = setTimeout(() => { if (!anim) draw(); }, QUIET_MS + 50); // fade out if nothing more comes
  }
  let quietTimer = 0;

  function cueAt(s, at = place) {
    if (s.hand && at) return { x: at[0] / U, y: at[1] / U };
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
  // v: { aim, pull, spin, place, me } — mine, or the other player's when watching (faint: no foul colours)
  function drawAim(c, s, v) {
    const { aim, pull, spin, place } = v;
    const cue = cueAt(s, place);
    if (!cue) return;
    transform(c);
    if (v.faint) c.globalAlpha = 0.85;
    const dx = Math.cos(aim), dy = Math.sin(aim);
    if (s.hand && place && !P.placeOk(s, place[0], place[1])) {
      c.strokeStyle = '#ff6b5e'; c.lineWidth = 0.22;
      c.beginPath(); c.arc(cue.x, cue.y, 1.35, 0, TAU); c.stroke();
    } else if (s.hand) {
      c.strokeStyle = 'rgba(255, 255, 255, .6)'; c.lineWidth = 0.12; c.setLineDash([0.4, 0.3]);
      c.beginPath(); c.arc(cue.x, cue.y, 1.45, 0, TAU); c.stroke(); c.setLineDash([]);
    }
    const hit = trace(s, cue, dx, dy);
    const gx = cue.x + dx * hit.t, gy = cue.y + dy * hit.t;
    c.strokeStyle = 'rgba(255, 255, 255, .8)'; c.lineWidth = 0.1; c.setLineDash([0.5, 0.45]);
    c.beginPath(); c.moveTo(cue.x + dx, cue.y + dy); c.lineTo(gx, gy); c.stroke();
    c.setLineDash([]);
    const fair = hit.ball < 0 || fairFirst(s, v.me, hit.ball);
    c.strokeStyle = fair ? 'rgba(255, 255, 255, .9)' : '#ff8a7a'; c.lineWidth = 0.1;
    c.fillStyle = 'rgba(255, 255, 255, .12)';
    c.beginPath(); c.arc(gx, gy, 1, 0, TAU); c.fill(); c.stroke();
    if (hit.ball > 0) {
      const bx = s.b[2 * hit.ball] / U, by = s.b[2 * hit.ball + 1] / U;
      let nx = bx - gx, ny = by - gy; const nl = Math.hypot(nx, ny) || 1; nx /= nl; ny /= nl;
      c.strokeStyle = fair ? 'rgba(255, 255, 255, .65)' : 'rgba(255, 138, 122, .6)'; c.lineWidth = 0.14;
      c.beginPath(); c.moveTo(bx + nx, by + ny); c.lineTo(bx + nx * 7, by + ny * 7); c.stroke();
      let tx = dx - (dx * nx + dy * ny) * nx, ty = dy - (dx * nx + dy * ny) * ny; const tl = Math.hypot(tx, ty);
      if (tl > 0.05) {
        tx /= tl; ty /= tl;
        c.strokeStyle = 'rgba(255, 255, 255, .3)'; c.lineWidth = 0.1;
        c.beginPath(); c.moveTo(gx + tx, gy + ty); c.lineTo(gx + tx * 4, gy + ty * 4); c.stroke();
      }
    } else if (hit.bounce) {
      c.strokeStyle = 'rgba(255, 255, 255, .35)'; c.lineWidth = 0.1;
      c.beginPath(); c.moveTo(gx, gy); c.lineTo(gx + hit.bounce[0] * 5, gy + hit.bounce[1] * 5); c.stroke();
    }
    // The cue: drawn back as the stick is pulled, its tip where the spin says
    const back = 1.3 + (pull / P.MAX_POWER) * 6;
    const px = -dy, py = dx, side = (spin[0] / P.SPIN_MAX) * 0.45;
    const tx0 = cue.x - dx * back + px * side, ty0 = cue.y - dy * back + py * side, len = 28;
    const grad = c.createLinearGradient(tx0, ty0, tx0 - dx * len, ty0 - dy * len);
    grad.addColorStop(0, '#3d6fb8'); grad.addColorStop(0.012, '#3d6fb8'); grad.addColorStop(0.013, '#f6ecd6'); grad.addColorStop(0.05, '#efe0bf');
    grad.addColorStop(0.6, '#d9b47c'); grad.addColorStop(0.61, '#1c120b'); grad.addColorStop(0.66, '#2d1a0e'); grad.addColorStop(0.67, '#c9a46a');
    grad.addColorStop(0.69, '#2d1a0e'); grad.addColorStop(1, '#4a2a14');
    c.fillStyle = 'rgba(0, 0, 0, .25)';
    c.beginPath();
    c.moveTo(tx0 + px * 0.17 + 0.25, ty0 + py * 0.17 + 0.3); c.lineTo(tx0 - px * 0.17 + 0.25, ty0 - py * 0.17 + 0.3);
    c.lineTo(tx0 - dx * len - px * 0.36 + 0.25, ty0 - dy * len - py * 0.36 + 0.3); c.lineTo(tx0 - dx * len + px * 0.36 + 0.25, ty0 - dy * len + py * 0.36 + 0.3);
    c.closePath(); c.fill();
    c.fillStyle = grad;
    c.beginPath();
    c.moveTo(tx0 + px * 0.17, ty0 + py * 0.17); c.lineTo(tx0 - px * 0.17, ty0 - py * 0.17);
    c.lineTo(tx0 - dx * len - px * 0.36, ty0 - dy * len - py * 0.36); c.lineTo(tx0 - dx * len + px * 0.36, ty0 - dy * len + py * 0.36);
    c.closePath(); c.fill();
    c.globalAlpha = 1;
  }

  // ---------- playing back a shot ----------
  // Balls turn by how far their surface moved between the frames drawn: version 2 frames say how each
  // ball spun (so a drawn-back ball turns backwards); version 1 frames only have positions
  function turnBalls(from, to) {
    if (!from || !to) return;
    const spun = from.length === 64 && to.length === 64;
    for (let n = 0; n < 16; n++) {
      if (to[2 * n] < 0) continue;
      if (spun) balls.roll(n, ((to[32 + 2 * n] - from[32 + 2 * n]) | 0) / U, ((to[33 + 2 * n] - from[33 + 2 * n]) | 0) / U);
      else if (from[2 * n] >= 0) balls.roll(n, (to[2 * n] - from[2 * n]) / U, (to[2 * n + 1] - from[2 * n + 1]) / U);
    }
  }
  function play(frames) {
    if (!frames?.length) { draw(); return; }
    anim = { frames, t0: performance.now(), at: 0 };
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
    if (i > anim.at) { turnBalls(anim.frames[anim.at], anim.frames[i]); anim.at = i; }
    draw(anim.frames[i]);
    raf = requestAnimationFrame(step);
  }
  function finish() {
    if (anim) turnBalls(anim.frames[anim.at], anim.frames[anim.frames.length - 1]);
    anim = null;
    skipBtn.hidden = true;
    cancelAnimationFrame(raf); raf = 0;
    refresh();
  }

  // ---------- taking a shot ----------
  const interactive = () => !!(info.myTurn && !anim && !local && shown?.s && !P.over(shown.s) && shown.n === g?.moves.length);
  const hasSpin = () => shown?.s?.v === 2;
  function prepare(s) {
    // New turn: put the cue ball somewhere sensible if it's in hand, aim at the nearest ball I may hit,
    // and hit the middle of the cue ball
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
    setSpin(0, 0);
    warn = '';
  }
  function spotFor(s) {
    const tries = [];
    if (P.onTable(s.b, 0)) tries.push([s.b[0], s.b[1]]);
    tries.push([P.HEAD_X, P.W / 2]);
    for (let r = 1; r <= 24; r++) for (let a = 0; a < 12; a++) tries.push([Math.round(P.HEAD_X + Math.cos(a * TAU / 12) * r * U), Math.round(P.W / 2 + Math.sin(a * TAU / 12) * r * U)]);
    return tries.find(([x, y]) => P.placeOk(s, x, y)) || [P.HEAD_X, P.W / 2];
  }
  function shoot(p = power) {
    if (!interactive()) return;
    const s = shown.s;
    const shot = { x: Math.round(Math.cos(aim) * P.DIR_MAX), y: Math.round(Math.sin(aim) * P.DIR_MAX), p: Math.max(1, Math.min(P.MAX_POWER, Math.round(p))) };
    if (shot.x === 0 && shot.y === 0) shot.x = 1;
    if (s.hand) shot.c = place.slice();
    if (hasSpin() && (spin[0] || spin[1])) shot.s = spin.slice();
    const why = P.illegal(s, shot);
    if (why) { warn = why; refresh(); return; }
    closeSpin();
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
  const wrap = (a) => { while (a > Math.PI) a -= TAU; while (a < -Math.PI) a += TAU; return a; };
  const cancelPull = () => { if (stickDrag) { stickDrag = null; setPull(0); } };

  // Slide on the table: the cue swings round the cue ball, following the finger's angle round it, so the
  // further out the finger the finer the turn. A quick tap points the cue at the spot.
  canvas.addEventListener('pointerdown', (e) => {
    if (!interactive() || !lay) return;
    fingers.add(e.pointerId);
    if (fingers.size > 1) { // a second finger: a pinch or a scroll, not aiming
      if (drag) { aim = drag.aim0; place = drag.place0; drag = null; draw(); }
      cancelPull();
      return;
    }
    if (e.button > 0) return;
    closeSpin();
    const t = toTable(e), cue = cueAt(shown.s);
    const nearCue = cue && (t.x - cue.x) ** 2 + (t.y - cue.y) ** 2 < 2.7 ** 2;
    drag = { id: e.pointerId, mode: shown.s.hand && nearCue ? 'place' : 'aim', aim0: aim, place0: place?.slice() || null,
      x0: e.clientX, y0: e.clientY, at: performance.now(), moved: false, angle: cue ? Math.atan2(t.y - cue.y, t.x - cue.x) : 0 };
    canvas.setPointerCapture?.(e.pointerId);
    e.preventDefault();
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!drag || e.pointerId !== drag.id || fingers.size > 1 || !interactive()) return;
    const t = toTable(e);
    if (!drag.moved && Math.hypot(e.clientX - drag.x0, e.clientY - drag.y0) > 4) drag.moved = true;
    if (drag.mode === 'place') { moveCue(t); return; }
    const cue = cueAt(shown.s);
    if (!cue || !drag.moved) return;
    const dx = t.x - cue.x, dy = t.y - cue.y;
    if (dx * dx + dy * dy < 1.2 * 1.2) return; // right on the ball, the angle jumps about
    const a = Math.atan2(dy, dx);
    aim = wrap(aim + wrap(a - drag.angle));
    drag.angle = a;
    draw();
  });
  const lift = (e) => {
    fingers.delete(e.pointerId);
    if (drag && e.pointerId === drag.id) {
      if (e.type === 'pointercancel') { aim = drag.aim0; place = drag.place0; }
      else if (drag.mode === 'aim' && !drag.moved && performance.now() - drag.at < 400 && e.clientX != null) aimAt(toTable(e)); // a tap
      const placed = drag.mode === 'place';
      drag = null;
      if (placed && shown?.s?.hand && place && !P.placeOk(shown.s, place[0], place[1])) warn = 'The cue ball can’t go there.';
      refresh();
    }
  };
  canvas.addEventListener('pointerup', lift);
  canvas.addEventListener('pointercancel', lift);
  canvas.addEventListener('contextmenu', (e) => e.preventDefault());
  const keys = (e) => {
    if (!interactive()) return false;
    const k = e.key;
    if (k === 'ArrowLeft' || k === 'ArrowRight') aim = wrap(aim + (k === 'ArrowRight' ? 1 : -1) * (e.shiftKey ? NUDGE / 5 : NUDGE * 10));
    else if (k === 'ArrowUp' || k === 'ArrowDown') setPower(power + (k === 'ArrowUp' ? 5 : -5));
    else if (k === 'Enter' || k === ' ') { shoot(power); e.preventDefault(); return true; }
    else return false;
    e.preventDefault();
    draw();
    return true;
  };
  canvas.addEventListener('keydown', keys);

  // The cue stick: pull down to set the power, let go to shoot. Back near the top, it doesn't shoot.
  function setPull(p) {
    pull = Math.max(0, Math.min(P.MAX_POWER, Math.round(p)));
    const frac = pull / P.MAX_POWER;
    stickFill.style.height = `${frac * 100}%`;
    stickCue.style.transform = `translateY(${(frac * 72).toFixed(1)}%)`;
    stickN.textContent = pull ? String(pull) : '';
    stick.setAttribute('aria-valuenow', String(pull || power));
    stick.classList.toggle('pulling', pull > 0);
    draw();
  }
  function setPower(v) {
    power = Math.max(1, Math.min(P.MAX_POWER, Math.round(v)));
    stick.setAttribute('aria-valuenow', String(power));
    stick.setAttribute('aria-valuetext', `Power ${power}`);
    draw();
  }
  stick.addEventListener('pointerdown', (e) => {
    if (!interactive() || e.button > 0) return;
    fingers.add(e.pointerId);
    if (fingers.size > 1) { cancelPull(); return; }
    closeSpin();
    const h = stick.getBoundingClientRect?.().height || lay?.h || 300;
    stickDrag = { id: e.pointerId, y0: e.clientY, span: Math.max(80, h * 0.78) };
    stick.setPointerCapture?.(e.pointerId);
    e.preventDefault();
  });
  stick.addEventListener('pointermove', (e) => {
    if (!stickDrag || e.pointerId !== stickDrag.id) return;
    if (fingers.size > 1 || !interactive()) { cancelPull(); return; }
    setPull(((e.clientY - stickDrag.y0) / stickDrag.span) * P.MAX_POWER);
  });
  const letGo = (e) => {
    fingers.delete(e.pointerId);
    if (!stickDrag || e.pointerId !== stickDrag.id) return;
    const p = pull;
    stickDrag = null;
    setPull(0);
    if (e.type === 'pointercancel') return;
    if (p >= 2) shoot(p);
    else if (interactive()) { warn = 'Pull the cue further down to shoot.'; refresh(); }
  };
  stick.addEventListener('pointerup', letGo);
  stick.addEventListener('pointercancel', letGo);
  stick.addEventListener('keydown', (e) => keys(e));
  stick.addEventListener('contextmenu', (e) => e.preventDefault());

  // The fine-aim wheel: dragging sideways turns the cue very slowly
  function paintWheel() { ridges.style.backgroundPositionX = `${((aim / WHEEL) % 4000).toFixed(1)}px`; }
  wheel.addEventListener('pointerdown', (e) => {
    if (!interactive() || e.button > 0) return;
    closeSpin();
    wheelDrag = { id: e.pointerId, x0: e.clientX, aim0: aim };
    wheel.setPointerCapture?.(e.pointerId);
    e.preventDefault();
  });
  wheel.addEventListener('pointermove', (e) => {
    if (!wheelDrag || e.pointerId !== wheelDrag.id || !interactive()) return;
    aim = wrap(wheelDrag.aim0 + (e.clientX - wheelDrag.x0) * WHEEL);
    paintWheel(); draw();
  });
  const wheelUp = (e) => { if (wheelDrag && e.pointerId === wheelDrag.id) wheelDrag = null; };
  wheel.addEventListener('pointerup', wheelUp);
  wheel.addEventListener('pointercancel', wheelUp);
  wheel.addEventListener('keydown', (e) => {
    if (!interactive() || (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight')) return;
    aim = wrap(aim + (e.key === 'ArrowRight' ? 1 : -1) * (e.shiftKey ? NUDGE / 5 : NUDGE));
    paintWheel(); draw(); e.preventDefault();
  });

  // Spin: where the cue hits the cue ball. High follows, low draws, the sides bend the bounce off a cushion.
  function spinWords([x, y]) {
    if (!x && !y) return 'Middle: no spin. Close up the cue ball stops; further away it rolls on.';
    const v = y > 25 ? 'follow: it carries on after the hit' : y < -25 ? 'draw: it comes back after the hit' : '';
    const h = x > 25 ? 'right spin: it bends right off a cushion' : x < -25 ? 'left spin: it bends left off a cushion' : '';
    const t = [v, h].filter(Boolean).join(', and ');
    return t ? t[0].toUpperCase() + t.slice(1) + '.' : 'A touch off the middle.';
  }
  function setSpin(x, y) {
    let sx = Math.round(x), sy = Math.round(y);
    const l = Math.hypot(sx, sy);
    if (l > P.SPIN_MAX) { sx = Math.trunc((sx * P.SPIN_MAX) / l); sy = Math.trunc((sy * P.SPIN_MAX) / l); }
    spin = [sx, sy];
    const left = `${50 + (sx / P.SPIN_MAX) * 38}%`, top = `${50 - (sy / P.SPIN_MAX) * 38}%`;
    spinDot.style.left = left; spinDot.style.top = top;
    spinMini.style.left = left; spinMini.style.top = top;
    const words = spinWords(spin);
    spinHelp.textContent = words;
    spinBtn.setAttribute('aria-label', `Spin: ${words}`);
    spinBtn.classList.toggle('set', !!(sx || sy));
    draw();
  }
  function openSpin() { if (!hasSpin() || !interactive()) return; spinPanel.hidden = false; spinBtn.setAttribute('aria-expanded', 'true'); spinBall.focus?.(); }
  function closeSpin() { if (spinPanel.hidden) return; spinPanel.hidden = true; spinBtn.setAttribute('aria-expanded', 'false'); }
  spinBtn.addEventListener('click', () => (spinPanel.hidden ? openSpin() : closeSpin()));
  let spinDrag = null;
  const spinAt = (e) => {
    const r = spinBall.getBoundingClientRect?.();
    if (!r?.width) return;
    const rad = (r.width / 2) * 0.76;
    setSpin(((e.clientX - (r.left + r.width / 2)) / rad) * P.SPIN_MAX, (-(e.clientY - (r.top + r.height / 2)) / rad) * P.SPIN_MAX);
  };
  spinBall.addEventListener('pointerdown', (e) => { spinDrag = e.pointerId; spinBall.setPointerCapture?.(e.pointerId); spinAt(e); e.preventDefault(); });
  spinBall.addEventListener('pointermove', (e) => { if (spinDrag === e.pointerId) spinAt(e); });
  const spinUp = (e) => { if (spinDrag === e.pointerId) spinDrag = null; };
  spinBall.addEventListener('pointerup', spinUp);
  spinBall.addEventListener('pointercancel', spinUp);
  spinBall.addEventListener('keydown', (e) => {
    const step = 20, map = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, step], ArrowDown: [0, -step] };
    if (map[e.key]) { setSpin(spin[0] + map[e.key][0], spin[1] + map[e.key][1]); e.preventDefault(); }
    else if (e.key === 'Escape' || e.key === 'Enter') { closeSpin(); spinBtn.focus?.(); e.preventDefault(); e.stopPropagation(); }
  });
  $('[data-spin-reset]').addEventListener('click', () => setSpin(0, 0));
  $('[data-spin-done]').addEventListener('click', () => { closeSpin(); spinBtn.focus?.(); });
  spinPanel.addEventListener('pointerdown', (e) => { if (e.target === spinPanel) closeSpin(); }); // a tap beside the card

  skipBtn.addEventListener('click', finish);

  // ---------- the words around the table ----------
  function refresh() {
    const s = shown?.s;
    const live = interactive();
    if (live && prepared !== shown.n) { prepared = shown.n; prepare(s); }
    controls.hidden = !live;
    spinBtn.hidden = !hasSpin();
    stick.classList.toggle('off', !live);
    stick.setAttribute('aria-disabled', live ? 'false' : 'true');
    if (!live) { cancelPull(); closeSpin(); }
    caption.textContent = anim ? '' : s ? lastShotText(s, name, mine) : '';
    let hint = '';
    if (live) {
      const badSpot = s.hand && place && !P.placeOk(s, place[0], place[1]);
      stick.classList.toggle('blocked', !!badSpot);
      // Instructions only while they're new (the first shots) or when the cue ball needs placing
      hint = warn || (s.hand === 2 ? 'Drag the cue ball to put it behind the line. Slide on the table to aim, then pull the cue down and let go.'
        : s.hand ? 'Ball in hand: drag the cue ball anywhere. Slide on the table to aim, then pull the cue down and let go.'
          : s.shots < 3 ? `Slide on the table to aim. Pull the cue down on the left and let go to shoot.${hasSpin() ? ' The ball below the table sets spin.' : ''}` : '');
    }
    hintEl.textContent = hint;
    hintEl.hidden = !hint;
    paintWheel();
    draw();
  }

  // ---------- keeping up with the server ----------
  const sameSpin = (a, b) => (a?.[0] || 0) === (b?.[0] || 0) && (a?.[1] || 0) === (b?.[1] || 0);
  const sameShot = (m, shot) => m.x === shot.x && m.y === shot.y && m.p === shot.p && (m.c?.[0] ?? null) === (shot.c?.[0] ?? null) && (m.c?.[1] ?? null) === (shot.c?.[1] ?? null) && sameSpin(m.s, shot.s);
  const rules = () => g?.rules || 1;
  const storedState = (moves) => P.current(moves.map((x) => x.m), g.id, rules());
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
      const before = n >= 2 ? moves[n - 2].m?.r || shown.s : P.newGame(g.id, rules());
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
    get power() { return power; },
    get spin() { return spin.slice(); },
    get place() { return place?.slice() || null; },
    get turns() { return balls.turns; }, // how each ball is turned (tests)
    remote: setRemote,
    get watching() { const w = watched(); return w ? { a: w.a, p: w.p, s: w.s.slice(), c: w.c?.slice() || null } : null; }, // tests
    destroy() {
      destroyed = true;
      cancelAnimationFrame(raf); cancelAnimationFrame(easing); clearTimeout(quietTimer);
      ro.disconnect();
      window.visualViewport?.removeEventListener('resize', onViewport);
      removeEventListener('orientationchange', onViewport);
    },
  };
}
