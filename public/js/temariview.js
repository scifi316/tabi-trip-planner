// Temari on screen (1.10): the board on a canvas, touch and keyboard controls, and the sheet around it
// (score, level, the trip leaderboard). The rules are in games/temari.js.
//
// Touch: put a finger on the board to aim, slide to adjust, let go to shoot. Tap the daruma to swap
// the ball it holds with the next one. Mouse: point to aim, click to shoot. Keyboard: left and right
// turn, Space shoots, X swaps.
//
// Each colour has its own thread pattern as well, so the balls can be told apart without colour.
import * as T from './games/temari.js';
import { state, on, op, userById } from './store.js';
import { esc, icon, avatar, toast, openSheet } from './ui.js';

const TAU = Math.PI * 2;
export const TEMARI_COLOURS = ['#d8342c', '#2f6fd0', '#f0b429', '#2f9e5b', '#8e4fc6', '#f08fb0'];
const COLOUR_NAMES = ['red', 'blue', 'gold', 'green', 'purple', 'pink'];
const STEP = 1 / 120;
const newId = () => Math.random().toString(36).slice(2) + Date.now().toString(36);
const first = (id) => (userById(id)?.name || 'Someone').split(' ')[0];

// ---------- one ball, drawn once per colour and size ----------
const ballCache = new Map();
function ballPicture(c, px) {
  const key = `${c}:${px}`;
  if (ballCache.has(key)) return ballCache.get(key);
  const cv = document.createElement('canvas');
  cv.width = cv.height = px;
  const x = cv.getContext('2d'), r = px / 2;
  x.translate(r, r);
  const base = TEMARI_COLOURS[c];
  const g = x.createRadialGradient(-r * 0.35, -r * 0.4, r * 0.1, 0, 0, r);
  g.addColorStop(0, '#fff'); g.addColorStop(0.18, base); g.addColorStop(1, shade(base, -0.45));
  x.fillStyle = g;
  x.beginPath(); x.arc(0, 0, r * 0.96, 0, TAU); x.fill();
  // The thread pattern: white and gold stitches, a different one for each colour
  x.save();
  x.beginPath(); x.arc(0, 0, r * 0.9, 0, TAU); x.clip();
  x.strokeStyle = 'rgba(255, 255, 255, .9)'; x.lineWidth = Math.max(1, r * 0.16); x.lineCap = 'round';
  const line = (a, b, c2, d) => { x.beginPath(); x.moveTo(a, b); x.lineTo(c2, d); x.stroke(); };
  if (c === 0) { line(-r, 0, r, 0); line(0, -r, 0, r); }
  else if (c === 1) { x.beginPath(); x.arc(0, 0, r * 0.5, 0, TAU); x.stroke(); x.lineWidth *= 0.6; x.beginPath(); x.arc(0, 0, r * 0.2, 0, TAU); x.stroke(); }
  else if (c === 2) { x.strokeStyle = 'rgba(120, 40, 10, .85)'; for (let i = 0; i < 3; i++) { const a = (i * Math.PI) / 3; line(-Math.cos(a) * r, -Math.sin(a) * r, Math.cos(a) * r, Math.sin(a) * r); } }
  else if (c === 3) { line(-r, -r * 0.35, r * 0.35, r); line(-r * 0.35, -r, r, r * 0.35); }
  else if (c === 4) { x.fillStyle = 'rgba(255, 255, 255, .92)'; for (let i = 0; i < 6; i++) { const a = (i * TAU) / 6; x.beginPath(); x.arc(Math.cos(a) * r * 0.55, Math.sin(a) * r * 0.55, r * 0.13, 0, TAU); x.fill(); } x.beginPath(); x.arc(0, 0, r * 0.17, 0, TAU); x.fill(); }
  else { x.strokeStyle = 'rgba(140, 20, 60, .8)'; x.beginPath(); for (let i = 0; i <= 6; i++) { const px2 = -r + (i * 2 * r) / 6, py = i % 2 ? r * 0.28 : -r * 0.28; if (i) x.lineTo(px2, py); else x.moveTo(px2, py); } x.stroke(); }
  x.restore();
  // Light on top
  const hl = x.createRadialGradient(-r * 0.38, -r * 0.42, 0, -r * 0.38, -r * 0.42, r * 0.5);
  hl.addColorStop(0, 'rgba(255, 255, 255, .7)'); hl.addColorStop(1, 'rgba(255, 255, 255, 0)');
  x.fillStyle = hl; x.beginPath(); x.arc(0, 0, r * 0.96, 0, TAU); x.fill();
  x.strokeStyle = 'rgba(0, 0, 0, .35)'; x.lineWidth = Math.max(1, r * 0.06);
  x.beginPath(); x.arc(0, 0, r * 0.95, 0, TAU); x.stroke();
  ballCache.set(key, cv);
  return cv;
}
function shade(hex, f) {
  const n = parseInt(hex.slice(1), 16), ch = [n >> 16, (n >> 8) & 255, n & 255].map((v) => Math.round(f < 0 ? v * (1 + f) : v + (255 - v) * f));
  return `rgb(${ch.join(',')})`;
}

// ---------- the board ----------
export function createTemariView(root, { onEnd, seed } = {}) {
  root.classList.add('tm-root');
  root.innerHTML = `
    <div class="tm-hud">
      <span class="tm-stat"><b class="num" data-score>0</b><span>points</span></span>
      <span class="tm-stat"><b data-level>Level 1</b><span data-track></span></span>
      <span class="tm-stat"><b class="num" data-best>–</b><span>your best</span></span>
      <button class="icon-btn" data-pause aria-label="Pause">${icon('pause')}</button>
    </div>
    <div class="tm-stage">
      <canvas class="tm-canvas" tabindex="0" aria-label="Temari board. Touch to aim and let go to shoot; tap the daruma to swap balls. Keyboard: left and right aim, Space shoots, X swaps."></canvas>
      <div class="tm-over" data-over hidden></div>
      <p class="tm-pop" data-pop aria-live="polite"></p>
    </div>`;
  const canvas = root.querySelector('canvas'), ctx = canvas.getContext('2d');
  const stage = root.querySelector('.tm-stage'), over = root.querySelector('[data-over]'), pop = root.querySelector('[data-pop]');
  const scoreEl = root.querySelector('[data-score]'), levelEl = root.querySelector('[data-level]'), trackEl = root.querySelector('[data-track]'), bestEl = root.querySelector('[data-best]');
  const reduce = matchMedia('(prefers-reduced-motion: reduce)');
  let g = null, lay = null, raf = 0, last = 0, acc = 0, paused = true, destroyed = false, bg = null;
  let effects = [];      // { t0, kind, x, y, c, text }
  let aiming = null;     // a finger on the board

  const myBest = () => (state.solo?.temari || []).find((r) => r.userId === state.me?.id)?.best || 0;

  function measure() {
    const vh = window.visualViewport?.height || innerHeight;
    const short = matchMedia('(orientation: landscape) and (max-height: 520px)').matches; // a phone held sideways: the score sits beside the board
    const cs = getComputedStyle(root), inner = (root.clientWidth || 320) - parseFloat(cs.paddingLeft || 0) - parseFloat(cs.paddingRight || 0);
    const w = Math.max(200, inner - (short ? 134 : 0));
    const size = Math.floor(Math.min(w, Math.max(200, vh - (short ? 92 : 190))));
    const dpr = Math.min(3, window.devicePixelRatio || 1);
    if (lay && lay.size === size && lay.dpr === dpr && lay.track === g?.track.name) return;
    lay = { size, dpr, k: size / T.BOARD, track: g?.track.name };
    canvas.width = canvas.height = Math.round(size * dpr);
    canvas.style.width = canvas.style.height = `${size}px`;
    paintBoard();
    draw();
  }
  // The cloth, stitching and the track: drawn once per size and track
  function paintBoard() {
    if (!g) return;
    bg = document.createElement('canvas');
    bg.width = bg.height = canvas.width;
    const c = bg.getContext('2d'), s = lay.k * lay.dpr;
    c.setTransform(s, 0, 0, s, 0, 0);
    const cloth = c.createRadialGradient(50, 45, 5, 50, 50, 75);
    cloth.addColorStop(0, '#2b3f6b'); cloth.addColorStop(1, '#16223d');
    c.fillStyle = cloth; c.fillRect(0, 0, 100, 100);
    // Sashiko: rows of small running stitches in a cross pattern
    c.strokeStyle = 'rgba(255, 255, 255, .07)'; c.lineWidth = 0.35; c.setLineDash([1.4, 1.2]);
    for (let i = -100; i < 200; i += 6) { c.beginPath(); c.moveTo(i, 0); c.lineTo(i + 100, 100); c.stroke(); c.beginPath(); c.moveTo(i, 100); c.lineTo(i + 100, 0); c.stroke(); }
    c.setLineDash([]);
    // The track: a groove with stitched edges
    const path = () => { c.beginPath(); g.track.pts.forEach(([x, y], i) => (i ? c.lineTo(x, y) : c.moveTo(x, y))); };
    c.lineJoin = 'round'; c.lineCap = 'round';
    path(); c.strokeStyle = 'rgba(0, 0, 0, .35)'; c.lineWidth = T.D * 1.5; c.stroke();
    path(); c.strokeStyle = '#d9c9a3'; c.lineWidth = T.D * 1.36; c.stroke();
    path(); c.strokeStyle = '#1b2848'; c.lineWidth = T.D * 1.18; c.stroke();
    path(); c.strokeStyle = 'rgba(217, 201, 163, .35)'; c.lineWidth = 0.3; c.setLineDash([1.2, 1.3]); c.stroke(); c.setLineDash([]);
    // The torii at the end of the track
    const end = T.at(g.track, g.track.len);
    torii(c, end.x, end.y);
  }
  function torii(c, x, y) {
    c.save(); c.translate(x, y);
    c.fillStyle = 'rgba(0, 0, 0, .3)'; c.beginPath(); c.ellipse(0.5, 4.6, 6.5, 1.4, 0, 0, TAU); c.fill();
    c.fillStyle = '#c8352b';
    c.fillRect(-4.2, -3.6, 1.3, 8.4); c.fillRect(2.9, -3.6, 1.3, 8.4); // posts
    c.fillRect(-5.2, -2.2, 10.4, 1.0);                                // nuki
    c.beginPath(); c.moveTo(-6.6, -4.9); c.quadraticCurveTo(0, -3.6, 6.6, -4.9); c.lineTo(6.2, -3.6); c.quadraticCurveTo(0, -2.6, -6.2, -3.6); c.closePath(); c.fill();
    c.fillStyle = '#1a1a1a';
    c.beginPath(); c.moveTo(-7, -5.6); c.quadraticCurveTo(0, -4.2, 7, -5.6); c.lineTo(6.6, -4.8); c.quadraticCurveTo(0, -3.6, -6.6, -4.8); c.closePath(); c.fill();
    c.restore();
  }

  function draw() {
    if (!lay || !g || destroyed) return;
    const c = ctx, dpr = lay.dpr, k = lay.k;
    c.setTransform(1, 0, 0, 1, 0, 0);
    if (bg) c.drawImage(bg, 0, 0); else { c.fillStyle = '#16223d'; c.fillRect(0, 0, canvas.width, canvas.height); }
    c.setTransform(k * dpr, 0, 0, k * dpr, 0, 0);
    const px = Math.max(8, Math.round(T.D * k * dpr));
    const put = (col, x, y, scale = 1) => { const sz = T.D * scale; c.drawImage(ballPicture(col, px), x - sz / 2, y - sz / 2, sz, sz); };
    // The aiming guide
    if (g.status === 'play') {
      const gd = T.guide(g), [sx, sy] = g.track.shooter;
      c.strokeStyle = TEMARI_COLOURS[g.cur]; c.globalAlpha = 0.55; c.lineWidth = 0.45; c.setLineDash([0.9, 1.4]);
      c.beginPath(); c.moveTo(sx + Math.cos(g.aim) * 6.5, sy + Math.sin(g.aim) * 6.5); c.lineTo(gd.x, gd.y); c.stroke();
      c.setLineDash([]); c.globalAlpha = 1;
    }
    // The chain
    for (const b of g.chain) {
      if (b.s < g.track.enter - T.R) continue;
      const p = T.at(g.track, b.s);
      let x = p.x, y = p.y;
      if (b.from && g.t - b.born < 0.1 && !reduce.matches) { const f = (g.t - b.born) / 0.1; x = b.from[0] + (x - b.from[0]) * f; y = b.from[1] + (y - b.from[1]) * f; }
      c.fillStyle = 'rgba(0, 0, 0, .3)'; c.beginPath(); c.arc(x + 0.5, y + 0.7, T.R, 0, TAU); c.fill();
      put(b.c, x, y);
    }
    if (g.shot) put(g.shot.c, g.shot.x, g.shot.y);
    drawDaruma(c, put);
    // Effects: puffs where balls came off, and the points
    const now = performance.now();
    effects = effects.filter((e) => now - e.t0 < 700);
    for (const e of effects) {
      const f = (now - e.t0) / 700;
      c.globalAlpha = 1 - f;
      if (e.kind === 'puff') {
        c.strokeStyle = TEMARI_COLOURS[e.c]; c.lineWidth = 0.5;
        c.beginPath(); c.arc(e.x, e.y, T.R * (1 + f * 1.6), 0, TAU); c.stroke();
      } else {
        c.fillStyle = '#fff'; c.font = `700 ${4 + (e.big ? 1.5 : 0)}px system-ui, sans-serif`; c.textAlign = 'center';
        c.fillText(e.text, e.x, e.y - f * 6);
      }
      c.globalAlpha = 1;
    }
  }
  function drawDaruma(c, put) {
    const [sx, sy] = g.track.shooter;
    c.save(); c.translate(sx, sy);
    c.fillStyle = 'rgba(0, 0, 0, .35)'; c.beginPath(); c.ellipse(0.6, 1.2, 6.4, 6.0, 0, 0, TAU); c.fill();
    const body = c.createRadialGradient(-1.8, -2, 0.5, 0, 0, 6.2);
    body.addColorStop(0, '#ee5a45'); body.addColorStop(1, '#9e1f16');
    c.fillStyle = body; c.beginPath(); c.arc(0, 0, 6, 0, TAU); c.fill();
    c.strokeStyle = '#e6b84f'; c.lineWidth = 0.45; c.beginPath(); c.arc(0, 0, 5.4, 0, TAU); c.stroke();
    // The face looks where it's aiming
    c.rotate(g.aim);
    c.fillStyle = '#f6ecd6'; c.beginPath(); c.ellipse(2.2, 0, 2.6, 3.2, 0, 0, TAU); c.fill();
    c.fillStyle = '#1a1a1a';
    c.beginPath(); c.arc(2.6, -1.1, 0.55, 0, TAU); c.fill(); c.beginPath(); c.arc(2.6, 1.1, 0.55, 0, TAU); c.fill();
    c.restore();
    if (g.status === 'play' && !g.shot) put(g.cur, sx + Math.cos(g.aim) * 6.6, sy + Math.sin(g.aim) * 6.6, 0.95);
    put(g.next, sx - Math.cos(g.aim) * 2.6, sy - Math.sin(g.aim) * 2.6, 0.55); // the next ball, held behind
  }

  // ---------- time ----------
  function loop(t) {
    raf = 0;
    if (destroyed || paused || !g) return;
    const dt = Math.min(0.05, (t - last) / 1000 || 0);
    last = t; acc += dt;
    while (acc >= STEP && g.status === 'play') {
      T.step(g, STEP); acc -= STEP;
      for (const e of g.events) happened(e);
    }
    if (g.status !== 'play') acc = 0;
    hud();
    draw();
    if (g.status === 'play') raf = requestAnimationFrame(loop);
  }
  function happened(e) {
    const now = performance.now();
    if (e.t === 'match') {
      for (const s of e.at) { const p = T.at(g.track, s); effects.push({ t0: now, kind: 'puff', x: p.x, y: p.y, c: e.c }); }
      const p = T.at(g.track, e.at[Math.floor(e.at.length / 2)]);
      effects.push({ t0: now, kind: 'text', x: p.x, y: p.y, text: e.combo > 1 ? `+${e.points} combo ×${e.combo}` : `+${e.points}`, big: e.combo > 1 });
      if (e.combo > 1) say(`Combo ×${e.combo}`);
      navigator.vibrate?.(e.combo > 1 ? [12, 30, 12] : 10);
    } else if (e.t === 'clear') {
      showOver('clear', e.bonus);
    } else if (e.t === 'over') {
      showOver('over');
    }
  }
  let sayTimer = 0;
  function say(text) { pop.textContent = text; pop.classList.add('on'); clearTimeout(sayTimer); sayTimer = setTimeout(() => pop.classList.remove('on'), 900); }
  function hud() {
    scoreEl.textContent = g.score.toLocaleString('en-US');
    levelEl.textContent = `Level ${g.level.n}`;
    trackEl.textContent = g.track.name;
    const b = Math.max(myBest(), 0);
    bestEl.textContent = b ? b.toLocaleString('en-US') : '–';
  }
  function resume() {
    if (!g || g.status !== 'play' || destroyed) return;
    paused = false; over.hidden = true; last = performance.now();
    if (!raf) raf = requestAnimationFrame(loop);
  }
  function pause() {
    if (!g || g.status !== 'play' || paused) return;
    paused = true; cancelAnimationFrame(raf); raf = 0;
    over.innerHTML = `<div class="tm-card"><h3>Paused</h3><p class="help">${g.score.toLocaleString('en-US')} points on level ${g.level.n}.</p><button class="btn primary" data-resume>${icon('play')}Carry on</button></div>`;
    over.hidden = false;
  }

  // ---------- start, level done, game over ----------
  function start(level = 1) {
    g = T.newGame(seed ?? (Math.random() * 2 ** 31) | 0, level);
    effects = []; lay = null; measure(); hud();
    showIntro();
  }
  function showIntro() {
    paused = true;
    over.innerHTML = `<div class="tm-card"><h3>Temari</h3>
      <p>A chain of temari is rolling towards the torii. Shoot balls into it from the daruma: three or more of a colour together come off.</p>
      <p class="help">Touch the board to aim and let go to shoot. Tap the daruma to swap to the next ball.</p>
      <button class="btn primary" data-go>${icon('play')}Play</button></div>`;
    over.hidden = false;
    over.querySelector('[data-go]')?.focus?.({ preventScroll: true });
  }
  function showOver(kind, bonus = 0) {
    paused = true; cancelAnimationFrame(raf); raf = 0;
    if (kind === 'clear') {
      over.innerHTML = `<div class="tm-card"><h3>Level ${g.level.n} cleared</h3><p>+${bonus.toLocaleString('en-US')} bonus. ${g.score.toLocaleString('en-US')} points so far.</p>
        <button class="btn primary" data-next>${icon('play')}Level ${g.level.n + 1}</button></div>`;
      over.hidden = false;
      return;
    }
    const prev = myBest();
    over.innerHTML = `<div class="tm-card"><h3>The chain reached the torii</h3>
      <p class="tm-final"><b class="num">${g.score.toLocaleString('en-US')}</b> points, level ${g.level.n}${g.score > prev && g.score > 0 ? '<span class="tag">Your best</span>' : ''}</p>
      <p class="help" data-record></p>
      <div data-board>${boardHtml(5)}</div>
      <div class="tm-actions"><button class="btn primary" data-again>${icon('restore')}Play again</button></div></div>`;
    over.hidden = false;
    onEnd?.({ score: g.score, level: g.level.n, combo: g.best }).then?.((r) => {
      const el = over.querySelector('[data-record]');
      if (!el) return;
      if (r?.record) el.textContent = 'A new trip record! It’s in the trip chat.';
      else if (r?.queued) el.textContent = 'Saved. It goes on the leaderboard when you’re back online.';
      const b = over.querySelector('[data-board]'); if (b) b.innerHTML = boardHtml(5);
    });
  }
  over.addEventListener('click', (e) => {
    if (e.target.closest('[data-go], [data-resume]')) { resume(); canvas.focus({ preventScroll: true }); }
    else if (e.target.closest('[data-next]')) { g = T.nextLevel(g); lay = null; effects = []; measure(); hud(); resume(); }
    else if (e.target.closest('[data-again]')) { start(1); resume(); }
  });
  root.querySelector('[data-pause]').addEventListener('click', () => (paused ? (g?.status === 'play' && resume()) : pause()));

  // ---------- controls ----------
  function boardPoint(e) {
    const r = canvas.getBoundingClientRect();
    return [((e.clientX - r.left) / r.width) * T.BOARD, ((e.clientY - r.top) / r.height) * T.BOARD];
  }
  const onDaruma = ([x, y]) => Math.hypot(x - g.track.shooter[0], y - g.track.shooter[1]) < 6.5;
  canvas.addEventListener('pointerdown', (e) => {
    if (!g || paused || g.status !== 'play') return;
    const p = boardPoint(e);
    if (onDaruma(p)) { T.swap(g); draw(); e.preventDefault(); return; }
    if (e.pointerType === 'mouse') { T.aimAt(g, ...p); T.fire(g); return; }
    aiming = { id: e.pointerId };
    try { canvas.setPointerCapture?.(e.pointerId); } catch { /* the pointer already went */ }
    T.aimAt(g, ...p); draw();
    e.preventDefault();
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!g || paused) return;
    if (e.pointerType === 'mouse' && !aiming) { T.aimAt(g, ...boardPoint(e)); if (!raf) draw(); return; }
    if (!aiming || e.pointerId !== aiming.id) return;
    T.aimAt(g, ...boardPoint(e));
    if (!raf) draw();
  });
  const release = (e) => {
    if (!aiming || e.pointerId !== aiming.id) return;
    aiming = null;
    if (e.type === 'pointerup' && g?.status === 'play' && !paused) T.fire(g);
  };
  canvas.addEventListener('pointerup', release);
  canvas.addEventListener('pointercancel', release);
  canvas.addEventListener('keydown', (e) => {
    if (!g || g.status !== 'play') return;
    if (paused) { if (e.key === ' ' || e.key === 'Enter') { resume(); e.preventDefault(); } return; }
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') { g.aim += (e.key === 'ArrowRight' ? 1 : -1) * (e.shiftKey ? 0.01 : 0.06); e.preventDefault(); }
    else if (e.key === ' ' || e.key === 'Enter') { T.fire(g); e.preventDefault(); }
    else if (e.key === 'x' || e.key === 'X') { T.swap(g); e.preventDefault(); }
    else if (e.key === 'p' || e.key === 'Escape') { pause(); e.preventDefault(); }
    if (!raf) draw();
  });
  const onVis = () => { if (document.hidden) pause(); };
  document.addEventListener('visibilitychange', onVis);
  const ro = new ResizeObserver(() => measure());
  ro.observe(root);

  start(1);
  return {
    get game() { return g; },
    get paused() { return paused; },
    resume, pause, draw,
    colourName: (c) => COLOUR_NAMES[c],
    destroy() {
      destroyed = true; cancelAnimationFrame(raf); ro.disconnect(); clearTimeout(sayTimer);
      document.removeEventListener('visibilitychange', onVis);
    },
  };
}

// ---------- the leaderboard ----------
export function boardHtml(n = 10) {
  const list = (state.solo?.temari || []).slice(0, n);
  if (!list.length) return '<p class="help">No scores yet. Be the first on the trip leaderboard.</p>';
  return `<ol class="tm-board">${list.map((r, i) => `<li class="${r.userId === state.me?.id ? 'me' : ''}"><span class="tm-rank num">${i + 1}</span>${avatar(userById(r.userId))}<span class="grow">${esc(r.userId === state.me?.id ? 'You' : first(r.userId))}<small>level ${r.level}</small></span><b class="num">${r.best.toLocaleString('en-US')}</b></li>`).join('')}</ol>`;
}

// ---------- the sheet ----------
let sheet = null, view = null;
export function openTemari() {
  if (sheet && !sheet.closed) sheet.close();
  sheet = openSheet({ title: 'Temari', sub: 'One player. Your best goes on the trip leaderboard.', className: 'game-sheet temari-sheet', onClose: () => { view?.destroy(); view = null; sheet = null; } });
  view = createTemariView(sheet.body, {
    onEnd: async ({ score, level }) => {
      if (!score) return null;
      const r = await op('solo.score', { game: 'temari', score, level, clientId: newId() });
      if (!r.ok && !r.queued) toast(r.error || 'Couldn’t save that score.');
      return r;
    },
  });
  return view;
}
export const currentTemari = () => view; // tests
on('solo', () => {
  const b = sheet?.body.querySelector('[data-board]');
  if (b) b.innerHTML = boardHtml(5);
});
